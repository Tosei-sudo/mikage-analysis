// SQL の「組み立て」: 表と部品を線でつないだ図から、SQL（WITH … SELECT）を作る。画面は src/ui/sql/flow/。DOM なし。
// 部品 1 つが WITH の 1 つ（名前は部品の名前）になり、条件・結合のキーは読み込み計画（plan.ts・tree.ts）が元の表まで届ける。
import { AGGREGATES, type Figure, aoiSql, figureName } from "./builder";
import { TIME_BINS, type TimeBin, binLabel, binOrder, binSql } from "./bins";
import { AnalysisError, type Column, col } from "./engine";
import { SHAPE, fold, sqlQuote } from "./text";

export const FORMAT = "mikage-sql-flow";
export const VERSION = 1;

export type Kind = "table" | "filter" | "aoi" | "columns" | "calc" | "group" | "sort" | "distinct" | "join" | "union" | "near";
export type Group = "table" | "change" | "unite" | "space";

export interface Pos { x: number; y: number }
export type Op = "eq" | "ne" | "ge" | "gt" | "le" | "lt" | "between" | "recent" | "contains" | "starts" | "in" | "empty" | "filled";
export interface Rule { column: string; op: Op; value: string; value2?: string }
export interface Picked { name: string; as?: string }
export interface Key { left: string; right: string }

