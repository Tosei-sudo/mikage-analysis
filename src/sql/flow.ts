// SQL の「組み立て」: 表と部品を線でつないだ図から、SQL（WITH … SELECT）を作る。画面は src/ui/sql/flow/。DOM なし。
// 部品 1 つが WITH の 1 つ（名前は部品の名前）になり、条件・結合のキーは読み込み計画（plan.ts・tree.ts）が元の表まで届ける。
// 部品の種類と設定の型は flow-base.ts、2026-12-28 に足した部品（ある・ないで残す〜SQL を書く）は flow-parts.ts。
import { AGGREGATES, aoiSql, figureName } from "./builder";
import { binOrder, binSql } from "./bins";
import { AnalysisError, type Column, col } from "./engine";
import {
  type Base, type Flow, type FlowNode, type Key, type Kind, type Link, type NodeOf, type PartKind, type Picked, type Pos, type TablesOf, type Tools, FlowError, KINDS, autoPicked, cond,
  emptyFlow, figureOf, find, fresh, groupName, groupedOf, has, isObj, keysOf, named, objs, oneOf, pickedList, q, ruleOf, ruleSql, str, texts, typeOf, waiting,
} from "./flow-base";
import { PARTS, isPart, valuesSql } from "./flow-parts";
import { SHAPE, fold, spans, sqlQuote } from "./text";

export * from "./flow-base";

export const FORMAT = "mikage-sql-flow";
/** 図のファイルの版。2: flow-parts.ts の部品を使う図（使わない図は 1 のまま: 前の版のツールでも開ける）。 */
export const VERSION = 2;

