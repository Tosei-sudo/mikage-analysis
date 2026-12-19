// ダッシュボードの画面の状態と動き（一覧・開く・パネルを問う・共通の条件・押して絞り込み・編集・保存・自動更新）。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { modal, status } from "../core/esri.js";
import { el } from "../core/util.js";
import { S } from "../core/data.js";
import * as sql from "../ui/sql/state";
import * as ms from "../ui/map/state";
import { chartToNote } from "../notes/note";
import { currentView, views } from "../ui/views";
import * as api from "./api";
import * as script from "./script";
import { DataStore } from "./data";
import { withCalc } from "./calc";
import { type DataLink, type Selection, condsFor, dimsOf, labelOf, matching, notWhere, tuplesOf, whereOf } from "./link";
import { parameters, quoteName, referenced, selectsAll } from "../sql/text";
import { dateNames } from "../sql/dates";
import {
  type Bookmark, type BookmarkSel, type DashItem, type DataDef, type Layout, type LinkMode, type Panel, type PanelKind, type SelValue, type TreeMode, DEFAULT_SIZE, MAX_BOOKMARKS, affected, buildSql,
  binOf, builtPanel, compact, defaultLink, freeSpot, hashOf, isTreeMode, layoutValue, moveTo, newGauge, newLayout, newList, newSelector, panelId, paramsOf, portOf, selectorSql, shareUrl, titleFor,
} from "./model";
import { isEmpty, selectorFromText, selectorKey, selectorLabel, selectorText, selectorValues, selectorWhere, selectorWithin } from "./selector";
import { isPeriod, periodLabel, periodRange, periodWhere } from "./period";
import { type Metric, expandMetrics, metricsFor, renameMetric } from "./metrics";
import { type DrillStep, canDrill, drillBuild, drillSql, levelAt, stepLabel } from "./drill";
import { newGoal } from "./forecast";
import { type CompareHow, type Shift, compareRange, shiftOf } from "./compare";
import { type Fired, checkAlerts, panelLevels } from "./alerts";
import { type Arrange, arrange } from "./arrange";
import { forget, touch } from "./prefs";
import { type Suggestion, suggestPanels } from "./suggest";
import { prefs } from "./prefs";
import type { Made } from "./templates";
import * as masters from "./masters";
import { COLUMN_NAMES, guessColumn, treeSelector } from "./trees";

export interface PanelResult {
  state: "running" | "done" | "error" | "many";
  /** 問いの答え（式の transform のあと）。 */
  answer?: sql.Answer;
  error?: string;
  /** 読み込みが多いときの要求の見込み。 */
  requests?: number;
  /** 式の誤り（答えは式の前のまま出す）。 */
  scriptError?: string;
  /** データのパネル: 全体（ほかの選択で絞り込んだときの、絞る前の答え）。 */
  base?: sql.Answer;
  /** データのパネル: 印を付ける行（自分の選択・強調）。 */
  marked?: Set<number>;
  /** データのパネル: 行を見分ける列（選べる列。空なら選べない）。 */
  dims?: string[];
  /** 前の期間と比べる: 前の期間の答え（期間なしのときは why）。 */
  prev?: { how: CompareHow; range: [string, string]; shift: Shift; answer: sql.Answer } | { how: CompareHow; why: string };
}

export interface DataResult {
  state: "running" | "done" | "error" | "many";
  rows?: number;
  columns?: string[];
  error?: string;
  requests?: number;
  cut?: boolean;
  /** 計算する列を足せなかった理由。 */
  problems?: string[];
}

/** 確かめる（はい: true）。 */
async function sure(title: string, text: string, ok: string, danger = false): Promise<boolean> {
  return Boolean(await modal(title, [el("p", { text })], [{ label: "取消", value: null }, { label: ok, value: true, cls: danger ? "danger" : "primary" }]));
}

const DISCARD = "編集中の変更を破棄";

export const listing = signal<api.Listing | null>(null);
export const listError = signal("");
export const listBusy = signal(false);
export type ListTab = "mine" | "all" | "fav" | "recent";
export const listTab = signal<ListTab>("mine");

/** 開いているダッシュボード（新しく作っているときは id が ""）。 */
export const item = signal<DashItem | null>(null);
/** 出している構成（編集中は手元の案）。 */
export const layout = signal<Layout>(newLayout());
export const editing = signal(false);
export const dirty = signal(false);
/** 共通の条件の今の値。 */
export const values = signal<Record<string, string>>({});
export const results = signal<Record<string, PanelResult>>({});
export const openError = signal("");
export const opening = signal(false);
/** 読めなかったところ（構成の一部）。 */
export const problems = signal<string[]>([]);
/** 編集の窓で開いているパネル（新しいパネルは新しい id）。 */
export const editorPanel = signal<Panel | null>(null);
/** ダッシュボードの設定の窓。 */
export const settingsOpen = signal(false);
/** 「ダッシュボードに追加」の窓（足すパネル）。 */
export const adding = signal<{ panel: Panel; fromResult: boolean } | null>(null);
/** SQL の画面でパネルを書き直している（「パネルに反映」で戻る）。 */
export const sqlEdit = signal<{ panelId: string; title: string } | null>(null);
export const lastRun = signal<number | null>(null);
/** データの読み込みの様子（名前ごと）。 */
export const dataResults = signal<Record<string, DataResult>>({});
/** 選択（パネルごとに 1 つ）。 */
export const selections = signal<Selection[]>([]);
/** データの窓を開いている。 */
export const dataOpen = signal(false);
/** 大きく出しているパネル（null はなし）。 */
export const maximized = signal<string | null>(null);
/** 重ねたパネルの、今出しているタブ（重ねる先の id → 出すパネルの id）。 */
export const activeTab = signal<Record<string, string>>({});
/** 開いたときの案内を出しているか。 */
export const splashOpen = signal(false);
/** パネルの答えを表で見る窓（パネルの id。null は閉じる）。 */
export const dataView = signal<string | null>(null);
/** 期間の切り替えの今の値（"all"・決まった範囲の名前・「YYYY-MM-DD~YYYY-MM-DD」。"" は期間の切り替えを出さない）。 */
export const period = signal("");
/** 元の記録を見る窓（null は閉じる）。 */
export const records = signal<{ title: string; note: string; answer: sql.Answer } | null>(null);
/** この画面を閉じるまでの条件の組（見る人が付けたもの。保存しない）。 */
export const sessionMarks = signal<Bookmark[]>([]);
/** 元に戻す・やり直すの数（ボタンの使える・使えない）。 */
export const undoState = signal({ undo: 0, redo: 0 });
/** ひな形の窓・データから提案の窓・条件の組の窓。 */
export const templatesOpen = signal(false);
export const suggestOpen = signal(false);
export const bookmarksOpen = signal(false);
/** ドリルダウンでたどった段（パネルの id → 段。開き直すと全体に戻る）。 */
export const drills = signal<Record<string, DrillStep[]>>({});
/** ドリルスルーで開く前のダッシュボード（「戻る」で開き直す）。 */
export const backStack = signal<{ id: string; title: string; given: Record<string, string> }[]>([]);
/** データの置き場（開いているダッシュボードの分だけ）。 */
let store = new DataStore();
export const dataStore = () => store;

export const readOnly = computed(() => listing.value?.readOnly ?? true);
export const canEdit = computed(() => !readOnly.value && Boolean(item.value) && (item.value!.id === "" || item.value!.mine));
export const params = computed(() => paramsOf(layout.value.panels, layout.value.params));

// ---- 一覧 -----------------------------------------------------------------------------------------

export async function loadList(): Promise<void> {
  listBusy.value = true;
  listError.value = "";
  try {
    listing.value = await api.list();
    if (!listing.value.items.some((x) => x.mine) && listTab.peek() === "mine" && listing.value.items.length) listTab.value = "all";
  } catch (e) {
    listError.value = (e as Error).message;
  } finally {
    listBusy.value = false;
  }
}

// ---- 開く ------------------------------------------------------------------------------------------

/** アドレスを今のダッシュボードと値に合わせる（開き直すと同じものが出る）。 */
function syncHash(): void {
  const it = item.peek();
  const want = it?.id ? hashOf(it.id, values.peek()) : "";
  const now = location.hash;
  if (currentView.peek() !== "dashboard") return;
  if (want && now !== want) history.replaceState(null, "", want);
  if (!want && now.startsWith("#dashboard")) history.replaceState(null, "", "#dashboard");
}

/** アドレスで期間・条件の組を渡す名前（?期間=7d・?条件の組=名前）。 */
export const PERIOD_KEY = "期間";
export const MARK_KEY = "条件の組";

/** 開いたときの期間（アドレスの ?期間= か、決めたはじめの期間。期間の切り替えを出さないときは ""）。 */
function initialPeriod(l: Layout, given: Record<string, string>): string {
  if (!l.period) return "";
  const v = given[PERIOD_KEY];
  return v && isPeriod(v) ? v : isPeriod(l.period) ? l.period : "all";
}

function initialValues(l: Layout, given: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of paramsOf(l.panels, l.params)) out[p.name] = given[p.name] ?? p.value;
  return out;
}

