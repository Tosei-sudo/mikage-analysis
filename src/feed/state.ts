// 新着画像の画面の状態と動き（検索・定期的な更新・判読済み・開く・条件の保存）。カタログを読むのはこのページ（search.ts）、
// 条件・判読済み・サムネイル・開く処理は MIKAGE（mikage/feed/…）。
import { batch, computed, signal } from "@preact/signals-react";
import { status } from "../core/esri";
import { afterWrite } from "../dash/input-api";
import * as api from "./api";
import * as fm from "./feed-map";
import { searchFeed } from "./search";
import {
  DEFAULT_CHOICES, NO_AREA_CHOICES, NO_FILTERS, conditionsProblem, defaultConditions, matches, mergeCards, nextAt, pageTitle, undone,
  type AreaChoices, type Card, type Choices, type Conditions, type Details, type FeedState, type Filters, type History, type MapView, type Saved,
  type Shape,
} from "./model";

export const state = signal<FeedState | null>(null);
/** 開けない理由（MIKAGE に届かない・設定ファイルがない）。 */
export const problem = signal("");
/** 左の欄で決めている条件。 */
export const form = signal<Conditions>(defaultConditions());
/** カードを出している条件（「この条件で表示」を押したもの）。 */
export const shown = signal<Conditions | null>(null);
/** 選んでいる保存した条件の名前（左の欄を変えたら空）。 */
export const savedName = signal("");
export const interval = signal(5);
export const choices = signal<Choices>({ ...DEFAULT_CHOICES });
/** 画像を開くときの地図の向き・投影法（MIKAGE の画像カタログのドックと同じ設定。どちらで変えても両方に効く）。 */
export const mapView = signal<MapView | null>(null);
export const cards = signal<Card[]>([]);
export const notes = signal<string[]>([]);
/** 検索の範囲（地図に破線で）。 */
export const area = signal<Shape | null>(null);
/** 範囲の欄で選べる MIKAGE の範囲（保存した範囲・関心地域・管理番号リスト・レイヤー）。 */
export const areaChoices = signal<AreaChoices>(NO_AREA_CHOICES);
export const lastAt = signal<number | null>(null);
export const busy = signal(false);
export const error = signal("");
export const details = signal<Map<string, Details>>(new Map());
/** カードの「画像ファイル」でチェックを外した番号。 */
export const unchecked = signal<Map<string, Set<number>>>(new Map());
export const filters = signal<Filters>({ ...NO_FILTERS });
/** 未判読のみの間にこの画面で判読済みにしたカード（絞り込みを切り替えるまで残す）。 */
export const keptDone = signal<Set<string>>(new Set());
/** 判読済みを MIKAGE に頼んでいるカード（ボタンを押せなくする）。 */
export const marking = signal<Set<string>>(new Set());
/** 判読の履歴（開いたときに読む）。 */
export const history = signal<History | null>(null);
export const historyBusy = signal(false);
export const historyError = signal("");
/** 新着のうち、画面に出たもの（「↓ 新着 n 件」から外す）。 */
export const seen = signal<Set<string>>(new Set());
export const sensors = signal<string[]>([]);
/** 指しているカード（地図で強調）。 */
export const current = signal<string | null>(null);
/** この画面を出している（タブの題を変える）。 */
export const active = signal(false);
/** 描いている。 */
export const drawingArea = signal(false);

/** 未判読のカードの数（判読済みの表がなければ 0）。 */
export const undoneCount = computed(() => cards.value.filter(undone).length);
/** 絞り込みに合うカード（地物の名前は読んだものだけで決める。まだのものは pending）。 */
export const visible = computed(() => {
  const f = filters.value, d = details.value, kept = keptDone.value;
  const out: Card[] = [];
  let pending = 0;
  for (const c of cards.value) {
    const m = matches(c, f, d.get(c.key), kept);
    if (m === undefined) pending++;
    else if (m) out.push(c);
  }
  return { cards: out, pending };
});
export const unseenArrivals = computed(() => {
  const s = seen.value;
  const shownKeys = new Set(visible.value.cards.map((c) => c.key));
  return cards.value.filter((c) => c.arrived !== null && !s.has(c.key) && shownKeys.has(c.key));
});