type FirstKind = Exclude<Kind, PartKind>;
const DEFAULTS: { [K in FirstKind]: () => Omit<NodeOf<K>, keyof Base> } = {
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
  const node = { id, pos: { x: Math.round(pos.x), y: Math.round(pos.y) }, ...(isPart(kind) ? PARTS[kind].make() : DEFAULTS[kind as FirstKind]()), ...set } as FlowNode;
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
  if (from === to) return "同じ部品への接続は不可";
  const t = f.nodes.find((n) => n.id === to);
  if (!t || !f.nodes.some((n) => n.id === from)) return "部品なし";
  if (!(port in KINDS[t.kind].ports)) return "該当する入力なし";
  return upstream(f, from).has(to) ? "線が循環" : "";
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
function upstream(f: Flow, id: string): Set<string> {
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

/** 部品の名前（図と、WITH の名前。重なれば 2、3…）。 */
export function namesOf(f: Flow, tables: TablesOf): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set(f.nodes.filter((n) => n.kind === "table").map((n) => fold((n as NodeOf<"table">).table)));
  for (const n of f.nodes) {
    const base = n.label?.trim() || (n.kind === "table" ? tables(n.table)?.title.replace(/（.*$/, "") || n.table : KINDS[n.kind].as ?? KINDS[n.kind].label.replace(/[^\p{L}\p{N}_]/gu, ""));
    let name = base;
    for (let i = 2; taken.has(fold(name)); i++) name = `${base}${i}`;
    taken.add(fold(name));
    out.set(n.id, name);
  }
  return out;
}

// ---- 列 ------------------------------------------------------------------------------------------------

const DISTANCE = "距離km";

export interface Ctx { flow: Flow; tables: TablesOf; names: Map<string, string>; cols: Map<string, Column[]> }
export const context = (flow: Flow, tables: TablesOf): Ctx => ({ flow, tables, names: namesOf(flow, tables), cols: new Map() });

const inCols = (c: Ctx, id: string, port: string): Column[] => {
  const from = inputOf(c.flow, id, port)[0];
  return from ? columnsAt(c, from) : [];
};
/** 右から列を付ける部品。 */
export type Joining = NodeOf<"join"> | NodeOf<"near"> | NodeOf<"time">;
/** 右から付ける列（決めたもの、なければ autoPicked と、時刻で結合の右の時刻）と、できる名前。 */
export function pickedOf(c: Ctx, n: Joining): { name: string; as: string }[] {
  const [left, right] = [inCols(c, n.id, "left"), inCols(c, n.id, "right")];
  const other = c.names.get(inputOf(c.flow, n.id, "right")[0] ?? "") ?? "右";
  const auto = (): Picked[] => {
    const list = autoPicked(left, right, n.kind === "join" ? n.keys.map((k) => k.right) : []);
    return n.kind === "time" && n.right && !list.some((p) => fold(p.name) === fold(n.right)) ? [{ name: n.right }, ...list] : list;
  };
  return named(left, (n.columns ?? auto()).filter((p) => has(right, p.name)), other);
}
/** 結合の線を引き直したとき: 新しい入力にない、つなぐ列と付ける列を外す（残らなければ、はじめの決まりに）。 */
export function tidyJoin(f: Flow, tables: TablesOf, id: string): Flow {
  const n = f.nodes.find((x) => x.id === id);
  if (!n || !("right" in KINDS[n.kind].ports)) return f;
  const c = context(f, tables);
  const [left, right] = [inCols(c, id, "left"), inCols(c, id, "right")];
  const lost = (cols: Column[], name: string) => cols.length > 0 && name !== "" && !has(cols, name);
  const set: Record<string, unknown> = {};
  if ("columns" in n && n.columns?.length && right.length) {
    const columns = (n.columns as Picked[]).filter((p) => has(right, p.name));
    set.columns = columns.length ? columns : null;
  }
  if ("keys" in n) set.keys = (n.keys as Key[]).filter((k) => (!left.length || has(left, k.left)) && (!right.length || has(right, k.right)));
  if (n.kind === "time") Object.assign(set, lost(left, n.left) || lost(left, n.end) ? { left: "", end: "" } : {}, lost(right, n.right) ? { right: "" } : {});
  return patchNode(f, id, set);
}
/** まだ決めていない列を、つながった入力から見立てる（日時の列・分類の列）。 */
export function guessPart(f: Flow, tables: TablesOf, id: string): Flow {
  const n = f.nodes.find((x) => x.id === id);
  const guess = n && isPart(n.kind) ? (PARTS[n.kind].guess as ((n: FlowNode, t: Tools) => Record<string, unknown>) | undefined) : undefined;
  const set = guess ? Object.fromEntries(Object.entries(guess(n!, toolsOf(context(f, tables), n!))).filter(([k, v]) => v !== "" || k === "n")) : {};
  return Object.keys(set).length ? patchNode(f, id, set) : f;
}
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
  if (isPart(n.kind)) return (PARTS[n.kind].columns as (n: FlowNode, t: Tools) => Column[])(n, toolsOf(c, n));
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
      const list = [...inCols(c, n.id, "left"), ...pickedOf(c, n).map((p) => ({ ...find(right, p.name)!, name: p.as, oid: false }))];
      return n.kind === "near" && n.relation !== "intersects" ? [...list, col(fresh(list, DISTANCE), "REAL")] : list;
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

/** 行を 1 つに決める列（表の OBJECTID を、行の増えない部品だけを通って残しているとき・まとめた列。分からなければ null）。 */
function uniqueAt(c: Ctx, id: string): string[] | null {
  const n = c.flow.nodes.find((x) => x.id === id);
  const cols = columnsAt(c, id);
  const before = (port: string) => { const from = inputOf(c.flow, id, port)[0]; return from ? uniqueAt(c, from) : null; };
  const kept = (names: string[] | null) => (names?.length && names.every((x) => has(cols, x)) ? names : null);
  switch (n?.kind) {
    case "table": { const oid = cols.find((x) => x.oid); return oid ? [oid.name] : null; }
    case "filter": case "aoi": case "calc": case "sort": case "distinct": case "class": case "window": case "band": case "sky": return kept(before("in"));
    case "exists": case "around": return kept(before("left"));
    // 右の 1 つだけを付けるなら、左の行は増えない
    case "near": return n.relation === "nearest" ? kept(before("left")) : null;
    case "time": return n.how === "nearest" ? kept(before("left")) : null;
    case "columns": {
      const names = before("in");
      return names && n.columns ? kept(names.map((x) => { const p = n.columns!.find((y) => fold(y.name) === fold(x)); return p ? p.as?.trim() || p.name : "\0"; })) : names;
    }
    case "group": return n.group.length ? kept(n.group.map(groupName)) : null;
    default: return null;
  }
}

const TWO = (kind: Kind) => "left" in KINDS[kind].ports;
/** 部品の列と SQL を書くときの道具。 */
function toolsOf(c: Ctx, n: FlowNode): Tools {
  const cols = (port = "in") => inCols(c, n.id, port);
  const fail = (m: string): never => { throw new FlowError(n.id, `${c.names.get(n.id)}: ${m}`); };
  return {
    cols, fail,
    from(port = "in") {
      const from = inputOf(c.flow, n.id, port)[0];
      return from ? refOf(c, from) : fail(TWO(n.kind) ? `${port === "left" ? "左" : "右"}の入力に線を接続` : "入力の線を接続");
    },
    inputs: () => inputOf(c.flow, n.id, "in").map((id) => { const x = c.flow.nodes.find((y) => y.id === id)!; return { name: x.kind === "table" ? x.table : c.names.get(id)!, columns: columnsAt(c, id) }; }),
    known: (list, name) => (has(list, name) || !list.length ? q(find(list, name)?.name ?? name) : fail(`入力に列 ${name} なし`)),
    placed: (port, side = "入力") => { const list = cols(port); if (list.length && !has(list, SHAPE)) fail(`${side}に位置（SHAPE）の列なし`); },
    once: (names) => { const seen = new Set<string>(); for (const x of names) { if (seen.has(fold(x))) fail(`列の名前 ${x} が重複。別の名前を指定`); seen.add(fold(x)); } },
    picked: () => pickedOf(c, n as Joining),
    extra() {
      const right = cols("right");
      const gone = right.length ? (n as Joining).columns?.find((p) => !has(right, p.name)) : undefined;
      if (gone) fail(`右の入力に、付ける列 ${gone.name} なし`);
      return withRight(pickedOf(c, n as Joining));
    },
    unique: (port) => { const from = inputOf(c.flow, n.id, port)[0]; return from ? uniqueAt(c, from) : null; },
    spare(name) {
      const taken = new Set([...c.names.values(), ...c.flow.nodes.flatMap((x) => (x.kind === "table" ? [x.table] : []))].map(fold));
      let out = name;
      for (let i = 2; taken.has(fold(out)); i++) out = `${name}${i}`;
      return out;
    },
  };
}

/** 「位置で結合」の SELECT。 */
function nearSql(c: Ctx, n: NodeOf<"near">, t: Tools): string {
  const [a, b] = [t.from("left"), t.from("right")];
  const km = Number(n.km);
  t.placed("left", "左");
  t.placed("right", "右");
  if (n.relation !== "intersects" && !(km > 0)) t.fail("距離（km）は 0 より大きい数で入力");
  const extra = t.extra();
  const far = `,\n       ROUND(ST_DISTANCE_KM(a.SHAPE, b.SHAPE), 1) AS ${q(fresh([...inCols(c, n.id, "left"), ...t.picked().map((p) => col(p.as))], DISTANCE))}`;
  const how = n.type === "left" ? "LEFT JOIN" : "JOIN";
  if (n.relation === "intersects") return `SELECT a.*${extra}\nFROM ${a} AS a\n${how} ${b} AS b ON ST_INTERSECTS(a.SHAPE, b.SHAPE)`;
  if (n.relation === "near") return `SELECT a.*${extra}${far}\nFROM ${a} AS a\n${how} ${b} AS b ON ST_NEAR(a.SHAPE, b.SHAPE, ${km})`;
  const id = inCols(c, n.id, "right").find((x) => x.role === "id" || x.oid);
  if (!id) return t.fail("右の表に ID の列なし（「列を選択」で ID を残す）");
  return `SELECT a.*${extra}${far}\nFROM ${a} AS a\n${how} ${b} AS b ON b.${q(id.name)} = (\n  SELECT x.${q(id.name)}\n  FROM ${b} AS x\n  WHERE ST_NEAR(a.SHAPE, x.SHAPE, ${km})\n  ORDER BY ST_DISTANCE_KM(a.SHAPE, x.SHAPE), x.${q(id.name)}\n  LIMIT 1)`;
}

/** 部品の SELECT。 */
function bodyOf(c: Ctx, n: FlowNode): string {
  const t = toolsOf(c, n);
  if (isPart(n.kind)) return (PARTS[n.kind].body as (n: FlowNode, t: Tools) => string)(n, t);
  const { fail, known, placed, once, extra: extraOf } = t;
  const ref = t.from;
  switch (n.kind) {
    case "table": return c.tables(n.table) ? `SELECT *\nFROM ${q(n.table)}` : fail(`設定ファイルに表 ${n.table} なし`);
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
      for (const x of list) if (!x.name.trim()) fail("計算列の名前を入力");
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
      if (!keys.length) fail("結合する列を選択");
      return `SELECT a.*${extraOf()}\nFROM ${a} AS a\n${n.type === "left" ? "LEFT JOIN" : "JOIN"} ${b} AS b ON ${keys.map((k) => `a.${known(left, k.left)} = b.${known(right, k.right)}`).join(" AND ")}`;
    }
    case "union": {
      const from = inputOf(c.flow, n.id, "in");
      if (from.length < 2) fail("2 本以上の線を接続");
      const all = columnsAt(c, n.id);
      return from.map((id) => {
        const own = columnsAt(c, id);
        return `SELECT ${all.map((x) => (has(own, x.name) ? q(find(own, x.name)!.name) : `NULL AS ${q(x.name)}`)).join(", ")}\nFROM ${refOf(c, id)}`;
      }).join("\nUNION ALL\n");
    }
    case "near": return nearSql(c, n, t);
  }
}
const withRight = (list: { name: string; as: string }[]) => (list.length ? `, ${list.map((p) => `b.${q(p.name)}${p.as === p.name ? "" : ` AS ${q(p.as)}`}`).join(", ")}` : "");
const refOf = (c: Ctx, id: string): string => {
  const n = c.flow.nodes.find((x) => x.id === id)!;
  if (n.kind === "table" && !c.tables(n.table)) throw new FlowError(id, `設定ファイルに表 ${n.table} なし`);
  return q(n.kind === "table" ? n.table : c.names.get(id)!);
};

