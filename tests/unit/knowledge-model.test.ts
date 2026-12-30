// ナレッジの画面の決まり（DOM なし）: 分類の木と件数、検索（別名でも）、承認の要否、諸元の行、ひな形、版の違い、書く画面の文書。
import { describe, expect, it } from "vitest";
import type { Article, ClassRow, Home, KindInfo, Link, Specs } from "../../src/knowledge/api";
import { changed, linesOf, partsOf, rowsOf } from "../../src/knowledge/diff";
import { type Json, blocksFrom, docOf, shotsIn, tidied } from "../../src/knowledge/doc";
import { type Block, blocksOf, textOf } from "../../src/knowledge/markdown";
import * as m from "../../src/knowledge/model";

const CLASSES: ClassRow[] = [
  { id: "c1", path: ["船舶"], aliases: [], members: [] },
  { id: "c2", path: ["船舶", "貨物船"], aliases: ["カーゴ"], members: [] },
  { id: "c3", path: ["船舶", "貨物船", "コンテナ船"], aliases: [], members: [] },
  { id: "c4", path: ["船舶", "支援船", "〇〇級"], aliases: [], members: [{ id: "m1", name: "△△", aliases: ["AA-101", "Sankaku"] }] },
  { id: "c5", path: ["航空機"], aliases: [], members: [] },
];
const link = (id: string): Link => {
  const c = CLASSES.find((x) => x.id === id);
  return c ? { kind: "CLASS", id, name: m.keyOf(c.path) } : { kind: "MEMBER", id, name: "△△", of: "船舶 > 支援船 > 〇〇級" };
};
const article = (id: string, part: Partial<Article> & { on?: string[] } = {}): Article => {
  const { on = [], ...rest } = part;
  return {
    id, kind: "IDENTIFY", title: id, summary: "", body: "", links: on.map(link), reviewMonths: 0, level: "", manager: "", firstBy: "root", firstAt: 1, by: "root", at: 1,
    reviewAt: null, checkedBy: "", checkedAt: null, archived: false, revision: 1, ...rest,
  };
};
const tree = m.treeOf(CLASSES);
const kinds: KindInfo[] = (["IDENTIFY", "METHOD", "CLASS_RULE", "WORK_RULE"] as const).map((id) => ({ id, name: id, about: "", approval: id.endsWith("RULE"), reviewMonths: 0, template: "" }));
const home = (user: string, manager = false): Home => ({ user, manager, now: 0, note: "", people: [], kinds, reviewMonths: [0], classes: CLASSES, levels: false, attachments: true, fileMax: 1, records: true });

describe("分類と件数", () => {
  it("表にない段も木に入る（分類の ID はなし）", () => {
    expect(tree.roots.map((n) => n.name)).toEqual(["船舶", "航空機"]);
    expect(tree.by.get("船舶 > 支援船")).toMatchObject({ id: "", name: "支援船" });
    expect(tree.ids.get("C3")?.key).toBe("船舶 > 貨物船 > コンテナ船");
  });
  const list = [
    article("a", { on: ["c2", "c3"] }), article("b", { kind: "METHOD", on: ["c1"] }), article("c", { on: ["m1"], reviewAt: 50 }),
    article("d", { on: ["c5"], archived: true, reviewAt: 1 }), article("e", { links: [{ kind: "CLASS", id: "x", name: "船舶 > 消えた", gone: true }] }),
  ];
  it("下の分類の分も数え、1 つの記事は 1 回だけ。種類と分類は、もう片方の選び方の中で", () => {
    const all = m.countsOf(list, m.EVERYWHERE, 100);
    expect(all).toMatchObject({ all: 4, kinds: { IDENTIFY: 3, METHOD: 1 }, review: 1, archived: 1 });
    expect(Object.fromEntries(all.classes)).toEqual({ "船舶": 3, "船舶 > 貨物船": 1, "船舶 > 貨物船 > コンテナ船": 1, "船舶 > 支援船": 1, "船舶 > 支援船 > 〇〇級": 1 });
    const some = m.countsOf(list, { kind: "IDENTIFY", at: "船舶", care: "" }, 100);
    expect(some.all).toBe(3);
    expect(some.classes.get("船舶")).toBe(2);
  });
  it("選んだ所の記事: 種類と分類は重ねる。手入れはそれだけ", () => {
    const ids = (w: Partial<m.Where>) => m.onShelf(list, { ...m.EVERYWHERE, ...w }, 100).map((a) => a.id);
    expect(ids({})).toEqual(["a", "b", "c", "e"]);
    expect(ids({ kind: "IDENTIFY", at: "船舶" })).toEqual(["a", "c"]);
    expect(ids({ at: "船舶 > 貨物" })).toEqual([]);
    expect(ids({ care: "archived" })).toEqual(["d"]);
    expect(ids({ care: "review" })).toEqual(["c"]);
  });
});

