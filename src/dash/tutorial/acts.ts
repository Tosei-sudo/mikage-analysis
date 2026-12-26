// 「次にする操作」を、画面の今の様子から決める部品（赤い枠・実演・自動のテストが同じものを使う）。
// 操作はふつうの部品（ボタン・選ぶ欄・入力欄）を押す・選ぶ。グラフの棒・ドラッグだけは、同じ結果を state.ts の関数で作る。
import { hooks } from "../../core/hooks";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import * as st from "../state";
import { KIND_LABEL, type Panel, type PanelKind } from "../model";
import type { Act } from "./types";

// ---- 探す ------------------------------------------------------------------------------------------

const shown = (e: Element): boolean => e.getClientRects().length > 0;

/** 見えている要素（なければ null）。 */
export function find(selector: string, root: ParentNode = document): HTMLElement | null {
  for (const e of root.querySelectorAll<HTMLElement>(selector)) if (shown(e)) return e;
  return null;
}

/** 言葉がちょうど同じ、見えている要素。 */
export function findText(selector: string, text: string, root: ParentNode = document): HTMLElement | null {
  for (const e of root.querySelectorAll<HTMLElement>(selector)) if (e.textContent?.trim() === text && shown(e)) return e;
  return null;
}

/** 出ている窓（チュートリアルのものは除く）と、その題。 */
export function openWindow(): { el: HTMLElement; title: string } | null {
  const el = find("[data-slot=dialog-content]");
  return el ? { el, title: el.querySelector("[data-slot=dialog-title]")?.textContent?.trim() ?? "" } : null;
}

/** 欄の値（名前は aria-label）。 */
export const fieldValue = (label: string, root: ParentNode): string | null => (find(`[aria-label="${label}"]`, root) as HTMLInputElement | HTMLSelectElement | null)?.value ?? null;

export const panelEl = (p: Panel | undefined): HTMLElement | null => (p ? find(`section[data-panel="${p.id}"]`) : null);

// ---- 操作する ----------------------------------------------------------------------------------------

/** 押す（メニューは pointerdown で開き、項目は click で選ばれる）。 */
export function press(el: HTMLElement): void {
  const { x, y, width, height } = el.getBoundingClientRect();
  const at = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", clientX: x + width / 2, clientY: y + height / 2 };
  el.dispatchEvent(new PointerEvent("pointerdown", at));
  el.dispatchEvent(new PointerEvent("pointerup", at));
  el.click();
}

function setValue(el: HTMLInputElement | HTMLSelectElement, value: string, event: string): void {
  // React は、部品の値を書き換えたことを元の setter で見る
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(event, { bubbles: true }));
}

export const click = (n: number, el: HTMLElement | null): Act | null => (el ? { n, el, run: () => press(el) } : null);

/** 選ぶ欄・入力欄に入れる（もう入っていれば null）。 */
export function put(n: number, label: string, value: string, root: ParentNode): Act | null {
  const el = find(`[aria-label="${label}"]`, root) as HTMLInputElement | HTMLSelectElement | null;
  if (!el || el.value === value) return null;
  return { n, el, run: () => { el.focus(); setValue(el, value, el instanceof HTMLSelectElement ? "change" : "input"); } };
}

// ---- 流れ ------------------------------------------------------------------------------------------

/** 関係のない窓・大きく出したパネルを、先に閉じる（なければ null）。ok は今使う窓の題。 */
export function clear(n: number, ok = ""): Act | null {
  const w = openWindow();
  if (w && w.title !== ok) return click(n, findText("button", "やめる", w.el) ?? find("[data-slot=dialog-close]", w.el));
  if (!w && st.maximized.peek()) return click(n, find(".dashBig [aria-label='元の大きさに戻す']"));
  return null;
}

/** 編集中でなければ「編集」を押す。 */
const edit = (n: number): Act | null => (st.editing.peek() ? null : click(n, find("#dashEdit")));

/** メニュー（opener で開く）の項目を選ぶ。 */
export function menu(n: number, opener: HTMLElement | null, item: string, at = n): Act | null {
  const it = findText("[role=menu] [role=menuitem]", item);
  return it ? click(at, it) : click(n, opener);
}