/** 字下げ（引用符の中の改行はそのまま: 値が変わる）。 */
function indent(s: string): string {
  const inside = (spans(s) ?? []).filter(([kind, v]) => (kind === "str" || kind === "qid") && v.includes("\n"));
  return s.replace(/^/gm, (_x, at: number) => (inside.some(([, , from, to]) => from < at && at < to) ? "" : "  "));
}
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
  if (!out) throw new AnalysisError("左の一覧から表をドラッグして配置");
  const c = context(flow, tables);
  const list = ordered(flow, [out]);
  const last = list.pop()!;
  const parts = list.filter((n) => n.kind !== "table").map((n) => `${q(c.names.get(n.id)!)} AS (\n${indent(bodyOf(c, n))}\n)`);
  const body = bodyOf(c, last);
  if (!parts.length) return body;
  // WITH で始まる部品（抜けた日を埋める・SQL を書く）は、括弧の中に
  return `WITH ${parts.join(",\n")}\n${/^WITH\b/i.test(body) ? `SELECT *\nFROM (\n${indent(body)}\n)` : body}`;
}
/** 「クロス集計」の横に並べる値を聞く SQL（その部品の入力までを通した値）。 */
export function valuesTo(flow: Flow, tables: TablesOf, id: string, most: number): string {
  const c = context(flow, tables);
  const n = flow.nodes.find((x): x is NodeOf<"pivot"> => x.id === id && x.kind === "pivot");
  if (!n) throw new AnalysisError("クロス集計の部品なし");
  const t = toolsOf(c, n);
  t.from(); // 線がなければ、直すところ
  return valuesSql(n, t, `(\n${indent(flowSql(flow, tables, inputOf(flow, id, "in")[0]))}\n)`, most);
}
/** 途中の件数の SQL（表のほかの部品ごとに 1 行: id・件数）。直すところのある部品と、その先は数えない。 */
export function countSql(flow: Flow, tables: TablesOf, out = outOf(flow)): string {
  if (!out) return "";
  const c = context(flow, tables);
  const wrong = problemsOf(flow, tables);
  for (const n of ordered(flow, [out])) if (flow.links.some((l) => l.to === n.id && wrong.has(l.from))) wrong.set(n.id, "前の部品に要修正の箇所あり");
  const list = ordered(flow, [out]).filter((n) => n.kind !== "table" && !wrong.has(n.id));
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
  if (isPart(n.kind)) return (PARTS[n.kind].summary as (n: FlowNode, t: Tools) => string)(n, toolsOf(c, n));
  const cols = () => inCols(c, n.id, "in");
  switch (n.kind) {
    case "table": return n.table;
    case "filter": return [...n.rules.filter((r) => !waiting(r)).map((r) => ruleSql(r, cols())), n.sql.trim()].filter(Boolean).join(n.any ? " または " : "、") || "条件なし";
    case "aoi": return n.items.length ? `${n.items.map((x) => (/^\s*[A-Z]+\s*\(/.test(x) ? "描いた形" : x)).join("、")}${Number(n.km) > 0 ? ` 周り ${n.km} km` : ""}` : "AOI なし";
    case "columns": return n.columns ? n.columns.map((x) => x.as?.trim() || x.name).join(", ") : "すべての列";
    case "calc": return n.columns.filter((x) => x.expr.trim()).map((x) => `${x.name} = ${x.expr}`).join("、") || "式なし";
    case "group": return `${n.group.map(groupName).join("・") || "全体"} → ${figureNames(n).join("・") || "集計なし"}`;
    case "sort": return [n.keys.filter((k) => k.column).map((k) => `${k.column} ${k.desc ? "↓" : "↑"}`).join(", "), n.limit ? `上位 ${n.limit} 件` : ""].filter(Boolean).join("・") || "並び順なし";
    case "distinct": return n.columns.length ? `${n.columns.join("・")} ごとに 1 行` : "すべての列が同じ行";
    case "join": return n.keys.filter((k) => k.left && k.right).map((k) => (k.left === k.right ? k.left : `${k.left} ＝ ${k.right}`)).join("、") || "結合する列なし";
    case "union": return `${inputOf(c.flow, n.id, "in").length} つの結果`;
    case "near": return n.relation === "intersects" ? "重なる" : n.relation === "near" ? `${n.km} km 以内` : `最寄り（${n.km} km 以内）`;
  }
}

