// SQL の「組み立て」の土台: 部品の種類と設定の型・名前の書き方・条件 1 つの SQL。図の変更と SQL は flow.ts、2026-12-28 に足した部品は flow-parts.ts。DOM なし。
import { AGGREGATES, type Figure } from "./builder";
import { TIME_BINS, type TimeBin, binLabel } from "./bins";
import { AnalysisError, type Column } from "./engine";
import { fold, sqlQuote } from "./text";

export type Kind = "table" | "filter" | "aoi" | "columns" | "calc" | "group" | "sort" | "distinct" | "join" | "union" | "near" | PartKind;
/** flow-parts.ts の部品（2026-12-28 に足した 10 個）。 */
export type PartKind = "exists" | "time" | "around" | "class" | "window" | "band" | "pivot" | "fill" | "sky" | "code";
export type Group = "table" | "change" | "unite" | "space";

export interface Pos { x: number; y: number }
export type Op = "eq" | "ne" | "ge" | "gt" | "le" | "lt" | "between" | "recent" | "contains" | "starts" | "in" | "empty" | "filled";
export interface Rule { column: string; op: Op; value: string; value2?: string }
export interface Picked { name: string; as?: string }
export interface Key { left: string; right: string }
/** 右の相手の決め方: 同じ値・重なる・km 以内。 */
export type How = "key" | "intersects" | "near";
export interface Grouped { column: string; bin: TimeBin }
/** 「前後・累計・順位」で足す列。column は値の列（"" は並びの列）、n は何行前・何行の平均。 */
export type What = "prev" | "next" | "diff" | "number" | "rank" | "running" | "moving" | "share" | "size";
export interface Added { what: What; column: string; n: string; name: string }
export interface Band extends Rule { to: string }

export interface Base { id: string; label?: string; pos: Pos }
export type FlowNode = Base & (
  | { kind: "table"; table: string }
  | { kind: "filter"; any: boolean; rules: Rule[]; sql: string }
  | { kind: "aoi"; items: string[]; km: string }
  /** columns: 残す列（null はすべて）。 */
  | { kind: "columns"; columns: Picked[] | null }
  | { kind: "calc"; columns: { name: string; expr: string }[] }
  | { kind: "group"; group: Grouped[]; figures: Figure[] }
  | { kind: "sort"; keys: { column: string; desc: boolean }[]; limit: number }
  | { kind: "distinct"; columns: string[]; order: string; desc: boolean }
  /** columns: 右から付ける列（null は、左にない列をすべて）。 */
  | { kind: "join"; type: "inner" | "left"; keys: Key[]; columns: Picked[] | null }
  | { kind: "union" }
  | { kind: "near"; relation: "intersects" | "near" | "nearest"; km: string; type: "inner" | "left"; columns: Picked[] | null }
  /** ある・ないで残す。not: 右に相手のない行を残す。 */
  | { kind: "exists"; not: boolean; how: How; keys: Key[]; km: string }
  /** 時刻で結合。within: 左の期間（left〜end）に入る、around: 左の時刻の前後、nearest: いちばん近い 1 つ。n と unit は前後の幅。 */
  | { kind: "time"; how: "within" | "around" | "nearest"; left: string; end: string; right: string; n: string; unit: "hours" | "days"; side: "both" | "before" | "after";
      place: "" | "intersects" | "near"; km: string; keys: Key[]; type: "inner" | "left"; columns: Picked[] | null }
  /** まわりを集計: 左の行ごとに、右の相手を数える。 */
  | { kind: "around"; how: How; keys: Key[]; km: string; figures: Figure[] }
  | { kind: "class"; column: string; paths: string[] }
  | { kind: "window"; by: string[]; order: string; desc: boolean; adds: Added[] }
  | { kind: "band"; name: string; bands: Band[]; other: string }
  /** クロス集計。values: 横に並べる値（"" は空）。 */
  | { kind: "pivot"; rows: Grouped[]; column: string; bin: TimeBin; values: string[]; figure: Figure; total: boolean }
  | { kind: "fill"; column: string; bin: "day" | "week" | "month"; from: string; to: string; by: string; figures: Figure[] }
  | { kind: "sky"; column: string; sun: boolean; day: boolean; cloud: boolean }
  | { kind: "code"; sql: string }
);
export type NodeOf<K extends Kind> = Extract<FlowNode, { kind: K }>;
export interface Link { from: string; to: string; port: string }
export interface Flow {
  nodes: FlowNode[];
  links: Link[];
  /** 結果にする部品（null は、線の先のない最後の部品）。 */
  out: string | null;
}

