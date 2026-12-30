// ナレッジの画面の決まり（DOM・窓口なし）: 分類の木、検索、棚（左の欄の選び方）と件数、承認の要否、諸元の行、記事の ID。
import { foldText, sameUser, wordsOf } from "../tickets/model";
import { dayText } from "../core/zone";
import type { Article, ClassRow, Content, Home, Kind, KindInfo, Link, Specs, State } from "./api";
import { type Block, type Run, blocksOf, plainOf, textOf, wordsIn } from "./markdown";

export { foldText, sameUser, wordsOf };

export const STATE_WORD: Record<State, string> = { DRAFT: "下書き", WAITING: "承認待ち", RETURNED: "差し戻し", PUBLISHED: "公開" };
/** 記事の ID（文の中で見つけて、リンクにする）。 */
export const ARTICLE_ID = /KN-[0-9A-Za-z]{8}(?![0-9A-Za-z])/;

// ---- 分類の木 ----------------------------------------------------------------------------------------------

const SEP = " > ";
export const keyOf = (path: string[]): string => path.join(SEP);
/** 名前の終わり（「船舶 > 護衛艦」→「護衛艦」）。 */
export const lastOf = (name: string): string => name.split(SEP).at(-1)!;

export interface Node { key: string; id: string; name: string; path: string[]; aliases: string[]; members: ClassRow["members"]; below: Node[] }
export interface Tree { roots: Node[]; by: ReadonlyMap<string, Node>; ids: ReadonlyMap<string, Node> }

/** 分類の並び → 木（上の分類が表になければ、名前だけの段を作る）。 */
export function treeOf(classes: ClassRow[]): Tree {
  const roots: Node[] = [];
  const by = new Map<string, Node>();
  const ids = new Map<string, Node>();
  const at = (path: string[]): Node => {
    const key = keyOf(path);
    let n = by.get(key);
    if (!n) {
      n = { key, id: "", name: path.at(-1)!, path, aliases: [], members: [], below: [] };
      by.set(key, n);
      (path.length > 1 ? at(path.slice(0, -1)).below : roots).push(n);
    }
    return n;
  };
  for (const c of classes) {
    const n = at(c.path);
    Object.assign(n, { id: c.id, aliases: c.aliases, members: c.members });
    ids.set(c.id.toUpperCase(), n);
  }
  return { roots, by, ids };
}

/** 記事が扱う分類の鍵（個体は、その分類。消えた分類は入らない）。 */
export const keysOf = (a: Pick<Content, "links">): string[] => a.links.flatMap((x) => (x.gone ? [] : x.kind === "MEMBER" ? (x.of ? [x.of] : []) : [x.name]));
/** 分類 key か、その下の記事か。 */
export const under = (a: Pick<Content, "links">, key: string): boolean => keysOf(a).some((k) => k === key || k.startsWith(key + SEP));

/** 記事の分類の短い言い方（「あさぎり型・むらさめ型」）。 */
export const aboutWord = (links: Link[]): string => links.map((x) => lastOf(x.name)).join("・");

// ---- 棚と件数 ----------------------------------------------------------------------------------------------

export type Care = "" | "mine" | "waiting" | "review" | "uncovered" | "archived";
/** 左の欄で選んだもの: 種類と分類は重ねて絞る。手入れ（care）は、それだけ。 */
export interface Where { kind: Kind | ""; at: string; care: Care }
export const EVERYWHERE: Where = { kind: "", at: "", care: "" };

export const isDue = (a: Article, now: number): boolean => !a.archived && a.reviewAt !== null && a.reviewAt <= now;

/** 選んだ所の記事（検索の前）。 */
export function onShelf(list: Article[], w: Where, now: number): Article[] {
  if (w.care === "archived") return list.filter((a) => a.archived);
  if (w.care === "review") return list.filter((a) => isDue(a, now)).sort((a, b) => a.reviewAt! - b.reviewAt!);
  return list.filter((a) => !a.archived && (!w.kind || a.kind === w.kind) && (!w.at || under(a, w.at)));
}