/** 開く（values は URL の ?名前=値）。 */
export async function open(id: string, given: Record<string, string> = {}): Promise<void> {
  if (editing.peek() && dirty.peek() && !(await sure("ダッシュボードを開く", "保存していない変更あり。破棄して開く", DISCARD, true))) return;
  stopRuns();
  opening.value = true;
  openError.value = "";
  try {
    if (!listing.peek()) void loadList();
    const found: string[] = [];
    const it = await api.one(id, found);
    resetData();
    batch(() => {
      item.value = it;
      layout.value = it.layout ?? newLayout();
      values.value = initialValues(layout.value, given);
      problems.value = found;
      editing.value = false;
      dirty.value = false;
      results.value = {};
      selections.value = initialSelections(layout.value, given);
      maximized.value = null;
      activeTab.value = {};
      splashOpen.value = Boolean(layout.value.splash?.trim());
      period.value = initialPeriod(layout.value, given);
      sessionMarks.value = [];
      records.value = null;
      drills.value = {};
    });
    clearHistory();
    touch(it.id);
    const mark = given[MARK_KEY] && !params.peek().some((x) => x.name === MARK_KEY) ? layout.peek().bookmarks?.find((b) => b.name === given[MARK_KEY]) : undefined;
    if (mark) applyBookmark(mark, false);
    syncHash();
    runAll();
  } catch (e) {
    openError.value = (e as Error).message;
    item.value = null;
  } finally {
    opening.value = false;
  }
}

/** 一覧に戻る。 */
export async function close(force = false): Promise<void> {
  if (!force && editing.peek() && dirty.peek() && !(await sure("一覧に戻る", "保存していない変更あり。破棄して一覧に戻る", DISCARD, true))) return;
  stopRuns();
  resetData();
  batch(() => {
    item.value = null;
    layout.value = newLayout();
    editing.value = false;
    dirty.value = false;
    results.value = {};
    openError.value = "";
    problems.value = [];
    period.value = "";
    sessionMarks.value = [];
    drills.value = {};
    backStack.value = [];
  });
  clearHistory();
  syncHash();
  void loadList();
}

/** 新しいダッシュボード（保存するまで表にない）。 */
export function create(panels: Panel[] = [], data: DataDef[] = [], links: DataLink[] = [], extra: Partial<Pick<Layout, "period">> & { title?: string; description?: string } = {}): void {
  stopRuns();
  resetData();
  const l = newLayout();
  l.panels = compact(panels);
  l.data = data;
  l.links = links;
  if (extra.period) l.period = extra.period;
  batch(() => {
    item.value = { id: "", title: extra.title ?? "新しいダッシュボード", description: extra.description ?? "", owner: listing.peek()?.user ?? "", shared: true, revision: 0, updated: null, mine: true };
    layout.value = l;
    values.value = initialValues(l, {});
    editing.value = true;
    dirty.value = panels.length > 0;
    results.value = {};
    problems.value = [];
    period.value = initialPeriod(l, {});
    maximized.value = null;
    activeTab.value = {};
    sessionMarks.value = [];
    drills.value = {};
    backStack.value = [];
  });
  clearHistory();
  runAll();
}

/** ひな形から作る（保存するまで表にない）。 */
export function createFrom(m: Made): void {
  create(m.panels, m.data, m.links, { period: m.period, title: m.title, description: m.description });
}

// ---- 問う ------------------------------------------------------------------------------------------

/**
 * SELECT * でも形状（SHAPE）を読むか: データ（記録 1 件が 1 行。地図のパネルの元になる）と、地図のパネル。
 * ほかのパネル・SHAPE と書いた SQL は書いたとおり。
 */
export const wantsShapeFor = (kind: PanelKind | "data", text: string) => (kind === "data" || kind === "map") && selectsAll(text);

const queue = new Set<string>();
const forced = new Set<string>();
let looping = false;
let epoch = 0;

function setResult(id: string, r: PanelResult | null): void {
  const next = { ...results.peek() };
  if (r) next[id] = r;
  else delete next[id];
  results.value = next;
}

function stopRuns(): void {
  epoch++;
  queue.clear();
  forced.clear();
}

/** パネルを問い直す（並べた順に 1 つずつ）。 */
export function schedule(ids: string[], force = false): void {
  const next = { ...results.peek() };
  const local: string[] = [];
  for (const id of ids) {
    const p = layout.peek().panels.find((x) => x.id === id);
    if (!p || !p.text.trim()) {
      delete next[id];
      continue;
    }
    if (p.data) {
      local.push(id);
      continue;
    }
    queue.add(id);
    if (force) forced.add(id);
    next[id] = { ...next[id], state: "running" };
  }
  results.value = next;
  if (local.length) relink(local);
  if (!looping && queue.size) void loop();
}

/** すべて問い直す（データは読み直す）。 */
export function runAll(): void {
  refreshPresets();
  loadMasters();
  loadData(layout.peek().data.map((d) => d.name));
  schedule(layout.peek().panels.filter((p) => !p.data).map((p) => p.id));
}

async function loop(): Promise<void> {
  looping = true;
  try {
    while (queue.size) {
      const order = layout.peek().panels.map((p) => p.id);
      const id = [...queue].sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
      queue.delete(id);
      const force = forced.delete(id);
      const p = layout.peek().panels.find((x) => x.id === id);
      if (p) await runOne(p, force);
    }
    lastRun.value = Date.now();
  } finally {
    looping = false;
  }
}

/**
 * パネルの問い（実行するもの）: ドリルダウン中はたどった段の集計に、指標(名前) は登録した式に（第 4 弾）。
 * 指標がなければ MetricError。
 */
export function panelText(p: Panel): string {
  const path = drills.peek()[p.id];
  const text = path?.length && p.data && p.build && p.drill ? drillSql(p.kind, p.data, p.build, p.drill, path) : p.text;
  return p.lang === "sql" ? expandMetrics(text, metricsFor(layout.peek().metrics ?? [], p.data)) : text;
}

async function runOne(p: Panel, force: boolean): Promise<void> {
  const mine = epoch;
  let r: PanelResult;
  try {
    let a = await sql.query(p.lang, panelText(p), values.peek(), { force, cancelled: () => mine !== epoch, shape: wantsShapeFor(p.kind, p.text) });
    let scriptError = "";
    if (p.script.trim()) {
      try {
        const t = await script.transform(p.script, a.columns, a.rows);
        if (t) a = { ...a, ...t, cut: a.cut || t.cut };
      } catch (e) {
        scriptError = (e as Error).message;
      }
    }
    r = { state: "done", answer: a, scriptError };
  } catch (e) {
    r = e instanceof sql.ManyReads ? { state: "many", requests: e.requests, error: e.message } : { state: "error", error: (e as Error).message };
  }
  if (mine !== epoch) return;
  // 問うている間にパネルを変えたら、その結果は捨てる（もう一度問う）
  const now = layout.peek().panels.find((x) => x.id === p.id);
  if (!now || now.text !== p.text || now.lang !== p.lang || now.script !== p.script) return;
  setResult(p.id, r);
}

// ---- 共通の条件・押して絞り込み ---------------------------------------------------------------------

export function setValues(patch: Record<string, string>): void {
  const changed = Object.keys(patch).filter((k) => (values.peek()[k] ?? "") !== patch[k]);
  if (!changed.length) return;
  values.value = { ...values.peek(), ...patch };
  syncHash();
  const set = new Set(changed);
  const reload = layout.peek().data.filter((d) => d.lang === "sql" && parameters(d.text).some((n) => set.has(n))).map((d) => d.name);
  if (reload.length) loadData(reload);
  schedule(affected(layout.peek().panels, changed).map((p) => p.id));
}

/** 押して絞り込み: 押した値を入れる（同じ値をもう一度押すと外す）。 */
export function pick(p: Panel, value: unknown): void {
  if (!p.pick) return;
  const v = value === null || value === undefined ? "" : String(value);
  setValues({ [p.pick.param]: values.peek()[p.pick.param] === v ? "" : v });
}

// ---- 条件のパネル ------------------------------------------------------------------------------------

/** 条件のパネルの選択（データを絞るとき。値がなければ null）。 */
function selectorSelection(p: Panel, v: SelValue | null): Selection | null {
  const s = p.selector;
  if (!s || s.param || !p.data || isEmpty(v)) return null;
  const m = { ...masters.context(), columns: store.columns(p.data), time: timeColumnOf(p.data) };
  const where = selectorWhere(s, v, Date.now(), m);
  const within = selectorWithin(s, v, m);
  return where ? { panel: p.id, data: p.data, dims: [s.column], tuples: [], where, label: selectorLabel(s, v, m, p.title), pick: v!, ...(within ? { within } : {}) } : null;
}

/** MIKAGE の基礎情報を読む（分類のツリー・衛星の条件のパネルがあれば）。読めたら、その選択の条件を作り直す。 */
function loadMasters(panels: Panel[] = layout.peek().panels): void {
  const want = [...new Set(panels.flatMap((p) => (p.kind === "selector" && p.selector && isTreeMode(p.selector.mode) ? [p.selector.mode as masters.MasterKind] : [])))];
  if (want.length) void masters.load(want, reselectTrees);
}

