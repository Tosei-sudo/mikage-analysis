// 共通の指標の状態と動き（決まりは shared.ts、読んだ定義は shared-book.ts、画面は SharedPage.tsx・SharedParts.tsx。書くのは MIKAGE）。
import { computed, effect, signal } from "@preact/signals-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { status } from "../core/esri.js";
import * as sql from "../ui/sql/state";
import * as api from "./api";
import { DataStore } from "./data";
import type { Board } from "./impact";
import { type Metric, metricSql } from "./metrics";
import { type DataDef, type Layout, type Panel, KIND_LABEL, layoutValue, withLayers } from "./model";
import { wantOf } from "./need";
import { periodWhere } from "./period";
import {
  type Clash, type Draft, type SharedItem, type SharedKind, CLASH_WORDS, addShared, changesValue, clashesOf, dataCopy, draftOf, draftProblem, isChanged, isLinked, newDraft,
  offered, replaceClash, usable, usesOf, viaMetric,
} from "./shared";
import { firstItems } from "./shared-first";
import { book, bookError, latest, putBook, readBook } from "./shared-book";
import * as st from "./state";

/** 共通の指標の表があるか（なければ、ボタンも印も出さない）。 */
export const available = computed(() => Boolean(st.listing.value?.metrics));
export const items = computed<SharedItem[]>(() => book.value?.items ?? []);
export const canEdit = computed(() => Boolean(book.value?.canEdit) && !st.readOnly.value);
export const itemOf = (id: string | undefined): SharedItem | undefined => (id ? items.value.find((x) => x.id === id) : undefined);

// ダッシュボードの編集を始めたら、選べる共通の指標を読む
effect(() => { if (st.editing.value && available.value) void readBook(); });
/** 定義を読めなかった理由。 */
export const loadError = computed(() => (book.value ? "" : bookError.value));
/** 開いているダッシュボードを、控えで計算している理由（"" は今の定義で計算）。 */
export const stale = computed(() => (bookError.value && isLinked(st.layout.value) ? bookError.value : ""));

// ---- ダッシュボードで使う -------------------------------------------------------------------------------

/** 「共通の指標…」（パネルを追加）の窓。 */
export const pickOpen = signal(false);

/** 編集中のダッシュボードに共通の指標を入れる（元のデータも。もうあれば、それ）。入れられなければ null。 */
export function take(id: string): { data: string; metric: string } | null {
  try {
    const { layout, ...got } = addShared(st.layout.peek(), items.peek(), id);
    st.putLayout(layout);
    return got;
  } catch (e) {
    status((e as Error).message, "bad", true);
    return null;
  }
}

/** 共通の指標の数値のパネルを作る（編集の窓で、グラフなどに変えられる）。 */
export function addPanel(id: string): void {
  const got = take(id);
  pickOpen.value = false;
  if (got) st.editorPanel.value = viaMetric({ ...st.blankPanel("number"), title: got.metric }, got.data, got.metric);
}

/** データ name の行で使える、まだこのダッシュボードにない共通の指標。 */
export const offeredFor = (name: string): SharedItem[] => (available.value ? offered(st.layout.value, items.value, name) : []);
/** 「データ…」の窓で足せる共通のデータ。 */
export const sharedDataLeft = (defs: DataDef[]): { id: string; def: DataDef }[] =>
  (available.value ? usable(items.value, "data").filter((x) => !defs.some((d) => d.shared?.id === x.id)).map((x) => ({ id: x.id, def: dataCopy(x, { name: x.name }) })) : []);

/** パネル p の記録（同じ期間・同じ絞り込み）の全体での、変わる前の定義の値と今の値（式だけが変わったとき。ほかは null）。 */
export function valuesAround(p: Panel, m: Metric, x: SharedItem): [SqlValue, SqlValue] | null {
  const b = x.changed?.before;
  if (!b || b.source !== x.source || b.text === x.text || !p.data || m.data !== p.data) return null;
  try {
    const conds = st.linkConds(p);
    const of = (expr: string) => st.dataStore().run(metricSql({ ...m, expr }, []), {}, (n) => [...st.periodConds(n), ...conds(n)]).rows[0]?.[0] ?? null;
    return [of(b.text), of(m.expr)];
  } catch {
    return null;
  }
}

// ---- 「共通の指標」の画面 ---------------------------------------------------------------------------------

