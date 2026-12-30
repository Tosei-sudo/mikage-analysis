// 本文のまとまり（markdown.ts）と、書く画面（TipTap）の文書の行き来（DOM なし）。
import { type Block, EXAMPLES, type Item, type Run, type Shot, joinLines, wordsIn } from "./markdown";

/** TipTap の文書の 1 つ（ProseMirror の JSON）。 */
export interface Json { type: string; attrs?: Record<string, unknown>; content?: Json[]; marks?: { type: string; attrs?: Record<string, unknown> }[]; text?: string }

// ---- まとまり → 文書 ------------------------------------------------------------------------------------------

function inline(runs: Run[]): Json[] {
  return runs.flatMap((r) => {
    const marks = [...(r.bold ? [{ type: "bold" }] : []), ...(r.href ? [{ type: "link", attrs: { href: r.href } }] : [])];
    return r.text.split("\n").flatMap((text, i): Json[] => [...(i ? [{ type: "hardBreak" }] : []), ...(text ? [{ type: "text", text, ...(marks.length ? { marks } : {}) }] : [])]);
  });
}
const paragraph = (runs: Run[]): Json => { const content = inline(runs); return { type: "paragraph", ...(content.length ? { content } : {}) }; };
const list = (ordered: boolean | undefined, items: Json[]): Json => ({ type: ordered ? "orderedList" : "bulletList", content: items });
const row = (type: string, cells: Run[][]): Json => ({ type: "tableRow", content: cells.map((c) => ({ type, content: [paragraph(c)] })) });

