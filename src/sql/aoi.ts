// SQL の IN_AOI(形状, 'AOI の並び'[, km])・IN_AOI(経度, 緯度, 'AOI の並び'[, km]): 位置が AOI のどれかに少しでも重なれば 1、重ならなければ 0
// （km を書くと、AOI のまわり n km まで。位置がなければ NULL）。AOI は MIKAGE の関心地域の名前・別名・管理番号（下の地域も）、
// 「個人:名前」「リスト:名前」「国:名前」「カテゴリー:名前」、地図で描いた形（WKT）を、「,」か「、」で並べたもの。空の並びは
// 指定なし（すべて 1。「:AOI」を空のまま実行できるように）。名前を引くのは src/dash/aoi-book.ts（ページが先に読む）。
//
// ArcGIS からは AOI のまわりだけを読む: 読み込み計画（plan.ts）が、AOI を囲む四角の印 MIKAGE_AOI('西 南 東 北, …') を送る条件に入れ、
// 問うところ（located）で query の geometry に変える。四角は少し広く（多めに読んで、ページの SQLite で確かめる）。
// 形のまわりの四角の印 MIKAGE_NEAR（位置の結合キー・ST_NEAR などの条件。sql/cover.ts）も、同じに geometry にする。DOM なし。
import { type Box, MARGIN, fewer, outline } from "./cover";
import { KM_LAT, KM_LON, type Shape, parseShape, shapeOf, shapesDistanceKm, shapesIntersect } from "./geo";
import { type Limit, askingLimit, nameOver, overText } from "../core/limit";
import { type Tok, is, tokens } from "./text";

/** AOI の 1 つ: 名前と形（WKT。上位の地域は下の地域の形も）。from: もとの表（表示の上限を超える表の名前は使えない）。 */
export interface AoiHit { label: string; wkts: string[]; from?: string }
/** 並びの 1 つ → AOI（見つからなければ、その理由の文字）。 */
export type AoiFinder = (item: string) => AoiHit | string;

let finder: AoiFinder | null = null;
let loader: (() => Promise<void>) | null = null;

/** 名前の引き方（関心地域を読んだとき・読み直したとき）。 */
export function setAoiFinder(f: AoiFinder | null): void {
  finder = f;
  kept.clear();
  version++;
  for (const run of listeners) run();
}

let version = 0;
/** 名前の引き方が変わるたびに増える（IN_AOI の答えを覚えているところの目印）。 */
export const aoiVersion = (): number => version;
const listeners: (() => void)[] = [];
/** 名前の引き方が変わったら呼ぶ（形を覚えているところが調べ直す）。 */
export const onAoi = (run: () => void): void => { listeners.push(run); };

/** 関心地域の読み方（ページの始めに 1 回。読んだら setAoiFinder を呼ぶもの）。 */
export function setAoiLoader(f: (() => Promise<void>) | null): void {
  loader = f;
}

// ---- 並びを読む ---------------------------------------------------------------------------------

const WKT = /^(?:MULTI)?(?:POINT|LINESTRING|POLYGON)\s*(?:ZM?|M)?\s*\(/i;
export const isWkt = (item: string): boolean => WKT.test(item);

/** 並びを 1 つずつに（括弧の外の , と 、 と改行で）。 */
export function splitAoi(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let now = "";
  for (const ch of list) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth <= 0 && /[,、，\n]/.test(ch)) {
      out.push(now);
      now = "";
    } else now += ch;
  }
  return [...out, now].map((x) => x.trim()).filter(Boolean);
}

export const listText = (items: string[]): string => items.join(", ");

interface Target { shape: Shape; lat: number; box: Box }
interface Aoi { labels: string[]; targets: Target[] }
/** 並びと km → 形（同じ条件を何万行にも使う）。 */
const kept = new Map<string, Aoi>();

function shifted(s: Shape, by: number): Shape {
  const line = (l: [number, number][]) => l.map(([x, y]): [number, number] => [x + by, y]);
  return { points: line(s.points), lines: s.lines.map(line), polys: s.polys.map((p) => p.map(line)), box: [s.box[0] + by, s.box[1], s.box[2] + by, s.box[3]] };
}