interface Base { id: string; label?: string; pos: Pos }
export type FlowNode = Base & (
  | { kind: "table"; table: string }
  | { kind: "filter"; any: boolean; rules: Rule[]; sql: string }
  | { kind: "aoi"; items: string[]; km: string }
  /** columns: 残す列（null はすべて）。 */
  | { kind: "columns"; columns: Picked[] | null }
  | { kind: "calc"; columns: { name: string; expr: string }[] }
  | { kind: "group"; group: { column: string; bin: TimeBin }[]; figures: Figure[] }
  | { kind: "sort"; keys: { column: string; desc: boolean }[]; limit: number }
  | { kind: "distinct"; columns: string[]; order: string; desc: boolean }
  /** columns: 右から付ける列（null は、左にない列をすべて）。 */
  | { kind: "join"; type: "inner" | "left"; keys: Key[]; columns: Picked[] | null }
  | { kind: "union" }
  | { kind: "near"; relation: "intersects" | "near" | "nearest"; km: string; type: "inner" | "left"; columns: Picked[] | null }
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
/** 部品の種類: 名前・群・口（many: いくつでも）・説明。 */
export const KINDS: Record<Kind, { label: string; group: Group; ports: Record<string, "one" | "many">; hint: string }> = {
  table: { label: "表", group: "table", ports: {}, hint: "" },
  filter: { label: "絞り込み", group: "change", ports: { in: "one" }, hint: "条件に合う行だけを残す" },
  columns: { label: "列を選ぶ", group: "change", ports: { in: "one" }, hint: "残す列と、列の名前" },
  calc: { label: "計算する列", group: "change", ports: { in: "one" }, hint: "式（SQL）で列を足す" },
  group: { label: "集計", group: "change", ports: { in: "one" }, hint: "列ごと・月ごとなどにまとめて、件数・合計・平均を出す" },
  sort: { label: "並べ替え・上位", group: "change", ports: { in: "one" }, hint: "順番と、上から何件" },
  distinct: { label: "重複を除く", group: "change", ports: { in: "one" }, hint: "同じ値の行を 1 つにする（新しいものを残す、なども）" },
  join: { label: "結合", group: "unite", ports: { left: "one", right: "one" }, hint: "同じ ID・名前の行どうしを横に結ぶ" },
  union: { label: "縦につなぐ", group: "unite", ports: { in: "many" }, hint: "2 つ以上の結果を、同じ名前の列どうしで縦に並べる" },
  near: { label: "位置で結合", group: "space", ports: { left: "one", right: "one" }, hint: "重なる・近い・最寄りのものを結ぶ" },
  aoi: { label: "AOI で絞り込み", group: "space", ports: { in: "one" }, hint: "関心地域・地図で描いた形に重なる行だけを残す" },
};
/** 棚に並べる順（表は左の一覧から）。 */
export const SHELF: Kind[] = ["filter", "columns", "calc", "group", "sort", "distinct", "join", "union", "near", "aoi"];
export const PORT_WORD: Record<string, string> = { in: "入力", left: "左（行を残す側）", right: "右（付ける側）" };
export const OPS: [Op, string][] = [
  ["eq", "＝"], ["ne", "≠"], ["ge", "≧"], ["gt", "＞"], ["le", "≦"], ["lt", "＜"], ["between", "範囲"], ["recent", "直近（日）"],
  ["contains", "含む"], ["starts", "で始まる"], ["in", "いずれか"], ["empty", "空"], ["filled", "空でない"],
];

export const emptyFlow = (): Flow => ({ nodes: [], links: [], out: null });

const DEFAULTS: { [K in Kind]: () => Omit<NodeOf<K>, keyof Base> } = {
  table: () => ({ kind: "table", table: "" }),
  filter: () => ({ kind: "filter", any: false, rules: [], sql: "" }),
  aoi: () => ({ kind: "aoi", items: [], km: "" }),
  columns: () => ({ kind: "columns", columns: null }),
  calc: () => ({ kind: "calc", columns: [{ name: "", expr: "" }] }),
  group: () => ({ kind: "group", group: [], figures: [{ function: "count", column: "", name: "" }] }),
  sort: () => ({ kind: "sort", keys: [], limit: 0 }),
  distinct: () => ({ kind: "distinct", columns: [], order: "", desc: true }),
  join: () => ({ kind: "join", type: "left", keys: [], columns: null }),
  union: () => ({ kind: "union" }),
  near: () => ({ kind: "near", relation: "intersects", km: "10", type: "left", columns: null }),
};

// ---- 図の変更 ------------------------------------------------------------------------------------------

export function addNode(f: Flow, kind: Kind, pos: Pos, set: Record<string, unknown> = {}): { flow: Flow; id: string } {
  const used = new Set(f.nodes.map((n) => n.id));
  let i = 1;
  while (used.has(`${kind}${i}`)) i++;
  const id = `${kind}${i}`;
  const node = { id, pos: { x: Math.round(pos.x), y: Math.round(pos.y) }, ...DEFAULTS[kind](), ...set } as FlowNode;
  return { flow: { ...f, nodes: [...f.nodes, node] }, id };
}
export const patchNode = (f: Flow, id: string, patch: Record<string, unknown>): Flow =>
  ({ ...f, nodes: f.nodes.map((n) => (n.id === id ? { ...n, ...patch } as FlowNode : n)) });

/** 部品を消す（1 つの入力と先があれば、その間をつなぎ直す）。 */
export function removeNodes(f: Flow, ids: Set<string>): Flow {
  let links = f.links;
  for (const id of ids) {
    const before = links.filter((l) => l.to === id && (l.port === "in" || l.port === "left"));
    const after = links.filter((l) => l.from === id);
    links = links.filter((l) => l.to !== id && l.from !== id);
    if (before.length === 1) links = [...links, ...after.map((l) => ({ ...l, from: before[0].from }))];
  }
  links = links.filter((l) => !ids.has(l.from) && !ids.has(l.to));
  return { nodes: f.nodes.filter((n) => !ids.has(n.id)), links, out: f.out && ids.has(f.out) ? null : f.out };
}

/** from から to の口へ線を引けるか（理由。引けるなら ""）。 */
export function linkProblem(f: Flow, from: string, to: string, port: string): string {
  if (from === to) return "同じ部品にはつなげない";
  const t = f.nodes.find((n) => n.id === to);
  if (!t || !f.nodes.some((n) => n.id === from)) return "部品がない";
  if (!(port in KINDS[t.kind].ports)) return "その口はない";
  return upstream(f, from).has(to) ? "線が輪になる" : "";
}
export function addLink(f: Flow, from: string, to: string, port: string): Flow {
  const t = f.nodes.find((n) => n.id === to)!;
  const many = KINDS[t.kind].ports[port] === "many";
  const links = f.links.filter((l) => !(l.to === to && l.port === port && (!many || l.from === from)));
  return { ...f, links: [...links, { from, to, port }] };
}
export const removeLink = (f: Flow, link: Link): Flow => ({ ...f, links: f.links.filter((l) => !(l.from === link.from && l.to === link.to && l.port === link.port)) });
export const firstPort = (kind: Kind): string => Object.keys(KINDS[kind].ports)[0] ?? "";
/** 線の途中に部品を入れる。 */
export const insertOn = (f: Flow, link: Link, id: string): Flow =>
  addLink(addLink(removeLink(f, link), link.from, id, firstPort(f.nodes.find((n) => n.id === id)!.kind)), id, link.to, link.port);

const inputOf = (f: Flow, id: string, port: string) => f.links.filter((l) => l.to === id && l.port === port).map((l) => l.from);
/** その部品と、上流のすべて。 */
export function upstream(f: Flow, id: string): Set<string> {
  const seen = new Set<string>();
  const go = (x: string) => {
    if (seen.has(x)) return;
    seen.add(x);
    for (const l of f.links) if (l.to === x) go(l.from);
  };
  go(id);
  return seen;
}
/** 結果にする部品: 決めたもの、なければ線の先のない部品のうち、あとに足したもの。 */
export function outOf(f: Flow): string | null {
  if (f.out && f.nodes.some((n) => n.id === f.out)) return f.out;
  const ends = f.nodes.filter((n) => !f.links.some((l) => l.from === n.id));
  // つないであるものを先に（置いただけの表より）
  return (ends.filter((n) => f.links.some((l) => l.to === n.id)).at(-1) ?? ends.at(-1))?.id ?? null;
}

// ---- 名前 ----------------------------------------------------------------------------------------------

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

/** 部品の名前（図と、WITH の名前。重なれば 2、3…）。 */
export function namesOf(f: Flow, tables: TablesOf): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set(f.nodes.filter((n) => n.kind === "table").map((n) => fold((n as NodeOf<"table">).table)));
  for (const n of f.nodes) {
    const base = n.label?.trim() || (n.kind === "table" ? tables(n.table)?.title.replace(/（.*$/, "") || n.table : KINDS[n.kind].label.replace(/[^\p{L}\p{N}_]/gu, ""));
    let name = base;
    for (let i = 2; taken.has(fold(name)); i++) name = `${base}${i}`;
    taken.add(fold(name));
    out.set(n.id, name);
  }
  return out;
}