describe("検索", () => {
  const pages = [
    article("KN-AAAAAAA1", { title: "貨物船の見分け方", on: ["c2"], at: 1, body: "## 見る所\n\n- 甲板の**クレーン**\n- 船橋" }),
    article("KN-AAAAAAA2", { title: "支援船の要領", on: ["c4"], at: 3, summary: "**クレーン**は 1 基" }),
    article("KN-AAAAAAA3", { title: "クレーンの数え方", at: 2 }),
  ].map((a) => m.pageOf(a, tree));
  const find = (q: string) => m.search(pages, m.wordsOf(q)).map((h) => [h.a.id.at(-1), h.line]);
  it("題名・ひと目で・本文の順に近いものから、当たった行つき", () => {
    expect(find("クレーン")).toEqual([["3", ""], ["2", "クレーンは 1 基"], ["1", "甲板のクレーン"]]);
    expect(find("くれーん 船橋")).toEqual([["1", "甲板のクレーン"]]);
    expect(find("")).toHaveLength(3);
    expect(find("ない言葉")).toEqual([]);
  });
  it("分類の別名・個体の名前と別名・ID でも（全角・半角、かな・カナの違いは無視）", () => {
    expect(find("かーご")).toEqual([["1", ""]]);
    expect(find("ＳＡＮＫＡＫＵ")).toEqual([["2", ""]]);
    expect(find("aa-101")).toEqual([["2", ""]]);
    expect(find("船舶")).toHaveLength(2);
    expect(find("kn-aaaaaaa3")).toEqual([["3", ""]]);
  });
  it("当たった所に印", () => {
    expect(m.marked("SAR のｶﾒﾗ", ["sar", "かめら"])).toEqual([{ text: "SAR", hit: true }, { text: " の", hit: false }, { text: "ｶﾒﾗ", hit: true }]);
    expect(m.marked("㍍", ["ーと"])).toEqual([{ text: "㍍", hit: true }]);
    expect(m.around("あ".repeat(50) + "印" + "い".repeat(50), ["印"], 40)).toMatch(/^…あ{12}印い{27}…$/);
  });
});

describe("承認・見直し", () => {
  const rule = article("r", { kind: "CLASS_RULE", manager: "SATO" });
  it("ルールは、管理人のほかは承認を待つ（種類を変えても）", () => {
    expect(m.needsApproval(home("yamada"), null, "IDENTIFY")).toBe(false);
    expect(m.needsApproval(home("yamada"), null, "WORK_RULE")).toBe(true);
    expect(m.needsApproval(home("yamada"), rule, "IDENTIFY")).toBe(true);
    expect(m.needsApproval(home("sato"), rule, "CLASS_RULE")).toBe(false);
    expect(m.needsApproval(home("root", true), null, "WORK_RULE")).toBe(false);
  });
  it("間隔の言い方と、見直しの日", () => {
    expect([0, 3, 12, 24].map(m.monthsWord)).toEqual(["なし", "3 か月後", "1 年後", "2 年後"]);
    expect(m.reviewDay(0, 12)).toBe(365 * 86_400_000);
  });
});

describe("諸元とひな形", () => {
  const specs: Specs[] = [
    { id: "c2", name: "船舶 > 貨物船", specs: [{ name: "全長", text: "120 m" }] },
    { id: "c3", name: "船舶 > 貨物船 > コンテナ船", specs: [{ name: "全長", text: "300 m" }, { name: "全幅", text: "40 m" }] },
  ];
  it("名前の合う列に。もう書いてある行は、空のセルだけ", () => {
    expect(m.specRows(["所", "コンテナ船", "貨物船", "備考"], [["甲板", "", "", ""]], specs))
      .toEqual({ rows: [["全長", "300 m", "120 m", ""], ["全幅", "40 m", "", ""]], fills: [] });
    expect(m.specRows(["所", "コンテナ船", "貨物船"], [["全長", "約 300 m", ""], ["全幅", "", ""]], specs))
      .toEqual({ rows: [], fills: [{ row: 0, col: 2, text: "120 m" }, { row: 1, col: 1, text: "40 m" }] });
    expect(m.specRows(["書き方", "良い・悪い"], [], specs)).toBeNull();
    expect(m.specTable(blocksOf("| 書き方 | 良い |\n| --- | --- |\n\n| 所 | 貨物船 |\n| --- | --- |"), specs)?.add.rows).toEqual([["全長", "120 m"], ["全幅", ""]].slice(0, 1));
    expect(m.specSheet(specs)).toEqual([["諸元", "貨物船", "コンテナ船"], ["全長", "120 m", "300 m"], ["全幅", "", "40 m"]]);
    expect(m.specSheet([])).toEqual([]);
  });
  it("ひな形の表の列は、選んだ分類の名前に", () => {
    const kind = { ...kinds[0], template: "## 見る所\n\n| 見る所 | 分類 A | 分類 B |\n| --- | --- | --- |\n| 船尾 |  |  |\n\n## 実例\n" };
    expect(m.templateFor(kind, [])).toContain("| 見る所 | 分類 A | 分類 B |");
    expect(m.templateFor(kind, [link("c2")])).toContain("| 見る所 | 貨物船 |\n| --- | --- |\n| 船尾 |  |");
    expect(m.templateFor(kind, [link("c2"), link("c3"), link("m1")])).toContain("| 見る所 | 貨物船 | コンテナ船 | △△ |");
  });
});