export interface Counts { all: number; kinds: Record<string, number>; classes: ReadonlyMap<string, number>; review: number; archived: number }
/** 左の欄の件数（種類は選んだ分類の中で、分類は選んだ種類の中で。分類は下の分も含め、1 つの記事は 1 回だけ）。 */
export function countsOf(list: Article[], w: Where, now: number): Counts {
  const out = { all: 0, kinds: {} as Record<string, number>, classes: new Map<string, number>(), review: 0, archived: 0 };
  for (const a of list) {
    if (a.archived) {
      out.archived++;
      continue;
    }
    if (isDue(a, now)) out.review++;
    if (!w.at || under(a, w.at)) {
      out.all++;
      out.kinds[a.kind] = (out.kinds[a.kind] ?? 0) + 1;
    }
    if (w.kind && a.kind !== w.kind) continue;
    const seen = new Set<string>();
    for (const key of keysOf(a)) {
      const path = key.split(SEP);
      for (let n = path.length; n > 0; n--) seen.add(keyOf(path.slice(0, n)));
    }
    for (const key of seen) out.classes.set(key, (out.classes.get(key) ?? 0) + 1);
  }
  return out;
}

export const newest = (a: { at: number | null }, b: { at: number | null }): number => (b.at ?? 0) - (a.at ?? 0);

// ---- 検索 -------------------------------------------------------------------------------------------------

/** 1 つの記事の、検索で当てる言葉（近い順: 題名・ID、分類と別名、ひと目で、本文、分類の個体）。 */
interface Page { a: Article; places: string[]; lines: string[] }
export function pageOf(a: Article, tree: Tree): Page {
  const names: string[] = [];
  const around: string[] = [];
  for (const x of a.links) {
    names.push(x.name, x.of ?? "");
    const n = tree.by.get(x.kind === "MEMBER" ? x.of ?? "" : x.name);
    if (x.kind === "MEMBER") names.push(...(n?.members.find((m) => m.id === x.id)?.aliases ?? []));
    else if (n) {
      names.push(...n.aliases);
      for (const m of n.members) around.push(m.name, ...m.aliases);
    }
  }
  const lines = [wordsIn(blocksOf(a.summary).flatMap((b) => ("text" in b ? b.text : []))), ...plainOf(a.body).split("\n")];
  return { a, lines, places: [`${a.title} ${a.id}`, names.join(" "), lines[0], lines.slice(1).join("\n"), around.join(" ")].map(foldText) };
}

/** 当たった記事。line: 題名のほかで当たった行（分類の別名・本文など。なければ ""）。 */
export interface Hit { a: Article; rank: number; line: string }
/** 言葉がすべて入っている記事（題名に近いもの、新しいものから）。言葉がなければ全部を新しい順に。 */
export function search(pages: Page[], words: string[]): Hit[] {
  const out: Hit[] = [];
  for (const p of pages) {
    const ranks = words.map((w) => p.places.findIndex((t) => t.includes(w)));
    if (ranks.includes(-1)) continue;
    const rank = Math.max(0, ...ranks);
    const far = words[ranks.indexOf(rank)] ?? "";
    out.push({ a: p.a, rank, line: rank === 2 || rank === 3 ? p.lines.find((x) => foldText(x).includes(far)) ?? "" : "" });
  }
  return words.length ? out.sort((x, y) => x.rank - y.rank || newest(x.a, y.a)) : out;
}

/** 文を、検索の言葉に当たった所とほかに分ける（全角・半角、大文字・小文字、かな・カナの違いは無視）。 */
export function marked(text: string, words: string[]): { text: string; hit: boolean }[] {
  const chars = [...text];
  const from: number[] = [];
  let flat = "";
  chars.forEach((c, i) => {
    const f = foldText(c);
    flat += f;
    for (let k = 0; k < f.length; k++) from.push(i);
  });
  const on = chars.map(() => false);
  for (const w of words) {
    for (let at = w ? flat.indexOf(w) : -1; at >= 0; at = flat.indexOf(w, at + w.length)) for (let k = from[at]; k <= from[at + w.length - 1]; k++) on[k] = true;
  }
  const out: { text: string; hit: boolean }[] = [];
  chars.forEach((c, i) => {
    const last = out.at(-1);
    if (last?.hit === on[i]) last.text += c;
    else out.push({ text: c, hit: on[i] });
  });
  return out;
}
/** 当たった行の、当たりの前後だけ（長い行）。 */
export function around(line: string, words: string[], most = 60): string {
  if (line.length <= most) return line;
  const parts = marked(line, words);
  const at = parts[0]?.hit ? 0 : parts[0]?.text.length ?? 0;
  const from = Math.max(0, Math.min(at - 12, line.length - most));
  return `${from ? "…" : ""}${line.slice(from, from + most)}${from + most < line.length ? "…" : ""}`;
}

