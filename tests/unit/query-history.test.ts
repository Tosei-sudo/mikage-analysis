// クエリの履歴の中身（src/history/model.ts）: まとめ方・上限・題・検索・前後への移り方。
import { describe, expect, it } from "vitest";
import { type HistoryItem, type Place, type Query, type Run, MAX_ITEMS, added, bodyOf, keyOf, matches, placeAt, step, titleOf } from "../../src/history/model";

const run = (text: string, at: number, more: Partial<Run> = {}): Run => ({ lang: "sql", text, values: {}, conditions: {}, at, seconds: 1, rows: 2, error: "", ...more });
const ask = (text: string, more: Partial<Query> = {}): Query => ({ lang: "sql", text, values: {}, conditions: {}, ...more });

describe("履歴に足す", () => {
  it("同じ問い（文・値・読み込み条件）は 1 件にまとめ、最後の 1 回と回数を持つ", () => {
    let list = added([], run(" SELECT 1 ", 10, { values: { a: "x", b: "" }, conditions: { TBL: "" } }));
    list = added(list, run("SELECT 1", 20, { values: { a: "y" } }));
    list = added(list, run("SELECT 1", 30, { values: { a: "x" }, rows: null, error: "列なし" }));
    expect(list).toHaveLength(2);
    expect(list[0]).toEqual({ lang: "sql", text: "SELECT 1", values: { a: "x" }, conditions: {}, at: 30, seconds: 1, rows: null, error: "列なし", times: 2, pinned: false });
    // SPARQL は別のもの
    expect(added(list, run("SELECT 1", 40, { lang: "sparql", values: { a: "x" } }))).toHaveLength(3);
  });

  it("遅れて届いた古い 1 回は、新しい結果を隠さない", () => {
    const list = added(added([], run("SELECT 1", 30, { rows: 9 })), run("SELECT 1", 20, { rows: 1 }));
    expect(list[0]).toMatchObject({ at: 30, rows: 9, times: 2 });
  });

  it("固定していないものは新しい順に上限まで、固定したものは残る", () => {
    let list: HistoryItem[] = [{ ...run("SELECT 'p'", 0), times: 1, pinned: true, key: "k" }];
    for (let i = 1; i <= MAX_ITEMS + 5; i++) list = added(list, run(`SELECT ${i}`, i));
    expect(list).toHaveLength(MAX_ITEMS + 1);
    expect(list[0].text).toBe(`SELECT ${MAX_ITEMS + 5}`);
    expect(list[list.length - 1].text).toBe("SELECT 'p'");
    // もう一度実行しても固定のまま（MIKAGE の鍵も）
    expect(added(list, run("SELECT 'p'", 9999))[0]).toMatchObject({ pinned: true, key: "k", times: 2 });
  });
});

describe("一覧の見せ方", () => {
  it("頭のコメントの 1 行を題にし、残りを中身に", () => {
    expect(titleOf("-- 種類ごとの数\nSELECT 1")).toBe("種類ごとの数");
    expect(titleOf("\n# 地域の記録\nSELECT ?x WHERE { }")).toBe("地域の記録");
    expect(titleOf("SELECT 1 -- 数")).toBe("");
    expect(titleOf("--\nSELECT 1")).toBe("");
    expect(bodyOf("-- 種類ごとの数\nSELECT 1")).toBe("SELECT 1");
    expect(bodyOf("SELECT 1\n-- 途中")).toBe("SELECT 1\n-- 途中");
    // 地図で描いた形（長い WKT）は途中まで
    expect(bodyOf(`SELECT '${"1".repeat(5000)}'`)).toHaveLength(401);
  });

  it("空白で区切った言葉をすべて含むもの（文・値・読み込み条件、全角と大文字の違いは見ない）", () => {
    const x = ask("SELECT KIND FROM TBL_OBSERVATION WHERE PLACE = :地名", { values: { 地名: "横須賀港" }, conditions: { TBL_OBSERVATION: "SCORE > 0.5" } });
    for (const words of ["", "  ", "observation", "kind 横須賀", "ＫＩＮＤ", "score"]) expect(matches(x, words), words).toBe(true);
    for (const words of ["舞鶴", "kind 舞鶴"]) expect(matches(x, words), words).toBe(false);
  });
});

describe("前後の履歴へ（Alt+↑・↓）", () => {
  const list = [run("SELECT 1", 10), run("ASK {}", 15, { lang: "sparql" }), run("SELECT 2", 20), run("SELECT 3", 30)].reduce(added, [] as HistoryItem[]);
  /** 何回か動かして、出した文を並べる。 */
  const walk = (from: Query, moves: string, start: Place | null = null) => {
    let [now, place] = [from, start];
    const out: string[] = [];
    for (const m of moves) {
      const next = step(list, place, now, m === "↑");
      if (!next) { out.push("-"); continue; }
      now = next.to;
      place = next.place;
      out.push(now.text);
    }
    return out;
  };

  it("書きかけから古いほうへ順に、戻ると書きかけの入力", () => {
    expect(walk(ask("書きかけ"), "↓↑↑↑↑↓↓↓↓")).toEqual(["-", "SELECT 3", "SELECT 2", "SELECT 1", "-", "SELECT 2", "SELECT 3", "書きかけ", "-"]);
    // 空の入力から始めたら、空に戻る
    expect(walk(ask(""), "↑↓")).toEqual(["SELECT 3", ""]);
  });

  it("実行したばかりの問いのままなら、その前の履歴から", () => {
    expect(walk(ask("SELECT 3"), "↑↓↓")).toEqual(["SELECT 2", "SELECT 3", "SELECT 3"]);
  });

  it("呼び出したものを書き換えたら、それが新しい書きかけ", () => {
    const first = step(list, null, ask("書きかけ"), true)!;
    expect(walk(ask("SELECT 3 + 1"), "↑↑↓↓", first.place)).toEqual(["SELECT 3", "SELECT 2", "SELECT 3", "SELECT 3 + 1"]);
  });

  it("一覧で選んでも、はじめの書きかけを覚える", () => {
    const a = placeAt(null, ask("書きかけ"), list[0]);
    const b = placeAt(a, list[0], list[3]);
    expect(b).toEqual({ key: keyOf(list[3]), draft: ask("書きかけ") });
    expect(step(list, b, list[3], true)).toBeNull();
    expect(walk(list[3], "↓↓↓", b)).toEqual(["SELECT 2", "SELECT 3", "書きかけ"]);
  });

  it("SPARQL の欄では SPARQL の履歴だけ", () => {
    expect(walk(ask("", { lang: "sparql" }), "↑↑")).toEqual(["ASK {}", "-"]);
  });
});