/** 分類のツリー・衛星の選択の条件を、今の基礎情報で作り直す（衛星の別名などが読めたあと）。 */
function reselectTrees(): void {
  if (refreshTrees()) relink();
  else relink(layout.peek().panels.filter((p) => p.kind === "selector" && p.selector && isTreeMode(p.selector.mode)).map((p) => p.id));
}

/** 分類のツリー・衛星の選択の条件を作り直す（基礎情報・データの列が変わったとき）。変わったか。 */
function refreshTrees(): boolean {
  let changed = false;
  const next = selections.peek().flatMap((x) => {
    const p = layout.peek().panels.find((q) => q.id === x.panel);
    if (!p?.selector || !isTreeMode(p.selector.mode) || !x.pick) return [x];
    const y = selectorSelection(p, x.pick);
    if (y?.where === x.where && y.label === x.label && y?.within === x.within) return [x];
    changed = true;
    return y ? [y] : [];
  });
  if (changed) selections.value = next;
  return changed;
}

/** 開いたときの条件のパネルの値（given はアドレスの ?名前=値。共通の条件の名前と同じものは共通の条件に）。 */
function initialSelections(l: Layout, given: Record<string, string> = {}): Selection[] {
  const params = new Set(paramsOf(l.panels, l.params).map((x) => x.name));
  return l.panels.flatMap((p) => {
    const s = p.selector;
    if (p.kind !== "selector" || !s || s.param) return [];
    const key = selectorKey(p.title, s);
    const v = key in given && !params.has(key) ? selectorFromText(s, given[key]) : s.initial;
    const sel = v ? selectorSelection(p, v) : null;
    return sel ? [sel] : [];
  });
}

/** 条件のパネルの今の値（共有のリンクに入れる。データを絞る条件のみ）。 */
function selectorLinkValues(): Record<string, string> {
  const l = layout.peek();
  const params = new Set(paramsOf(l.panels, l.params).map((x) => x.name));
  const out: Record<string, string> = {};
  for (const x of selections.peek()) {
    const p = l.panels.find((q) => q.id === x.panel);
    if (p?.kind !== "selector" || !p.selector || !x.pick) continue;
    const key = selectorKey(p.title, p.selector);
    const text = selectorText(p.selector, x.pick);
    if (key && text && !params.has(key)) out[key] = text;
  }
  return out;
}

/** 日付の決まった範囲（今日・直近 7 日…）を今日から数え直す（更新のとき。日をまたいでも合うように）。 */
function refreshPresets(): void {
  let changed = false;
  const next = selections.peek().map((x) => {
    if (!x.pick?.preset) return x;
    const p = layout.peek().panels.find((q) => q.id === x.panel);
    const y = p ? selectorSelection(p, x.pick) : null;
    if (y && y.where !== x.where) {
      changed = true;
      return y;
    }
    return x;
  });
  if (changed) selections.value = next;
}

/** 条件のパネルで選ぶ（データを絞る・共通の条件に入れる。null は解除）。 */
export function setSelector(p: Panel, v: SelValue | null): void {
  const s = p.selector;
  if (!s) return;
  if (s.param) {
    setValues(selectorValues(s, v));
    return;
  }
  const sel = selectorSelection(p, v);
  const others = selections.peek().filter((x) => x.panel !== p.id);
  selections.value = sel ? [...others, sel] : others;
  relink();
}

// ---- データと連動 ------------------------------------------------------------------------------------

/** データのパネルの全体の答え（絞る前。データを入れ直す・パネルを変えるまで覚える）。 */
const full = new Map<string, { sig: string; answer: sql.Answer }>();
let dataEpoch = 0;
/** データごとの読み込みの番（読み直すたびに増える）。 */
const loadTurn = new Map<string, number>();

function resetData(): void {
  dataEpoch++;
  store.close();
  store = new DataStore();
  full.clear();
  batch(() => {
    dataResults.value = {};
    selections.value = [];
  });
}

function setData(name: string, r: DataResult | null): void {
  const next = { ...dataResults.peek() };
  if (r) next[name] = r;
  else delete next[name];
  dataResults.value = next;
}

/** データを読む（MIKAGE から。読めたらページの中の SQLite に入れ、データのパネルを問い直す）。force で要求が多くても読む。 */
export function loadData(names: string[], force = false): void {
  const defs = layout.peek().data.filter((d) => names.includes(d.name));
  if (!defs.length) return;
  for (const d of defs) setData(d.name, { ...dataResults.peek()[d.name], state: "running" });
  markRunning(defs.map((d) => d.name));
  const mine = dataEpoch;
  // 同じデータを読み直し始めたら、前の読み込みの答えは捨てる（後から届いた古い答えで上書きしない）
  const turn = new Map(defs.map((d) => [d.name, (loadTurn.get(d.name) ?? 0) + 1]));
  for (const [n, t] of turn) loadTurn.set(n, t);
  const stale = (name: string) => mine !== dataEpoch || loadTurn.get(name) !== turn.get(name);
  void (async () => {
    for (const d of defs) {
      if (stale(d.name)) continue;
      let r: DataResult;
      try {
        if (!d.text.trim()) throw new Error("問いなし");
        const own = Object.fromEntries(parameters(d.text).map((n) => [n, values.peek()[n] ?? ""]));
        const a = await sql.query(d.lang, d.text, own, { force, cancelled: () => stale(d.name), shape: wantsShapeFor("data", d.text) });
        if (stale(d.name)) continue;
        const problems: string[] = [];
        store.load(d.name, withCalc(a, d.calc, problems));
        r = { state: "done", rows: a.rows.length, columns: store.columns(d.name), cut: a.cut, ...(problems.length ? { problems } : {}) };
        if (problems.length) status(`データ「${d.name}」: ${problems.join("。")}`, "warn");
      } catch (e) {
        if (stale(d.name)) continue;
        r = e instanceof sql.ManyReads ? { state: "many", requests: e.requests, error: e.message } : { state: "error", error: (e as Error).message };
      }
      setData(d.name, r);
      // 組織で絞る条件はデータの列（日時・対象物）を見る
      refreshTrees();
      relink();
    }
    lastRun.value = Date.now();
  })();
}

/** データを使うパネルを「実行中」に（答えは残したまま）。 */
function markRunning(names: string[]): void {
  const set = new Set(names);
  const next = { ...results.peek() };
  for (const p of layout.peek().panels) if (p.data && set.has(p.data)) next[p.id] = { ...next[p.id], state: "running" };
  results.value = next;
}

/** データ n の期間で絞る日時の列（決めた列か見当。ないときは ""）。 */
export function timeColumnOf(n: string): string {
  const d = layout.peek().data.find((x) => x.name === n);
  const column = d?.time === "-" ? "" : d?.time || store.timeColumn(n);
  return column && store.columns(n).includes(column) ? column : "";
}

/** データ n を期間 v（既定は今の期間）で絞る条件（期間の切り替えを出していて、日時の列があるとき）。 */
export function periodConds(n: string, v: string = period.peek()): string[] {
  if (!v || v === "all") return [];
  const column = timeColumnOf(n);
  const where = column ? periodWhere(column, v) : "";
  return where ? [where] : [];
}

/** パネルを期間で絞る条件（目標・見通しのパネルは期間の始めから見るので絞らない）。 */
const noPeriod = (_n: string): string[] => [];
const periodFor = (p: Panel) => (p.kind === "goal" ? noPeriod : (n: string) => periodOf(n));
const periodOf = (n: string, v?: string) => periodConds(n, v);

/** データのパネルの全体の答え（期間の中の全部。覚えていればそれ）。 */
function fullAnswer(p: Panel, vals: Record<string, string>): sql.Answer {
  const periodConds = periodFor(p);
  const span = JSON.stringify(store.names().map((n) => periodConds(n)));
  const text = panelText(p);
  const sig = `${store.version}|${text}|${JSON.stringify(vals)}|${span}`;
  const had = full.get(p.id);
  if (had?.sig === sig) return had.answer;
  const t = store.run(text, vals, periodConds);
  const answer = { ...t, at: Date.now() };
  full.set(p.id, { sig, answer });
  return answer;
}

/** 印を付ける行（除いた選択は、除かずに残った行）。 */
function marksOf(a: sql.Answer, own: Selection | undefined): Set<number> {
  if (!own) return new Set();
  const hit = matching(a.columns, a.rows, own.dims, own.tuples);
  if (!own.not) return hit;
  const out = new Set<number>();
  a.rows.forEach((_r, i) => { if (!hit.has(i)) out.add(i); });
  return out;
}

