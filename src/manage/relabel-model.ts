// 「記録の付け直し」の決まり（DOM・窓口なし）: 条件の札と言い方、MIKAGE に渡す条件、対象物の並べ替え、絵の広さ、新しい分類の上の分類。
import { partsOf } from "../core/zone";
import type { ViewQuery } from "../dash/views";
import { AUTO_SPAN, chipQuery } from "../dash/views/obs-flow";
import type { ChangeKind } from "./api";
import type { Area, ClassPreview, Found, Item, Line, RelabelPreview, Where, WordPreview } from "./relabel-api";
import { NO_WORD, type Tree, count, joined, keyOf, leafOf, pathOf, shown } from "./model";

// ---- 付け直すもの --------------------------------------------------------------------------------------------

/** 分類は対象物ごと、活動は記録ごとに付け直す（活動は画像ごとにちがうため）。 */
export type What = "class" | "word";
export type SortKey = "length" | "last" | "rows" | "name" | "activity" | "area" | "observer";
export interface Kind {
  kind: ChangeKind; label: string;
  /** 並べるもの（「対象物 3 個」「記録 3 件」）。 */
  noun: string; unit: string;
  /** 並べ替え（はじめのものが既定）と、既定の見せ方。 */
  sorts: [SortKey, string][]; look: "cards" | "table";
}
export const KIND_OF: Record<What, Kind> = {
  class: { kind: "CLASS_RELABEL", label: "分類", noun: "対象物", unit: "個", look: "cards", sorts: [["length", "長さ"], ["last", "撮像日時"], ["rows", "記録の件数"], ["name", "名前"]] },
  word: { kind: "ACTIVITY_RELABEL", label: "活動", noun: "記録", unit: "件", look: "table", sorts: [["last", "撮像日時"], ["name", "対象物"], ["activity", "今の活動"], ["area", "地域"], ["observer", "記録者"], ["length", "長さ"]] },
};
/** 一覧の 1 つ（対象物か、記録）。 */
export type Row = Item & Partial<Pick<Line, "activity" | "area" | "observer">>;
export const rowsOf = (v: Found): Row[] => v.things ?? (v.records ?? []).map((x) => ({ ...x, rows: 1 }));

// ---- 条件 --------------------------------------------------------------------------------------------------

/** 条件の種類（札の並び）。 */
export type Key = "records" | "classes" | "activities" | "time" | "areas" | "length" | "satellites" | "observers" | "confidences" | "text";
export const KEYS: readonly Key[] = ["records", "classes", "activities", "time", "areas", "length", "satellites", "observers", "confidences", "text"];
export const LABEL: Record<Key, string> = { records: "SQL の結果", classes: "分類", activities: "活動", time: "撮像日時", areas: "地域", length: "長さ", satellites: "衛星", observers: "記録者", confidences: "確度", text: "文字" };

/** 選んでいる条件。areas は areaKeys の鍵（地域の番号は、読み直すと変わるため）。to は、その日の終わり（0:00 の直前まで）。 */
export interface Conds {
  classes: string[]; below: boolean; activities: string[]; from: number | null; to: number | null; areas: string[]; min: number | null; max: number | null;
  satellites: string[]; observers: string[]; confidences: string[]; text: string;
  /** SQL の結果から渡された記録の ID。 */
  records: string[];
}
export const NONE: Conds = { classes: [], below: false, activities: [], from: null, to: null, areas: [], min: null, max: null, satellites: [], observers: [], confidences: [], text: "", records: [] };

export function has(c: Conds, key: Key): boolean {
  if (key === "time") return c.from !== null || c.to !== null;
  if (key === "length") return c.min !== null || c.max !== null;
  return key === "text" ? Boolean(c.text.trim()) : c[key].length > 0;
}
export const any = (c: Conds): boolean => KEYS.some((k) => has(c, k));
const FIELDS: Partial<Record<Key, (keyof Conds)[]>> = { classes: ["classes", "below"], time: ["from", "to"], length: ["min", "max"] };
export const without = (c: Conds, key: Key): Conds => ({ ...c, ...Object.fromEntries((FIELDS[key] ?? [key as keyof Conds]).map((f) => [f, NONE[f]])) });

/** 地域の鍵 → 地域（同じ種類・同じ名前のものは、何番目か）。 */
export function areaKeys(areas: readonly Area[]): Map<string, Area> {
  const out = new Map<string, Area>();
  for (const a of areas) {
    const name = `${a.kind}\n${a.name}`;
    let key = name;
    for (let n = 2; out.has(key); n++) key = `${name}\n${n}`;
    out.set(key, a);
  }
  return out;
}

