// 影響範囲の画面の状態と動き（決まりは impact.ts、画面は ImpactView.tsx）。サーバーに聞くのは、MIKAGE にダッシュボードの構成と、
// ArcGIS に表の列の情報だけ（業務の記録は読まない）。コメントは MIKAGE が書く。
import { computed, signal } from "@preact/signals-react";
import SCHEMA from "../schema/mikage-schema.json";
import { usedTables } from "../core/classification";
import { status } from "../core/esri.js";
import { fileStamp, saveCsv } from "../export/save";
import { browserClient } from "../sql/client";
import { csvText } from "../sql/csv";
import type { Column, ColumnType } from "../sql/engine";
import { type Table, esriColumns, shapeColumn } from "../sql/esri-read";
import { loadSqlite } from "../sql/load";
import { referenced } from "../sql/text";
import * as sql from "../ui/sql/state";
import * as api from "./api";
import { type Board, type BoardImpact, type Change, type ImpactTable, commentOf, effectLabel, impactOf, rowsOf } from "./impact";
import { sourcesOfView, viewNamed } from "./impact-parts";
import { type Panel, KIND_LABEL } from "./model";
import * as st from "./state";

/** 変えるもの（画面の選び方）。table が "" で metric があれば共通の指標。column の WHOLE は表ごと。 */
export interface Target {
  table: string;
  column: string;
  how: "gone" | "meaning";
  metric: string;
}
export const WHOLE = "*";

export const opened = signal(false);
export const tab = signal<"check" | "now">("check");
export const target = signal<Target>({ table: "", column: "", how: "gone", metric: "" });
/** 全ダッシュボード（読むまで null）と、調べる表（今の列）。 */
export const boards = signal<Board[] | null>(null);
export const checked = signal<ImpactTable[]>([]);
/** 変えたときの影響・今すでに動かないもの（調べるまで null）。 */
export const found = signal<BoardImpact[] | null>(null);
export const broken = signal<BoardImpact[] | null>(null);
/** 今していること（"" は何もしていない）。 */
export const busy = signal("");
export const error = signal("");
/** コメントで知らせたダッシュボード（変えるものごと）。 */
export const told = signal<Set<string>>(new Set());

export const titleOf = (p: Panel): string => p.title.trim() || KIND_LABEL[p.kind];

/** 使われている共通の指標とデータ（控えの shared.id）。 */
export const sharedUsed = computed<{ id: string; name: string; data: boolean }[]>(() => {
  const out = new Map<string, { id: string; name: string; data: boolean }>();
  const add = (x: { name: string }, data: boolean) => {
    const id = (x as { shared?: { id?: string } }).shared?.id;
    if (id && !out.has(id)) out.set(id, { id, name: x.name, data });
  };
  for (const b of boards.value ?? []) {
    if (b.hidden) continue;
    for (const m of b.layout.metrics ?? []) add(m, false);
    for (const d of b.layout.data) add(d, true);
  }
  return [...out.values()].sort((a, b) => Number(a.data) - Number(b.data) || a.name.localeCompare(b.name, "ja"));
});

export const tableNow = computed(() => checked.value.find((t) => t.name === target.value.table) ?? null);

/** 変えるものの名前（「撮像結果（CAPTURED）」）。 */
export const nameWith = (title: string, name: string): string => (title && title !== name ? `${title}（${name}）` : name);
const columnTitle = (t: ImpactTable, column: string): string => nameWith(t.columns.find((c) => c.name === column)?.alias ?? "", column);

/** サーバーの別名がないとき（名前と同じとき）は、MIKAGE の表の定義の別名（同じ役割か、同じ名前の列）。 */
function named(t: Table, columns: Column[]): Column[] {
  const fields = (SCHEMA.tables as unknown as Record<string, { fields: { name: string; alias: string; role: string | null }[] }>)[t.kind]?.fields ?? [];
  return columns.map((c) => {
    if (c.alias && c.alias !== c.name) return c;
    const f = fields.find((x) => (c.role ? x.role === c.role : x.name === c.name));
    return f ? { ...c, alias: f.alias } : c;
  });
}