export const pageOpen = signal(false);
/** 左で選んだ定義（"" はなし・新しいもの）。 */
export const chosen = signal("");
/** 書いている定義（選んだものの今の版か、新しいもの）。 */
export const draft = signal<Draft | null>(null);
/** 真ん中に出すもの。 */
export const tab = signal<"form" | "history" | "clashes">("form");
export const history = signal<SharedItem[] | null>(null);
export const historyError = signal("");
export const busy = signal(false);
/** 全ダッシュボード（使っているところ・同じ名前の一覧。null は読んでいない・読んでいる間）。 */
export const boards = signal<Board[] | null>(null);
export const boardsError = signal("");

/** 今の版から変えたところがあるか。 */
export const changed = computed(() => { const d = draft.value; return Boolean(d) && (d!.id ? isChanged(d!, itemOf(d!.id)) : Boolean(d!.name || d!.text.trim() || d!.note)); });
export const problem = computed(() => {
  const d = draft.value;
  if (!d) return "";
  if (d.id && !isChanged(d, itemOf(d.id))) return "";
  return draftProblem(d, items.value) || (d.id && !d.reason.trim() ? "変更の理由を入力" : "");
});

/** 共通の定義の ID → 使っているダッシュボードとパネル。 */
const uses = computed(() => {
  const out = new Map<string, Use[]>();
  for (const board of boards.value ?? []) for (const [id, panels] of usesOf(board.layout)) out.set(id, [...(out.get(id) ?? []), { board, panels: [...panels] }]);
  return out;
});
export interface Use { board: Board; panels: string[] }
export const usesFor = (id: string): Use[] => uses.value.get(id) ?? [];
export const panelCount = (id: string): number => usesFor(id).reduce((n, x) => n + x.panels.length, 0);
/** 使っているパネルの題と、それを見ている知らせのしきい値。 */
export function placesOf({ board, panels }: Use): { titles: string[]; alerts: string[] } {
  const all = withLayers(board.layout.panels);
  const titleOf = (id: string) => { const p = all.find((x) => x.id === id); return p ? p.title.trim() || KIND_LABEL[p.kind] : id; };
  return { titles: panels.map(titleOf), alerts: (board.layout.alerts ?? []).filter((a) => panels.includes(a.panel) && a.on !== "rows").map((a) => `${a.value}`) };
}

export async function loadBoards(): Promise<void> {
  try {
    boards.value = await api.layouts();
    boardsError.value = "";
  } catch (e) {
    boardsError.value = (e as Error).message;
  }
}

/** 書きかけがあれば確かめてから。 */
const leaving = async (): Promise<boolean> => !changed.peek() || st.sure("共通の指標", "保存していない変更あり。破棄する", "破棄", true);

export async function openPage(id = "", show: "form" | "history" | "clashes" = "form"): Promise<void> {
  pageOpen.value = true;
  void loadBoards();
  const old = items.peek();
  await readBook(0);
  // 読み直している間に選んだ・書き始めたものは、そのまま（書いていなければ、読んだ定義に）
  const mine = draft.peek();
  if (!pageOpen.peek()) return;
  if (mine) {
    const now = itemOf(mine.id);
    if (now && now.revision !== mine.revision && !isChanged(mine, old.find((x) => x.id === mine.id))) put(now);
    return;
  }
  const first = items.peek().find((x) => x.id === id) ?? usable(items.peek(), "metric")[0] ?? items.peek()[0];
  put(first);
  if (show !== "form") await showTab(show);
}

export async function closePage(): Promise<void> {
  if (!(await leaving())) return;
  pageOpen.value = false;
  draft.value = null;
  chosen.value = "";
  boards.value = null;
  trials.close();
  // 開いているダッシュボードに、今の定義を
  st.takeDefs();
}

function put(x: SharedItem | undefined): void {
  chosen.value = x?.id ?? "";
  draft.value = x ? draftOf(x) : null;
  tab.value = "form";
  history.value = null;
  historyError.value = "";
}

export async function choose(id: string): Promise<void> {
  if (id === chosen.peek() && tab.peek() === "form") return;
  if (id !== chosen.peek() && !(await leaving())) return;
  if (id === chosen.peek()) tab.value = "form";
  else put(itemOf(id));
}