/** データのパネルの今の答え（ほかの選択で絞る・強調する）。 */
function linkedResult(p: Panel): PanelResult {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d) return { state: "error", error: `データ「${p.data}」なし（「データ…」で追加）` };
  const dr = dataResults.peek()[p.data];
  if (!dr || dr.state === "running") return { ...results.peek()[p.id], state: "running" };
  if (dr.state !== "done") return { state: "error", error: `データ「${p.data}」: ${dr.error ?? "読み込みに失敗"}` };
  const vals = Object.fromEntries(parameters(p.text).map((n) => [n, values.peek()[n] ?? ""]));
  try {
    const all = fullAnswer(p, vals);
    const dims = dimsOf(all.columns, store.columns(p.data), d.key);
    const sels = selections.peek();
    const links = layout.peek().links;
    const own = sels.find((x) => x.panel === p.id);
    const table = (n: string) => store.table(n);
    const names = store.names();
    const ownMarks = (a: sql.Answer) => marksOf(a, own);
    const periodConds = periodFor(p);
    // 選択の条件（期間はいつもの条件として前に。全体 = 期間の中の全部）
    const picked = (except: string | null) => (n: string) => condsFor(n, sels, links, except, table, new Set([n]), periodConds);
    const withPeriod = (c: (n: string) => string[]) => (n: string) => [...periodConds(n), ...c(n)];
    const text = panelText(p);
    // 前の期間と比べる（同じ絞り込みで、期間だけずらして）
    const prevOf = (c: (n: string) => string[]): PanelResult["prev"] => {
      if (!p.compare || !["number", "chart", "table", "gauge"].includes(p.kind)) return undefined;
      const span = period.peek();
      const range = periodRange(span);
      const back = span && span !== "all" ? compareRange(range, p.compare) : null;
      const shift = back ? shiftOf(range, p.compare) : null;
      if (!back || !shift) return { how: p.compare, why: "比べるには期間を選択（上の欄の期間）" };
      const v = `${back[0]}~${back[1]}`;
      const t = store.run(text, vals, (n) => [...periodOf(n, v), ...c(n)]);
      return { how: p.compare, range: back, shift, answer: { ...t, at: Date.now() } };
    };
    const none = () => [] as string[];
    if (p.link === "filter") {
      // 分類のツリーの「組織」は、そのパネル自身の件数も絞る
      const self = own?.within;
      const conds = self ? (n: string) => [...picked(p.id)(n), ...(n === p.data ? [self] : [])] : picked(p.id);
      if (!names.some((n) => conds(n).length)) return { state: "done", answer: all, dims, marked: ownMarks(all), prev: prevOf(none) };
      const t = store.run(text, vals, withPeriod(conds));
      const answer = { ...t, at: Date.now() };
      return { state: "done", answer, base: all, dims, marked: ownMarks(answer), prev: prevOf(conds) };
    }
    if (p.link === "highlight") {
      const conds = picked(null);
      if (!names.some((n) => conds(n).length)) return { state: "done", answer: all, dims, marked: new Set(), prev: prevOf(none) };
      if (!dims.length) return { state: "done", answer: all, dims, marked: new Set(), prev: prevOf(none) };
      const t = store.run(text, vals, withPeriod(conds));
      return { state: "done", answer: all, dims, marked: matching(all.columns, all.rows, dims, tuplesOf(t.columns, t.rows, t.rows.map((_r, i) => i), dims)), prev: prevOf(none) };
    }
    return { state: "done", answer: all, dims, marked: ownMarks(all), prev: prevOf(none) };
  } catch (e) {
    return { state: "error", error: (e as Error).message };
  }
}

/** データのパネルを問い直す（ページの中の SQLite だけ。ids なしはデータのパネルすべて）。 */
export function relink(ids?: string[]): void {
  const want = ids ? new Set(ids) : null;
  const next = { ...results.peek() };
  for (const p of layout.peek().panels) {
    if (!p.data || (want && !want.has(p.id))) continue;
    if (!p.text.trim()) {
      delete next[p.id];
      continue;
    }
    next[p.id] = linkedResult(p);
  }
  results.value = next;
}

/** パネルで行を選ぶ（add: Ctrl・Shift で足す・外す。行なしで解除）。 */
export function selectRows(p: Panel, rows: number[], add = false, extent = false, range = false): void {
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!a || !d) return;
  const others = selections.peek().filter((x) => x.panel !== p.id);
  const own = selections.peek().find((x) => x.panel === p.id);
  let tuples = tuplesOf(a.columns, a.rows, rows, dims);
  if (rows.length && !dims.length) {
    status("この結果では選択不可（データと同じ名前の列なし）", "warn");
    return;
  }
  if (add && own && !own.extent && !extent) {
    const key = (t: unknown[]) => JSON.stringify(t);
    const had = new Set(own.tuples.map(key));
    const clicked = new Set(tuples.map(key));
    // 1 つだけ押して、もう選んでいたら外す（範囲・囲みは足すだけ）
    if (tuples.length === 1 && had.has(key(tuples[0]))) tuples = own.tuples.filter((t) => !clicked.has(key(t)));
    else tuples = [...own.tuples, ...tuples.filter((t) => !had.has(key(t)))];
  } else if (!add && own && !extent && tuples.length === 1 && own.tuples.length === 1 && JSON.stringify(own.tuples[0]) === JSON.stringify(tuples[0])) {
    tuples = [];
  }
  const sel: Selection | null = tuples.length
    ? { panel: p.id, data: p.data, dims, tuples, where: whereOf(dims, tuples, binsOf(p)), label: extent ? `地図の表示範囲（${tuples.length.toLocaleString("ja-JP")} 件）` : labelOf(dims, tuples, d.key, range && !(add && own)), extent }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/** パネルの今の答えの行を見分ける値の組の、データのまとめ方（日ごと・月ごとのグラフ）。 */
const binsOf = (p: Panel) => { const bin = binOf(p.build); return bin !== "" && p.build!.group ? { [p.build!.group]: bin } : {}; };

/** 「これを除く」: 押した行の値を除く（もう除いていれば足す）。 */
export function excludeRows(p: Panel, rows: number[]): void {
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!a || !d || !dims.length || !rows.length) return;
  const own = selections.peek().find((x) => x.panel === p.id);
  const key = (t: unknown[]) => JSON.stringify(t);
  const fresh = tuplesOf(a.columns, a.rows, rows, dims);
  const tuples = own?.not ? [...own.tuples, ...fresh.filter((t) => !own.tuples.some((o) => key(o) === key(t)))] : fresh;
  const sel: Selection = { panel: p.id, data: p.data, dims, tuples, where: notWhere(whereOf(dims, tuples, binsOf(p))), label: `除く: ${labelOf(dims, tuples, d.key)}`, not: true };
  selections.value = [...selections.peek().filter((x) => x.panel !== p.id), sel];
  relink();
}

/** ほかのパネルの選択への反応を変える（見ているときは保存しない一時の変更）。 */
export function setLink(id: string, link: LinkMode): void {
  const l = layout.peek();
  const panels = l.panels.map((p) => (p.id === id ? { ...p, link } : p));
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
  relink([id]);
}

/** 選択を外す（panel なしはすべて）。 */
export function clearSelection(panel?: string): void {
  if (!selections.peek().length) return;
  selections.value = panel ? selections.peek().filter((x) => x.panel !== panel) : [];
  relink();
}

/** データとつなぐ列を変える（変えたデータは読み直す。renames: 名前を変えたデータ 前 → 後。そのデータのパネルも付け替える）。 */
export function setDataDefs(data: DataDef[], links: DataLink[], renames: Record<string, string> = {}): void {
  const before = layout.peek().data.map((d) => (renames[d.name] ? { ...d, name: renames[d.name] } : d));
  for (const [from, to] of Object.entries(renames)) {
    if (from === to) continue;
    // 置き場は前の名前のまま: 落として、新しい名前で読み直す
    if (store.has(from)) store.drop(from);
    setData(from, null);
  }
  const names = new Set(data.map((d) => d.name));
  const panels = layout.peek().panels.map((p) => {
    const to = renames[p.data];
    if (!to || to === p.data) return p;
    return { ...p, data: to, text: p.build ? buildSql(p.kind, to, p.build) : p.text };
  });
  change({ ...layout.peek(), data, links: links.filter((l) => names.has(l.from) && names.has(l.to)), panels });
  for (const d of before) if (!names.has(d.name)) {
    store.drop(d.name);
    setData(d.name, null);
  }
  selections.value = selections.peek().filter((x) => names.has(x.data));
  const changed = data.filter((d) => {
    const b = before.find((x) => x.name === d.name);
    return !b || b.text !== d.text || b.lang !== d.lang || JSON.stringify(b.calc ?? []) !== JSON.stringify(d.calc ?? []) || dataResults.peek()[d.name]?.state !== "done";
  });
  full.clear();
  if (changed.length) loadData(changed.map((d) => d.name));
  relink();
}

/** 「データとして追加」: SQL の結果の問いを、開いているもの・自分のもの・新しいもののデータに足す。 */
export async function addDataTo(target: string, d: DataDef): Promise<void> {
  adding.value = null;
  const unique = (taken: DataDef[]) => {
    let name = d.name, n = 2;
    while (taken.some((x) => x.name === name)) name = `${d.name}${n++}`;
    return { ...d, name };
  };
  if (target === "") {
    views.show("dashboard");
    create([], [d]);
    loadData([d.name]);
    dataOpen.value = true;
    return;
  }
  const it = item.peek();
  if (it && it.id === target && editing.peek()) {
    views.show("dashboard");
    const x = unique(layout.peek().data);
    setDataDefs([...layout.peek().data, x], layout.peek().links);
    return;
  }
  try {
    const got = await api.one(target);
    const l = got.layout ?? newLayout();
    const x = unique(l.data);
    l.data = [...l.data, x];
    const saved = await api.save({ id: got.id, revision: got.revision, title: got.title, description: got.description, shared: got.shared, layout: layoutValue(l) });
    status(`「${saved.title}」にデータ「${x.name}」を追加`);
    views.show("dashboard");
    await open(saved.id, values.peek());
  } catch (e) {
    status(`追加に失敗: ${(e as Error).message}`, "bad", true);
  }
}

