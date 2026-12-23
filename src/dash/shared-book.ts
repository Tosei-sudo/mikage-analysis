// 共通の指標の今の定義（読んだもの）。決まりは shared.ts、画面の動きは shared-state.ts。state.ts も読むので、ここは状態を持つだけ。
import { signal } from "@preact/signals-react";
import * as api from "./api";
import type { Layout } from "./model";
import { type SharedBook, applyShared } from "./shared";

/** 今の定義（null はまだ読んでいない・読めたことがない）。 */
export const book = signal<SharedBook | null>(null);
/** 読めなかった理由（"" は読めた）。読めない間は、ダッシュボードの控えで計算する。 */
export const bookError = signal("");

/** 続けて使うとき（ダッシュボードを開いてすぐの計算など）、読み直さない間。「更新」を押せば今の定義になるように短く。 */
const KEEP = 2_000;
let at = 0;
let asking: Promise<void> | null = null;

/** 定義を読む（1 度に 1 つ。keep ミリ秒の間に読んだものがあれば、それを使う）。失敗しても投げない（bookError に）。 */
export function readBook(keep: number = KEEP): Promise<void> {
  if (asking) return asking;
  if (at && Date.now() - at < keep) return Promise.resolve();
  const was = at;
  // 待つ間に保存していれば（putBook）、その答えのほうが新しい
  asking = api.metrics().then((b) => { if (at === was) putBook(b); }, (e: unknown) => { bookError.value = (e as Error).message; }).finally(() => { asking = null; });
  return asking;
}

/** 読んだ・保存した答えの定義に。 */
export function putBook(b: SharedBook): void {
  at = Date.now();
  book.value = b;
  bookError.value = "";
}

/** 控えを今の定義に（まだ読んでいない・変わらなければ、同じ l）。 */
export const latest = (l: Layout): Layout => (book.peek() ? applyShared(l, book.peek()!.items) : l);