/** 変えるものを言う文（「撮像依頼の出力履歴（TBL_REQUEST_HISTORY）の列「撮像結果（CAPTURED）」」）。選んでいなければ ""。 */
export const targetLabel = computed(() => {
  const g = target.value;
  if (g.metric) {
    const m = sharedUsed.value.find((x) => x.id === g.metric);
    return m ? `共通の${m.data ? "データ" : "指標"}「${m.name}」` : "";
  }
  const t = tableNow.value;
  if (!t || !g.column) return "";
  return g.column === WHOLE ? `表「${nameWith(t.title, t.name)}」` : `${nameWith(t.title, t.name)}の列「${columnTitle(t, g.column)}」`;
});

/** 知らせる文のはじめ（「…の列「…」を消すか、名前を変える予定です」）。 */
export function planWords(): string {
  const g = target.peek();
  const what = g.metric ? "の定義を変える" : g.column === WHOLE ? "を消す" : g.how === "gone" ? "を消すか、名前を変える" : "の値や意味を変える";
  return `${targetLabel.peek()}${what}予定です`;
}

export function changeOf(g: Target): Change | null {
  if (g.metric) return { kind: "metric", id: g.metric };
  if (!g.table || !g.column) return null;
  return g.column === WHOLE ? { kind: "table", table: g.table } : { kind: "column", table: g.table, column: g.column, how: g.how };
}

// ---- 表の列 ------------------------------------------------------------------------------------------

const col = (name: string, type: ColumnType = "TEXT"): Column => ({ name, type, role: "", alias: "", oid: false });
const local = (): ImpactTable[] => sql.localTables().map((t) => ({ name: t.name, title: t.title, kind: "", roles: {}, columns: t.columns.map((c) => col(c.name, c.type)) }));

/** レイヤーの情報から、今の列（読めなければ列は空）。 */
async function ask(t: Table): Promise<ImpactTable> {
  const base = { name: t.name, title: t.title, kind: t.kind, roles: t.roles };
  try {
    const info = await browserClient().layer(t.url, true);
    const columns = [...named(t, esriColumns(t, info.fields)), ...(info.geometryType ? [shapeColumn()] : [])];
    const view = t.kind ? "" : viewNamed([t.name, t.title, String(info.raw.name ?? "")]);
    return { ...base, columns, ...(view ? { from: [view, ...sourcesOfView(view)] } : {}) };
  } catch {
    return { ...base, columns: [] };
  }
}

/** 影響範囲を調べる表: ダッシュボードの SQL が使う表と more の、今の列（使わない表は列なしで名前だけ）。 */
export async function tablesFor(list: Board[], more: string[] = []): Promise<ImpactTable[]> {
  const all = sql.tables.peek();
  const names = all.map((t) => t.name);
  const used = new Set(more);
  for (const b of list) {
    for (const x of [...b.layout.data, ...b.layout.panels.flatMap((p) => [p, ...(p.layers ?? [])])]) {
      if (x.lang === "sql") for (const n of referenced(x.text, names)) used.add(n);
    }
    // SPARQL はどの表を読むかを列から決めるので、すべての表の列が要る
    if ([...b.layout.data, ...b.layout.panels].some((x) => x.lang === "sparql" && x.text.trim())) for (const n of names) used.add(n);
  }
  const got = await Promise.all(all.map((t): Promise<ImpactTable> | ImpactTable => (used.has(t.name) ? ask(t) : { name: t.name, title: t.title, kind: t.kind, roles: t.roles, columns: [] })));
  return [...got, ...local()];
}

// ---- 調べる ------------------------------------------------------------------------------------------

/** 順（あとから頼んだものだけを使う）。 */
let turn = 0;

/** 画面を開く（構成と列を読み直し、今すでに動かないものを調べる）。 */
export async function openImpact(): Promise<void> {
  opened.value = true;
  await load();
}

export function closeImpact(): void {
  turn++;
  opened.value = false;
  busy.value = "";
}

export async function load(): Promise<void> {
  const now = ++turn;
  error.value = "";
  found.value = broken.value = null;
  busy.value = "ダッシュボードの構成を取得中…";
  try {
    const [list] = await Promise.all([api.layouts(), loadSqlite()]);
    if (now !== turn) return;
    busy.value = "表の列を確認中…";
    const g = target.peek();
    const tables = await tablesFor(list, g.table ? [g.table] : []);
    if (now !== turn) return;
    boards.value = list;
    checked.value = tables;
    busy.value = "今すでに動かないものを確認中…";
    const bad = await impactOf({ kind: "now" }, list, tables, { cancelled: () => now !== turn });
    if (!bad || now !== turn) return;
    broken.value = bad;
    await run(now);
  } catch (e) {
    if (now === turn) error.value = (e as Error).message;
  } finally {
    if (now === turn) busy.value = "";
  }
}

