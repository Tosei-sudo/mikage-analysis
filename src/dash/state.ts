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
import { type DataLink, type Selection, condsFor, dimsOf, labelOf, matching, tuplesOf, whereOf } from "./link";
import { parameters, quoteName, selectsAll } from "../sql/text";
import {
  type DashItem, type DataDef, type Layout, type LinkMode, type Panel, type PanelKind, type SelValue, DEFAULT_SIZE, affected, buildSql, compact, defaultLink, freeSpot, hashOf, layoutValue, moveTo,
  newGauge, newLayout, newList, newSelector, panelId, paramsOf, portOf, shareUrl, titleFor,
} from "./model";
import { isEmpty, selectorFromText, selectorKey, selectorLabel, selectorText, selectorValues, selectorWhere } from "./selector";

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
}

export interface DataResult {
  state: "running" | "done" | "error" | "many";
  rows?: number;
  columns?: string[];
  error?: string;
  requests?: number;
  cut?: boolean;
}

/** 確かめる（はい: true）。 */
async function sure(title: string, text: string, ok: string, danger = false): Promise<boolean> {
  return Boolean(await modal(title, [el("p", { text })], [{ label: "取消", value: null }, { label: ok, value: true, cls: danger ? "danger" : "primary" }]));
}

const DISCARD = "編集中の変更を破棄";

export const listing = signal<api.Listing | null>(null);
export const listError = signal("");
export const listBusy = signal(false);
export const listTab = signal<"mine" | "all">("mine");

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
    });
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
  });
  syncHash();
  void loadList();
}

/** 新しいダッシュボード（保存するまで表にない）。 */
export function create(panels: Panel[] = [], data: DataDef[] = [], links: DataLink[] = []): void {
  stopRuns();
  resetData();
  const l = newLayout();
  l.panels = panels;
  l.data = data;
  l.links = links;
  batch(() => {
    item.value = { id: "", title: "新しいダッシュボード", description: "", owner: listing.peek()?.user ?? "", shared: true, revision: 0, updated: null, mine: true };
    layout.value = l;
    values.value = initialValues(l, {});
    editing.value = true;
    dirty.value = panels.length > 0;
    results.value = {};
    problems.value = [];
  });
  runAll();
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

async function runOne(p: Panel, force: boolean): Promise<void> {
  const mine = epoch;
  let r: PanelResult;
  try {
    let a = await sql.query(p.lang, p.text, values.peek(), { force, cancelled: () => mine !== epoch, shape: wantsShapeFor(p.kind, p.text) });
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
  const where = selectorWhere(s, v);
  return where ? { panel: p.id, data: p.data, dims: [s.column], tuples: [], where, label: selectorLabel(s, v), pick: v! } : null;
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
        store.load(d.name, a);
        r = { state: "done", rows: a.rows.length, columns: store.columns(d.name), cut: a.cut };
      } catch (e) {
        if (stale(d.name)) continue;
        r = e instanceof sql.ManyReads ? { state: "many", requests: e.requests, error: e.message } : { state: "error", error: (e as Error).message };
      }
      setData(d.name, r);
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

/** データのパネルの全体の答え（覚えていればそれ）。 */
function fullAnswer(p: Panel, vals: Record<string, string>): sql.Answer {
  const sig = `${store.version}|${p.text}|${JSON.stringify(vals)}`;
  const had = full.get(p.id);
  if (had?.sig === sig) return had.answer;
  const t = store.run(p.text, vals);
  const answer = { ...t, at: Date.now() };
  full.set(p.id, { sig, answer });
  return answer;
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
    const ownMarks = (a: sql.Answer) => (own ? matching(a.columns, a.rows, own.dims, own.tuples) : new Set<number>());
    if (p.link === "filter") {
      const conds = (n: string) => condsFor(n, sels, links, p.id, table);
      if (!names.some((n) => conds(n).length)) return { state: "done", answer: all, dims, marked: ownMarks(all) };
      const t = store.run(p.text, vals, conds);
      const answer = { ...t, at: Date.now() };
      return { state: "done", answer, base: all, dims, marked: ownMarks(answer) };
    }
    if (p.link === "highlight") {
      const conds = (n: string) => condsFor(n, sels, links, null, table);
      if (!names.some((n) => conds(n).length)) return { state: "done", answer: all, dims, marked: new Set() };
      if (!dims.length) return { state: "done", answer: all, dims, marked: new Set() };
      const t = store.run(p.text, vals, conds);
      return { state: "done", answer: all, dims, marked: matching(all.columns, all.rows, dims, tuplesOf(t.columns, t.rows, t.rows.map((_r, i) => i), dims)) };
    }
    return { state: "done", answer: all, dims, marked: ownMarks(all) };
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
    ? { panel: p.id, data: p.data, dims, tuples, where: whereOf(dims, tuples, p.build?.time && p.build.group ? { [p.build.group]: p.build.time } : {}), label: extent ? `地図の表示範囲（${tuples.length.toLocaleString("ja-JP")} 件）` : labelOf(dims, tuples, d.key, range && !(add && own)), extent }
    : null;
  selections.value = sel ? [...others, sel] : others;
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
  const changed = data.filter((d) => { const b = before.find((x) => x.name === d.name); return !b || b.text !== d.text || b.lang !== d.lang || dataResults.peek()[d.name]?.state !== "done"; });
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

/** データのパネルを試しに問う（編集の窓。ページの中の SQLite で）。 */
export function tryLocal(text: string): sql.Answer {
  const vals = Object.fromEntries(parameters(text).map((n) => [n, values.peek()[n] ?? ""]));
  return { ...store.run(text, vals), at: Date.now() };
}

// ---- 編集 ------------------------------------------------------------------------------------------

function change(next: Layout): void {
  layout.value = next;
  dirty.value = true;
}

export function startEdit(): void {
  if (!canEdit.peek()) return;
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
  };
}

/** パネルを入れる（同じ id があれば置き換え、なければ空いているところに足す）。 */
export function putPanel(p: Panel): void {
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

export function setLayoutProps(patch: Partial<Pick<Layout, "refresh" | "height" | "theme" | "splash">>): void {
  change({ ...layout.peek(), ...patch });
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
  return it?.id ? shareUrl(it.id, sharePort(), withValues ? { ...selectorLinkValues(), ...values.peek() } : {}) : "";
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

/** 画面を出したとき（はじめは一覧を読む）。 */
export function shown(): void {
  if (!listing.peek() && !listBusy.peek()) void loadList();
  syncHash();
}

/** 自分のもの・全員のもの（一覧のタブ）。 */
export const listed = computed(() => {
  const items = listing.value?.items ?? [];
  return listTab.value === "mine" ? items.filter((x) => x.mine) : items;
});

export const urlOf = (it: DashItem) => shareUrl(it.id, sharePort());
