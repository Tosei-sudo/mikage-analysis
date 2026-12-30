// 記事の本文（Markdown の一部。決まりは QGIS_SKYWATCH の docs/features/knowledge.md「本文の書き方」）を読む・書く（DOM なし）。
// 読み方は MIKAGE の core/knowledge/markdown.py と同じ: 両方を mikage/tests/knowledge_markdown.json の例で確かめる
// （tests/unit/knowledge-markdown.test.ts）。書くほう（textOf）はここだけ: 書いたものを読むと、同じ中身に戻る。

/** 同じ見せ方の続き。改行は text の中の "\n"。 */
export interface Run { text: string; bold?: true; href?: string }
export type Tone = "note" | "warning";
export interface Item { text: Run[]; items?: { text: Run[] }[]; ordered?: boolean }
export interface Shot { id: string; caption: string }
export type Block =
  | { type: "heading"; level: 2 | 3; text: Run[] }
  | { type: "paragraph"; text: Run[] }
  | { type: "rule" }
  | { type: "list"; ordered: boolean; items: Item[] }
  | { type: "table"; head: Run[][]; rows: Run[][][] }
  | { type: "note"; tone: Tone; blocks: Block[] }
  | { type: "figures"; items: Shot[] };

/** 記事へのリンクの頭。 */
export const ARTICLE = "knowledge:";
/** 「記録から実例に追加」の写真を置く見出し。 */
export const EXAMPLES = "実例";