/** データの列（読めていれば）。 */
export const dataColumns = (name: string) => store.columns(name);
/** 問いに出てくる表・データの日時の列か（日時の列どうしの引き算の注意に）。 */
export function isDateFor(text: string): (name: string) => boolean {
  const names = sql.dateColumnsIn(text);
  for (const n of referenced(text, store.names())) for (const [c, k] of Object.entries(store.kinds(n))) if (k === "date") names.push(c);
  return dateNames(names);
}

/** データの列の種類（数・日時・文字。読めていれば）。 */
export const dataKinds = (name: string) => store.kinds(name);
/** データの数の列の最小・最大（幅の見当）。 */
export const dataRange = (name: string, column: string) => store.range(name, column);

/** データのパネルを試しに問う（編集の窓。ページの中の SQLite で）。 */
export function tryLocal(text: string): sql.Answer {
  const vals = Object.fromEntries(parameters(text).map((n) => [n, values.peek()[n] ?? ""]));
  return { ...store.run(text, vals), at: Date.now() };
}

// ---- 編集 ------------------------------------------------------------------------------------------

// ---- 元に戻す・やり直す（編集の間だけ。保存・やめるで忘れる） -----------------------------------------------

const HISTORY_MAX = 60;
const undoStack: Layout[] = [];
const redoStack: Layout[] = [];
/** 運んでいる間・まとめて変える間は、変えるたびに覚えない（はじめに 1 度だけ）。 */
let holding = false;

function syncUndo(): void {
  undoState.value = { undo: undoStack.length, redo: redoStack.length };
}

function clearHistory(): void {
  undoStack.length = 0;
  redoStack.length = 0;
  holding = false;
  syncUndo();
}

function remember(): void {
  undoStack.push(layout.peek());
  if (undoStack.length > HISTORY_MAX) undoStack.shift();
  redoStack.length = 0;
  syncUndo();
}

function change(next: Layout): void {
  if (editing.peek() && !holding) remember();
  layout.value = next;
  dirty.value = true;
}

/** パネルを運び始めた（運び終えるまでを 1 つの変更に）。 */
export function beginMove(): void {
  if (!editing.peek() || holding) return;
  remember();
  holding = true;
}

/** 運び終えた（動いていなければ覚えたものを捨てる）。 */
export function endMove(): void {
  if (!holding) return;
  holding = false;
  const box = (l: Layout) => JSON.stringify(l.panels.map((p) => [p.id, p.x, p.y, p.w, p.h]));
  const last = undoStack[undoStack.length - 1];
  if (last && box(last) === box(layout.peek())) {
    undoStack.pop();
    syncUndo();
  }
}

/** まとめて変える（1 つの変更として覚える）。 */
function together(work: () => void): void {
  const was = holding;
  if (editing.peek() && !holding) {
    remember();
    holding = true;
  }
  try {
    work();
  } finally {
    holding = was;
  }
}

/** 覚えた構成に入れ替える（変わったデータは読み直し、変わったパネルは問い直す）。 */
function swap(to: Layout): void {
  const before = layout.peek();
  layout.value = to;
  dirty.value = true;
  values.value = Object.fromEntries(paramsOf(to.panels, to.params).map((x) => [x.name, values.peek()[x.name] ?? x.value]));
  for (const d of before.data) {
    if (to.data.some((x) => x.name === d.name)) continue;
    store.drop(d.name);
    setData(d.name, null);
  }
  for (const p of before.panels) if (!to.panels.some((x) => x.id === p.id)) setResult(p.id, null);
  if (maximized.peek() && !to.panels.some((x) => x.id === maximized.peek())) maximized.value = null;
  selections.value = selections.peek().filter((x) => to.panels.some((p) => p.id === x.panel && p.data === x.data));
  full.clear();
  const reload = to.data.filter((d) => { const b = before.data.find((x) => x.name === d.name); return !b || b.text !== d.text || b.lang !== d.lang; }).map((d) => d.name);
  if (reload.length) loadData(reload);
  const changed = to.panels.filter((p) => {
    const b = before.panels.find((x) => x.id === p.id);
    return !b || b.text !== p.text || b.lang !== p.lang || b.script !== p.script || b.kind !== p.kind || b.data !== p.data;
  });
  if (changed.length) schedule(changed.map((p) => p.id));
  relink();
}

export function undo(): void {
  if (!editing.peek() || !undoStack.length) return;
  redoStack.push(layout.peek());
  swap(undoStack.pop()!);
  syncUndo();
}

export function redo(): void {
  if (!editing.peek() || !redoStack.length) return;
  undoStack.push(layout.peek());
  swap(redoStack.pop()!);
  syncUndo();
}

/** 整える（幅・高さをそろえる、横の隙間を詰める）。 */
export function arrangeNow(how: Arrange): void {
  const l = layout.peek();
  const panels = arrange(l.panels, how);
  if (JSON.stringify(panels.map((p) => [p.id, p.x, p.y, p.w, p.h])) === JSON.stringify(l.panels.map((p) => [p.id, p.x, p.y, p.w, p.h]))) {
    status("整える所なし（同じ段から始まるパネルがそろっている）");
    return;
  }
  change({ ...l, panels });
}

export function startEdit(): void {
  if (!canEdit.peek()) return;
  clearHistory();
  editing.value = true;
}

export async function cancelEdit(): Promise<void> {
  if (dirty.peek() && !(await sure("編集をやめる", "保存していない変更あり。破棄して編集前に戻す", DISCARD, true))) return;
  const it = item.peek();
  if (!it?.id) return close(true);
  const before = layout.peek().data;
  batch(() => {
    layout.value = it.layout ?? newLayout();
    editing.value = false;
    dirty.value = false;
  });
  clearHistory();
  selections.value = selections.peek().filter((x) => layout.peek().panels.some((p) => p.id === x.panel && p.data === x.data));
  full.clear();
  // データを変えていたら読み直す（変えていなければ置き場のまま）
  const now = layout.peek().data;
  const changed = now.filter((d) => { const b = before.find((x) => x.name === d.name); return !b || b.text !== d.text || b.lang !== d.lang; }).map((d) => d.name);
  for (const d of before) if (!now.some((x) => x.name === d.name)) store.drop(d.name);
  if (changed.length) loadData(changed);
  schedule(layout.peek().panels.map((p) => p.id));
}

/** 動かす・大きさを変える。 */
export function place(id: string, box: { x: number; y: number; w: number; h: number }, from: Panel[] = layout.peek().panels): void {
  const before = layout.peek().panels.find((p) => p.id === id);
  if (before && before.x === box.x && before.y === box.y && before.w === box.w && before.h === box.h) return;
  change({ ...layout.peek(), panels: moveTo(from, id, box) });
}

/** 新しいパネル（種類ごとのはじめの中身）。 */
export function blankPanel(kind: PanelKind): Panel {
  const [w, h] = DEFAULT_SIZE[kind];
  const at = freeSpot(layout.peek().panels, w, h);
  return {
    id: panelId(layout.peek().panels.map((p) => p.id)), kind, title: "", ...at, w, h, lang: "sql", text: "",
    chart: null, map: [], number: kind === "number" ? { value: "", reference: "", unit: "" } : null,
    body: "", script: "", pick: null, data: kind === "text" ? "" : layout.peek().data[0]?.name ?? "", link: defaultLink(kind),
    build: kind === "text" || kind === "selector" || !layout.peek().data.length ? null : { group: "", time: "", measure: "count", of: "", split: "" },
    ...(kind === "gauge" ? { gauge: newGauge() } : {}),
    ...(kind === "list" ? { list: newList() } : {}),
    ...(kind === "selector" ? { selector: newSelector(), dock: "" as const } : {}),
    ...(kind === "goal" ? { goal: newGoal() } : {}),
  };
}

/** MIKAGE の条件のパネル（分類のツリー・衛星）。元は列の見当が付くデータ（なければ 1 つ目）、木なので縦長に。 */
export function blankTree(mode: TreeMode): Panel {
  const names: readonly string[] = {
    taxonomy: COLUMN_NAMES.taxonomy, satellite: COLUMN_NAMES.satellite, area: [...COLUMN_NAMES.areaId, ...COLUMN_NAMES.areaOid, ...COLUMN_NAMES.areaName, ...COLUMN_NAMES.shape],
    team: [...COLUMN_NAMES.team, ...COLUMN_NAMES.person], event: [...COLUMN_NAMES.record, ...COLUMN_NAMES.image, ...COLUMN_NAMES.request, ...COLUMN_NAMES.building],
  }[mode];
  const data = layout.peek().data.find((d) => guessColumn(store.columns(d.name), names))?.name ?? layout.peek().data[0]?.name ?? "";
  const p = blankPanel("selector");
  const [w, h] = [3, 6];
  const title = { taxonomy: "分類", satellite: "衛星", area: "地域", team: "チーム・人", event: "イベント" }[mode];
  return { ...p, ...freeSpot(layout.peek().panels, w, h), w, h, data, title, selector: treeSelector(mode, store.columns(data), {}, data ? timeColumnOf(data) : "") };
}

