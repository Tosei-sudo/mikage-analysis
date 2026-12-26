// ダッシュボードの画面の状態と動き（一覧・開く・パネルを問う・共通の条件・押して絞り込み・編集・保存・自動更新）。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { modal, status } from "../core/esri.js";
import { el } from "../core/util.js";
import { S } from "../core/data.js";
import { current } from "../core/classification";
import { boardCap, limit, seen } from "../core/limit";
import { opened } from "../core/web-log";
import { type DayRange, type Span, type Want, contains, covered } from "../sql/narrow";
import * as sql from "../ui/sql/state";
import * as ms from "../ui/map/state";
import { areaShapes, loadAreas } from "./areas";
import { chartToNote } from "../notes/note";
import { currentView, views } from "../ui/views";
import * as api from "./api";
import * as script from "./script";
import { DataStore } from "./data";
import { type AreaWkt, type Box, splitBox } from "./aoi";
import { withCalc } from "./calc";
import { directWant, ignoresPeriod, wantOf } from "./need";
import { type DataLink, type Selection, autoLinks, condsFor, dimsOf, isSatColumn, labelOf, matching, nearestLinked, notWhere, tuplesOf, whereOf } from "./link";
import { parameters, quoteName, referenced, selectsAll } from "../sql/text";
import { dateNames } from "../sql/dates";
import {
  type BoardSize, type Bookmark, type BookmarkSel, type DashItem, type DataDef, type Edges, type Layout, type LinkMode, type Map3dOpts, type MapLayer, type ObsKind, type Panel, type PanelKind, type SelValue, type TreeMode, DEFAULT_SIZE, MAX_BOOKMARKS, affected, buildSql, docked,
  binOf, builtPanel, compact, defaultLink, freeSpot, hashOf, isTreeMode, layoutValue, map3dOf, moveTo, newGauge, resizeBy, resizeEdges, newLayout, newList, newSelector, panelId, paramsOf, portOf, selectorSql, shareUrl, titleFor, boardSizeOf,
  KIND_LABEL, LAYER_SEP, MAPS, MAX_DATA, MAX_WEB_MAPS, OBS_KINDS, compareOf, ofPanel, sameAnswer, withLayers,
} from "./model";
import { type CrossShow, crossDims, crossLabel, crossWhere, newCross } from "./cross";
import { type BoardLook, type PanelLook, lookOf, withPreset } from "./look";
import { type Past, type Version, NO_CHANGES, changesText, describeChanges, same } from "./revisions";
import { type Member, canSave, sharedWithMe } from "./sharing";
import { type Publishing, backToPublished, homeId, isAsked, newDraft, viaDraft } from "./review";
import { isObsData } from "./obs";
import type { KeptQuery } from "../sql/plan";
import { asOf } from "../sql/engine";
import { clockValue, dataFollows, followsClock, usesNow } from "./clock-links";
import { clockAt, goLive } from "./page-clock";
import { isEmpty, selectorFromText, selectorKey, rangeOf, selectorLabel, selectorText, selectorValues, selectorWhere, selectorWithin, selectorZone } from "./selector";
import { isPeriod, periodLabel, periodRange, periodWhere } from "./period";
import { CAL_PRESETS, type PresetMade, newCalendar, presetOf, presetText } from "./calendar";
import { type Metric, expandMetrics, metricsFor, renameMetric } from "./metrics";
import { type DrillStep, canDrill, drillBuild, drillSql, levelAt, stepLabel } from "./drill";
import { newGoal } from "./forecast";
import { type CompareHow, type Shift, compareRange, shiftOf } from "./compare";
import { type Fired, checkAlerts, panelLevels } from "./alerts";
import { type Arrange, arrange } from "./arrange";
import { forget, touch } from "./prefs";
import { type Suggestion, suggestPanels } from "./suggest";
import { prefs } from "./prefs";
import { type Made, Resolver, SATELLITE_TABLES, satelliteData, satelliteMap } from "./templates";
import { browserClient } from "../sql/client";
import { esriColumns } from "../sql/esri-read";
import * as masters from "./masters";
import { COLUMN_NAMES, guessColumn, treeSelector } from "./trees";
import { ensureWebMaps, webMapsReady } from "./webmaps";
import type { WebMapRef } from "./webmap";
import { me, setMe } from "./places";
import { usesReach } from "../orbit/reach";
import { aoiParams, aoiReady, aoiVersion, aoiWaits, listReady, listWaits, onAoi, usesAoi } from "../sql/aoi";
import { cloudMisses, usesClouds } from "../orbit/cloud-point";
import { DEFAULT_SKY, type SkyStep, usesSky } from "../icons/sky";
import type { AreaShapes } from "../map/build";
import { isLinked } from "./shared";
import { latest, readBook } from "./shared-book";
import WKT from "ol/format/WKT";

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
  /** 画像カタログを範囲を決めて読んだとき、その範囲（なければすべて読んだ）。 */
  span?: Span;
  /** 読んだ表と機密区分（読み直している間は前のもの）。 */
  used?: sql.Answer["used"];
  /** 表示の上限を超えるため、表ごと読まなかった表。 */
  over?: sql.Answer["over"];
}

/** 確かめる（はい: true）。 */
export async function sure(title: string, text: string, ok: string, danger = false): Promise<boolean> {
  return Boolean(await modal(title, [el("p", { text })], [{ label: "取消", value: null }, { label: ok, value: true, cls: danger ? "danger" : "primary" }]));
}

const DISCARD = "編集中の変更を破棄";

export const listing = signal<api.Listing | null>(null);
export const listError = signal("");
export const listBusy = signal(false);
export type ListTab = "mine" | "shared" | "all" | "fav" | "recent" | "asked";
export const listTab = signal<ListTab>("mine");

/** 開いているダッシュボード（新しく作っているときは id が ""）。 */
export const item = signal<DashItem | null>(null);
/** 保存してあるダッシュボード（item の題・説明・見せる相手は編集中に変わる。やめたときに戻し、保存のときに違いを文にする）。 */
let stored: DashItem | null = null;
/** 変更履歴から見ている前の版（見るだけ。null は今の版）。 */
export const viewing = signal<(Past & { description: string }) | null>(null);
/** 出している構成（編集中は手元の案）。 */
export const layout = signal<Layout>(newLayout());
export const editing = signal(false);
export const dirty = signal(false);
/** 練習用のダッシュボード（チュートリアル。dash/tutorial/）を出している: 「保存」は画面の中だけで、MIKAGE には何も頼まない。
 * ほかのダッシュボードを開く・作る・閉じると終わり（null）。saved: 「保存」を押した。 */
export const practice = signal<{ saved: boolean } | null>(null);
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
/** 「共有…」の窓。 */
export const shareOpen = signal(false);
/** 編集中の右の欄「大きさと見た目」（開いているか・このパネルか全体か・対象のパネル）。 */
export const lookOpen = signal(false);
export const lookTab = signal<"panel" | "board">("panel");
export const lookPanel = signal("");
/** 「ダッシュボードに追加」の窓（足すパネル）。 */
export const adding = signal<{ panel: Panel; fromResult: boolean } | null>(null);
/** SQL の画面でパネルを書き直している（「パネルに反映」で戻る）。 */
export const sqlEdit = signal<{ panelId: string; title: string } | null>(null);
export const lastRun = signal<number | null>(null);
/** 全部を読み直した回数（「更新」・自動更新・開いたとき・つなぎ直したとき。コメントもいっしょに読み直す）。 */
export const asked = signal(0);
/** データの読み込みの様子（名前ごと）。 */
export const dataResults = signal<Record<string, DataResult>>({});
/** 選択（パネルごとに 1 つ）。 */
export const selections = signal<Selection[]>([]);
/** 見えている範囲（AOI）でほかのパネルを絞る地図（1 枚だけ。box は [西, 南, 東, 北]、地図が知らせるまで null）。 */
const aoiSet = signal<{ panel: string; box: Box | null } | null>(null);
/** 今の範囲の絞り込み（地図のパネルを消した・地図でなくしたら null）。 */
export const aoi = computed(() => {
  const a = aoiSet.value;
  return a && layout.value.panels.some((p) => p.id === a.panel && p.kind === "map") ? a : null;
});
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
export const records = signal<{ title: string; note: string; answer: sql.Answer; data: string } | null>(null);
/** この画面を閉じるまでの条件の組（見る人が付けたもの。保存しない）。 */
export const sessionMarks = signal<Bookmark[]>([]);
/** 元に戻す・やり直すの数（ボタンの使える・使えない）。 */
export const undoState = signal({ undo: 0, redo: 0 });

// ---- 書き込みを待つ ----------------------------------------------------------------------------------

/** MIKAGE に頼んで答えを待っている書き込み（"" はなし）。 */
export type Writing = "" | "save" | "copy" | "delete" | "add" | "share" | "review";
export const writing = signal<Writing>("");
/** 保存・削除の答えを待つ間（編集を止める。待つ間の変更が保存した構成で消えないように）。 */
export const locked = computed(() => writing.value === "save" || writing.value === "delete");

/** 書き込みは 1 つずつ（待つ間にもう一度押しても頼まない。新しいダッシュボードが重複しないように）。 */
export async function alone<T>(what: Exclude<Writing, "">, work: () => Promise<T>): Promise<T | undefined> {
  if (writing.peek()) return undefined;
  writing.value = what;
  try {
    return await work();
  } finally {
    writing.value = "";
  }
}

/** 書き込みの結果（note は、いっしょに書けなかったもの: 変更履歴など）。 */
const said = (text: string, note: string): void => { if (note) status(`${text}（${note}）`, "warn"); else status(text); };

/** 次に新しく保存する（複製する）ダッシュボードの ID。保存できるまで変えない（api.ts の newId）。 */
let nextId = api.newDashId();
/** テンプレートの窓・データから提案の窓・条件の組の窓。 */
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
/** 入力の部品は表示だけにするか（大画面用・公開前の確認用）。 */
export const showOnly = computed(() => layout.value.use === "wall" || Boolean(item.value?.draftOf));
export const canEdit = computed(() => (Boolean(practice.value) || !readOnly.value) && !viewing.value && Boolean(item.value) && (item.value!.id === "" || canSave(item.value!)));
export const params = computed(() => paramsOf(layout.value.panels, layout.value.params));
/** IN_AOI の並びに使う :名前（値の横に「AOI を選択」）。 */
export const aoiNames = computed(() => [...new Set([...layout.value.data, ...withLayers(layout.value.panels)].flatMap((x) => (usesAoi(x.text) ? aoiParams(x.text).list : [])))]);

// ---- 一覧 -----------------------------------------------------------------------------------------

export async function loadList(): Promise<void> {
  listBusy.value = true;
  listError.value = "";
  try {
    listing.value = await api.list();
    // 条件の「自分」（見ている人）。開いているダッシュボードの条件を作り直す
    const was = me();
    setMe(listing.value.user);
    if (me() !== was && item.peek()) reselectTrees();
    if (!listing.value.items.some((x) => x.mine) && listTab.peek() === "mine" && listing.value.items.length) listTab.value = listing.value.items.some(sharedWithMe) ? "shared" : "all";
  } catch (e) {
    listError.value = (e as Error).message;
  } finally {
    listBusy.value = false;
  }
}

// ---- 開く ------------------------------------------------------------------------------------------

/** アドレス・リンクの ID（まだ保存していない確認用は、公開中のもの）。 */
const linkIdOf = (it: DashItem): string => (it.revision ? it.id : homeId(it));

