// ダッシュボードの表示の部品「空間・時空間の分析」の中身（DOM なし。単体テストが読む）。
// 地図の画面の「分析」（src/ui/map/analysis.ts）と同じ 7 つの分析を、パネルのデータの行（ほかのパネルの選択で絞ったもの）で計算する。
// 計算は分析のワーカー（src/stats/worker.ts）。ここは、行 → 点（平面 m）・時刻・種類と、答え → 元の行（選んでほかのパネルを絞る）。
// 地図の画面との違い: 範囲は点を囲む形（凸包）だけ、期間はダッシュボードの期間・選択で絞ったもの（時間の帯は使わない）。
import { columnRoles, autoLayer, type Place } from "../../map/spec";
import { centerOf, geometryOf, type AreaShapes } from "../../map/build";
import { timeOf, DAY } from "../../map/time";
import { msAt, partsOf, valueText } from "../../core/zone";
import { Win, convexHull, fromPlane, mercatorToLonLat, originOf, pairsWithin, toPlane, type Origin, type Ring } from "../../stats/geom";
import { defaultRs, type KResult } from "../../stats/kfunc";
import type { KnoxResult, MantelResult } from "../../stats/knox";
import { HOT_LABEL, patternName, type Cube, type Emerging } from "../../stats/hotspot";
import type { CoResult, ItemResult } from "../../stats/colocation";
import { AN_LABEL, AN_ORDER, DEFAULT_PARAMS, type AnKind, type AnParams } from "../../stats/params";
import type { Job } from "../../stats/worker";
import type { LayerSpec } from "../../map/spec";

/** 部品の見え方（p.view.opts）: 地図の画面の分析の条件（層・範囲・時間の帯は除く）と、時刻の列（"" は自動）。 */
export type SpatialOpts = Omit<AnParams, "layer" | "area" | "onlyWindow"> & { time: string };

/** 既定はホットスポット（パネルを足してすぐに地図が出る）。 */
export const SPATIAL_DEFAULT: SpatialOpts = (() => {
  const { layer: _l, area: _a, onlyWindow: _w, ...rest } = DEFAULT_PARAMS;
  return { ...rest, kind: "hotspot", time: "" };
})();

/** 読み込んだ見え方 → 条件（型の合わないところは既定のまま）。 */
export function spatialOpts(v: Record<string, unknown> | undefined): SpatialOpts {
  const out: SpatialOpts = { ...SPATIAL_DEFAULT };
  const o = out as unknown as Record<string, unknown>;
  for (const [k, d] of Object.entries(SPATIAL_DEFAULT)) {
    const x = v?.[k];
    if (typeof x === typeof d && (typeof x !== "number" || Number.isFinite(x))) o[k] = x;
  }
  if (!AN_ORDER.includes(out.kind)) out.kind = SPATIAL_DEFAULT.kind;
  if (out.shape !== "hex" && out.shape !== "square") out.shape = "hex";
  if (out.stepUnit !== "hour" && out.stepUnit !== "day") out.stepUnit = "day";
  return out;
}

/** 時刻が要る分析。 */
export const needsTime = (o: SpatialOpts) => o.kind === "knox" || o.kind === "mantel" || o.kind === "hotspot" || o.kind === "emerging" || (o.kind === "coloc" && o.dtDays > 0);
/** 位置が要る分析（まとまりの共起は位置なし）。 */
export const needsPlace = (k: AnKind) => k !== "items";
/** 種類の列が要る分析。 */
export const needsType = (k: AnKind) => k === "coloc" || k === "items";

/** まとまりの列を「時刻の列の日」にするときの印（"day:IMAGE_TIME"。地図の画面と同じ）。 */
export const DAY_PREFIX = "day:";

const textOf = (v: unknown) => (v === null || v === undefined || v === "" ? "" : String(v));
const fmt = (n: number) => n.toLocaleString("ja-JP");
const numList = (s: string) => [...new Set(s.split(/[,\s、]+/).map(Number).filter((v) => Number.isFinite(v) && v > 0))].sort((a, b) => a - b);
const round = (v: number, d: number) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);

// ---- 列の見当 -----------------------------------------------------------------------------------------

/** 位置の列（地図のパネルの自動と同じ: SHAPE・経度と緯度・地域の ID）。なければ理由。 */
export function placeOf(columns: string[], rows: unknown[][]): Place | string {
  const auto = autoLayer("分析", columns, rows);
  return typeof auto === "string" ? auto : auto.place;
}

