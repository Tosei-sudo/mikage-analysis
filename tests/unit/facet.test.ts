// 分けて並べる（src/dash/facet.ts）: 集計の SQL・分け方・並び・軸・見出し・並べ方。
import { describe, expect, it } from "vitest";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { FACET_KINDS, facetAt, facetLayout, facetOf, facetView, newFacet, niceRange, type FacetSpec } from "../../src/dash/facet";
import { buildSql, builtPanel, panelOf, type BuildSpec, type Panel } from "../../src/dash/model";
import { panelValue } from "../../src/dash/alerts";
import { build, type ChartSpec } from "../../src/ui/sql/chart-model";
import { chartOption, type Palette } from "../../src/ui/sql/chart-option";

const COUNT: BuildSpec = { group: "月", time: "", measure: "count", of: "", split: "" };
const COLUMNS = ["月", "種類", "件数"];
const BAR: ChartSpec = { kind: "bar", x: 0, ys: [2], color: -1 };
const ROWS: SqlValue[][] = [
  ["2026-09", "船舶 > 貨物船", 10], ["2026-10", "船舶 > 貨物船", 10], ["2026-11", "船舶 > 貨物船", 10], ["2026-12", "船舶 > 貨物船", 10],
  ["2026-09", "航空機 > 旅客機", 1], ["2026-11", "航空機 > 旅客機", 12], ["2026-12", "航空機 > 旅客機", 14],
  ["2026-12", null, 50],
  ["2026-10", "車両", 3],
];
const f = (o: Partial<FacetSpec> = {}): FacetSpec => ({ ...newFacet("種類"), ...o });
const view = (o: Partial<FacetSpec> = {}, spec = BAR, rows = ROWS, whole: SqlValue[][] | null = null, b: BuildSpec | null = COUNT) => facetView(f(o), 1, COLUMNS, rows, whole, spec, b);

describe("分け方の決め方と集計の SQL", () => {
  it("読めるものだけ読む。列がなければ分けない", () => {
    expect(facetOf({ column: "種類", sort: "change", axis: "own", max: 99 })).toEqual({ column: "種類", sort: "change", axis: "own", max: 36 });
    expect(facetOf({ column: "種類", sort: "x", max: "3" })).toEqual(newFacet("種類"));
    expect([facetOf({}), facetOf(null), facetOf([])]).toEqual([null, null, null]);
  });

  it("項目と一緒に、分ける列でも集計する（パネルの決め方から。項目と同じ列・合わない形では分けない）", () => {
    expect(buildSql("chart", "観測", { ...COUNT, facet: "種類" })).toBe('SELECT "月", "種類", COUNT(*) AS "件数" FROM "観測" GROUP BY 1, 2 ORDER BY "件数" DESC, 2');
    expect(buildSql("chart", "観測", { ...COUNT, split: "確度", facet: "種類" })).toContain("GROUP BY 1, 2, 3");
    const p = { id: "a", kind: "chart", title: "", data: "観測", text: "", chart: null, build: COUNT, facet: f() } as unknown as Panel;
    expect(builtPanel(p)).toMatchObject({ build: { facet: "種類" }, title: "月ごとの件数（種類別）" });
    expect(builtPanel({ ...p, facet: f({ column: "種別" }) }).title).toBe("月ごとの件数（種別ごと）");
    expect(builtPanel({ ...p, facet: f({ column: "月" }) }).text).not.toContain("GROUP BY 1, 2");
    expect(builtPanel({ ...p, chart: { kind: "heat", x: "", ys: [], color: "" } }).build!.facet).toBeUndefined();
    // 分けるのをやめたら、集計からも外す
    expect(builtPanel({ ...builtPanel(p), facet: undefined }).text).toBe('SELECT "月", COUNT(*) AS "件数" FROM "観測" GROUP BY 1 ORDER BY "件数" DESC');
    const back = panelOf(JSON.parse(JSON.stringify(builtPanel(p))), 0)!;
    expect([back.facet, back.build!.facet]).toEqual([f(), "種類"]);
  });

  it("分ける列の番号（項目と同じ列・ない列・合わない形は −1）", () => {
    expect([facetAt(f(), COLUMNS, BAR), facetAt(f({ column: "月" }), COLUMNS, BAR), facetAt(f({ column: "ない" }), COLUMNS, BAR), facetAt(undefined, COLUMNS, BAR), facetAt(f(), COLUMNS, { ...BAR, kind: "heat" })]).toEqual([1, -1, -1, -1, -1]);
    expect(FACET_KINDS.has("sankey")).toBe(false);
  });
});

