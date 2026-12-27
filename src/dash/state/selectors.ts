// 条件のパネルの選択を作る（はじめの値・リンクの値・日付の決まった範囲・分類のツリー）。
import { type Selection, isSatColumn } from "../link";
import { type Layout, type Panel, type SelValue, isTreeMode, paramsOf } from "../model";
import { isEmpty, selectorFromText, selectorKey, selectorLabel, selectorText, selectorWhere, selectorWithin, selectorZone } from "../selector";
import * as masters from "../masters";
import { COLUMN_NAMES, guessColumn } from "../trees";
import { layout, selections } from "./core";
import { store, timeColumnOf } from "./answers";

/** 条件のパネルの選択（データを絞るとき。値がなければ null）。 */
export function selectorSelection(p: Panel, v: SelValue | null): Selection | null {
  const s = p.selector;
  if (!s || s.param || !p.data || isEmpty(v)) return null;
  const m = { ...masters.context(), columns: store.columns(p.data), time: timeColumnOf(p.data) };
  const zone = selectorZone(s, v);
  if (zone) return { panel: p.id, data: p.data, dims: [], tuples: [], where: "", label: selectorLabel(s, v, m, p.title), pick: v!, zone };
  const where = selectorWhere(s, v, Date.now(), m);
  const within = selectorWithin(s, v, m);
  return where ? { panel: p.id, data: p.data, dims: [s.column], tuples: [], where, label: selectorLabel(s, v, m, p.title), pick: v!, ...(within ? { within } : {}) } : null;
}

/** 分類の列を行・列にしたクロス集計表か（並びを分類体系の順に）。 */
export const crossesTaxonomy = (p: Panel) => Boolean(p.cross && [...p.cross.rows, ...p.cross.cols].some((d) => d.depth || guessColumn([d.column], COLUMN_NAMES.taxonomy)));

/** 衛星名でつないだデータがあるか（衛星名の対応表の別名・衛星のシリーズで比べる: 衛星カタログを読む）。 */
export const satLinked = () => layout.peek().links.some((l) => !l.spatial && isSatColumn(l.fromColumn) && isSatColumn(l.toColumn));

/** 分類のツリー・衛星の選択の条件を作り直す（基礎情報・データの列が変わったとき）。変わったか。 */
export function refreshTrees(): boolean {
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
export function initialSelections(l: Layout, given: Record<string, string> = {}): Selection[] {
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
export function selectorLinkValues(): Record<string, string> {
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
export function refreshPresets(): void {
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