/** 条件のおかしい所（"" はなし）。 */
export function wrongOf(c: Conds, areas: ReadonlyMap<string, Area>): string {
  if (c.from !== null && c.to !== null && c.from > c.to) return "撮像日時の始まりが終わりより後";
  if (c.min !== null && c.max !== null && c.min > c.max) return "長さの下限が上限より大";
  const gone = c.areas.filter((k) => !areas.has(k)).map((k) => k.split("\n")[1]);
  return gone.length ? `今の登録にない地域: ${gone.join("、")}` : "";
}

/** MIKAGE に渡す条件（1 つもなければ null）。 */
export function whereOf(c: Conds, areas: ReadonlyMap<string, Area>): Where | null {
  if (!any(c)) return null;
  const some = <T>(list: T[]): T[] | undefined => (list.length ? list : undefined);
  const w: Where = {
    classes: some(c.classes), below: c.classes.length && c.below ? true : undefined, activities: some(c.activities),
    from: c.from ?? undefined, to: c.to === null ? undefined : c.to + 1000, areas: some(c.areas.flatMap((k) => areas.get(k)?.id ?? [])),
    length: has(c, "length") ? { ...(c.min === null ? {} : { min: c.min }), ...(c.max === null ? {} : { max: c.max }) } : undefined,
    satellites: some(c.satellites), observers: some(c.observers), confidences: some(c.confidences), text: c.text.trim() || undefined, records: some(c.records),
  };
  return JSON.parse(JSON.stringify(w)) as Where;
}

/** 空の値の言い方。 */
export const EMPTY: Partial<Record<Key, string>> = { activities: NO_WORD, satellites: "衛星なし", observers: "記録者なし", confidences: "確度なし" };

const day = (ms: number, year = true): string => { const p = partsOf(ms); return `${year ? `${p.year}/` : ""}${p.month}/${p.day}`; };
/** 期間（「2026/1/1 から」「2026/1/1 〜 3/31」）。 */
export function days(from: number | null, to: number | null): string {
  if (from === null) return to === null ? "" : `${day(to)} まで`;
  return to === null ? `${day(from)} から` : day(from) === day(to) ? day(from) : `${day(from)} 〜 ${day(to, partsOf(from).year !== partsOf(to).year)}`;
}

/** 札の言葉。 */
export function wordsOfCond(c: Conds, key: Key, tree: Tree): string {
  if (key === "time") return days(c.from, c.to);
  if (key === "length") return c.min === null ? `${c.max} m 以下` : c.max === null ? `${c.min} m 以上` : `${c.min} 〜 ${c.max} m`;
  if (key === "text") return `「${c.text.trim()}」`;
  if (key === "records") return `${count(c.records.length)} 件`;
  if (key === "areas") return joined(c.areas.map((k) => k.split("\n")[1]));
  if (key !== "classes") return joined(c[key].map((x) => x || EMPTY[key]!));
  const nodes = c.classes.flatMap((id) => tree.ids.get(id) ?? []);
  const names = nodes.length === 1 ? nodes[0].say : joined(nodes.map((n) => n.name));
  // 下に分類があるときだけ、下も入れるかを言う
  return nodes.some((n) => n.below.length) ? `${names} ${c.below ? "と下の分類" : "だけ"}` : names;
}

/** 渡した記録のうち、一覧に入らなかったもの（ほかの条件があれば、そのために外れたのか分からないので言わない）。 */
export function outOf(where: Where, total: number, what: What): string {
  const given = Object.keys(where).join() === "records" ? where.records!.length : 0;
  return given > total ? `渡した ${count(given)} 件のうち ${count(given - total)} 件は対象外（${what === "word" ? "削除済み・消失・不可" : "削除済み"}）` : "";
}

// ---- 一覧 --------------------------------------------------------------------------------------------------

const compare = new Intl.Collator("ja", { numeric: true }).compare;
const TEXTS = new Set<SortKey>(["name", "activity", "area", "observer"]);
/** 文字で並べるもの（あいうえお順がふつうの向き）。 */
export const isText = (key: SortKey): boolean => TEXTS.has(key);
/** 並べ替え（数は大きい順・新しい順、文字はあいうえお順。back は逆。空のものは、いつも後ろ）。 */
export function sorted(list: readonly Row[], key: SortKey, back = false): Row[] {
  const way = back ? -1 : 1;
  const by = (a: Row, b: Row): number => {
    const [x, y] = [a[key] ?? "", b[key] ?? ""];
    if (x === "" || y === "") return Number(x === "") - Number(y === "");
    return way * (typeof x === "number" && typeof y === "number" ? y - x : compare(String(x), String(y)));
  };
  return [...list].sort((a, b) => by(a, b) || compare(a.name, b.name));
}
/** 押したもの（from があれば、そこから id までを、id の新しい様子にそろえる。Shift を押しながら）。 */
export function flipped(now: ReadonlySet<string>, order: readonly string[], id: string, from: string): Set<string> {
  const next = new Set(now);
  const on = !now.has(id);
  const [a, b] = [order.indexOf(from), order.indexOf(id)];
  for (const x of a < 0 ? [id] : order.slice(Math.min(a, b), Math.max(a, b) + 1)) { if (on) next.add(x); else next.delete(x); }
  return next;
}

