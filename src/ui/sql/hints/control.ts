// 入力の候補の一覧の動き: 打つたびに候補を作り、↑↓・Tab・Enter・Esc・Ctrl+Space を受ける。相手は SQL・SPARQL の入力欄（data-sql-field）すべて。
// 欄はそのままの textarea（色分け・リファレンス・AOI と同じもの）で、一覧だけを上に重ねる。入れるのは type()（打ったのと同じに。Ctrl+Z で戻る）。
import { signal } from "@preact/signals-react";
import { part } from "../../../core/parts";
import { FIELD, fieldLang, type } from "../../reference/open";
import * as st from "../state";
import { guessColumns } from "../words";
import { book, levelDuring, readWeights } from "./book";
import { type Found, type Item, complete } from "./complete";
import { hintLevel, places } from "./place";
import { sparqlComplete } from "./sparql";

export interface Shown {
  area: HTMLTextAreaElement;
  found: Found;
  /** 一覧を出す所（書きかけの語の頭。画面の位置と、行の高さ）。 */
  x: number;
  y: number;
  h: number;
}
export const shown = signal<Shown | null>(null);
/** 選んでいる候補の番号。 */
export const at = signal(0);
/** 語 → 1 行の説明（リファレンスから。見張りを始めるときに読む）。 */
export const shorts = signal<typeof import("../../../reference/shorts").SHORTS | null>(null);
/** ↑↓ で選んだか・Ctrl+Space で出したか（打った字がなくても、Enter で入れる）。 */
let chosen = false;

/** 文字の並びを決める、見た目の項目。 */
const SAME = ["fontFamily", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "tabSize", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderTopWidth", "borderRightWidth", "borderBottomWidth",
  "borderLeftWidth", "overflowWrap", "textIndent"] as const;
/** 入力欄の i 文字目の、画面の位置（同じ見た目の写しを作って測る）。欄の外へ流れていれば null。 */
function spot(a: HTMLTextAreaElement, i: number): { x: number; y: number; h: number } | null {
  const copy = document.createElement("div");
  const style = getComputedStyle(a);
  for (const k of SAME) copy.style[k] = style[k];
  const edges = parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth);
  Object.assign(copy.style, { position: "absolute", visibility: "hidden", whiteSpace: "pre-wrap", boxSizing: "border-box", width: `${a.clientWidth + edges}px`, top: "0", left: "0" });
  copy.textContent = a.value.slice(0, i);
  const mark = document.createElement("span");
  mark.textContent = a.value.slice(i) || ".";
  copy.append(mark);
  document.body.append(copy);
  const box = a.getBoundingClientRect();
  const h = parseFloat(style.lineHeight) || 20;
  const [x, y] = [box.left + mark.offsetLeft - a.scrollLeft, box.top + mark.offsetTop - a.scrollTop];
  copy.remove();
  return y + h < box.top || y > box.bottom ? null : { x, y, h };
}

export function close(): void {
  if (!shown.peek()) return;
  shown.peek()!.area.removeAttribute("aria-activedescendant");
  shown.value = null;
  hintLevel.value = null;
}

/** 欄の今のカーソルの所の候補。 */
function foundIn(a: HTMLTextAreaElement): Found {
  const caret = a.selectionStart;
  if (fieldLang(a) === "sparql") return sparqlComplete(a.value, caret, st.tables.peek().flatMap((t) => st.columnsOf.peek()[t.name] ?? guessColumns(t)));
  const place = places.get(a);
  const [found, level] = levelDuring(() => complete(a.value, caret, place ? place(book()) : book()));
  hintLevel.value = found.items.some((x) => x.kind === "value") ? level : null;
  return found;
}

/** 候補を出す（なければ閉じる）。asked: Ctrl+Space で。 */
function show(a: HTMLTextAreaElement, asked = false): void {
  const found = a.selectionStart === a.selectionEnd ? foundIn(a) : null;
  const where = found?.items.length ? spot(a, found.start) : null;
  if (!found || !where) return close();
  chosen = asked;
  at.value = 0;
  shown.value = { area: a, found, ...where };
}