async function run(now: number): Promise<void> {
  const change = changeOf(target.peek());
  const list = boards.peek();
  found.value = null;
  if (!change || !list) return;
  busy.value = "影響を確認中…";
  const got = await impactOf(change, list, checked.peek(), {
    cancelled: () => now !== turn,
    progress: (done, all) => { busy.value = `影響を確認中…（${done} / ${all}）`; },
  });
  if (got && now === turn) found.value = got;
}

/** 変えるものを選ぶ（選び終えていれば、すぐ調べる）。 */
export async function choose(patch: Partial<Target>): Promise<void> {
  const was = target.peek();
  const next = { ...was, ...patch };
  if (patch.table !== undefined && patch.table !== was.table) next.column = "";
  target.value = next;
  if (!boards.peek()) return;
  const now = ++turn;
  error.value = "";
  found.value = null;
  try {
    const t = sql.tables.peek().find((x) => x.name === next.table);
    if (t && !tableNow.peek()?.columns.length) {
      busy.value = "表の列を確認中…";
      const got = await ask(t);
      if (now !== turn) return;
      checked.value = checked.peek().map((x) => (x.name === got.name ? got : x));
      if (!got.columns.length) throw new Error(`${nameWith(t.title, t.name)} の列を読めない（サーバーに接続できないか、見る権限なし）`);
    }
    // 開いている間に調べ終えていなければ、続ける
    if (!broken.peek()) {
      const bad = await impactOf({ kind: "now" }, boards.peek()!, checked.peek(), { cancelled: () => now !== turn });
      if (bad && now === turn) broken.value = bad;
    }
    await run(now);
  } catch (e) {
    if (now === turn) error.value = (e as Error).message;
  } finally {
    if (now === turn) busy.value = "";
  }
}

// ---- CSV・コメント --------------------------------------------------------------------------------------

export function saveImpactCsv(list: BoardImpact[], name: string): void {
  const rows = rowsOf(list, titleOf).map((r) => [
    r.board ? r.board.title : `自分だけのダッシュボード ${r.count} 件`, r.board?.id ?? "", r.owner, r.at, r.panels.join("、"), r.n, effectLabel(r.effect), r.why,
  ]);
  saveCsv(`${name}_${fileStamp()}.csv`, csvText(["ダッシュボード", "ID", "作成者", "使っているところ", "影響を受けるパネル", "数", "どうなるか", "理由"], rows), { what: "web-impact", used: usedTables(["TBL_DASHBOARD"]), count: rows.length });
}

/** コメントを書けるもの（自分のものと、コメントの欄を出さない大画面用は除く）。 */
export const canTell = (b: BoardImpact): boolean => !b.board.mine && b.board.layout.use !== "wall";
/** 知らせた印のキー（変えるものとダッシュボード）。 */
export const toldKey = (b: BoardImpact): string => `${tab.peek() === "now" ? "now" : JSON.stringify(changeOf(target.peek()))} ${b.board.id}`;

/** 答えが届かず書き直しても 2 つにならないよう、書けるまで同じ ID で頼む。 */
const newIds = new Map<string, string>();

/** 選んだダッシュボードに 1 つずつコメントを書く。答えは、書けなかったものの理由。 */
export async function tell(text: string, list: BoardImpact[], step: (done: number) => void): Promise<{ board: Board; why: string }[]> {
  const failed: { board: Board; why: string }[] = [];
  for (const [i, b] of list.entries()) {
    const key = toldKey(b);
    const newId = newIds.get(key) ?? api.newDashId("DC-");
    newIds.set(key, newId);
    try {
      await api.addComment(b.board.id, { newId, body: commentOf(text, b, titleOf) });
      newIds.delete(key);
      told.value = new Set([...told.peek(), key]);
    } catch (e) {
      failed.push({ board: b.board, why: (e as Error).message });
    }
    step(i + 1);
  }
  const done = list.length - failed.length;
  if (done) status(`${done} 件のダッシュボードにコメントで知らせた`, failed.length ? "warn" : "ok");
  return failed;
}

/** ダッシュボードを開く（一覧に戻ると、この画面に戻る）。 */
export const openBoard = (id: string): Promise<void> => st.open(id);