/** 時刻の列（決めた列 → データの日時の列 → 日時らしい列）。なければ ""。 */
export function timeColumn(columns: string[], rows: unknown[][], chosen: string, dataTime: string): string {
  if (chosen && columns.includes(chosen)) return chosen;
  if (dataTime && columns.includes(dataTime)) return dataTime;
  return columnRoles(columns, rows).time[0] ?? "";
}

const KIND_NAME = /(^|_)(KIND|TYPE|CLASS|CATEGORY|CLASS_NAME|TOP_CLASS)$|種類|種別|分類|大分類/i;

/** 種類の列の見当（2〜30 種類の文字の列。種類らしい名前を先に。ID の列は除く）。 */
export function guessType(columns: string[], rows: unknown[][]): string {
  const roles = columnRoles(columns, rows);
  let best = "", score = Infinity;
  for (const c of roles.text) {
    if (/(_ID|^ID)$/i.test(c) || /^SHAPE$/i.test(c)) continue;
    const i = columns.indexOf(c);
    const seen = new Set<string>();
    for (let k = 0; k < rows.length && k < 3000; k++) {
      const v = textOf(rows[k][i]);
      if (v) seen.add(v);
      if (seen.size > 30) break;
    }
    if (seen.size < 2 || seen.size > 30) continue;
    const s = (KIND_NAME.test(c) ? 0 : 100) + seen.size;
    if (s < score) [best, score] = [c, s];
  }
  return best;
}

/** まとまりの列の見当（画像 ID、なければ時刻の列の日）。 */
export function guessGroup(columns: string[], time: string): string {
  const img = columns.find((c) => /^IMAGE_ID$/i.test(c)) ?? columns.find((c) => /IMAGE|画像/i.test(c) && !/TIME|日時/i.test(c));
  return img ?? (time ? `${DAY_PREFIX}${time}` : "");
}

