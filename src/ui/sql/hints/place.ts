// 入力の候補: 入力欄ごとの「候補の元」と、値の候補の機密区分。候補の中身（complete.ts など）を読まないよう、値だけをここに置く。
import { signal } from "@preact/signals-react";
import type { Marking } from "../../../core/classification";
import type { Book } from "./complete";

/** 入力欄の候補の元（候補を出すたびに聞く）。book: SQL の画面のもの（表・つなぐ列・よく使う順）。 */
export type Place = (book: Book) => Book;
/** 欄 → 候補の元（ui/reference/open.ts の sqlField の place。なければ SQL の画面のまま）。 */
export const places = new WeakMap<HTMLTextAreaElement, Place>();

/** 出している値の候補の機密区分（出していなければ null。画面の帯が足す）。 */
export const hintLevel = signal<Marking | null>(null);
