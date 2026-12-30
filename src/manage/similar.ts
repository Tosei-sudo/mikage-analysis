// 似た名前の分類（DOM・窓口なし）: 書き方の違い・近い名前・ほかの分類の別名と同じ名前を、記録の多い分類ごとにまとめる。
// 近さは SQL の NAME_SIMILAR と同じ（ダッシュボードのテンプレート「分類体系と活動の棚卸し」と同じ 60 から）。意味が同じで字の違う言葉は見つからない。
import { nameSimilar, soundKey } from "../sql/text";
import { type Node, type Tree, aboves } from "./model";

/** この似方（0〜100）から「似た名前」に。 */
const ALIKE = 60;
/** どの分類の下にもあってよい名前（組に入れない）。 */
const COMMON = new Set(["その他", "不明", "未分類"]);

/** n に似た分類。why: 名前のほかで似ているときの理由（「別名「カーゴ」」）。 */
export interface Alike { n: Node; score: number; why: string }
/** 記録のいちばん多い分類と、それに似た分類（似ている順）。 */
export interface Group { lead: Node; list: Alike[] }

const grams = (key: string): string[] => { const c = [...key]; return c.slice(1).map((x, i) => c[i] + x); };

/** 名前が似ているかもしれない組（並んだ 2 文字の組が 1 つも重ならない組は、比べるまでもない）。 */
function* maybe(names: readonly string[]): Generator<[number, number]> {
  const keys = names.map(soundKey);
  const own = keys.map((k) => new Set(grams(k)));
  const at = new Map<string, number[]>();
  for (let i = 0; i < names.length; i++) {
    const shared = new Map<number, number>();
    for (const g of own[i]) for (const j of at.get(g) ?? []) shared.set(j, (shared.get(j) ?? 0) + 1);
    for (const [j, n] of shared) if (200 * n >= (ALIKE - 1) * (own[i].size + own[j].size) || own[i].size < 3 || own[j].size < 3) yield [j, i];
    for (const g of own[i]) at.set(g, [...(at.get(g) ?? []), i]);
  }
}
const pairKey = (a: number, b: number): string => (a < b ? `${a}|${b}` : `${b}|${a}`);

/** 似た名前の組（記録の多い組から）。 */
export function similarOf(tree: Tree): Group[] {
  const nodes = [...tree.by.values()].filter((n) => !COMMON.has(n.name));
  const pairs = new Map<string, { a: number; b: number; score: number; why: string }>();
  // 名前どうし
  const names = [...new Set(nodes.map((n) => n.name))];
  const having = new Map<string, number[]>(names.map((x) => [x, []]));
  nodes.forEach((n, i) => having.get(n.name)!.push(i));
  const near = (x: string, y: string, score: number): void => {
    for (const a of having.get(x)!) for (const b of having.get(y)!) if (a !== b) pairs.set(pairKey(a, b), { a, b, score, why: "" });
  };
  for (const x of names) if (having.get(x)!.length > 1) near(x, x, 100);
  for (const [i, j] of maybe(names)) {
    const score = nameSimilar(names[i], names[j]);
    if (score >= ALIKE) near(names[i], names[j], score);
  }
  // 別名が、ほかの分類の名前・別名と同じ（書き方の違いだけ）
  const said = new Map<string, { i: number; alias: string }[]>();
  nodes.forEach((n, i) => {
    for (const x of [n.name, ...n.row.aliases]) {
      const key = soundKey(x);
      if (!key || COMMON.has(x)) continue;
      const list = said.get(key) ?? [];
      if (!list.some((y) => y.i === i)) said.set(key, [...list, { i, alias: x === n.name ? "" : x }]);
    }
  });
  for (const list of said.values()) for (const x of list) for (const y of list) {
    if (x.i < y.i && (x.alias || y.alias) && !pairs.has(pairKey(x.i, y.i))) pairs.set(pairKey(x.i, y.i), { a: x.i, b: y.i, score: 100, why: `別名「${x.alias || y.alias}」` });
  }
  const index = new Map(nodes.map((n, i) => [n, i]));
  const alike = (a: Node, b: Node): boolean => { const [i, j] = [index.get(a), index.get(b)]; return i !== undefined && j !== undefined && pairs.has(pairKey(i, j)); };
  const groups = new Map<Node, Alike[]>();
  for (const p of pairs.values()) {
    const [a, b] = [nodes[p.a], nodes[p.b]];
    if (!pairing(a, b, p.why)) continue;
    // 上の分類どうしが似ていれば、そちらを統合すると、同じ名前の下の分類は 1 つになる
    if (a.name === b.name && a.above && b.above && a.above !== b.above && alike(a.above, b.above)) continue;
    const [lead, other] = b.row.below > a.row.below ? [b, a] : [a, b];
    groups.set(lead, [...(groups.get(lead) ?? []), { n: other, score: p.score, why: p.why }]);
  }
  return [...groups].map(([lead, list]) => ({ lead, list: list.sort((x, y) => y.score - x.score || y.n.row.below - x.n.row.below) }))
    .sort((x, y) => y.lead.row.below - x.lead.row.below);
}
const rootOf = (n: Node): Node => aboves(n).at(-1) ?? n;
/** 組にするか: 上と下の分類どうしは除く。大分類がちがうものは、同じ名前（か別名）だけ。 */
function pairing(a: Node, b: Node, why: string): boolean {
  if (aboves(a).includes(b) || aboves(b).includes(a)) return false;
  return rootOf(a) === rootOf(b) || Boolean(why) || soundKey(a.name) === soundKey(b.name) || (!a.above && !b.above);
}
/** ある分類に似た分類（どちらの記録が多くても）。 */
export const alikeTo = (groups: readonly Group[], n: Node): Alike[] =>
  groups.flatMap((g) => (g.lead === n ? g.list : g.list.filter((x) => x.n === n).map((x) => ({ ...x, n: g.lead })))).sort((x, y) => y.score - x.score);