function nodeOf(b: Block): Json {
  switch (b.type) {
    case "heading": { const content = inline(b.text); return { type: "heading", attrs: { level: b.level }, ...(content.length ? { content } : {}) }; }
    case "paragraph": return paragraph(b.text);
    case "rule": return { type: "horizontalRule" };
    case "list":
      return list(b.ordered, b.items.map((x) => ({ type: "listItem", content: [paragraph(x.text), ...(x.items?.length ? [list(x.ordered, x.items.map((y) => ({ type: "listItem", content: [paragraph(y.text)] })))] : [])] })));
    case "table": return { type: "table", content: [row("tableHeader", b.head), ...b.rows.map((r) => row("tableCell", r))] };
    case "note": return { type: "callout", attrs: { tone: b.tone }, content: b.blocks.length ? b.blocks.map(nodeOf) : [{ type: "paragraph" }] };
    case "figures": return { type: "figures", attrs: { items: b.items } };
  }
}
/** 本文 → 文書。見出し「実例」の下には、写真を貼る枠を置く（写真がなければ、保存で消える）。 */
export function docOf(blocks: Block[]): Json {
  const content: Json[] = [];
  blocks.forEach((b, i) => {
    content.push(nodeOf(b));
    if (b.type === "heading" && wordsIn(b.text).trim() === EXAMPLES && blocks[i + 1]?.type !== "figures") content.push({ type: "figures", attrs: { items: [] } });
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

// ---- 文書 → まとまり ------------------------------------------------------------------------------------------

function linesOf(nodes: Json[] = []): Run[][] {
  const out: Run[][] = [[]];
  for (const n of nodes) {
    if (n.type === "hardBreak") out.push([]);
    if (n.type !== "text" || !n.text) continue;
    const href = n.marks?.find((m) => m.type === "link")?.attrs?.href;
    out.at(-1)!.push({ text: n.text, ...(n.marks?.some((m) => m.type === "bold") ? { bold: true as const } : {}), ...(typeof href === "string" && href ? { href } : {}) });
  }
  return out;
}
const runs = (nodes?: Json[]): Run[] => joinLines(linesOf(nodes));
/** 段落がいくつかあれば、行にしてつなぐ。 */
const joined = (nodes: Json[] = []): Run[] => joinLines(nodes.filter((n) => n.content?.length).flatMap((n) => linesOf(n.content)));
const isList = (n: Json): boolean => n.type === "bulletList" || n.type === "orderedList";
/** 項目の中の箇条書き（3 段目から下は、2 段目に並べる）。 */
function inner(n: Json): { text: Run[] }[] {
  return (n.content ?? []).flatMap((x) => [{ text: joined(x.content?.filter((c) => !isList(c))) }, ...(x.content ?? []).filter(isList).flatMap(inner)]);
}
function item(n: Json): Item {
  const lists = (n.content ?? []).filter(isList);
  const text = joined(n.content?.filter((c) => !isList(c)));
  return lists.length ? { text, items: lists.flatMap(inner), ordered: lists[0].type === "orderedList" } : { text };
}
function shots(value: unknown): Shot[] {
  return (Array.isArray(value) ? value : []).flatMap((x: Partial<Shot> | null) => (typeof x?.id === "string" ? [{ id: x.id, caption: typeof x.caption === "string" ? x.caption : "" }] : []));
}

/** 文書 → まとまり（空の段落と、写真のない枠は入らない）。 */
export function blocksFrom(doc: Json): Block[] {
  return (doc.content ?? []).flatMap((n): Block[] => {
    switch (n.type) {
      case "heading": { const text = runs(n.content); return wordsIn(text).trim() ? [{ type: "heading", level: n.attrs?.level === 3 ? 3 : 2, text }] : []; }
      case "paragraph": { const text = runs(n.content); return wordsIn(text).trim() ? [{ type: "paragraph", text }] : []; }
      case "horizontalRule": return [{ type: "rule" }];
      case "bulletList": case "orderedList": return [{ type: "list", ordered: n.type === "orderedList", items: (n.content ?? []).map(item) }];
      case "table": {
        const [head, ...rows] = (n.content ?? []).map((r) => (r.content ?? []).map((c) => joined(c.content)));
        return head ? [{ type: "table", head, rows }] : [];
      }
      case "callout": return [{ type: "note", tone: n.attrs?.tone === "warning" ? "warning" : "note", blocks: blocksFrom(n) }];
      case "figures": { const items = shots(n.attrs?.items); return items.length ? [{ type: "figures", items }] : []; }
      default: return [];
    }
  });
}

/** 文書に載せた写真（どこにあっても）。 */
export function shotsIn(doc: Json): Shot[] {
  return [...(doc.type === "figures" ? shots(doc.attrs?.items) : []), ...(doc.content ?? []).flatMap(shotsIn)];
}

const empty = (r: Run[]): boolean => !wordsIn(r).trim();
/** 書かなかった項目（「光学:」のように、頭の言葉だけのひな形も）。 */
const unwritten = (r: Run[]): boolean => /^[^:：]{0,12}[:：]?$/.test(wordsIn(r).trim()) && (empty(r) || /[:：]$/.test(wordsIn(r).trim()));
/** 公開する本文: ひな形の、書かなかった所（空の項目・行・枠と、中身のない見出し）を除く。 */
export function tidied(blocks: Block[]): Block[] {
  const kept = blocks.flatMap((b): Block[] => {
    if (b.type === "list") {
      const items = b.items.map((x): Item => { const more = x.items?.filter((y) => !unwritten(y.text)); return more?.length ? { ...x, items: more } : { text: x.text }; }).filter((x) => x.items || !unwritten(x.text));
      return items.length ? [{ ...b, items }] : [];
    }
    if (b.type === "table") {
      const rows = b.rows.filter((r) => !r.every(empty));
      return rows.length || !b.head.every(empty) ? [{ ...b, rows }] : [];
    }
    if (b.type === "note") { const inside = tidied(b.blocks); return inside.length ? [{ ...b, blocks: inside }] : []; }
    return [b];
  });
  return kept.filter((b, i) => {
    if (b.type !== "heading") return true;
    // 次の見出し（同じか上の大きさ）までに、見出しでないものがあるか
    for (const x of kept.slice(i + 1)) {
      if (x.type !== "heading") return true;
      if (x.level <= b.level) return false;
    }
    return false;
  });
}
