// 「データ管理」の画面の決まり（DOM・窓口なし）: 分類の木、検索、残せる分類と既定、変更の言い方。
import { foldText, wordsOf } from "../core/words";
import { shortDay } from "../tickets/model";
import { clockText } from "../core/zone";
import type { Change, ChangeState, ClassRow, Moved, Option } from "./api";

const SEP = " > ";
export const keyOf = (path: readonly string[]): string => path.join(SEP);
export const pathOf = (name: string): string[] => name.split(SEP);
export const leafOf = (name: string): string => pathOf(name).at(-1)!;
/** 画面での言い方（「船舶 › 貨物船」）。 */
export const shown = (name: string): string => name.replaceAll(SEP, " › ");

export const count = (n: number): string => n.toLocaleString("ja-JP");
/** 日時（「12/30 14:20」。今日でも日付を付ける）。 */
export const when = (ms: number | null, now: number): string => (ms === null ? "" : `${shortDay(ms, now)} ${clockText(ms)}`);

// ---- 分類の木 ----------------------------------------------------------------------------------------------

export interface Node { row: ClassRow; key: string; name: string; below: Node[]; above: Node | null }
export interface Tree { roots: Node[]; by: ReadonlyMap<string, Node>; ids: ReadonlyMap<string, Node> }

/** 分類の並び → 木（上の分類が表になければ、いちばん近い上の分類の下。なければ根）。 */
export function treeOf(classes: readonly ClassRow[]): Tree {
  const by = new Map<string, Node>();
  for (const row of classes) by.set(keyOf(row.path), { row, key: keyOf(row.path), name: row.path.at(-1)!, below: [], above: null });
  const roots: Node[] = [];
  for (const n of by.values()) {
    for (let d = n.row.path.length - 1; d > 0 && !n.above; d--) n.above = by.get(keyOf(n.row.path.slice(0, d))) ?? null;
    (n.above ? n.above.below : roots).push(n);
  }
  return { roots, by, ids: new Map([...by.values()].map((n) => [n.row.id, n])) };
}
/** 上の分類（近い順）。 */
export function aboves(n: Node): Node[] {
  const out: Node[] = [];
  for (let a = n.above; a; a = a.above) out.push(a);
  return out;
}

/** 一覧の 1 行。alias: 別名で当たったときの、その別名。 */
export interface Line { n: Node; depth: number; alias: string }
/** 出す行（開いている段だけ。検索中は、当たった分類とその上の分類）。 */
export function linesOf(tree: Tree, open: ReadonlySet<string>, query: string): Line[] {
  const words = wordsOf(query);
  const out: Line[] = [];
  if (!words.length) {
    const walk = (list: Node[], depth: number): void => {
      for (const n of list) {
        out.push({ n, depth, alias: "" });
        if (open.has(n.row.id)) walk(n.below, depth + 1);
      }
    };
    walk(tree.roots, 0);
    return out;
  }
  const hit = new Map<Node, string>();
  for (const n of tree.by.values()) {
    const name = foldText(n.name);
    if (words.every((w) => name.includes(w))) hit.set(n, "");
    else {
      const alias = n.row.aliases.find((a) => words.every((w) => foldText(a).includes(w)));
      // 「船舶 貨物」のように、上の分類の名前と合わせても探せる
      if (alias) hit.set(n, alias);
      else if (words.some((w) => name.includes(w)) && words.every((w) => foldText(n.key).includes(w))) hit.set(n, "");
    }
  }
  const keep = new Set([...hit.keys()].flatMap((n) => [n, ...aboves(n)]));
  const walk = (list: Node[], depth: number): void => {
    for (const n of list) if (keep.has(n)) {
      out.push({ n, depth, alias: hit.get(n) ?? "" });
      walk(n.below, depth + 1);
    }
  };
  walk(tree.roots, 0);
  return out;
}
export const isHit = (query: string, l: Line): boolean => Boolean(l.alias) || wordsOf(query).some((w) => foldText(l.n.name).includes(w));