/** 絵の広さ（m）: 対象物が横でも縦でも、枠（横長）に収まる広さ。長さがなければ既定。 */
const TIMES = 1.7;
export const spanFor = (length: number | null): number => (length ? Math.round(Math.min(AUTO_SPAN.most, Math.max(AUTO_SPAN.least, length * TIMES))) : AUTO_SPAN.none);
/** 絵の問い（MIKAGE の obs_flow/chip）。切り出せなければ、その理由。 */
export function shotOf(t: Row, px: number): ViewQuery | string {
  const r = t.record;
  if (!r) return "在の記録なし";
  if (r.lon === null || r.lat === null) return "位置なし";
  return chipQuery({ lon: r.lon, lat: r.lat, image: r.imageId, imageName: r.imageName, file: r.imageFile, px: r.pixelX, py: r.pixelY }, spanFor(t.length), px, false) ?? "画像なし";
}

// ---- 付け直す先 ----------------------------------------------------------------------------------------------

/** 新しい分類の、はじめの上の分類の名前（""は大分類として）: 選んだ対象物の分類が 1 つなら、その上（大分類なら、それ自身）。いくつもあれば、みなに共通の上。 */
export function parentFor(kinds: readonly string[]): string {
  const paths = [...new Set(kinds)].map(pathOf);
  if (!paths.length) return "";
  if (paths.length === 1) return keyOf(paths[0].slice(0, Math.max(1, paths[0].length - 1)));
  const least = Math.min(...paths.map((p) => p.length));
  let n = 0;
  while (n < least && paths.every((p) => p[n] === paths[0][n])) n++;
  return keyOf(paths[0].slice(0, n));
}

export const isWord = (p: RelabelPreview): p is WordPreview => "unlisted" in p;
/** 書き換えるものの下に書くこと。 */
export function notesOf(p: RelabelPreview): string[] {
  if (isWord(p)) {
    return [
      p.gone ? `条件に合わなくなった記録 ${count(p.gone)} 件は変えない（ほかの人が先に変更）` : "",
      p.same ? `すでに「${p.after}」の記録 ${count(p.same)} 件は、そのまま` : "",
    ].filter(Boolean);
  }
  const after = leafOf(p.after);
  const { individuals: own, made } = p;
  const copied = made ? [made.activities.length ? `活動（${made.activities.join("・")}）` : "", made.plan ? "平面図" : ""].filter(Boolean).join("と") : "";
  return [
    made && copied ? `新しい分類「${made.name}」に、「${leafOf(made.from)}」の${copied}を写す` : "",
    own.things ? `選んでいない対象物 ${count(own.things)} 個も、同じ個体なので一緒に付け直す` : "",
    p.gone ? `条件に合わなくなった対象物 ${count(p.gone)} 個は変えない（ほかの人が先に変更）` : "",
    p.same ? `すでに「${after}」の対象物 ${count(p.same)} 個は、そのまま` : "",
    p.mixed.length ? `変えない対象物（別の個体の記録がまざる）: ${p.mixed.join("、")}` : "",
    p.deleted ? `観測記録のうち ${count(p.deleted)} 件は削除済み（復元したときのために書き換え）` : "",
  ].filter(Boolean);
}
/** 条件の外の記録も付け直すかの、欄の様子（null は、条件の外に記録がないので出さない）。locked: 外しても全部付け直すので、選べない。 */
export function restOf(p: ClassPreview, rest: boolean): { locked: boolean; text: string } | null {
  const { rows, from, to, forced, left } = p.rest;
  if (!rows && !left) return null;
  const whole = "登録のある個体と、大分類が変わる対象物";
  if (left) return { locked: false, text: [`条件の外の ${count(left)} 件は変えない`, rows ? `${whole}${forced ? `（${count(forced)} 個）` : ""}の ${count(rows)} 件は付け直す` : ""].filter(Boolean).join("。") };
  const locked = !rest || (forced > 0 && forced >= p.things);
  const some = `${count(p.total)} 件のうち ${count(rows)} 件${from === null ? "" : `（${days(from, to)}）`}`;
  return { locked, text: locked ? `${some}。${whole}は、すべて付け直す` : some };
}
/** 付け直す先の活動が、活動の一覧にない分類（"" はなし）。 */
export const unlistedOf = (p: WordPreview): string => (p.unlisted.length ? `「${p.after}」が活動の一覧にない分類: ${joined(p.unlisted.map((x) => `${shown(x.kind)}（${count(x.rows)} 件）`))}。付け直しても、一覧には足さない` : "");
/** 通報の条件 1 つの言い方。 */
export const ruleWords = (kind: string, activities: string): string => `${shown(kind)}${activities && activities !== "*" ? `・${activities}` : ""}`;