export const GROUP_COLOR: Record<Group, string> = { table: "#2563eb", change: "#16a34a", unite: "#d97706", space: "#7c3aed" };
/** 部品の種類: 名前・群・口（many: いくつでも）・説明。as: 部品の名前（SQL の WITH の名前。なければ label から記号を除いたもの）。 */
export const KINDS: Record<Kind, { label: string; group: Group; ports: Record<string, "one" | "many">; hint: string; as?: string }> = {
  table: { label: "表", group: "table", ports: {}, hint: "" },
  filter: { label: "絞り込み", group: "change", ports: { in: "one" }, hint: "条件に合う行のみを残す" },
  columns: { label: "列を選択", group: "change", ports: { in: "one" }, hint: "残す列と、列の名前の指定" },
  calc: { label: "計算列", group: "change", ports: { in: "one" }, hint: "式（SQL）で列を追加" },
  group: { label: "集計", group: "change", ports: { in: "one" }, hint: "列ごと・月ごとなどにまとめ、件数・合計・平均を集計" },
  sort: { label: "並べ替え・上位", group: "change", ports: { in: "one" }, hint: "並び順と、取得する件数" },
  distinct: { label: "重複を除外", group: "change", ports: { in: "one" }, hint: "同じ値の行を 1 つに集約（最新の行を残す指定も可能）" },
  join: { label: "結合", group: "unite", ports: { left: "one", right: "one" }, hint: "同じ ID・名前の行どうしを横に結合" },
  union: { label: "縦に結合", group: "unite", ports: { in: "many" }, hint: "2 つ以上の結果を、同じ名前の列どうしで縦に並べる" },
  near: { label: "位置で結合", group: "space", ports: { left: "one", right: "one" }, hint: "重なる・近い・最寄りのものを結合" },
  aoi: { label: "AOI で絞り込み", group: "space", ports: { in: "one" }, hint: "関心地域・地図で描いた形に重なる行のみを残す" },
  class: { label: "分類で絞り込み", group: "change", ports: { in: "one" }, hint: "分類体系のツリーから選択。選択した分類の下も含めて残す" },
  band: { label: "区分を付ける", group: "change", ports: { in: "one" }, hint: "条件を上から順に判定し、一致した区分の名前を列に入力" },
  pivot: { label: "クロス集計", group: "change", ports: { in: "one" }, hint: "縦と横の列を選択し、件数や合計を表に集計" },
  window: { label: "前後・累計・順位", group: "change", ports: { in: "one" }, hint: "行を残したまま、前の行との差・累計・移動平均・順位・割合を列に追加", as: "前後と累計" },
  fill: { label: "抜けた日を埋める", group: "change", ports: { in: "one" }, hint: "日・週・月ごとに集計し、記録のない日も 0 件の行として追加" },
  code: { label: "SQL を書く", group: "change", ports: { in: "many" }, hint: "線で接続した結果（入力1・入力2…）に対し、任意の SELECT を記述" },
  time: { label: "時刻で結合", group: "unite", ports: { left: "one", right: "one" }, hint: "期間内のもの・時刻の近いものを結合" },
  exists: { label: "ある・ないで残す", group: "unite", ports: { left: "one", right: "one" }, hint: "左の行のうち、右に相手のある行のみ、または相手のない行のみを残す", as: "有無で残す" },
  around: { label: "まわりを集計", group: "space", ports: { left: "one", right: "one" }, hint: "左の行ごとに、重なる・近い右の行を集計して列に追加（0 件の行も残る）" },
  sky: { label: "昼夜・雲量を付ける", group: "space", ports: { in: "one" }, hint: "位置と日時から、太陽高度・昼夜・雲量の予報を列に追加", as: "昼夜と雲量" },
};
/** 棚に並べる順（表は左の一覧から）。 */
export const SHELF: Kind[] = ["filter", "class", "columns", "calc", "band", "group", "pivot", "window", "fill", "sort", "distinct", "code", "join", "time", "exists", "union", "near", "around", "aoi", "sky"];
export const PORT_WORD: Record<string, string> = { in: "入力", left: "左（行を残す側）", right: "右（付ける側）" };
export const OPS: [Op, string][] = [
  ["eq", "＝"], ["ne", "≠"], ["ge", "≧"], ["gt", "＞"], ["le", "≦"], ["lt", "＜"], ["between", "範囲"], ["recent", "直近（日）"],
  ["contains", "含む"], ["starts", "で始まる"], ["in", "いずれか"], ["empty", "空"], ["filled", "空でない"],
];

export const emptyFlow = (): Flow => ({ nodes: [], links: [], out: null });

