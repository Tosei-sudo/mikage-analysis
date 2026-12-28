import { KINDS, KIND_HAS_TABLE, KIND_ORDER, TABLES, type EdgeSpec, type RefSpec, type TableSpec } from "./schema";
import { attr, fmt, isNum, localTime, plain, quote, text, utcText } from "./util";
import { DATE_TYPES, NUMBER_TYPES, fieldName, fieldType, inClause, layerInfo, queryRows, type Rows } from "./esri";
import type { Config } from "./config";
import type { Source } from "./sources";
import type { SimNode } from "../graph/layout-ctl";
import { refresh, select } from "../graph/graph";
import { renderNotes } from "../ui/ui";
import { levelOfValues, rowValue, usedAll, type Used } from "./classification";
import { cap as capSetting, period as periodSetting, progressText, steps as stepsSetting } from "../ui/graph/state";

// ---------------------------------------------------------------- 点と線

export const MASTER_CAP = 20000;      // 基礎情報の上限
export const EXPAND_CAP = 1000;       // 1 回広げるときの 1 表の上限
export const RESOLVE_CAP = 2000;      // ID だけの点の行を読む上限（種類ごと）
export const NODE_LIMIT = 10000;      // 図に出す点の上限
export const CHUNK = 100;             // IN (…) の値の数

