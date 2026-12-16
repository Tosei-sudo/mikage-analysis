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
import {
  type DashItem, type Layout, type Panel, type PanelKind, DEFAULT_SIZE, affected, freeSpot, hashOf, layoutValue, moveTo, newLayout,
  panelId, paramsOf, portOf, shareUrl, titleFor,
} from "./model";

export interface PanelResult {
  state: "running" | "done" | "error" | "many";
  /** 問いの答え（式の transform のあと）。 */
  answer?: sql.Answer;
  error?: string;
  /** 読み込みが多いときの要求の見込み。 */
  requests?: number;
  /** 式の誤り（答えは式の前のまま出す）。 */
  scriptError?: string;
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
    batch(() => {
      item.value = it;
      layout.value = it.layout ?? newLayout();
      values.value = initialValues(layout.value, given);
      problems.value = found;
      editing.value = false;
      dirty.value = false;
      results.value = {};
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
export function create(panels: Panel[] = []): void {
  stopRuns();
  const l = newLayout();
  l.panels = panels;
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
  for (const id of ids) {
    const p = layout.peek().panels.find((x) => x.id === id);
    if (!p || p.kind === "text" || !p.text.trim()) {
      delete next[id];
      continue;
    }
    queue.add(id);
    if (force) forced.add(id);
    next[id] = { ...next[id], state: "running" };
  }
  results.value = next;
  if (!looping) void loop();
}

export const runAll = () => schedule(layout.peek().panels.map((p) => p.id));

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
    let a = await sql.query(p.lang, p.text, values.peek(), { force, cancelled: () => mine !== epoch });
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
  schedule(affected(layout.peek().panels, changed).map((p) => p.id));
}

/** 押して絞り込み: 押した値を入れる（同じ値をもう一度押すと外す）。 */
export function pick(p: Panel, value: unknown): void {
  if (!p.pick) return;
  const v = value === null || value === undefined ? "" : String(value);
  setValues({ [p.pick.param]: values.peek()[p.pick.param] === v ? "" : v });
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
  batch(() => {
    layout.value = it.layout ?? newLayout();
    editing.value = false;
    dirty.value = false;
  });
  runAll();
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
    body: "", script: "", pick: null,
  };
}

/** パネルを入れる（同じ id があれば置き換え、なければ空いているところに足す）。 */
export function putPanel(p: Panel): void {
  const panels = layout.peek().panels;
  const had = panels.find((x) => x.id === p.id);
  let next: Panel[];
  if (had) next = panels.map((x) => (x.id === p.id ? p : x));
  else {
    const at = freeSpot(panels, p.w, p.h);
    next = [...panels, { ...p, ...at }];
  }
  change({ ...layout.peek(), panels: next });
  const kept = Object.fromEntries(paramsOf(next, layout.peek().params).map((x) => [x.name, values.peek()[x.name] ?? x.value]));
  values.value = kept;
  if (!had || had.text !== p.text || had.lang !== p.lang || had.script !== p.script || had.kind !== p.kind) schedule([p.id]);
}

export function removePanel(id: string): void {
  change({ ...layout.peek(), panels: layout.peek().panels.filter((p) => p.id !== id) });
  setResult(id, null);
}

export function copyPanel(id: string): void {
  const p = layout.peek().panels.find((x) => x.id === id);
  if (!p) return;
  putPanel({ ...p, id: panelId(layout.peek().panels.map((x) => x.id)), title: p.title ? `${p.title}（コピー）` : "" });
}

export function setLayoutProps(patch: Partial<Pick<Layout, "refresh" | "height">>): void {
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
  return it?.id ? shareUrl(it.id, sharePort(), withValues ? values.peek() : {}) : "";
}

// ---- SQL の画面と行き来する --------------------------------------------------------------------------

/** パネルの問いを SQL の画面で開く（edit: 「パネルに反映」で戻す）。 */
export function openInSql(p: Panel, edit: boolean): void {
  batch(() => {
    sql.mode.value = p.lang === "sparql" ? "sparql" : "sql";
    if (p.lang === "sparql") sql.sparql.value = p.text;
    else sql.sql.value = p.text;
    sql.values.value = { ...sql.values.peek(), ...values.peek() };
    sqlEdit.value = edit ? { panelId: p.id, title: p.title || "（題なし）" } : null;
  });
  views.show("sql");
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
    body: "", script: "", pick: null,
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
