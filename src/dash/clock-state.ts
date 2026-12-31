// ページの時刻が動いたときの動き: 連動したパネルを計算し直す・データを読み直す・選んだ行の日時へ時刻を動かす。
// 時刻そのものは page-clock.ts、連動の決まりは clock-links.ts。表示の部品（雲量マップなど）と地図の日照域は、自分で pageNow を見る。
import { computed, effect, untracked } from "@preact/signals-react";
import { quoteName } from "../sql/text";
import { currentView } from "../ui/views";
import { AUTO_COLUMN, asksClock, clockable, choosesTime, dataFollows, followsClock, ownTimes, timeOfValue } from "./clock-links";
import type { Selection } from "./link";
import { KIND_LABEL, LAYER_SEP, type Panel, withLayers } from "./model";
import { clockAt, clockMode, goLive, pageClock, pageNow, releaseClock, setPageTime, ticking } from "./page-clock";
import * as st from "./state";

/** 時刻が落ち着いてから、サーバーへ聞くまで。 */
const SETTLE_MS = 400;
/** 再生の間に、サーバーへ聞く間隔。 */
const PLAY_ASK_MS = 5_000;
/** 再生の間、計算に時間のかかるパネルは、かかった時間のこの倍だけ空ける。 */
const REST = 3;

/** ページの時刻に連動しているパネル（地図に重ねたレイヤーも）と、データ。 */
export const followers = computed(() => ({
  panels: withLayers(st.layout.value.panels).filter(followsClock), data: st.layout.value.data.filter(dataFollows),
}));
/** 連動しているものがあるか（なければ、ページの時刻は出さない）。 */
export const clockUsed = computed(() => followers.value.panels.length > 0 || followers.value.data.length > 0);

const watching = computed(() => currentView.value === "dashboard" && Boolean(st.item.value));
effect(() => { ticking.value = watching.value && clockUsed.value; });
// 連動しているものも時刻の欄もなくなったら、今に戻す（見えないまま、別の時刻を残さない）
effect(() => { if (!clockUsed.value && !st.layout.value.clockBar) untracked(goLive); });

// ---- 時刻が動いた ------------------------------------------------------------------------------------

/** データを読んだときのページの時刻（なければ、まだ）。 */
const dataAt = new Map<string, number | null>();
/** 自分の問いをサーバーへ聞いたときのページの時刻。 */
const askedAt = new Map<string, number | null>();
/** パネルの計算が終わった時刻と、かかった時間（ms）。 */
const cost = new Map<string, { end: number; took: number }>();

function count(p: Panel): void {
  const was = cost.get(p.id);
  if (clockMode.peek() === "play" && was && Date.now() - was.end < was.took * REST) return;
  const start = performance.now();
  void st.tick(p.id);
  cost.set(p.id, { end: Date.now(), took: performance.now() - start });
}

let timer = 0;
let lastAsk = 0;
/** サーバーへ聞くもの（連動したデータ・NOW() で行を絞る自分の問い）で、今の時刻でないもの。 */
function late(): { data: string[]; panels: string[] } {
  const at = clockAt();
  const { panels, data } = followers.peek();
  return {
    data: data.filter((d) => (dataAt.get(d.name) ?? null) !== at).map((d) => d.name),
    panels: panels.filter((p) => asksClock(p) && !st.recounts(p) && (askedAt.get(p.id) ?? null) !== at).map((p) => p.id),
  };
}
function askSoon(): void {
  const x = late();
  const playing = clockMode.peek() === "play";
  if (!x.data.length && !x.panels.length) return;
  if (timer && playing) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    timer = 0;
    lastAsk = Date.now();
    const now = late();
    const at = clockAt();
    for (const n of now.data) dataAt.set(n, at);
    for (const id of now.panels) askedAt.set(id, at);
    if (now.data.length) st.loadData(now.data, false, true);
    if (now.panels.length) st.schedule(now.panels);
  }, playing ? Math.max(0, lastAsk + PLAY_ASK_MS - Date.now()) : SETTLE_MS);
}