/** 表の 1 行（属性の値）。 */
export type Row = Record<string, any>;
/** 点（ネットワーク図の 1 つ。行を読むまでは stub）。 */
export interface GraphNode {
  id: string; kind: string; key: string; label: string; sub: string;
  /** ほかの表から指されただけで、行をまだ読んでいない。 */
  stub: boolean;
  rows: { src: Source; a: Row }[];
  /** つながりを読んだ（広げた）。 */
  queried: boolean;
  /** 上限まで読んで、まだあるところ。 */
  more: string[];
  /** 行を読んだが、なかった。 */
  missing: boolean;
}
/** 線（a < b）。labels: 関係の名前 → 本数。 */
export interface GraphEdge { key: string; a: string; b: string; labels: Map<string, number>; n: number }
/** 図に出す点（まとめた点・種類の点も）。 */
export interface ViewNode {
  id: string; kind: string; label: string; sub?: string; count: number; deg: number;
  stub?: boolean; missing?: boolean;
  /** この点にまとめた観測記録。 */
  merged?: string[];
  /** 多い葉をまとめた点。 */
  group?: { parent: string; kind: string; ids: string[] };
  /** 種類でまとめた図の点。 */
  kindNode?: boolean;
  node?: GraphNode;
}
/** 図（graph/graph.ts の computeView・computeKindView）。 */
export interface View {
  nodes: ViewNode[]; edges: GraphEdge[]; byId: Map<string, ViewNode>;
  adj: Map<string, Set<string>>; edgeByKey: Map<string, GraphEdge>; kinds: boolean;
}
/** 図の点の位置。sr: 画面での半径。 */
export interface Placed extends SimNode { v: ViewNode; sr?: number }
/** ネットワーク図の状態。 */
export interface GraphState {
  dirty: boolean; autoFit: boolean | string[]; searchToken: number;
  cfg: Config | null; fileName: string; mode: "start" | "all"; busy: number;
  nodes: Map<string, GraphNode>; edges: Map<string, GraphEdge>; adj: Map<string, Set<string>>;
  seenRows: Set<string>; rowNode: Map<string, GraphNode>; rowLevels: Map<Source, Set<string>>;
  shown: Set<string>; starts: Set<string>;
  /** 起点からたどって出した点（「段数」を変えたら出し直す。自分で広げた・出した点は入らない）。 */
  walked: Set<string>;
  hiddenKinds: Set<string>; hiddenNodes: Set<string>; openGroups: Set<string>;
  opts: { mergeObs: boolean; groupLeaves: boolean; groupMin: number; isolated: boolean; edgeLabels: boolean };
  byKind: boolean; loadedAll: Set<string>;
  areaByOid: Map<string, string>; classByPath: Map<string, string>;
  notes: { level: string; msg: string }[];
  view: View | null; pos: Map<string, Placed>; cam: { x: number; y: number; k: number };
  sel: string | null; hover: string | null; path: string[] | null;
}
export const S: GraphState = {
  dirty: true, autoFit: false, searchToken: 0,
  cfg: null, fileName: "", mode: "start", busy: 0,
  nodes: new Map(), edges: new Map(), adj: new Map(),
  seenRows: new Set(), rowNode: new Map(), rowLevels: new Map(),
  shown: new Set(), starts: new Set(), walked: new Set(),
  hiddenKinds: new Set(KIND_ORDER.filter((k) => KINDS[k].hidden)),
  hiddenNodes: new Set(), openGroups: new Set(),
  opts: { mergeObs: true, groupLeaves: true, groupMin: 12, isolated: false, edgeLabels: false },
  byKind: false, loadedAll: new Set(),
  areaByOid: new Map(), classByPath: new Map(),
  notes: [],
  view: null, pos: new Map(), cam: { x: 0, y: 0, k: 1 },
  sel: null, hover: null, path: null,
};
export const nid = (kind: string, key: unknown): string => `${kind}|${key}`;
export function note(level: string, msg: string): void {
  if (S.notes.some((n) => n.msg === msg)) return;
  S.notes.push({ level, msg });
  renderNotes();
}
export function nodeOf(kind: string, key: unknown, hint?: string): GraphNode {
  const id = nid(kind, key);
  let n = S.nodes.get(id);
  if (!n) {
    n = { id, kind, key: String(key), label: "", sub: "", stub: KIND_HAS_TABLE.has(kind), rows: [], queried: false, more: [], missing: false };
    S.nodes.set(id, n);
  }
  if (hint && !n.label) n.label = hint;
  return n;
}
export function link(a: GraphNode | null | undefined, b: GraphNode | null | undefined, label: string): void {
  if (!a || !b || a === b) return;
  const [x, y] = a.id < b.id ? [a, b] : [b, a];
  const key = `${x.id}\u0000${y.id}`;
  let e = S.edges.get(key);
  if (!e) {
    e = { key, a: x.id, b: y.id, labels: new Map(), n: 0 };
    S.edges.set(key, e);
    for (const id of [x.id, y.id]) { let s = S.adj.get(id); if (!s) S.adj.set(id, (s = new Set())); s.add(key); }
  }
  e.labels.set(label, (e.labels.get(label) || 0) + 1);
  e.n++;
}
export function neighbors(id: string): string[] {
  const out: string[] = [];
  for (const key of S.adj.get(id) || []) { const e = S.edges.get(key)!; out.push(e.a === id ? e.b : e.a); }
  return out;
}
export const rowVal = (src: Source, a: Row, role: string): any => { const f = fieldName(src, role); return f ? attr(a, f) : undefined; };
export function rowText(src: Source, a: Row, role: string): string {
  const v = rowVal(src, a, role);
  if (v === null || v === undefined) return "";
  if (isNum(v) && DATE_TYPES.has(fieldType(src, role))) return localTime(v);
  return text(v);
}
export const PATH_SEP = /\s*>\s*/;
export const lastPart = (p: string): string => p.split(PATH_SEP).pop()!;
export function parentPath(p: string): string {
  const parts = p.split(PATH_SEP);
  return parts.length > 1 ? parts.slice(0, -1).join(" > ") : "";
}
export function classNode(path: string): GraphNode | undefined {
  const p = path.split(PATH_SEP).join(" > ");
  const id = S.classByPath.get(p);
  if (id) return S.nodes.get(id);
  return nodeOf("class", `path:${p}`, lastPart(p));
}
export function targetOf(kind: string, v: string, by: "oid" | "path" | null | undefined, hint?: string): GraphNode | undefined {
  if (by === "oid") {
    const id = S.areaByOid.get(String(v));
    return id ? S.nodes.get(id) : nodeOf(kind, `oid:${v}`, hint);
  }
  if (by === "path") return classNode(v);
  return nodeOf(kind, v, hint);
}
export function keyOfRow(spec: TableSpec, src: Source, a: Row): string {
  let k = text(rowVal(src, a, spec.key!));
  if (!k && spec.pathRole) { const p = text(rowVal(src, a, spec.pathRole)); if (p) k = `path:${p.split(PATH_SEP).join(" > ")}`; }
  if (!k && spec.oidKey) { const o = attr(a, src.oidField); if (o !== undefined && o !== null) k = `oid:${o}`; }
  return k;
}
export function labelOf(spec: TableSpec, src: Source, a: Row): string {
  if (spec.pathRole) { const p = text(rowVal(src, a, spec.pathRole)); if (p) return lastPart(p); }
  for (const r of spec.label || []) { const t = rowText(src, a, r); if (t) return t; }
  return "";
}
export function subOf(spec: TableSpec, src: Source, a: Row): string {
  if (spec.pathRole) return text(rowVal(src, a, spec.pathRole));
  return (spec.sub || []).map((r) => rowText(src, a, r)).filter(Boolean).filter((t, i, l) => l.indexOf(t) === i).join("・");
}
/** 図に読んだ表と機密区分（行の 1 件ごとの区分も見る）。 */
export const graphUsed = (): Used => usedAll([...S.rowLevels].map(([src, values]) => new Map([[src.spec.t, levelOfValues(src.spec.t, values)]])));
/** 1 行を点と線に。 */
export function ingest(src: Source, a: Row): GraphNode | null {
  const spec = src.spec;
  let levels = S.rowLevels.get(src);
  if (!levels) S.rowLevels.set(src, (levels = new Set()));
  levels.add(rowValue({ roles: src.fields, words: src.words }, (name) => attr(a, name)));
  const oid = attr(a, src.oidField);
  const rk = `${src.url}#${oid}`;
  if (oid !== undefined && oid !== null) {
    if (S.seenRows.has(rk)) return S.rowNode.get(rk) || null;
    S.seenRows.add(rk);
  }
  let node: GraphNode | null = null;
  if (spec.kind) {
    const key = keyOfRow(spec, src, a);
    if (key) {
      node = nodeOf(spec.kind, key);
      S.rowNode.set(rk, node);
      if (node.stub) { node.label = labelOf(spec, src, a) || node.label || key; node.sub = subOf(spec, src, a); }
      node.stub = false;
      node.missing = false;
      if (node.rows.length < 30) node.rows.push({ src, a });
      if (spec.kind === "area" && oid !== undefined && oid !== null) S.areaByOid.set(String(oid), node.id);
      if (spec.pathRole) {
        const p = text(rowVal(src, a, spec.pathRole)).split(PATH_SEP).join(" > ");
        if (p) {
          const parent = parentPath(p);
          if (parent) link(node, classNode(parent), "上位");
        }
      }
      for (const r of spec.refs || []) refLinks(node, r, src, a);
    }
  }
  for (const e of spec.edges || []) edgeLinks(e, src, a);
  return node;
}
export function refLinks(node: GraphNode, r: RefSpec, src: Source, a: Row): void {
  if (r.onlyIfEmpty && text(rowVal(src, a, r.onlyIfEmpty))) return;
  let raw = rowVal(src, a, r.role), by = r.by;
  if (text(raw) === "" && r.fallback) { raw = rowVal(src, a, r.fallback.role); by = r.fallback.by; }
  const vals = r.list ? text(raw).split(/[,、;\s]+/).filter(Boolean) : [text(raw)].filter(Boolean);
  const hint = r.hint ? text(rowVal(src, a, r.hint)) : "";
  for (const v of vals) link(node, targetOf(r.kind, v, by, hint), r.label);
}
export function edgeLinks(e: EdgeSpec, src: Source, a: Row): void {
  const fromKey = text(rowVal(src, a, e.from[1]));
  if (!fromKey) return;
  if (e.skip) for (const [role, vals] of Object.entries(e.skip)) if (vals.includes(text(rowVal(src, a, role)))) return;
  let to;
  if (e.typed) {
    const kind = e.typed.types[text(rowVal(src, a, e.typed.type))];
    const item = text(rowVal(src, a, e.typed.item));
    if (!kind || !item) return;
    to = targetOf(kind, item, null, e.typed.hint ? text(rowVal(src, a, e.typed.hint)) : "");
  } else {
    const k = text(rowVal(src, a, e.to![1]));
    if (!k) return;
    to = targetOf(e.to![0], k, null, "");
  }
  const lab = e.labelRole ? text(rowVal(src, a, e.labelRole)) : "";
  link(nodeOf(e.from[0], fromKey), to, lab ? `${e.prefix || ""}${lab}` : e.label);
}

