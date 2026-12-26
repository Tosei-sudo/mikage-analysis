// チュートリアルを進める: 今のコースと手順、できたかの見張り、赤い枠を出す所、実演、画面の作り直し。
// 画面の様子（窓・欄の値・ダッシュボードの構成・選択）を短い間隔で見て決める。画面の側には、案内のための仕掛けを足さない。
import { batch, signal } from "@preact/signals-react";
import { status } from "../../core/esri.js";
import { hooks } from "../../core/hooks";
import { sleep } from "../../core/util.js";
import { currentView } from "@/ui/views";
import * as st from "../state";
import { coursesOpen, guiding } from "./open";
import { finish, reach } from "./progress";
import type { Act, Course, Step } from "./types";

/** 今のコースと手順（0 から）。 */
export const now = signal<{ course: Course; at: number } | null>(null);
/** 今の手順ができた（次の手順まで変わらない）。 */
export const reached = signal(false);
/** 違う所を押したときなどの助け。 */
export const wrong = signal("");
/** 赤い枠を出す所と、タスクの番号。 */
export const spot = signal<{ el: Element; n: number } | null>(null);
/** 腕試しのヒントを出している。 */
export const hinted = signal(false);
/** 実演中。hand は指し先（画面の座標）、down は押したところ。 */
export const playing = signal(false);
export const hand = signal<{ x: number; y: number; down: boolean } | null>(null);

const WATCH_MS = 120;
let timer: ReturnType<typeof setInterval> | undefined;
/** 手順を変えた回（実演は、手順が変わったら止まる）。 */
let turn = 0;

export const stepNow = (): Step | null => { const g = now.peek(); return g ? g.course.steps[g.at] : null; };

const nextAct = (s: Step): Act | null => {
  try {
    return s.next?.() ?? null;
  } catch (e) {
    console.error(e);
    return null;
  }
};

/** 見張り（1 回分）。 */
function watch(): void {
  const g = now.peek();
  if (!g) return;
  const s = g.course.steps[g.at];
  // 練習用のダッシュボードを閉じた・ほかのダッシュボードを開いた: 案内も終わる
  if (g.course.practice ? !st.practice.peek() : !s.home && !st.item.peek() && !st.opening.peek()) {
    leave();
    status("チュートリアルを中断。一覧の「チュートリアル」▸「続きから」で再開可能");
    return;
  }
  const here = currentView.peek() === "dashboard";
  const ok = reached.peek() || Boolean(s.done?.());
  const act = ok || !here || (s.hint && !hinted.peek() && !playing.peek()) ? null : nextAct(s);
  const was = spot.peek();
  batch(() => {
    reached.value = ok;
    wrong.value = ok ? "" : s.wrong?.() ?? "";
    if (was?.el !== act?.el || was?.n !== act?.n) spot.value = act ? { el: act.el, n: act.n } : null;
  });
}

/** 開いている窓・大きく出したパネルを閉じる。 */
function closeWindows(): void {
  batch(() => {
    st.editorPanel.value = null;
    for (const w of [st.settingsOpen, st.dataOpen, st.suggestOpen, st.templatesOpen, st.bookmarksOpen, st.shareOpen]) w.value = false;
    st.dataView.value = null;
    st.records.value = null;
    st.maximized.value = null;
  });
}

function enter(course: Course, at: number): void {
  turn++;
  batch(() => {
    now.value = { course, at };
    reached.value = false;
    wrong.value = "";
    spot.value = null;
    hinted.value = false;
    playing.value = false;
    hand.value = null;
  });
  // 前の手順で開いた、読むだけの窓は閉じる
  st.records.value = null;
  st.dataView.value = null;
  course.steps[at].begin?.();
  reach(course.id, at);
}

/** 手順 at のはじめの画面を、はじめから作り直す（戻る・続きから）。本物の記録のコースは、作ったものをそのまま残す。 */
function rebuild(course: Course, at: number): void {
  if (!course.practice) return;
  closeWindows();
  const { steps } = course;
  let from = at;
  while (from > 0 && !steps[from].board) from--;
  steps[from].board?.();
  for (let i = from; i < at; i++) {
    if (i > from && !steps[i].keep) st.clearSelection();
    steps[i].apply?.();
    if (i < at - 1) closeWindows();
  }
  if (at > from && !steps[at].keep) st.clearSelection();
}