// ---- 列 ------------------------------------------------------------------------------------------------

const has = (list: Column[], name: string) => list.some((c) => fold(c.name) === fold(name));
const find = (list: Column[], name: string) => list.find((c) => fold(c.name) === fold(name));
/** 結合で右から付けないもの（付けると、左の同じ名前と紛れる・地図の形が替わる）。 */
const SYSTEM = new Set(["objectid", "globalid", "shape", "shape_length", "shape_area", "shape__length", "shape__area", "created_user", "created_date", "last_edited_user", "last_edited_date",
  "updated_user", "updated_date"]);

/** 右から付ける列の決まり（null のとき）: 左にない列すべて（管理の列は除く）。 */
export function autoPicked(left: Column[], right: Column[], skip: string[] = []): Picked[] {
  const drop = new Set(skip.map(fold));
  return right.filter((c) => !c.oid && !SYSTEM.has(fold(c.name)) && !drop.has(fold(c.name)) && !has(left, c.name)).map((c) => ({ name: c.name }));
}
/** 左と重なる名前には、右の部品の名前を付ける。 */
function named(left: Column[], picked: Picked[], other: string): { name: string; as: string }[] {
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
export const DISTANCE = "距離km";

export interface Ctx { flow: Flow; tables: TablesOf; names: Map<string, string>; cols: Map<string, Column[]> }
export const context = (flow: Flow, tables: TablesOf): Ctx => ({ flow, tables, names: namesOf(flow, tables), cols: new Map() });

const inCols = (c: Ctx, id: string, port: string): Column[] => {
  const from = inputOf(c.flow, id, port)[0];
  return from ? columnsAt(c, from) : [];
};
/** 右から付ける列（決めたもの、なければ autoPicked）と、できる名前。 */
export function pickedOf(c: Ctx, n: NodeOf<"join"> | NodeOf<"near">): { name: string; as: string }[] {
  const [left, right] = [inCols(c, n.id, "left"), inCols(c, n.id, "right")];
  const other = c.names.get(inputOf(c.flow, n.id, "right")[0] ?? "") ?? "右";
  return named(left, (n.columns ?? autoPicked(left, right, n.kind === "join" ? n.keys.map((k) => k.right) : [])).filter((p) => has(right, p.name)), other);
}
/** 結合の線を引き直したとき: 新しい入力にない、つなぐ列と付ける列を外す（残らなければ、はじめの決まりに）。 */
export function tidyJoin(f: Flow, tables: TablesOf, id: string): Flow {
  const n = f.nodes.find((x) => x.id === id);
  if (n?.kind !== "join" && n?.kind !== "near") return f;
  const c = context(f, tables);
  const [left, right] = [inCols(c, id, "left"), inCols(c, id, "right")];
  const columns = right.length && n.columns?.length ? n.columns.filter((p) => has(right, p.name)) : n.columns;
  const keys = n.kind === "join" ? n.keys.filter((k) => (!left.length || has(left, k.left)) && (!right.length || has(right, k.right))) : [];
  return patchNode(f, id, { columns: n.columns?.length && !columns?.length ? null : columns, ...(n.kind === "join" ? { keys } : {}) });
}
export const groupName = (g: { column: string; bin: TimeBin }) => (g.bin ? `${g.column}（${binLabel(g.bin)}）` : g.column);
function figureNames(n: NodeOf<"group">): string[] {
  const names = n.group.map(groupName);
  return n.figures.map((f) => {
    // figureName は「別名.列」の列を見る
    let name = figureName({ ...f, column: f.column ? `t0.${f.column}` : "" });
    while (names.includes(name)) name += "_";
    names.push(name);
    return name;
  });
}

/** 部品の結果の列。 */
export function columnsAt(c: Ctx, id: string): Column[] {
  const done = c.cols.get(id);
  if (done) return done;
  c.cols.set(id, []); // 輪の保険
  const n = c.flow.nodes.find((x) => x.id === id);
  const out = n ? columnsFor(c, n) : [];
  c.cols.set(id, out);
  return out;
}
function columnsFor(c: Ctx, n: FlowNode): Column[] {
  const input = () => inCols(c, n.id, "in");
  switch (n.kind) {
    case "table": return c.tables(n.table)?.columns ?? [];
    case "columns": return n.columns ? n.columns.flatMap((p) => { const x = find(input(), p.name); return x ? [{ ...x, name: p.as?.trim() || x.name, oid: false }] : []; }) : input();
    case "calc": return [...input(), ...n.columns.filter((x) => x.name.trim()).map((x) => col(x.name.trim(), "REAL"))];
    case "group": {
      if (!n.group.length && !n.figures.length) return input();
      const names = figureNames(n);
      return [...n.group.flatMap((g) => { const x = find(input(), g.column); return x ? [{ ...x, name: groupName(g), oid: false, date: x.date && !g.bin }] : []; }),
        ...n.figures.map((f, i) => ({ ...(f.function === "min" || f.function === "max" ? find(input(), f.column) ?? col("") : col("", "REAL")), name: names[i], oid: false }))];
    }
    case "join":
    case "near": {
      const right = inCols(c, n.id, "right");
      return [...inCols(c, n.id, "left"), ...pickedOf(c, n).map((p) => ({ ...find(right, p.name)!, name: p.as, oid: false })),
        ...(n.kind === "near" && n.relation !== "intersects" ? [col(DISTANCE, "REAL")] : [])];
    }
    case "union": {
      const out: Column[] = [];
      for (const from of inputOf(c.flow, n.id, "in")) for (const x of columnsAt(c, from)) if (!has(out, x.name)) out.push(x);
      return out;
    }
    default: return input();
  }
}

// ---- SQL -----------------------------------------------------------------------------------------------

const PARAM = /^:[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u;
function literal(value: string, column: Column | undefined): string {
  const v = value.trim();
  if (PARAM.test(v)) return v;
  return column && column.type !== "TEXT" && v !== "" && Number.isFinite(Number(v)) ? String(Number(v)) : sqlQuote(v);
}
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
/** 日付だけの値の終わりは、その日の終わりまで。 */
const upTo = (name: string, value: string, column: Column | undefined) =>
  (column?.date && DAY.test(value.trim()) ? `${name} < ${sqlQuote(nextDay(value.trim()))}` : `${name} <= ${literal(value, column)}`);
const like = (v: string) => (/[%_\\]/.test(v) ? [v.replace(/[%_\\]/g, "\\$&"), " ESCAPE '\\'"] : [v, ""]);

const SYMBOL: Partial<Record<Op, string>> = { eq: "=", ne: "<>", ge: ">=", gt: ">", lt: "<" };
/** 値のいる条件で、まだ値がないか。 */
const waiting = (r: Rule) => !r.column || (r.op !== "empty" && r.op !== "filled" && !r.value.trim() && !(r.op === "between" && r.value2?.trim()));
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

const cond = (list: string[], any: boolean) => list.map((x) => (list.length > 1 && (any ? /\bAND\b/i : /\bOR\b/i).test(x) && !x.startsWith("(") ? `(${x})` : x)).join(any ? "\n   OR " : "\n  AND ");

/** 部品の SELECT。 */
function bodyOf(c: Ctx, n: FlowNode): string {
  const fail = (m: string): never => { throw new FlowError(n.id, `${c.names.get(n.id)}: ${m}`); };
  const ref = (port: string): string => {
    const from = inputOf(c.flow, n.id, port)[0];
    if (!from) return fail(n.kind === "join" || n.kind === "near" ? `${port === "left" ? "左" : "右"}の口に線をつなぐ` : "入力の線をつなぐ");
    return refOf(c, from);
  };
  /** 位置（SHAPE）のない入力。 */
  const placed = (port: string, side = "入力") => { const cols = inCols(c, n.id, port); if (cols.length && !has(cols, SHAPE)) fail(`${side}に位置（SHAPE）の列がない`); };
  /** 結果に同じ名前の列が 2 つ（あとの部品がどちらか選べない）。 */
  const once = (names: string[]) => { const seen = new Set<string>(); for (const x of names) { if (seen.has(fold(x))) fail(`列の名前 ${x} が重なる。別の名前にする`); seen.add(fold(x)); } };
  /** 右から付ける列。 */
  const extraOf = (x: NodeOf<"join"> | NodeOf<"near">): string => {
    const right = inCols(c, x.id, "right");
    const gone = right.length ? x.columns?.find((p) => !has(right, p.name)) : undefined;
    if (gone) fail(`付ける列 ${gone.name} が右にない`);
    return withRight(pickedOf(c, x));
  };
  const known = (cols: Column[], name: string): string => (has(cols, name) || !cols.length ? q(find(cols, name)?.name ?? name) : fail(`列 ${name} が入力にない`));
  switch (n.kind) {
    case "table": return c.tables(n.table) ? `SELECT *\nFROM ${q(n.table)}` : fail(`表 ${n.table} が設定ファイルにない`);
    case "filter": {
      const from = ref("in");
      const cols = inCols(c, n.id, "in");
      const rules = n.rules.filter((r) => !waiting(r));
      for (const r of rules) known(cols, r.column);
      const list = [...rules.map((r) => ruleSql(r, cols)), ...(n.sql.trim() ? [n.sql.trim().includes("--") ? `(${n.sql.trim()}\n)` : n.sql.trim()] : [])];
      return `SELECT *\nFROM ${from}${list.length ? `\nWHERE ${cond(list, n.any)}` : ""}`;
    }
    case "aoi": {
      const from = ref("in");
      if (n.items.length) placed("in");
      return `SELECT *\nFROM ${from}${n.items.length ? `\nWHERE ${aoiSql(SHAPE, n.items, n.km)}` : ""}`;
    }
    case "columns": {
      const from = ref("in");
      const cols = inCols(c, n.id, "in");
      if (n.columns && !n.columns.length) fail("残す列を選択");
      once((n.columns ?? []).map((p) => p.as?.trim() || p.name));
      return `SELECT ${n.columns ? n.columns.map((p) => known(cols, p.name) + (p.as?.trim() && p.as.trim() !== p.name ? ` AS ${q(p.as.trim())}` : "")).join(", ") : "*"}\nFROM ${from}`;
    }
    case "calc": {
      const from = ref("in");
      const list = n.columns.filter((x) => x.expr.trim());
      for (const x of list) if (!x.name.trim()) fail("計算する列の名前を入力");
      once([...inCols(c, n.id, "in").map((x) => x.name), ...list.map((x) => x.name.trim())]);
      return `SELECT *${list.map((x) => `,\n       ${x.expr.trim()} AS ${q(x.name.trim())}`).join("")}\nFROM ${from}`;
    }
    case "group": {
      const from = ref("in");
      if (!n.group.length && !n.figures.length) return `SELECT *\nFROM ${from}`;
      const cols = inCols(c, n.id, "in");
      const names = figureNames(n);
      const picked = [
        ...n.group.map((g) => { const x = known(cols, g.column); return g.bin ? `${binSql(x, g.bin)} AS ${q(groupName(g))}` : x; }),
        ...n.figures.map((f, i) => {
          if (f.function !== "count" && !f.column) fail(`「${AGGREGATES[f.function][0]}」の列を選択`);
          return `${AGGREGATES[f.function][1].replace("{c}", f.column ? known(cols, f.column) : "")} AS ${q(names[i])}`;
        }),
      ];
      const binned = n.group.some((g) => g.bin);
      const order = binned ? n.group.map((g, i) => (g.bin ? binOrder(known(cols, g.column), g.bin) ?? String(i + 1) : String(i + 1))).join(", ") : n.figures.length ? `${q(names[0])} DESC` : "";
      return `SELECT ${picked.join(", ")}\nFROM ${from}${n.group.length ? `\nGROUP BY ${n.group.map((_g, i) => i + 1).join(", ")}` : ""}${n.group.length && order ? `\nORDER BY ${order}` : ""}`;
    }
    case "sort": {
      const from = ref("in");
      const cols = inCols(c, n.id, "in");
      const keys = n.keys.filter((k) => k.column);
      return `SELECT *\nFROM ${from}${keys.length ? `\nORDER BY ${keys.map((k) => known(cols, k.column) + (k.desc ? " DESC" : "")).join(", ")}` : ""}${n.limit > 0 ? `\nLIMIT ${Math.trunc(n.limit)}` : ""}`;
    }
    case "distinct": {
      const from = ref("in");
      const cols = inCols(c, n.id, "in");
      if (!n.columns.length) return `SELECT DISTINCT *\nFROM ${from}`;
      const by = n.columns.map((x) => known(cols, x)).join(", ");
      const order = n.order ? `${known(cols, n.order)}${n.desc ? " DESC" : ""}` : by;
      return `SELECT ${cols.map((x) => q(x.name)).join(", ") || "*"}\nFROM (\n  SELECT *, ROW_NUMBER() OVER (PARTITION BY ${by} ORDER BY ${order}) AS 何番目\n  FROM ${from}\n)\nWHERE 何番目 = 1`;
    }
    case "join": {
      const [a, b] = [ref("left"), ref("right")];
      const [left, right] = [inCols(c, n.id, "left"), inCols(c, n.id, "right")];
      const keys = n.keys.filter((k) => k.left && k.right);
      if (!keys.length) fail("つなぐ列を選択");
      return `SELECT a.*${extraOf(n)}\nFROM ${a} AS a\n${n.type === "left" ? "LEFT JOIN" : "JOIN"} ${b} AS b ON ${keys.map((k) => `a.${known(left, k.left)} = b.${known(right, k.right)}`).join(" AND ")}`;
    }
    case "union": {
      const from = inputOf(c.flow, n.id, "in");
      if (from.length < 2) fail("2 つ以上の線をつなぐ");
      const all = columnsAt(c, n.id);
      return from.map((id) => {
        const own = columnsAt(c, id);
        return `SELECT ${all.map((x) => (has(own, x.name) ? q(find(own, x.name)!.name) : `NULL AS ${q(x.name)}`)).join(", ")}\nFROM ${refOf(c, id)}`;
      }).join("\nUNION ALL\n");
    }
    case "near": {
      const [a, b] = [ref("left"), ref("right")];
      const km = Number(n.km);
      placed("left", "左");
      placed("right", "右");
      if (n.relation !== "intersects" && !(km > 0)) fail("距離（km）は 0 より大きい数で入力");
      const extra = extraOf(n);
      const far = `,\n       ROUND(ST_DISTANCE_KM(a.SHAPE, b.SHAPE), 1) AS ${q(DISTANCE)}`;
      const how = n.type === "left" ? "LEFT JOIN" : "JOIN";
      if (n.relation === "intersects") return `SELECT a.*${extra}\nFROM ${a} AS a\n${how} ${b} AS b ON ST_INTERSECTS(a.SHAPE, b.SHAPE)`;
      if (n.relation === "near") return `SELECT a.*${extra}${far}\nFROM ${a} AS a\n${how} ${b} AS b ON ST_NEAR(a.SHAPE, b.SHAPE, ${km})`;
      const id = inCols(c, n.id, "right").find((x) => x.role === "id" || x.oid);
      if (!id) return fail("右の表に ID の列がない（「列を選ぶ」で ID を残す）");
      return `SELECT a.*${extra}${far}\nFROM ${a} AS a\n${how} ${b} AS b ON b.${q(id.name)} = (\n  SELECT x.${q(id.name)}\n  FROM ${b} AS x\n  WHERE ST_NEAR(a.SHAPE, x.SHAPE, ${km})\n  ORDER BY ST_DISTANCE_KM(a.SHAPE, x.SHAPE), x.${q(id.name)}\n  LIMIT 1)`;
    }
  }
}
const withRight = (list: { name: string; as: string }[]) => (list.length ? `, ${list.map((p) => `b.${q(p.name)}${p.as === p.name ? "" : ` AS ${q(p.as)}`}`).join(", ")}` : "");
const refOf = (c: Ctx, id: string): string => {
  const n = c.flow.nodes.find((x) => x.id === id)!;
  if (n.kind === "table" && !c.tables(n.table)) throw new FlowError(id, `表 ${n.table} が設定ファイルにない`);
  return q(n.kind === "table" ? n.table : c.names.get(id)!);
};

/** 部品の直すところ。 */
export class FlowError extends AnalysisError {
  constructor(public node: string, message: string) {
    super(message);
  }
}

const indent = (s: string) => s.replace(/^/gm, "  ");
/** 上流から順に。 */
function ordered(f: Flow, ids: string[]): FlowNode[] {
  const out: FlowNode[] = [];
  const seen = new Set<string>();
  const go = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const l of f.links) if (l.to === id) go(l.from);
    const n = f.nodes.find((x) => x.id === id);
    if (n) out.push(n);
  };
  ids.forEach(go);
  return out;
}

