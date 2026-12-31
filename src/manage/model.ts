// 「データ管理」の画面の決まり（DOM・窓口なし）: 分類の木、検索、残せる分類と既定、変更の言い方。
import { foldText, wordsOf } from "../core/words";
import { shortDay } from "../tickets/model";
import { clockText } from "../core/zone";
import type { ActivityRow, Change, ChangeState, ClassRow, IndividualRow, Moved, Option } from "./api";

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

/** 統合で選ぶもの（分類・活動・個体）。say: 画面での言い方、rows: 記録の数、last: 最後の記録の撮像日時。 */
export interface Thing { id: string; name: string; say: string; rows: number; last: number | null; aliases: readonly string[] }

/** 言い方の、名前の前と後（「船舶 › 貨物船」の「船舶 › 」、「第二丸（船舶 › 貨物船）」の「（…）」。名前だけを太く出すため）。 */
export function aroundName({ say, name }: Thing): [string, string] {
  const at = say.startsWith(name) ? 0 : say.length - name.length;
  return [say.slice(0, at), say.slice(at + name.length)];
}

/** 分類。rows は、下の分類も合わせた記録。 */
export interface Node extends Thing { key: string; path: readonly string[]; below: Node[]; above: Node | null }
export interface Tree { roots: Node[]; by: ReadonlyMap<string, Node>; ids: ReadonlyMap<string, Node> }

/** 分類の並び → 木（上の分類が表になければ、いちばん近い上の分類の下。なければ根）。 */
export function treeOf(classes: readonly ClassRow[]): Tree {
  const by = new Map<string, Node>();
  for (const { id, path, aliases, below, last } of classes) by.set(keyOf(path), { id, key: keyOf(path), path, name: path.at(-1)!, say: shown(keyOf(path)), rows: below, last, aliases, below: [], above: null });
  const roots: Node[] = [];
  for (const n of by.values()) {
    for (let d = n.path.length - 1; d > 0 && !n.above; d--) n.above = by.get(keyOf(n.path.slice(0, d))) ?? null;
    (n.above ? n.above.below : roots).push(n);
  }
  return { roots, by, ids: new Map([...by.values()].map((n) => [n.id, n])) };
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
        if (open.has(n.id)) walk(n.below, depth + 1);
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
      const alias = n.aliases.find((a) => words.every((w) => foldText(a).includes(w)));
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
  return up ? `「${up.name}」の下の分類のため、残す分類には選択不可` : "";
}

// ---- 活動・個体 --------------------------------------------------------------------------------------------

/** 活動の言葉（範囲の大分類で合わせたもの）。where: その言葉を活動に持つ分類、settings: 設定ファイルにもある。 */
export interface Word extends Thing { where: string[]; settings: boolean }
/** 範囲（大分類。"" はすべて）の活動。設定ファイルだけの言葉は、どの範囲にも。 */
export function wordsIn(list: readonly ActivityRow[], root: string): Word[] {
  const by = new Map<string, Word>();
  for (const a of list) {
    if (root && a.root && a.root !== root) continue;
    const w = by.get(a.word);
    if (w) {
      w.rows += a.rows;
      w.last = Math.max(w.last ?? 0, a.last ?? 0) || null;
      w.where.push(...a.classes);
      w.settings ||= a.settings;
    } else by.set(a.word, { id: a.word, name: a.word, say: a.word, rows: a.rows, last: a.last, aliases: [], where: [...a.classes], settings: a.settings });
  }
  return [...by.values()];
}
/** 個体。kind: 分類の名前。 */
export interface Member extends Thing { kind: string }
export const memberOf = (x: IndividualRow): Member => ({ id: x.id, name: x.name, say: `${x.name}（${shown(x.kind)}）`, rows: x.rows, last: x.last, aliases: x.aliases, kind: x.kind });

/** 言葉に当たるもの（名前・別名・分類の名前を合わせて）。alias: 別名で当たったときの、その別名。 */
export function foundIn<T extends Thing>(list: readonly T[], query: string, more: (t: T) => string = () => ""): { t: T; alias: string }[] {
  const words = wordsOf(query);
  if (!words.length) return list.map((t) => ({ t, alias: "" }));
  return list.flatMap((t) => {
    const text = foldText([t.name, ...t.aliases, more(t)].join("\n"));
    if (!words.every((w) => text.includes(w))) return [];
    const alias = words.every((w) => foldText(`${t.name}\n${more(t)}`).includes(w)) ? "" : t.aliases.find((a) => words.some((w) => foldText(a).includes(w))) ?? "";
    return [{ t, alias }];
  });
}
/** 残すもの: 選んだもの（残せるなら）、なければ記録がいちばん多いもの（同じなら、先に選んだもの）。 */
export function keptOf<T extends Thing>(checked: readonly T[], chosen: string, why: (t: T, checked: readonly T[]) => string): T | undefined {
  const can = checked.filter((n) => !why(n, checked));
  return can.find((n) => n.id === chosen) ?? can.reduce<T | undefined>((a, b) => (a && a.rows >= b.rows ? a : b), undefined);
}
/** 前の名前を別名に残せるものの名前（残すものと同じ名前は除く）。 */
export const keepable = (sources: readonly Thing[], target: Thing): string[] => [...new Set(sources.map((n) => n.name))].filter((x) => x !== target.name);