/** 形のまわり km までの四角（inAoi の km の測り方と同じ平面で。これより外に km 以内のものはない）。 */
function around(s: Shape, km: number, lat: number): Box {
  const [dx, dy] = [km / (KM_LON * Math.cos((Math.min(Math.abs(lat), 89) * Math.PI) / 180)), km / KM_LAT];
  return [s.box[0] - dx, s.box[1] - dy, s.box[2] + dx, s.box[3] + dy];
}

/** 名前を引く（問いの表示の上限を超える表のものは、その理由）。 */
export function namedAoi(item: string, over: Limit | null = askingLimit()): AoiHit | string {
  const hit = finder ? finder(item) : "関心地域の読み込みに失敗";
  return over && typeof hit !== "string" && hit.from && nameOver(over, hit.from) ? overText(over) : hit;
}

function found(item: string): AoiHit {
  if (isWkt(item)) return { label: "描いた形", wkts: [item] };
  const hit = namedAoi(item);
  if (typeof hit === "string") throw new Error(`該当する AOI なし: ${item}${hit ? `（${hit}）` : ""}`);
  return hit;
}

/** AOI の並び → 形。見つからない名前・形のない AOI があれば Error（黙って 0 件にしない）。 */
export function aoiOf(list: string, km = 0): Aoi {
  const key = `${askingLimit()?.key ?? ""}\n${km}\n${list}`;
  const had = kept.get(key);
  if (had) return had;
  const items = splitAoi(list);
  // 「,」や「、」の入った名前: 並び全体で 1 つの名前
  const whole = items.length > 1 && !isWkt(list.trim()) && finder ? namedAoi(list.trim()) : "";
  const hits = typeof whole === "string" ? items.map((x) => [x, found(x)] as const) : [[list.trim(), whole] as const];
  const targets: Target[] = [];
  for (const [item, hit] of hits) {
    const shapes = hit.wkts.map(parseShape).filter((s): s is Shape => s !== null);
    if (!shapes.length) throw new Error(isWkt(item) ? "AOI の形の読み込みに失敗（WKT の書き方）" : `AOI に形なし: ${hit.label}`);
    for (const one of shapes) {
      // 日付変更線をまたぐ形: 記録の経度は -180〜180 なので、360 度ずらした形でも見る
      const lat = (one.box[1] + one.box[3]) / 2;
      const [west, , east] = around(one, km, lat);
      for (const shape of [one, ...(east > 180 ? [shifted(one, -360)] : []), ...(west < -180 ? [shifted(one, 360)] : [])]) targets.push({ shape, lat, box: around(shape, km, lat) });
    }
  }
  const aoi = { labels: hits.map(([, h]) => h.label), targets };
  if (kept.size > 200) kept.clear();
  kept.set(key, aoi);
  return aoi;
}

// ---- 関数 ---------------------------------------------------------------------------------------

/** km の値（なし・空は 0）。 */
export function kmOf(v: unknown): number {
  if (v === undefined || v === null || v === "") return 0;
  const km = Number(v);
  if (!Number.isFinite(km) || km < 0) throw new Error("IN_AOI の km は 0 以上の数で入力");
  return km;
}

/** AOI の並びに重なるかを確かめる関数（外接の四角と、要るときだけ読む形で）。見つからない名前があれば Error。 */
export function aoiTest(list: string, km = 0): (box: Box, shape: () => Shape | null) => boolean {
  const { targets } = aoiOf(list, km);
  return ([w, s, e, n], shape) => {
    let own: Shape | null | undefined;
    for (const t of targets) {
      if (w > t.box[2] || e < t.box[0] || s > t.box[3] || n < t.box[1]) continue;
      if (own === undefined) own = shape();
      if (!own) return false;
      if (km ? shapesDistanceKm(own, t.shape, t.lat) <= km : shapesIntersect(own, t.shape)) return true;
    }
    return false;
  };
}