/** 欄: タスクの番号・欄の名前・入れる値。 */
export type Field = [n: number, label: string, value: string];

/** 上の欄の「設定…」の窓で値を入れて「反映」。 */
export function settings(open: number, fields: Field[], apply: number): Act | null {
  const first = clear(open, "ダッシュボードの設定") ?? edit(open);
  if (first) return first;
  const w = openWindow();
  if (!w) return click(open, findText(".dashBar button", "設定…"));
  for (const [n, label, value] of fields) {
    const a = put(n, label, value, w.el);
    if (a) return a;
  }
  return click(apply, findText("[data-slot=dialog-footer] button", "反映", w.el));
}

/**
 * パネルを作る・直す: 「パネルを追加 ▸ 種類」（fix があればそのパネルの「…」▸「編集…」）→ 欄 → 「反映」。
 * mine: 直してはいけないほかのパネル（前の手順で作ったもの）の窓が開いていたら閉じる。
 */
export function panelWindow(o: { open: number; pick?: number; kind: PanelKind; fields: Field[]; apply: number; fix?: Panel; mine?: (p: Panel) => boolean }): Act | null {
  const first = clear(o.open, "パネルの編集") ?? edit(o.open);
  if (first) return first;
  const w = openWindow();
  const now = st.editorPanel.peek();
  if (!w || !now) {
    if (o.fix) return menu(o.open, find("button[aria-label$='の操作']", panelEl(o.fix) ?? document.createElement("div")), "編集…", o.pick);
    return menu(o.open, find("#dashAddPanel"), KIND_LABEL[o.kind], o.pick);
  }
  if (o.mine?.(now)) return click(o.open, findText("[data-slot=dialog-footer] button", "やめる", w.el));
  for (const [n, label, value] of [[o.pick ?? o.open, "種類", o.kind] as Field, ...o.fields]) {
    const a = put(n, label, value, w.el);
    if (a) return a;
  }
  return click(o.apply, find("#panelApply", w.el));
}

/** パネルの中で、1 列目の値が values の印（棒・点）・行を選ぶ（いくつもは、ドラッグで範囲を選んだのと同じ）。 */
export function mark(n: number, p: Panel | undefined, values: string[]): Act | null {
  const first = clear(n);
  if (first) return first;
  const el = panelEl(p);
  if (!p || !el) return null;
  const rows = (st.results.peek()[p.id]?.answer?.rows ?? []).flatMap((r, i) => (values.includes(String(r[0])) ? [i] : []));
  return {
    n, el,
    run: () => { if (rows.length) st.selectRows(p, rows, false, rows.length > 1); },
    point: () => {
      const at = rows[rows.length - 1] ?? -1;
      const f = (hooks.chart as { markAt?: (e: Element, s: string, i: number) => { x: number; y: number } | null } | undefined)?.markAt;
      return (at >= 0 && f?.(el, "v0", at)) || null;
    },
  };
}

// ---- できたかを見る ------------------------------------------------------------------------------------

/** 練習用のデータから作ったグラフ（項目・まとめ方がちょうど同じもの）。 */
export const chartOf = (group: string, time = ""): Panel | undefined => st.layout.peek().panels.find((p) => p.kind === "chart" && p.data && p.build?.group === group && p.build.time === time && p.build.measure === "count" && !p.build.records);
export const kindOf = (kind: PanelKind): Panel | undefined => st.layout.peek().panels.find((p) => p.kind === kind);
/** p で選んだ値（選んでいなければ空）。 */
export function picked(p: Panel | undefined): SqlValue[] {
  const s = p && st.selections.peek().find((x) => x.panel === p.id);
  return s && !s.not ? s.tuples.map((t) => t[0]) : [];
}
/** もう作ったグラフのどれとも項目が違うグラフ（項目を間違えたもの）。known: 作ってあるはずのもの。 */
export const strayChart = (known: (Panel | undefined)[]): Panel | undefined => st.layout.peek().panels.find((p) => p.kind === "chart" && !known.some((k) => k?.id === p.id));
/** グラフの項目の言葉（「撮像日時（年ごと）」など。助けの文に）。 */
export const groupName = (p: Panel): string => p.build?.group || "未選択";