/** 図の SQL（out までの部品を WITH に、out を最後の SELECT に）。 */
export function flowSql(flow: Flow, tables: TablesOf, out = outOf(flow)): string {
  if (!out) throw new AnalysisError("左の一覧から表をドラッグして置く");
  const c = context(flow, tables);
  const list = ordered(flow, [out]);
  const last = list.pop()!;
  const parts = list.filter((n) => n.kind !== "table").map((n) => `${q(c.names.get(n.id)!)} AS (\n${indent(bodyOf(c, n))}\n)`);
  return `${parts.length ? `WITH ${parts.join(",\n")}\n` : ""}${bodyOf(c, last)}`;
}
/** 途中の件数の SQL（表のほかの部品ごとに 1 行: id・件数）。 */
export function countSql(flow: Flow, tables: TablesOf, out = outOf(flow)): string {
  if (!out) return "";
  const c = context(flow, tables);
  const list = ordered(flow, [out]).filter((n) => n.kind !== "table");
  if (!list.length) return "";
  return `WITH ${list.map((n) => `${q(c.names.get(n.id)!)} AS (\n${indent(bodyOf(c, n))}\n)`).join(",\n")}\n${list.map((n) => `SELECT ${sqlQuote(n.id)} AS 部品, COUNT(*) AS 件数 FROM ${q(c.names.get(n.id)!)}`).join("\nUNION ALL\n")}`;
}
/** 部品ごとの直すところ（id → 理由）。 */
export function problemsOf(flow: Flow, tables: TablesOf): Map<string, string> {
  const out = new Map<string, string>();
  const c = context(flow, tables);
  for (const n of flow.nodes) {
    try { bodyOf(c, n); } catch (e) { if (e instanceof AnalysisError) out.set(n.id, e.message.replace(/^[^:]*: /, "")); else throw e; }
  }
  return out;
}

