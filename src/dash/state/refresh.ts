// すべて問い直す・表示の上限が変わったとき・読み直す間隔・自動更新。
import { batch, computed, effect } from "@preact/signals-react";
import { current } from "../../core/classification";
import { boardCap, limit, seen } from "../../core/limit";
import * as sql from "../../ui/sql/state";
import { currentView } from "../../ui/views";
import { withLayers } from "../model";
import { ensureWebMaps, webMapsReady } from "../webmaps";
import { isLinked } from "../shared";
import { readBook } from "../shared-book";
import { item, layout, editing, results, problems, editorPanel, asked, dataResults, selections, aoiSet, dataOpen, records, drills } from "./core";
import { resetData, stamps } from "./answers";
import { initialSelections, refreshPresets } from "./selectors";
import { loadData, initialAoi } from "./load";
import { stopRuns, schedule, tick } from "./run";
import { loadMasters } from "./values";
import { takeDefs } from "./swap";

// ---- すべて問い直す・表示の上限 ------------------------------------------------------------------------

// 表示の上限（core/limit.ts）: 問いは、開いているダッシュボードの上限で読む。
const capNow = () => (item.value ? layout.value.cap ?? null : null);
/** 今の上限（設定ファイルの区分が変われば、同じ上限でも読み直す）。 */
const limitSign = (): string => { const x = limit.value; return x ? JSON.stringify([x.key, x.name, x.problem, current.value.levels.map((l) => l.name)]) : ""; };
let limitWas = "";
/** 開いた・作った・閉じた（このあと、すべて読む）: 前のダッシュボードの上限と数は残さない。 */
export function openCap(): void {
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

/** 読めなかった Web マップの知らせ（問題に出しているもの）。 */
let unread: string[] = [];
/** 読めなかった Web マップを問題に出す。次に読めたら、前の知らせを消す。 */
function tellWebMaps(said: string[]): void {
  const was = problems.peek();
  const kept = was.filter((x) => said.includes(x) || !unread.includes(x));
  const next = [...kept, ...said.filter((x) => !kept.includes(x))];
  unread = said;
  if (next.length !== was.length || next.some((x, i) => x !== was[i])) problems.value = next;
}

/** すべて問い直す（データは読み直す）。 */
export function runAll(): void {
  const mine = asked.peek() + 1;
  asked.value = mine;
  if (isLinked(layout.peek())) void readBook().then(takeDefs);
  // 重ねる Web マップ: 表（WM_…）がそろってから（開いたときに 1 度読む。読めなかったものは問題に出して、ほかは動かす）
  const maps = layout.peek().webMaps;
  if (!webMapsReady(maps)) {
    void ensureWebMaps(maps).then((said) => {
      // 待つ間にもう一度問い直した（別のダッシュボードを開いた・更新）なら、そちらに任せる。編集しただけなら、ここで読む
      if (asked.peek() !== mine || !item.peek()) return;
      tellWebMaps(said);
      runAllNow();
    });
    return;
  }
  tellWebMaps([]);
  runAllNow();
}

function runAllNow(): void {
  refreshPresets();
  loadMasters();
  const names = layout.peek().data.map((d) => d.name);
  loadData(names);
  // データのパネルは、データを読めたところで出す。なくなったデータ（消した）のパネルは、ここで「データ「…」なし」と出す
  schedule(withLayers(layout.peek().panels).filter((p) => !names.includes(p.data)).map((p) => p.id));
}

/**
 * 読めなかったデータとパネルだけを読み直す（QGIS は動いたままの、通信の途切れ。ui/reconnect.ts）。届かなかったことが
 * そのままの文で残るとは限らないので、理由では選ばない。
 */
export function runMissed(): void {
  if (!item.peek()) return;
  const { data, panels } = layout.peek();
  const names = data.map((d) => d.name).filter((n) => dataResults.peek()[n]?.state === "error");
  if (names.length) loadData(names);
  const ids = withLayers(panels).filter((p) => !p.data && results.peek()[p.id]?.state === "error").map((p) => p.id);
  if (ids.length) schedule(ids);
}

// ---- 更新の間隔・読み直す間隔 --------------------------------------------------------------------------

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

// ---- 自動更新 ------------------------------------------------------------------------------------------

let timer = 0;
effect(() => {
  const minutes = layout.value.refresh;
  const on = currentView.value === "dashboard" && Boolean(item.value?.id) && !editing.value && minutes > 0;
  clearInterval(timer);
  if (on) timer = window.setInterval(() => { if (!document.hidden) runAll(); }, minutes * 60_000);
});