/** 続けて次の候補を出すもの（句のあと・関数の括弧・別名. ・接頭辞:）。 */
const goesOn = (x: Item): boolean => x.kind === "keyword" || /[(.:]$/.test(x.text);
let putting = false;
/** i 番目の候補を入れる。 */
export function accept(i: number): void {
  const now = shown.peek();
  const x = now?.found.items[i];
  if (!now || !x) return;
  close();
  const { area, found } = now;
  const space = x.kind === "keyword" && !/[(*]$/.test(x.text) && !/^\s/.test(area.value.slice(found.end)) ? " " : "";
  putting = true;
  try {
    type(area, found.start, found.end, x.text + space);
  } finally {
    putting = false;
  }
  if (goesOn(x)) requestAnimationFrame(() => { if (document.activeElement === area) show(area); });
}

function onInput(e: Event): void {
  const a = fieldOf(e);
  if (!a || putting) return;
  if (e.type === "compositionend") return show(a);
  const { inputType = "", data = "", isComposing } = e as InputEvent;
  if (isComposing) return close(); // 変換の候補と重ねない
  const typed = inputType === "insertText" && data?.length === 1 && data !== "\n";
  if (!typed && !inputType.startsWith("deleteContent")) return close(); // 貼り付け・元に戻す・改行
  // 語を打っている途中か、区切りを打ったとき。消したあとは、語が残っているときだけ
  const before = a.value.slice(0, a.selectionStart);
  if (typed ? /[\p{L}\p{M}\p{N}_ (.,=<>'":?$;{]$/u.test(before) : /[\p{L}\p{M}\p{N}_:?]$/u.test(before)) show(a);
  else close();
}

const fieldOf = (e: Event): HTMLTextAreaElement | null => (e.target instanceof HTMLTextAreaElement && e.target.matches(FIELD) && !e.target.readOnly ? e.target : null);

/** ↑↓・PageUp・PageDown で動く数。 */
const STEPS: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
/** 一覧が受けるキー（受けたら true。欄にも窓にも渡さない）。 */
function take(e: KeyboardEvent, a: HTMLTextAreaElement): boolean {
  const plain = !e.ctrlKey && !e.altKey && !e.metaKey;
  if (e.ctrlKey && e.key === " ") {
    show(a, true);
    return true;
  }
  const now = shown.peek();
  if (!now || now.area !== a) return false;
  const { items, whole, start, end } = now.found;
  if (plain && !e.shiftKey && e.key in STEPS) {
    const [step, last] = [STEPS[e.key], items.length - 1];
    const next = at.peek() + step;
    at.value = Math.abs(step) === 1 ? (next + items.length) % items.length : Math.max(0, Math.min(last, next));
    chosen = true;
    return true;
  }
  if (e.key === "Escape") {
    close();
    return true;
  }
  if (plain && !e.shiftKey && (e.key === "Tab" || (e.key === "Enter" && (chosen || (end > start && !whole))))) {
    accept(at.peek());
    return true;
  }
  if (["Enter", "Tab", "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) close();
  return false;
}
function onKey(e: KeyboardEvent): void {
  const a = fieldOf(e);
  if (!a || e.isComposing || !take(e, a)) return;
  e.preventDefault();
  e.stopImmediatePropagation();
}

/** 欄か、欄のまわりが流れたら、一覧も動かす。 */
function onScroll(e: Event): void {
  const now = shown.peek();
  if (!now || !(e.target instanceof Node) || !e.target.contains(now.area)) return;
  const where = spot(now.area, now.found.start);
  if (where) shown.value = { ...now, ...where };
  else close();
}
const onPress = (e: Event): void => { if (e.target === shown.peek()?.area) close(); };

/** 見張りを始める（一覧の部品が出ている間。はじめて入力欄を使ったときから）。キーは、窓の Esc より先に受ける。 */
export function watchHints(): () => void {
  readWeights();
  if (!shorts.peek()) void part(() => import("../../../reference/shorts")).then((m) => { shorts.value = m.SHORTS; }, () => {});
  const pairs: [EventTarget, string, (e: never) => void, boolean][] = [
    [document, "input", onInput, false], [document, "compositionend", onInput, false], [window, "keydown", onKey, true], [document, "focusout", close, false],
    [document, "pointerdown", onPress, true], [document, "scroll", onScroll, true], [window, "resize", close, false],
  ];
  for (const [on, name, f, capture] of pairs) on.addEventListener(name, f as EventListener, capture);
  return () => {
    close();
    for (const [on, name, f, capture] of pairs) on.removeEventListener(name, f as EventListener, capture);
  };
}
