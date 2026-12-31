// 書く画面（TipTap）に置けるもの: 本文の決まり（markdown.ts）で書けるものだけ。ほかから貼り付けた飾りは、ここにないので落ちる。
import { Extension, Node, mergeAttributes, type Editor } from "@tiptap/core";
import { Bold } from "@tiptap/extension-bold";
import { Document } from "@tiptap/extension-document";
import { HardBreak } from "@tiptap/extension-hard-break";
import { Heading } from "@tiptap/extension-heading";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { Link } from "@tiptap/extension-link";
import { BulletList, ListItem, ListKeymap, OrderedList } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Text } from "@tiptap/extension-text";
import { Dropcursor, Gapcursor, Placeholder, TrailingNode, UndoRedo } from "@tiptap/extensions";
import { Slice, type Node as DocNode, type ResolvedPos } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { ReactNodeViewRenderer } from "@tiptap/react";
import type { Specs } from "../api";
import { type Json, docOf } from "../doc";
import { type Shot, blocksOf, hrefOf } from "../markdown";
import * as m from "../model";
import { FiguresView } from "./FiguresView";

// ---- 部品 --------------------------------------------------------------------------------------------------

/** 注意の枠。 */
const Callout = Node.create({
  name: "callout",
  group: "block",
  content: "(paragraph | heading | list | table | figures)+",
  defining: true,
  addAttributes: () => ({ tone: { default: "note", parseHTML: (el) => (el.getAttribute("data-tone") === "warning" ? "warning" : "note"), renderHTML: (a) => ({ "data-tone": String(a.tone) }) } }),
  parseHTML: () => [{ tag: "div[data-tone]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", mergeAttributes(HTMLAttributes, { role: "note" }), 0],
});

/** 写真の並び（中身は attrs.items。見せ方と説明の欄は FiguresView）。 */
export const Figures = Node.create({
  name: "figures",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes: () => ({
    items: {
      default: [] as Shot[],
      parseHTML: (el) => { try { const v: unknown = JSON.parse(el.getAttribute("data-figures") ?? "[]"); return Array.isArray(v) ? v : []; } catch { return []; } },
      renderHTML: (a) => ({ "data-figures": JSON.stringify(a.items) }),
    },
  }),
  parseHTML: () => [{ tag: "div[data-figures]" }],
  renderHTML: ({ HTMLAttributes }) => ["div", HTMLAttributes],
  addNodeView: () => ReactNodeViewRenderer(FiguresView, {
    // 説明の欄に打っている間は、エディターのキー（消す・元に戻す）を動かさない
    stopEvent: ({ event }) => event.target instanceof HTMLInputElement || event.target instanceof HTMLButtonElement || (event.target instanceof Element && Boolean(event.target.closest("button, input"))),
  }),
});

const listDepth = ($pos: ResolvedPos): number => { let n = 0; for (let d = $pos.depth; d > 0; d--) if ($pos.node(d).type.name === "listItem") n++; return n; };
/** 箇条書きの項目: 中は 1 段まで。 */
const Item = ListItem.extend({
  content: "paragraph list?",
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Tab: () => (listDepth(this.editor.state.selection.$from) >= 2 ? true : this.editor.commands.sinkListItem(this.name)),
    };
  },
});