/** パネルを入れる（同じ id があれば置き換え、なければ空いているところに足す）。 */
export function putPanel(given: Panel): void {
  // データから項目と値を選んだパネルは、SQL・グラフをここで（ひな形・言葉・式から入れたときも）
  const p = given.data && given.build && !given.text.trim() ? builtPanel(given) : given;
  const panels = layout.peek().panels;
  const had = panels.find((x) => x.id === p.id);
  let next: Panel[];
  if (had) {
    next = panels.map((x) => (x.id === p.id ? p : x));
    // 重ねた・外した: 外したパネルは空いているところへ、空いた場所は詰める
    if (had.stack && !p.stack) {
      const others = next.filter((x) => x.id !== p.id);
      next = [...others, { ...p, ...freeSpot(others, p.w, p.h) }];
    }
    if (Boolean(had.stack) !== Boolean(p.stack)) next = compact(next);
  } else {
    const at = freeSpot(panels, p.w, p.h);
    next = [...panels, { ...p, ...at }];
  }
  change({ ...layout.peek(), panels: next });
  const kept = Object.fromEntries(paramsOf(next, layout.peek().params).map((x) => [x.name, values.peek()[x.name] ?? x.value]));
  values.value = kept;
  if (p.kind === "selector" && p.selector && isTreeMode(p.selector.mode)) loadMasters([p]);
  if (p.data) {
    full.delete(p.id);
    if (had?.data !== p.data || !p.data) selections.value = selections.peek().filter((x) => x.panel !== p.id);
    schedule([p.id]);
  } else if (!had || had.text !== p.text || had.lang !== p.lang || had.script !== p.script || had.kind !== p.kind || had.data) schedule([p.id]);
}

export function removePanel(id: string): void {
  // 重ねていたパネルは、空いているところへ出す
  let panels = layout.peek().panels.filter((p) => p.id !== id);
  for (const q of panels.filter((x) => x.stack === id)) {
    const { stack: _drop, ...rest } = q;
    const others = panels.filter((x) => x.id !== q.id);
    panels = [...others, { ...rest, ...freeSpot(others, q.w, q.h) }];
  }
  if (maximized.peek() === id) maximized.value = null;
  change({ ...layout.peek(), panels });
  setResult(id, null);
  if (selections.peek().some((x) => x.panel === id)) {
    selections.value = selections.peek().filter((x) => x.panel !== id);
    relink();
  }
}

export function copyPanel(id: string): void {
  const p = layout.peek().panels.find((x) => x.id === id);
  if (!p) return;
  putPanel({ ...p, id: panelId(layout.peek().panels.map((x) => x.id)), title: p.title ? `${p.title}（コピー）` : "" });
}

export function setLayoutProps(patch: Partial<Pick<Layout, "refresh" | "height" | "theme" | "splash" | "period">>): void {
  const before = layout.peek().period ?? "";
  change({ ...layout.peek(), ...patch });
  // 期間の切り替えを出した・やめた・はじめの期間を変えた: 今の期間もそれに
  if (patch.period !== undefined && patch.period !== before) setPeriod(patch.period ? patch.period : "");
}

/** 期間を変える（データのパネルを絞り直す）。 */
export function setPeriod(v: string): void {
  if (v === period.peek()) return;
  period.value = v === "" || isPeriod(v) ? v : "all";
  full.clear();
  relink();
}

export function setItemProps(patch: Partial<Pick<DashItem, "title" | "description" | "shared">>): void {
  if (!item.peek()) return;
  item.value = { ...item.peek()!, ...patch };
  dirty.value = true;
}

/** 保存（今の共通の条件の値が、はじめの値になる）。 */
export async function saveNow(): Promise<boolean> {
  const it = item.peek();
  if (!it) return false;
  const l = { ...layout.peek(), params: paramsOf(layout.peek().panels, Object.entries(values.peek()).map(([name, value]) => ({ name, value }))) };
  try {
    const saved = await api.save({
      ...(it.id ? { id: it.id, revision: it.revision } : {}),
      title: it.title.trim() || "ダッシュボード", description: it.description, shared: it.shared, layout: layoutValue(l),
    });
    batch(() => {
      item.value = saved;
      layout.value = saved.layout ?? l;
      editing.value = false;
      dirty.value = false;
    });
    clearHistory();
    syncHash();
    status(`「${saved.title}」を保存`);
    void loadList();
    return true;
  } catch (e) {
    status(`保存に失敗: ${(e as Error).message}`, "bad", true);
    return false;
  }
}

/** 複製（自分のダッシュボードとして保存し、開く）。 */
export async function duplicate(): Promise<void> {
  const it = item.peek();
  if (!it) return;
  try {
    const saved = await api.save({ title: `${it.title}（コピー）`, description: it.description, shared: false, layout: layoutValue(layout.peek()) });
    status(`「${saved.title}」として保存（自分のみ。共有は設定で）`);
    await open(saved.id, values.peek());
    void loadList();
  } catch (e) {
    status(`複製に失敗: ${(e as Error).message}`, "bad", true);
  }
}

export async function removeNow(): Promise<void> {
  const it = item.peek();
  if (!it?.id) return close(true);
  if (!(await sure("ダッシュボードの削除", `「${it.title}」を削除（取り消し不可。共有のリンクも使用不可に）`, "削除", true))) return;
  try {
    await api.remove(it.id, it.revision);
    forget(it.id);
    dirty.value = false;
    editing.value = false;
    status(`「${it.title}」を削除`);
    await close(true);
  } catch (e) {
    status(`削除に失敗: ${(e as Error).message}`, "bad", true);
  }
}

// ---- 共有 ------------------------------------------------------------------------------------------

export const sharePort = () => portOf((S.cfg as { raw?: unknown } | null)?.raw);

export function shareLink(withValues = true): string {
  const it = item.peek();
  const span = period.peek();
  const own: Record<string, string> = span && span !== (layout.peek().period ?? "") && !params.peek().some((x) => x.name === PERIOD_KEY) ? { [PERIOD_KEY]: span } : {};
  return it?.id ? shareUrl(it.id, sharePort(), withValues ? { ...selectorLinkValues(), ...own, ...values.peek() } : {}) : "";
}

// ---- 条件の組 ----------------------------------------------------------------------------------------

const plain = (v: unknown): v is string | number | null => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** 今の共通の条件・選択・期間（地図の表示範囲の選択は除く）。 */
function bookmarkNow(name: string): Bookmark {
  const sels: BookmarkSel[] = selections.peek().filter((x) => !x.extent).flatMap((x): BookmarkSel[] => {
    if (x.pick) return [{ panel: x.panel, pick: x.pick }];
    if (!x.dims.length || !x.tuples.length || !x.tuples.every((t) => t.every(plain))) return [];
    return [{ panel: x.panel, dims: x.dims, tuples: x.tuples as BookmarkSel["tuples"], ...(x.not ? { not: true } : {}), label: x.label }];
  });
  const vals = Object.fromEntries(Object.entries(values.peek()).filter(([, v]) => v !== ""));
  return { name, values: vals, sels, ...(period.peek() ? { period: period.peek() } : {}) };
}

/** 今の条件に名前を付けて残す（編集中はダッシュボードに。見ているときはこの画面を閉じるまで）。 */
export function addBookmark(name: string): void {
  const n = name.trim().slice(0, 80);
  if (!n) return;
  const b = bookmarkNow(n);
  if (editing.peek()) {
    const list = (layout.peek().bookmarks ?? []).filter((x) => x.name !== n);
    change({ ...layout.peek(), bookmarks: [...list, b].slice(-MAX_BOOKMARKS) });
    status(`条件の組「${n}」を追加（保存で残る）`);
  } else {
    sessionMarks.value = [...sessionMarks.peek().filter((x) => x.name !== n), b].slice(-MAX_BOOKMARKS);
    status(`条件の組「${n}」を追加（この画面を閉じるまで。残すには作成者が編集で）`);
  }
}

export function removeBookmark(name: string, session: boolean): void {
  if (session) sessionMarks.value = sessionMarks.peek().filter((x) => x.name !== name);
  else if (editing.peek()) change({ ...layout.peek(), bookmarks: (layout.peek().bookmarks ?? []).filter((x) => x.name !== name) });
}

/** 条件の組を当てはめる（共通の条件・選択・期間を、組のとおりに。組にない共通の条件は空に）。 */
export function applyBookmark(b: Bookmark, run = true): void {
  const l = layout.peek();
  const sels: Selection[] = [];
  for (const x of b.sels) {
    const p = l.panels.find((q) => q.id === x.panel);
    if (!p?.data) continue;
    if (x.pick) {
      const y = selectorSelection(p, x.pick);
      if (y) sels.push(y);
      continue;
    }
    if (!x.dims?.length || !x.tuples?.length) continue;
    const key = l.data.find((d) => d.name === p.data)?.key ?? "";
    const where = whereOf(x.dims, x.tuples, binsOf(p));
    sels.push({
      panel: p.id, data: p.data, dims: x.dims, tuples: x.tuples, where: x.not ? notWhere(where) : where,
      label: x.label || `${x.not ? "除く: " : ""}${labelOf(x.dims, x.tuples, key)}`, ...(x.not ? { not: true } : {}),
    });
  }
  const next = Object.fromEntries(paramsOf(l.panels, l.params).map((x) => [x.name, b.values[x.name] ?? ""]));
  batch(() => {
    selections.value = sels;
    if (period.peek() && b.period && isPeriod(b.period)) period.value = b.period;
  });
  full.clear();
  if (!run) {
    values.value = { ...values.peek(), ...next };
    return;
  }
  setValues(next);
  relink();
  status(`条件の組「${b.name}」`);
}

