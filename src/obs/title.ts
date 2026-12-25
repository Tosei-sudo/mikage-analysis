// 対象物を 1 つの文字で言うときの決まり: いちばん細かい分類名(名前)（「いずも型(かが)」）。
// MIKAGE の core/obs/thing_title.py と同じ決め方（通報・観測記録の地図・報告書の地図・書き出しと、ここの地図の名札）。
// 種別の列が隣にある一覧・表は、名前だけのまま。

/** 名前を付けずに記録した対象物の名前（MIKAGE が入れる）。 */
const NAMELESS = "対象物";

/** 分類の道（「船舶 > 貨物船」→ ["船舶", "貨物船"]）。 */
export const pathOf = (kind: string): string[] => String(kind ?? "").split(/\s*[>›＞]\s*/).map((s) => s.trim()).filter(Boolean);

/**
 * 種別（「船舶 > 護衛艦 > いずも型」）と名前 → 「いずも型(かが)」。自分の名前がない（空・「対象物」・分類の名前のまま）なら分類名だけ、
 * 名前に分類名が入っていれば（「乗用車-12」）名前だけ、種別がなければ名前だけ。
 */
export function titleOf(kind: string, name: string): string {
  const path = pathOf(kind);
  const own = name.trim();
  const leaf = path.at(-1);
  if (!leaf) return own;
  if (!own || own === NAMELESS || path.includes(own)) return leaf;
  return own.includes(leaf) ? own : `${leaf}(${own})`;
}