const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const ITEM = /^(\s*)(?:([-*+])|(\p{Nd}{1,3})[.)])\s+(.*)$/u;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FIGURE = /^\s*!\[((?:\\.|[^\]\\])*)\]\(figure:(KF-[0-9A-Za-z_-]{1,60})\)\s*$/;
const NOTE = /^\s*:::\s*(note|warning)\s*$/;
const NOTE_END = /^\s*:::\s*$/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const INLINE = /\\([\\`*_{}[\]()#+\-.!|:~])|(\*\*)|\[((?:\\.|[^\]\\])*)\]\(((?:https?:\/\/|knowledge:)[^\s()]+)\)/g;
const ESCAPED = /\\([\\`*_{}[\]()#+\-.!|:~])/g;

// ---- 読む ------------------------------------------------------------------------------------------------

/** 1 行の文 → 太字・リンク・字として書いた印。組にならない印は、そのまま字。 */
export function runsOf(text: string): Run[] {
  const out: Run[] = [];
  const found = [...text.matchAll(INLINE)];
  const marks = found.filter((m) => m[2]).map((m) => m.index);
  const paired = new Set(marks.slice(0, Math.floor(marks.length / 2) * 2));
  let bold = false;
  let at = 0;
  const put = (words: string, href = "") => {
    if (!words) return;
    const last = out.at(-1);
    if (last && Boolean(last.bold) === bold && (last.href ?? "") === href) last.text += words;
    else out.push({ text: words, ...(bold ? { bold: true as const } : {}), ...(href ? { href } : {}) });
  };
  for (const m of found) {
    put(text.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) put(m[1]);
    else if (m[2]) {
      if (paired.has(m.index)) bold = !bold;
      else put("**");
    } else put(m[3].replace(ESCAPED, "$1").replaceAll("**", "") || m[4], m[4]);
  }
  put(text.slice(at));
  return out;
}

function cellsOf(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((c) => c.trim());
}
const tableAt = (lines: string[], i: number): boolean =>
  lines[i].includes("|") && i + 1 < lines.length && lines[i + 1].includes("-") && DIVIDER.test(lines[i + 1]) && cellsOf(lines[i]).length === cellsOf(lines[i + 1]).length;

/** 段落でないまとまりが、この行から始まるか。 */
const starts = (lines: string[], i: number): boolean => {
  const line = lines[i];
  return !line.trim() || [HEADING, FIGURE, NOTE, NOTE_END, RULE, ITEM].some((re) => re.test(line)) || tableAt(lines, i);
};

/** i 行目から始まる箇条書きと、その次の行。はじめの印より 2 文字以上奥の項目は、中の箇条書き。 */
function listAt(lines: string[], i: number): [Block, number] {
  const first = ITEM.exec(lines[i])!;
  const margin = first[1].length;
  const ordered = first[3] !== undefined;
  const items: { text: string; items?: { text: string }[]; ordered?: boolean }[] = [];
  for (; i < lines.length; i++) {
    const m = RULE.test(lines[i]) ? null : ITEM.exec(lines[i]);
    if (m) {
      const inside = m[1].length >= margin + 2 && items.length > 0;
      if (!inside && (m[3] !== undefined) !== ordered) break;
      if (inside) {
        const owner = items.at(-1)!;
        (owner.items ??= []).push({ text: m[4] });
        owner.ordered ??= m[3] !== undefined;
      } else items.push({ text: m[4] });
    } else if (lines[i].trim() && " \t　".includes(lines[i][0])) {
      // 奥に始まる行は、前の項目の続き
      const owner = items.at(-1)!;
      (owner.items?.at(-1) ?? owner).text += `\n${lines[i].trim()}`;
    } else break;
  }
  return [{
    type: "list", ordered,
    items: items.map((x) => ({ text: runsOf(x.text), ...(x.items ? { items: x.items.map((y) => ({ text: runsOf(y.text) })), ordered: x.ordered } : {}) })),
  }, i];
}

function tableFrom(lines: string[], i: number): [Block, number] {
  const head = cellsOf(lines[i]);
  const rows: string[][] = [];
  for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes("|"); i++) rows.push([...cellsOf(lines[i]), ...head.map(() => "")].slice(0, head.length));
  return [{ type: "table", head: head.map(runsOf), rows: rows.map((r) => r.map(runsOf)) }, i];
}

function read(lines: string[], inNote = false): Block[] {
  const out: Block[] = [];
  let i = 0;
  const next = ([block, at]: [Block, number]) => { out.push(block); i = at; };
  while (i < lines.length) {
    const line = lines[i];
    const heading = HEADING.exec(line);
    const note = inNote ? null : NOTE.exec(line);
    if (!line.trim() || NOTE_END.test(line)) i++;
    else if (heading) next([{ type: "heading", level: heading[1].length <= 2 ? 2 : 3, text: runsOf(heading[2]) }, i + 1]);
    else if (FIGURE.test(line)) {
      const items: Shot[] = [];
      for (let m = FIGURE.exec(line); m; m = i < lines.length ? FIGURE.exec(lines[i]) : null) {
        items.push({ id: m[2], caption: m[1].replace(ESCAPED, "$1") });
        i++;
      }
      out.push({ type: "figures", items });
    } else if (note) {
      const at = lines.findIndex((x, k) => k > i && NOTE_END.test(x));
      const end = at < 0 ? lines.length : at;
      next([{ type: "note", tone: note[1] as Tone, blocks: read(lines.slice(i + 1, end), true) }, end + 1]);
    } else if (RULE.test(line)) next([{ type: "rule" }, i + 1]);
    else if (ITEM.test(line)) next(listAt(lines, i));
    else if (tableAt(lines, i)) next(tableFrom(lines, i));
    else {
      const words = [line.trim()];
      for (i++; i < lines.length && !starts(lines, i); i++) words.push(lines[i].trim());
      out.push({ type: "paragraph", text: runsOf(words.join("\n")) });
    }
  }
  return out;
}

/** 本文 → まとまりの並び。 */
export const blocksOf = (text: string): Block[] => read(text.replace(/\r\n?/g, "\n").replaceAll("\t", "    ").split("\n"));

/** 文だけ（印なし）。 */
export const wordsIn = (runs: Run[]): string => runs.map((r) => r.text).join("");

/** すべてのまとまり（枠の中も）。 */
export function* everyBlock(blocks: Block[]): Generator<Block> {
  for (const b of blocks) {
    yield b;
    if (b.type === "note") yield* everyBlock(b.blocks);
  }
}
/** 本文に載せた写真（順に、1 つずつ）。 */
export const shotsOf = (blocks: Block[]): string[] => [...new Set([...everyBlock(blocks)].flatMap((b) => (b.type === "figures" ? b.items.map((x) => x.id) : [])))];

function linesOf(b: Block): string[] {
  switch (b.type) {
    case "note": return b.blocks.flatMap(linesOf);
    case "figures": return b.items.map((x) => x.caption);
    case "table": return [b.head, ...b.rows].map((row) => row.map(wordsIn).join(" "));
    case "list": return b.items.flatMap((x) => [wordsIn(x.text), ...(x.items ?? []).map((y) => wordsIn(y.text))]);
    case "rule": return [];
    default: return [wordsIn(b.text)];
  }
}
/** 言葉だけ（まとまり・項目・行ごとに 1 行。検索）。 */
export const plainOf = (text: string): string => blocksOf(text).flatMap(linesOf).filter((x) => x.trim()).join("\n");

// ---- 書く ------------------------------------------------------------------------------------------------

/** 文の中の字（印になる字の前に \ を付ける）。 */
const escaped = (text: string): string => text.replace(/[\\*[\]|]/g, "\\$&");
/** 行の頭の字（見出し・箇条書き・枠・線にしない）。 */
const atStart = (text: string): string => text.replace(/^(\p{Nd}{1,3})([.)])/u, "$1\\$2").replace(/^[#+\-:_!]/, "\\$&");
/** リンクにできるアドレス（かっこと空白は %… に。できなければ ""）。 */
export function hrefOf(address: string): string {
  const href = address.trim().replace(/[\s()]/g, (c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0").toUpperCase()}`);
  return /^(?:https?:\/\/|knowledge:)[^\s()]+$/.test(href) ? href : "";
}

/** 文 → 字の並び。starts: 行の頭から始まる（その行の頭の字が、印にならないように）。 */
function inline(runs: Run[], starts = true): string {
  let out = "";
  let bold = false;
  for (const r of runs) {
    if (!r.text) continue;
    if (Boolean(r.bold) !== bold) {
      out += "**";
      bold = !bold;
    }
    const href = r.href ? hrefOf(r.href) : "";
    // （リンクの名前は 1 行。** は、読むときに消える）
    if (href) out += `[${escaped(r.text.replace(/\s*\n\s*/g, " ").replaceAll("**", ""))}](${href})`;
    else {
      const fresh = starts && (!out || out.endsWith("\n"));
      out += r.text.split("\n").map((line, i) => (i || fresh ? atStart(escaped(line)) : escaped(line))).join("\n");
    }
  }
  return bold ? `${out}**` : out;
}
/** 改行を空白にした 1 行（見出し・表のセル）。 */
const oneLine = (runs: Run[]): Run[] => runs.map((r) => ({ ...r, text: r.text.replace(/\s*\n\s*/g, " ") }));

/** 改行で分けた文（1 行に 1 つ。頭と終わりの空白は落とす）。 */
export function splitLines(runs: Run[]): Run[][] {
  const out: Run[][] = [[]];
  for (const r of runs) {
    r.text.split("\n").forEach((text, i) => {
      if (i) out.push([]);
      if (text) out.at(-1)!.push({ ...r, text });
    });
  }
  return out.map((line) => {
    const list = line.map((r) => ({ ...r }));
    while (list.length && !(list[0].text = list[0].text.trimStart())) list.shift();
    while (list.length && !(list.at(-1)!.text = list.at(-1)!.text.trimEnd())) list.pop();
    return list;
  });
}
/** 空の行で分けた段落（それぞれ改行つき）。 */
function paragraphs(runs: Run[]): Run[][] {
  const out: Run[][][] = [[]];
  for (const line of splitLines(runs)) {
    if (line.length) out.at(-1)!.push(line);
    else if (out.at(-1)!.length) out.push([]);
  }
  return out.filter((p) => p.length).map(joinLines);
}
/** 行をつなぎ直す。改行は、となりの飾りのない文に入れる（太字の印の内側と、リンクの名前には入れない）。 */
export function joinLines(lines: Run[][]): Run[] {
  const out: Run[] = [];
  const plain = (r: Run | undefined): r is Run => r !== undefined && !r.bold && !r.href;
  const alike = (x: Run | undefined, y: Run): x is Run => x !== undefined && x.bold === y.bold && x.href === y.href;
  let breaks = "";
  lines.forEach((line, i) => {
    if (i) breaks += "\n";
    for (const r of line) {
      const last = out.at(-1);
      let text = r.text;
      if (breaks) {
        if (plain(last) || (alike(last, r) && !r.href)) last!.text += breaks;
        else if (plain(r)) text = breaks + text;
        else out.push({ text: breaks });
        breaks = "";
      }
      const now = out.at(-1);
      if (alike(now, r)) now.text += text;
      else out.push({ ...r, text });
    }
  });
  return out;
}

/** 箇条書きの 1 項目（続きの行は、印の幅だけ奥に）。 */
function itemText(mark: string, runs: Run[], margin = ""): string {
  const pad = margin + " ".repeat(mark.length + 1);
  const lines = splitLines(runs).filter((x) => x.length);
  return `${margin}${mark} ${inline(joinLines(lines)).split("\n").join(`\n${pad}`)}`;
}
const markOf = (ordered: boolean | undefined, n: number): string => (ordered ? `${n + 1}.` : "-");

function heading(level: 2 | 3, runs: Run[]): string {
  const text = inline(oneLine(runs), false).trim();
  // （終わりの # は、読むときに消える飾りとみなされる）
  return text ? `${"#".repeat(level)} ${text}${text.endsWith("#") ? " #" : ""}` : "";
}
const cell = (runs: Run[]): string => inline(oneLine(runs), false).trim();

function written(b: Block): string {
  switch (b.type) {
    case "heading": return heading(b.level, b.text);
    case "paragraph": return paragraphs(b.text).map((p) => inline(p)).join("\n\n");
    case "rule": return "---";
    case "list":
      return b.items.map((x, n) => {
        const mark = markOf(b.ordered, n);
        return [itemText(mark, x.text), ...(x.items ?? []).map((y, k) => itemText(markOf(x.ordered, k), y.text, " ".repeat(mark.length + 1)))].join("\n");
      }).join("\n");
    case "table": {
      const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
      return [line(b.head.map(cell)), line(b.head.map(() => "---")), ...b.rows.map((r) => line(b.head.map((_, i) => cell(r[i] ?? []))))].join("\n");
    }
    case "note": return `:::${b.tone}\n${textOf(b.blocks)}\n:::`;
    case "figures": return b.items.map((x) => `![${escaped(x.caption.replace(/\s+/g, " ").trim())}](figure:${x.id})`).join("\n");
  }
}
/** まとまりの並び → 本文。 */
export const textOf = (blocks: Block[]): string => blocks.map(written).filter((x) => x.trim()).join("\n\n");