export async function start(kind: SharedKind): Promise<void> {
  if (!(await leaving())) return;
  const was = itemOf(chosen.peek());
  put(undefined);
  nextId = api.newDashId("DM-");
  draft.value = newDraft(kind, kind === "metric" ? (was?.kind === "data" ? was.id : was?.source) ?? "" : "");
}

/** 書きかけをやめる（選んでいるものの今の版に）。 */
export function giveUp(): void {
  put(itemOf(chosen.peek()) ?? usable(items.peek(), "metric")[0]);
}

export const edit = (patch: Partial<Draft>): void => { if (draft.peek()) draft.value = { ...draft.peek()!, ...patch }; };

export async function showTab(which: "form" | "history" | "clashes"): Promise<void> {
  tab.value = which;
  const id = chosen.peek();
  if (which !== "history" || !id) return;
  history.value = null;
  historyError.value = "";
  try {
    const got = await api.metricHistory(id);
    if (chosen.peek() === id) history.value = got;
  } catch (e) {
    if (chosen.peek() === id) historyError.value = (e as Error).message;
  }
}

/** 前の版の中身を書きかけに入れる（保存すると新しい版になる）。 */
export function bringBack(past: SharedItem): void {
  const now = itemOf(past.id);
  if (!now) return;
  draft.value = { ...draftOf(past), revision: now.revision, reason: `版 ${past.revision} に戻す` };
  tab.value = "form";
}

// ---- 保存 ------------------------------------------------------------------------------------------

/** 答えが届かず押し直しても 2 つにならないように、保存できるまで同じ ID で。 */
let nextId = api.newDashId("DM-");

async function write(list: Parameters<typeof api.saveMetrics>[0], done: string): Promise<boolean> {
  if (busy.peek()) return false;
  busy.value = true;
  try {
    putBook(await api.saveMetrics(list));
    status(done);
    return true;
  } catch (e) {
    status(`共通の指標を保存できない: ${(e as Error).message}`, "bad", true);
    return false;
  } finally {
    busy.value = false;
  }
}

export async function save(): Promise<void> {
  const d = draft.peek();
  if (!d || problem.peek() || !changed.peek()) return;
  const boardsNow = d.id ? usesFor(d.id).length : 0;
  const id = d.id ?? nextId;
  if (await write([{ ...d, text: d.text.trim(), unit: d.unit.trim(), note: d.note.trim(), reason: d.reason.trim(), ...(d.id ? {} : { newId: nextId }) }], `「${d.name}」を保存${boardsNow ? `（${boardsNow} つのダッシュボードには、次に開いたとき・更新のときに反映）` : ""}`)) {
    nextId = api.newDashId("DM-");
    put(itemOf(id));
  }
}

/** はじめの指標（まだ登録していないもの）。 */
export const firstLeft = computed(() => (canEdit.value && available.value ? firstItems(st.resolver(), items.value) : []));
export async function saveFirst(): Promise<void> {
  const r = st.resolver();
  await st.learnColumns(["TBL_REQUEST_HISTORY", "TBL_IMAGE_CATALOG", "TBL_IMAGE_DONE", "TBL_IMAGE_REVIEW", "TBL_TRAINING_RESULT"].filter((t) => r.has(t)));
  const list = firstItems(st.resolver(), items.peek());
  const names = list.filter((x) => x.kind === "metric").map((x) => x.name);
  if (list.length && await write(list, `はじめの指標を登録: ${names.join("・")}`) && !draft.peek()) put(usable(items.peek(), "metric")[0]);
}

// ---- 値を試す（直近 30 日） ------------------------------------------------------------------------------

export type Cell = { value: SqlValue } | { error: string; many?: boolean };
export interface Trial {
  name: string;
  unit: string;
  digits: number | null;
  now: Cell | null;
  next: Cell | null;
}
/** 今の版と書いている版の、直近 30 日の値。元のデータを直すときは、それを使う指標ごと。 */
export const trial = signal<{ list: Trial[]; rows: { now: Cell | null; next: Cell | null }; columns: string[]; time: string } | null>(null);
export const trialBusy = signal(false);