/** SQL の IN_AOI。 */
export function inAoi(...args: unknown[]): number | null {
  const [a, b, c, d] = args;
  const lonlat = args.length === 4 || (args.length === 3 && typeof c === "string" && typeof b !== "string" && typeof a !== "string");
  const [list, km] = lonlat ? [c, d] : [b, c];
  if (list === null || list === undefined) return null;
  const text = String(list).trim();
  if (!text) return 1;
  const hit = aoiTest(text, kmOf(km));
  let shape: Shape | null;
  if (lonlat) {
    if (a === null || b === null || a === "" || b === "") return null;
    const [x, y] = [Number(a), Number(b)];
    shape = Number.isFinite(x) && Number.isFinite(y) ? { points: [[x, y]], lines: [], polys: [], box: [x, y, x, y] } : null;
  } else shape = typeof a === "string" ? shapeOf(a) : null;
  return shape ? Number(hit(shape.box as Box, () => shape)) : null;
}

/** SQLite に IN_AOI を足す（関心地域は読み直すことがあるので、同じ引数でも毎回）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function addAoi(db: { createFunction: (opt: any) => unknown }): void {
  for (const arity of [2, 3, 4]) db.createFunction({ name: "in_aoi", arity, deterministic: false, xFunc: (_ctx: unknown, ...args: unknown[]) => inAoi(...args) });
}

// ---- SQL の中の IN_AOI --------------------------------------------------------------------------

export const usesAoi = (sql: string): boolean => /\bIN_AOI\s*\(/i.test(sql);

/** SQL の IN_AOI(…) の引数（字句。並びと km）。 */
function calls(sql: string): { list: Tok[]; km: Tok[] }[] {
  const toks = usesAoi(sql) ? tokens(sql) ?? [] : [];
  const out: { list: Tok[]; km: Tok[] }[] = [];
  toks.forEach((t, i) => {
    if (t[0] !== "word" || t[1].toUpperCase() !== "IN_AOI" || !is(toks[i + 1], "punct", "(")) return;
    const args: Tok[][] = [[]];
    let depth = 1;
    for (let k = i + 2; k < toks.length; k++) {
      if (is(toks[k], "punct", "(")) depth++;
      else if (is(toks[k], "punct", ")") && --depth === 0) break;
      if (depth === 1 && is(toks[k], "punct", ",")) args.push([]);
      else args[args.length - 1].push(toks[k]);
    }
    const at = args.length === 4 || (args.length === 3 && !["str", "param"].includes(args[1][0]?.[0])) ? 2 : 1;
    out.push({ list: args[at] ?? [], km: args[at + 1] ?? [] });
  });
  return out;
}

const paramOf = (toks: Tok[]) => (toks.length === 1 && toks[0][0] === "param" && toks[0][1].startsWith(":") ? toks[0][1].slice(1) : "");

/** IN_AOI の並び・km に使う :名前（空のままでもよい値。並びは画面に「AOI を選択」を出す）。 */
export function aoiParams(sql: string): { list: string[]; km: string[] } {
  const all = calls(sql);
  const names = (x: Tok[][]) => [...new Set(x.map(paramOf).filter(Boolean))];
  return { list: names(all.map((c) => c.list)), km: names(all.map((c) => c.km)) };
}

/** SQL に書いてある（:名前 なら値の）AOI の並びと km。列・計算の並びは入らない（open）。 */
export function aoiLists(sql: string, values: Record<string, unknown> = {}): { lists: string[]; open: boolean } {
  const lists: string[] = [];
  let open = false;
  for (const { list } of calls(sql)) {
    const name = paramOf(list);
    if (name) lists.push(String(values[name] ?? ""));
    else if (list.length === 1 && list[0][0] === "str") lists.push(list[0][1].slice(1, -1).replace(/''/g, "'"));
    else open = true;
  }
  return { lists: lists.map((x) => x.trim()).filter(Boolean), open };
}