// ---- 承認・見直し --------------------------------------------------------------------------------------------

export const kindOf = (home: Home | null, id: Kind): KindInfo | undefined => home?.kinds.find((k) => k.id === id);
/** 記事を種類 kind で保存すると、管理人の承認を待つか（MIKAGE の KnowledgeDesk._needs と同じ）。 */
export function needsApproval(home: Home, before: Article | null, kind: Kind): boolean {
  const rule = (k: Kind) => Boolean(kindOf(home, k)?.approval);
  return (rule(kind) || (before !== null && rule(before.kind))) && !home.manager && !(before !== null && sameUser(before.manager, home.user));
}

const DAY = 86_400_000;
/** 見直しの日（保存か「確かめた」から数えて。MIKAGE と同じ数え方）。 */
export const reviewDay = (from: number, months: number): number => from + Math.round((months * 365.25) / 12) * DAY;
export const monthsWord = (n: number): string => (n ? (n % 12 ? `${n} か月後` : `${n / 12} 年後`) : "なし");
/** 年と月（「2027-06」）。 */
export const monthText = (ms: number): string => dayText(ms).slice(0, 7);

// ---- 諸元 -------------------------------------------------------------------------------------------------

/** 表に足す諸元の行（cells は表の列の順。1 つ目は名前）と、書いてある行の空のセルに入れる値。 */
export interface SpecRows { rows: string[][]; fills: { row: number; col: number; text: string }[] }
const same = (a: string, b: string): boolean => foldText(a).replace(/\s/g, "") === foldText(b).replace(/\s/g, "");
const text = (cell: Run[] | string): string => (typeof cell === "string" ? cell : wordsIn(cell)).trim();

/** 表の列の見出しが、つながる分類・個体の名前と同じなら、その諸元の行。1 つも合わなければ null。 */
export function specRows(head: (Run[] | string)[], rows: (Run[] | string)[][], specs: Specs[]): SpecRows | null {
  const cols = head.map((h, i) => (i ? specs.find((s) => same(lastOf(s.name), text(h)) || same(s.name, text(h))) : undefined));
  if (!cols.some(Boolean)) return null;
  const names: string[] = [];
  for (const s of cols) for (const x of s?.specs ?? []) if (!names.includes(x.name)) names.push(x.name);
  const out: SpecRows = { rows: [], fills: [] };
  for (const name of names) {
    const value = (i: number) => cols[i]?.specs.find((x) => x.name === name)?.text ?? "";
    const at = rows.findIndex((r) => same(text(r[0] ?? ""), name));
    if (at < 0) out.rows.push(head.map((_, i) => (i ? value(i) : name)));
    else head.forEach((_, i) => { if (i && value(i) && !text(rows[at][i] ?? "")) out.fills.push({ row: at, col: i, text: value(i) }); });
  }
  return out;
}
/** 諸元を出す表（本文のはじめの、合う 1 つ）。 */
export function specTable(blocks: Block[], specs: Specs[]): { block: Block; add: SpecRows } | null {
  if (!specs.length) return null;
  for (const b of blocks) {
    const add = b.type === "table" ? specRows(b.head, b.rows, specs) : null;
    if (add) return { block: b, add };
  }
  return null;
}
/** 合う表がないとき、「ひと目で」の下に出す小さな表（1 行目は見出し）。 */
export function specSheet(specs: Specs[]): string[][] {
  const names = [...new Set(specs.flatMap((s) => s.specs.map((x) => x.name)))];
  return names.length ? [["諸元", ...specs.map((s) => lastOf(s.name))], ...names.map((n) => [n, ...specs.map((s) => s.specs.find((x) => x.name === n)?.text ?? "")])] : [];
}

/** ひな形: 比べる分類が決まっていれば、表の「分類 A」「分類 B」の列を、その名前に。 */
export function templateFor(kind: KindInfo | undefined, links: Link[]): string {
  const blocks = blocksOf(kind?.template ?? "");
  const names = links.slice(0, 5).map((x): Run[] => [{ text: lastOf(x.name) }]);
  if (names.length) {
    for (const b of blocks) {
      if (b.type !== "table" || !b.head.slice(1).every((h) => /^分類 [A-Z]$/.test(wordsIn(h)))) continue;
      b.head = [b.head[0], ...names];
      b.rows = b.rows.map((r) => [r[0], ...names.map((): Run[] => [])]);
    }
  }
  return textOf(blocks);
}