// ---- ファイル（.json） ---------------------------------------------------------------------------------

/** 図のファイル（設定だけ。行は入らない）。 */
export const flowJson = (f: Flow, savedAt: string): string => JSON.stringify({ format: FORMAT, version: f.nodes.some((n) => isPart(n.kind)) ? VERSION : 1, savedAt, nodes: f.nodes, links: f.links, out: f.out }, null, 2) + "\n";

/** 設定の読み取り（形の違うところは、はじめの設定に）。 */
const READ: { [K in FirstKind]: (v: Record<string, unknown>) => Omit<NodeOf<K>, keyof Base> } = {
  table: (v) => ({ kind: "table", table: str(v.table) }),
  filter: (v) => ({
    kind: "filter", any: v.any === true, sql: str(v.sql),
    rules: objs(v.rules).map(ruleOf),
  }),
  aoi: (v) => ({ kind: "aoi", items: texts(v.items), km: str(v.km) }),
  columns: (v) => ({ kind: "columns", columns: pickedList(v.columns) }),
  calc: (v) => ({ kind: "calc", columns: objs(v.columns).map((x) => ({ name: str(x.name), expr: str(x.expr) })) }),
  group: (v) => ({ kind: "group", group: groupedOf(v.group), figures: objs(v.figures).map(figureOf) }),
  sort: (v) => ({ kind: "sort", keys: objs(v.keys).map((k) => ({ column: str(k.column), desc: k.desc === true })), limit: typeof v.limit === "number" && v.limit > 0 ? Math.trunc(v.limit) : 0 }),
  distinct: (v) => ({ kind: "distinct", columns: texts(v.columns), order: str(v.order), desc: v.desc !== false }),
  join: (v) => ({ kind: "join", type: typeOf(v.type), keys: keysOf(v.keys), columns: pickedList(v.columns) }),
  union: () => ({ kind: "union" }),
  near: (v) => ({ kind: "near", relation: oneOf(v.relation, ["intersects", "near", "nearest"], "intersects"), km: str(v.km, "10"), type: typeOf(v.type), columns: pickedList(v.columns) }),
};
const readNode = (kind: string, v: Record<string, unknown>) => (isPart(kind) ? PARTS[kind].read(v) : READ[kind as FirstKind](v));

