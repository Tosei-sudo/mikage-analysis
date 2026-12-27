// SQL の「組み立て」の状態（図・選んだ部品・途中の件数）。できた SQL は sql/state.ts の flowSql へ（実行・読み込み計画・履歴はいつもの SQL と同じ）。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { status } from "../../../core/esri.js";
import { AnalysisError } from "../../../sql/engine";
import { suggestJoin } from "../../../sql/builder";
import { esriColumns, shapeColumn } from "../../../sql/esri-read";
import { browserClient } from "../../../sql/client";
import {
  type Flow, type FlowNode, type How, type Key, type Kind, type Link, type NodeOf, type Pos, type TablesOf, KINDS, addLink, addNode, columnsAt, context, countSql, emptyFlow, firstPort, flowSql,
  guessPart, insertOn, flowJson, linkProblem, outOf, parseFlow, patchNode, problemsOf, removeLink, removeNodes, setProbe, tidyJoin, valuesTo,
} from "../../../sql/flow";
import { probeWith } from "../../../sql/flow-probe";
import { loadSqlite } from "../../../sql/load";
import { SHAPE, parameters } from "../../../sql/text";
import { usedTables } from "../../../core/classification";
import { fileStamp, saveText } from "../../../export/save";
import * as st from "../state";
import { guessColumns } from "../words";

export const flow = signal<Flow>(emptyFlow());
/** 元に戻す用の、前の図（新しいものが後ろ）。 */
export const past = signal<Flow[]>([]);
const MOST_PAST = 100;
/** 続けて打つ・動かすあいだは、1 つの変更にまとめる（ms）。 */
const SAME = 1000;
let last = { key: "", at: 0 };
/** 図を変える。key: 同じ所を続けて変えたとき、元に戻すのを 1 回に。 */
function change(next: Flow, key = ""): void {
  const now = Date.now();
  const same = key !== "" && key === last.key && now - last.at < SAME;
  last = { key, at: now };
  if (!same) past.value = [...past.peek().slice(1 - MOST_PAST), flow.peek()];
  flow.value = next;
}
export function undo(): void {
  const before = past.peek().at(-1);
  if (!before) return;
  last = { key: "", at: 0 };
  batch(() => {
    past.value = past.peek().slice(0, -1);
    flow.value = before;
    if (!before.nodes.some((n) => n.id === picked.peek())) picked.value = null;
  });
}
/** 選んだ部品（右の欄）。 */
export const picked = signal<string | null>(null);
/** 部品の件数（その件数を数えたときの、部品までの SQL つき。変わったら古い）。 */
export const counts = signal<Record<string, { n: number; sql: string }>>({});

/** 表の列（聞いたもの、まだなら見込み）と形状。 */
export const tablesOf = computed<TablesOf>(() => {
  const [list, known, local] = [st.tables.value, st.columnsOf.value, st.localTables()];
  return (name) => {
    const t = list.find((x) => x.name === name);
    if (!t) {
      const l = local.find((x) => x.name === name);
      return l ? { title: l.title, columns: l.columns } : null;
    }
    const cols = known[name] ?? guessColumns(t);
    const shape = t.spatial !== false && !cols.some((c) => c.name.toUpperCase() === "SHAPE") && spatial.value[name] !== false;
    return { title: t.title, columns: shape ? [...cols, shapeColumn()] : cols };
  };
});
/** 形状のある表か（レイヤーの情報を聞いたあと）。 */
const spatial = signal<Record<string, boolean>>({});

/** SQLite を読み込んだか（「SQL を書く」の結果の列は、SQLite に聞く）。 */
const ready = signal(false);
setProbe(probeWith(() => {
  if (!ready.value) { void loadSqlite().then(() => { ready.value = true; }, (e: unknown) => status(`SQLite の読み込みに失敗: ${(e as Error).message}`, "bad")); return null; }
  return { tables: tablesOf.value, names: [...st.tables.value, ...st.localTables()].map((t) => t.name) };
}));

export const ctx = computed(() => context(flow.value, tablesOf.value));
export const problems = computed(() => problemsOf(flow.value, tablesOf.value));
export const out = computed(() => outOf(flow.value));
/** できた SQL か、直すところ。 */
export const made = computed<{ sql: string; error: string }>(() => {
  try { return { sql: flowSql(flow.value, tablesOf.value), error: "" }; } catch (e) {
    if (e instanceof AnalysisError) return { sql: "", error: e.message };
    throw e;
  }
});
effect(() => { st.flowSql.value = made.value.sql; });