/** SQL の AOI の名前がどれも見つかるか（見つからなければ Error。何も読む前に知らせる）。 */
export function checkAoi(sql: string, values: Record<string, unknown> = {}): void {
  if (usesAoi(sql)) for (const list of aoiLists(sql, values).lists) aoiOf(list);
}

/** IN_AOI を使う文に、名前で書いた AOI があるか（関心地域を読む。描いた形だけなら読まない）。 */
export function namesAoi(sql: string, values: Record<string, unknown> = {}): boolean {
  if (!usesAoi(sql)) return false;
  const { lists, open } = aoiLists(sql, values);
  return open || lists.some((x) => splitAoi(x).some((item) => !isWkt(item)));
}

/** IN_AOI の AOI の名前を引く前に、関心地域を読むのを待つか（aoiReady が読み終えたら false）。 */
export const aoiWaits = (sql: string, values: Record<string, unknown> = {}): boolean => loader !== null && finder === null && namesAoi(sql, values);

/** SQL でない並び（ダッシュボードの条件「地域」）: 関心地域を読むのを待つか・読む。 */
export const listWaits = (list: string): boolean => loader !== null && finder === null && splitAoi(list).some((x) => !isWkt(x));
export async function listReady(): Promise<void> {
  if (loader) await loader();
}

/** IN_AOI を使う文なら、関心地域を先に読んでおく（SQL の関数は待てない）。 */
export async function aoiReady(sql: string, values: Record<string, unknown> = {}): Promise<void> {
  if (loader && namesAoi(sql, values)) await loader();
}

// ---- 読み込み: AOI を囲む四角 --------------------------------------------------------------------

/** 1 回の問いの四角の数（多ければ、近いものをまとめて大きく）。 */
const MAX_BOXES = 60;

const hit = (a: Box, b: Box) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const joined = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

/** 重なる四角を 1 つにまとめる（重ならない四角だけに）。多すぎれば、近いものどうしも。 */
export function mergeBoxes(list: Box[], max = MAX_BOXES): Box[] {
  const apart = (boxes: Box[]): Box[] => {
    let now = boxes;
    for (;;) {
      const out: Box[] = [];
      for (const b of now) {
        const i = out.findIndex((x) => hit(x, b));
        if (i < 0) out.push(b);
        else out[i] = joined(out[i], b);
      }
      if (out.length === now.length) return out;
      now = out;
    }
  };
  let out = apart(list);
  for (let cell = 0.25; out.length > max; cell *= 2) {
    const cells = new Map<string, Box>();
    for (const b of out) {
      const k = `${Math.floor((b[0] + b[2]) / 2 / cell)},${Math.floor((b[1] + b[3]) / 2 / cell)}`;
      const had = cells.get(k);
      cells.set(k, had ? joined(had, b) : b);
    }
    out = apart([...cells.values()]);
  }
  return out;
}

/** AOI のまわり km を囲む四角（少し広く）。clip: 経度 -180〜180・緯度 -90〜90 に切る。 */
export function aoiBoxes(list: string, km: number, clip = true): Box[] {
  const boxes = aoiOf(list, km).targets.map(({ box: [w, s, e, n] }): Box => [w - MARGIN, s - MARGIN, e + MARGIN, n + MARGIN]);
  return mergeBoxes(clip ? boxes.map(([w, s, e, n]): Box => [Math.max(w, -180), Math.max(s, -90), Math.min(e, 180), Math.min(n, 90)]).filter(([w, s, e, n]) => w < e && s < n) : boxes);
}

/** 四角の印（送る条件の文字の中に置く。located が query の geometry に変える）。 */
const markOf = (name: string, boxes: Box[]): string => (boxes.length ? `${name}('${boxes.map((b) => b.map((v) => Number(v.toFixed(5))).join(" ")).join(", ")}')` : "1=0");
export const aoiMark = (boxes: Box[]): string => markOf("MIKAGE_AOI", boxes);
/** 形のまわりの四角の印（cover.ts の cover）。 */
export const nearMark = (boxes: Box[]): string => markOf("MIKAGE_NEAR", boxes);
const MARK = /MIKAGE_(AOI|NEAR)\('([^']*)'\)/g;
const boxesIn = (text: string): Box[] => text.split(",").map((b) => b.trim().split(/\s+/).map(Number) as Box);