/** ファイルの中身 → 図（読めない部品と線は落とし、落としたことを problems に）。 */
export function parseFlow(text: string, problems: string[] = []): Flow {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new AnalysisError(`JSON として読み込み不可: ${(e as Error).message}`);
  }
  if (!isObj(v) || v.format !== FORMAT) throw new AnalysisError(`組み立てた図以外のファイル（format が ${FORMAT} 以外）`);
  if (typeof v.version !== "number" || v.version > VERSION) throw new AnalysisError(`新しい版の図（version ${String(v.version)}）。このツールの更新が必要`);
  let f = emptyFlow();
  const all = Array.isArray(v.nodes) ? v.nodes : [];
  for (const x of all) {
    if (!isObj(x) || !str(x.id) || f.nodes.some((n) => n.id === x.id) || !(Object.hasOwn(READ, str(x.kind)) || isPart(str(x.kind)))) continue;
    const pos = isObj(x.pos) ? x.pos : {};
    const at = (k: unknown) => (typeof k === "number" && Number.isFinite(k) ? k : 0);
    f.nodes.push({ id: str(x.id), ...(str(x.label) ? { label: str(x.label) } : {}), pos: { x: at(pos.x), y: at(pos.y) }, ...readNode(str(x.kind), x) } as FlowNode);
  }
  if (f.nodes.length < all.length) problems.push(`読み込み不可の部品 ${all.length - f.nodes.length} 個を除外`);
  const links = objs(v.links);
  for (const l of links) if (!linkProblem(f, str(l.from), str(l.to), str(l.port))) f = addLink(f, str(l.from), str(l.to), str(l.port));
  if (f.links.length < links.length) problems.push(`接続不可の線 ${links.length - f.links.length} 本を除外`);
  return { ...f, out: f.nodes.some((n) => n.id === v.out) ? str(v.out) : null };
}