// ---------------------------------------------------------------- 読み込み

export const srcsOf = (spec: TableSpec): Source[] => (S.cfg && S.cfg.srcs.get(spec.t)) || [];
export async function fetchRows(src: Source, where: string | null, cap: number, orderRole?: string): Promise<Rows & { src: Source; failed?: boolean }> {
  try {
    return { src, ...(await queryRows(src, where, cap, orderRole)) };
  } catch (e) {
    note("bad", `${src.spec.t}（${src.at}）: ${(e as Error).message}`);
    return { src, rows: [], more: false, failed: true };
  }
}
export function progress(msg: string): void {
  progressText.value = msg || "";
}
export async function busy<T>(label: string, fn: () => Promise<T>): Promise<T> {
  S.busy++;
  progress(label);
  document.body.style.cursor = "progress";
  try { return await fn(); } finally {
    S.busy--;
    if (!S.busy) { progress(""); document.body.style.cursor = ""; }
  }
}
/** 期間・削除の where。 */
export function whereFor(spec: TableSpec, src: Source, from: number | null): string | null {
  const parts: string[] = [];
  const alive = spec.alive && fieldName(src, spec.alive);
  if (alive) parts.push(`${alive} IS NULL`);
  if (from) {
    const t = spec.time && fieldName(src, spec.time);
    const end = spec.ends && fieldName(src, spec.ends);
    if (t) parts.push(`${t} >= TIMESTAMP '${utcText(from)}'`);
    else if (end) parts.push(`(${end} >= TIMESTAMP '${utcText(from)}' OR ${end} IS NULL)`);
  }
  return parts.join(" AND ") || null;
}
/** 基礎情報（地域・カテゴリー・リスト・国・組織と紐付け・分類・個体・依頼グループ・衛星）を読む。 */
export async function preload(): Promise<void> {
  const specs = TABLES.filter((s) => s.master && srcsOf(s).length);
  await busy("基礎情報を取得中…", async () => {
    await Promise.all(TABLES.flatMap((s) => srcsOf(s)).map(layerInfo));
    const results = await Promise.all(specs.map((spec) => Promise.all(srcsOf(spec).map((src) => fetchRows(src, null, MASTER_CAP)))));
    // 表の順に取り込む（地域の OBJECTID・分類のパスを先に知る）。
    specs.forEach((spec, i) => results[i].forEach((r) => {
      for (const a of r.rows) ingest(r.src, a);
      if (r.more) note("warn", `${KINDS[spec.kind!] ? KINDS[spec.kind!].label : spec.t}は ${fmt(MASTER_CAP)} 件まで取得（全 ${fmt(r.total)} 件）`);
      if (!r.failed && !r.more && !r.src.where) r.src.full = true;
    }));
  });
}
/** 「全部」: 期間の記録と基礎情報を読む。 */
export async function loadAll(): Promise<void> {
  const days = Number(periodSetting.peek());
  const from = days ? Date.now() - days * 86400000 : null;
  const cap = Number(capSetting.peek());
  const specs = TABLES.filter((s) => !s.master && !s.linkedOnly && (s.kind || s.edges) && srcsOf(s).length && !(s.kind && S.hiddenKinds.has(s.kind)));
  await busy("取得中…", async () => {
    let done = 0;
    const results = await Promise.all(specs.map((spec) => Promise.all(srcsOf(spec).map(async (src) => {
      if (!(await layerInfo(src))) return null;
      const r = await fetchRows(src, whereFor(spec, src, from), cap, spec.time || spec.ends);
      progress(`取得中… ${++done} 表`);
      return r;
    }))));
    specs.forEach((spec, i) => results[i].forEach((r) => {
      if (!r) return;
      for (const a of r.rows) ingest(r.src, a);
      if (r.more) note("warn", `${spec.kind ? KINDS[spec.kind].label : TABLE_TITLE(spec)}は ${fmt(cap)} 件まで取得（${days ? "期間内" : "全"} ${fmt(r.total)} 件）。上限を上げるか、期間を短くして再取得`);
      if (spec.kind) S.loadedAll.add(spec.kind);
    }));
    for (const n of S.nodes.values()) S.shown.add(n.id);
    S.walked.clear();
    progress("ID のみの点の名前を取得中…");
    await resolveStubs([...S.nodes.values()].filter((n) => n.stub && !S.hiddenKinds.has(n.kind)));
  });
}
export const TABLE_TITLE = (spec: TableSpec): string => (({ TBL_IMAGE_REVIEW: "画像の評価", TBL_REQUEST_HISTORY: "出力履歴", TBL_BUILDING_AREA_LINK: "建物と地名の紐付け",
  TBL_BUILDING_CHANGE: "建物の変更記録", TBL_EVENT_LINK: "イベントの紐付け", TBL_REFERENCE_LINK: "参考情報の紐付け" } as Record<string, string>)[spec.t] || spec.t);