let timer = 0;
let token = 0;
const originalTitle = typeof document !== "undefined" ? document.title : "";

export function updateTitle(): void {
  if (typeof document === "undefined") return;
  document.title = active.value ? pageTitle(undoneCount.value) : originalTitle;
}

/** MIKAGE に最後の条件・間隔・選び方を覚えてもらう（まだ表示していなければ左の欄の条件）。 */
function setLastInfo(): void {
  const s = shown.value ?? form.value;
  api.feedLast({ conditions: s, interval: interval.value, name: savedName.value, choices: choices.value }).catch((e) => status((e as Error).message, "warn"));
}

/**
 * はじめに: MIKAGE から状態を読み、最後の条件（なければはじめの条件）を左の欄に入れる。検索と定期の更新は
 * 「この条件で表示」を押してから（tsudo 2026-12-18「開いたら検索が回るのはよろしくないね」）。
 */
export async function start(): Promise<void> {
  try {
    const s = await api.feedState();
    state.value = s;
    problem.value = s.problem;
    areaChoices.value = s.areas ?? NO_AREA_CHOICES;
    mapView.value = s.view ?? null;
    if (s.areas?.pending.length) void loadAreas();
    if (s.problem) return;
    const last = s.last;
    batch(() => {
      interval.value = last?.interval ?? s.defaultInterval;
      choices.value = last ? { ...DEFAULT_CHOICES, ...last.choices } : { ...DEFAULT_CHOICES };
      filters.value = { ...filters.value, undoneOnly: choices.value.undoneOnly && s.done };
      const known = last && s.catalogs.some((c) => c.label === last.conditions.catalog || !last.conditions.catalog);
      form.value = known ? last!.conditions : defaultConditions(s.catalogs[0]?.label ?? "");
      if (!form.value.catalog) form.value = { ...form.value, catalog: s.catalogs[0]?.label ?? "" };
      savedName.value = last?.name && s.saved.some((x) => x.name === last.name) ? last.name : "";
    });
    void loadSensors(form.value.catalog);
    showFormArea(form.value.area);
  } catch (e) {
    problem.value = (e as Error).message;
  }
}

/**
 * 検索の前に、左の欄の範囲を右の地図に: 右の地図の範囲はその範囲に地図を合わせ（「この条件で表示」で同じ範囲になる）、
 * 描いた範囲は破線で出す。MIKAGE の持つ範囲は検索のときに MIKAGE が形を読む。
 */
function showFormArea(a: Conditions["area"]): void {
  if (a.kind === "map" && a.box) fm.fitBox(a.box);
  else if (a.kind === "drawn" && a.rings.length) {
    fm.setArea({ rings: a.rings });
    fm.fitTo({ rings: a.rings });
  }
}

let areasAsked = 0;
let areasTimer = 0;

/** 範囲の欄で選べるものを MIKAGE に聞き直す（まだ読んでいる種類があれば少しして、20 回まで）。 */
export async function loadAreas(again = 0): Promise<void> {
  const mine = ++areasAsked;
  clearTimeout(areasTimer);
  try {
    const got = await api.feedAreas();
    if (mine !== areasAsked) return;
    areaChoices.value = got;
    if (got.pending.length && again < 20) areasTimer = window.setTimeout(() => { void loadAreas(again + 1); }, 1500);
  } catch { /* 前のまま */ }
}

/** 描いた範囲を MIKAGE の「保存した範囲」に（画像カタログと同じもの）。 */
export async function saveDrawnArea(name: string, rings: number[][][]): Promise<boolean> {
  try {
    const r = await api.feedSaveArea(name, rings);
    areaChoices.value = r.areas;
    status(`範囲「${r.saved.name}」を保存した範囲に保存`);
    return true;
  } catch (e) {
    status((e as Error).message, "bad");
    return false;
  }
}

let sensorTurn = 0;
export async function loadSensors(catalog: string): Promise<void> {
  const mine = ++sensorTurn;
  let got: typeof sensors.value = [];
  try {
    got = (await api.feedSensors(catalog)).sensors;
  } catch {
    // 選べるセンサーなし（検索はできる）
  }
  if (mine === sensorTurn) sensors.value = got; // 続けて選び直したときは、最後のカタログのもの
}