/** 印の四角の数。 */
export const placesIn = (marks: string[]): number => marks.reduce((n, m) => n + [...m.matchAll(MARK)].reduce((k, x) => k + boxesIn(x[2]).length, 0), 0);

const isMark = (t: Tok[]) => t.length === 4 && t[0][0] === "word" && (t[0][1] === "MIKAGE_AOI" || t[0][1] === "MIKAGE_NEAR") && t[2][0] === "str";

const size = (boxes: Box[]) => boxes.reduce((n, [w, s, e, north]) => n + (e - w) * (north - s), 0);

/**
 * 条件に合う行がかならず触れる四角（決まらなければ null。[] はどの行も合わない）。points: 点だけのレイヤー。2 つの範囲の両方に触れる行は、
 * 点なら重なる所にあるが、面・線は重なる所にあるとは限らない（2 つの港にまたがる画像など）ので、狭いほうの範囲だけで絞る。
 */
function region(toks: Tok[], points: boolean): Box[] | null {
  /** 括弧の外の word（AND・OR）で分ける。 */
  const split = (word: string): Tok[][] => {
    const out: Tok[][] = [[]];
    let depth = 0;
    for (const t of toks) {
      if (is(t, "punct", "(")) depth++;
      else if (is(t, "punct", ")")) depth--;
      if (depth === 0 && is(t, "kw", word)) out.push([]);
      else out[out.length - 1].push(t);
    }
    return out;
  };
  const either = split("OR");
  if (either.length > 1) {
    const all = either.map((x) => region(x, points));
    return all.includes(null) ? null : (all.flat() as Box[]);
  }
  // BETWEEN a AND b も分かれるが、その切れに印はない
  const both = split("AND");
  if (both.length > 1) {
    const all = both.map((x) => region(x, points)).filter((x): x is Box[] => x !== null);
    return all.length ? all.reduce((x, y) => (!points || x.length * y.length > 40_000 ? (size(x) <= size(y) ? x : y)
      : x.flatMap((a) => y.filter((b) => hit(a, b)).map((b): Box => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])])))) : null;
  }
  if (isMark(toks)) return boxesIn(toks[2][1].slice(1, -1));
  let depth = 0;
  const end = toks.findIndex((t) => (depth += Number(is(t, "punct", "(")) - Number(is(t, "punct", ")"))) === 0);
  return is(toks[0], "punct", "(") && end === toks.length - 1 ? region(toks.slice(1, -1), points) : null;
}

/**
 * 送る条件の文字 → query に渡すもの（四角の印があれば geometry に。OR の中などで四角が決まらなければ、その条件は送らない）。
 * points: 点だけのレイヤー（region）。
 */
export function located(where: string, points = false): Record<string, string> {
  if (!where.includes("MIKAGE_AOI(") && !where.includes("MIKAGE_NEAR(")) return { where };
  const plain = where.replace(MARK, "1=1");
  const toks = tokens(where);
  const boxes = toks && region(toks, points);
  if (!boxes) return { where: plain };
  if (!boxes.length) return { where: "1=0" };
  return {
    where: plain, geometry: JSON.stringify({ rings: outline(fewer(boxes)), spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryPolygon",
    spatialRel: "esriSpatialRelIntersects", inSR: "4326",
  };
}

/** 送る条件の文字を人の言葉に（「読み込み計画」）。 */
export const aoiWords = (where: string): string => where.replace(MARK, (_m, kind: string, text: string) => {
  const boxes = boxesIn(text);
  const [w, s, e, n] = boxes[0].map((v) => v.toFixed(2));
  return `SHAPE が${kind === "AOI" ? " AOI を" : "形のまわりを"}囲む四角（経度 ${w}〜${e}・緯度 ${s}〜${n}${boxes.length > 1 ? ` ほか ${boxes.length - 1} か所` : ""}）に重なる`;
});