/** ID だけの点（ほかの表から指された点）の行を読む。 */
export async function resolveStubs(nodes: GraphNode[]): Promise<void> {
  const byKind = new Map<string, GraphNode[]>();
  for (const n of nodes) {
    if (!n.stub || n.missing || n.key.startsWith("path:")) continue;
    if (!byKind.has(n.kind)) byKind.set(n.kind, []);
    byKind.get(n.kind)!.push(n);
  }
  for (const [kind, list] of byKind) {
    const specs = TABLES.filter((s) => s.kind === kind && srcsOf(s).length);
    if (!specs.length) continue;
    const want = list.slice(0, RESOLVE_CAP);
    if (list.length > RESOLVE_CAP) note("warn", `${KINDS[kind].label}は ${fmt(RESOLVE_CAP)} 件まで名前を取得（他は ID で表示）`);
    for (const spec of specs) for (const src of srcsOf(spec)) {
      if (src.full || !(await layerInfo(src))) continue;
      const byOid = want.filter((n) => n.stub && n.key.startsWith("oid:")).map((n) => n.key.slice(4));
      const byKey = want.filter((n) => n.stub && !n.key.startsWith("oid:")).map((n) => n.key);
      const keyField = fieldName(src, spec.key!);
      const jobs = [];
      for (let i = 0; keyField && i < byKey.length; i += CHUNK) jobs.push(inClause(src, keyField, byKey.slice(i, i + CHUNK), NUMBER_TYPES.has(fieldType(src, spec.key!))));
      for (let i = 0; i < byOid.length; i += CHUNK) jobs.push(inClause(src, src.oidField, byOid.slice(i, i + CHUNK), true));
      for (const w of jobs) {
        const r = await fetchRows(src, w, CHUNK * 4);
        for (const a of r.rows) ingest(src, a);
      }
    }
    for (const n of want) if (n.stub) n.missing = true;
  }
}
/** ある種類の点を指す、表の役割。type・typeRole: 項目の種類の役割と値（紐付けの表）。 */
export interface Relation { spec: TableSpec; role: string; by?: "oid" | "path"; type?: string; typeRole?: string }
/** その種類の点を指す表と役割（広げるときに引く）。 */
export function relationsInto(kind: string): Relation[] {
  const out: Relation[] = [];
  for (const spec of TABLES) {
    for (const r of spec.refs || []) {
      if (r.kind !== kind) continue;
      if (!r.list) out.push({ spec, role: r.role, by: r.by });
      if (r.fallback && r.fallback.by === "path") out.push({ spec, role: r.fallback.role, by: "path" });
    }
    for (const e of spec.edges || []) {
      if (e.from[0] === kind) out.push({ spec, role: e.from[1] });
      if (e.to && e.to[0] === kind) out.push({ spec, role: e.to[1] });
      if (e.typed) for (const [type, k] of Object.entries(e.typed.types)) if (k === kind) out.push({ spec, role: e.typed.item, type, typeRole: e.typed.type });
    }
  }
  return out;
}
export function relValue(n: GraphNode, rel: Relation): string | null {
  if (rel.by === "oid") {
    if (n.key.startsWith("oid:")) return n.key.slice(4);
    for (const r of n.rows) { const o = attr(r.a, r.src.oidField); if (o !== undefined && o !== null) return String(o); }
    return null;
  }
  if (rel.by === "path") {
    if (n.key.startsWith("path:")) return n.key.slice(5);
    return n.sub || null;
  }
  return n.key.startsWith("oid:") || n.key.startsWith("path:") ? null : n.key;
}
/** 点のつながりを読み、隣の点を図（shown）に出す。足した点を返す。 */
async function expand(nodes: GraphNode[], shown = S.shown): Promise<GraphNode[]> {
  const cap = EXPAND_CAP;
  nodes = nodes.filter((n) => n && !n.id.startsWith("g|"));
  await resolveStubs(nodes.filter((n) => n.stub));
  const todo = nodes.filter((n) => !n.queried);
  const byKind = new Map<string, GraphNode[]>();
  for (const n of todo) { if (!byKind.has(n.kind)) byKind.set(n.kind, []); byKind.get(n.kind)!.push(n); }
  for (const [kind, list] of byKind) {
    for (const rel of relationsInto(kind)) {
      if (rel.spec.kind && S.hiddenKinds.has(rel.spec.kind)) continue;
      for (const src of srcsOf(rel.spec)) {
        if (src.full || !(await layerInfo(src))) continue;
        const f = fieldName(src, rel.role);
        if (!f) continue;
        const numeric = NUMBER_TYPES.has(fieldType(src, rel.role));
        const pairs = list.map((n) => [n, relValue(n, rel)] as const).filter(([, v]) => v !== null && v !== "");
        for (let i = 0; i < pairs.length; i += CHUNK) {
          const part = pairs.slice(i, i + CHUNK);
          let w = inClause(src, f, part.map(([, v]) => v), numeric);
          if (rel.type) { const tf = fieldName(src, rel.typeRole!); if (!tf) continue; w = `${tf} = ${quote(rel.type)} AND ${w}`; }
          const alive = rel.spec.alive && fieldName(src, rel.spec.alive);
          if (alive) w = `${alive} IS NULL AND ${w}`;
          const r = await fetchRows(src, w, cap, rel.spec.time || rel.spec.ends);
          for (const a of r.rows) ingest(src, a);
          if (r.more) {
            const what = rel.spec.kind ? KINDS[rel.spec.kind].label : TABLE_TITLE(rel.spec);
            for (const [n] of part) n.more.push(`${what}は ${fmt(cap)} 件まで（全 ${fmt(r.total)} 件）`);
          }
        }
      }
    }
    for (const n of list) n.queried = true;
  }
  const added: GraphNode[] = [];
  for (const n of nodes) {
    shown.add(n.id);
    for (const id of neighbors(n.id)) if (!shown.has(id)) { shown.add(id); added.push(S.nodes.get(id)!); }
  }
  await resolveStubs(added.filter((n) => n.stub && !S.hiddenKinds.has(n.kind)));
  return added;
}
/** 広げる。観測記録を対象物にまとめているときは、対象物から見つけた記録も同じ段で広げる（図では記録は対象物の 1 点なので）。 */
async function expandStep(list: GraphNode[], shown = S.shown): Promise<GraphNode[]> {
  const added = await expand(list, shown);
  if (!S.opts.mergeObs) return added;
  const things = new Set(list.filter((n) => n.kind === "thing").map((n) => n.id));
  const own = new Set(added.filter((n) => n.kind === "obs" && neighbors(n.id).some((id) => things.has(id))));
  if (!own.size) return added;
  const more = await expand([...own], shown);
  return added.filter((n) => !own.has(n)).concat(more);
}
/** 自分で広げる: 広げた点と足した点は、「段数」を変えても残す。 */
export async function expandOwn(list: GraphNode[]): Promise<void> {
  const added = await expandStep(list);
  for (const n of [...list, ...added]) S.walked.delete(n.id);
}
/** from から steps 段たどり、出す点を shown に足す（2 段目からは分類・カテゴリーなど多くにつながる点は広げない）。 */
async function walk(from: GraphNode[], steps: number, shown: Set<string>): Promise<void> {
  const name = from.length === 1 ? `「${from[0].label || from[0].key}」` : `起点 ${fmt(from.length)} 点`;
  await busy(`${name}からつながりを取得中…`, async () => {
    let frontier = from;
    for (let i = 0; i < steps && frontier.length; i++) {
      const list = i === 0 ? frontier : frontier.filter((n) => !KINDS[n.kind].hub && !S.hiddenKinds.has(n.kind));
      if (shown.size > NODE_LIMIT) { note("warn", `点が ${fmt(NODE_LIMIT)} を超えたため、つながりの取得を停止`); break; }
      progress(`${name}から ${i + 1} 段目を取得中…`);
      frontier = await expandStep(list, shown);
    }
  });
}
/** 図に出ている起点が、何段までたどったものか。 */
let traced = 0;
/** 起点からたどるのは 1 つずつ（途中で「段数」を変えたら、終わってから出し直す）。 */
let tracing: Promise<void> = Promise.resolve();
function inTurn(run: () => Promise<void>): Promise<void> {
  const mine = tracing.then(run);
  tracing = mine.catch(() => {});
  return mine;
}
const stepsNow = () => Number(stepsSetting.peek());
/** 起点からたどる。 */
export function startFrom(node: GraphNode): Promise<void> {
  return inTurn(async () => {
    S.starts.add(node.id);
    S.shown.add(node.id);
    S.hiddenNodes.delete(node.id);
    const before = new Set(S.shown);
    traced = stepsNow();
    await walk([node], traced, S.shown);
    for (const id of S.shown) if (!before.has(id)) S.walked.add(id);
    refresh(true);
    select(node.id);
  });
}
/** 「段数」を変えたとき: 起点（どれも）からたどり直して図に出す。自分で広げた・出した点は残す。出し入れした点の数（たどり直さなければ null）。 */
export async function retrace(): Promise<number | null> {
  let changed: number | null = null;
  await inTurn(async () => {
    const from = [...S.starts].map((id) => S.nodes.get(id)).filter((n) => n !== undefined);
    const steps = stepsNow();
    if (!from.length || steps === traced) return;
    const { walked } = S;
    const next = new Set<string>();
    await walk(from, steps, next);
    if (S.walked !== walked) return; // 待つ間に、図を消去した・設定ファイルを開き直した
    traced = steps;
    const old = [...walked].filter((id) => !next.has(id) && !S.starts.has(id));
    for (const id of old) { S.shown.delete(id); walked.delete(id); }
    const fresh = [...next].filter((id) => !S.shown.has(id));
    for (const id of fresh) { S.shown.add(id); walked.add(id); }
    changed = old.length + fresh.length;
    refresh(true);
  });
  return changed;
}
/** 隠していた種類を出したとき: その種類の表を読む（全部なら期間で、起点からなら図の点につながる行）。 */
export async function loadKind(kind: string): Promise<void> {
  const specs = TABLES.filter((s) => s.kind === kind && srcsOf(s).length && !s.master);
  if (!specs.length || S.loadedAll.has(kind)) return;
  await busy(`${KINDS[kind].label}を取得中…`, async () => {
    if (S.mode === "all") {
      const days = Number(periodSetting.peek());
      const from = days ? Date.now() - days * 86400000 : null;
      const cap = Number(capSetting.peek());
      for (const spec of specs) for (const src of srcsOf(spec)) {
        if (!(await layerInfo(src))) continue;
        const r = await fetchRows(src, whereFor(spec, src, from), cap, spec.time || spec.ends);
        for (const a of r.rows) { const n = ingest(src, a); if (n) S.shown.add(n.id); }
        if (r.more) note("warn", `${KINDS[kind].label}は ${fmt(cap)} 件まで取得（全 ${fmt(r.total)} 件）`);
      }
      S.loadedAll.add(kind);
      for (const n of S.nodes.values()) if (n.kind === kind) S.shown.add(n.id);
    } else {
      // 図の点のうち、この種類の表が指す点を広げ直す。
      const targets = new Set(specs.flatMap((s) => (s.refs || []).map((r) => r.kind)));
      const nodes = [...S.shown].map((id) => S.nodes.get(id)).filter((n): n is GraphNode => (n && targets.has(n.kind)) as boolean);
      // 図にない点も、次に「段数」を増やしてたどるときに、この種類を読む
      for (const n of S.nodes.values()) if (targets.has(n.kind)) n.queried = false;
      const keep = new Set(S.shown);
      await expand(nodes);
      // 広げ直しで出た点のうち、この種類だけ残す。
      for (const id of [...S.shown]) if (!keep.has(id)) { if (S.nodes.get(id)!.kind === kind) S.walked.add(id); else S.shown.delete(id); }
    }
  });
}
/** 選んだ点の詳細の表（承認の記録・変更記録・可動部など）。 */
export async function loadDetails(node: GraphNode): Promise<{ spec: TableSpec; src: Source; rows: Row[]; more: boolean }[]> {
  const out: { spec: TableSpec; src: Source; rows: Row[]; more: boolean }[] = [];
  for (const spec of TABLES.filter((s) => s.detailOf && s.detailOf.kind === node.kind)) {
    for (const src of srcsOf(spec)) {
      if (!(await layerInfo(src))) continue;
      const f = fieldName(src, spec.detailOf!.role);
      if (!f || node.key.startsWith("oid:")) continue;
      const r = await fetchRows(src, inClause(src, f, [node.key], NUMBER_TYPES.has(fieldType(src, spec.detailOf!.role))), 200, spec.detailOf!.order);
      out.push({ spec, src, rows: r.rows, more: r.more });
    }
  }
  return out;
}