// ---- 元の記録・MIKAGE の地図で見る --------------------------------------------------------------------

/**
 * データのパネルの元の記録（データの記録 1 件 1 行。期間・ほかのパネルの選択で絞ったうえで、rows の行の値の記録。
 * rows なしはパネルの今の選択、選択もなければパネルの今の答えのもとの記録すべて）。
 */
export function recordsOf(p: Panel, rows?: number[]): { answer: sql.Answer; what: string } | null {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d || !store.has(d.name)) return null;
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const sels = selections.peek();
  const own = sels.find((x) => x.panel === p.id);
  const links = layout.peek().links;
  const table = (n: string) => store.table(n);
  const others = p.link === "filter" ? (n: string) => condsFor(n, sels, links, p.id, table, new Set([n]), periodConds) : () => [];
  let extra = "";
  let what = "";
  if (rows?.length && a && dims.length) {
    const tuples = tuplesOf(a.columns, a.rows, rows, dims);
    extra = whereOf(dims, tuples, binsOf(p));
    what = labelOf(dims, tuples, d.key);
  } else if (own) {
    extra = own.where;
    what = own.label;
  }
  const conds = (n: string) => [...periodConds(n), ...others(n), ...(n === d.name && extra ? [extra] : [])];
  const t = store.run(`SELECT * FROM ${quoteName(d.name)}`, {}, conds);
  return { answer: { ...t, at: Date.now() }, what };
}

/** 元の記録を見る窓を開く。 */
export function showRecords(p: Panel, rows?: number[]): void {
  try {
    const got = recordsOf(p, rows);
    if (!got) {
      status(`データ「${p.data}」の読み込み待ち`, "warn");
      return;
    }
    const n = got.answer.rows.length.toLocaleString("ja-JP");
    const span = period.peek() && period.peek() !== "all" ? `期間 ${periodLabel(period.peek())}・` : "";
    records.value = { title: `${p.title || "パネル"} の元の記録`, note: `データ「${p.data}」の ${n} 件（${span}${got.what || "パネルの今の条件"}）`, answer: got.answer };
  } catch (e) {
    status(`元の記録を読めず: ${(e as Error).message}`, "bad", true);
  }
}

/** MIKAGE（QGIS）の地図へ送る形の数・文字の上限（MIKAGE の受け取りの上限より小さく）。 */
const SHOW_MAX = 1000;
const SHOW_CHARS = 3_000_000;

/** パネルの記録（rows なしは、選んでいればその記録、なければすべて）を MIKAGE（QGIS）の地図で見る。 */
export async function showOnMap(p: Panel, rows?: number[]): Promise<void> {
  const r = results.peek()[p.id];
  let a: sql.Answer | null | undefined;
  try {
    if (p.data) a = recordsOf(p, rows ?? (r?.marked?.size && p.kind === "map" ? [...r.marked] : undefined))?.answer;
    else a = r?.answer && rows?.length ? { ...r.answer, rows: rows.map((i) => r.answer!.rows[i]).filter(Boolean) } : r?.answer;
  } catch (e) {
    status(`記録を読めず: ${(e as Error).message}`, "bad", true);
    return;
  }
  const i = a ? a.columns.findIndex((c) => /^SHAPE$/i.test(c)) : -1;
  if (!a || i < 0) {
    status("位置の列（SHAPE）なし。地図で見るのは位置のある記録のみ", "warn");
    return;
  }
  const shapes: string[] = [];
  let chars = 0;
  for (const row of a.rows) {
    const v = row[i];
    if (typeof v !== "string" || !v) continue;
    if (shapes.length >= SHOW_MAX || chars + v.length > SHOW_CHARS) {
      status(`記録が多いため先頭の ${shapes.length.toLocaleString("ja-JP")} 件のみ送信`, "warn");
      break;
    }
    shapes.push(v);
    chars += v.length;
  }
  if (!shapes.length) {
    status("位置のある記録なし", "warn");
    return;
  }
  try {
    const got = await api.showOnMap(p.title || item.peek()?.title || "ダッシュボード", shapes);
    status(got.message || "MIKAGE の地図に表示");
  } catch (e) {
    status((e as Error).message, "bad", true);
  }
}

// ---- データから提案 ------------------------------------------------------------------------------------

/** データの列の形から、パネルの候補（読み込み前は空）。 */
export function suggestionsFor(name: string): Suggestion[] {
  const d = layout.peek().data.find((x) => x.name === name);
  if (!d || !store.has(name)) return [];
  const t = store.run(`SELECT * FROM ${quoteName(name)} LIMIT 2000`, {});
  return suggestPanels(name, t.columns, t.rows, d.key, d.time === "-" ? "" : d.time || store.timeColumn(name));
}

/** 選んだ候補をパネルにして足す（1 つの変更として）。 */
export function addSuggestions(name: string, list: Suggestion[]): void {
  together(() => {
    for (const s of list) {
      if (s.kind === "period") {
        if (!layout.peek().period) setLayoutProps({ period: "all" });
        continue;
      }
      const blank = blankPanel(s.kind);
      const p: Panel = {
        ...blank, data: name, title: s.title, build: s.build ?? null,
        // 円は凡例なし（切れに名前と割合）
        ...(s.chartKind ? { chart: { kind: s.chartKind, x: "", ys: [], color: "", ...(s.chartKind === "pie" ? { legend: "hide" as const } : {}) } } : {}),
        ...(s.kind === "number" ? { number: { value: "", reference: "", unit: s.build?.measure === "count" ? "件" : "" } } : {}),
        ...(s.selector ? { selector: s.selector, dock: s.dock ?? "", build: null, lang: "sql" as const, text: selectorSql(name, s.selector) } : {}),
      };
      putPanel(builtPanel(p));
    }
  });
}

// ---- SQL の画面と行き来する --------------------------------------------------------------------------

/** パネルの問いを SQL の画面で開く（edit: 「パネルに反映」で戻す）。 */
export function openInSql(p: Panel, edit: boolean): void {
  const text = p.data ? sqlWithData(p) : p.text;
  if (text === null) return;
  batch(() => {
    sql.mode.value = p.lang === "sparql" && !p.data ? "sparql" : "sql";
    if (p.lang === "sparql" && !p.data) sql.sparql.value = text;
    else sql.sql.value = text;
    sql.values.value = { ...sql.values.peek(), ...values.peek() };
    sqlEdit.value = edit && !p.data ? { panelId: p.id, title: p.title || "（題なし）" } : null;
  });
  views.show("sql");
}

/** データのパネルの SQL を、データの問いを WITH で前に付けて 1 つの SQL に（SQL の画面で開く。SPARQL のデータは不可で null）。 */
export function sqlWithData(p: Panel): string | null {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d || d.lang !== "sql") return null;
  return `WITH ${quoteName(d.name)} AS (\n${d.text.trim().replace(/;+\s*$/, "")}\n)\n${p.text}`;
}

/** 「パネルに反映」: SQL の画面の問い（とグラフ・地図の決め方）をパネルに戻す。 */
export function takeFromSql(): void {
  const e = sqlEdit.peek();
  if (!e) return;
  const p = layout.peek().panels.find((x) => x.id === e.panelId);
  sqlEdit.value = null;
  views.show("dashboard");
  if (!p) return;
  const r = sql.result.peek();
  const text = sql.currentSql();
  const next: Panel = { ...p, lang: sql.lang.peek(), text };
  if (r && r.sql === text) {
    if (p.kind === "chart" && sql.chartSpec.peek()) next.chart = chartToNote(sql.chartSpec.peek()!, r.columns);
    if (p.kind === "map") {
      const linked = ms.layers.peek().filter((l) => l.data.at === r.at).map((l) => l.spec);
      if (linked.length) next.map = linked;
    }
  }
  editing.value = true;
  putPanel(next);
}

export function cancelSqlEdit(): void {
  sqlEdit.value = null;
  views.show("dashboard");
}

/** SQL の結果から、ダッシュボードに足すパネルを作る。 */
export function panelFromResult(kind: PanelKind): Panel | null {
  const r = sql.result.peek();
  if (!r) return null;
  const [w, h] = DEFAULT_SIZE[kind];
  const chart = sql.chartSpec.peek() ? chartToNote(sql.chartSpec.peek()!, r.columns) : null;
  const p: Panel = {
    id: panelId(), kind, title: titleFor(r.columns, r.rows as unknown[][], kind === "chart" ? chart : null), x: 0, y: 0, w, h, lang: r.lang, text: r.sql,
    chart: kind === "chart" ? chart : null,
    map: kind === "map" ? ms.layers.peek().filter((l) => l.data.at === r.at).map((l) => l.spec) : [],
    number: kind === "number" ? { value: r.columns.find((_c, i) => typeof r.rows[0]?.[i] === "number") ?? "", reference: "", unit: "" } : null,
    body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null,
  };
  return p;
}

