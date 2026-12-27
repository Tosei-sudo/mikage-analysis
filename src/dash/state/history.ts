// 元に戻す・やり直すの覚えと、構成を変える入口（change・soft・together）。
import type { Layout } from "../model";
import { layout, editing, dirty, lookPanel, undoState } from "./core";

const HISTORY_MAX = 60;
export const undoStack: Layout[] = [];
export const redoStack: Layout[] = [];
/** 運んでいる間・まとめて変える間は、変えるたびに覚えない（はじめに 1 度だけ）。 */
export let holding = false;

export function syncUndo(): void {
  undoState.value = { undo: undoStack.length, redo: redoStack.length };
}

export function clearHistory(): void {
  lookPanel.value = "";
  softKey = "";
  undoStack.length = 0;
  redoStack.length = 0;
  holding = false;
  syncUndo();
}

export function remember(): void {
  softKey = "";
  undoStack.push(layout.peek());
  if (undoStack.length > HISTORY_MAX) undoStack.shift();
  redoStack.length = 0;
  syncUndo();
}

export function change(next: Layout): void {
  if (editing.peek() && !holding) remember();
  layout.value = next;
  dirty.value = true;
}

/** 右の欄のつまみ・色の窓のように続けて変わるもの: 同じ所を続けて変えている間は 1 つの変更に。 */
export let softKey = "";
/** 続けて変えるのを終える（次の変更は別の変更に）。 */
export const endSoft = (): void => { softKey = ""; };
let softAt = 0;
const SOFT_MS = 1200;
export function soft(key: string, next: Layout): void {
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
export function together(work: () => void): void {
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