/** コースを始める（at: 続きの手順）。編集中のダッシュボードに保存していない変更があれば、先に確かめる。 */
export async function start(course: Course, at = 0): Promise<void> {
  if (!st.practice.peek() && st.editing.peek() && st.dirty.peek() && !(await st.sure("チュートリアルを始める", "編集中のダッシュボードに保存していない変更あり。破棄して始める", "破棄して始める", true))) return;
  coursesOpen.value = false;
  let n = Math.min(Math.max(0, at), course.steps.length - 1);
  // 本物の記録のコース: 途中の画面が残っていなければ、作るところ（手順 2）から。最後の手順は、保存したものを開く
  if (!course.practice && n > 1 && !course.steps[n].board && !course.held?.()) {
    n = 1;
    status("作りかけの画面なし。テンプレートを選ぶところから再開");
  }
  if (!course.practice && (!n || !course.held?.())) {
    await st.close(true);
    course.steps[n].board?.();
  }
  rebuild(course, n);
  enter(course, n);
  guiding.value = true;
  clearInterval(timer);
  timer = setInterval(watch, WATCH_MS);
}

/** 次の手順へ（最後なら終わり）。 */
export function next(): void {
  const g = now.peek();
  if (!g) return;
  if (g.at + 1 >= g.course.steps.length) return complete();
  const s = g.course.steps[g.at + 1];
  if (s.board && g.course.practice) {
    closeWindows();
    s.board();
  } else if (!s.keep) st.clearSelection();
  enter(g.course, g.at + 1);
}

/** 今の手順をできた形にして、次の手順へ。 */
export function skip(): void {
  const g = now.peek();
  if (!g) return;
  if (!reached.peek()) {
    closeWindows();
    g.course.steps[g.at].apply?.();
  }
  next();
}

/** 前の手順へ（その手順のはじめの画面を作り直す）。 */
export function back(): void {
  const g = now.peek();
  if (!g || g.at < 1) return;
  rebuild(g.course, g.at - 1);
  enter(g.course, g.at - 1);
}

function leave(): void {
  turn++;
  clearInterval(timer);
  batch(() => {
    guiding.value = false;
    now.value = null;
    spot.value = null;
    playing.value = false;
    hand.value = null;
  });
}

/** コースを終えた: 「済み」にして、コースを選ぶ窓に戻る。 */
function complete(): void {
  const { course } = now.peek()!;
  finish(course.id);
  leave();
  closeWindows();
  if (course.practice) void st.close(true);
  coursesOpen.value = true;
}

/** 途中でやめる（進み具合は残る）。 */
export function stop(): void {
  const g = now.peek();
  if (!g) return;
  leave();
  closeWindows();
  if (g.course.practice) void st.close(true);
  status("チュートリアルを中断。一覧の「チュートリアル」▸「続きから」で再開可能");
}

// ---- 実演 ------------------------------------------------------------------------------------------

/** 実演の間合い（ミリ秒。テストは短くする）。 */
export const pace = { move: 650, press: 350 };

/** 代わりに操作して見せる（できるか、操作がなくなるまで）。もう一度で止める。 */
export async function play(): Promise<void> {
  if (playing.peek()) {
    playing.value = false;
    return;
  }
  const s = stepNow();
  if (!s) return;
  const mine = turn;
  const on = () => turn === mine && playing.peek();
  playing.value = true;
  let idle = 0;
  while (on() && !reached.peek() && idle < 40) {
    if (s.done?.()) break;
    const act = nextAct(s);
    if (!act) {
      // 窓・メニューが開くのを待つ
      idle++;
      await sleep(100);
      continue;
    }
    idle = 0;
    spot.value = { el: act.el, n: act.n };
    await sleep(60); // 枠が、見える所まで動かすのを待つ
    const box = act.el.getBoundingClientRect();
    const to = act.point?.() ?? { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    hand.value = { ...to, down: false };
    await sleep(pace.move);
    if (!on()) break;
    hand.value = { ...to, down: true };
    await act.run();
    await sleep(pace.press);
  }
  if (turn !== mine) return;
  batch(() => {
    playing.value = false;
    hand.value = null;
  });
}

hooks.tutorial = { pace, now, reached, spot, start, stepNow };