/** その部品までの SQL（できなければ ""）。 */
export const sqlTo = (id: string): string => { try { return flowSql(flow.value, tablesOf.value, id); } catch { return ""; } };

// ---- 図の変更 ------------------------------------------------------------------------------------------

/** レイヤーの情報から、本当の列を聞く。 */
async function askColumns(name: string): Promise<void> {
  const t = st.tables.peek().find((x) => x.name === name);
  if (!t || spatial.peek()[name] !== undefined) return;
  try {
    const info = await browserClient().layer(t.url, false);
    batch(() => {
      spatial.value = { ...spatial.peek(), [name]: Boolean(info.geometryType) };
      st.columnsOf.value = { ...st.columnsOf.peek(), [name]: esriColumns(t, info.fields) };
    });
  } catch (e) {
    status(`${name} の列の取得に失敗: ${(e as Error).message}`, "warn");
  }
}

export const patch = (id: string, set: Record<string, unknown>) => change(patchNode(flow.peek(), id, set), `${id}:${Object.keys(set).join()}`);
export const move = (id: string, pos: Pos) => patch(id, { pos });
export function remove(ids: string[]): void {
  change(removeNodes(flow.peek(), new Set(ids)));
  if (picked.peek() && ids.includes(picked.peek()!)) picked.value = null;
}
export const unlink = (links: Link[]) => { if (links.length) change(links.reduce(removeLink, flow.peek())); };

/** 左右の口につながった元の表から、つなぐ列を見立てる（なければ null）。 */
function suggestKeys(f: Flow, id: string): Key | null {
  const c = context(f, tablesOf.peek());
  const [left, right] = ["left", "right"].map((port) => {
    const from = f.links.find((l) => l.to === id && l.port === port)?.from;
    if (!from) return null;
    // 途中の部品を通っていても、元の表の役割で見立てる
    let at: string | undefined = from;
    let source: FlowNode | undefined;
    while (at && !source) {
      const here: FlowNode | undefined = f.nodes.find((x) => x.id === at);
      if (here?.kind === "table") source = here;
      else at = f.links.find((l) => l.to === at)?.from;
    }
    const t = st.tables.peek().find((x) => x.name === (source as NodeOf<"table"> | undefined)?.table);
    return t ? { ...t, columns: columnsAt(c, from).filter((x) => x.name !== SHAPE) } : null;
  });
  const pair = left && right ? suggestJoin(left, right) : null;
  return pair ? { left: pair[0], right: pair[1] } : null;
}
/** 両方の口がつながって、どちらにも位置があるか（つながっていなければ null）。 */
function bothPlaced(f: Flow, id: string): boolean | null {
  const from = ["left", "right"].map((port) => f.links.find((l) => l.to === id && l.port === port)?.from);
  const c = context(f, tablesOf.peek());
  return from.every(Boolean) ? from.every((x) => columnsAt(c, x!).some((y) => y.name === SHAPE)) : null;
}
/** 線をつないだあと: まだ決めていない日時の列・分類の列・つなぐ列を見立てる。 */
function guess(f0: Flow, id: string): Flow {
  const f = guessPart(f0, tablesOf.peek(), id);
  const n = f.nodes.find((x) => x.id === id);
  if (!n || !(n.kind === "join" || n.kind === "exists" || n.kind === "around") || n.keys.some((k) => k.left && k.right)) return f;
  const placed = bothPlaced(f, id);
  if (n.kind !== "join" && n.how !== "key" && placed !== false) return f;
  const key = suggestKeys(f, id);
  // 「ある・ない」: ID どうしの結び付きがなければ、位置で
  if (n.kind === "exists" && placed && !(key && /ID$/i.test(key.left))) return patchNode(f, id, { how: "intersects" });
  return key ? patchNode(f, id, { keys: [key], ...(n.kind === "join" ? {} : { how: "key" }) }) : f;
}
/** その部品と、下流のすべてを見立てる（上流から順に）。 */
function guessFrom(f: Flow, id: string): Flow {
  const list: string[] = [];
  const go = (x: string) => { if (list.includes(x)) return; list.push(x); f.links.filter((l) => l.from === x).forEach((l) => go(l.to)); };
  go(id);
  return list.reduce(guess, f);
}
/** 相手の決め方を変える（同じ値なら、つなぐ列を見立てる）。 */
export function pickHow(id: string, how: How): void {
  const f = patchNode(flow.peek(), id, { how });
  const n = f.nodes.find((x) => x.id === id);
  const key = how === "key" && (n?.kind === "exists" || n?.kind === "around") && !n.keys.some((k) => k.left && k.right) ? suggestKeys(f, id) : null;
  change(key ? patchNode(f, id, { keys: [key] }) : f);
}
export function link(from: string, to: string, port: string): void {
  const why = linkProblem(flow.peek(), from, to, port);
  if (why) { status(`線を引けない: ${why}`, "warn"); return; }
  change(guessFrom(tidyJoin(addLink(flow.peek(), from, to, port), tablesOf.peek(), to), to));
}