/** 列の値（多い順、上限つき）。 */
export function valuesOf(columns: string[], rows: unknown[][], col: string, limit = 200): [string, number][] {
  const i = columns.indexOf(col);
  if (i < 0) return [];
  const count = new Map<string, number>();
  for (const r of rows) {
    const v = textOf(r[i]);
    if (v) count.set(v, (count.get(v) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).slice(0, limit);
}

// ---- 計算の準備 ---------------------------------------------------------------------------------------

/** 分析の答え（地図の画面の AnValue と同じ形。ホットスポットは格子の平面の原点も）。 */
export type SpatialValue =
  | { kind: "k"; k: KResult; aLabel: string; bLabel: string }
  | { kind: "knox"; knox: KnoxResult }
  | { kind: "mantel"; mantel: MantelResult }
  | { kind: "hotspot" | "emerging"; cube: Cube; emerging: Emerging | null; stepMs: number }
  | { kind: "coloc"; co: CoResult; names: string[] }
  | { kind: "items"; items: ItemResult; names: string[]; baskets: number[][]; codes: Int32Array };

/** 計算に使った点（平面 m）と、それぞれの元の行（パネルの答えの行の番号）。 */
export interface Plane {
  rows: number[];
  x: Float64Array;
  y: Float64Array;
  t: Float64Array;
  o: Origin;
}

/** ワーカーに渡す仕事と、答えを受け取ったときの形づくり。 */
export interface Prepared {
  job: Job;
  plane: Plane;
  note: string;
  finish: (out: unknown) => SpatialValue;
}

/** 計算が終わった答え（パネルが持つ。どの行からかも）。 */
export interface SpatialResult {
  opts: SpatialOpts;
  value: SpatialValue;
  plane: Plane;
  note: string;
  seconds: number;
}

/** 行 → 代表の点（経度・緯度）と時刻（なければ NaN）。 */
function pick(columns: string[], rows: unknown[][], place: Place, tcol: string, areas: AreaShapes | undefined, filter?: (row: unknown[]) => boolean) {
  const idx = (c: string) => columns.indexOf(c);
  const ti = tcol ? idx(tcol) : -1;
  const out = { rows: [] as number[], lon: [] as number[], lat: [] as number[], t: [] as number[], noPlace: 0 };
  rows.forEach((r, i) => {
    if (filter && !filter(r)) return;
    const g = geometryOf(place, r, idx, areas);
    if (!g) {
      out.noPlace++;
      return;
    }
    const [x, y] = centerOf(g);
    const [lon, lat] = mercatorToLonLat(x, y);
    out.rows.push(i);
    out.lon.push(lon);
    out.lat.push(lat);
    out.t.push(ti >= 0 ? timeOf(r[ti]) ?? NaN : NaN);
  });
  return out;
}

/** 点を平面にし、範囲（点を囲む凸包）を決める。 */
function toPlaneSet(p: { rows: number[]; lon: number[]; lat: number[]; t: number[] }): Plane & { win: Win } {
  if (!p.rows.length) throw new Error("位置を取得可能な行なし");
  const o = originOf(p.lon, p.lat);
  const x = new Float64Array(p.rows.length), y = new Float64Array(p.rows.length);
  p.lon.forEach((lon, i) => { [x[i], y[i]] = toPlane(lon, p.lat[i], o); });
  const hull = convexHull(x, y);
  if (hull.length < 3) throw new Error("点が一直線に並ぶため、範囲（凸包）の作成不可");
  return { rows: p.rows, x, y, t: Float64Array.from(p.t), o, win: new Win([hull]) };
}

const EMPTY_PLANE: Plane = { rows: [], x: new Float64Array(0), y: new Float64Array(0), t: new Float64Array(0), o: { lon0: 0, lat0: 0 } };

/**
 * 分析の仕事を作る（足りないもの・計算できない理由は Error）。
 * place: 位置の列（まとまりの共起は null でよい）。tcol: 時刻の列（"" はなし）。
 */
export function prepare(o: SpatialOpts, columns: string[], rows: unknown[][], place: Place | null, tcol: string, areas?: AreaShapes): Prepared {
  const seed = Math.max(0, Math.floor(o.seed)) || 1;
  const nsim = Math.max(0, Math.floor(o.nsim));
  const col = (c: string) => columns.indexOf(c);
  if (needsTime(o) && !tcol) throw new Error(`「${AN_LABEL[o.kind]}」には時刻が必要。「編集…」で時刻の列を選択`);
  if (!rows.length) throw new Error("行なし（他のパネルの選択・期間を確認）");

  if (o.kind === "items") {
    const byDay = o.groupCol.startsWith(DAY_PREFIX);
    const gi = col(byDay ? o.groupCol.slice(DAY_PREFIX.length) : o.groupCol), ti = col(o.typeCol);
    if (gi < 0 || ti < 0) throw new Error("まとまりの列と種類の列を選択（「編集…」）");
    const groupOf = (v: unknown) => {
      if (!byDay) return textOf(v);
      const t = timeOf(v);
      return t === null ? "" : valueText(t).slice(0, 10);
    };
    const names: string[] = [];
    const code = new Map<string, number>();
    const codes = new Int32Array(rows.length).fill(-1);
    const byGroup = new Map<string, number>();
    const baskets: number[][] = [];
    const basketRows: number[][] = [];
    rows.forEach((r, i) => {
      const g = groupOf(r[gi]), k = textOf(r[ti]);
      if (!g || !k) return;
      let c = code.get(k);
      if (c === undefined) {
        c = names.length;
        code.set(k, c);
        names.push(k);
      }
      codes[i] = c;
      let b = byGroup.get(g);
      if (b === undefined) {
        b = baskets.length;
        byGroup.set(g, b);
        baskets.push([]);
        basketRows.push([]);
      }
      baskets[b].push(c);
      basketRows[b].push(i);
    });
    if (!baskets.length) throw new Error("まとまりの列と種類の列の両方に値のある行なし");
    return {
      job: { op: "items", input: { baskets, names, minSupport: o.minSupport, minConfidence: o.minConfidence, maxSize: o.maxSize } },
      plane: EMPTY_PLANE,
      note: `まとまり ${fmt(baskets.length)}・種類 ${fmt(names.length)}`,
      finish: (out) => ({ kind: "items", items: out as ItemResult, names, baskets: basketRows, codes }),
    };
  }

  if (!place) throw new Error("位置の列なし。SHAPE・経度と緯度・地域の ID のいずれかの列のあるデータを選択");

  if (o.kind === "k") {
    const ai = col(o.typeCol);
    if (o.a && ai < 0) throw new Error("A を値で指定するには、種類の列を選択");
    const isA = (r: unknown[]) => !o.a || textOf(r[ai]) === o.a;
    let isB: ((r: unknown[]) => boolean) | null = null;
    let bLabel = "";
    if (o.b.startsWith("v:")) {
      const v = o.b.slice(2);
      if (ai < 0) throw new Error("B を値で指定するには、種類の列を選択");
      if (v === o.a) throw new Error("A と B に同じ値を選択中（A どうしなら B を「なし」に）");
      isB = (r) => textOf(r[ai]) === v;
      bLabel = v;
    }
    const A = pick(columns, rows, place, "", areas, isA);
    const B = isB ? pick(columns, rows, place, "", areas, isB) : { rows: [], lon: [], lat: [], t: [] };
    const pl = toPlaneSet({ rows: [...A.rows, ...B.rows], lon: [...A.lon, ...B.lon], lat: [...A.lat, ...B.lat], t: [...A.t, ...B.t] });
    const type = Uint8Array.from(pl.rows, (_r, i) => (i < A.rows.length ? 0 : 1));
    const rs = defaultRs(pl.win, 40, o.rmax > 0 ? o.rmax : undefined);
    const aLabel = o.a || "すべての行";
    return {
      job: { op: "k", win: pl.win.rings, input: { x: pl.x, y: pl.y, type, mode: isB ? "cross" : "uni", rs, nsim, seed } },
      plane: pl,
      note: `A ${fmt(A.rows.length)} 点${isB ? `・B ${fmt(B.rows.length)} 点` : ""}・範囲 ${(pl.win.area / 1e6).toLocaleString("ja-JP", { maximumFractionDigits: 1 })} km²`,
      finish: (out) => ({ kind: "k", k: out as KResult, aLabel, bLabel }),
    };
  }

  // ここからは 1 つの点の集まり（時刻が要るものは、時刻のない行を外す）
  const all = pick(columns, rows, place, tcol, areas);
  const keep = needsTime(o) ? all.rows.map((_r, i) => i).filter((i) => Number.isFinite(all.t[i])) : all.rows.map((_r, i) => i);
  const noTime = all.rows.length - keep.length;
  const pl = toPlaneSet({ rows: keep.map((i) => all.rows[i]), lon: keep.map((i) => all.lon[i]), lat: keep.map((i) => all.lat[i]), t: keep.map((i) => all.t[i]) });
  const dropped = [all.noPlace ? `位置のない ${fmt(all.noPlace)} 行` : "", noTime ? `時刻のない ${fmt(noTime)} 点` : ""].filter(Boolean).join("・");
  const used = `${fmt(pl.x.length)} 点${dropped ? `（${dropped}を除外）` : ""}`;

  if (o.kind === "knox") {
    const ds = numList(o.dsList), dt = numList(o.dtList).map((d) => d * DAY);
    if (!ds.length || !dt.length) throw new Error("場所の近さ（m）と時間の近さ（日）を 1 つ以上入力");
    if (ds.length * dt.length > 64) throw new Error("近さの組み合わせは 64 まで");
    return { job: { op: "knox", input: { x: pl.x, y: pl.y, t: pl.t, ds, dt, nsim, seed } }, plane: pl, note: used, finish: (out) => ({ kind: "knox", knox: out as KnoxResult }) };
  }
  if (o.kind === "mantel") {
    return {
      job: { op: "mantel", input: { x: pl.x, y: pl.y, t: pl.t, nsim, seed, maxN: Math.max(10, Math.floor(o.maxN)) } }, plane: pl, note: used,
      finish: (out) => ({ kind: "mantel", mantel: out as MantelResult }),
    };
  }
  if (o.kind === "hotspot" || o.kind === "emerging") {
    const wi = o.weight ? col(o.weight) : -1;
    const w = wi >= 0 ? Float64Array.from(pl.rows, (r) => { const v = Number(rows[r][wi]); return Number.isFinite(v) ? v : 0; }) : null;
    const stepMs = o.step * (o.stepUnit === "hour" ? 3600000 : DAY);
    if (!(stepMs > 0)) throw new Error("時間の幅は 0 より大きい値で入力");
    let tmax = -Infinity;
    for (const t of pl.t) tmax = Math.max(tmax, t);
    // 最後の箱が最後の点の日（時間）の終わりで終わるように
    const d = partsOf(tmax);
    const end = o.stepUnit === "day" ? msAt(d.year, d.month, d.day + 1) : msAt(d.year, d.month, d.day, d.hour + 1);
    const cell = o.cellKm * 1000;
    if (!(cell > 0)) throw new Error("格子の大きさは 0 より大きい値で入力");
    const near = o.nearKm > 0 ? o.nearKm * 1000 : cell * 1.01;
    const kind = o.kind;
    return {
      job: { op: "hotspot", input: { x: pl.x, y: pl.y, t: pl.t, w, cell, shape: o.shape, step: stepMs, end, near, back: Math.max(0, Math.floor(o.back)) }, emerging: kind === "emerging" },
      plane: pl,
      note: used,
      finish: (out) => {
        const v = out as { cube: Cube; emerging: Emerging | null };
        return { kind, cube: v.cube, emerging: v.emerging, stepMs };
      },
    };
  }
  // 共起（場所）
  const ti = col(o.typeCol);
  if (ti < 0) throw new Error("種類の列を選択（「編集…」）");
  const names: string[] = [];
  const code = new Map<string, number>();
  const type = new Uint8Array(pl.rows.length).fill(255);
  pl.rows.forEach((r, i) => {
    const v = textOf(rows[r][ti]);
    if (!v) return;
    let c = code.get(v);
    if (c === undefined) {
      if (names.length >= 254) return;
      c = names.length;
      code.set(v, c);
      names.push(v);
    }
    type[i] = c;
  });
  return {
    job: { op: "coloc", input: { x: pl.x, y: pl.y, t: o.dtDays > 0 ? pl.t : null, type, names, d: o.dist, dt: o.dtDays > 0 ? o.dtDays * DAY : null, minPI: o.minPI, maxSize: Math.min(4, Math.max(2, Math.floor(o.maxSize))), nsim, seed } },
    plane: pl,
    note: `${used}・種類 ${fmt(names.length)}`,
    finish: (out) => ({ kind: "coloc", co: out as CoResult, names }),
  };
}

// ---- 答え → 元の行（選んでほかのパネルを絞る） -----------------------------------------------------------

const uniq = (xs: number[]) => [...new Set(xs)].sort((a, b) => a - b);

/** 点の時刻の箱（ホットスポットの時間の区切りの番号）。 */
export function stepOf(cube: Cube, stepMs: number, t: number): number {
  return Math.min(cube.T - 1, Math.max(0, Math.floor((t - cube.starts[0]) / stepMs)));
}

/** 格子 l の点の元の行（step: その時間の区切りだけ。null はすべての時間）。 */
export function cellRows(r: SpatialResult, l: number, step: number | null): number[] {
  const v = r.value;
  if (v.kind !== "hotspot" && v.kind !== "emerging") return [];
  const at = v.cube.at;
  const out: number[] = [];
  for (let i = 0; i < r.plane.rows.length; i++) {
    if (at[i] !== l) continue;
    if (step !== null && stepOf(v.cube, v.stepMs, r.plane.t[i]) !== step) continue;
    out.push(r.plane.rows[i]);
  }
  return out;
}

/** 元の行 → 入っている格子（印を付ける格子。step: その時間の区切りの点だけ）。 */
export function cellsOfRows(r: SpatialResult, marked: Set<number>, step: number | null): Set<number> {
  const v = r.value;
  const out = new Set<number>();
  if ((v.kind !== "hotspot" && v.kind !== "emerging") || !marked.size) return out;
  for (let i = 0; i < r.plane.rows.length; i++) {
    if (!marked.has(r.plane.rows[i])) continue;
    if (step !== null && stepOf(v.cube, v.stepMs, r.plane.t[i]) !== step) continue;
    out.add(v.cube.at[i]);
  }
  return out;
}

/** 共起（場所）の組 k の例に入る点の元の行（例が多い組は先頭の例だけ: co.examples）。 */
export function patternRows(r: SpatialResult, k: number): number[] {
  const v = r.value;
  if (v.kind !== "coloc") return [];
  return uniq((v.co.examples[k] ?? []).flatMap((inst) => inst.map((i) => r.plane.rows[i])));
}

/** 共起（まとまり）: 種類の組 items をすべて含むまとまりの、その種類の行。 */
export function setRows(r: SpatialResult, items: number[]): number[] {
  const v = r.value;
  if (v.kind !== "items") return [];
  const want = new Set(items);
  const out: number[] = [];
  for (const rows of v.baskets) {
    const has = new Set(rows.map((i) => v.codes[i]));
    if (!items.every((x) => has.has(x))) continue;
    for (const i of rows) if (want.has(v.codes[i])) out.push(i);
  }
  return uniq(out);
}

/** ノックス検定: 場所が ds m 以内・時間が dt ミリ秒以内の組の点の元の行。 */
export function knoxRows(r: SpatialResult, ds: number, dt: number): number[] {
  const { x, y, t, rows } = r.plane;
  const pairs = pairsWithin(x, y, ds);
  const out: number[] = [];
  for (let k = 0; k < pairs.length; k++) {
    const i = pairs.i[k], j = pairs.j[k];
    if (Math.abs(t[i] - t[j]) <= dt) out.push(rows[i], rows[j]);
  }
  return uniq(out);
}

// ---- 地図に描く格子 -----------------------------------------------------------------------------------

/** 平面の輪 → WKT の POLYGON（経度・緯度）。 */
export function ringWkt(r: Ring, o: Origin): string {
  const pts = [...r, r[0]].map(([x, y]) => fromPlane(x, y, o).map((v) => v.toFixed(7)).join(" "));
  return `POLYGON ((${pts.join(", ")}))`;
}

const cellLayerSpec = (name: string, color: string, colorMode: "hotspot" | "emerging"): LayerSpec => ({
  name, draw: "area", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color, colorMode,
  size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.8, visible: true,
});

/**
 * 格子の層（1 行 1 格子。行の番号 = 格子の番号）。ホットスポットは時間の区切り step の判定、エマージングは場所ごとの種類。
 */
export function cellLayer(r: SpatialResult, step: number): { columns: string[]; rows: unknown[][]; spec: LayerSpec } | null {
  const v = r.value;
  if (v.kind !== "hotspot" && v.kind !== "emerging") return null;
  const c = v.cube;
  const wkts = c.rings.map((ring) => ringWkt(ring, r.plane.o));
  const cellId = (l: number) => `格子 ${l + 1}`;
  if (v.kind === "emerging" && v.emerging) {
    const e = v.emerging;
    return {
      columns: ["格子", "種類", "傾向の z", "傾向の p", "ホットの回数", "コールドの回数", "点の数", "SHAPE"],
      rows: Array.from({ length: c.L }, (_x, l) => {
        let n = 0;
        for (let t = 0; t < c.T; t++) n += c.count[l * c.T + t];
        return [cellId(l), patternName(e.pattern[l], e.hot[l]), round(e.trendZ[l], 3), round(e.trendP[l], 4), e.hotSteps[l], e.coldSteps[l], n, wkts[l]];
      }),
      spec: cellLayerSpec(AN_LABEL.emerging, "種類", "emerging"),
    };
  }
  const s = Math.max(0, Math.min(c.T - 1, step));
  return {
    columns: ["格子", "時間", "点の数", "Gi* の z", "p 値", "段", "判定", "SHAPE"],
    rows: Array.from({ length: c.L }, (_x, l) => {
      const b = l * c.T + s;
      return [cellId(l), valueText(c.starts[s]), c.count[b], round(c.z[b], 3), round(c.p[b], 5), c.level[b], HOT_LABEL[c.level[b]], wkts[l]];
    }),
    spec: cellLayerSpec(AN_LABEL.hotspot, "段", "hotspot"),
  };
}

/** 時間の区切りの言葉（日ごとは日付、時間ごとは日時）。 */
export function stepText(c: Cube, stepMs: number, s: number): string {
  const t = c.starts[Math.max(0, Math.min(c.T - 1, s))];
  return stepMs < DAY ? valueText(t).slice(0, 16) : valueText(t).slice(0, 10);
}

/** 見え方の目印（変われば計算し直す）。 */
export const optsKey = (o: SpatialOpts) => JSON.stringify(o);

/**
 * 行の目印（使う列の値だけ。選択で絞るたびに答えの物が変わっても、中身が同じなら計算し直さない）。
 */
export function rowsKey(columns: string[], rows: unknown[][], used: string[]): string {
  const idx = used.map((c) => columns.indexOf(c)).filter((i) => i >= 0);
  let h = 2166136261 >>> 0;
  const add = (s: string) => {
    for (let k = 0; k < s.length; k++) {
      h ^= s.charCodeAt(k);
      h = Math.imul(h, 16777619) >>> 0;
    }
  };
  for (const r of rows) {
    for (const i of idx) add(textOf(r[i]) + "\u0001");
    add("\u0002");
  }
  return `${rows.length}:${idx.join(",")}:${h.toString(36)}`;
}
