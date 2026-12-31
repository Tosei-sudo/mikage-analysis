// 構成をまとめて入れ替える（元に戻す・やり直す・共通の指標の定義・整える）。
import { status } from "../../core/esri";
import { type Layout, paramsOf, withLayers } from "../model";
import { same } from "../revisions";
import { type Arrange, arrange } from "../arrange";
import { usesSky } from "../../icons/sky";
import { latest } from "../shared-book";
import { stored, layout, editing, dirty, values, selections, maximized, locked, setResult, using } from "./core";
import { endSoft, undoStack, redoStack, holding, syncUndo, remember, change } from "./history";
import { store, full, setData } from "./answers";
import { loadData, relink, fresh } from "./load";
import { schedule, setKept } from "./run";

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
export function swap(given: Layout): void {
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
  endSoft();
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
    status("調整が必要な箇所なし（同じ段から始まるパネルは整列済み）");
    return;
  }
  change({ ...l, panels });
}