/** 置く所: 空いたところ・部品の上（つなぐ）・線の上（間に入れる）。 */
export type On = { node: string } | { link: Link } | null;
const STEP = 250;

export function place(what: { kind: Kind; table?: string }, pos: Pos | null, on: On): void {
  const f0 = flow.peek();
  const base = on && "node" in on ? f0.nodes.find((n) => n.id === on.node) : null;
  // 表を部品の上に落とした: その部品と、置いた表の結合を作る
  if (what.kind === "table") {
    const at = pos && !base ? pos : base ? { x: base.pos.x, y: base.pos.y + 130 } : free(f0);
    const { flow: f, id } = addNode(f0, "table", at, { table: what.table });
    if (what.table) void askColumns(what.table);
    if (!base) { change(f); picked.value = id; return; }
    // 左か右の口が空いている部品なら、その口に
    const open = ["left", "right"].find((port) => port in KINDS[base.kind].ports && !f0.links.some((l) => l.to === base.id && l.port === port));
    if (open) {
      change(guessFrom(tidyJoin(addLink(open === "left" ? f : patchNode(f, id, { pos: { x: base.pos.x - STEP, y: base.pos.y + 90 } }), id, base.id, open), tablesOf.peek(), base.id), base.id));
      picked.value = base.id;
      return;
    }
    const { flow: g, id: join } = addNode(f, "join", { x: base.pos.x + STEP, y: base.pos.y + 50 });
    change(guess(addLink(addLink(g, base.id, join, "left"), id, join, "right"), join));
    picked.value = join;
    return;
  }
  // 線の上: 間に入れる（先の部品は右へずらす）
  if (on && "link" in on) {
    const from = f0.nodes.find((n) => n.id === on.link.from)!;
    const { flow: f, id } = addNode(f0, what.kind, { x: from.pos.x + STEP, y: from.pos.y });
    const near = f.nodes.find((n) => n.id === on.link.to)!;
    const shift = Math.max(0, from.pos.x + 2 * STEP - near.pos.x);
    const down = new Set<string>();
    const go = (x: string) => { if (down.has(x)) return; down.add(x); f0.links.filter((l) => l.from === x).forEach((l) => go(l.to)); };
    go(on.link.to);
    change(guess(insertOn({ ...f, nodes: f.nodes.map((n) => (down.has(n.id) ? { ...n, pos: { ...n.pos, x: n.pos.x + shift } } : n)) }, on.link, id), id));
    picked.value = id;
    return;
  }
  // 部品の上・押したとき: その部品の先につなぐ
  const after = base ?? (pos ? null : f0.nodes.find((n) => n.id === (picked.peek() ?? out.peek())) ?? null);
  const { flow: f, id } = addNode(f0, what.kind, after ? { x: after.pos.x + STEP, y: after.pos.y } : pos ?? free(f0));
  change(after ? guess(addLink(f, after.id, id, firstPort(what.kind)), id) : f);
  picked.value = id;
}
/** 空いたところ（左の列の下）。 */
function free(f: Flow): Pos {
  const left = f.nodes.filter((n) => n.pos.x < 200);
  return { x: 30, y: left.length ? Math.max(...left.map((n) => n.pos.y)) + 100 : 30 };
}

// ---- ファイル ------------------------------------------------------------------------------------------