/** 「両方を合わせる」と、どうなるか（見出しのない言葉の並びだけ。わからなければ ""）。 */
export function together(options: readonly Option[]): string {
  return options.some((o) => /[:：／]/.test(o.text)) ? "" : [...new Set(options.flatMap((o) => o.text.split("、")).filter(Boolean))].join("、");
}

// ---- 変更の記録 --------------------------------------------------------------------------------------------

export const STATE_WORD: Record<ChangeState, string> = { RUNNING: "途中", DONE: "完了", UNDOING: "元に戻す途中", UNDONE: "元に戻した" };
/** 状態の言い方（実行中は「途中」でなく、していること）。 */
export const stateWord = (c: Change): string => (c.running ? (c.state === "UNDOING" ? "元に戻す処理を実行中" : "実行中") : STATE_WORD[c.state]);
export const isHalf = (c: Pick<Change, "state">): boolean => c.state === "RUNNING" || c.state === "UNDOING";

const upOf = (name: string): string => keyOf(pathOf(name).slice(0, -1));
/** したこと。 */
export function kindWord(c: Pick<Change, "kind" | "before" | "after">): string {
  const known = ({ CLASS_MERGE: "分類の統合", ACTIVITY_MERGE: "活動の統合", MEMBER_MERGE: "個体の統合", CLASS_RELABEL: "分類の付け直し", ACTIVITY_RELABEL: "活動の付け直し", DATA_FIX: "点検の直し", DATA_NUMBER: "識別符号の付与" } as Record<string, string>)[c.kind];
  if (known) return known;
  if (c.kind !== "CLASS_RENAME") return "データの変更";
  const was = c.before[0] ?? "";
  return leafOf(was) === leafOf(c.after) ? "分類の移動" : upOf(was) === upOf(c.after) ? "分類の名前の変更" : "分類の移動と名前の変更";
}
/** 名前の後ろの「（船舶 > 貨物船）」（個体の分類・活動の大分類）。 */
const tailOf = (name: string): string => /（.*）$/.exec(name)?.[0] ?? "";
/** 並べて言う（多ければ、はじめの分と残りの数）。 */
export const joined = (list: readonly string[], more = 0, most = 4): string => (list.length + more > most ? `${list.slice(0, most - 1).join("・")} ほか ${count(list.length + more - Math.min(list.length, most - 1))}` : list.join("・"));
/** 種別のない記録の、前の分類の言い方（分類体系にはない）。 */
const NO_KIND = "分類なし";
/** 活動が空の記録の言い方（「活動なし」は、分類体系の活動の 1 つ）。 */
export const NO_WORD = "記入なし";
/** 前の名前と、多くて並べきれなかった数（付け直しの記録の、最後の「ほか 5 個の分類」）。 */
function listedOf(before: readonly string[]): { names: readonly string[]; more: number } {
  const more = /^ほか (\d+) 個の(?:分類|活動)$/.exec(before.at(-1) ?? "");
  return more ? { names: before.slice(0, -1), more: Number(more[1]) } : { names: before, more: 0 };
}
/** 付け直した記録の、前の分類・活動（付け直す先と、空のものは除く）。 */
export const namesBefore = (before: readonly string[], after: string): string[] => listedOf(before).names.filter((x) => x !== after && x !== NO_KIND && x !== NO_WORD);
/** 前と後の短い言い方: 同じ所の分類どうし・同じ分類の個体どうしは名前だけ、ほかは道筋・分類ごと。 */
export function wordsOfChange(c: Pick<Change, "kind" | "before" | "after">): { before: string; after: string } {
  const isClass = c.kind.startsWith("CLASS_");
  const { names, more } = listedOf(c.before);
  if (c.kind === "ACTIVITY_RELABEL") return { before: joined(names, more), after: c.after };
  const near = isClass ? names.every((x) => x === NO_KIND || upOf(x) === upOf(c.after)) : names.every((x) => tailOf(x) === tailOf(c.after));
  const say = !near ? shown : isClass ? leafOf : (x: string) => shown(x.slice(0, x.length - tailOf(x).length));
  return { before: joined(names.map(say), more), after: say(c.after) };
}
/** 変更の記録の名前（「第二丸（船舶 > 貨物船）」「入港（船舶）」）から、名前だけ。分類はそのまま。 */
export function bareName(c: Pick<Change, "kind">, name: string, roots: readonly string[]): string {
  if (c.kind.startsWith("CLASS_")) return name;
  const at = roots.map((r) => name.lastIndexOf(`（${r}`)).filter((i) => i > 0);
  return at.length ? name.slice(0, Math.max(...at)) : name;
}
/** なくなった名前（分類は、終わりの名前だけ）。 */
export const goneNames = (c: Pick<Change, "kind" | "before">, roots: readonly string[]): string[] => [...new Set(c.before.map((x) => leafOf(bareName(c, x, roots))))];
/** 件数の言い方（「同名 1 を統合・4 を移動」。どちらもなければ ""）。 */
export const movedWord = (v: Moved | null | undefined): string => (v ? [v.joined ? `同名 ${count(v.joined)} を統合` : "", v.moved ? `${count(v.moved)} を移動` : ""].filter(Boolean).join("・") : "");
/** 進み具合（0〜1）と件数の言い方。 */
export function progressOf(c: Change): { part: number; text: string } {
  const done = c.back ?? c.rows;
  const total = Math.max(c.back === null ? c.total : c.rows, done);
  const text = c.state === "UNDOING" && c.back === null ? "" : `${count(done)} / ${count(total)} 件`;
  return { part: total ? done / total : 0, text };
}
