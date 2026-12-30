// 記事につなぐ分類・個体の候補（選ぶ欄）。値は「CLASS:<ID>」「MEMBER:<ID>」。
import type { Choice } from "@/components/pick";
import type { Link } from "./api";
import type { Tree } from "./model";

export const valueOf = (x: Pick<Link, "kind" | "id">): string => `${x.kind}:${x.id}`;
/** 分類（上から）と、その個体。 */
export function targetsOf(tree: Tree): { choices: Choice[]; links: ReadonlyMap<string, Link> } {
  const choices: Choice[] = [];
  const links = new Map<string, Link>();
  const add = (link: Link, label: string, words: string[], group: string) => {
    links.set(valueOf(link), link);
    choices.push({ value: valueOf(link), label, words: words.join(" "), group });
  };
  const nodes = [...tree.ids.values()];
  for (const n of nodes) add({ kind: "CLASS", id: n.id, name: n.key }, n.path.join(" › "), n.aliases, "分類");
  for (const n of nodes) for (const x of n.members) if (x.id) add({ kind: "MEMBER", id: x.id, name: x.name, of: n.key }, `${x.name}（${n.name}）`, [...x.aliases, n.key], "個体");
  return { choices, links };
}