// ---- 統合の指定 --------------------------------------------------------------------------------------------

/** 一度に統合できる分類の数（残す分類のほかに。MIKAGE の desk.py の MOST）。 */
export const MOST = 50;

/** 残せない理由（チェックした分類の下にある分類。"" は残せる）。 */
export function blocked(n: Node, checked: readonly Node[]): string {
  const up = aboves(n).find((a) => checked.includes(a));
  return up ? `「${up.name}」の下の分類なので残せない` : "";
}
/** 残す分類: 選んだもの（残せるなら）、なければ記録がいちばん多いもの（同じなら、先に選んだもの）。 */
export function keptOf(checked: readonly Node[], chosen: string): Node | undefined {
  const can = checked.filter((n) => !blocked(n, checked));
  return can.find((n) => n.row.id === chosen) ?? can.reduce<Node | undefined>((a, b) => (a && a.row.below >= b.row.below ? a : b), undefined);
}
/** 前の名前を別名に残せる分類の名前（残す分類と同じ名前は除く）。 */
export const keepable = (sources: readonly Node[], target: Node): string[] => [...new Set(sources.map((n) => n.name))].filter((x) => x !== target.name);

/** 「両方を合わせる」と、どうなるか（見出しのない言葉の並びだけ。わからなければ ""）。 */
export function together(options: readonly Option[]): string {
  return options.some((o) => /[:：／]/.test(o.text)) ? "" : [...new Set(options.flatMap((o) => o.text.split("、")).filter(Boolean))].join("、");
}

// ---- 変更の記録 --------------------------------------------------------------------------------------------

export const STATE_WORD: Record<ChangeState, string> = { RUNNING: "途中", DONE: "完了", UNDOING: "元に戻す途中", UNDONE: "元に戻した" };
/** 状態の言い方（実行中は「途中」でなく、していること）。 */
export const stateWord = (c: Change): string => (c.running ? (c.state === "UNDOING" ? "元に戻している" : "実行中") : STATE_WORD[c.state]);
export const isHalf = (c: Pick<Change, "state">): boolean => c.state === "RUNNING" || c.state === "UNDOING";

const upOf = (name: string): string => keyOf(pathOf(name).slice(0, -1));
/** したこと。 */
export function kindWord(c: Pick<Change, "kind" | "before" | "after">): string {
  const known = ({ CLASS_MERGE: "分類の統合", ACTIVITY_MERGE: "活動の統合", MEMBER_MERGE: "個体の統合" } as Record<string, string>)[c.kind];
  if (known) return known;
  if (c.kind !== "CLASS_RENAME") return "データの変更";
  const was = c.before[0] ?? "";
  return leafOf(was) === leafOf(c.after) ? "分類の移動" : upOf(was) === upOf(c.after) ? "分類の名前の変更" : "分類の移動と名前の変更";
}
/** 前と後の短い言い方: 同じ所の分類どうしは名前だけ、ほかは道筋ごと。 */
export function wordsOfChange(c: Pick<Change, "before" | "after">): { before: string; after: string } {
  const near = c.before.every((x) => upOf(x) === upOf(c.after));
  const say = near ? leafOf : shown;
  return { before: c.before.map(say).join("・"), after: say(c.after) };
}
/** 件数の言い方（「同名 1 を統合・4 を移動」。どちらもなければ ""）。 */
export const movedWord = (v: Moved | null): string => (v ? [v.joined ? `同名 ${count(v.joined)} を統合` : "", v.moved ? `${count(v.moved)} を移動` : ""].filter(Boolean).join("・") : "");
/** 進み具合（0〜1）と件数の言い方。 */
export function progressOf(c: Change): { part: number; text: string } {
  const done = c.back ?? c.rows;
  const total = Math.max(c.back === null ? c.total : c.rows, done);
  const text = c.state === "UNDOING" && c.back === null ? "" : `${count(done)} / ${count(total)} 件`;
  return { part: total ? done / total : 0, text };
}