export function save(): void {
  const f = flow.peek();
  if (!f.nodes.length) return;
  const names = f.nodes.flatMap((n) => (n.kind === "table" ? [n.table] : []));
  saveText(`SQLの組み立て_${fileStamp()}.json`, flowJson(f, new Date().toISOString()), "application/json", { what: "web-flow", used: usedTables([...new Set(names)]), count: f.nodes.length });
}
export async function open(file: File): Promise<void> {
  try {
    const problems: string[] = [];
    const f = parseFlow(await file.text(), problems);
    batch(() => {
      change(f);
      picked.value = null;
      fit.value += 1;
    });
    for (const n of f.nodes) if (n.kind === "table") void askColumns(n.table);
    status(`組み立てた図を読み込み: ${file.name}（部品 ${f.nodes.length} 個）${problems.length ? `。${problems.join("、")}` : ""}`, problems.length ? "warn" : "ok");
  } catch (e) {
    status(`組み立てた図の読み込みに失敗: ${(e as Error).message}`, "bad");
  }
}
/** すべて消す（「元に戻す」で戻る）。 */
export function clear(): void {
  change(emptyFlow());
  picked.value = null;
}
/** 図の全体が見えるように（増えたら）。 */
export const fit = signal(0);

// ---- 実行 ----------------------------------------------------------------------------------------------

/** 実行した結果の件数を、その部品に出す。 */
effect(() => {
  const r = st.result.value;
  const id = out.peek();
  if (!r || !id || r.sql !== made.peek().sql) return;
  counts.value = { ...counts.peek(), [id]: { n: r.rows.length, sql: r.sql } };
});
/** ここまでを結果にして実行。 */
export async function runTo(id: string): Promise<void> {
  change({ ...flow.peek(), out: id }, "out");
  await st.run();
}
export const counting = signal(false);
/** 途中の件数: 部品ごとの行の数（表は、サーバーに件数だけ聞く）。 */
export async function countAll(): Promise<void> {
  const f = flow.peek();
  const text = countSql(f, tablesOf.peek());
  counting.value = true;
  try {
    const next = { ...counts.peek() };
    const vals = Object.fromEntries(st.askedParameters.peek().map((k) => [k, st.values.peek()[k] ?? ""]));
    await Promise.all([
      text ? st.query("sql", text, vals).then((a) => { for (const [id, n] of a.rows) next[String(id)] = { n: Number(n), sql: sqlTo(String(id)) }; }) : null,
      ...f.nodes.filter((n): n is NodeOf<"table"> => n.kind === "table").map(async (n) => {
        const t = st.tables.peek().find((x) => x.name === n.table);
        if (!t) return;
        const r = await browserClient().ask(`${t.url}/query`, { where: t.where || "1=1", returnCountOnly: "true" });
        if (typeof r.count === "number") next[n.id] = { n: r.count, sql: sqlTo(n.id) };
      }),
    ]);
    counts.value = next;
  } catch (e) {
    status(`途中の件数: ${(e as Error).message}`, "bad");
  } finally {
    counting.value = false;
  }
}

/** 横に並べる値を読んでいる「クロス集計」の部品。 */
export const reading = signal<string | null>(null);
/** 横に並べる値の数（これより多い列は、並べても読めない）。 */
const MOST_VALUES = 30;
/** 「クロス集計」の横に並べる値を、ここまでの結果から読む。 */
export async function readValues(id: string): Promise<void> {
  if (reading.peek()) return;
  reading.value = id;
  try {
    const text = valuesTo(flow.peek(), tablesOf.peek(), id, MOST_VALUES + 2);
    const a = await st.query("sql", text, Object.fromEntries(parameters(text).map((k) => [k, st.values.peek()[k] ?? ""])));
    const found = [...new Set(a.rows.map((r) => (r[0] === null ? "" : String(r[0]))))];
    const all = [...found.filter(Boolean), ...(found.includes("") ? [""] : [])];
    if (!flow.peek().nodes.some((n) => n.id === id)) return;
    change(patchNode(flow.peek(), id, { values: all.slice(0, MOST_VALUES) }));
    status(all.length > MOST_VALUES ? `値が ${MOST_VALUES} を超えるため、はじめの ${MOST_VALUES} だけを横に並べた。残りは「計」に入る` : `横に並べる値を読み込み: ${all.length} 個`, all.length > MOST_VALUES ? "warn" : "ok");
  } catch (e) {
    status(`横に並べる値の読み込みに失敗: ${(e as Error).message}`, "bad");
  } finally {
    reading.value = null;
  }
}