function schedule(): void {
  clearTimeout(timer);
  const at = nextAt(lastAt.value, interval.value);
  if (at === null) return;
  timer = window.setTimeout(() => { void search(false); }, Math.max(1000, at - Date.now()));
}

/** 検索する（first: 条件を変えた・はじめて。カードを並べ直し、新着の印は付けない）。 */
export async function search(first: boolean): Promise<void> {
  const c = shown.value;
  if (!c) return;
  if (busy.value && !first) { schedule(); return; }
  const mine = ++token;
  busy.value = true;
  const started = Date.now();
  try {
    const r = await searchFeed(c, { plan: api.feedPlan, marks: api.feedMarks });
    if (mine !== token) return;
    // 検索の間に判読済み・取消にしたカードは、その結果のまま（検索は前の状態を読んだかもしれない）
    const images = r.images.map((h) => {
      const m = marked.get(h.key);
      return m && m.at >= started ? { ...h, done: m.done } : h;
    });
    const { cards: next, arrived } = mergeCards(cards.value, images, r.at, first);
    batch(() => {
      cards.value = next;
      notes.value = r.notes;
      area.value = r.area;
      lastAt.value = r.at;
      error.value = "";
      if (first) { seen.value = new Set(); keptDone.value = new Set(); }
    });
    fm.setArea(area.value);
    if (arrived.length) tell(arrived);
  } catch (e) {
    if (mine !== token) return;
    error.value = (e as Error).message;
    lastAt.value = Date.now();
  } finally {
    if (mine === token) {
      busy.value = false;
      schedule();
      updateTitle();
    }
  }
}

/** 新着をブラウザの通知で（選んでいて、ブラウザが許しているとき）。 */
function tell(arrived: Card[]): void {
  if (!choices.value.notify || typeof Notification === "undefined" || Notification.permission !== "granted") return;
  try {
    const n = new Notification(`新着画像 ${arrived.length} 件`, { body: arrived.slice(-5).map((c) => c.id).join("、"), tag: "mikage-feed" });
    n.onclick = () => { window.focus(); n.close(); };
  } catch { /* 通知を出せないブラウザ */ }
}

/** 「この条件で表示」。 */
export async function showConditions(box: [number, number, number, number] | null): Promise<boolean> {
  let c = form.value;
  if (c.area.kind === "map") {
    if (!box) { status("右の地図の準備中", "warn"); return false; }
    c = { ...c, area: { kind: "map", box } };
    form.value = c;
  }
  const why = conditionsProblem(c);
  if (why) { status(why, "warn"); return false; }
  // 範囲を変えた（はじめて表示した）ら、地図をその範囲に寄せる（右の地図の範囲は動かさない）
  const before = shown.value;
  const moved = c.area.kind !== "map" && (!before || JSON.stringify(before.area) !== JSON.stringify(c.area));
  shown.value = c;
  setLastInfo();
  await search(true);
  if (moved && shown.value === c) fm.fitTo(area.value);
  return true;
}

/** 左の欄を変えた（保存した条件の名前は外す）。 */
export function edit(change: Partial<Conditions>): void {
  form.value = { ...form.value, ...change };
  savedName.value = "";
}

/** 「条件をクリア」: カタログのほかを、はじめの条件に戻す（撮像日時の直近 7 日は残る）。 */
export function clearForm(): Conditions {
  savedName.value = "";
  return (form.value = defaultConditions(form.value.catalog));
}

export function chooseSaved(name: string): void {
  const s = state.value?.saved.find((x) => x.name === name);
  if (!s) { savedName.value = ""; return; }
  batch(() => {
    form.value = s.conditions;
    interval.value = s.interval;
    savedName.value = name;
    shown.value = s.conditions;
  });
  void loadSensors(s.conditions.catalog);
  setLastInfo();
  void search(true).then(() => fm.fitTo(area.value));
}

function savedChanged(saved: Saved[]): void {
  if (state.value) state.value = { ...state.value, saved };
}