/** カードに出す設定の 1 行。 */
export function summaryOf(c: Ctx, n: FlowNode): string {
  const cols = () => inCols(c, n.id, "in");
  switch (n.kind) {
    case "table": return n.table;
    case "filter": return [...n.rules.filter((r) => !waiting(r)).map((r) => ruleSql(r, cols())), n.sql.trim()].filter(Boolean).join(n.any ? " または " : "、") || "条件なし";
    case "aoi": return n.items.length ? `${n.items.map((x) => (/^\s*[A-Z]+\s*\(/.test(x) ? "描いた形" : x)).join("、")}${Number(n.km) > 0 ? ` 周り ${n.km} km` : ""}` : "AOI なし";
    case "columns": return n.columns ? n.columns.map((x) => x.as?.trim() || x.name).join(", ") : "すべての列";
    case "calc": return n.columns.filter((x) => x.expr.trim()).map((x) => `${x.name} = ${x.expr}`).join("、") || "式なし";
    case "group": return `${n.group.map(groupName).join("・") || "全体"} → ${figureNames(n).join("・") || "集計なし"}`;
    case "sort": return [n.keys.filter((k) => k.column).map((k) => `${k.column} ${k.desc ? "↓" : "↑"}`).join(", "), n.limit ? `上位 ${n.limit} 件` : ""].filter(Boolean).join("・") || "順番なし";
    case "distinct": return n.columns.length ? `${n.columns.join("・")} ごとに 1 行` : "すべての列が同じ行";
    case "join": return n.keys.filter((k) => k.left && k.right).map((k) => (k.left === k.right ? k.left : `${k.left} ＝ ${k.right}`)).join("、") || "つなぐ列なし";
    case "union": return `${inputOf(c.flow, n.id, "in").length} つの結果`;
    case "near": return n.relation === "intersects" ? "重なる" : n.relation === "near" ? `${n.km} km 以内` : `最寄り（${n.km} km 以内）`;
  }
}

