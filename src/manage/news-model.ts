// 「新しく増えた項目」の画面の決まり（DOM・窓口なし）: 絞り込み、似た名前、同じ段のほかのもの、次に開く項目。
import type { Item, Kept, Type } from "./news-api";
import { type Node, type Thing, type Tree, keyOf as keyOfPath, leafOf } from "./model";
import { type Alike, type Group, alikeTo } from "./similar";

export const TYPE_WORD: Record<Type, string> = { class: "分類", word: "活動", member: "個体" };
export const HOW_WORD: Record<Kept["how"], string> = { keep: "このまま", merge: "統合で残した", made: "「データ管理」で作成" };
export const keyOf = (i: Pick<Item, "type" | "id">): string => `${i.type}:${i.id}`;

/** 一覧の 1 行。t: 今の分類・活動・個体（記録の件数などを持つ。一覧をまだ読んでいなければない）、alike: 似た名前のもの。 */
export interface Row<I extends Item = Item> { key: string; i: I; t?: Thing; alike: Alike<Thing>[] }
/** 種類ごとの、今あるものと似た名前の組。 */
export interface Lookup { thing: (i: Item) => Thing | undefined; groups: (i: Item) => readonly Group<Thing>[] }

export function rowsOf<I extends Item>(items: readonly I[], at: Lookup): Row<I>[] {
  return items.map((i) => {
    const t = at.thing(i);
    return { key: keyOf(i), i, t, alike: t ? alikeTo(at.groups(i), t) : [] };
  });
}

export interface Filter { type: Type | ""; plain: boolean }
/** 絞り込んだ行（plain: 似た名前のないものだけ）。 */
export const shownOf = <R extends Row>(rows: readonly R[], f: Filter): R[] => rows.filter((r) => (!f.type || r.i.type === f.type) && (!f.plain || !r.alike.length));

/** 開く項目: 選んだもの。なくなっていれば、選んだときにその次にあったもの（trail の順に、残っているもの）。 */
export const currentOf = <R extends Row>(rows: readonly R[], trail: readonly string[]): R | undefined => {
  const by = new Map(rows.map((r) => [r.key, r]));
  return trail.map((k) => by.get(k)).find(Boolean) ?? rows[0];
};
/** 選んだときの、次に開く順（それから下、なければ上へ）。 */
export function trailOf(rows: readonly Row[], key: string): string[] {
  const keys = rows.map((r) => r.key);
  const at = keys.indexOf(key);
  return at < 0 ? [key] : [...keys.slice(at), ...keys.slice(0, at).reverse()];
}

/** 同じ段のほかの分類（上の分類が同じもの。似た名前に出したものは除く）。記録の多い順。 */
export function besidesClass(tree: Tree, n: Node, alike: readonly Alike<Thing>[]): Thing[] {
  const up = keyOfPath(n.path.slice(0, -1));
  return besides((n.above ? n.above.below : tree.roots).filter((x) => keyOfPath(x.path.slice(0, -1)) === up), n, alike);
}
/** 同じ大分類のほかの活動・同じ分類のほかの個体。 */
export function besides(list: readonly Thing[], t: Thing, alike: readonly Alike<Thing>[]): Thing[] {
  const out = new Set([t.id, ...alike.map((a) => a.n.id)]);
  return list.filter((x) => !out.has(x.id)).sort((a, b) => b.rows - a.rows);
}
/** 「「船舶」のほかの分類」。 */
export const besidesWord = ({ type, kind }: Item): string => (kind ? `「${leafOf(kind)}」のほかの${TYPE_WORD[type]}` : "ほかの大分類");

/** 使っている人の言い方（「佐藤 11・高橋 3・ほか 2 人」）。 */
export function peopleWord(people: readonly { name: string; rows: number }[], first = 3): string {
  const [most, more] = [people.slice(0, first), people.length - first];
  return [...most.map((p) => `${p.name || "不明"} ${p.rows.toLocaleString("ja-JP")}`), ...(more > 0 ? [`ほか ${more} 人`] : [])].join("・");
}
/** 登録した人（チーム）。 */
export const whoWord = ({ by, team }: Pick<Item, "by" | "team">): string => (by ? `${by}${team ? `（${team}）` : ""}` : "");
/** だれがいつ登録したか（when: 日時の言い方）。活動は、最初に使った記録。 */
export function addedWord(i: Item, when: string): string {
  const who = whoWord(i);
  if (!who && !when) return i.type === "word" ? "使った観測記録なし" : "登録した人と日は不明";
  const did = i.type === "word" ? (who ? `${who}の記録で初めて使用` : "初めて使用") : who ? `${who}が登録` : "登録";
  return [when, did].filter(Boolean).join("　");
}