/** 「ダッシュボードに追加」: 開いているもの・自分のもの・新しいものに足す。 */
export async function addTo(target: string, p: Panel): Promise<void> {
  adding.value = null;
  if (target === "") {
    views.show("dashboard");
    create([{ ...p, x: 0, y: 0 }]);
    return;
  }
  const it = item.peek();
  if (it && it.id === target && editing.peek()) {
    views.show("dashboard");
    putPanel(p);
    return;
  }
  try {
    const got = await api.one(target);
    const l = got.layout ?? newLayout();
    const at = freeSpot(l.panels, p.w, p.h);
    l.panels = [...l.panels, { ...p, id: panelId(l.panels.map((x) => x.id)), ...at }];
    const saved = await api.save({ id: got.id, revision: got.revision, title: got.title, description: got.description, shared: got.shared, layout: layoutValue(l) });
    status(`「${saved.title}」にパネルを追加`);
    views.show("dashboard");
    await open(saved.id, values.peek());
  } catch (e) {
    status(`追加に失敗: ${(e as Error).message}`, "bad", true);
  }
}

// ---- 自動更新 --------------------------------------------------------------------------------------

let timer = 0;
effect(() => {
  const minutes = layout.value.refresh;
  const on = currentView.value === "dashboard" && Boolean(item.value?.id) && !editing.value && minutes > 0;
  clearInterval(timer);
  if (on) timer = window.setInterval(() => { if (!document.hidden) runAll(); }, minutes * 60_000);
});

/** 開いたときに出すダッシュボードを、このページで開いたか（1 度だけ）。 */
let homeTried = false;

/** 画面を出したとき（はじめは一覧を読む。開いたときに出すものを決めていれば、はじめの 1 度だけそれを開く）。 */
export function shown(): void {
  if (!listing.peek() && !listBusy.peek()) void loadList();
  const home = prefs.peek().home;
  if (!homeTried && S.cfg && !item.peek() && !opening.peek() && !location.hash.startsWith("#dashboard/")) {
    homeTried = true;
    if (home) {
      void open(home);
      return;
    }
  }
  syncHash();
}

/** 自分のもの・全員のもの（一覧のタブ）。 */
export const listed = computed(() => {
  const items = listing.value?.items ?? [];
  const p = prefs.value;
  switch (listTab.value) {
    case "mine": return items.filter((x) => x.mine);
    case "fav": return items.filter((x) => p.fav.includes(x.id));
    case "recent": return p.recent.flatMap((id) => items.filter((x) => x.id === id));
    default: return items;
  }
});

export const urlOf = (it: DashItem) => shareUrl(it.id, sharePort());

// ---- 第 4 弾: ドリルダウン・ドリルスルー・知らせ・時刻の帯 -------------------------------------------------

/** 次の段へ下りられるか（データから作ったパネルで、段を決めたとき）。 */
export const drillable = (p: Panel) => canDrill(p.build, p.drill, drills.value[p.id]?.length ?? 0);

/** 押した行の今の段の値（項目の列の値。空は null）。 */
export function drillValue(p: Panel, a: { columns: string[]; rows: unknown[][] }, row: number): string | null {
  if (!p.build || !p.drill) return null;
  const b = drillBuild(p.build, p.drill, drills.peek()[p.id] ?? []);
  const i = a.columns.indexOf(b.group);
  const v = i >= 0 ? a.rows[row]?.[i] : null;
  return v === null || v === undefined || v === "" ? null : String(v);
}

/** 押した値の中を次の段で見る（このパネルの選択は外す）。 */
export function drillDown(p: Panel, value: string | null): void {
  if (!p.build || !p.drill) return;
  const path = drills.peek()[p.id] ?? [];
  if (!canDrill(p.build, p.drill, path.length)) return;
  const lv = levelAt(p.build, p.drill, path.length)!;
  batch(() => {
    drills.value = { ...drills.peek(), [p.id]: [...path, { value, label: stepLabel(lv, value) }] };
    if (selections.peek().some((x) => x.panel === p.id)) selections.value = selections.peek().filter((x) => x.panel !== p.id);
  });
  relink();
}

/** パンくずで段 depth に戻る（0 は全体）。 */
export function drillTo(p: Panel, depth: number): void {
  const path = drills.peek()[p.id] ?? [];
  if (depth >= path.length) return;
  const next = { ...drills.peek() };
  if (depth) next[p.id] = path.slice(0, depth);
  else delete next[p.id];
  batch(() => {
    drills.value = next;
    if (selections.peek().some((x) => x.panel === p.id)) selections.value = selections.peek().filter((x) => x.panel !== p.id);
  });
  relink();
}

/** ドリルスルー: 押した値を共通の条件にして別のダッシュボードを開く（「戻る」で今のものに）。 */
export async function openThrough(p: Panel, value: string): Promise<void> {
  const it = item.peek();
  if (!p.through || !it) return;
  if (editing.peek()) {
    status("編集中は別のダッシュボードを開けない（保存かやめるのあと）", "warn");
    return;
  }
  const back = it.id ? [...backStack.peek(), { id: it.id, title: it.title, given: { ...values.peek(), ...(period.peek() ? { [PERIOD_KEY]: period.peek() } : {}) } }] : backStack.peek();
  await open(p.through.dashboard, { [p.through.param]: value });
  if (item.peek()?.id === p.through.dashboard) backStack.value = back.slice(-10);
}

/** ドリルスルーで開く前のダッシュボードに戻る。 */
export async function goBack(): Promise<void> {
  const s = backStack.peek();
  const last = s[s.length - 1];
  if (!last) return;
  await open(last.id, last.given);
  if (item.peek()?.id === last.id) backStack.value = s.slice(0, -1);
}

/** データの日時の範囲（期間で絞れるデータすべての、最初と最後の日）。なければ null。 */
export function timeExtent(): [string, string] | null {
  let lo = "";
  let hi = "";
  for (const d of layout.peek().data) {
    if (dataResults.peek()[d.name]?.state !== "done") continue;
    const c = timeColumnOf(d.name);
    if (!c) continue;
    try {
      const q = quoteName(c);
      const t = store.run(`SELECT MIN(substr(${q}, 1, 10)), MAX(substr(${q}, 1, 10)) FROM ${quoteName(d.name)} WHERE ${q} IS NOT NULL AND ${q} <> ''`, {});
      const [a, b] = (t.rows[0] ?? []) as unknown[];
      if (typeof a === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a) && (!lo || a < lo)) lo = a;
      if (typeof b === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b) && (!hi || b > hi)) hi = b;
    } catch {
      /* 読めないデータは飛ばす */
    }
  }
  return lo && hi ? [lo, hi] : null;
}

/** 指標・知らせ・時刻の帯を変える（指標を変えたらパネルを問い直す）。 */
export function setAdvanced(patch: Partial<Pick<Layout, "metrics" | "alerts" | "timebar">>): void {
  const before = layout.peek();
  const next: Layout = { ...before, ...patch };
  for (const k of ["metrics", "alerts", "timebar"] as const) {
    const v = next[k];
    if (v === undefined || (Array.isArray(v) && !v.length)) delete next[k];
  }
  change(next);
  if (patch.metrics !== undefined && JSON.stringify(patch.metrics) !== JSON.stringify(before.metrics ?? [])) {
    full.clear();
    relink();
    schedule(next.panels.filter((p) => !p.data && p.text.includes("指標")).map((p) => p.id));
  }
}

/** しきい値で知らせ: 今の答えで当たったもの（更新のたびに見直す）。 */
export const fired = computed<Fired[]>(() => {
  const rules = layout.value.alerts ?? [];
  if (!rules.length) return [];
  const r = results.value;
  const answers = Object.fromEntries(Object.entries(r).map(([id, x]) => [id, x.state === "done" ? x.answer : undefined]));
  return checkAlerts(rules, layout.value.panels, answers, lastRun.value ?? Date.now());
});
/** 知らせの当たったパネルの縁の色。 */
export const alertLevels = computed(() => panelLevels(fired.value));

/** 指標を変える（renames: 名前を変えた指標 前 → 後。使っているパネルの SQL・集計も付け替える）。 */
export function setMetrics(metrics: Metric[], renames: Record<string, string> = {}): void {
  const l = layout.peek();
  const moved = Object.entries(renames).filter(([a, b]) => a && b && a !== b);
  const panels = moved.length ? l.panels.map((p) => {
    let text = p.text;
    for (const [a, b] of moved) text = renameMetric(text, a, b);
    const m = p.build?.metric ? moved.find(([a]) => a === p.build!.metric)?.[1] : undefined;
    // データから作ったパネルは、新しい名前で作り直す（値の列の名前・グラフの値も）
    if (m && p.build && p.data) return builtPanel({ ...p, build: { ...p.build, metric: m } });
    return text === p.text ? p : { ...p, text };
  }) : l.panels;
  if (panels !== l.panels) {
    together(() => {
      change({ ...layout.peek(), panels });
      setAdvanced({ metrics });
    });
  } else setAdvanced({ metrics });
}