const RESERVED = new Set(`ABORT ACTION ADD AFTER ALL ALTER ALWAYS ANALYZE AND AS ASC ATTACH AUTOINCREMENT BEFORE BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE COLUMN COMMIT
CONFLICT CONSTRAINT CREATE CROSS CURRENT CURRENT_DATE CURRENT_TIME CURRENT_TIMESTAMP DATABASE DEFAULT DEFERRABLE DEFERRED DELETE DESC DETACH DISTINCT DO DROP EACH ELSE END
ESCAPE EXCEPT EXCLUDE EXCLUSIVE EXISTS EXPLAIN FAIL FILTER FIRST FOLLOWING FOR FOREIGN FROM FULL GENERATED GLOB GROUP GROUPS HAVING IF IGNORE IMMEDIATE IN INDEX INDEXED
INITIALLY INNER INSERT INSTEAD INTERSECT INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MATCH MATERIALIZED NATURAL NO NOT NOTHING NOTNULL NULL NULLS OF OFFSET ON OR ORDER
OTHERS OUTER OVER PARTITION PLAN PRAGMA PRECEDING PRIMARY QUERY RAISE RANGE RECURSIVE REFERENCES REGEXP REINDEX RELEASE RENAME REPLACE RESTRICT RETURNING RIGHT ROLLBACK
ROW ROWS SAVEPOINT SELECT SET TABLE TEMP TEMPORARY THEN TIES TO TRANSACTION TRIGGER UNBOUNDED UNION UNIQUE UPDATE USING VACUUM VALUES VIEW VIRTUAL WHEN WHERE WINDOW WITH
WITHOUT`.split(/\s+/));
/** 引用符のいらない名前はそのまま（読みやすく）。 */
export const q = (name: string): string => (/^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u.test(name) && !RESERVED.has(name.toUpperCase()) ? name : `"${name.replace(/"/g, '""')}"`);

export type TablesOf = (name: string) => { title: string; columns: Column[] } | null;

export const has = (list: Column[], name: string) => list.some((c) => fold(c.name) === fold(name));
export const find = (list: Column[], name: string) => list.find((c) => fold(c.name) === fold(name));
/** 列にない名前（重なれば 2、3…）。 */
export function fresh(list: Column[], name: string): string {
  let out = name;
  for (let i = 2; has(list, out); i++) out = `${name}${i}`;
  return out;
}
/** 結合で右から付けないもの（付けると、左の同じ名前と紛れる・地図の形が替わる）。 */
const SYSTEM = new Set(["objectid", "globalid", "shape", "shape_length", "shape_area", "shape__length", "shape__area", "created_user", "created_date", "last_edited_user", "last_edited_date",
  "updated_user", "updated_date"]);

/** 右から付ける列の決まり（null のとき）: 左にない列すべて（管理の列は除く）。 */
export function autoPicked(left: Column[], right: Column[], skip: string[] = []): Picked[] {
  const drop = new Set(skip.map(fold));
  return right.filter((c) => !c.oid && !SYSTEM.has(fold(c.name)) && !drop.has(fold(c.name)) && !has(left, c.name)).map((c) => ({ name: c.name }));
}
/** 左と重なる名前には、右の部品の名前を付ける。 */
export function named(left: Column[], picked: Picked[], other: string): { name: string; as: string }[] {
  const taken = new Set(left.map((c) => fold(c.name)));
  return picked.map((p) => {
    const want = p.as?.trim() || p.name;
    let as = want;
    if (taken.has(fold(as))) as = `${other}_${want}`;
    for (let i = 2; taken.has(fold(as)); i++) as = `${other}_${want}${i}`;
    taken.add(fold(as));
    return { name: p.name, as };
  });
}
export const groupName = (g: { column: string; bin: TimeBin }) => (g.bin ? `${g.column}（${binLabel(g.bin)}）` : g.column);