// ---- ファイル（.json） ---------------------------------------------------------------------------------

/** 図のファイル（設定だけ。行は入らない）。 */
export const flowJson = (f: Flow, savedAt: string): string => JSON.stringify({ format: FORMAT, version: VERSION, savedAt, nodes: f.nodes, links: f.links, out: f.out }, null, 2) + "\n";

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const objs = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObj) : []);
const pickedList = (v: unknown): Picked[] | null => (Array.isArray(v) ? objs(v).filter((x) => str(x.name)).map((x) => ({ name: str(x.name), ...(str(x.as) ? { as: str(x.as) } : {}) })) : null);
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d);
const OP_KEYS = OPS.map(([k]) => k);
const BIN_KEYS = TIME_BINS.map(([k]) => k);

/** 設定の読み取り（形の違うところは、はじめの設定に）。 */
const READ: { [K in Kind]: (v: Record<string, unknown>) => Omit<NodeOf<K>, keyof Base> } = {
  table: (v) => ({ kind: "table", table: str(v.table) }),
  filter: (v) => ({
    kind: "filter", any: v.any === true, sql: str(v.sql),
    rules: objs(v.rules).map((r) => ({ column: str(r.column), op: oneOf(r.op, OP_KEYS, "eq"), value: str(r.value), ...(typeof r.value2 === "string" ? { value2: r.value2 } : {}) })),
  }),
  aoi: (v) => ({ kind: "aoi", items: texts(v.items), km: str(v.km) }),
  columns: (v) => ({ kind: "columns", columns: pickedList(v.columns) }),
  calc: (v) => ({ kind: "calc", columns: objs(v.columns).map((x) => ({ name: str(x.name), expr: str(x.expr) })) }),
  group: (v) => ({
    kind: "group", group: objs(v.group).map((g) => ({ column: str(g.column), bin: oneOf(g.bin, BIN_KEYS, "") })),
    figures: objs(v.figures).map((f) => ({ function: oneOf(f.function, Object.keys(AGGREGATES), "count"), column: str(f.column), name: str(f.name) })),
  }),
  sort: (v) => ({ kind: "sort", keys: objs(v.keys).map((k) => ({ column: str(k.column), desc: k.desc === true })), limit: typeof v.limit === "number" && v.limit > 0 ? Math.trunc(v.limit) : 0 }),
  distinct: (v) => ({ kind: "distinct", columns: texts(v.columns), order: str(v.order), desc: v.desc !== false }),
  join: (v) => ({ kind: "join", type: oneOf(v.type, ["left", "inner"], "left"), keys: objs(v.keys).map((k) => ({ left: str(k.left), right: str(k.right) })), columns: pickedList(v.columns) }),
  union: () => ({ kind: "union" }),
  near: (v) => ({ kind: "near", relation: oneOf(v.relation, ["intersects", "near", "nearest"], "intersects"), km: str(v.km, "10"), type: oneOf(v.type, ["left", "inner"], "left"), columns: pickedList(v.columns) }),
};

