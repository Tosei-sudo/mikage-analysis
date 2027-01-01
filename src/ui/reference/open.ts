// リファレンス（右の欄）を開いているか・何を出すか・例を入れる入力欄。本文と画面（ReferencePane.tsx）は、はじめて開くときに読む。
// SQL・SPARQL の入力欄には {...sqlField("欄の名前", 言語)} を付ける: F1 で開き、最後に使った欄に例を入れる。
import { computed, signal } from "@preact/signals-react";
import type { Lang } from "../../reference/types";
import { insertAt } from "../aoi/insert";
import { type Place, places } from "../sql/hints/place";

/** 開いているか。 */
export const referenceOpen = signal(false);
/** 開くときに出すもの（欄が本文を読んでから引く）: カーソルの所・エラーの文・項目。null はそのまま。 */
export type Ask = { text: string; caret: number } | { error: string } | { id: string };
export const ask = signal<Ask | null>(null);
/** 出している本（SQL か SPARQL）。 */
export const lang = signal<Lang>("sql");
/** 検索の言葉。 */
export const words = signal("");
/** たどった項目（最後が今の項目。空なら一覧）。 */
export const trail = signal<string[]>([]);

export const FIELD = "textarea[data-sql-field]";
/** 入力欄の印。kind="expr": 式だけの欄（例の文は入れず、部分だけ）。place: 入力の候補の元（ui/sql/hints。なければ設定ファイルの表）。 */
export const sqlField = (name: string, l: Lang, kind?: "expr", place?: Place) => ({
  "data-sql-field": name, "data-sql-lang": l, "data-sql-kind": kind, ...(place ? { ref: (a: HTMLTextAreaElement | null) => { if (a) places.set(a, place); } } : {}),
});
export const fieldLang = (a: HTMLTextAreaElement): Lang => (a.dataset.sqlLang === "sparql" ? "sparql" : "sql");

/** 最後に使った入力欄。 */
const used = signal<HTMLTextAreaElement | null>(null);
/** 入力欄を 1 度でも使ったか（入力の候補の一覧を読む）。 */
export const fieldUsed = computed(() => used.value !== null);
/** 入力欄が替わったことの印（窓を閉じた・画面を替えたあとに、欄が見直す）。 */
export const fieldTick = signal(0);

/** 例を入れる入力欄: 最後に使った欄が見えていればそれ、なければ見えている最初の欄（書き換え不可の欄は除く）。 */
export function field(): HTMLTextAreaElement | null {
  void fieldTick.value;
  const ok = (a: HTMLTextAreaElement | null) => Boolean(a?.isConnected && a.offsetParent && !a.readOnly && !a.disabled);
  if (ok(used.value)) return used.value;
  return [...document.querySelectorAll<HTMLTextAreaElement>(FIELD)].find(ok) ?? null;
}
export const fieldName = (a: HTMLTextAreaElement): string => a.dataset.sqlField || a.getAttribute("aria-label") || "";

/** 本を替える（検索の言葉は残す）。 */
export function turnTo(l: Lang): void {
  if (lang.value === l) return;
  lang.value = l;
  trail.value = [];
}

/** l: 本。なければ入力欄の言語（入力欄もなければ、そのまま）。 */
export function openReference(what: Ask | null = null, area: HTMLTextAreaElement | null = null, l: Lang | null = area && fieldLang(area)): void {
  if (area) used.value = area;
  if (l) turnTo(l);
  if (what) ask.value = what;
  referenceOpen.value = true;
}
export function closeReference(): void {
  referenceOpen.value = false;
  const a = field();
  if (a?.offsetParent) a.focus();
}

/**
 * 入力欄の start〜end を text に替える（打ったのと同じに。欄の onChange が走り、Ctrl+Z でも戻る）。
 * caret: 入れたあとのカーソル（なければ入れた文字の後ろ）。
 */
export function type(a: HTMLTextAreaElement, start: number, end: number, text: string): void {
  a.focus();
  a.setSelectionRange(start, end);
  const before = a.value;
  // execCommand は、打ったのと同じ記録（Ctrl+Z）が残るただ 1 つの方法。使えなければ値を直に
  if (!document.execCommand?.("insertText", false, text) || (a.value === before && before.slice(start, end) !== text)) {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(a, before.slice(0, start) + text + before.slice(end));
    a.dispatchEvent(new Event("input", { bubbles: true }));
    a.setSelectionRange(start + text.length, start + text.length);
  }
}

/** カーソルの所（選んだ文字の代わり）に部分を入れる。前後の空白は補う。 */
export function put(a: HTMLTextAreaElement, part: string): void {
  const [start, end] = [a.selectionStart, a.selectionEnd];
  const next = insertAt(a.value, start, end, part);
  type(a, start, end, next.sql.slice(start, next.caret));
}
/** 欄の文をすべて替える。 */
export const replaceAll = (a: HTMLTextAreaElement, text: string): void => type(a, 0, a.value.length, text);

/** F1（SQL・SPARQL の入力欄で）: カーソルの所の語を開く。使った欄を覚える。App が 1 回呼ぶ。 */
export function watchFields(): () => void {
  const at = (e: Event) => (e.target instanceof HTMLTextAreaElement && e.target.matches(FIELD) ? e.target : null);
  const onKey = (e: KeyboardEvent) => {
    const a = e.key === "F1" ? at(e) : null;
    if (!a) return;
    e.preventDefault();
    openReference({ text: a.value, caret: a.selectionStart }, a);
  };
  const onFocus = (e: FocusEvent) => {
    const a = at(e);
    if (a && !a.readOnly) used.value = a;
  };
  document.addEventListener("keydown", onKey);
  document.addEventListener("focusin", onFocus);
  return () => {
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("focusin", onFocus);
  };
}