export async function save(name: string): Promise<boolean> {
  let c = form.value;
  if (c.area.kind === "map" && !c.area.box) {
    // 右の地図の範囲: 表示したときの範囲、まだ表示していなければ今の範囲
    const box = (shown.value?.area.kind === "map" ? shown.value.area.box : undefined) ?? fm.viewBox();
    if (box) c = { ...c, area: { kind: "map", box } };
  }
  const why = conditionsProblem(c);
  if (why) { status(why, "warn"); return false; }
  try {
    const r = await api.feedSave(name, c, interval.value);
    savedChanged(r.saved);
    savedName.value = r.name;
    if (shown.value) setLastInfo();
    status(`条件「${r.name}」を保存`);
    return true;
  } catch (e) {
    status((e as Error).message, "bad");
    return false;
  }
}

export async function rename(name: string, to: string): Promise<boolean> {
  try {
    const before = new Set(state.value?.saved.map((s) => s.name));
    const r = await api.feedRename(name, to);
    savedChanged(r.saved);
    // 名前は MIKAGE が整える（空白・長さ）: 答えにある新しい名前を選ぶ
    if (savedName.value === name) savedName.value = r.saved.find((s) => !before.has(s.name))?.name ?? name;
    return true;
  } catch (e) {
    status((e as Error).message, "bad");
    return false;
  }
}

export async function remove(name: string): Promise<void> {
  try {
    const r = await api.feedDelete(name);
    savedChanged(r.saved);
    if (savedName.value === name) savedName.value = "";
  } catch (e) {
    status((e as Error).message, "bad");
  }
}

export function setInterval_(minutes: number): void {
  interval.value = minutes;
  schedule();
  setLastInfo();
}

export async function setChoice(key: keyof Choices, on: boolean): Promise<void> {
  if (key === "notify" && on) {
    if (typeof Notification === "undefined") { status("このブラウザでは通知は使用不可", "warn"); return; }
    const p = Notification.permission === "default" ? await Notification.requestPermission() : Notification.permission;
    if (p !== "granted") { status("ブラウザが通知を拒否中。ブラウザのサイトの設定で通知を許可", "warn"); return; }
  }
  choices.value = { ...choices.value, [key]: on };
  if (key === "undoneOnly") setFilters({ undoneOnly: on });
  setLastInfo();
}

let viewAsked = 0;

/** 地図の向き・投影法を聞き直す（ページが前に出たとき: MIKAGE のドックで変えたかもしれない）。 */
export async function loadMapView(): Promise<void> {
  if (state.peek()?.view === undefined) return;
  const mine = ++viewAsked;
  try {
    const got = await api.feedView();
    if (mine === viewAsked) mapView.value = got;
  } catch { /* 前のまま */ }
}

/** 地図の向き・投影法を変える（次に開く画像から。MIKAGE の画像カタログの設定も変わる）。 */
export async function setMapView(change: Partial<Pick<MapView, "orientation" | "matchCrs">>): Promise<void> {
  const before = mapView.value;
  if (!before) return;
  const mine = ++viewAsked;
  mapView.value = { ...before, ...change };
  try {
    const got = await api.feedSetView(change);
    if (mine === viewAsked) mapView.value = got;
  } catch (e) {
    if (mine === viewAsked) mapView.value = before;
    status((e as Error).message, "bad");
  }
}

export function setFilters(change: Partial<Filters>): void {
  batch(() => {
    filters.value = { ...filters.value, ...change };
    keptDone.value = new Set();
  });
}

/** 判読済み・取消にしたカードと、MIKAGE が答えた時刻（その前に始まった検索の結果より優先）。 */
const marked = new Map<string, { done: number | null; at: number }>();

/**
 * 「判読済み」（done: false で取消）。MIKAGE が判読済みの表（imageDone）の自分の行を足す・消す
 * （tsudo 2026-12-18「DB管理して…履歴みたいに完了ボタン」）。書けたらカードを変える。
 */
export async function setDone(keys: string[], done: boolean): Promise<boolean> {
  keys = keys.filter((k) => !marking.value.has(k));
  if (!keys.length) return false;
  marking.value = new Set([...marking.value, ...keys]);
  try {
    const r = await api.feedDone(keys, done);
    const at = Date.now();
    for (const [k, v] of Object.entries(r.done)) marked.set(k, { done: v, at });
    batch(() => {
      cards.value = cards.value.map((c) => (c.key in r.done ? { ...c, done: r.done[c.key] } : c));
      if (filters.value.undoneOnly && done) keptDone.value = new Set([...keptDone.value, ...keys]);
      if (history.value) history.value = null;
    });
    updateTitle();
    afterWrite(r.wrote ?? []);
    if (keys.length > 1) status(`${keys.length} 件を判読済みに`);
    return true;
  } catch (e) {
    status((e as Error).message, "bad");
    return false;
  } finally {
    const left = new Set(marking.value);
    for (const k of keys) left.delete(k);
    marking.value = left;
  }
}