// ---------------------------------------------------------------- 探す

/** 名前・ID で点を探す（基礎情報は読んだものから、ほかは表に問い合わせる）。 */
export async function searchAll(q: string, token: number): Promise<GraphNode[]> {
  const needle = plain(q);
  if (!needle) return [];
  const out: GraphNode[] = [];
  const perKind = new Map<string, number>();
  const push = (n: GraphNode | null | undefined) => {
    if (!n) return;
    const c = perKind.get(n.kind) || 0;
    if (c >= 8 || out.includes(n)) return;
    perKind.set(n.kind, c + 1);
    out.push(n);
  };
  for (const n of S.nodes.values()) {
    if (n.stub) continue;
    const spec = TABLES.find((s) => s.kind === n.kind && s.master);
    if (!spec || !spec.search) continue;
    const r = n.rows[0];
    const hay = [n.label, n.sub, ...(r ? spec.search.map((role) => rowText(r.src, r.a, role)) : [])].map(plain).join("\u0000");
    if (hay.includes(needle)) push(n);
  }
  const like = q.trim().replace(/[%_]/g, "").toUpperCase();
  if (!like) return out;
  const specs = TABLES.filter((s) => s.search && !s.master && srcsOf(s).length);
  await Promise.all(specs.map(async (spec) => {
    for (const src of srcsOf(spec)) {
      if (!(await layerInfo(src))) continue;
      const fields = spec.search!.map((r) => fieldName(src, r)).filter(Boolean);
      if (!fields.length) continue;
      let w = fields.map((f) => `UPPER(${f}) LIKE ${quote(`%${like}%`)}`).join(" OR ");
      const alive = spec.alive && fieldName(src, spec.alive);
      if (alive) w = `${alive} IS NULL AND (${w})`;
      const r = await fetchRows(src, w, spec.searchAs ? 60 : 8, spec.time || spec.ends);
      if (token !== S.searchToken) return;
      for (const a of r.rows) {
        const n = ingest(src, a);
        if (spec.searchAs === "thing" && n) {
          const t = neighbors(n.id).map((id) => S.nodes.get(id)).find((x) => x!.kind === "thing");
          push(t || n);
        } else push(n);
      }
    }
  }));
  return out;
}