describe("分けたグラフ", () => {
  it("多い順（空は終わり）。見出しは分類のいちばん下の名前と件数", () => {
    const v = view();
    expect(v.list.map((x) => [x.name, x.total])).toEqual([["貨物船", 40], ["旅客機", 27], ["車両", 3], ["（空）", 50]]);
    expect(v.list[0].hint).toBe("船舶 > 貨物船");
    expect(v.list[3].value).toBeNull();
    expect([v.count, v.cut, v.counted, v.note]).toEqual([4, 0, true, ""]);
  });

  it("件数・合計の折れ線は、ほかのグラフにはある月に記録がなければ 0。平均はそのまま（結ぶ）", () => {
    const rows = ROWS.map((r) => [`${r[0]}-01`, r[1], r[2]] as SqlValue[]);
    const ys = (v: ReturnType<typeof view>, i: number) => { const m = v.list[i].model!; return m.kind === "line" ? m.groups[0].points.map((p) => [p.y, p.rows.length]) : null; };
    const spec: ChartSpec = { kind: "line", x: 0, ys: [2], color: -1 };
    const v = view({}, spec, rows);
    expect(ys(v, 1)).toEqual([[1, 1], [0, 0], [12, 1], [14, 1]]);
    expect(ys(view({}, spec, rows.slice(0, 5), rows), 1)).toEqual([[1, 1], [0, 0], [0, 0], [0, 0]]);
    expect(ys(view({}, spec, rows, null, { ...COUNT, measure: "avg", of: "全長" }), 1)).toHaveLength(3);
    const c = { ink: "#000", muted: "#666", surface: "#fff" } as unknown as Palette;
    expect(chartOption({ model: v.list[1].model!, spec, columns: COLUMNS, rows, palette: { ...c, series: ["#111"], other: "#999" } as Palette, small: true }).tipAt("v0", 1)[0][1]).toMatch(/10/);
  });

  it("項目はどのグラフも同じ（ない月は 0 の棒）。縦軸はいちばん大きい値にそろえる", () => {
    const v = view();
    for (const x of v.list) expect(x.model!.kind === "bar" && x.model!.bars.map((b) => b.label)).toEqual(["2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(v.axes.y).toEqual({ min: 0, max: 60, interval: 20 });
    expect(view({ axis: "own" }).axes.y).toBeUndefined();
  });

  it("変化の大きい順・名前の順・数の上限", () => {
    // 旅客機: 前半の平均 0.5 → 後半 13。貨物船は変わらない
    expect(view({ sort: "change" }).list.map((x) => x.name)).toEqual(["旅客機", "車両", "貨物船", "（空）"]);
    // 名前の順は、分類の道筋で（航空機 → 車両 → 船舶）
    expect(view({ sort: "name" }).list.map((x) => x.name)).toEqual(["旅客機", "車両", "貨物船", "（空）"]);
    const cut = view({ max: 2 });
    expect([cut.list.length, cut.cut, cut.note]).toEqual([2, 2, "ほか 2（2 まで表示）"]);
  });

  it("ほかの選択で絞っても、並び・項目・軸は絞る前のまま。絞った値と全体の値", () => {
    const v = view({}, BAR, [["2026-12", "航空機 > 旅客機", 5]], ROWS);
    expect(v.list.map((x) => [x.name, x.total, x.whole])).toEqual([["貨物船", 0, 40], ["旅客機", 5, 27], ["車両", 0, 3], ["（空）", 0, 50]]);
    expect(v.axes.y!.max).toBe(60);
    const m = v.list[1].model!;
    expect(m.kind === "bar" && m.bars.map((b) => b.values[0])).toEqual([0, 0, 0, 5]);
    expect(v.list[1].view).toEqual([0]);
  });

  it("平均は見出しに値を出さず、値の平均の大きい順。積み上げは積んだ高さにそろえる", () => {
    const avg = view({}, BAR, ROWS, null, { ...COUNT, measure: "avg", of: "全長" });
    expect(avg.list.map((x) => [x.name, x.total])).toEqual([["貨物船", null], ["旅客機", null], ["車両", null], ["（空）", null]]);
    const stack = facetView(f(), 1, ["月", "種類", "確度", "件数"], [["1", "a", "x", 30], ["1", "a", "y", 40], ["1", "b", "x", 5]], null, { kind: "bar", x: 0, ys: [3], color: 2, opts: { stack: "stack" } }, null);
    expect(stack.axes.y).toEqual({ min: 0, max: 100, interval: 50 });
    expect(stack.series.map((s) => s.name)).toEqual(["y", "x"]);
  });

  it("散布図は両方の軸、ヒストグラムは区切りもそろえる（件数は記録の数）", () => {
    const rows: SqlValue[][] = Array.from({ length: 40 }, (_x, i) => [i, i % 4 ? "a" : "b", i * 2 + 100]);
    const s = facetView(f(), 1, COLUMNS, rows, null, { kind: "scatter", x: 0, ys: [2], color: -1 }, null);
    expect([s.axes.x, s.axes.y]).toEqual([{ min: 0, max: 40, interval: 20 }, { min: 100, max: 200, interval: 50 }]);
    expect(s.list.map((x) => [x.name, x.total])).toEqual([["a", 30], ["b", 10]]);
    const h = facetView(f(), 1, COLUMNS, rows, null, { kind: "hist", x: 2, ys: [], color: -1 }, null);
    const [p, q] = h.list.map((x) => (x.model!.kind === "hist" ? x.model!.bins.map((b) => b.lo) : []));
    expect(p).toEqual(q);
  });

  it("円は、どのグラフも扇の並び（色）が同じ", () => {
    const rows: SqlValue[][] = [["A", "a", 90], ["B", "a", 5], ["C", "a", 5], ["B", "b", 7], ["D", "b", 1]];
    const v = facetView(f(), 1, COLUMNS, rows, null, { kind: "pie", x: 0, ys: [2], color: -1, opts: { other: 3 } }, null);
    const names = v.list.map((x) => (x.model!.kind === "pie" ? x.model!.bars.map((b) => b.label) : []));
    expect(names[0]).toEqual(["A", "B", "C", "その他"]);
    expect(names[1]).toEqual(names[0]);
  });
});

describe("軸の範囲・並べ方", () => {
  it("きりのよい範囲（整数の値は 1 より細かくしない）", () => {
    expect(niceRange(0, 17, true, true)).toEqual({ min: 0, max: 20, interval: 10 });
    expect(niceRange(0, 2, true, true)).toEqual({ min: 0, max: 2, interval: 1 });
    expect(niceRange(-3, 8, true, true)).toEqual({ min: -5, max: 10, interval: 5 });
    expect(niceRange(0, 0, true, true)).toEqual({ min: 0, max: 1, interval: 1 });
    expect(niceRange(12.3, 12.9, false, false)).toEqual({ min: 12.2, max: 13, interval: 0.2 });
  });

  it("入りきるなら空きの少ない並べ方、入りきらなければ横いっぱいで縦にスクロール", () => {
    expect(facetLayout(6, 900, 400, [190, 130])).toEqual({ cols: 3, height: 195 });
    expect(facetLayout(12, 420, 300, [190, 130])).toEqual({ cols: 2, height: 130 });
    expect(facetLayout(6, 1150, 310, [190, 130]).cols).toBe(3);
    expect(facetLayout(8, 1150, 250, [190, 130])).toEqual({ cols: 4, height: 130 });
    expect(facetLayout(1, 900, 400, [190, 130])).toEqual({ cols: 1, height: 400 });
  });

  it("グラフの軸に範囲を渡す", () => {
    const c: Palette = { series: ["#111111"], other: "#222222", ink: "#000000", muted: "#333333", grid: "#eeeeee", surface: "#ffffff", font: "sans-serif" };
    const m = build(COLUMNS, ROWS, [0, 1, 2, 3], BAR)!;
    const o = chartOption({ model: m, columns: COLUMNS, rows: ROWS, spec: BAR, palette: c, mini: true, axes: { y: { min: 0, max: 60, interval: 20 } } }).option as { yAxis: { min: number; max: number }[] };
    expect([o.yAxis[0].min, o.yAxis[0].max]).toEqual([0, 60]);
  });
});

describe("いつもと違うの数（アラートの決まり）", () => {
  it("分けて並べたグラフは、グラフごとの印を合わせる", () => {
    // a だけ最後の日が飛び抜ける。合わせて 1 つの線にすると b の大きな値に隠れる
    const days = Array.from({ length: 30 }, (_x, i) => new Date(Date.UTC(2026, 9, 1 + i)).toISOString().slice(0, 10));
    const rows: SqlValue[][] = days.flatMap((d, i): SqlValue[][] => [[d, "a", i === 29 ? 40 : 5 + (i % 2)], [d, "b", 500 + ((i * 37) % 60)]]);
    const p = { kind: "chart", data: "観測", build: null, facet: f(), chart: { kind: "line", x: "月", ys: ["件数"], color: "", opts: { unusual: { by: "all", k: 3 } } } } as unknown as Panel;
    const a = { columns: COLUMNS, rows, at: 0 } as unknown as Parameters<typeof panelValue>[1];
    expect(panelValue(p, a, { on: "unusual", column: "" })).toBe(1);
    expect(panelValue({ ...p, facet: undefined }, a, { on: "unusual", column: "" })).toBe(0);
  });
});
