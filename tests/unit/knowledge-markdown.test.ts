// 記事の本文を読む・書く（src/knowledge/markdown.ts）。読み方は MIKAGE と同じ例で（mikage/tests/knowledge_markdown.json）。
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { type Block, blocksOf, hrefOf, plainOf, shotsOf, textOf } from "../../src/knowledge/markdown";

const DIR = resolve(process.env.MIKAGE_DIR || join(__dirname, "..", "..", "..", "QGIS_SKYWATCH"));
const FILE = join(DIR, "mikage", "tests", "knowledge_markdown.json");
const CASES = existsSync(FILE) ? (JSON.parse(readFileSync(FILE, "utf-8")) as { name: string; text: string; blocks: Block[]; plain: string }[]) : [];

describe.skipIf(!CASES.length)("MIKAGE と同じ例", () => {
  it.each(CASES.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    expect(blocksOf(c.text)).toEqual(c.blocks);
    expect(plainOf(c.text)).toBe(c.plain);
    // 書いたものを読むと、同じ中身
    expect(blocksOf(textOf(c.blocks))).toEqual(c.blocks);
  });
});

/** 書いて、読む。 */
const again = (blocks: Block[]): Block[] => blocksOf(textOf(blocks));
const p = (text: string): Block => ({ type: "paragraph", text: [{ text }] });

describe("書いたものを読むと同じ中身", () => {
  it("行の頭の字は、印にならない", () => {
    for (const text of ["# 見出しではない", "- 点", "+ 点", "* 点", "1. 数", "２） 全角の数", "12) 数", ":::note", ":::", "---", "***", "___", "| a | b |\n| --- | --- |", "a | b\n-", "![x](figure:KF-2M8XQ4RT)",
      "**太字ではない**", "[名前](https://example.jp)", "C:\\data\\*", "一\n# 二\n- 三\n4. 四", "a \\| b"]) {
      expect(again([p(text)]), text).toEqual([p(text)]);
    }
  });
  it("見出しの終わりの #、セルの中の縦線と改行", () => {
    expect(again([{ type: "heading", level: 3, text: [{ text: "C#" }] }])).toEqual([{ type: "heading", level: 3, text: [{ text: "C#" }] }]);
    expect(again([{ type: "table", head: [[{ text: "所" }], []], rows: [[[{ text: "a|b\\" }], [{ text: "一\n二" }]], [[], []]] }]))
      .toEqual([{ type: "table", head: [[{ text: "所" }], []], rows: [[[{ text: "a|b\\" }], [{ text: "一 二" }]], [[], []]] }]);
  });
  it("リンクの前後の改行（リンクの名前には入らない）", () => {
    const text = "前\n[一](https://example.jp)\n後\n**[二](https://example.com)**\n**太**";
    expect(textOf(blocksOf(text))).toBe(text);
    expect(textOf([{ type: "paragraph", text: [{ text: "一", href: "https://example.jp" }, { text: "\n" }, { text: "二", href: "https://example.jp" }] }])).toBe("[一](https://example.jp)\n[二](https://example.jp)");
  });
  it("箇条書き: 中の 1 段・続きの行・空の項目・隣の箇条書き", () => {
    const blocks: Block[] = [
      { type: "list", ordered: true, items: [{ text: [{ text: "一\n- 続き" }], items: [{ text: [{ text: "中" }] }, { text: [{ text: "中 2\n続き" }] }], ordered: true }, { text: [] }, { text: [{ text: "三", bold: true }] }] },
      { type: "list", ordered: true, items: [{ text: [{ text: "別" }] }] },
      p("段落"),
    ];
    expect(again(blocks)).toEqual(blocks);
  });
  it("太字とリンクの続き", () => {
    const blocks: Block[] = [{ type: "paragraph", text: [{ text: "甲", bold: true }, { text: "乙", bold: true, href: "https://example.jp/a" }, { text: "丙\n" }, { text: "丁 * [1]", bold: true }] }];
    expect(again(blocks)).toEqual(blocks);
  });
  it("空の行を入れた段落は 2 つに、空のまとまりは消える", () => {
    expect(again([p("一\n\n二"), p(""), { type: "heading", level: 2, text: [] }, { type: "figures", items: [] }])).toEqual([p("一"), p("二")]);
    expect(again([{ type: "paragraph", text: [{ text: "一\n\n二", bold: true }] }])).toEqual(["一", "二"].map((text) => ({ type: "paragraph", text: [{ text, bold: true }] })));
  });
  it("枠の中", () => {
    const blocks: Block[] = [{ type: "note", tone: "warning", blocks: [p("一"), { type: "list", ordered: false, items: [{ text: [{ text: "二" }] }] }, { type: "figures", items: [{ id: "KF-AAAA2222", caption: "図 [1]" }] }] }, p("三")];
    expect(again(blocks)).toEqual(blocks);
    expect(shotsOf(blocks)).toEqual(["KF-AAAA2222"]);
  });
  it("でたらめに組んでも崩れない", () => {
    // 決まった種の乱数（落ちたら、同じものがもう一度出る）
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    const pieces = ["船尾", "**", "*", "#", "- ", "1. ", "|", ":", ":::", "[", "]", "(", ")", "\\", "!", "_", "a b", "---", "KN-7Q3KD9XM", "　", "+", "２."];
    const word = () => Array.from({ length: 1 + rnd(5) }, () => pieces[rnd(pieces.length)]).join("");
    const runs = (lines = true) => [...Array.from({ length: 1 + rnd(3) }, () => ({ text: word() + (lines && !rnd(4) ? `\n${word()}` : ""), ...(rnd(3) ? {} : { bold: true as const }), ...(rnd(4) ? {} : { href: `https://example.jp/${rnd(1000)}` }) }))];
    const block = (): Block => {
      switch (rnd(5)) {
        case 0: return { type: "heading", level: 2, text: runs(false) };
        case 1: return { type: "list", ordered: !rnd(2), items: Array.from({ length: 1 + rnd(3) }, () => ({ text: runs(), ...(rnd(2) ? {} : { items: [{ text: runs() }], ordered: !rnd(2) }) })) };
        case 2: return { type: "table", head: [runs(false), runs(false)], rows: [[runs(false), runs(false)]] };
        default: return { type: "paragraph", text: runs() };
      }
    };
    for (let i = 0; i < 3000; i++) {
      const once = again([block(), block(), block()]);
      expect(again(once), textOf(once)).toEqual(once);
    }
  });
});

it("リンクにできるアドレス", () => {
  expect(hrefOf(" https://example.jp/a(1) b ")).toBe("https://example.jp/a%281%29%20b");
  expect(hrefOf("knowledge:KN-7Q3KD9XM")).toBe("knowledge:KN-7Q3KD9XM");
  expect(hrefOf("javascript:alert(1)")).toBe("");
});