/** アドレスを今のダッシュボードと値に合わせる（開き直すと同じものが出る）。 */
function syncHash(): void {
  const it = item.peek();
  const want = it?.id ? hashOf(linkIdOf(it), values.peek()) : "";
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

/** 読んだダッシュボード（version は、その前の版）を画面に出す（問うのは runAll）。 */
function show(it: DashItem, given: Record<string, string>, found: string[], version: (Past & { description: string; layout: Layout }) | null = null): void {
  resetData();
  // 共通の指標は、どの版を見るときも今の定義で（保存の変更点には数えない）
  if (it.layout) it.layout = latest(it.layout);
  stored = it;
  batch(() => {
    practice.value = null;
    item.value = it;
    viewing.value = version;
    layout.value = version ? latest(version.layout) : it.layout ?? newLayout();
    openCap();
    values.value = initialValues(layout.value, given);
    problems.value = found;
    editing.value = false;
    dirty.value = false;
    results.value = {};
    selections.value = initialSelections(layout.value, given);
    aoiSet.value = initialAoi(layout.value);
    maximized.value = null;
    activeTab.value = {};
    period.value = initialPeriod(layout.value, given);
    sessionMarks.value = [];
    records.value = null;
    drills.value = {};
  });
  clearHistory();
}

/** 開く（values は URL の ?名前=値）。 */
export async function open(id: string, given: Record<string, string> = {}, keep: Bookmark | null = null): Promise<void> {
  if (!practice.peek() && editing.peek() && dirty.peek() && !(await sure("ダッシュボードを開く", "保存していない変更あり。破棄して開く", DISCARD, true))) return;
  stopRuns();
  opening.value = true;
  openError.value = "";
  try {
    if (!listing.peek()) void loadList();
    const found: string[] = [];
    const it = await api.one(id, found);
    if (it.layout && isLinked(it.layout)) await readBook();
    // 待つ間に編集を始めた（同じダッシュボードの別の版を開くとき）: 編集中のものを残す
    if (keep && editing.peek()) return;
    nextId = api.newDashId();
    show(it, given, found);
    opened(it.title, it.id);
    splashOpen.value = !keep && Boolean(layout.peek().splash?.trim());
    touch(homeId(it));
    if (keep) applyBookmark(keep, false);
    const mark = given[MARK_KEY] && !params.peek().some((x) => x.name === MARK_KEY) ? layout.peek().bookmarks?.find((b) => b.name === given[MARK_KEY]) : undefined;
    if (mark) applyBookmark(mark, false);
    syncHash();
    runAll();
  } catch (e) {
    // 見ているものの別の版を開けない: 今のものを出したまま
    if (keep && item.peek()) {
      status(`開けない: ${(e as Error).message}`, "bad", true);
      runAll();
      return;
    }
    openError.value = (e as Error).message;
    item.value = null;
  } finally {
    opening.value = false;
  }
}

/** 同じダッシュボードの公開中・確認用・新しい版を、今の期間・条件の値・選択・タブのまま開く。開けたら true。 */
export async function openSame(id: string): Promise<boolean> {
  const was = item.peek();
  const tabs = activeTab.peek();
  const big = maximized.peek();
  await open(id, {}, bookmarkNow(""));
  if (item.peek()?.id !== id || item.peek() === was) return false;
  const here = new Set(layout.peek().panels.map((p) => p.id));
  activeTab.value = Object.fromEntries(Object.entries(tabs).filter(([host, tab]) => here.has(host) && here.has(tab)));
  if (big && here.has(big)) maximized.value = big;
  return true;
}

/** 一覧に戻る。 */
export async function close(force = false): Promise<void> {
  // 練習用のダッシュボードは、残すものがない（チュートリアルは手順ごとに作り直す）ので確かめない
  if (!force && !practice.peek() && editing.peek() && dirty.peek() && !(await sure("一覧に戻る", "保存していない変更あり。破棄して一覧に戻る", DISCARD, true))) return;
  stopRuns();
  resetData();
  nextId = api.newDashId();
  stored = null;
  batch(() => {
    practice.value = null;
    item.value = null;
    viewing.value = null;
    layout.value = newLayout();
    openCap();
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
export function create(panels: Panel[] = [], data: DataDef[] = [], links: DataLink[] = [], extra: Partial<Pick<Layout, "period" | "sky" | "refresh" | "metrics">> & { title?: string; description?: string } = {}): void {
  stopRuns();
  resetData();
  nextId = api.newDashId();
  const l = newLayout();
  l.panels = compact(panels);
  l.data = data;
  l.links = links;
  if (extra.period) l.period = extra.period;
  if (extra.sky) l.sky = extra.sky;
  if (extra.refresh) l.refresh = extra.refresh;
  if (extra.metrics?.length) l.metrics = extra.metrics;
  stored = null;
  batch(() => {
    practice.value = null;
    viewing.value = null;
    item.value = { id: "", title: extra.title ?? "新しいダッシュボード", description: extra.description ?? "", owner: listing.peek()?.user ?? "", shared: true, role: "owner", members: [], revision: 0, updated: null, mine: true };
    layout.value = l;
    openCap();
    values.value = initialValues(l, {});
    // 条件のパネルのはじめの値（テンプレート「自分の記録」の「自分」など）
    selections.value = initialSelections(l, {});
    aoiSet.value = initialAoi(l);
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

/** 練習用のダッシュボードを出す（チュートリアル。editing: 編集中から始める）。 */
export function createPractice(panels: Panel[], data: DataDef[], extra: { title: string; description?: string; period?: string }, edit: boolean): void {
  create(panels, data, [], extra);
  batch(() => {
    practice.value = { saved: false };
    editing.value = edit;
    dirty.value = false;
  });
}

/** 練習用のダッシュボードの「保存」: 画面の中で保存した形にするだけ（MIKAGE には頼まない）。 */
function savePractice(): boolean {
  const it = item.peek()!;
  stored = { ...it, layout: layout.peek() };
  batch(() => {
    practice.value = { saved: true };
    editing.value = false;
    dirty.value = false;
  });
  clearHistory();
  status(`練習用の${called(it)}を保存（練習のため、MIKAGE の表には書き込みなし）`);
  return true;
}

/** テンプレートから作る（保存するまで表にない）。 */
export function createFrom(m: Made): void {
  create(m.panels, m.data, m.links, { period: m.period, title: m.title, description: m.description, ...(m.sky ? { sky: [...m.sky] } : {}), ...(m.refresh ? { refresh: m.refresh } : {}), ...(m.metrics ? { metrics: m.metrics } : {}) });
}

// ---- 問う ------------------------------------------------------------------------------------------

/**
 * SELECT * でも形状（SHAPE）を読むか: データ（記録 1 件が 1 行。地図のパネルの元になる）と、地図・3D マップのパネル。
 * ほかのパネル・SHAPE と書いた SQL は書いたとおり。
 */
export const wantsShapeFor = (kind: PanelKind | "data", text: string) => (kind === "data" || MAPS.has(kind)) && selectsAll(text);

/** id のパネル（地図に重ねたレイヤーのパネル「<パネル>~<レイヤー>」も）。 */
export const panelById = (id: string, panels: Panel[] = layout.peek().panels): Panel | undefined => withLayers(panels).find((x) => x.id === id);

const queue = new Set<string>();
const forced = new Set<string>();
let looping = false;
let epoch = 0;
/** ダッシュボードを開いた回（開く・作る・閉じるたびに変わる。保存では変わらない）。 */
export const openedAt = (): number => epoch;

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
  dropKept();
}

/** パネルを問い直す（並べた順に 1 つずつ）。 */
export function schedule(ids: string[], force = false): void {
  const next = { ...results.peek() };
  const local: string[] = [];
  for (const id of ids) {
    const p = panelById(id);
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

/** SQL の関数 SAT_REACH の衛星カタログを読めたら、使うパネルを出し直す（読む前の答えは NULL）。 */
export function reachLoaded(): void {
  const ids = withLayers(layout.peek().panels).filter((p) => p.lang === "sql" && usesReach(panelText(p))).map((p) => p.id);
  for (const id of ids) full.delete(id);
  if (ids.length) schedule(ids);
}

/** 問い（中の指標の式も）が関数を使うパネル（地図に重ねたレイヤーも）。 */
function using(l: Layout, test: (text: string) => boolean): Panel[] {
  const inMetrics = (l.metrics ?? []).some((m) => test(m.expr));
  return withLayers(l.panels).filter((p) => p.lang === "sql" && (test(p.text) || (inMetrics && p.text.includes("指標"))));
}

/**
 * CLOUD_COVER の予報を読み終えたら、使うデータのパネルをページの中で計算し直す（読む前の答えは NULL。自分の問いのパネルとデータは、
 * 問うときに読み終えるのを待つ）。
 */
export function cloudsRead(): void {
  const all = using(layout.peek(), usesClouds);
  const ids = all.filter((p) => p.data).map((p) => p.id);
  for (const id of ids) full.delete(id);
  if (ids.length) relink(ids);
  // 自分の問い: ページの時刻が動いて、まだ読んでいない時刻だったもの（はじめの問いは、読み終えるのを待って答える）
  for (const p of all) if (!p.data && kept.has(p.id)) void tick(p.id);
}

/** 今のダッシュボードの天気アイコンの段（CLOUD_ICON と、段の文字の代わりの絵）。 */
export const skySteps = computed<readonly SkyStep[]>(() => layout.value.sky ?? DEFAULT_SKY);

/** 天気アイコンの段を変える（使うデータとパネルを問い直す）。 */
export function setSky(sky: SkyStep[] | undefined): void {
  const { sky: _before, ...rest } = layout.peek();
  change({ ...rest, ...(sky ? { sky } : {}) });
  full.clear();
  const l = layout.peek();
  const reload = l.data.filter((d) => usesSky(d.text)).map((d) => d.name);
  if (reload.length) loadData(reload);
  relink();
  schedule(using(l, usesSky).filter((p) => !p.data).map((p) => p.id));
}

// 表示の上限（core/limit.ts）: 問いは、開いているダッシュボードの上限で読む。
const capNow = () => (item.value ? layout.value.cap ?? null : null);
/** 今の上限（設定ファイルの区分が変われば、同じ上限でも読み直す）。 */
const limitSign = (): string => { const x = limit.value; return x ? JSON.stringify([x.key, x.name, x.problem, current.value.levels.map((l) => l.name)]) : ""; };
let limitWas = "";
/** 開いた・作った・閉じた（このあと、すべて読む）: 前のダッシュボードの上限と数は残さない。 */
function openCap(): void {
  boardCap.value = capNow();
  seen.value = new Map();
  limitWas = limitSign();
}
// 開いたまま上限が変わった（設定・元に戻す・ほかの人の版・設定ファイル）: 前の上限で読んだものをすべて捨てて、読み直す
effect(() => {
  const cap = capNow();
  if (JSON.stringify(cap) !== JSON.stringify(boardCap.peek())) boardCap.value = cap;
  const sign = limitSign();
  if (sign === limitWas) return;
  limitWas = sign;
  // 変えた所の続き（値・選択のそろえ直し）が済んでから
  queueMicrotask(() => {
    if (limitWas !== sign || !item.peek()) return;
    stopRuns();
    batch(() => {
      resetData();
      results.value = {};
      records.value = null;
      drills.value = {};
      selections.value = initialSelections(layout.peek(), {});
      aoiSet.value = initialAoi(layout.peek());
    });
    runAll();
  });
});

/** すべて問い直す（データは読み直す）。 */
export function runAll(): void {
  asked.value = asked.peek() + 1;
  if (isLinked(layout.peek())) void readBook().then(takeDefs);
  // 重ねる Web マップ: 表（WM_…）がそろってから（開いたときに 1 度読む。読めなかったものは問題に出して、ほかは動かす）
  const maps = layout.peek().webMaps;
  if (!webMapsReady(maps)) {
    const l = layout.peek();
    void ensureWebMaps(maps).then((said) => {
      if (layout.peek() !== l) return;
      const fresh = said.filter((x) => !problems.peek().includes(x));
      if (fresh.length) problems.value = [...problems.peek(), ...fresh];
      runAllNow();
    });
    return;
  }
  runAllNow();
}

function runAllNow(): void {
  refreshPresets();
  loadMasters();
  loadData(layout.peek().data.map((d) => d.name));
  schedule(withLayers(layout.peek().panels).filter((p) => !p.data).map((p) => p.id));
}

async function loop(): Promise<void> {
  looping = true;
  try {
    while (queue.size) {
      const order = withLayers(layout.peek().panels).map((p) => p.id);
      const id = [...queue].sort((a, b) => order.indexOf(a) - order.indexOf(b))[0];
      queue.delete(id);
      const force = forced.delete(id);
      const p = panelById(id);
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

/** パネルの計算の「今」（ページの時刻に連動していて、今に追従でないとき。ほかは null: 実際の時刻）。 */
const clockOf = (p: Panel): number | null => (followsClock(p) ? clockAt() : null);

async function runOne(p: Panel, force: boolean): Promise<void> {
  const mine = epoch;
  const at = clockOf(p);
  let r: PanelResult;
  let held: KeptQuery | null = null;
  try {
    // 更新の間隔のある SQL のパネルと、ページの時刻に連動するパネル: 読んだ表を持っておき、あとはサーバーへ聞かずに計算し直す
    // （NOW() で行を絞る問いは、表を全部読むことになるので、連動だけなら時刻が変わるたびに聞く）
    const keep = (p.tick || (followsClock(p) && !usesNow(p.text))) && p.lang === "sql" ? (k: KeptQuery) => { held = k; } : undefined;
    let a = await sql.query(p.lang, panelText(p), values.peek(), { force, cancelled: () => mine !== epoch, shape: wantsShapeFor(p.kind, p.text), keep, want: directWant(wholePanels.has(p.id)), now: at });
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
    if (r.state === "error" && mine === epoch && wholePanels.delete(p.id)) {
      // 「すべて読む」で読めなかった（上限を超えたなど）: 直近だけに戻す
      status(`「${p.title || "パネル"}」: すべては読めない（${r.error}）。直近だけに戻した`, "warn", true);
      queue.add(p.id);
      return;
    }
  }
  const k = held as KeptQuery | null;
  if (mine !== epoch) {
    k?.close();
    return;
  }
  // 問うている間にパネルを変えたら、その結果は捨てる（もう一度問う）
  const now = panelById(p.id);
  if (!now || now.text !== p.text || now.lang !== p.lang || now.script !== p.script) {
    k?.close();
    return;
  }
  setKept(p.id, k);
  setResult(p.id, r);
  // 問うている間にページの時刻が動いた
  if (k && clockOf(p) !== at) void tick(p.id);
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
  const zone = selectorZone(s, v);
  if (zone) return { panel: p.id, data: p.data, dims: [], tuples: [], where: "", label: selectorLabel(s, v, m, p.title), pick: v!, zone };
  const where = selectorWhere(s, v, Date.now(), m);
  const within = selectorWithin(s, v, m);
  return where ? { panel: p.id, data: p.data, dims: [s.column], tuples: [], where, label: selectorLabel(s, v, m, p.title), pick: v!, ...(within ? { within } : {}) } : null;
}

/** MIKAGE の基礎情報を読む（分類のツリー・衛星の条件のパネルがあれば）。読めたら、その選択の条件を作り直す。 */
function loadMasters(panels: Panel[] = layout.peek().panels): void {
  // 動静表・個体のカードは個体名・分類の並び・諸元（分類体系）、カードは地名も
  const want = [...new Set(panels.flatMap((p): masters.MasterKind[] => (p.kind === "selector" && p.selector && isTreeMode(p.selector.mode) ? [p.selector.mode as masters.MasterKind]
    : p.kind === "presence" || crossesTaxonomy(p) ? ["taxonomy"] : OBS_KINDS.has(p.kind) ? ["taxonomy", "area"] : [])))];
  if (!want.includes("satellite") && satLinked()) want.push("satellite");
  // 衛星名でつないでいれば、別名が読めたら全部を問い直す（つなぐ列の条件も衛星カタログの別名で比べるため）
  if (want.length) void masters.load(want, () => (want.includes("satellite") && satLinked() ? (refreshTrees(), relink()) : reselectTrees()));
}

/** 分類の列を行・列にしたクロス集計表か（並びを分類体系の順に）。 */
const crossesTaxonomy = (p: Panel) => Boolean(p.cross && [...p.cross.rows, ...p.cross.cols].some((d) => d.depth || guessColumn([d.column], COLUMN_NAMES.taxonomy)));

/** 衛星名でつないだデータがあるか（衛星名の対応表の別名・衛星のシリーズで比べる: 衛星カタログを読む）。 */
const satLinked = () => layout.peek().links.some((l) => !l.spatial && isSatColumn(l.fromColumn) && isSatColumn(l.toColumn));

/** 衛星名でつないだら、衛星カタログをまだ読んでいなければ読む（読めたら問い直す）。 */
function loadSatNames(): void {
  const s = masters.info.peek().satellite.state;
  // 読んでいる最中（衛星の条件のパネルから）でも、読み終えたら全部を問い直す
  if (satLinked() && (s === "idle" || s === "running")) void masters.load(["satellite"], () => relink());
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
/** 範囲を決めて読んだデータの、最後に読んだときの範囲（同じ範囲を続けて読み直さない）。 */
const loads = new Map<string, Want>();
/** 「すべて読む」を押したデータ・パネル（開いている間だけ）。 */
const wholeData = new Set<string>();
const wholePanels = new Set<string>();

function resetData(): void {
  dataEpoch++;
  store.close();
  store = new DataStore();
  full.clear();
  loads.clear();
  wholeData.clear();
  wholePanels.clear();
  window.clearTimeout(aoiTimer);
  batch(() => {
    dataResults.value = {};
    selections.value = [];
    aoiSet.value = null;
    goLive();
  });
}

function setData(name: string, r: DataResult | null): void {
  const next = { ...dataResults.peek() };
  if (r) next[name] = r;
  else delete next[name];
  dataResults.value = next;
}

/** 画像カタログを読むデータか（SPARQL は種類の名前で読むので、読むとみなす）。 */
const readsCatalog = (d: DataDef) => d.lang === "sparql" || referenced(d.text, sql.tables.peek().filter((t) => t.kind === "TBL_IMAGE_CATALOG").map((t) => t.name)).length > 0;

/** 画像カタログを読むデータと、日時の列を決めた SQL のデータに今要る範囲（ほかのデータは null: すべて読む）。 */
function wantFor(d: DataDef, l: Layout = layout.peek(), span: string = period.peek(), sels: Selection[] = selections.peek()): Want | null {
  if (!readsCatalog(d) && !(d.lang === "sql" && d.time && d.time !== "-")) return null;
  const time = timeColumnOf(d.name);
  const picks = sels.flatMap((x): DayRange[] => {
    const s = x.data === d.name && x.pick ? l.panels.find((p) => p.id === x.panel)?.selector : null;
    return s?.mode === "date" && s.column === time ? [rangeOf(s, x.pick!)] : [];
  });
  const more = Object.values(extraDays.value).flatMap((x) => (x.data === d.name ? x.ranges : []));
  return wantOf(d.name, l, span, { picks, more, whole: wholeData.has(d.name) });
}

/** 期間のほかに見ている日の範囲（増減の要因の窓・パネルが比べる期間。名前はその窓・パネル）。 */
const extraDays = signal<Record<string, { data: string; ranges: DayRange[] }>>({});
/** 日の範囲を足す（読んでいない範囲があれば読む。null は外す）。 */
export function needDays(key: string, want: { data: string; ranges: DayRange[] } | null): void {
  const { [key]: had, ...rest } = extraDays.peek();
  if (JSON.stringify(had ?? null) === JSON.stringify(want)) return;
  extraDays.value = want ? { ...rest, [key]: want } : rest;
  if (want && lacking().includes(want.data)) loadData([want.data]);
}

/** 期間を広げた・パネルを足したなどで、読んだ範囲では足りなくなったデータ。 */
function lacking(): string[] {
  return layout.peek().data.filter((d) => {
    const had = loads.get(d.name);
    const r = dataResults.peek()[d.name];
    if (!had || !r || r.state === "running") return false;
    const want = wantFor(d);
    // 期間の列を「自動」「なし」に変えた: 範囲で絞って読んだなら、すべてを読み直す
    if (!want) return Boolean(r.span);
    if (JSON.stringify(had) === JSON.stringify(want)) return false;
    return r.state !== "done" || !covered(r.span, had, want);
  }).map((d) => d.name);
}

/** 画像カタログの直近だけを読んだもの（上の欄に「直近 90 日」と「すべて読む」を出す。期間の中がすべて読めていれば出さない）。 */
export const recentOnly = computed((): { name: string; panel?: string; label: string }[] => {
  const l = layout.value;
  const all = results.value;
  const data = l.data.flatMap((d) => {
    const r = dataResults.value[d.name];
    if (r?.state !== "done" || !r.span?.recent) return [];
    const want = wantFor(d, l, period.value, selections.value);
    return want?.exact && r.span.by === r.span.timeBy && contains(r.span.ranges, want.exact) ? [] : [{ name: d.name, label: r.span.recent }];
  });
  // 上・横に出した条件のパネル（中に書くところがない）
  const side = l.panels.flatMap((p) => {
    const label = p.dock && !p.data ? all[p.id]?.answer?.span?.recent : "";
    return label ? [{ name: p.title || KIND_LABEL[p.kind], panel: p.id, label }] : [];
  });
  return [...data, ...side];
});

/** 「すべて読む」: 画像カタログの直近だけを読んだデータを、期間を決めずに読み直す。 */
export function readWhole(name: string): void {
  wholeData.add(name);
  loadData([name]);
}
/** 「すべて読む」（データから作らないパネル）。 */
export function readWholePanel(id: string): void {
  wholePanels.add(id);
  schedule([id]);
}

/** 試しに実行（画像カタログに条件がなければ直近だけ。何行か・どこまで読んだかの言葉は triedText）。 */
export const tryQuery = (lang: "sql" | "sparql", text: string, shape = false): Promise<sql.Answer> => sql.query(lang, text, values.peek(), { force: true, shape, want: directWant() });
export const spanNote = (a: Pick<sql.Answer, "span">): string => (a.span?.recent ? `（画像は${a.span.recent}）` : "");

/**
 * データを読む（MIKAGE から。読めたらページの中の SQLite に入れ、データのパネルを問い直す）。force で要求が多くても読む。
 * quiet: 読み直す間隔で読み直す（読み込み中の印を出さず、読めるまで今の答えのまま）。
 */
export function loadData(names: string[], force = false, quiet = false): void {
  const defs = layout.peek().data.filter((d) => names.includes(d.name));
  if (!defs.length) return;
  if (!quiet) {
    for (const d of defs) setData(d.name, { ...dataResults.peek()[d.name], state: "running" });
    markRunning(defs.map((d) => d.name));
  }
  const mine = dataEpoch;
  // 同じデータを読み直し始めたら、前の読み込みの答えは捨てる（後から届いた古い答えで上書きしない）
  const turn = new Map(defs.map((d) => [d.name, (loadTurn.get(d.name) ?? 0) + 1]));
  for (const [n, t] of turn) loadTurn.set(n, t);
  const stale = (name: string) => mine !== dataEpoch || loadTurn.get(name) !== turn.get(name);
  void (async () => {
    for (const d of defs) {
      if (stale(d.name)) continue;
      let r: DataResult;
      const want = wantFor(d);
      const asked = () => {
        if (want) loads.set(d.name, want);
        else loads.delete(d.name);
      };
      try {
        if (!d.text.trim()) throw new Error("問いなし");
        const own = Object.fromEntries(parameters(d.text).map((n) => [n, values.peek()[n] ?? ""]));
        let seen = "";
        const a = await sql.query(d.lang, d.text, own, { force, cancelled: () => stale(d.name), shape: wantsShapeFor("data", d.text), stamps: (x) => { seen = x; }, ...(want ? { want } : {}), now: dataFollows(d) ? clockAt() : null });
        if (stale(d.name)) continue;
        stamps.set(d.name, seen);
        asked();
        const problems: string[] = [];
        store.load(d.name, withCalc(a, d.calc, problems), a.time);
        // 地域の ID・地名だけのデータが届いた: 範囲で絞るのに地域の形が要る
        if (aoi.peek()?.box && store.needsAreas()) syncAoi();
        r = { state: "done", rows: a.rows.length, columns: store.columns(d.name), cut: a.cut, ...(problems.length ? { problems } : {}), ...(a.span ? { span: a.span } : {}), used: a.used, over: a.over };
        if (problems.length) status(`データ「${d.name}」: ${problems.join("。")}`, "warn");
      } catch (e) {
        if (stale(d.name)) continue;
        // 読み直す間隔で読めなかった: 前のデータのまま（次の間隔でまた）
        if (quiet && dataResults.peek()[d.name]?.state === "done") continue;
        r = e instanceof sql.ManyReads ? { state: "many", requests: e.requests, error: e.message } : { state: "error", error: (e as Error).message };
        asked();
        // 「すべて読む」で読めなかった（上限を超えたなど）: 直近だけに戻して読み直す（下の relink で）
        if (r.state === "error" && wholeData.delete(d.name)) status(`データ「${d.name}」: すべては読めない（${r.error}）。直近だけに戻した`, "warn", true);
      }
      setData(d.name, r);
      // 足したばかりのデータは、読めたら MIKAGE の表の決まった組でほかのデータとつなぐ
      if (fresh.delete(d.name) && r.state === "done") autoLink([d.name]);
      // 組織で絞る条件はデータの列（日時・対象物）を見る
      refreshTrees();
      relink(undefined, quiet);
    }
    lastRun.value = Date.now();
  })();
}

/** データを使うパネルを「実行中」に（答えは残したまま）。 */
function markRunning(names: string[]): void {
  const set = new Set(names);
  const next = { ...results.peek() };
  for (const p of withLayers(layout.peek().panels)) if (p.data && set.has(p.data)) next[p.id] = { ...next[p.id], state: "running" };
  results.value = next;
}

/** データ n の列（つなぐ列の分類のつなぎ方を決める）。 */
const columnsOf = (n: string): string[] => store.columns(n);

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
// 動静表・個体のカードも期間で絞らずに読む（期間の前の記録で消失・不在を決める。ますとカードは期間の中だけ）。
// カレンダーも絞らない（月を出しているのに「7 日」で欠けないように。見ている期間で上の欄の期間を決める側）
const periodFor = (p: Panel) => (ignoresPeriod(p) ? noPeriod : (n: string) => periodOf(n));
const periodOf = (n: string, v?: string) => periodConds(n, v);

/** データをそのまま出す問い（SELECT * FROM データ。列で並べるだけのものも）。 */
const NAME = String.raw`(?:"[^"]+"|[^\s"(),;]+)`;
const WHOLE = new RegExp(String.raw`^\s*SELECT\s+\*\s+FROM\s+${NAME}(?:\s+ORDER\s+BY\s+${NAME}(?:\s+(?:ASC|DESC))?)?\s*$`, "i");
/** データのパネルの全体の答え（期間の中の全部。覚えていればそれ）。 */
function fullAnswer(p: Panel, vals: Record<string, string>): sql.Answer {
  const periodConds = periodFor(p);
  const span = JSON.stringify(store.names().map((n) => periodConds(n)));
  const text = panelText(p);
  const sig = `${store.version}|${text}|${JSON.stringify(vals)}|${span}|${usesAoi(text) ? aoiVersion() : ""}|${clockOf(p) ?? ""}`;
  const had = full.get(p.id);
  if (had?.sig === sig) return had.answer;
  // データをそのまま出すパネル（AI 結果・地図など）が並ぶとき、同じ行をパネルの数だけ持たない（時刻で変わる式のない問いだけ）
  const same = WHOLE.test(text) ? [...full.values()].find((x) => x.sig === sig)?.answer : undefined;
  const t = same ?? store.run(text, vals, periodConds);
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

/** パネル p のデータを絞る条件: ほかのパネルの選択（except のパネルのものは除く）と、範囲（地図の見えている範囲・条件「地域」の「位置」）。 */
function pickedConds(p: Panel, except: string | null, base: (n: string) => string[]): (n: string) => string[] {
  const sels = selections.peek().filter((x) => !x.zone);
  const zones = selections.peek().filter((x) => x.zone && x.panel !== except).map((x) => x.panel);
  const links = layout.peek().links;
  const table = (n: string) => store.table(n);
  const conds = (n: string, from: Selection[], always: (n: string) => string[]) => condsFor(n, from, links, except, table, new Set([n]), always, columnsOf);
  // 範囲を決めている地図とそのレイヤーは、範囲では絞らない（動かした先の記録も見えるように）
  const a = aoi.peek();
  const seen = a && !ofPanel(p.id, a.panel);
  if (!seen && !zones.length) return (n) => conds(n, sels, base);
  const own = (n: string) => [...(seen ? [store.aoiCond(n)] : []), ...zones.map((z) => store.zoneCond(n, z))].filter(Boolean);
  return (n) => {
    // つないだ相手の選択は、相手の範囲の中の記録で
    const out = conds(n, sels, (x) => [...base(x), ...own(x)]);
    if (own(n).length) return [...out, ...own(n)];
    // 位置のないデータ: つなぐ列で一番近い、位置のあるデータの範囲の中の記録につながるもの
    const near = nearestLinked(n, links, (x) => store.has(x) && own(x).length > 0);
    return near ? [...out, ...conds(n, [{ panel: "", data: near, dims: [], tuples: [], where: own(near).join(" AND "), label: "" }], base)] : out;
  };
}

/** 「絞り込む」のパネル p の値を絞っている条件（期間のほか。増減の要因が、パネルの値と同じ記録を数える）。 */
export function linkConds(p: Panel): (n: string) => string[] {
  if (p.link !== "filter") return () => [];
  const within = selections.peek().find((x) => x.panel === p.id)?.within;
  const conds = pickedConds(p, p.id, periodFor(p));
  return (n) => [...conds(n), ...(within && n === p.data ? [within] : [])];
}

/** データのパネルの今の答え（ほかの選択で絞る・強調する）。 */
const linkedResult = (p: Panel): PanelResult => asOf(clockOf(p), () => linkedNow(p));
function linkedNow(p: Panel): PanelResult {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d) return { state: "error", error: `データ「${p.data}」なし（「データ…」で追加）` };
  const dr = dataResults.peek()[p.data];
  if (!dr || dr.state === "running") return { ...results.peek()[p.id], state: "running" };
  if (dr.state !== "done") return { state: "error", error: `データ「${p.data}」: ${dr.error ?? "読み込みに失敗"}` };
  const vals = Object.fromEntries(parameters(p.text).map((n) => [n, values.peek()[n] ?? ""]));
  try {
    const all = fullAnswer(p, vals);
    const dims = p.kind === "cross" && p.cross ? crossDims(p.cross) : dimsOf(all.columns, store.columns(p.data), d.key);
    const own = selections.peek().find((x) => x.panel === p.id);
    const text = panelText(p);
    // このパネルの問いが読むデータだけ（読まないデータの条件まで数えると、つながりのないパネルにも「絞り込み中」が付く）
    const names = referenced(text, store.names());
    const ownMarks = (a: sql.Answer) => marksOf(a, own);
    const periodConds = periodFor(p);
    // 選択と地図の範囲の条件（期間はいつもの条件として前に。全体 = 期間の中の全部）
    const picked = (except: string | null) => pickedConds(p, except, periodConds);
    const withPeriod = (c: (n: string) => string[]) => (n: string) => [...periodConds(n), ...c(n)];
    // 前の期間と比べる（同じ絞り込みで、期間だけずらして）
    const prevOf = (c: (n: string) => string[]): PanelResult["prev"] => {
      const how = compareOf(p);
      if (!how) return undefined;
      const span = period.peek();
      const range = periodRange(span);
      const back = span && span !== "all" ? compareRange(range, how) : null;
      const shift = back ? shiftOf(range, how) : null;
      if (!back || !shift) return { how, why: "比べるには期間を選択（上の欄の期間）" };
      const v = `${back[0]}~${back[1]}`;
      const t = store.run(text, vals, (n) => [...periodOf(n, v), ...c(n)]);
      return { how, range: back, shift, answer: { ...t, at: Date.now() } };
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

/**
 * データのパネルを問い直す（ページの中の SQLite だけ。ids なしはデータのパネルすべて）。
 * keepAt: 読み直す間隔で読み直したとき（「いつの答え」を前のままにして、地図を寄せ直さない）。
 */
export function relink(ids?: string[], keepAt = false): void {
  // 期間を広げたなどで、読んだ範囲では足りないデータは読み直す（読めたらここへ戻る）
  const short = lacking();
  if (short.length) loadData(short);
  // 条件「地域」の「位置」: 関心地域を読んでから絞る（読めたら onAoi で問い直す）
  const zoneWait = syncZones();
  const want = ids ? new Set(ids) : null;
  const next = { ...results.peek() };
  const waiting: string[] = [];
  for (const p of withLayers(layout.peek().panels)) {
    if (!p.data || (want && !want.has(p.id))) continue;
    if (!p.text.trim()) {
      delete next[p.id];
      continue;
    }
    const was = next[p.id];
    // IN_AOI: 関心地域を読んでから
    if (zoneWait && p.link !== "none") {
      next[p.id] = { ...was, state: "running" };
      continue;
    }
    if (aoiWaits(p.text, values.peek())) {
      waiting.push(p.id);
      next[p.id] = { ...was, state: "running" };
      continue;
    }
    const misses = cloudMisses();
    const r = linkedResult(p);
    // 雲量の予報を読んでいる: 前の答えのまま待つ（読めたら cloudsRead で計算し直す）
    if (cloudMisses() !== misses && r.state === "done") {
      next[p.id] = { ...(was?.answer ? was : r), state: "running" };
      continue;
    }
    if (keepAt && was?.answer && r.answer) {
      r.answer.at = was.answer.at;
      if (r.base && was.base) r.base.at = was.base.at;
      else if (r.base) r.base.at = was.answer.at;
    }
    next[p.id] = r;
  }
  results.value = next;
  if (waiting.length) void aoiReady(waiting.map((id) => panelById(id)!.text).join("\n"), values.peek()).then(() => relink(waiting, keepAt));
}

/** パネルで行を選ぶ（add: Ctrl・Shift で足す・外す。行なしで解除）。 */
export function selectRows(p: Panel, rows: number[], add = false, range = false): void {
  const r = results.peek()[p.id];
  const a = r?.answer;
  const dims = r?.dims ?? [];
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!a || !d) return;
  if (rows.length && !dims.length) {
    status("この結果では選択不可（データと同じ名前の列なし）", "warn");
    return;
  }
  selectTuples(p, dims, tuplesOf(a.columns, a.rows, rows, dims), add, range);
}

/** 値の組で選ぶ（dims: 答えの列。分けて並べたグラフの 1 つの名前のように、行を見分ける列の一部だけでも）。 */
export function selectTuples(p: Panel, dims: string[], given: Selection["tuples"], add = false, range = false): void {
  const idKey = layout.peek().data.find((x) => x.name === p.data)?.key ?? "";
  const others = selections.peek().filter((x) => x.panel !== p.id);
  // 別の列で選んだものには足せない（選び直す）
  const own = selections.peek().find((x) => x.panel === p.id && x.dims.join("\u0001") === dims.join("\u0001"));
  let tuples = given;
  // もう選んでいるものをもう一度押したら外す。何行かをまとめた棒・行も同じ（範囲・地図の囲みは 1 件のときだけ。何件もなら足す・選び直すだけ）
  if (own) {
    const key = (t: unknown[]) => JSON.stringify(t, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    const had = new Set(own.tuples.map(key));
    const clicked = new Set(tuples.map(key));
    const again = clicked.size > 0 && (clicked.size === 1 || (!range && !MAPS.has(p.kind))) && [...clicked].every((k) => had.has(k));
    if (add) tuples = again ? own.tuples.filter((t) => !clicked.has(key(t))) : [...own.tuples, ...tuples.filter((t) => !had.has(key(t)))];
    else if (!add && again && clicked.size === had.size) tuples = [];
  }
  const sel: Selection | null = tuples.length
    ? { panel: p.id, data: p.data, dims, tuples, where: whereFor(p, dims, tuples), label: wordsFor(p, dims, tuples, idKey, range && !(add && own)) }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/** 行を選び、選択の言葉を label に（動静表・個体のカード: 「しらせ 2026-12-17」。足すときは件数の言葉のまま）。 */
export function selectRowsAs(p: Panel, rows: number[], label: string, add = false): void {
  selectRows(p, rows, add);
  if (add) return;
  const own = selections.peek().find((x) => x.panel === p.id);
  if (own && label) selections.value = selections.peek().map((x) => (x === own ? { ...x, label } : x));
}

/**
 * 部品から行を選ぶ（データの列 column の値 keys。撮像依頼の有効・無効のカード。add: Ctrl で足す・外す。keys なし・同じ 1 つを
 * もう一度で解除）。label は 1 つのときの上の欄の言葉（依頼の名前）。
 */
export function selectKeys(p: Panel, column: string, keys: string[], label = "", add = false): void {
  const own = selections.peek().find((x) => x.panel === p.id);
  const others = selections.peek().filter((x) => x.panel !== p.id);
  const had = own && own.dims.length === 1 && own.dims[0] === column && !own.not ? own.tuples.map((t) => String(t[0])) : [];
  let list = keys;
  if (add && had.length) list = keys.length === 1 && had.includes(keys[0]) ? had.filter((k) => k !== keys[0]) : [...had, ...keys.filter((k) => !had.includes(k))];
  else if (!add && had.length === 1 && keys.length === 1 && had[0] === keys[0]) list = [];
  const tuples = list.map((k) => [k]);
  const sel: Selection | null = tuples.length && p.data && column
    ? { panel: p.id, data: p.data, dims: [column], tuples, where: whereOf([column], tuples), label: list.length === 1 && label && !add ? label : labelOf([column], tuples, column) }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/**
 * パネルの選択をその値にする（同じ値を選び直しても外さない。空なら外す）。`p.data` のデータの `column` で絞る
 * （表示の部品「MIKAGE と連動」: QGIS で選んだもの。パネルのデータでないデータも p に入れて渡す）。
 */
export function selectExactly(p: Panel, column: string, keys: string[], label = ""): void {
  const others = selections.peek().filter((x) => x.panel !== p.id);
  const tuples = [...new Set(keys)].map((k) => [k]);
  const sel: Selection | null = tuples.length && p.data && column
    ? { panel: p.id, data: p.data, dims: [column], tuples, where: whereOf([column], tuples), label: label || labelOf([column], tuples, column) }
    : null;
  selections.value = sel ? [...others, sel] : others;
  relink();
}

/** パネルの今の答えの行を見分ける値の組の、データのまとめ方（日ごと・月ごとのグラフ）。 */
const binsOf = (p: Panel) => { const bin = binOf(p.build); return bin !== "" && p.build!.group ? { [p.build!.group]: bin } : {}; };

/** 選んだ行の値 → データの条件と、選択の言葉（クロス集計表は、ますの段に合わせて）。 */
const whereFor = (p: Panel, dims: string[], tuples: Selection["tuples"]) => (p.kind === "cross" && p.cross ? crossWhere(p.cross, tuples) : whereOf(dims, tuples, binsOf(p)));
const wordsFor = (p: Panel, dims: string[], tuples: Selection["tuples"], key: string, range = false) => (p.kind === "cross" && p.cross ? crossLabel(p.cross, tuples) : labelOf(dims, tuples, key, range));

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
  const sel: Selection = { panel: p.id, data: p.data, dims, tuples, where: notWhere(whereFor(p, dims, tuples)), label: `除く: ${wordsFor(p, dims, tuples, d.key)}`, not: true };
  selections.value = [...selections.peek().filter((x) => x.panel !== p.id), sel];
  relink();
}

/** ほかのパネルの選択への反応を変える（見ているときは保存しない一時の変更）。 */
export function setLink(id: string, link: LinkMode): void {
  const l = layout.peek();
  const [host, layer] = id.split(LAYER_SEP);
  const panels = l.panels.map((p) => (p.id === id ? { ...p, link }
    : layer && p.id === host ? { ...p, layers: (p.layers ?? []).map((x) => (x.id === layer ? { ...x, link } : x)) } : p));
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
  relink([id]);
}

/** ページの時刻への連動を付ける・外す（地図に重ねたレイヤーも。見ているときは保存しない一時の変更）。問い直すのは clock-state.ts。 */
export function setClock(id: string, on: boolean): void {
  const l = layout.peek();
  const p = panelById(id);
  if (!p) return;
  const clock = clockValue(p, on);
  const put = <T extends { clock?: boolean }>(x: T): T => { const { clock: _was, ...rest } = x; return (clock === undefined ? rest : { ...rest, clock }) as T; };
  const [host, layer] = id.split(LAYER_SEP);
  const panels = l.panels.map((x) => (x.id === id ? put(x) : layer && x.id === host ? { ...x, layers: (x.layers ?? []).map((y) => (y.id === layer ? put(y) : y)) } : x));
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
}

/** 選んだ行の日時へページの時刻を動かすか（column は日時の列。"" は動かさない。見ているときは保存しない一時の変更）。 */
export function setClockFrom(id: string, column: string): void {
  const l = layout.peek();
  const panels = l.panels.map((x) => {
    if (x.id !== id) return x;
    const { clockFrom: _was, ...rest } = x;
    return column ? { ...rest, clockFrom: column } : rest;
  });
  if (editing.peek()) change({ ...l, panels });
  else layout.value = { ...l, panels };
}

/** ページの時刻の欄を出す・出さない（見ているときは保存しない一時の変更）。 */
export function setClockBar(on: boolean): void {
  const { clockBar: _was, ...rest } = layout.peek();
  const next: Layout = on ? { ...rest, clockBar: true } : rest;
  if (editing.peek()) change(next);
  else layout.value = next;
}

/** クロス集計表の見せ方（値・行の % …）を変える（見ているときは保存しない一時の変更）。 */
export function setCrossShow(id: string, show: CrossShow): void {
  const l = layout.peek();
  const next = { ...l, panels: l.panels.map((p) => (p.id === id && p.cross ? { ...p, cross: { ...p.cross, show } } : p)) };
  if (editing.peek()) change(next);
  else layout.value = next;
  relink([id]);
}

/** 選択を外す（panel なしはすべて。地図の範囲の絞り込みも）。 */
export function clearSelection(panel?: string): void {
  if (!panel && aoiSet.peek()) {
    selections.value = [];
    setAoi(null);
    return;
  }
  if (!selections.peek().length) return;
  selections.value = panel ? selections.peek().filter((x) => x.panel !== panel) : [];
  relink();
}

// ---- 地図の見えている範囲（AOI）で絞る ------------------------------------------------------------------

/** 「はじめから表示範囲で絞り込む」の地図（何枚もあれば先のもの）。 */
function initialAoi(l: Layout): { panel: string; box: Box | null } | null {
  const p = l.panels.find((x) => x.kind === "map" && x.mapOpts?.extent);
  return p ? { panel: p.id, box: null } : null;
}

/** 地図の範囲の絞り込みを付ける（1 枚だけ: 前の地図のものは外れる）・外す（null）。範囲は地図のパネルが moveAoi で知らせる。 */
export function setAoi(panel: string | null): void {
  if ((aoiSet.peek()?.panel ?? null) === panel) return;
  window.clearTimeout(aoiTimer);
  aoiSet.value = panel ? { panel, box: null } : null;
  syncAoi();
  relink();
}

let aoiTimer = 0;
/** 地図を動かし終えてから問い直すまで（ホイールの続けての拡大・縮小で何度も問い直さない。ミリ秒）。 */
const AOI_WAIT = 150;

/** 地図のパネルから: 見えている範囲が変わった。 */
export function moveAoi(panel: string, box: Box): void {
  const a = aoiSet.peek();
  if (!a || a.panel !== panel || (a.box && a.box.every((v, i) => v === box[i]))) return;
  const first = !a.box;
  aoiSet.value = { panel, box };
  window.clearTimeout(aoiTimer);
  aoiTimer = window.setTimeout(() => {
    // 入る記録が変わらなければ問い直さない。範囲を決めている地図は描き直さない
    if (syncAoi() || first) relink(withLayers(layout.peek().panels).filter((p) => p.data && p.link !== "none" && !ofPanel(p.id, panel)).map((p) => p.id));
  }, first ? 0 : AOI_WAIT);
}

let areaWkts: { of: AreaShapes; get: AreaWkt } | null = null;
/** 地域の形を WKT で引く（地域の ID・地名だけのデータの位置）。 */
function areaWkt(): AreaWkt | null {
  const of = areaShapes.peek();
  if (!of) return null;
  if (areaWkts?.of !== of) {
    const wkt = new WKT();
    const kept = new Map<string, string>();
    areaWkts = { of, get: (key) => {
      const g = of.get(key);
      if (!g) return null;
      let t = kept.get(key);
      if (t === undefined) kept.set(key, (t = wkt.writeGeometry(g, { dataProjection: "EPSG:4326", featureProjection: "EPSG:3857" })));
      return t;
    } };
  }
  return areaWkts.get;
}

/** 置き場に渡した「位置」の条件（パネルの id → 渡したときの並び・km・関心地域の版）。 */
const zoneSigs = new Map<string, string>();
/** 条件「地域」の「位置」を置き場に渡す（変わったものだけ調べ直す）。関心地域を読むのを待つなら true。 */
function syncZones(): boolean {
  const sels = selections.peek().filter((x) => x.zone);
  if (sels.some((x) => listWaits(x.zone!.list))) {
    void listReady();
    return true;
  }
  if (sels.length) needAreas();
  for (const id of [...zoneSigs.keys()]) if (!sels.some((x) => x.panel === id)) {
    zoneSigs.delete(id);
    store.setZone(id, null);
  }
  for (const x of sels) {
    const sig = `${dataEpoch}|${aoiVersion()}|${JSON.stringify(x.zone)}`;
    if (zoneSigs.get(x.panel) === sig) continue;
    zoneSigs.set(x.panel, sig);
    store.setZone(x.panel, x.zone!, areaWkt());
  }
  return false;
}
// 関心地域を読んだ・読み直した: 「位置」の条件と、IN_AOI を使うデータのパネルを問い直す
onAoi(() => {
  if (!layout.peek().data.length) return;
  const uses = withLayers(layout.peek().panels).some((p) => p.data && usesAoi(panelText(p)));
  if (uses || selections.peek().some((x) => x.zone)) relink();
});

/** 地域の ID・地名だけで位置が決まるデータがあれば、地域の形を読む（読めたら渡し直して問い直す）。 */
function needAreas(): void {
  if (!areaShapes.peek() && store.needsAreas()) void loadAreas().then(() => { if (areaShapes.peek() && syncAoi()) relink(); });
}

/** 置き場に今の範囲を渡す（どれかのデータで入る記録が変わったら true）。 */
function syncAoi(): boolean {
  const box = aoi.peek()?.box;
  if (box) needAreas();
  return store.setAoi(box ? splitBox(box) : null, areaWkt());
}

// ---- MIKAGE の表を自動でつなぐ ------------------------------------------------------------------------

/** 足したばかりのデータ（読めたら、MIKAGE の表の決まった組でほかのデータと自動でつなぐ）。 */
const fresh = new Set<string>();

const HISTORY = "TBL_REQUEST_HISTORY";

/** データ「依頼の履歴」（画像 → 撮像依頼をたどる: 撮像した画像の画像 ID と依頼 ID だけ。期間では絞らない）。表がなければ null。 */
export function historyBridge(): DataDef | null {
  const r = resolver();
  if (!r.has(HISTORY)) return null;
  const req = quoteName(r.col(HISTORY, "requestId"));
  const img = quoteName(r.col(HISTORY, "imageId"));
  const text = `SELECT DISTINCT ${req} AS "REQ_ID", ${img} AS "IMAGE_ID"\nFROM ${quoteName(r.table(HISTORY))}\nWHERE ${img} IS NOT NULL AND ${img} <> ''`;
  return { name: "依頼の履歴", lang: "sql", text, key: "", time: "-" };
}

/**
 * MIKAGE の表の決まった組でつなぐ（names のデータを、読めたほかのデータと。link.ts の autoLinks）。画像の記録と撮像依頼が
 * つながらなければ、依頼の履歴を足して画像 ID でたどる。つないだものは下の欄で知らせる（「データ…」で外せる）。
 */
function autoLink(names: string[]): void {
  const l = layout.peek();
  const loaded = l.data.filter((d) => store.has(d.name)).map((d) => ({ name: d.name, columns: store.columns(d.name) }));
  const plan = autoLinks(loaded, l.links, names.filter((n) => store.has(n)));
  let bridge: DataDef | null = null;
  if (plan.bridge && l.data.length < MAX_DATA) {
    const b = historyBridge();
    if (b && !l.data.some((d) => d.text === b.text)) {
      let name = b.name;
      for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${b.name}${n}`;
      bridge = { ...b, name };
    }
  }
  if (!plan.links.length && !bridge) return;
  const links = [...l.links, ...plan.links];
  if (bridge) setDataDefs([...l.data, bridge], links);
  else {
    change({ ...l, links });
    full.clear();
    loadSatNames();
    relink();
  }
  const words = plan.links.map((x) => `${x.from}・${x.to}（${x.fromColumn === x.toColumn ? x.fromColumn : `${x.fromColumn} ＝ ${x.toColumn}`}）`);
  if (bridge) words.push(`画像と撮像依頼は「${bridge.name}」でたどる`);
  status(`つなぐ列を自動で追加: ${words.join("、")}（「データ…」で変更）`);
}

/** データとつなぐ列を変える（変えたデータは読み直す。renames: 名前を変えたデータ 前 → 後。そのデータのパネルも付け替える）。 */
export function setDataDefs(data: DataDef[], links: DataLink[], renames: Record<string, string> = {}): void {
  const before = layout.peek().data.map((d) => (renames[d.name] ? { ...d, name: renames[d.name] } : d));
  // 足したデータ（読めたら自動でつなぐ）
  for (const d of data) if (!before.some((b) => b.name === d.name)) fresh.add(d.name);
  for (const [from, to] of Object.entries(renames)) {
    if (from === to) continue;
    // 置き場は前の名前のまま: 落として、新しい名前で読み直す
    if (store.has(from)) store.drop(from);
    setData(from, null);
  }
  const names = new Set(data.map((d) => d.name));
  const panels = layout.peek().panels.map((p) => {
    const to = renames[p.data];
    // 地図に重ねたレイヤーのデータも付け替える
    const layers = p.layers?.some((l) => renames[l.data] && renames[l.data] !== l.data)
      ? { layers: p.layers.map((l) => (renames[l.data] && renames[l.data] !== l.data ? { ...l, data: renames[l.data] } : l)) } : {};
    if (!to || to === p.data) return { ...p, ...layers };
    return { ...p, ...layers, data: to, text: p.build ? buildSql(p.kind, to, p.build) : p.cross ? builtPanel({ ...p, data: to }).text : p.text };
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
  for (const d of changed) wholeData.delete(d.name);
  if (changed.length) loadData(changed.map((d) => d.name));
  loadSatNames();
  relink();
}

/** 「データとして追加」: SQL の結果の問いを、開いているもの・自分のもの・新しいもののデータに足す。 */
export async function addDataTo(target: string, d: DataDef): Promise<void> {
  const unique = (taken: DataDef[]) => {
    let name = d.name, n = 2;
    while (taken.some((x) => x.name === name)) name = `${d.name}${n++}`;
    return { ...d, name };
  };
  if (target === "") {
    adding.value = null;
    views.show("dashboard");
    create([], [d]);
    loadData([d.name]);
    dataOpen.value = true;
    return;
  }
  const it = item.peek();
  if (it && homeId(it) === target && editing.peek()) {
    adding.value = null;
    views.show("dashboard");
    const x = unique(layout.peek().data);
    setDataDefs([...layout.peek().data, x], layout.peek().links);
    return;
  }
  await addSaved(target, (l) => {
    const x = unique(l.data);
    l.data = [...l.data, x];
    return `データ「${x.name}」`;
  });
}

/** 開いていないダッシュボードに足して保存し、開く（窓は通ってから閉じる）。put は足したものの名前を返す。 */
async function addSaved(target: string, put: (l: Layout) => string): Promise<void> {
  await alone("add", async () => {
    try {
      // 読んでから保存するまでにほかの人が保存したら、新しい版を読んでそこに足す
      const save = async (tries: number): Promise<{ item: DashItem; note: string; what: string }> => {
        const now = await api.one(target);
        // 承認してから公開するものは、確認用に足す（公開中は変わらない）
        const got = !viaDraft(now) ? now : now.draft ? await api.one(now.draft.id) : newDraft(now);
        const l = got.layout ?? newLayout();
        const what = put(l);
        try {
          return { ...(await api.save({ id: got.id, revision: got.revision, ...versionOf(got), layout: layoutValue(l), changes: `${what}を追加` })), what };
        } catch (e) {
          if (refusedBy(e) === "newer" && tries > 1) return save(tries - 1);
          throw e;
        }
      };
      const { item: saved, note, what } = await save(3);
      said(`${called(saved)}に${what}を追加`, note);
      adding.value = null;
      views.show("dashboard");
      await open(saved.id, values.peek());
    } catch (e) {
      status(`追加に失敗: ${(e as Error).message}`, "bad", true);
    }
  });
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
/** 同じく、人が書いた問い（IN_AOI の関心地域を読んでから）。 */
export async function tryHere(text: string): Promise<sql.Answer> {
  await aoiReady(text, values.peek());
  return tryLocal(text);
}

/** 画面にないパネルを試しに問う（合わせて保存の窓で、それぞれのものを見せる。データは今読んであるもの。読み込みが多ければ投げる）。 */
export async function tryPanel(p: Panel, metrics: Metric[] = []): Promise<sql.Answer> {
  const text = p.lang === "sql" ? expandMetrics(p.text, metricsFor(metrics, p.data)) : p.text;
  const a = p.data ? await tryHere(text) : await sql.query(p.lang, text, values.peek(), { want: directWant() });
  const t = p.script.trim() ? await script.transform(p.script, a.columns, a.rows).catch(() => null) : null;
  return t ? { ...a, ...t, cut: a.cut || t.cut } : a;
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
  lookPanel.value = "";
  softKey = "";
  undoStack.length = 0;
  redoStack.length = 0;
  holding = false;
  syncUndo();
}

function remember(): void {
  softKey = "";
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

/** 右の欄のつまみ・色の窓のように続けて変わるもの: 同じ所を続けて変えている間は 1 つの変更に。 */
let softKey = "";
let softAt = 0;
const SOFT_MS = 1200;
function soft(key: string, next: Layout): void {
  const now = Date.now();
  if (editing.peek() && !holding && !(softKey === key && now - softAt < SOFT_MS)) remember();
  softKey = key;
  softAt = now;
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

/** 構成をまとめて入れ替える（1 つの変更として覚える。足した・変わったデータとパネルを読む）。 */
export function putLayout(next: Layout): void {
  const had = layout.peek();
  if (next === had) return;
  if (editing.peek() && !holding) remember();
  // 足したデータ（読めたら自動でつなぐ）
  for (const d of next.data) if (!had.data.some((x) => x.name === d.name)) fresh.add(d.name);
  swap(next);
}

/** 覚えた構成に入れ替える（変わったデータは読み直し、変わったパネルは問い直す）。 */
function swap(given: Layout): void {
  const before = layout.peek();
  // 覚えたときのあとで共通の指標の定義が変わっていても、今の定義で
  const to = latest(given);
  layout.value = to;
  dirty.value = true;
  values.value = Object.fromEntries(paramsOf(to.panels, to.params).map((x) => [x.name, values.peek()[x.name] ?? x.value]));
  for (const d of before.data) {
    if (to.data.some((x) => x.name === d.name)) continue;
    store.drop(d.name);
    setData(d.name, null);
  }
  const was = withLayers(before.panels);
  const all = withLayers(to.panels);
  for (const p of was) if (!all.some((x) => x.id === p.id)) {
    setResult(p.id, null);
    setKept(p.id, null);
  }
  if (maximized.peek() && !to.panels.some((x) => x.id === maximized.peek())) maximized.value = null;
  selections.value = selections.peek().filter((x) => all.some((p) => p.id === x.panel && p.data === x.data));
  full.clear();
  // 天気アイコンの段が変わったら、使うデータと自分の問いのパネルも
  const resky = JSON.stringify(before.sky) !== JSON.stringify(to.sky);
  const reload = to.data.filter((d) => { const b = before.data.find((x) => x.name === d.name); return !b || b.text !== d.text || b.lang !== d.lang || b.time !== d.time || !same(b.calc ?? [], d.calc ?? []) || (resky && usesSky(d.text)); }).map((d) => d.name);
  if (reload.length) loadData(reload);
  const drawn = new Set(resky ? using(to, usesSky).map((p) => p.id) : []);
  // 指標が変わったら、データから作らないパネル（自分の問い）も（ほかは relink が作り直す）
  if (JSON.stringify(before.metrics) !== JSON.stringify(to.metrics)) for (const p of all) if (!p.data && p.text.includes("指標")) drawn.add(p.id);
  const changed = all.filter((p) => {
    if (drawn.has(p.id)) return true;
    const b = was.find((x) => x.id === p.id);
    return !b || b.text !== p.text || b.lang !== p.lang || b.script !== p.script || b.kind !== p.kind || b.data !== p.data || (b.tick ?? 0) !== (p.tick ?? 0);
  });
  if (changed.length) schedule(changed.map((p) => p.id));
  relink();
}

/** 開いているダッシュボードを、読み直した共通の指標の定義に（人の変更ではないので、未保存・元に戻すには数えない）。 */
export function takeDefs(): void {
  if (locked.peek()) return;
  if (stored?.layout) stored.layout = latest(stored.layout);
  const to = latest(layout.peek());
  if (to === layout.peek()) return;
  const was = dirty.peek();
  swap(to);
  dirty.value = was;
}

export function undo(): void {
  if (!editing.peek() || locked.peek() || !undoStack.length) return;
  softKey = "";
  redoStack.push(layout.peek());
  swap(undoStack.pop()!);
  syncUndo();
}

export function redo(): void {
  if (!editing.peek() || locked.peek() || !redoStack.length) return;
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

/** 編集を始める。承認してから公開するものは、確認用を（あれば続きから、なければ公開中の写しから。保存するまで表にない）。 */
export async function startEdit(): Promise<void> {
  if (!canEdit.peek() || editing.peek()) return;
  const it = item.peek()!;
  if (it.id && viaDraft(it)) {
    if (it.draft) {
      if (!(await openSame(it.draft.id)) || !canEdit.peek()) return;
    } else {
      stored = newDraft(stored!);
      item.value = newDraft(it);
      syncHash();
    }
  }
  clearHistory();
  editing.value = true;
}

export async function cancelEdit(): Promise<void> {
  if (dirty.peek() && !(await sure("編集をやめる", "保存していない変更あり。破棄して編集前に戻す", DISCARD, true))) return;
  // まだ保存していない確認用: 公開中に戻る
  if (stored?.draftOf && !stored.revision) stored = backToPublished(stored);
  const it = stored;
  if (!it || (!it.id && !practice.peek())) return close(true);
  const before = layout.peek().data;
  batch(() => {
    item.value = it;
    layout.value = it.layout ?? newLayout();
    editing.value = false;
    dirty.value = false;
  });
  clearHistory();
  syncHash();
  selections.value = selections.peek().filter((x) => withLayers(layout.peek().panels).some((p) => p.id === x.panel && p.data === x.data));
  full.clear();
  // データを変えていたら読み直す（変えていなければ置き場のまま）
  const now = layout.peek().data;
  const changed = now.filter((d) => { const b = before.find((x) => x.name === d.name); return !b || b.text !== d.text || b.lang !== d.lang; }).map((d) => d.name);
  for (const d of before) if (!now.some((x) => x.name === d.name)) store.drop(d.name);
  if (changed.length) loadData(changed);
  schedule(withLayers(layout.peek().panels).map((p) => p.id));
}

/** 動かす・大きさを変える。 */
export function place(id: string, box: { x: number; y: number; w: number; h: number }, from: Panel[] = layout.peek().panels): void {
  const before = layout.peek().panels.find((p) => p.id === id);
  if (before && before.x === box.x && before.y === box.y && before.w === box.w && before.h === box.h) return;
  change({ ...layout.peek(), panels: moveTo(from, id, box) });
}

const boxes = (ps: Panel[]) => ps.map((p) => `${p.id}:${p.x},${p.y},${p.w},${p.h}`).sort().join(" ");

/** 大きさを変える（決めた辺を動かし、接しているパネルの辺もいっしょに動かす。from は押したときの並び）。 */
export function resize(id: string, edges: Edges, from: Panel[] = layout.peek().panels): void {
  const next = resizeEdges(from, id, edges);
  if (boxes(next) !== boxes(layout.peek().panels)) change({ ...layout.peek(), panels: next });
}

/** 幅・高さを数で決める（右の欄。上に詰める）。 */
export function resizePanel(id: string, size: { w?: number; h?: number }): void {
  const next = compact(resizeBy(layout.peek().panels, id, size));
  if (boxes(next) !== boxes(layout.peek().panels)) soft(`size:${id}`, { ...layout.peek(), panels: next });
}

/** 画面全体の大きさ（横幅・段の高さ・パネルの間。undefined は標準）。 */
export function setBoardSize(patch: Partial<Record<keyof BoardSize, number | undefined>>): void {
  const { size: was, ...rest } = layout.peek();
  const size = boardSizeOf({ ...was, ...patch });
  if (JSON.stringify(size) === JSON.stringify(was)) return;
  soft(`board:${Object.keys(patch).join()}`, { ...rest, ...(size ? { size } : {}) });
}

const keysOf = (patch: object) => Object.keys(patch).sort().join();
/** 見た目を差し替えたパネル（なければ項目ごと消す）。 */
function looking(p: Panel, look: PanelLook | undefined): Panel {
  const { look: _was, ...rest } = p;
  return look ? { ...rest, look } : rest;
}

/** このパネルだけの見た目（undefined の項目は「全体と同じ」に戻す）。 */
export function setPanelLook(id: string, patch: { [K in keyof PanelLook]?: PanelLook[K] | undefined }): void {
  const l = layout.peek();
  const p = l.panels.find((x) => x.id === id);
  if (!p) return;
  const look = lookOf({ ...p.look, ...patch });
  if (JSON.stringify(look) === JSON.stringify(p.look)) return;
  soft(`look:${id}:${keysOf(patch)}`, { ...l, panels: l.panels.map((x) => (x.id === id ? looking(x, look) : x)) });
}

/** このパネルの見た目を標準（全体と同じ）に戻す。 */
export function clearPanelLook(id: string): void {
  const l = layout.peek();
  if (l.panels.find((x) => x.id === id)?.look) change({ ...l, panels: l.panels.map((x) => (x.id === id ? looking(x, undefined) : x)) });
}

/** ほかのパネル（上の欄・左の欄の条件を除く）にも、このパネルと同じ見た目を。 */
export function copyPanelLook(id: string): void {
  const l = layout.peek();
  const from = l.panels.find((x) => x.id === id);
  if (!from) return;
  change({ ...l, panels: l.panels.map((x) => (x.id === id || docked(x) ? x : looking(x, from.look && { ...from.look }))) });
}

function putBoardLook(key: string, look: BoardLook | undefined): void {
  const { look: was, ...rest } = layout.peek();
  if (JSON.stringify(look) === JSON.stringify(was)) return;
  soft(key, { ...rest, ...(look ? { look } : {}) });
}
/** 全体の見た目（undefined の項目は標準）。 */
export function setBoardLook(patch: { [K in keyof BoardLook]?: BoardLook[K] | undefined }): void {
  putBoardLook(`look:${keysOf(patch)}`, lookOf({ ...layout.peek().look, ...patch }, true));
}
/** 色のテンプレート（文字の大きさ・枠は残す）。 */
export const applyPreset = (id: string): void => putBoardLook(`preset:${id}`, withPreset(layout.peek().look, id));
/** 全体の大きさ・見た目を標準に戻す（パネルごとに決めたものは残す）。 */
export function clearBoardLook(): void {
  const { look, size, ...rest } = layout.peek();
  if (look || size) change(rest);
}

/** パネルを押した: 右の欄が開いていれば、そのパネルに切り替える。 */
export function chooseLook(id: string): void {
  if (!lookOpen.peek() || (lookPanel.peek() === id && lookTab.peek() === "panel")) return;
  lookPanel.value = id;
  lookTab.value = "panel";
}

/** 右の欄「大きさと見た目」を開く（パネルを渡せば、そのパネル）。 */
export function openLook(id = ""): void {
  lookTab.value = id || lookPanel.peek() ? "panel" : "board";
  if (id) lookPanel.value = id;
  lookOpen.value = true;
}

/** 新しいパネル（種類ごとのはじめの中身）。 */
export function blankPanel(kind: PanelKind): Panel {
  const [w, h] = DEFAULT_SIZE[kind];
  const at = freeSpot(layout.peek().panels, w, h);
  return {
    id: panelId(layout.peek().panels.map((p) => p.id)), kind, title: "", ...at, w, h, lang: "sql", text: "",
    chart: null, map: [], number: kind === "number" ? { value: "", reference: "", unit: "" } : null,
    body: "", script: "", pick: null, data: kind === "text" ? "" : layout.peek().data[0]?.name ?? "", link: defaultLink(kind),
    build: kind === "text" || kind === "selector" || kind === "cross" || !layout.peek().data.length ? null : { group: "", time: "", measure: "count", of: "", split: "" },
    ...(kind === "gauge" ? { gauge: newGauge() } : {}),
    ...(kind === "list" ? { list: newList() } : {}),
    ...(kind === "selector" ? { selector: newSelector(), dock: "" as const } : {}),
    ...(kind === "goal" ? { goal: newGoal() } : {}),
    ...(kind === "calendar" ? { calendar: newCalendar() } : {}),
    ...(kind === "cross" ? { cross: newCross() } : {}),
    // 建物台帳があれば、はじめから建物を立てる
    ...(kind === "map3d" ? { map3d: sql.tables.peek().some((t) => t.kind === "TBL_BUILDING") ? { buildings: true } : {} } : {}),
  };
}

/** MIKAGE の条件のパネル（分類のツリー・衛星）。元は列の見当が付くデータ（なければ 1 つ目）、木なので縦長に。 */
export function blankTree(mode: TreeMode): Panel {
  const names: readonly string[] = {
    taxonomy: COLUMN_NAMES.taxonomy, satellite: COLUMN_NAMES.satellite, area: [...COLUMN_NAMES.areaId, ...COLUMN_NAMES.areaOid, ...COLUMN_NAMES.areaName, ...COLUMN_NAMES.shape],
    team: [...COLUMN_NAMES.team, ...COLUMN_NAMES.person], event: [...COLUMN_NAMES.record, ...COLUMN_NAMES.image, ...COLUMN_NAMES.request, ...COLUMN_NAMES.building],
    org: [...COLUMN_NAMES.org, ...COLUMN_NAMES.taxonomy],
  }[mode];
  // 組織は組織の列のあるデータを先に（なければ分類の列のあるデータ）
  const tiers = mode === "org" ? [COLUMN_NAMES.org, names] : [names];
  const data = tiers.map((n) => layout.peek().data.find((d) => guessColumn(store.columns(d.name), n))?.name).find(Boolean) ?? layout.peek().data[0]?.name ?? "";
  const p = blankPanel("selector");
  const [w, h] = [3, 6];
  const title = { taxonomy: "分類", satellite: "衛星", area: "地域", team: "チーム・人", event: "イベント", org: "組織" }[mode];
  return { ...p, ...freeSpot(layout.peek().panels, w, h), w, h, data, title, selector: treeSelector(mode, store.columns(data), {}, data ? timeColumnOf(data) : "") };
}

/** MIKAGE の観測記録の見方のパネル（動静表・個体・分類のカード）。元は観測記録らしいデータ（在不在の列があるもの。なければ 1 つ目）。 */
export function blankObs(kind: ObsKind): Panel {
  const data = obsData();
  const p = blankPanel(kind);
  const [w, h] = DEFAULT_SIZE[kind];
  const title = { presence: "動静表", card: "個体のカード", obsTrend: "活動の推移", obsUnusual: "いつもと違う動き", obsChange: "2 時期の変化", obsParts: "可動部" }[kind];
  return { ...p, ...freeSpot(layout.peek().panels, w, h), w, h, data, title, obs: {} };
}

/** 観測記録らしいデータ（在不在の列があるもの。なければ 1 つ目）。 */
const obsData = () => layout.peek().data.find((d) => isObsData(store.columns(d.name)))?.name ?? layout.peek().data[0]?.name ?? "";

/** MIKAGE の部品「観測記録の地図」: 観測記録のデータを地図に、MIKAGE と同じ印（向きと長さ・消失の白抜き）で。 */
export function blankObsMap(): Panel {
  const data = obsData();
  const p = blankPanel("map");
  return { ...p, data, title: "観測記録の地図", mapOpts: { ...(p.mapOpts ?? {}), popup: true, legend: true } };
}

/** 設定ファイルの表（テンプレート・MIKAGE の部品の表と列の名前）。 */
export const resolver = () => new Resolver(sql.tables.peek().map((t) => ({ name: t.name, kind: t.kind, roles: t.roles, columns: t.columns })));

/**
 * 表の列を確かめる（まだ読んでいない表は、レイヤーの情報だけ聞く）。テンプレート・MIKAGE の部品が、ない列（設定ファイルで役割を決めて
 * いない任意の列: 衛星のシステム名など）を問いに入れないよう、作る前に。聞けない表はそのまま（読むときに理由が出る）。
 */
export async function learnColumns(kinds: string[]): Promise<void> {
  const todo = sql.tables.peek().filter((t) => kinds.includes(t.kind) && !t.columns.length && t.url);
  if (!todo.length) return;
  status("表の列を確認中…");
  const client = browserClient();
  await Promise.all(todo.map(async (t) => {
    try {
      const info = await client.layer(t.url);
      if (!t.columns.length) t.columns = esriColumns(t, info.fields ?? []);
    } catch { /* 聞けない表 */ }
  }));
}

/**
 * MIKAGE の部品「衛星の位置」: 地図（今の位置・前後 15 分の軌跡）を足す。データ「衛星」（衛星カタログの TLE）がなければ足し、
 * 衛星の条件（ほかのデータの衛星の列）があれば、その列と衛星の名前をつなぐ（条件で地図も絞る）。
 */
export async function addSatellitePositions(): Promise<void> {
  await learnColumns(SATELLITE_TABLES);
  const r = resolver();
  if (!r.has("TBL_SATELLITE")) {
    status("設定ファイルに衛星カタログ（satelliteCatalogs）なし", "bad");
    return;
  }
  const l = layout.peek();
  const made = satelliteData(r);
  let name = l.data.find((d) => d.text === made.text)?.name;
  const data = [...l.data];
  if (!name) {
    name = made.name;
    for (let n = 2; data.some((d) => d.name === name); n++) name = `${made.name}${n}`;
    data.push({ ...made, name });
  }
  const links = [...l.links];
  for (const p of l.panels) {
    const s = p.kind === "selector" ? p.selector : undefined;
    if (!s || s.mode !== "satellite" || !p.data || p.data === name || !s.column) continue;
    if (links.some((x) => (x.from === p.data && x.to === name) || (x.from === name && x.to === p.data))) continue;
    links.push({ from: p.data, fromColumn: s.column, to: name, toColumn: "衛星" });
  }
  if (data.length !== l.data.length || links.length !== l.links.length) setDataDefs(data, links);
  const [w, h] = [8, 8];
  putPanel(satelliteMap(panelId(layout.peek().panels.map((p) => p.id)), name, [0, 0, w, h]));
  status("「衛星の位置」を追加（パネルの編集で変更）");
}

// ---- カレンダー（MIKAGE の表の予定） ---------------------------------------------------------------------

/** MIKAGE の表の予定をレイヤーにするとき、足したデータ（同じ問いのデータがあればそれを使う。MAX_DATA を超えるものは足さない）。 */
function presetData(made: PresetMade[], data: DataDef[]): (string | null)[] {
  return made.map((m) => {
    const had = data.find((d) => d.text === m.data.text);
    if (had) return had.name;
    if (data.length >= MAX_DATA) return null;
    let name = m.data.name;
    for (let n = 2; data.some((d) => d.name === name); n++) name = `${m.data.name}${n}`;
    data.push({ ...m.data, name });
    return name;
  });
}

/** MIKAGE の表の予定のレイヤー（データ name の記録。問いがデータの記録そのままなら text は ""）。 */
const presetLayer = (id: string, m: PresetMade, name: string, hidden = false): MapLayer => ({
  id, title: m.title, data: name, lang: "sql", text: m.text ? presetText(m, name) : "", map: [], link: "highlight", cal: m.cols, ...(hidden ? { hidden: true } : {}),
});

/**
 * 「パネルを追加 ▸ MIKAGE ▸ 予定のカレンダー」: 選んだ MIKAGE の表の予定を重ねたカレンダーを足す（1 つ目がパネルの問い、ほかは重ねるレイヤー）。
 * 表ごとのデータ（記録 1 件が 1 行）がなければ足す（予定を押すとその記録を選び、ほかのパネルを絞る・強調する）。
 */
export async function addCalendar(ids: string[]): Promise<void> {
  const want = CAL_PRESETS.filter((x) => ids.includes(x.id));
  await learnColumns(want.map((x) => x.table));
  const r = resolver();
  const found = want.flatMap((x) => { const m = presetOf(x.id, r); return m ? [[x.id, m] as const] : []; });
  if (!found.length) {
    status("設定ファイルに予定の表（イベント・撮像依頼・撮像予定・衛星の障害…）なし", "bad");
    return;
  }
  const l = layout.peek();
  const data = [...l.data];
  const names = presetData(found.map(([, m]) => m), data);
  const used = found.map(([id, m], i) => ({ id, m, name: names[i] })).filter((x): x is { id: string; m: PresetMade; name: string } => Boolean(x.name));
  const left = found.length - used.length;
  if (!used.length) {
    status(`データが ${MAX_DATA} 個まで（「データ…」で減らしてから）`, "bad");
    return;
  }
  if (data.length !== l.data.length) setDataDefs(data, l.links);
  const [first, ...rest] = used;
  const p = blankPanel("calendar");
  putPanel({
    ...p, title: "予定のカレンダー", data: first.name, lang: "sql", text: first.m.text ? presetText(first.m, first.name) : `SELECT * FROM ${quoteName(first.name)}`,
    build: first.m.text ? null : { group: "", time: "", measure: "count", of: "", split: "" }, link: "highlight",
    calendar: { ...newCalendar(), ...first.m.cols, name: first.m.title }, ...(rest.length ? { layers: rest.map((x) => presetLayer(x.id, x.m, x.name)) } : {}),
    note: `MIKAGE の表の予定（${used.map((x) => x.m.title).join("・")}）。予定を押すとその記録を選ぶ`,
  });
  status(`「予定のカレンダー」を追加${left ? `（データが ${MAX_DATA} 個までのため ${left} つ足せず）` : ""}（パネルの編集で変更）`, left ? "bad" : undefined);
}

/** パネルの編集の「MIKAGE の表から足す」: レイヤーを 1 つ（データがなければ足す）。足せなければ理由の文字。 */
export async function calendarPresetLayer(id: string, taken: string[]): Promise<MapLayer | string> {
  const x = CAL_PRESETS.find((c) => c.id === id);
  if (!x) return "不明な予定";
  await learnColumns([x.table]);
  const m = presetOf(id, resolver());
  if (!m) return `設定ファイルに「${x.label}」の表なし`;
  const l = layout.peek();
  const data = [...l.data];
  const [name] = presetData([m], data);
  if (!name) return `データが ${MAX_DATA} 個まで（「データ…」で減らしてから）`;
  if (data.length !== l.data.length) setDataDefs(data, l.links);
  let lid = id;
  for (let n = 2; taken.includes(lid); n++) lid = `${id}${n}`;
  return presetLayer(lid, m, name);
}

/** パネルを入れる（同じ id があれば置き換え、なければ空いているところに足す）。 */
export function putPanel(given: Panel): void {
  // データから項目と値を選んだパネルは、SQL・グラフをここで（テンプレート・言葉・式から入れたときも）
  const p = given.data && (given.build || given.cross) && !given.text.trim() ? builtPanel(given) : given;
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
  if ((p.kind === "selector" && p.selector && isTreeMode(p.selector.mode)) || OBS_KINDS.has(p.kind) || crossesTaxonomy(p)) loadMasters([p]);
  // 「はじめから表示範囲で絞り込む」を付けた・外したら、その場でも
  if (p.kind === "map" && Boolean(had?.mapOpts?.extent) !== Boolean(p.mapOpts?.extent)) {
    if (p.mapOpts?.extent) setAoi(p.id);
    else if (aoiSet.peek()?.panel === p.id) setAoi(null);
  }
  if (p.data) {
    full.delete(p.id);
    // 行・列を変えたクロス集計表の選択は、値の並びが合わないので外す
    const moved = had?.cross && p.cross && crossDims(had.cross).join("\u0001") !== crossDims(p.cross).join("\u0001");
    if (had?.data !== p.data || (had?.kind === "cross") !== (p.kind === "cross") || moved) selections.value = selections.peek().filter((x) => x.panel !== p.id);
    schedule([p.id]);
  } else if (!had || had.text !== p.text || had.lang !== p.lang || had.script !== p.script || had.kind !== p.kind || had.data || (had.tick ?? 0) !== (p.tick ?? 0)) schedule([p.id]);
  putLayers(had, p);
}

/** 3D マップの決め方を変える（パネルのメニューから。はじめの見え方・高さの強調・建物）。 */
export function setMap3d(id: string, patch: Partial<Map3dOpts>): void {
  const l = layout.peek();
  change({ ...l, panels: l.panels.map((p) => (p.id === id ? { ...p, map3d: map3dOf({ ...p.map3d, ...patch }) } : p)) });
}

/** 地図に重ねたレイヤーを変えた: 消したレイヤーの答え・選択を落とし、変えたレイヤーを問い直す。 */
function putLayers(had: Panel | undefined, p: Panel): void {
  const before = had ? withLayers([had]).slice(1) : [];
  const now = withLayers([p]).slice(1);
  const gone = before.filter((b) => !now.some((x) => x.id === b.id));
  for (const b of gone) {
    setResult(b.id, null);
    setKept(b.id, null);
  }
  const changed = now.filter((x) => {
    const b = before.find((y) => y.id === x.id);
    return !b || b.text !== x.text || b.lang !== x.lang || b.data !== x.data || (b.tick ?? 0) !== (x.tick ?? 0);
  });
  const dropped = new Set([...gone, ...changed.filter((x) => before.find((y) => y.id === x.id)?.data !== x.data)].map((x) => x.id));
  if (dropped.size && selections.peek().some((x) => dropped.has(x.panel))) selections.value = selections.peek().filter((x) => !dropped.has(x.panel));
  for (const x of changed) full.delete(x.id);
  if (changed.length) schedule(changed.map((x) => x.id));
  else if (gone.length) relink();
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
  const gone = withLayers(layout.peek().panels).filter((p) => ofPanel(p.id, id));
  change({ ...layout.peek(), panels });
  for (const p of gone) {
    setResult(p.id, null);
    setKept(p.id, null);
  }
  if (selections.peek().some((x) => ofPanel(x.panel, id))) {
    selections.value = selections.peek().filter((x) => !ofPanel(x.panel, id));
    relink();
  }
  if (aoiSet.peek()?.panel === id) setAoi(null);
}

export function copyPanel(id: string): void {
  const p = layout.peek().panels.find((x) => x.id === id);
  if (!p) return;
  putPanel({ ...p, id: panelId(layout.peek().panels.map((x) => x.id)), title: p.title ? `${p.title}（コピー）` : "" });
}

export function setLayoutProps(patch: Partial<Pick<Layout, "refresh" | "height" | "theme" | "splash" | "period" | "use" | "level" | "cap">>): void {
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

/** 保存した版（読んだものを、比べる形に）。 */
export const versionOf = (it: DashItem): Version => ({ title: it.title, description: it.description, shared: it.shared, layout: it.layout ?? newLayout() });
/** 編集を始めた版（ほかの人の版と合わせるときの元）。 */
export const storedNow = () => stored;
/** 今の編集を保存する形で（今の共通の条件の値が、はじめの値になる）。 */
export function versionNow(): Version {
  const it = item.peek()!;
  const l = layout.peek();
  return {
    title: it.title.trim() || "ダッシュボード", description: it.description, shared: it.shared,
    layout: layoutValue({ ...l, params: paramsOf(l.panels, Object.entries(values.peek()).map(([name, value]) => ({ name, value }))) }),
  };
}

/** 結果の文での呼び方（確認用は、公開中と区別して）。 */
const called = (it: DashItem): string => `${it.draftOf ? "確認用" : ""}「${it.title}」`;

/** 保存できなかったわけのうち、続きのあるもの: ほかの人が先に保存（E301）・削除（E302）。 */
export type Refused = "newer" | "gone" | "shut";
const REFUSED: Record<string, Refused | undefined> = { E301: "newer", E302: "gone" };
export const refusedBy = (e: unknown): Refused | undefined => (e instanceof api.DashError ? REFUSED[e.id] : undefined);
/** 番号のない断り: 編集中に共有が変わり、保存できなくなったか。 */
const shutBy = async (e: unknown, id: string): Promise<Refused | undefined> => {
  if (!(e instanceof api.DashError) || e.id) return undefined;
  return api.one(id).then((now) => (canSave(now) ? undefined : "shut"), () => undefined);
};
/** 編集中に作成者が公開の仕方を変えていた: 保存先を確認用に（まだない確認用なら公開中に）替える。替えたら true。 */
async function turned(e: unknown, it: DashItem): Promise<boolean> {
  if (!(e instanceof api.DashError) || e.id || !it.id || (it.draftOf && it.revision)) return false;
  const now = await api.one(homeId(it)).catch(() => null);
  if (!now || item.peek() !== it || !canSave(now) || viaDraft(now) === Boolean(it.draftOf)) return false;
  takePeople(now);
  return true;
}
/** その続き（合わせて保存など。together.ts が置く）。答えは保存できたか。 */
let onRefused: ((why: Refused) => Promise<boolean>) | null = null;
export const whenRefused = (f: typeof onRefused): void => { onRefused = f; };

/** 保存。 */
export async function saveNow(): Promise<boolean> {
  const got = await alone("save", () => saveItem());
  return typeof got === "string" ? (await onRefused?.(got)) ?? false : got ?? false;
}

async function saveItem(again = true): Promise<boolean | Refused> {
  const it = item.peek();
  if (!it) return false;
  if (practice.peek()) return savePractice();
  const sent = layout.peek();
  try {
    const next = versionNow();
    const { item: saved, note } = await api.save({
      ...(it.id ? { id: it.id, revision: it.revision } : { newId: nextId }), ...next,
      changes: changesText(describeChanges(stored && versionOf(stored), next)),
    });
    void loadList();
    // 待つ間に別のダッシュボードを開いた（リンクなどで）: 保存だけ
    if (item.peek() !== it) {
      said(`${called(saved)}を保存`, note);
      return true;
    }
    nextId = api.newDashId();
    stored = saved;
    // 待つ間に SQL の画面などから足したものは、編集中のまま残す
    if (layout.peek() !== sent) {
      item.value = saved;
      syncHash();
      status(`${called(saved)}を保存（保存中に加えた変更は未保存${note ? `。${note}` : ""}）`, "warn");
      return true;
    }
    batch(() => {
      item.value = saved;
      layout.value = saved.layout ?? next.layout;
      editing.value = false;
      dirty.value = false;
    });
    clearHistory();
    syncHash();
    said(`${called(saved)}を保存${saved.draftOf ? "。公開中は、公開するまで変わらない" : ""}`, note);
    return true;
  } catch (e) {
    if (again && await turned(e, it)) return saveItem(false);
    const why = it.id && stored && item.peek() === it ? refusedBy(e) ?? await shutBy(e, it.id) : undefined;
    if (why && onRefused && item.peek() === it) return why;
    status(`保存に失敗: ${(e as Error).message}`, "bad", true);
    return false;
  }
}

/** ほかの人の版（theirs）の上に、合わせたものを保存する（出すのは rebase。断られたら投げる）。 */
export async function saveMerged(theirs: DashItem, v: Version, changes: string[]): Promise<{ item: DashItem; note: string }> {
  const got = await api.save({ id: theirs.id, revision: theirs.revision, ...v, layout: layoutValue(v.layout), changes: changesText(changes) });
  void loadList();
  return got;
}

/**
 * 元の版を it に替え、v を出す（ほかの人の変更を取り込んだとき・合わせて保存したとき）。見ている期間・条件の値・選択は残す。
 * done は保存したもの（編集を終える）。そうでなければ編集を続ける。元に戻すは、ここまでを忘れる（取り込んだ変更まで戻さないように）。
 */
export function rebase(it: DashItem, v: Version, done: boolean): void {
  const before = layout.peek();
  const known = new Set(before.panels.map((p) => p.id));
  stored = it;
  batch(() => {
    item.value = done ? it : { ...it, title: v.title, description: v.description, shared: v.shared };
    swap(v.layout);
    // 取り込んだ条件のパネルのはじめの値・はじめの期間
    const added = initialSelections(v.layout).filter((x) => !known.has(x.panel));
    if (added.length) selections.value = [...selections.peek(), ...added];
    const span = v.layout.period ?? "";
    if (span !== (before.period ?? "") && (!span || !period.peek() || period.peek() === initialPeriod(before, {}))) period.value = initialPeriod(v.layout, {});
    editing.value = !done;
    dirty.value = !done && describeChanges(versionOf(it), versionNow())[0] !== NO_CHANGES;
  });
  clearHistory();
  syncHash();
  relink();
}

/** 編集中の自分の版を、別のダッシュボードとして保存して開く（自分のみ。元のダッシュボードは、ほかの人の版のまま）。 */
export async function saveApart(): Promise<boolean> {
  return (await alone("copy", async () => {
    const it = item.peek();
    if (!it) return false;
    try {
      const v = versionNow();
      const { item: saved, note } = await api.save({ newId: nextId, ...v, title: `${v.title}（自分の版）`, shared: false, changes: `「${stored?.title ?? it.title}」の編集中の自分の版を保存` });
      said(`「${saved.title}」として保存（自分のみ。見せる相手は「共有…」で）`, note);
      if (item.peek() === it) {
        // （残したので、破棄してよいかは聞かない）
        dirty.value = false;
        await open(saved.id, values.peek());
      }
      void loadList();
      return true;
    } catch (e) {
      status(`保存に失敗: ${(e as Error).message}`, "bad", true);
      return false;
    }
  })) ?? false;
}

/** 複製（自分のダッシュボードとして保存し、開く。past は変更履歴の版。なければ今見ているもの）。 */
export async function duplicate(past: Past | null = viewing.peek()): Promise<void> {
  await alone("copy", async () => {
    const it = item.peek();
    if (!it) return;
    try {
      const from = past ? await api.revision(it.id, past.revision) : { title: it.title, description: it.description, layout: layout.peek() };
      const { item: saved, note } = await api.save({
        newId: nextId, title: `${from.title || it.title}（コピー）`, description: from.description, shared: false, layout: layoutValue(from.layout),
        changes: `「${it.title}」${past ? `の版 ${past.revision} ` : ""}を複製`,
      });
      said(`「${saved.title}」として保存（自分のみ。見せる相手は「共有…」で）`, note);
      // 待つ間に別のダッシュボードを開いていたら、そのまま
      if (item.peek() === it) await open(saved.id, values.peek());
      void loadList();
    } catch (e) {
      status(`複製に失敗: ${(e as Error).message}`, "bad", true);
    }
  });
}

/** 変更履歴の前の版を見る（見るだけ。null で今の版に戻る）。 */
export async function viewVersion(past: Past | null): Promise<void> {
  const it = stored;
  if (!it?.id || editing.peek()) return;
  opening.value = true;
  try {
    const found: string[] = [];
    const version = past ? { ...past, ...(await api.revision(it.id, past.revision, found)) } : null;
    // 待つ間に別のダッシュボードを開いた・編集を始めた
    if (stored !== it || editing.peek()) return;
    stopRuns();
    show(it, values.peek(), found, version);
    runAll();
  } catch (e) {
    status(`版 ${past?.revision ?? ""} を読めない: ${(e as Error).message}`, "bad", true);
  } finally {
    opening.value = false;
  }
}

/** 前の版に戻す（編集できる人のみ。その版の中身を新しい版として保存するので、今の版も履歴に残る）。 */
export async function restoreVersion(past: Past): Promise<void> {
  const it = stored;
  if (!it?.id || !canSave(it) || editing.peek()) return;
  if (!(await sure(`版 ${past.revision} に戻す`, `題名・説明・パネルなどを版 ${past.revision} の中身にして、新しい版として保存（今の版は履歴に残る）${viaDraft(it) ? "。公開したことのある版なので、承認なしですぐ全員に反映" : ""}`, "戻す"))) return;
  await alone("save", async () => {
    try {
      const v = await api.revision(it.id, past.revision);
      const changes = `版 ${past.revision} に戻す`;
      const { item: saved, note } = viaDraft(it) ? await api.restore(it.id, it.revision, past.revision, changes) : await api.save({
        id: it.id, revision: it.revision, title: v.title || it.title, description: v.description, shared: it.shared, layout: layoutValue(v.layout), changes,
      });
      void loadList();
      said(`「${saved.title}」を版 ${past.revision} に戻して保存（版 ${saved.revision}）`, note);
      if (stored !== it) return;
      stopRuns();
      show(saved, {}, []);
      syncHash();
      runAll();
    } catch (e) {
      status(`版 ${past.revision} に戻せない: ${(e as Error).message}`, "bad", true);
    }
  });
}

/** 共有の相手・作成者・公開の仕方を変えたあと（題や構成は、編集中のものをそのまま残す。now は公開中のもの）。 */
function takePeople(now: DashItem): void {
  const people = { owner: now.owner, mine: now.mine, role: now.role, members: now.members, shared: now.shared, publishing: now.publishing };
  const change = (it: DashItem): DashItem => {
    const next = { ...it, ...people };
    // 編集中に公開の仕方を変えた: 続きは確認用の編集に（まだない確認用なら、その逆）
    if (editing.peek() && viaDraft(next)) return newDraft(next);
    return next.draftOf && !next.revision && now.publishing !== "review" ? backToPublished(next) : next;
  };
  if (stored && homeId(stored) === now.id) stored = change(stored);
  if (item.peek() && homeId(item.peek()!) === now.id) item.value = change(item.peek()!);
  syncHash();
  void loadList();
}

/** 確認用の申請が変わったあと（題や構成はそのまま。now は確認用のもの）。 */
export function takeAsked(now: Pick<DashItem, "id" | "asked">): void {
  if (stored?.id === now.id) stored = { ...stored, asked: now.asked };
  if (item.peek()?.id === now.id) item.value = { ...item.peek()!, asked: now.asked };
}

/** 共有の相手（members は、選べる表のときだけ）と「全員の一覧に表示」・公開の仕方を変える。owner があれば、続けて作成者も。 */
export async function shareNow(id: string, to: { members?: Member[]; shared: boolean } | null, publishing: Publishing | null = null, owner = ""): Promise<boolean> {
  return (await alone("share", async () => {
    try {
      let now = to ? await api.share(id, to) : null;
      if (now) takePeople(now);
      if (publishing !== null) {
        now = await api.publishHow(id, publishing);
        takePeople(now);
      }
      if (owner) {
        now = await api.handOver(id, owner);
        takePeople(now);
      }
      if (now) status(owner ? `「${now.title}」の作成者を ${now.owner} に変更` : `「${now.title}」の共有を変更`);
      return true;
    } catch (e) {
      status(`${owner ? "作成者" : "共有"}の変更に失敗: ${(e as Error).message}`, "bad", true);
      return false;
    }
  })) ?? false;
}

export async function removeNow(): Promise<void> {
  const it = item.peek();
  if (!it?.id) return close(true);
  if (it.draftOf && !it.revision) return cancelEdit();
  if (!(await (it.draftOf ? sure("確認用の削除", `「${it.title}」の確認用を削除（取り消し不可。公開中はそのまま）`, "削除", true)
    : sure("ダッシュボードの削除", `「${it.title}」を削除（取り消し不可。共有のリンクも使用不可に${it.draft ? "。確認用も削除" : ""}）`, "削除", true)))) return;
  await alone("delete", async () => {
    try {
      const note = await api.remove(it.id, it.revision);
      if (!it.draftOf) forget(it.id);
      said(`${called(it)}を削除`, note);
      if (item.peek() === it && it.draftOf) {
        // （消したので、破棄してよいかは聞かない）
        dirty.value = false;
        editing.value = false;
        void loadList();
        await openSame(it.draftOf);
      } else if (item.peek() === it) await close(true);
      else void loadList();
    } catch (e) {
      status(`削除に失敗: ${(e as Error).message}`, "bad", true);
    }
  });
}

// ---- 共有 ------------------------------------------------------------------------------------------

export const sharePort = () => portOf((S.cfg as { raw?: unknown } | null)?.raw);

/** 今見ているもの（published は、確認用でも公開中のもの）を、今の値のまま開くリンク。 */
export function shareLink(withValues = true, published = false): string {
  const it = item.peek();
  const span = period.peek();
  const own: Record<string, string> = span && span !== (layout.peek().period ?? "") && !params.peek().some((x) => x.name === PERIOD_KEY) ? { [PERIOD_KEY]: span } : {};
  return it?.id ? shareUrl(published ? homeId(it) : linkIdOf(it), sharePort(), withValues ? { ...selectorLinkValues(), ...own, ...values.peek() } : {}) : "";
}

// ---- 条件の組 ----------------------------------------------------------------------------------------

const plain = (v: unknown): v is string | number | null => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** 今の共通の条件・選択・期間（地図の範囲の絞り込みは除く）。 */
export function bookmarkNow(name: string): Bookmark {
  const sels: BookmarkSel[] = selections.peek().flatMap((x): BookmarkSel[] => {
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
export function applyBookmark(b: Bookmark, run = true, done = `条件の組「${b.name}」`): void {
  const l = layout.peek();
  const sels: Selection[] = [];
  for (const x of b.sels) {
    const p = panelById(x.panel, l.panels);
    if (!p?.data) continue;
    if (x.pick) {
      const y = selectorSelection(p, x.pick);
      if (y) sels.push(y);
      continue;
    }
    if (!x.dims?.length || !x.tuples?.length) continue;
    const key = l.data.find((d) => d.name === p.data)?.key ?? "";
    // クロス集計表: 行・列を変えたあとの組は、値の並びが合わないので当てはめない
    if (p.kind === "cross" && (!p.cross || crossDims(p.cross).join("\u0001") !== x.dims.join("\u0001"))) continue;
    const where = whereFor(p, x.dims, x.tuples);
    sels.push({
      panel: p.id, data: p.data, dims: x.dims, tuples: x.tuples, where: x.not ? notWhere(where) : where,
      label: x.label || `${x.not ? "除く: " : ""}${wordsFor(p, x.dims, x.tuples, key)}`, ...(x.not ? { not: true } : {}),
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
  status(done);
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
  const others = p.link === "filter" ? pickedConds(p, p.id, (n) => periodConds(n)) : () => [];
  let extra = "";
  let what = "";
  if (rows?.length && a && dims.length) {
    const tuples = tuplesOf(a.columns, a.rows, rows, dims);
    extra = whereFor(p, dims, tuples);
    what = wordsFor(p, dims, tuples, d.key);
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
    records.value = { title: `${p.title || "パネル"} の元の記録`, note: `データ「${p.data}」の ${n} 件（${span}${got.what || "パネルの今の条件"}）`, answer: got.answer, data: p.data };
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
    if (p.data) a = recordsOf(p, rows ?? (r?.marked?.size && MAPS.has(p.kind) ? [...r.marked] : undefined))?.answer;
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
        ...(s.selector ? { selector: s.selector, dock: s.dock ?? "", build: null, lang: "sql" as const, text: selectorSql(name, s.selector, store.columns(name)) } : {}),
      };
      putPanel(builtPanel(p));
    }
  });
}

// ---- SQL・地図の画面と行き来する --------------------------------------------------------------------------

/** パネルの問いを SQL・地図の画面で、パネルと同じ見せ方（表・グラフ・地図）で開く（edit: 「パネルに反映」で戻す）。 */
export function openInSql(p: Panel, edit: boolean): void {
  const text = p.data ? sqlWithData(p) : p.text;
  if (text === null) return;
  batch(() => {
    sql.mode.value = p.lang === "sparql" && !p.data ? "sparql" : "sql";
    if (p.lang === "sparql" && !p.data) sql.sparql.value = text;
    else sql.sql.value = text;
    sql.values.value = { ...sql.values.peek(), ...values.peek() };
    sqlEdit.value = edit && !p.data ? { panelId: p.id, title: p.title || "（題なし）" } : null;
    ms.seedFollow(MAPS.has(p.kind) ? p.map : []);
    sql.showResult(MAPS.has(p.kind) ? "map" : p.kind === "chart" ? "chart" : "table");
    // まず問いを読む・直すので、入力欄は開いておく
    sql.folded.value = false;
  });
  views.show("sql");
}

/** データのパネルの SQL を、データの問いを WITH で前に付けて 1 つの SQL に（SQL の画面で開く。SPARQL のデータは不可で null）。 */
export function sqlWithData(p: Panel): string | null {
  const d = layout.peek().data.find((x) => x.name === p.data);
  if (!d || d.lang !== "sql") return null;
  // パネルの問いが WITH で始まるなら、同じ WITH の並びに足す（WITH は 1 つだけ）。指標は式に
  const text = expandMetrics(p.text, metricsFor(layout.peek().metrics ?? [], p.data));
  const own = /^\s*WITH(\s+RECURSIVE)?\s+/i.exec(text);
  return `WITH${own?.[1] ? " RECURSIVE" : ""} ${quoteName(d.name)} AS (\n${d.text.trim().replace(/;+\s*$/, "")}\n)${own ? `, ${text.slice(own[0].length)}` : `\n${text}`}`;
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
    if (MAPS.has(p.kind)) {
      // 描き方を決めていないパネルは、変えたときだけ決まったものに
      const specs = ms.specsOf(r, { title: p.title, chosen: !p.map.length });
      if (specs.length) next.map = specs;
    }
  }
  editing.value = true;
  putPanel(next);
}

export function cancelSqlEdit(): void {
  sqlEdit.value = null;
  ms.seedFollow([]);
  views.show("dashboard");
}

/** SQL の結果から、ダッシュボードに足すパネルを作る。 */
export function panelFromResult(kind: PanelKind): Panel | null {
  const r = sql.result.peek();
  if (!r) return null;
  const [w, h] = DEFAULT_SIZE[kind];
  const chart = sql.chartSpec.peek() ? chartToNote(sql.chartSpec.peek()!, r.columns) : null;
  const title = titleFor(r.columns, r.rows as unknown[][], kind === "chart" ? chart : null);
  const p: Panel = {
    id: panelId(), kind, title, x: 0, y: 0, w, h, lang: r.lang, text: r.sql,
    chart: kind === "chart" ? chart : null,
    map: MAPS.has(kind) ? ms.specsOf(r, { title }) : [],
    number: kind === "number" ? { value: r.columns.find((_c, i) => typeof r.rows[0]?.[i] === "number") ?? "", reference: "", unit: "" } : null,
    body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null,
  };
  return p;
}

/** 「ダッシュボードに追加」: 開いているもの・自分のもの・新しいものに足す。 */
export async function addTo(target: string, p: Panel): Promise<void> {
  if (target === "") {
    adding.value = null;
    views.show("dashboard");
    create([{ ...p, x: 0, y: 0 }]);
    return;
  }
  const it = item.peek();
  if (it && it.id === target && editing.peek()) {
    adding.value = null;
    views.show("dashboard");
    putPanel(p);
    return;
  }
  await addSaved(target, (l) => {
    const at = freeSpot(l.panels, p.w, p.h);
    l.panels = [...l.panels, { ...p, id: panelId(l.panels.map((x) => x.id)), ...at }];
    return "パネル";
  });
}

// ---- 更新の間隔・読み直す間隔 --------------------------------------------------------------------------

/** 更新の間隔のある自分の問いのパネル: 読んだ表を入れたままのデータベース（パネルの id → 問い）。 */
const kept = new Map<string, KeptQuery>();

function setKept(id: string, k: KeptQuery | null): void {
  const had = kept.get(id);
  if (had && had !== k) had.close();
  if (k) kept.set(id, k);
  else kept.delete(id);
}

function dropKept(): void {
  for (const k of kept.values()) k.close();
  kept.clear();
}


const sameSet = (a?: Set<number>, b?: Set<number>) => a === b || (Boolean(a) && Boolean(b) && a!.size === b!.size && [...a!].every((x) => b!.has(x)));

/** 計算し直している途中のパネル（重ねて計算しない。途中でページの時刻が動いたら、終わってからもう一度）。 */
const ticking = new Map<string, number | null>();
const tickAgain = new Set<string>();
/** 読んだ表を持っているパネル（サーバーへ聞かずに計算し直せる）か。 */
export const recounts = (p: Panel): boolean => Boolean(p.data) || kept.has(p.id);

/**
 * パネル（地図に重ねたレイヤーも）を、ページの中で計算し直す（更新の間隔。サーバーへは聞かない）。
 * 答えが変わったときだけ値を差し替え、「いつの答え」はそのまま（地図を寄せ直さない・表のスクロールを保つ）。
 */
export async function tick(id: string): Promise<void> {
  const p = panelById(id);
  const r = results.peek()[id];
  if (p && ticking.has(id) && ticking.get(id) !== clockOf(p)) tickAgain.add(id);
  if (ticking.has(id) || !p || !r?.answer || r.state !== "done") return;
  ticking.set(id, clockOf(p));
  const mine = epoch;
  try {
    let next: PanelResult;
    if (p.data) {
      if (dataResults.peek()[p.data]?.state !== "done") return;
      const had = full.get(id);
      full.delete(id);
      const misses = cloudMisses();
      next = linkedResult(p);
      if (cloudMisses() !== misses) return;
      const now = full.get(id);
      if (had && now) now.answer.at = had.answer.at;
      if (next.state !== "done" || !next.answer) return;
    } else {
      const k = kept.get(id);
      if (!k) return;
      const misses = cloudMisses();
      const t = asOf(clockOf(p), () => k.run());
      // 雲量の予報を読んでいる: 前の答えのまま（読めたら cloudsRead で計算し直す）
      if (cloudMisses() !== misses) return;
      let a: sql.Answer = { columns: t.columns, rows: t.rows, cut: t.cut, at: r.answer.at };
      if (p.script.trim()) {
        try {
          const x = await script.transform(p.script, a.columns, a.rows);
          if (x) a = { ...a, ...x, cut: a.cut || x.cut };
        } catch {
          /* 式の誤りは前の答えのまま（問い直したときに出す） */
        }
      }
      next = { ...r, answer: a };
    }
    // 途中で問い直した・開き直したら捨てる
    if (mine !== epoch || results.peek()[id] !== r) return;
    const answer = sameAnswer(next.answer!, r.answer) ? r.answer : { ...next.answer!, at: r.answer.at };
    const base = next.base && r.base ? (sameAnswer(next.base, r.base) ? r.base : { ...next.base, at: r.base.at }) : next.base;
    if (answer === r.answer && base === r.base && sameSet(next.marked, r.marked)) return;
    setResult(id, { ...next, answer, base, ...(next.marked && r.marked && sameSet(next.marked, r.marked) ? { marked: r.marked } : {}) });
  } catch {
    /* 計算し直せなかった: 前の答えのまま（次の間隔でまた） */
  } finally {
    ticking.delete(id);
    if (tickAgain.delete(id)) void tick(id);
  }
}

/** データを読んだときの表の更新日時の組（データの名前 → 組）。 */
const stamps = new Map<string, string>();
const checking = new Set<string>();

/** 読み直す間隔: 表の更新日時だけを聞き、変わったとき（と、更新日時を言わない表があるとき）だけ読み直す。 */
export async function reloadIfChanged(name: string): Promise<void> {
  const d = layout.peek().data.find((x) => x.name === name);
  if (!d || d.lang !== "sql" || checking.has(name) || dataResults.peek()[name]?.state !== "done") return;
  checking.add(name);
  try {
    const now = await sql.stampsOf(d.text);
    if (!now.unknown.length && stamps.get(name) === now.key) return;
    sql.forgetTables(now.unknown);
    if (layout.peek().data.some((x) => x.name === name && x.text === d.text)) loadData([name], false, true);
  } catch {
    /* 聞けなかった: 次の間隔で */
  } finally {
    checking.delete(name);
  }
}

/** 間隔の時計の目印（パネルの id・「データ:名前」→ 最後に計算した・聞いた時刻）。 */
const lastBeat = new Map<string, number>();
let beat = 0;
/**
 * 更新の間隔・読み直す間隔があるもの（見ているダッシュボードで、パネル・データの編集の窓を開いていないとき。
 * 並べ替えの間は動かしたまま: 計算し直すのは答えだけで、並び・元に戻すの記録は変えない）。
 */
export const beats = computed(() => {
  const l = layout.value;
  const on = currentView.value === "dashboard" && Boolean(item.value) && !editorPanel.value && !dataOpen.value;
  return {
    ticks: on ? withLayers(l.panels).filter((p) => p.tick).map((p) => [p.id, p.tick!] as const) : [],
    reloads: on ? l.data.filter((d) => d.reload && d.lang === "sql").map((d) => [d.name, d.reload!] as const) : [],
  };
});
effect(() => {
  const { ticks, reloads } = beats.value;
  clearInterval(beat);
  beat = 0;
  if (!ticks.length && !reloads.length) return;
  // 1 秒ごとに見て、間隔の来たものを計算し直す・聞く（画面が隠れている間は止める）
  beat = window.setInterval(() => {
    if (document.hidden) return;
    const now = Date.now();
    const due = (key: string, s: number) => {
      // はじめは数えはじめるだけ（開いた・読んだばかり）
      if (!lastBeat.has(key)) {
        lastBeat.set(key, now);
        return false;
      }
      if (now - lastBeat.get(key)! < s * 1000 - 150) return false;
      lastBeat.set(key, now);
      return true;
    };
    for (const [id, s] of ticks) if (due(id, s)) void tick(id);
    for (const [name, s] of reloads) if (due(`データ:${name}`, s)) void reloadIfChanged(name);
  }, 1000);
});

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

/** 自分のもの・共有されたもの・全員のもの（一覧のタブ）。 */
export const listed = computed(() => {
  const items = listing.value?.items ?? [];
  const p = prefs.value;
  switch (listTab.value) {
    case "mine": return items.filter((x) => x.mine);
    case "shared": return items.filter(sharedWithMe);
    case "all": return items.filter((x) => x.shared || x.mine);
    case "fav": return items.filter((x) => p.fav.includes(x.id));
    case "asked": return items.filter(isAsked);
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
  if (p.through) await openOther(p.through.dashboard, { [p.through.param]: value });
}

/** 今のダッシュボードから別のものを開く（「戻る」で今のものに）。 */
export async function openOther(id: string, given: Record<string, string> = {}): Promise<void> {
  const it = item.peek();
  if (!it) return;
  if (editing.peek()) {
    status("編集中は別のダッシュボードを開けない（保存かやめるのあと）", "warn");
    return;
  }
  const back = it.id ? [...backStack.peek(), { id: it.id, title: it.title, given: { ...values.peek(), ...(period.peek() ? { [PERIOD_KEY]: period.peek() } : {}) } }] : backStack.peek();
  await open(id, given);
  if (item.peek()?.id === id) backStack.value = back.slice(-10);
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
/** 重ねる Web マップを覚える（ダッシュボードを開くたびに読んで表にする）。 */
export function keepWebMap(ref: WebMapRef): void {
  const l = layout.peek();
  if ((l.webMaps ?? []).some((x) => x.url.toLowerCase() === ref.url.toLowerCase())) return;
  change({ ...l, webMaps: [...(l.webMaps ?? []), ref].slice(0, MAX_WEB_MAPS) });
}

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
    const cross = p.cross?.values.some((v) => moved.some(([a]) => a === v.metric))
      ? { ...p.cross, values: p.cross.values.map((v) => { const to = moved.find(([a]) => a === v.metric)?.[1]; return to ? { ...v, metric: to } : v; }) } : null;
    if (cross) return builtPanel({ ...p, cross });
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
