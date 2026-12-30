// 「データ管理」の計算（src/manage/）: 分類の木と検索、残す分類、変更の言い方、似た名前の組、手で直すもの。
import { describe, expect, it } from "vitest";
import type { Board } from "../../src/dash/impact";
import { type Layout, layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import type { SharedItem } from "../../src/dash/shared";
import { panel } from "../../src/dash/templates";
import type { Change, ClassRow } from "../../src/manage/api";
import * as m from "../../src/manage/model";
import { alikeTo, similarOf } from "../../src/manage/similar";
import { finderOf, usesOf } from "../../src/manage/uses";

const row = (name: string, below = 0, aliases: string[] = []): ClassRow => ({ id: `id:${name}`, path: name.split(" > "), aliases, members: 0, rows: below, below, last: null });
const CLASSES = [
  row("船舶", 5000), row("船舶 > 貨物船", 3120), row("船舶 > 貨物船 > コンテナ船", 1406), row("船舶 > 貨物", 486, ["カーゴ"]), row("船舶 > 貨物 > コンテナ船", 95), row("船舶 > 貨物 > 自動車運搬船", 41),
  row("船舶 > 一般貨物船", 158), row("船舶 > 支援船", 40), row("船舶 > その他", 3), row("航空機", 900), row("航空機 > 輸送ヘリコプター", 212), row("航空機 > 輸送ヘリ", 61), row("航空機 > その他", 9), row("車両 > 貨物", 7),
];
const tree = m.treeOf(CLASSES);
const node = (name: string) => tree.by.get(name)!;

describe("分類の木と検索", () => {
  it("上の分類が表になければ、根に", () => {
    expect(tree.roots.map((n) => n.key)).toEqual(["船舶", "航空機", "車両 > 貨物"]);
    expect(m.aboves(node("船舶 > 貨物 > コンテナ船")).map((n) => n.name)).toEqual(["貨物", "船舶"]);
  });
  it("開いている段だけ。検索は、当たった分類とその上（別名でも、上の名前と合わせても）", () => {
    const names = (open: string[], q: string) => m.linesOf(tree, new Set(open.map((x) => `id:${x}`)), q).map((l) => `${l.depth} ${l.n.name}${l.alias ? `（${l.alias}）` : ""}`);
    expect(names([], "")).toEqual(["0 船舶", "0 航空機", "0 貨物"]);
    expect(names(["航空機"], "")).toEqual(["0 船舶", "0 航空機", "1 輸送ヘリコプター", "1 輸送ヘリ", "1 その他", "0 貨物"]);
    expect(names([], "カーゴ")).toEqual(["0 船舶", "1 貨物（カーゴ）"]);
    expect(names([], "ﾍﾘ")).toEqual(["0 航空機", "1 輸送ヘリコプター", "1 輸送ヘリ"]);
    expect(names([], "車両 貨物")).toEqual(["0 貨物"]);
  });
});

describe("残す分類", () => {
  it("既定は記録がいちばん多いもの。チェックした分類の下にあるものは残せない", () => {
    const picked = [node("船舶 > 貨物"), node("船舶 > 貨物船"), node("船舶 > 一般貨物船")];
    expect(m.keptOf(picked, "")?.name).toBe("貨物船");
    expect(m.keptOf(picked, "id:船舶 > 貨物")?.name).toBe("貨物");
    const under = [node("船舶 > 貨物"), node("船舶 > 貨物 > コンテナ船")];
    expect(m.blocked(under[1], under)).toBe("「貨物」の下の分類なので残せない");
    expect(m.keptOf(under, "id:船舶 > 貨物 > コンテナ船")?.name).toBe("貨物");
    expect(m.keptOf([], "")).toBeUndefined();
  });
  it("別名に残せるのは、残す分類とちがう名前だけ", () => {
    expect(m.keepable([node("船舶 > 貨物"), node("車両 > 貨物")], node("船舶 > 貨物船"))).toEqual(["貨物"]);
    expect(m.keepable([node("船舶 > 貨物 > コンテナ船")], node("船舶 > 貨物船 > コンテナ船"))).toEqual([]);
  });
  it("「両方を合わせる」の言葉。見出しのある諸元は、中身がわからないので言わない", () => {
    const of = (...texts: string[]) => m.together(texts.map((text, i) => ({ id: String(i), kinds: [], text })));
    expect(of("停泊、航行、荷役", "停泊、沖待ち")).toBe("停泊、航行、荷役、沖待ち");
    expect(of("船体: 3 本", "船体: 4 本")).toBe("");
  });
});

describe("変更の言い方", () => {
  const change = (more: Partial<Change>): Change => ({ id: "1", kind: "CLASS_MERGE", state: "DONE", before: [], after: "", reason: "", rows: 0, total: 0, back: null, by: "", at: null, doneAt: null, undoneBy: "", undoneAt: null, running: false, problem: "", can: { resume: false, undo: false }, ...more });
  it("したこと: 統合・名前の変更・移動。知らない種類も出せる", () => {
    const said = (kind: string, before: string[], after: string) => m.kindWord({ kind, before, after });
    expect(said("CLASS_MERGE", ["船舶 > 貨物"], "船舶 > 貨物船")).toBe("分類の統合");
    expect(said("CLASS_RENAME", ["船舶 > 貨物"], "船舶 > カーゴ")).toBe("分類の名前の変更");
    expect(said("CLASS_RENAME", ["車両 > クレーン車"], "車両 > 建設車両 > クレーン車")).toBe("分類の移動");
    expect(said("CLASS_RENAME", ["車両 > クレーン"], "建物 > クレーン車")).toBe("分類の移動と名前の変更");
    expect(said("ACTIVITY_MERGE", ["入航"], "入港")).toBe("活動の統合");
    expect(said("DATA_FIX", [], "")).toBe("データの変更");
  });
  it("同じ所の分類どうしは名前だけ、ほかは道筋ごと", () => {
    expect(m.wordsOfChange({ before: ["船舶 > 貨物", "船舶 > 一般貨物船"], after: "船舶 > 貨物船" })).toEqual({ before: "貨物・一般貨物船", after: "貨物船" });
    expect(m.wordsOfChange({ before: ["車両 > 貨物"], after: "船舶 > 貨物船" })).toEqual({ before: "車両 › 貨物", after: "船舶 › 貨物船" });
    expect(m.wordsOfChange({ before: ["入航"], after: "入港" })).toEqual({ before: "入航", after: "入港" });
  });
  it("進み具合: 統合は書き換えた件数、元に戻す間は戻した件数", () => {
    expect(m.progressOf(change({ state: "RUNNING", rows: 310, total: 902 }))).toEqual({ part: 310 / 902, text: "310 / 902 件" });
    expect(m.progressOf(change({ state: "UNDOING", rows: 902, total: 902, back: 1 }))).toEqual({ part: 1 / 902, text: "1 / 902 件" });
    expect(m.progressOf(change({ state: "RUNNING" })).part).toBe(0);
    expect(m.stateWord(change({ state: "RUNNING" }))).toBe("途中");
    expect(m.stateWord(change({ state: "RUNNING", running: true }))).toBe("実行中");
    expect(m.movedWord({ joined: 1, moved: 0 })).toBe("同名 1 を統合");
    expect(m.movedWord({ joined: 0, moved: 0 })).toBe("");
  });
});

describe("似た名前の組", () => {
  const said = (rows: ClassRow[]) => similarOf(m.treeOf(rows)).map((g) => [g.lead.key, ...g.list.map((x) => `${x.n.key}${x.why ? `（${x.why}）` : ""}`)]);
  it("記録の多い分類ごとに。大分類がちがうものは同じ名前だけ、「その他」は入れない", () => {
    expect(said(CLASSES)).toEqual([
      ["船舶 > 貨物船", "船舶 > 貨物", "船舶 > 一般貨物船"],
      ["船舶 > 貨物", "車両 > 貨物"],
      ["航空機 > 輸送ヘリコプター", "航空機 > 輸送ヘリ"],
    ]);
  });
  it("上の分類どうしが組なら、その下の同じ名前は言わない。組でなければ言う", () => {
    expect(said([row("船舶"), row("船舶 > 商船"), row("船舶 > 商船 > タンカー", 9), row("船舶 > 民間"), row("船舶 > 民間 > タンカー", 4)])).toEqual([["船舶 > 商船 > タンカー", "船舶 > 民間 > タンカー"]]);
  });
  it("別名が、ほかの分類の名前か別名と同じ。上と下の分類どうしは除く", () => {
    expect(said([row("船舶", 9), row("船舶 > 油槽船", 5, ["タンカー"]), row("船舶 > ﾀﾝｶｰ", 2)])).toEqual([["船舶 > 油槽船", "船舶 > ﾀﾝｶｰ（別名「タンカー」）"]]);
    expect(said([row("船舶", 9, ["ふね"]), row("船舶 > ふね", 5)])).toEqual([]);
  });
  it("1 つの分類から見た相手は、どちらの記録が多くても", () => {
    expect(alikeTo(similarOf(tree), node("船舶 > 貨物")).map((x) => x.n.key).sort()).toEqual(["船舶 > 貨物船", "車両 > 貨物"].sort());
  });
  it("分類が 2,000 でも、すぐ終わる", () => {
    const many = Array.from({ length: 2000 }, (_, i) => row(`船舶 > ${"貨客油槽漁巡視護衛補給"[i % 11]}${"船艦艇機級型"[i % 6]}${i}号`, i));
    const from = performance.now();
    similarOf(m.treeOf(many));
    expect(performance.now() - from).toBeLessThan(3000);
  });
});

describe("手で直すもの", () => {
  const board = (id: string, patch: Partial<Layout>, more: Partial<Board> = {}): Board => ({ id, title: id, owner: "sato", mine: false, layout: parseLayout(layoutValue({ ...newLayout(), ...patch })), ...more });
  const GONE = [{ name: "船舶 > 貨物", id: "C-1" }];
  const find = finderOf(GONE, "船舶 > 貨物船", CLASSES);
  it("名前・道筋・分類 ID。ほかの分類の名前の一部は数えない", () => {
    expect(find("船舶 > 貨物")).toEqual(["船舶 › 貨物"]);
    expect(find("船舶>貨物>コンテナ船")).toEqual(["船舶 › 貨物"]);
    expect(find("船舶 › 貨物")).toEqual(["船舶 › 貨物"]);
    expect(find("%貨物%")).toEqual(["貨物"]);
    expect(find("貨物, 支援船")).toEqual(["貨物"]);
    expect(find("C-1")).toEqual(["分類 ID"]);
    for (const text of ["船舶 > 貨物船", "貨物船", "一般貨物船", "貨物量", "", "C-12"]) expect(find(text), text).toEqual([]);
  });
  it("残す分類と同じ名前なら、名前だけのものは今までどおりなので言わない", () => {
    const same = finderOf([{ name: "船舶 > 貨物 > コンテナ船" }], "船舶 > 貨物船 > コンテナ船", CLASSES);
    expect(same("コンテナ船")).toEqual([]);
    expect(same("船舶 > 貨物 > コンテナ船")).toEqual(["船舶 › 貨物 › コンテナ船"]);
  });
  it("SQL は文字列の中だけ（列の名前・コメントは見ない）。題・説明は見ない", () => {
    const text = (sql: string) => usesOf([board("b", { panels: [panel("a", "table", "一覧", [0, 0], { lang: "sql", text: sql })] })], [], find).map((u) => u.places);
    expect(text("SELECT * FROM T WHERE KIND = '船舶 > 貨物'")).toEqual([["パネル「一覧」の SQL"]]);
    expect(text("SELECT 貨物 FROM T -- 貨物")).toEqual([]);
    expect(usesOf([board("貨物", { panels: [panel("a", "text", "貨物", [0, 0], { text: "貨物の話", note: "貨物" })] })], [], find)).toEqual([]);
  });
  it("データ・指標・条件のはじめの値も。廃止した共通の指標は除く", () => {
    const b = board("港", {
      data: [{ name: "記録", lang: "sql", text: "SELECT * FROM T WHERE KIND LIKE '船舶 > 貨物%'", key: "" }],
      params: [{ name: "種類", value: "船舶 > 貨物" }],
    });
    const item = (id: string, retired: boolean) => ({ id, kind: "metric", name: "貨物の数", text: "SUM(KIND = '船舶 > 貨物')", retired }) as unknown as SharedItem;
    const uses = usesOf([b, board("別", {})], [item("M1", false), item("M2", true)], find);
    expect(uses.map((u) => [u.shared?.id ?? u.board!.id, u.places])).toEqual([["M1", ["共通の指標"]], ["港", ["データ「記録」の SQL", "共通の条件「種類」のはじめの値"]]]);
  });
});