/** 読んだ元のデータの置き場（同じ SQL・同じ日時の列なら読み直さない）。画面を閉じると消す。 */
class Trials {
  private store: DataStore | null = null;
  private had = new Map<string, Promise<{ table: string; time: string }>>();
  private count = 0;
  /** 元のデータを直近 30 日の分だけ読む。答えは、置いた表の名前と日時の列。 */
  async data(text: string, time: string, force: boolean): Promise<{ table: string; time: string; store: DataStore }> {
    this.store ??= new DataStore();
    const store = this.store;
    const key = `${time}\u0000${text}`;
    let got = this.had.get(key);
    if (!got) {
      const name = `元${++this.count}`;
      const def: DataDef = { name, lang: "sql", text, key: "", ...(time ? { time } : {}) };
      const want = wantOf(name, { panels: [], data: [def], links: [] } as Pick<Layout, "panels" | "data" | "links">, "30d");
      got = sql.query("sql", text, {}, { force, want, shape: false }).then((a) => {
        store.load(name, a, a.time);
        return { table: name, time: time === "-" ? "" : time || store.timeColumn(name) };
      });
      this.had.set(key, got);
      got.catch(() => this.had.delete(key));
    }
    return { ...(await got), store };
  }
  close(): void {
    this.store?.close();
    this.store = null;
    this.had.clear();
  }
}
const trials = new Trials();

interface Asked { text: string; time: string; expr: string | null }
async function valueOf({ text, time, expr }: Asked, force: boolean): Promise<Cell> {
  try {
    const got = await trials.data(text, time, force);
    if (time && time !== "-" && !got.store.columns(got.table).includes(time)) return { error: `期間で使う日時の列「${time}」なし` };
    const query = expr === null ? `SELECT COUNT(*) FROM "${got.table}"` : metricSql({ name: "値", data: got.table, expr, unit: "", digits: null, note: "" }, []);
    const where = got.time ? periodWhere(got.time, "30d") : "";
    const a = got.store.run(query, {}, (n) => (n === got.table && where ? [where] : []));
    return { value: a.rows[0]?.[0] ?? null };
  } catch (e) {
    return { error: (e as Error).message, ...(e instanceof sql.ManyReads ? { many: true } : {}) };
  }
}

let trialTurn = 0;
/** 書いている定義と今の版の値を計算する。 */
export async function runTrial(force = false): Promise<void> {
  const d = draft.peek();
  const turn = ++trialTurn;
  if (!d) {
    trial.value = null;
    return;
  }
  trialBusy.value = true;
  const now = itemOf(d.id);
  const differs = changesValue(d, now);
  const dataOf = (id: string): Asked | null => { const x = itemOf(id); return x ? { text: x.text, time: x.time, expr: null } : null; };
  const [before, after] = d.kind === "data" ? [now ? dataOf(now.id) : null, d.text.trim() ? { text: d.text, time: d.time, expr: null } : null] : [now ? dataOf(now.source) : null, dataOf(d.source)];
  const ask = async (x: Asked | null, expr: string | null): Promise<Cell | null> => (x && (expr === null || expr.trim()) ? valueOf({ ...x, expr }, force) : null);
  const row = async (m: Pick<SharedItem, "name" | "unit" | "digits">, was: string | null, next: string | null): Promise<Trial> => {
    const a = now && was !== null ? await ask(before, was) : null;
    return { name: m.name, unit: m.unit, digits: m.digits, now: a, next: differs && next !== null ? await ask(after, next) : null };
  };
  const list: Trial[] = [];
  if (d.kind === "metric") list.push(await row(d, now?.text ?? null, d.text));
  else for (const m of items.peek().filter((x) => x.kind === "metric" && x.source === d.id && !x.retired)) list.push(await row(m, m.text, m.text));
  const rows = { now: await ask(before, null), next: differs ? await ask(after, null) : null };
  let [columns, time]: [string[], string] = [[], ""];
  try {
    const x = after ?? before;
    if (x) {
      const got = await trials.data(x.text, x.time, force);
      [columns, time] = [got.store.columns(got.table), got.store.timeColumn(got.table)];
    }
  } catch { /* 理由は上の値に */ }
  if (turn !== trialTurn) return;
  trial.value = { list, rows, columns, time };
  trialBusy.value = false;
}

/** 書く手が止まってから計算する。 */
const WAIT = 700;
let waiting = 0;
const meaning = computed(() => (pageOpen.value && draft.value ? JSON.stringify([draft.value.id, draft.value.revision, draft.value.kind, draft.value.source, draft.value.text, draft.value.time, book.value !== null]) : ""));
effect(() => {
  clearTimeout(waiting);
  trialTurn++;
  if (!meaning.value) {
    trial.value = null;
    trialBusy.value = false;
    return;
  }
  // 選び直したときはすぐ、書いている間は手が止まってから
  waiting = window.setTimeout(() => void runTrial(), changed.peek() ? WAIT : 0);
});
effect(() => { void chosen.value; trial.value = null; });

