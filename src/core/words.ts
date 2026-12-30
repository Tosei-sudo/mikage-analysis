// 検索の言葉のそろえ方（DOM なし）: 全角・半角、大文字・小文字、かな・カナの違いは無視する。
export const foldText = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
/** 検索の言葉（空白で区切ると、すべて入っているもの）。 */
export const wordsOf = (q: string): string[] => foldText(q).split(/\s+/).filter(Boolean);