describe("版の違い", () => {
  const rows = (a: string, b: string) => rowsOf(blocksOf(a), blocksOf(b));
  it("変わった行は言葉ごとに。変わらない所は省く", () => {
    const got = rows("## 見る所\n\n- 甲板は平ら\n- 船橋は船尾\n- 煙突は右\n- 錨\n\n終わり", "## 見る所\n\n- 甲板は平ら\n- 船橋は船首\n- 煙突は右\n- 錨\n\n終わり");
    expect(got.map((r) => (r.how === "skip" ? `…${r.count}` : `${r.how} ${r.line.text}`))).toEqual(["same 見る所", "same ・甲板は平ら", "change ・船橋は船首", "same ・煙突は右", "…2"]);
    const change = got.find((r) => r.how === "change");
    expect(change?.how === "change" && change.parts.filter((p) => p.how !== "same").map((p) => `${p.how} ${p.text}`)).toEqual(["del 船尾", "add 船首"]);
  });
  it("足した行・消した行・表の行・写真の説明", () => {
    const got = rows("一\n\n| 所 | A |\n| --- | --- |\n| 船尾 | 平ら |\n\n![前](figure:KF-2M8XQ4RT)", "一\n\n二つ目の段落\n\n| 所 | A |\n| --- | --- |\n| 船尾 | 丸い |\n\n![後](figure:KF-2M8XQ4RT)\n![別](figure:KF-2M8XQ4RU)");
    expect(got.filter((r) => r.how !== "same").map((r) => (r.how === "skip" ? "…" : `${r.how} ${r.line.text}`))).toEqual(["add 二つ目の段落", "change 船尾 ｜ 丸い", "change 後", "add 別"]);
    expect(changed(rows("一\n\n二", "一\n\n二"))).toBe(false);
    expect(rows("", "一")).toHaveLength(1);
  });
  it("言葉ごとの違いを戻すと、元の文", () => {
    for (const [a, b] of [["船尾に発射機がある", "船尾の端に発射機があれば"], ["", "新しい"], ["古い", ""], ["同じ", "同じ"]]) {
      const parts = partsOf(a, b);
      expect(parts.filter((p) => p.how !== "add").map((p) => p.text).join("")).toBe(a);
      expect(parts.filter((p) => p.how !== "del").map((p) => p.text).join("")).toBe(b);
    }
  });
  it("行の数だけ（枠の中・改行も）", () => {
    expect(linesOf(blocksOf(":::warning\n一\n二\n:::\n\n1. 数\n   続き")).map((l) => `${l.indent}${l.text}`)).toEqual(["0［間違えやすいこと］", "1一", "1二", "01. 数", "0続き"]);
  });
});

describe("書く画面の文書", () => {
  const BODY = "## 見る所\n\n**太字**と[リンク](https://example.jp)\n次の行\n\n| 所 | A |\n| --- | --- |\n| 船尾 |  |\n\n1. 一\n   - 中\n2. 二\n\n:::warning\n注意\n:::\n\n---\n\n![説明](figure:KF-2M8XQ4RT)";
  it("本文 → 文書 → 本文で、同じ中身", () => {
    const blocks = blocksOf(BODY);
    expect(blocksFrom(docOf(blocks))).toEqual(blocks);
    expect(textOf(blocksFrom(docOf(blocks)))).toBe(BODY);
    expect(shotsIn(docOf(blocks))).toEqual([{ id: "KF-2M8XQ4RT", caption: "説明" }]);
  });
  it("「実例」の下に写真の枠（写真がなければ、本文には残らない）", () => {
    const doc = docOf(blocksOf("## 実例"));
    expect(doc.content?.map((n) => n.type)).toEqual(["heading", "figures"]);
    expect(textOf(blocksFrom(doc))).toBe("## 実例");
    expect(docOf([]).content).toEqual([{ type: "paragraph" }]);
  });
  it("3 段目の箇条書きは 2 段目に、項目の中の段落は改行に", () => {
    const li = (...content: Json[]): Json => ({ type: "listItem", content });
    const p = (text: string): Json => ({ type: "paragraph", content: [{ type: "text", text }] });
    const ul = (...content: Json[]): Json => ({ type: "bulletList", content });
    expect(textOf(blocksFrom({ type: "doc", content: [ul(li(p("一"), p("続き"), ul(li(p("二"), ul(li(p("三")))))))] }))).toBe("- 一\n  続き\n  - 二\n  - 三");
  });
  it("公開では、書かなかった所を除く", () => {
    const template: Block[] = blocksOf("## 見る所\n\n| 所 | A |\n| --- | --- |\n| 船尾 | 平ら |\n|  |  |\n\n## 手順\n\n1. \n2. 二\n3. \n\n## 理由\n\n### 細かい理由\n\n## 例\n\n### 例 1\n\n文\n\n## 実例");
    expect(textOf(tidied(template))).toBe("## 見る所\n\n| 所 | A |\n| --- | --- |\n| 船尾 | 平ら |\n\n## 手順\n\n1. 二\n\n## 例\n\n### 例 1\n\n文");
  });
});