// （結合したセルは使わない: 貼り付けた表も、1 つずつのセルに）
const cellAttributes = () => ({ colspan: { default: 1, parseHTML: () => 1, rendered: false }, rowspan: { default: 1, parseHTML: () => 1, rendered: false }, colwidth: { default: null, parseHTML: () => null, rendered: false } });
const inCell = ($pos: ResolvedPos): boolean => { for (let d = $pos.depth; d > 0; d--) if (/^table(Cell|Header)$/.test($pos.node(d).type.name)) return true; return false; };
/** 表（1 行目はいつも見出し）。Enter は下のセルへ（最後の行なら 1 行足す）。 */
const Grid = Table.extend({
  renderHTML: () => ["table", ["tbody", 0]],
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      Enter: () => inCell(this.editor.state.selection.$from) && down(this.editor),
    };
  },
  addProseMirrorPlugins() {
    return [...(this.parent?.() ?? []), headerRow];
  },
});
function down(editor: Editor): boolean {
  const { $from } = editor.state.selection;
  let d = $from.depth;
  while (d > 0 && $from.node(d).type.name !== "tableRow") d--;
  const col = $from.index(d);
  const table = $from.node(d - 1);
  const row = $from.index(d - 1);
  if (row === table.childCount - 1 && !editor.commands.addRowAfter()) return false;
  const now = editor.state.doc.resolve($from.before(d));
  const at = now.pos + now.nodeAfter!.nodeSize;
  const next = editor.state.doc.nodeAt(at);
  if (!next) return false;
  let to = at + 1;
  for (let i = 0; i < Math.min(col, next.childCount - 1); i++) to += next.child(i).nodeSize;
  editor.view.dispatch(editor.state.tr.setSelection(TextSelection.near(editor.state.doc.resolve(to + 1))).scrollIntoView());
  return true;
}
/** 1 行目を見出しに、ほかをふつうのセルに（貼り付けた表、1 行目を消した表）。 */
const headerRow = new Plugin({
  key: new PluginKey("knowledgeHeaderRow"),
  appendTransaction: (transactions, _before, state) => {
    if (!transactions.some((t) => t.docChanged)) return null;
    const { tr, schema } = state;
    state.doc.descendants((node, pos) => {
      if (node.type.name !== "table") return node.type.name === "callout" || node.type.name === "doc";
      node.forEach((row, rowAt, n) => row.forEach((cell, cellAt) => {
        const want = n ? schema.nodes.tableCell : schema.nodes.tableHeader;
        if (cell.type !== want) tr.setNodeMarkup(pos + 1 + rowAt + 1 + cellAt, want);
      }));
      return false;
    });
    return tr.docChanged ? tr : null;
  },
});

// ---- 諸元の行 ------------------------------------------------------------------------------------------------

const specKey = new PluginKey<{ specs: Specs[]; set: DecorationSet }>("knowledgeSpecs");
/** 表に足して見せる諸元（書き込まない）を替える。 */
export function showSpecs(editor: Editor, specs: Specs[]): void {
  if (specKey.getState(editor.state)?.specs !== specs) editor.view.dispatch(editor.state.tr.setMeta(specKey, specs).setMeta("addToHistory", false));
}
function specRow(cells: string[]): HTMLElement {
  const tr = document.createElement("tr");
  tr.className = "specRow";
  tr.contentEditable = "false";
  tr.title = "分類体系の諸元（分類体系を変更すると、ここにも反映）";
  cells.forEach((text, i) => {
    const td = document.createElement("td");
    td.textContent = text;
    if (!i) {
      const mark = document.createElement("small");
      mark.textContent = "諸元";
      td.append(mark);
    }
    tr.append(td);
  });
  return tr;
}
function specMarks(doc: DocNode, specs: Specs[]): DecorationSet {
  const out: Decoration[] = [];
  let done = !specs.length;
  doc.forEach((table, at) => {
    if (done || table.type.name !== "table") return;
    const rows = Array.from({ length: table.childCount }, (_, i) => Array.from({ length: table.child(i).childCount }, (_x, k) => table.child(i).child(k).textContent));
    const add = m.specRows(rows[0] ?? [], rows.slice(1), specs);
    if (!add) return;
    done = true;
    add.rows.forEach((r, i) => out.push(Decoration.widget(at + 1 + table.child(0).nodeSize, () => specRow(r), { side: -1, key: `${i}|${r.join("|")}`, ignoreSelection: true })));
    let rowAt = at + 1;
    table.forEach((row, _o, n) => {
      let cellAt = rowAt + 1;
      row.forEach((cell, _p, k) => {
        const f = add.fills.find((x) => x.row === n - 1 && x.col === k);
        if (f) out.push(Decoration.node(cellAt, cellAt + cell.nodeSize, { "data-spec": f.text }));
        cellAt += cell.nodeSize;
      });
      rowAt += row.nodeSize;
    });
  });
  return DecorationSet.create(doc, out);
}
const SpecRows = Extension.create({
  name: "specRows",
  addProseMirrorPlugins: () => [new Plugin({
    key: specKey,
    state: {
      init: () => ({ specs: [] as Specs[], set: DecorationSet.empty }),
      apply: (tr, was) => {
        const specs = (tr.getMeta(specKey) as Specs[] | undefined) ?? was.specs;
        return specs === was.specs && !tr.docChanged ? was : { specs, set: specMarks(tr.doc, specs) };
      },
    },
    props: { decorations: (state) => specKey.getState(state)?.set },
  })],
});

// ---- 貼り付け ------------------------------------------------------------------------------------------------

