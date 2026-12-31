// 「削除データの復元」の決まり（DOM・窓口なし）: 期間、一覧の言い方と絞り込み、選んだものの名指し。
import { foldText, wordsOf } from "../core/words";
import type { Ids, Line, Row, Type } from "./deleted-api";
import * as m from "./model";

/** 選べる期間（日。0 はすべて）。 */
export const PERIODS: readonly [number, string][] = [[7, "7 日"], [30, "30 日"], [90, "90 日"], [365, "1 年"], [0, "すべて"]];
export const TYPE_WORD: Record<Type, string> = { record: "観測記録", unseen: "不可範囲", wrong: "誤検出" };
/** MIKAGE が一度に受ける数。 */
export const AT_ONCE = 5000;

/** 1 回の「削除」の目印（一部を復元しても変わらない）。 */
export const keyOf = (x: Line): string => `${x.type} ${x.at} ${x.by} ${x.team}`;
export const sizeOf = (x: Line): number => x.records.length + x.areas.length;
/** 削除した人（"" は不明）。 */
export const personOf = (x: Pick<Line, "by" | "team">): string => (x.by && x.team ? `${x.by}（${x.team}）` : x.by);

const NAMED = 3;
/** 名前の並び（3 つまで。残りは「ほか n」）。 */
export const some = (list: readonly string[]): string => list.slice(0, NAMED).join("・") + (list.length > NAMED ? ` ほか ${m.count(list.length - NAMED)}` : "");
/** 見出し: 記録は対象物の名前、不可範囲は理由。 */
export function titleOf(x: Line): string {
  if (x.type === "record") return some(x.names) || "（名前なし）";
  return x.type === "unseen" ? some(x.kinds) || "理由なし" : some(x.images) || "画像なし";
}
/** 見出しの下: 分類（1 つなら道筋ごと、いくつもあれば名前だけ。見出しと同じものは省く）と画像。 */
export function aboutOf(x: Line): string {
  const kinds = x.type !== "record" ? [] : x.kinds.length === 1 ? x.kinds.map(m.shown) : x.kinds.map(m.leafOf);
  const image = x.type === "wrong" ? "" : x.images.length > 1 ? `画像 ${m.count(x.images.length)} 枚` : x.images[0] ?? "";
  return [some([...new Set(kinds)].filter((k) => !x.names.includes(k))), image].filter(Boolean).join("　");
}
/** 件数の言い方（「3 件」「1 件と記録 4 件」）。 */
export const countWord = (x: Line): string => (x.type === "record" ? `${m.count(x.records.length)} 件` : `${m.count(x.areas.length)} 件${x.records.length ? `と記録 ${m.count(x.records.length)} 件` : ""}`);

/** 絞り込み。who: 削除した人（null はすべて、"" は不明）。 */
export interface Narrow { type: Type | ""; who: string | null; text: string }
export function narrowed(lines: readonly Line[], { type, who, text }: Narrow): Line[] {
  const words = wordsOf(text);
  return lines.filter((x) => (!type || x.type === type) && (who === null || personOf(x) === who)
    && (!words.length || ((all) => words.every((w) => all.includes(w)))(foldText([TYPE_WORD[x.type], ...x.names, ...x.kinds, ...x.images].join("\n")))));
}
/** 削除した人の候補（多い順。不明は最後）。now: 今選んでいる人（期間を変えて 0 件になっても残す）。 */
export function peopleIn(lines: readonly Line[], now: string | null): { who: string; count: number }[] {
  const by = new Map<string, number>(now === null ? [] : [[now, 0]]);
  for (const x of lines) by.set(personOf(x), (by.get(personOf(x)) ?? 0) + 1);
  return [...by].map(([who, count]) => ({ who, count })).sort((a, b) => (a.who === "" ? 1 : b.who === "" ? -1 : b.count - a.count || a.who.localeCompare(b.who, "ja")));
}

/** 一度に聞く分（不可範囲・誤検出から先に）。 */
export function firstOf({ records, areas }: Ids, most = AT_ONCE): Ids {
  const first = areas.slice(0, most);
  return { areas: first, records: records.slice(0, most - first.length) };
}
/** 選んだものの名指し。 */
export const idsOf = (rows: readonly Row[], picks: ReadonlySet<string>): Ids => {
  const mine = rows.filter((r) => picks.has(r.id) && !r.why);
  return { records: mine.filter((r) => r.type === "record").map((r) => r.id), areas: mine.filter((r) => r.type !== "record").map((r) => r.id) };
};
/** 行の中身の言い方（活動・不可の理由・メモ）。 */
export const saidIn = (r: Row): string => [r.activity, r.unseen ? (r.type === "record" ? `不可（${r.unseen}）` : r.unseen) : "", r.note].filter(Boolean).join("　");