effect(() => {
  // 時刻と、再生を止めたとき
  void pageNow.value;
  void clockMode.value;
  if (!ticking.value) return;
  untracked(() => {
    for (const p of followers.peek().panels) if (asksClock(p) && st.recounts(p)) count(p);
    askSoon();
  });
});

// ---- 連動を付けた・外した --------------------------------------------------------------------------------

let seen = { at: -1, panels: new Map<string, boolean>(), data: new Map<string, boolean>() };
effect(() => {
  const l = st.layout.value;
  const at = st.openedAt();
  const now = { at, panels: new Map(withLayers(l.panels).map((p) => [p.id, asksClock(p)])), data: new Map(l.data.map((d) => [d.name, dataFollows(d)])) };
  const was = seen;
  seen = now;
  if (was.at !== at) {
    for (const m of [dataAt, askedAt, cost]) m.clear();
    return;
  }
  const changed = (a: Map<string, boolean>, b: Map<string, boolean>) => [...b].filter(([k, v]) => a.has(k) && a.get(k) !== v).map(([k]) => k);
  const panels = changed(was.panels, now.panels);
  const data = changed(was.data, now.data);
  if (!panels.length && !data.length) return;
  untracked(() => {
    // 今に追従の間は、付けても外しても同じ答え（問い直すのは、これから計算し直せるように表を持つため）
    if (panels.length) st.schedule(panels);
    if (data.length && clockAt() !== null) {
      for (const n of data) dataAt.set(n, now.data.get(n) ? clockAt() : null);
      st.loadData(data, false, true);
    }
  });
});

// ---- 選んだ行の日時 -----------------------------------------------------------------------------------

/** 選んだ行の、日時の列 column の値が 1 つに決まれば、その時刻（いくつもある・読めないなら null）。 */
function timeOf(x: Selection, column: string): number | null {
  const c = column === AUTO_COLUMN ? st.timeColumnOf(x.data) : column;
  if (!c || x.not || x.zone || !x.where || !st.dataColumns(x.data).includes(c)) return null;
  const q = quoteName(c);
  try {
    const t = st.dataStore().run(`SELECT DISTINCT ${q} FROM ${quoteName(x.data)} WHERE (${x.where}) AND ${q} IS NOT NULL LIMIT 2`, {});
    return t.rows.length === 1 ? timeOfValue(t.rows[0][0]) : null;
  } catch {
    return null;
  }
}

let picked: Selection[] = [];
effect(() => {
  const now = st.selections.value;
  const was = picked;
  picked = now;
  untracked(() => {
    for (const x of was) if (!now.some((y) => y.panel === x.panel)) releaseClock(x.panel);
    for (const x of now) {
      if (was.includes(x)) continue;
      const p = st.panelById(x.panel);
      if (!p?.clockFrom || !choosesTime(p) || ownTimes(p)) continue;
      const at = timeOf(x, p.clockFrom);
      if (at !== null) setPageTime(at, { panel: x.panel, label: x.label });
    }
  });
});

/** 自分の一覧で選ぶ部品（撮像の機会など）: 選んだ回の日時を知らせる（null は外した）。動かすのは、そう決めたパネルだけ。 */
export function chooseTime(id: string, at: number | null, label = ""): void {
  if (at === null) releaseClock(id);
  else if (st.panelById(id)?.clockFrom) setPageTime(at, { panel: id, label });
}

/** 時刻を動かした行のあるパネルの名前。 */
export function fromTitle(): string {
  const from = pageClock.value.from;
  if (!from) return "";
  const p = st.layout.value.panels.find((x) => x.id === from.panel.split(LAYER_SEP)[0]);
  return p ? `「${p.title || KIND_LABEL[p.kind]}」で選択した ${from.label}` : from.label;
}

/** 連動を選べるパネル（地図は、重ねたレイヤーも 1 つずつ）。 */
export const clockTargets = (p: Panel): Panel[] => withLayers([p]).filter(clockable);
