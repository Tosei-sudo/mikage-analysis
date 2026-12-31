// パネルを問う（並べた順に 1 つずつ）と、読んだ表のまま計算し直す（更新の間隔・ページの時刻）。
import { computed } from "@preact/signals-react";
import { status } from "../../core/esri";
import * as sql from "../../ui/sql/state";
import * as script from "../script";
import { directWant } from "../need";
import { type Panel, sameAnswer, withLayers } from "../model";
import type { KeptQuery } from "../../sql/plan";
import { asOf } from "../../sql/engine";
import { asksClock, usesNow } from "../clock-links";
import { usesReach } from "../../orbit/reach";
import { cloudMisses, usesClouds } from "../../orbit/cloud-point";
import { DEFAULT_SKY, type SkyStep, usesSky } from "../../icons/sky";
import { type PanelResult, layout, values, results, lastRun, dataResults, wantsShapeFor, panelById, setResult, using } from "./core";
import { change } from "./history";
import { panelAsks, panelText, clockOf, full, wholePanels, linkedResult } from "./answers";
import { loadData, relink } from "./load";

// ---- 問う ----------------------------------------------------------------------------------------------

const queue = new Set<string>();
const forced = new Set<string>();
let looping = false;
let epoch = 0;
/** ダッシュボードを開いた回（開く・作る・閉じるたびに変わる。保存では変わらない）。 */
export const openedAt = (): number => epoch;

export function stopRuns(): void {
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
  const ids = withLayers(layout.peek().panels).filter((p) => p.lang === "sql" && panelAsks(p, usesReach)).map((p) => p.id);
  for (const id of ids) full.delete(id);
  if (ids.length) schedule(ids);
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

async function runOne(p: Panel, force: boolean): Promise<void> {
  const mine = epoch;
  const at = clockOf(p);
  let r: PanelResult;
  let held: KeptQuery | null = null;
  try {
    // 更新の間隔のある SQL のパネルと、ページの時刻に連動するパネル: 読んだ表を持っておき、あとはサーバーへ聞かずに計算し直す
    // （NOW() で行を絞る問いは、表を全部読むことになるので、連動だけなら時刻が変わるたびに聞く）
    const keep = (p.tick || (asksClock(p) && !usesNow(p.text))) && p.lang === "sql" ? (k: KeptQuery) => { held = k; } : undefined;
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
      status(`「${p.title || "パネル"}」: すべての読み込みに失敗（${r.error}）。直近のみに戻した`, "warn", true);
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

/** 「すべて読む」（データから作らないパネル）。 */
export function readWholePanel(id: string): void {
  wholePanels.add(id);
  schedule([id]);
}

// ---- 更新の間隔・読み直す間隔 --------------------------------------------------------------------------

/** 更新の間隔のある自分の問いのパネル: 読んだ表を入れたままのデータベース（パネルの id → 問い）。 */
const kept = new Map<string, KeptQuery>();

export function setKept(id: string, k: KeptQuery | null): void {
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
