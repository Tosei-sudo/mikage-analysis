// 詳細の続き: 属性の並び（計画・作業時間）、本文とコメントの間（承認・サブチケット・つながり・作業時間）、「…」のメニューの項目。
import type { Whole } from "../api";

export interface MoreProps { whole: Whole; reload: () => Promise<void> }

export function DetailFacts(_: MoreProps) {
  return null;
}
export function DetailSections(_: MoreProps) {
  return null;
}
/** DropdownMenuItem を並べて返す。 */
export function DetailMenu(_: { whole: Whole }) {
  return null;
}