const PARAM = /^:[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u;
export function literal(value: string, column: Column | undefined): string {
  const v = value.trim();
  if (PARAM.test(v)) return v;
  return column && column.type !== "TEXT" && v !== "" && Number.isFinite(Number(v)) ? String(Number(v)) : sqlQuote(v);
}
export const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
/** 日付だけの値の終わりは、その日の終わりまで。 */
const upTo = (name: string, value: string, column: Column | undefined) =>
  (column?.date && DAY.test(value.trim()) ? `${name} < ${sqlQuote(nextDay(value.trim()))}` : `${name} <= ${literal(value, column)}`);
export const like = (v: string) => (/[%_\\]/.test(v) ? [v.replace(/[%_\\]/g, "\\$&"), " ESCAPE '\\'"] : [v, ""]);

const SYMBOL: Partial<Record<Op, string>> = { eq: "=", ne: "<>", ge: ">=", gt: ">", lt: "<" };
/** 値のいる条件で、まだ値がないか。 */
export const waiting = (r: Rule) => !r.column || (r.op !== "empty" && r.op !== "filled" && !r.value.trim() && !(r.op === "between" && r.value2?.trim()));
export function ruleSql(r: Rule, cols: Column[]): string {
  const c = find(cols, r.column);
  const name = q(c?.name ?? r.column);
  switch (r.op) {
    case "empty": return c && c.type === "TEXT" && !c.date ? `(${name} IS NULL OR ${name} = '')` : `${name} IS NULL`;
    case "filled": return c && c.type === "TEXT" && !c.date ? `(${name} IS NOT NULL AND ${name} <> '')` : `${name} IS NOT NULL`;
    case "contains": { const [v, esc] = like(r.value.trim()); return `${name} LIKE ${sqlQuote(`%${v}%`)}${esc}`; }
    case "starts": { const [v, esc] = like(r.value.trim()); return `${name} LIKE ${sqlQuote(`${v}%`)}${esc}`; }
    case "in": return `${name} IN (${r.value.split(/[、,\n]/).map((v) => v.trim()).filter(Boolean).map((v) => literal(v, c)).join(", ")})`;
    case "recent": return `${name} >= DATE(NOW(), '-${Math.max(0, Math.trunc(Number(r.value) || 0))} days')`;
    case "between": return [r.value.trim() ? `${name} >= ${literal(r.value, c)}` : "", r.value2?.trim() ? upTo(name, r.value2, c) : ""].filter(Boolean).join(" AND ");
    case "le": return upTo(name, r.value, c);
    default: return `${name} ${SYMBOL[r.op]} ${literal(r.value, c)}`;
  }
}

export const cond = (list: string[], any: boolean) => list.map((x) => (list.length > 1 && (any ? /\bAND\b/i : /\bOR\b/i).test(x) && !x.startsWith("(") ? `(${x})` : x)).join(any ? "\n   OR " : "\n  AND ");

/** 部品の直すところ。 */
export class FlowError extends AnalysisError {
  constructor(public node: string, message: string) {
    super(message);
  }
}

/** 部品の列と SQL を書くときの道具（flow.ts が、部品ごとに作る）。 */
export interface Tools {
  /** 口につながる部品の結果の列（つながっていなければ []）。 */
  cols: (port?: string) => Column[];
  /** 口につながる部品の、SQL での名前（つながっていなければ、直すところ）。 */
  from: (port?: string) => string;
  /** 口につながる部品すべての名前と列（線を引いた順）。 */
  inputs: () => { name: string; columns: Column[] }[];
  fail: (message: string) => never;
  /** 列の名前（引用符つき）。入力にない列は、直すところ。 */
  known: (cols: Column[], name: string) => string;
  /** 位置（SHAPE）のない入力は、直すところ。 */
  placed: (port: string, side?: string) => void;
  /** 結果に同じ名前の列が 2 つあれば、直すところ（あとの部品がどちらか選べない）。 */
  once: (names: string[]) => void;
  /** 右から付ける列（元の名前と、結果での名前）。 */
  picked: () => { name: string; as: string }[];
  /** 右から付ける列の SQL（「, b.X AS Y」）。 */
  extra: () => string;
  /** 口につながる結果の行を 1 つに決める列（分からなければ null）。 */
  unique: (port: string) => string[] | null;
  /** SQL の中で、まだ使っていない名前（WITH の名前に）。 */
  spare: (name: string) => string;
}

/** 書いた SQL の結果の列を調べる（SQLite に聞く。flow-probe.ts）。文字は SQL の誤り、null はまだ分からない。 */
export type Probe = (sql: string, inputs: { name: string; columns: Column[] }[]) => Column[] | string | null;
let probe: Probe = () => null;
export const setProbe = (f: Probe | null): void => { probe = f ?? (() => null); };
export const probed: Probe = (sql, inputs) => probe(sql, inputs);

// ---- ファイルの読み取り --------------------------------------------------------------------------------

export const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
export const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
export const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
export const objs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
export const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
export const pickedList = (v: unknown): Picked[] | null => (Array.isArray(v) ? objs(v).filter((x) => str(x.name)).map((x) => ({ name: str(x.name), ...(str(x.as) ? { as: str(x.as) } : {}) })) : null);
const OP_KEYS = OPS.map(([k]) => k);
const BIN_KEYS = TIME_BINS.map(([k]) => k);
export const binOf = (v: unknown): TimeBin => oneOf(v, BIN_KEYS, "");
export const ruleOf = (r: Record<string, unknown>): Rule => ({ column: str(r.column), op: oneOf(r.op, OP_KEYS, "eq"), value: str(r.value), ...(typeof r.value2 === "string" ? { value2: r.value2 } : {}) });
export const keysOf = (v: unknown): Key[] => objs(v).map((k) => ({ left: str(k.left), right: str(k.right) }));
export const groupedOf = (v: unknown): Grouped[] => objs(v).map((g) => ({ column: str(g.column), bin: binOf(g.bin) }));
export const figureOf = (f: Record<string, unknown>): Figure => ({ function: oneOf(f.function, Object.keys(AGGREGATES), "count"), column: str(f.column), name: str(f.name) });
export const typeOf = (v: unknown) => oneOf(v, ["left", "inner"] as const, "left");