/** 「表示中をすべて判読済み」: 絞り込みで見えているカードのうち、未判読のもの。 */
export function shownUndone(): string[] {
  return visible.value.cards.filter(undone).map((c) => c.key);
}

/** 判読の履歴を読む（直近 days 日）。 */
let historyTurn = 0;
export async function loadHistory(days: number): Promise<void> {
  const mine = ++historyTurn; // 続けて選び直したときは、最後の日数のもの
  historyBusy.value = true;
  try {
    const got = await api.feedHistory(days);
    if (mine !== historyTurn) return;
    history.value = got;
    historyError.value = "";
  } catch (e) {
    if (mine === historyTurn) historyError.value = (e as Error).message;
  } finally {
    if (mine === historyTurn) historyBusy.value = false;
  }
}

/** 「MIKAGE で開く」・「MIKAGE の地図に表示」・「ファイルなしで記録」。 */
export async function command(name: "open" | "map" | "record", card: Card): Promise<void> {
  const extra: { files?: number[]; closePrevious?: boolean } = { closePrevious: choices.value.closePrevious };
  if (name === "open") {
    const names = details.value.get(card.key)?.files?.names ?? [];
    if (names.length) {
      const off = unchecked.value.get(card.key) ?? new Set();
      extra.files = names.map((_n, i) => i).filter((i) => !off.has(i));
      if (!extra.files.length) { status("開く画像ファイルにチェックなし", "warn"); return; }
    }
  }
  try {
    // 開いても判読済みにしない（判読済みは本人がボタンで。tsudo 2026-12-18）
    const done = await api.feedCommand(name, card.key, extra);
    if (done.message) status(`${card.id}: ${done.message}`);
  } catch (e) {
    status(`${card.id}: ${(e as Error).message}`, "bad");
  }
}

export function toggleFile(key: string, index: number, on: boolean): void {
  const next = new Map(unchecked.value);
  const set = new Set(next.get(key) ?? []);
  if (on) set.delete(index);
  else set.add(index);
  next.set(key, set);
  unchecked.value = next;
}

// ---- カードの中身（画像ファイル・写っている地物）: 見えたカードの分だけ、2 件ずつ聞く ----------------------

const queue: string[] = [];
const asking = new Set<string>();
const tries = new Map<string, number>();
let running = 0;

export function want(key: string): void {
  if (details.value.has(key) && !details.value.get(key)!.pending) return;
  if (asking.has(key) || queue.includes(key)) return;
  queue.push(key);
  pump();
}

function pump(): void {
  while (running < 2 && queue.length) {
    const key = queue.shift()!;
    asking.add(key);
    running++;
    api.feedDetails(key).then((d) => {
      const next = new Map(details.value);
      next.set(key, d);
      details.value = next;
      const n = (tries.get(key) ?? 0) + 1;
      tries.set(key, n);
      // 関心地域をまだ読んでいる: 少しして聞き直す
      if (d.pending && n < 20) setTimeout(() => { asking.delete(key); want(key); }, 1500);
      else asking.delete(key);
    }).catch((e) => {
      const next = new Map(details.value);
      next.set(key, { key, sections: [{ heading: "写っている地物", lines: [{ text: `取得に失敗: ${(e as Error).message}`, color: null }] }], pending: false });
      details.value = next;
      asking.delete(key);
    }).finally(() => {
      running--;
      pump();
    });
  }
}

/** 地物の名前で絞るときは、まだ読んでいないカードもすべて聞く。 */
export function wantAll(): void {
  for (const c of cards.value) if (c.details && !details.value.has(c.key)) want(c.key);
}

export function sawArrival(key: string): void {
  if (seen.value.has(key)) return;
  seen.value = new Set([...seen.value, key]);
}