/** 貼り付けた素の文: 本文の決まり（Markdown）として読む。セルの中では 1 行に。 */
const PlainPaste = Extension.create({
  name: "plainPaste",
  addProseMirrorPlugins() {
    const { schema } = this.editor;
    return [new Plugin({
      props: {
        clipboardTextParser: (text, $context) => {
          const blocks = inCell($context) ? [{ type: "paragraph" as const, text: [{ text: text.trim().replace(/\s*[\n\t]\s*/g, " ") }] }] : blocksOf(text);
          const doc = schema.nodeFromJSON({ type: "doc", content: blocks.length ? docOf(blocks).content : [{ type: "paragraph" }] } satisfies Json);
          const open = (n: DocNode | null) => (n?.type.name === "paragraph" ? 1 : 0);
          return new Slice(doc.content, open(doc.firstChild), open(doc.lastChild));
        },
      },
    })];
  },
});

export const WebLink = Link.configure({
  openOnClick: false, autolink: true, linkOnPaste: true, protocols: ["knowledge"], HTMLAttributes: { target: null, rel: null },
  isAllowedUri: (url) => Boolean(hrefOf(url ?? "")), shouldAutoLink: (url) => /^https?:\/\//.test(url),
});

/** 本文のエディターに置くもの。 */
export const bodyExtensions = [
  Document, Paragraph, Text, Bold, HardBreak, Heading.configure({ levels: [2, 3] }), HorizontalRule, WebLink, BulletList, OrderedList, Item, ListKeymap, Grid, TableRow,
  TableCell.extend({ content: "paragraph", addAttributes: cellAttributes }), TableHeader.extend({ content: "paragraph", addAttributes: cellAttributes }),
  Callout, Figures, SpecRows, PlainPaste, UndoRedo, Dropcursor, Gapcursor, TrailingNode,
  Placeholder.configure({ includeChildren: true, placeholder: ({ node, pos, editor }) => (node.type.name === "heading" ? "見出し" : inCell(editor.state.doc.resolve(pos)) || editor.state.doc.resolve(pos).parent.type.name.startsWith("table") ? "" : "文を入力") }),
];
/** 「ひと目で」のエディターに置くもの（1 段落、太字だけ）。 */
export const summaryExtensions = [
  Document.extend({ content: "paragraph" }), Paragraph, Text, Bold, UndoRedo,
  Placeholder.configure({ placeholder: "最も重要な決め手を 1〜2 文で（一覧の検索と、記録フォームの画面の先頭に表示）" }),
];

// ---- 写真を置く -----------------------------------------------------------------------------------------------

/** 本文に一度でも入ったエディター（まだなら、道具で入れる写真は「実例」の下へ）。 */
export const visited = new WeakSet<Editor>();
/** 写真を本文に置く: 写真の並びを選んでいればその終わりに、なければカーソルの段の下に（すぐ下に写真の並びがあれば、その終わりに）。 */
export function insertShots(editor: Editor, ids: string[], at = visited.has(editor) ? undefined : examplesAt(editor)): void {
  const items = ids.map((id): Shot => ({ id, caption: "" }));
  if (!items.length) return;
  const { state } = editor;
  const { selection: sel, doc, schema } = state;
  const more = (pos: number): boolean => {
    const n = pos <= doc.content.size ? doc.nodeAt(pos) : null;
    if (n?.type.name !== "figures") return false;
    editor.view.dispatch(state.tr.setNodeMarkup(pos, undefined, { items: [...(n.attrs.items as Shot[]), ...items] }));
    return true;
  };
  if (more(at ?? sel.from)) return;
  const $at = doc.resolve(Math.min(at ?? sel.from, doc.content.size));
  const next = $at.depth ? $at.after(1) : $at.pos;
  if (more(next)) return;
  const here = $at.depth ? $at.node(1) : null;
  const empty = here?.type.name === "paragraph" && !here.content.size;
  editor.view.dispatch(state.tr.replaceWith(empty ? $at.before(1) : next, next, schema.nodes.figures.create({ items })).scrollIntoView());
}
/** 「実例」の写真の並び（なければ最後の並び）の場所。 */
function examplesAt(editor: Editor): number | undefined {
  let found: number | undefined;
  let after = false;
  let sure = false;
  editor.state.doc.forEach((n, at) => {
    if (n.type.name === "figures" && !sure) { found = at; sure = after; }
    after = n.type.name === "heading" && n.textContent.trim() === "実例";
  });
  return found;
}