// ---- 同じ名前で式が違うもの ---------------------------------------------------------------------------------

export interface BoardClash { board: Board; clash: Clash }
export const clashes = computed<BoardClash[]>(() => (boards.value ?? []).flatMap((board) => clashesOf(latest(board.layout), items.value).map((clash) => ({ board, clash }))));
/** 知らせた（この画面を開いている間）。 */
export const told = signal<ReadonlySet<string>>(new Set());
export const clashKey = ({ board, clash }: BoardClash): string => `${board.id} ${clash.kind} ${clash.at}`;

/** 自分のダッシュボードの 1 つを「共通に置き換える」（読み直して、その 1 つだけを変えて保存）。 */
export async function replace({ board, clash }: BoardClash): Promise<void> {
  if (busy.peek() || !board.mine) return;
  if (st.item.peek()?.id === board.id && st.editing.peek()) {
    status(`「${board.title}」は編集中。「指標…」の「共通に置き換える」か、保存してから`, "warn", true);
    return;
  }
  const what = clash.kind === "metric" ? `指標「${clash.at}」` : `パネル「${clash.title}」の SQL`;
  if (!(await st.sure("共通に置き換える", `「${board.title}」の${what}を、共通の指標「${clash.item.name}」に置き換えて保存${clash.how === "same" ? "" : "。値が変わることがある"}`, "置き換え"))) return;
  busy.value = true;
  try {
    const got = await api.one(board.id);
    const before = latest(got.layout!);
    const c = clashesOf(before, items.peek()).find((x) => x.kind === clash.kind && x.at === clash.at);
    if (c) {
      const { layout, left } = replaceClash(before, c, items.peek());
      await api.save({ id: got.id, revision: got.revision, title: got.title, description: got.description, shared: got.shared, layout: layoutValue(layout), changes: `${what}を共通の指標「${c.item.name}」に置き換え` });
      status(`「${got.title}」の${what}を共通の指標に置き換え${left.length ? `（${left.map((t) => `「${t}」`).join("")}は同じデータのほかの指標もいっしょに使うため、手で変更）` : ""}`, left.length ? "warn" : undefined, left.length > 0);
    }
    if (st.item.peek()?.id === board.id) await st.open(board.id, st.values.peek());
    await loadBoards();
  } catch (e) {
    status(`置き換えに失敗: ${(e as Error).message}`, "bad", true);
  } finally {
    busy.value = false;
  }
}

/** ほかの人のダッシュボード: 作成者にコメントで知らせる。 */
export async function tell(x: BoardClash): Promise<void> {
  const { board, clash } = x;
  if (busy.peek()) return;
  busy.value = true;
  try {
    const where = clash.kind === "metric" ? `このダッシュボードだけの指標「${clash.at}」` : `パネル「${clash.title}」`;
    await api.addComment(board.id, {
      newId: api.newDashId("DC-"), ...(clash.kind === "panel" ? { panel: clash.at, panelTitle: clash.title } : {}),
      body: `${where}は、共通の指標「${clash.item.name}」と同じ名前で定義が別（${CLASH_WORDS[clash.how]}）。同じ値にするには、ダッシュボードの一覧の「共通の指標」の「同じ名前で式が違うもの」で「共通に置き換える」。別の意味なら名前を変更`,
    });
    told.value = new Set([...told.peek(), clashKey(x)]);
    status(`${board.owner} に「${board.title}」のコメントで連絡`);
  } catch (e) {
    status(`コメントを書けない: ${(e as Error).message}`, "bad", true);
  } finally {
    busy.value = false;
  }
}

/** 開いている（編集中の）ダッシュボードの 1 つを「共通に置き換える」。 */
export function replaceHere(c: Clash): void {
  const { layout, left } = replaceClash(st.layout.peek(), c, items.peek());
  st.putLayout(layout);
  status(`「${c.title}」を共通の指標に置き換え（保存で確定）${left.length ? `。${left.map((t) => `「${t}」`).join("")}は手で変更` : ""}`, left.length ? "warn" : undefined);
}
export const clashesHere = computed<Clash[]>(() => (available.value ? clashesOf(st.layout.value, items.value) : []));
