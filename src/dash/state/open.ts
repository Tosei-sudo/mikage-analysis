// 一覧・開く・閉じる・作る・編集を始める・やめる・開いていないものに足す。
import { batch, computed } from "@preact/signals-react";
import { status } from "../../core/esri";
import { S } from "../../core/data";
import { opened } from "../../core/web-log";
import { views } from "../../ui/views";
import * as api from "../api";
import type { DataLink } from "../link";
import { type Bookmark, type DashItem, type DataDef, type Layout, type Panel, compact, layoutValue, newLayout, withLayers } from "../model";
import type { Past } from "../revisions";
import { sharedWithMe } from "../sharing";
import { backToPublished, homeId, isAsked, newDraft, viaDraft } from "../review";
import { touch, prefs } from "../prefs";
import type { Made } from "../templates";
import { me, setMe } from "../places";
import { isLinked } from "../shared";
import { latest, readBook } from "../shared-book";
import {
  setStored, renewId, sure, DISCARD, listing, listError, listBusy, listTab, item, stored, viewing, layout, editing, dirty, practice, values, results,
  openError, opening, problems, adding, selections, aoiSet, dataOpen, maximized, activeTab, splashOpen, period, records, sessionMarks, alone, said,
  drills, backStack, canEdit, params, syncHash, MARK_KEY, initialPeriod, initialValues, versionOf, called, refusedBy,
} from "./core";
import { clearHistory } from "./history";
import { store, full, resetData } from "./answers";
import { initialSelections } from "./selectors";
import { loadData, initialAoi, setDataDefs } from "./load";
import { stopRuns, schedule } from "./run";
import { reselectTrees } from "./values";
import { openCap, runAll } from "./refresh";
import { bookmarkNow, applyBookmark } from "./bookmarks";

// ---- 一覧 ----------------------------------------------------------------------------------------------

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

/** 「一覧を更新」・MIKAGE につなぎ直したとき: 前に開けなかった知らせは、もう今のことではないので消す。 */
export function refreshList(): void {
  openError.value = "";
  void loadList();
}

// ---- 開く ----------------------------------------------------------------------------------------------

/** 読んだダッシュボード（version は、その前の版）を画面に出す（問うのは runAll）。 */
export function show(it: DashItem, given: Record<string, string>, found: string[], version: (Past & { description: string; layout: Layout }) | null = null): void {
  resetData();
  // 共通の指標は、どの版を見るときも今の定義で（保存の変更点には数えない）
  if (it.layout) it.layout = latest(it.layout);
  setStored(it);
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
    renewId();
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
  renewId();
  setStored(null);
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
  renewId();
  const l = newLayout();
  l.panels = compact(panels);
  l.data = data;
  l.links = links;
  if (extra.period) l.period = extra.period;
  if (extra.sky) l.sky = extra.sky;
  if (extra.refresh) l.refresh = extra.refresh;
  if (extra.metrics?.length) l.metrics = extra.metrics;
  setStored(null);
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
export function savePractice(): boolean {
  const it = item.peek()!;
  setStored({ ...it, layout: layout.peek() });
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

// ---- ほかの画面から足す --------------------------------------------------------------------------------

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
export async function addSaved(target: string, put: (l: Layout) => string): Promise<void> {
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

// ---- 編集を始める・やめる ------------------------------------------------------------------------------

/** 編集を始める。承認してから公開するものは、確認用を（あれば続きから、なければ公開中の写しから。保存するまで表にない）。 */
export async function startEdit(): Promise<void> {
  if (!canEdit.peek() || editing.peek()) return;
  const it = item.peek()!;
  if (it.id && viaDraft(it)) {
    if (it.draft) {
      if (!(await openSame(it.draft.id)) || !canEdit.peek()) return;
    } else {
      setStored(newDraft(stored!));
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
  if (stored?.draftOf && !stored.revision) setStored(backToPublished(stored));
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

// ---- 画面を出したとき ----------------------------------------------------------------------------------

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
  // アドレスのダッシュボードをまだ開いていない（設定ファイルの前）・開けなかった: ID を残す（あとで開く。再読み込みでも）
  if (item.peek() || !location.hash.startsWith("#dashboard/")) syncHash();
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