/** ファイルの中身 → 図（読めない部品と線は落とし、落としたことを problems に）。 */
export function parseFlow(text: string, problems: string[] = []): Flow {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new AnalysisError(`JSON として読み込み不可: ${(e as Error).message}`);
  }
  if (!isObj(v) || v.format !== FORMAT) throw new AnalysisError(`組み立てた図以外のファイル（format が ${FORMAT} 以外）`);
  if (typeof v.version !== "number" || v.version > VERSION) throw new AnalysisError(`新しい版の図（version ${String(v.version)}）。このツールを更新`);
  let f = emptyFlow();
  const all = Array.isArray(v.nodes) ? v.nodes : [];
  for (const x of all) {
    if (!isObj(x) || !str(x.id) || f.nodes.some((n) => n.id === x.id) || !Object.hasOwn(READ, str(x.kind))) continue;
    const pos = isObj(x.pos) ? x.pos : {};
    const at = (k: unknown) => (typeof k === "number" && Number.isFinite(k) ? k : 0);
    f.nodes.push({ id: str(x.id), ...(str(x.label) ? { label: str(x.label) } : {}), pos: { x: at(pos.x), y: at(pos.y) }, ...READ[x.kind as Kind](x) } as FlowNode);
  }
  if (f.nodes.length < all.length) problems.push(`読めない部品 ${all.length - f.nodes.length} 個を除外`);
  const links = objs(v.links);
  for (const l of links) if (!linkProblem(f, str(l.from), str(l.to), str(l.port))) f = addLink(f, str(l.from), str(l.to), str(l.port));
  if (f.links.length < links.length) problems.push(`つなげない線 ${links.length - f.links.length} 本を除外`);
  return { ...f, out: f.nodes.some((n) => n.id === v.out) ? str(v.out) : null };
}
