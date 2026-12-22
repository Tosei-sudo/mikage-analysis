// グラフの足した形（2026-12-20 汎用の見せ方 B6・A7）: サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー・タイムラインの中身と ECharts の部品、
// 列の決め方の保存（ノート・ダッシュボード）、データから作るとき記録をそのまま渡すこと、形の切り替えの列の見当。
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { setZone } from "../../src/core/zone";
import { build, markKeys, seriesOf, type ChartSpec } from "../../src/ui/sql/chart-model";
import { boxStats, fitsMore, guessMore, niceCeil, quantile, switchKind, type MoreModel } from "../../src/ui/sql/chart-more";
import { chartOption, type Palette } from "../../src/ui/sql/chart-option";
import { twoLines } from "../../src/ui/sql/chart-more-option";
import { chartLegend, chartPoints, chartTitle } from "../../src/ui/sql/chart-deck";
import { chartFromNote, chartToNote, parseNote, NOTE_FORMAT, NOTE_VERSION } from "../../src/notes/note";
import { buildSql, builtPanel, parseLayout, layoutValue, newLayout, type Panel } from "../../src/dash/model";
import { switchNoteKind } from "../../src/dash/ChartMore";
import { pickShown } from "../../src/dash/words";
import { Resolver } from "../../src/dash/templates";
import { TL_PRESETS, timelineOf, timelinePanel } from "../../src/dash/timeline";
import { FUNNEL_TABLES, funnelPanel, requestFunnelOf } from "../../src/dash/funnel";
import { reached } from "../../src/ui/sql/chart-more";

beforeAll(() => setZone("jst"));
afterAll(() => setZone("jst"));

const palette: Palette = { series: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777", "#888888"], other: "#999999", ink: "#000000", muted: "#777777", grid: "#eeeeee", surface: "#ffffff", font: "sans-serif" };
const all = (rows: unknown[][]) => rows.map((_r, i) => i);
type S = Record<string, any>;

// 撮像依頼の流れ（依頼の種類 → 採否 → 判読）
const flowCols = ["REQ_ID", "種類", "採否", "判読", "面積"];
const flowRows: SqlValue[][] = [
  ["R1", "定点", "採用", "済み", 10],
  ["R2", "定点", "採用", "未", 20],
  ["R3", "臨時", "見送り", null, 5],
  ["R4", "臨時", "採用", "済み", 15],
  ["R5", "定点", "見送り", null, 30],
];

describe("サンキー", () => {
  const spec: ChartSpec = { kind: "sankey", x: 1, ys: [-1], color: -1, levels: [2, 3] };
  it("段ごとの節と、次の段への流れ（件数）。段の中は多い順", () => {
    const m = build(flowCols, flowRows, all(flowRows), spec) as MoreModel & { kind: "sankey" };
    expect(m.kind).toBe("sankey");
    expect(m.stages).toEqual(["種類", "採否", "判読"]);
    expect(m.nodes.filter((n) => n.stage === 0).map((n) => [n.name, n.value])).toEqual([["定点", 3], ["臨時", 2]]);
    expect(m.nodes.filter((n) => n.stage === 2).map((n) => n.name)).toEqual(["（空）", "済み", "未"]);
    const name = (i: number) => m.nodes[i].name;
    const flow = m.links.map((l) => `${name(l.source)}>${name(l.target)}:${l.value}`);
    expect(flow).toContain("定点>採用:2");
    expect(flow).toContain("臨時>見送り:1");
    expect(flow).toContain("採用>済み:2");
    // 流れの行は元の記録
    const l = m.links.find((x) => name(x.source) === "定点" && name(x.target) === "採用")!;
    expect(l.rows).toEqual([0, 1]);
  });
  it("値の列で太さ（合計）。値のない行は除いて注記", () => {
    const rows = [...flowRows, ["R6", "定点", "採用", "済み", null]] as SqlValue[][];
    const m = build(flowCols, rows, all(rows), { ...spec, ys: [4] }) as MoreModel & { kind: "sankey" };
    expect(m.nodes.find((n) => n.stage === 0 && n.name === "定点")!.value).toBe(60);
    expect(m.note).toContain("値のない 1 行");
  });
  it("段が 1 つなら描かない", () => {
    expect(build(flowCols, flowRows, all(flowRows), { ...spec, levels: [] })).toBeNull();
    expect(build(flowCols, flowRows, all(flowRows), { ...spec, levels: [1] })).toBeNull();
  });
  it("段ごとに多い 15 件のほかは「その他」", () => {
    const rows = Array.from({ length: 40 }, (_v, i) => [`R${i}`, `種類${i}`, "採用", "済み", 1]) as SqlValue[][];
    const m = build(flowCols, rows, all(rows), spec) as MoreModel & { kind: "sankey" };
    expect(m.nodes.filter((n) => n.stage === 0)).toHaveLength(16);
    expect(m.nodes.filter((n) => n.stage === 0).at(-1)!.name).toBe("その他");
    expect(m.note).toContain("その他");
  });
  it("ECharts: 節・流れ（data の rk で元の行へ）、最後の段の名前は左、段の題", () => {
    const m = build(flowCols, flowRows, all(flowRows), spec)!;
    const out = chartOption({ model: m, columns: flowCols, rows: flowRows, spec, palette, selected: new Set([0]) });
    const s = (out.option.series as S[])[0];
    expect(s.type).toBe("sankey");
    expect(s.layoutIterations).toBe(0);
    expect(s.data[0].label.position).toBe("right");
    expect(s.data.at(-1).label.position).toBe("left");
    // 選んだ行を通らない流れは薄く
    expect(s.links.find((l: S) => l.lineStyle.opacity < 0.2)).toBeTruthy();
    const edge = s.links.findIndex((l: S) => l.source === "n0");
    expect(out.rowsAt("v0", 0, { dataType: "edge", data: s.links[edge] })).toEqual((m as MoreModel & { kind: "sankey" }).links[s.links[edge].rk].rows);
    expect(out.rowsAt("v0", 0, { dataType: "node", data: s.data[0] })).toEqual([0, 1, 4]);
    expect(out.tipAt("v0", 0, { dataType: "node", data: s.data[0] })[0]).toEqual(["種類", "定点"]);
    expect((out.option.graphic as S[]).map((g) => g.style.text)).toEqual(["種類", "採否", "判読"]);
    expect(out.option.xAxis).toBeUndefined();
    expect(chartTitle(m, flowCols, spec)).toBe("種類 → 採否 → 判読 の流れ（件数）");
    expect(chartPoints(m)).toBe(Infinity);
  });
});

describe("ツリーマップ・サンバースト", () => {
  const cols = ["大分類", "分類", "全長"];
  const rows: SqlValue[][] = [["船", "護衛艦", 150], ["船", "護衛艦", 160], ["船", "補給艦", 200], ["機", "哨戒機", 40], ["船", null, 50]];
  it("段の値ごとの件数の木（上の節は下の合計）、行は下の記録すべて", () => {
    const m = build(cols, rows, all(rows), { kind: "treemap", x: 0, ys: [-1], color: -1, levels: [1] }) as MoreModel & { kind: "treemap" };
    expect(m.roots.map((i) => [m.nodes[i].name, m.nodes[i].value])).toEqual([["船", 4], ["機", 1]]);
    const ship = m.nodes[m.roots[0]];
    expect(ship.children.map((i) => [m.nodes[i].name, m.nodes[i].value])).toEqual([["護衛艦", 2], ["（空）", 1], ["補給艦", 1]]);
    expect(ship.rows).toEqual([0, 1, 2, 4]);
    expect(seriesOf(m).map((s) => s.name)).toEqual(["船", "機"]);
    expect(markKeys(m, cols, rows, { kind: "treemap", x: 0, ys: [-1], color: -1 })[1][1].x).toBe("船 ▸ 護衛艦");
  });
  it("値の列の合計で面積。ECharts: 木（rk）、上の節の帯、押した節の行", () => {
    const spec: ChartSpec = { kind: "treemap", x: 0, ys: [2], color: -1, levels: [1] };
    const m = build(cols, rows, all(rows), spec) as MoreModel & { kind: "treemap" };
    expect(m.nodes[m.roots[0]].value).toBe(560);
    const out = chartOption({ model: m, columns: cols, rows, spec, palette });
    const s = (out.option.series as S[])[0];
    expect(s.type).toBe("treemap");
    expect(s.nodeClick).toBe(false);
    expect(s.levels[1].upperLabel.show).toBe(true);
    expect(s.levels[0].upperLabel).toBeUndefined();
    expect(s.data[0].children.map((c: S) => c.name)).toEqual(["護衛艦", "補給艦", "（空）"]);
    expect(out.rowsAt("v0", 0, { data: s.data[0].children[1] })).toEqual([2]);
    expect(out.tipAt("v0", 0, { data: s.data[0].children[1] })).toEqual([["大分類", "船"], ["分類", "補給艦"], ["全長", "200"]]);
  });
  it("サンバースト: 外へ行くほど薄く、選ばない節はさらに薄く", () => {
    const spec: ChartSpec = { kind: "sunburst", x: 0, ys: [-1], color: -1, levels: [1] };
    const m = build(cols, rows, all(rows), spec)!;
    expect(m.kind).toBe("sunburst");
    const s = (chartOption({ model: m, columns: cols, rows, spec, palette, selected: new Set([3]) }).option.series as S[])[0];
    expect(s.type).toBe("sunburst");
    expect(s.data[0].itemStyle.opacity).toBeLessThan(0.5);
    expect(s.data[1].itemStyle.opacity).toBe(1);
    expect(s.data[1].children[0].itemStyle.opacity).toBeLessThan(1);
  });
});

describe("箱ひげ", () => {
  it("四分位（QUARTILE.INC と同じ）とひげ・外れ値（1.5 × 四分位範囲）", () => {
    expect(quantile([1, 2, 3, 4], 0.25)).toBe(1.75);
    expect(quantile([1, 2, 3, 4], 0.5)).toBe(2.5);
    const b = boxStats("x", [1, 2, 3, 4, 5, 6, 7, 8, 100].map((value, row) => ({ value, row })));
    expect([b.q1, b.median, b.q3]).toEqual([3, 5, 7]);
    expect([b.lo, b.hi]).toEqual([1, 8]);
    expect(b.outliers).toEqual([{ value: 100, row: 8 }]);
    expect(b.max).toBe(100);
  });
  it("分ける列ごとの箱（名前の順）、ない値は注記。ECharts: 箱と外れ値", () => {
    const cols = ["分類", "全長"];
    const rows: SqlValue[][] = [["B", 10], ["A", 1], ["A", 2], ["A", 3], ["A", 50], ["B", 12], ["B", "x"]];
    const spec: ChartSpec = { kind: "box", x: 1, ys: [], color: 0 };
    const m = build(cols, rows, all(rows), spec) as MoreModel & { kind: "box" };
    expect(m.boxes.map((b) => [b.name, b.n])).toEqual([["A", 4], ["B", 2]]);
    expect(m.note).toContain("値のない 1 行");
    const out = chartOption({ model: m, columns: cols, rows, spec, palette });
    const [box, odd] = out.option.series as S[];
    expect(box.type).toBe("boxplot");
    // ひげは箱の端より内に入れない（第 3 四分位 14.75 が内の最大 3 より上）
    expect(box.data[0].value).toEqual([1, 1.75, 2.5, 14.75, 14.75]);
    expect(odd.id).toBe("o0");
    expect(out.rowsAt("o0", 0)).toEqual([4]);
    expect(out.rowsAt("v0", 1)).toEqual([0, 5]);
    expect(out.tipAt("v0", 0).find(([k]) => k === "中央値")![1]).toBe("2.5");
    // 横の箱は軸を入れ替え
    const h = chartOption({ model: m, columns: cols, rows, spec: { ...spec, opts: { orient: "h" } }, palette }).option;
    expect((h.yAxis as S).type).toBe("category");
    // 分けなければ 1 つの箱（値の列の名前）
    const one = build(cols, rows, all(rows), { ...spec, color: -1 }) as MoreModel & { kind: "box" };
    expect(one.boxes.map((b) => b.name)).toEqual(["全長"]);
  });
});

describe("箱の名前", () => {
  it("縦の箱の名前は 2 行まで（「 > 」の後か幅で折り返す）", () => {
    expect(twoLines("貨物船", 80)).toBe("貨物船");
    expect(twoLines("船舶 > 貨物船", 60)).toBe("船舶\n貨物船");
    expect(twoLines("とても長い名前の個体です", 50)).toBe("とても長\nい名前…");
  });
});

describe("レーダー", () => {
  const cols = ["名前", "全長", "幅", "速さ", "分類"];
  const rows: SqlValue[][] = [["甲", 100, 20, 30, "船"], ["乙", 80, 30, 25, "船"], ["甲", 120, 20, 30, "船"]];
  it("同じ名前の行は平均、軸はきりのよい上の端", () => {
    const spec: ChartSpec = { kind: "radar", x: 0, ys: [1, 2, 3], color: -1 };
    const m = build(cols, rows, all(rows), spec) as MoreModel & { kind: "radar" };
    expect(m.items.map((i) => [i.name, i.values])).toEqual([["甲", [110, 20, 30]], ["乙", [80, 30, 25]]]);
    expect(m.axes.map((a) => a.max)).toEqual([120, 30, 30]);
    expect(niceCeil(110)).toBe(120);
    const out = chartOption({ model: m, columns: cols, rows, spec, palette });
    expect((out.option.radar as S).indicator.map((i: S) => i.name)).toEqual(["全長", "幅", "速さ"]);
    expect((out.option.legend as S).data).toEqual(["甲", "乙"]);
    expect(out.rowsAt("v0", 0)).toEqual([0, 2]);
    expect(chartLegend(m, spec).map((l) => l.label)).toEqual(["甲", "乙"]);
  });
  it("軸が 3 つより少なければ描かない", () => {
    expect(build(cols, rows, all(rows), { kind: "radar", x: 0, ys: [1, 2], color: -1 })).toBeNull();
  });
});

describe("タイムライン", () => {
  const cols = ["地点", "開始", "終了", "採否"];
  const rows: SqlValue[][] = [
    ["横須賀", "2026-12-20 09:00:00", "2026-12-20 12:00:00", "採用"],
    ["呉", "2026-12-19 10:00:00", "2026-12-21 10:00:00", "見送り"],
    ["横須賀", "2026-12-22", null, "採用"],
    ["佐世保", null, null, "採用"],
  ];
  const spec: ChartSpec = { kind: "timeline", x: 0, ys: [1, 2], color: 3 };
  it("行は始まりの早い順、終わりのない記録は点、始まりのない行は注記", () => {
    const m = build(cols, rows, all(rows), spec) as MoreModel & { kind: "timeline" };
    expect(m.lanes).toEqual(["呉", "横須賀"]);
    expect(m.items.map((i) => [m.lanes[i.lane], i.end === null])).toEqual([["横須賀", false], ["呉", false], ["横須賀", true]]);
    expect(m.groups).toEqual(["採用", "見送り"]);
    expect(m.note).toContain("始まりのない 1 行");
    expect(m.time).toBe(true);
    const byName = build(cols, rows, all(rows), { ...spec, opts: { sort: "name" } }) as MoreModel & { kind: "timeline" };
    expect(byName.lanes).toEqual(["呉", "横須賀"].sort((a, b) => a.localeCompare(b, "ja")));
  });
  it("ECharts: 色分けごとの custom の系列（凡例で隠せる）、時刻の軸、横の拡大は Ctrl＋ホイール", () => {
    const m = build(cols, rows, all(rows), spec)!;
    const out = chartOption({ model: m, columns: cols, rows, spec, palette });
    const series = out.option.series as S[];
    expect(series.map((s) => [s.id, s.type, s.name])).toEqual([["v0", "custom", "採用"], ["v1", "custom", "見送り"]]);
    expect(series[0].data.map((d: S) => d.value[3])).toEqual([0, 1]);
    expect((out.option.xAxis as S).type).toBe("time");
    expect((out.option.grid as S).right).toBeGreaterThanOrEqual(30); // 右端の日付が枠の外で切れない
    expect((out.option.yAxis as S).data).toEqual(["呉", "横須賀"]);
    expect((out.option.dataZoom as S[])[0].zoomOnMouseWheel).toBe("ctrl");
    expect(out.rowsAt("v1", 0)).toEqual([1]);
    expect(out.tipAt("v0", 1)).toEqual([["地点", "横須賀"], ["開始", "2026-12-22"], ["採否", "採用"]]);
    expect(out.tipAt("v0", 0)[1]).toEqual(["期間", "2026-12-20 09:00:00 〜 2026-12-20 12:00:00"]);
    // 帯は描く所の外を切る
    const render = series[0].renderItem as (p: S, api: S) => S | null;
    const api = (v: number[]) => ({ value: (i: number) => v[i], coord: ([t]: number[]) => [t / 1000, 50], size: () => [0, 20], style: () => ({}) });
    const cs = { coordSys: { x: 10, y: 0, width: 100, height: 100 } };
    expect(render(cs, api([0, 0, 50_000, 0]))!.shape).toMatchObject({ x: 10, width: 40 });
    expect(render(cs, api([0, 200_000, 300_000, 0]))).toBeNull();
    expect(render(cs, api([0, 50_000, 50_000, 1]))!.type).toBe("polygon");
  });
  it("色分けなしは系列 1 つ（凡例なし）、題は行の列", () => {
    const m = build(cols, rows, all(rows), { ...spec, color: -1 })!;
    expect(seriesOf(m)).toEqual([{ name: "期間", other: false }]);
    expect(chartLegend(m, { legend: "show" })).toEqual([]);
    expect(chartTitle(m, cols, spec)).toBe("地点ごとのタイムライン");
  });
});

describe("列の見当と保存", () => {
  it("形を切り替えたとき、合わない列は見当に（合えばそのまま）", () => {
    const kinds = ["text", "date", "date", "text", "number"] as ("number" | "date" | "text")[];
    expect(guessMore("timeline", kinds)).toEqual({ kind: "timeline", x: 0, ys: [1, 2], color: 3 });
    expect(guessMore("sankey", kinds)).toMatchObject({ x: 0, levels: [3], ys: [4] });
    expect(guessMore("radar", kinds)).toBeNull();
    expect(fitsMore({ kind: "box", x: 4, ys: [], color: -1 }, kinds)).toBe(true);
    expect(fitsMore({ kind: "box", x: 0, ys: [], color: -1 }, kinds)).toBe(false);
    const bar: ChartSpec = { kind: "bar", x: 0, ys: [4], color: -1 };
    expect(switchKind(bar, "box", kinds)).toMatchObject({ kind: "box", x: 4, color: 0 });
    expect(switchKind(bar, "line", kinds)).toEqual({ ...bar, kind: "line" });
  });
  it("ノート: 段の列は名前で残し、読み直す（ない列は落とす）", () => {
    const spec: ChartSpec = { kind: "sankey", x: 1, ys: [-1], color: -1, levels: [2, 3] };
    const note = chartToNote(spec, flowCols);
    expect(note.levels).toEqual(["採否", "判読"]);
    const back = parseNote(JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, entries: [{ text: "x", chart: note }] })).entries[0].chart!;
    expect(chartFromNote(back, flowCols)).toMatchObject({ kind: "sankey", x: 1, levels: [2, 3] });
    expect(chartFromNote(back, ["種類", "採否"])).toMatchObject({ levels: [1] });
  });
  it("ダッシュボード: データから作る足した形は記録をそのまま（SELECT *）、列の決め方は残す", () => {
    const p: Panel = {
      id: "p1", kind: "chart", title: "", x: 0, y: 0, w: 6, h: 5, lang: "sql", text: "", map: [], number: null, body: "", script: "", pick: null, data: "依頼", link: "filter",
      chart: { kind: "timeline", x: "地点", ys: ["開始", "終了"], color: "採否" }, build: { group: "", time: "", measure: "count", of: "", split: "", records: true },
    };
    const built = builtPanel(p);
    expect(built.text).toBe('SELECT * FROM "依頼"');
    expect(built.chart).toEqual(p.chart);
    expect(built.title).toBe("依頼のグラフ");
    expect(buildSql("chart", "依頼", p.build)).toBe('SELECT * FROM "依頼"');
    const layout = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), data: [{ name: "依頼", lang: "sql", text: "SELECT 1", key: "" }], panels: [built] }))));
    expect(layout.panels[0].build?.records).toBe(true);
    expect(layout.panels[0].chart).toMatchObject({ kind: "timeline", ys: ["開始", "終了"] });
  });
  it("パネルの編集: 名前の決め方で形を切り替える", () => {
    const columns = ["地点", "開始", "終了", "採否"];
    const kindOf = (c: string) => (c === "開始" || c === "終了" ? "date" as const : "text" as const);
    expect(switchNoteKind({ kind: "bar", x: "地点", ys: [""], color: "" }, "timeline", columns, kindOf)).toEqual({ kind: "timeline", x: "地点", ys: ["開始", "終了"], color: "採否" });
    expect(switchNoteKind({ kind: "bar", x: "地点", ys: [""], color: "" }, "pie", columns, kindOf)).toEqual({ kind: "pie", x: "地点", ys: [""], color: "" });
  });
  it("言葉で作る: 「サンキー」「ツリーマップ」「箱ひげ」「タイムライン」", () => {
    const cols = ["地点", "開始", "終了", "採否"];
    const rows: SqlValue[][] = [["横須賀", "2026-12-20 09:00:00", "2026-12-20 12:00:00", "採用"]];
    expect(pickShown("地点ごとの撮像予定をタイムラインで", cols, rows).chart?.kind).toBe("timeline");
    expect(pickShown("採否の流れをサンキーで", flowCols, flowRows).chart?.kind).toBe("sankey");
    expect(pickShown("分類の内訳をツリーマップで", flowCols, flowRows).chart?.kind).toBe("treemap");
    expect(pickShown("面積のばらつきを箱ひげで", flowCols, flowRows).chart?.kind).toBe("box");
  });
});

describe("タイムラインのテンプレート（MIKAGE の表）", () => {
  const all = new Resolver(TL_PRESETS.map((p) => ({ name: p.table, kind: p.table, roles: {}, columns: [] })));
  const blank: Panel = {
    id: "p9", kind: "chart", title: "", x: 0, y: 0, w: 6, h: 5, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter",
    build: { group: "", time: "", measure: "count", of: "", split: "" },
  };
  it("撮像予定: 行は依頼の名前、撮像時刻の点、衛星で色分け（データはカレンダーと同じ）", () => {
    const m = timelineOf("shot", all)!;
    expect(m.data.text).toBe("SELECT * FROM TBL_REQUEST_SHOT");
    expect(m.chart).toEqual({ kind: "timeline", x: "REQ_NAMES", ys: ["PASS_TIME"], color: "SATELLITE" });
    const p = timelinePanel(blank, m, "撮像予定", []);
    expect(builtPanel(p).text).toBe('SELECT * FROM "撮像予定"');
    expect(p).toMatchObject({ title: "地点ごとの撮像予定", data: "撮像予定", link: "highlight", w: 8, h: 7, build: { records: true } });
  });
  it("衛星の障害: 終わりは復旧・見込み・今、色は復旧の状態（自分の問い）", () => {
    const m = timelineOf("outage", all)!;
    const p = timelinePanel(blank, m, "衛星の障害", []);
    expect(p.build).toBeNull();
    expect(p.text).toBe(`SELECT *, COALESCE("RECOVERED_AT", "EXPECTED_END", NOW()) AS "障害の終わり", CASE WHEN "RECOVERED_AT" IS NOT NULL THEN '復旧済み' WHEN "EXPECTED_END" IS NOT NULL THEN '復旧見込み' ELSE '復旧未定' END AS "復旧" FROM "衛星の障害"`);
    expect(p.chart).toEqual({ kind: "timeline", x: "SAT_NAME", ys: ["START_TIME", "障害の終わり"], color: "復旧" });
  });
  it("撮像依頼・イベント: 開始〜終了の帯。表がなければ null", () => {
    expect(timelineOf("request", all)!.chart).toEqual({ kind: "timeline", x: "REQ_NAME", ys: ["START_AT", "END_AT"], color: "STATUS" });
    expect(timelineOf("event", all)!.chart.ys).toHaveLength(2);
    expect(timelineOf("request", new Resolver([]))).toBeNull();
    expect(timelineOf("nope", all)).toBeNull();
  });
});

describe("ファネル", () => {
  const cols = ["REQ_ID", "チーム", "撮像依頼", "撮像", "画像", "判読", "通報"];
  const rows: SqlValue[][] = [
    ["R1", "第1班", 1, 1, 1, 1, 1],
    ["R2", "第1班", 1, 1, 1, 0, 0],
    ["R3", "第1班", 1, 0, 1, 1, 0],
    ["R4", "第2班", 1, 1, 0, 0, 0],
    ["R5", "第2班", 1, 1, 1, 1, 0],
  ];
  const spec: ChartSpec = { kind: "funnel", x: 2, ys: [], color: -1, levels: [3, 4, 5, 6] };
  it("前の段に進んだものだけ数え、進まなかった記録を段ごとに", () => {
    const m = build(cols, rows, all(rows), spec) as MoreModel & { kind: "funnel" };
    expect(m.stages).toEqual(["撮像依頼", "撮像", "画像", "判読", "通報"]);
    expect(m.cells[0].map((c) => c.value)).toEqual([5, 4, 3, 2, 1]);
    // R3 は撮像なし（画像ありでも数えない）、R4 は画像なし
    expect(m.cells[0][1].drop).toEqual([2]);
    expect(m.cells[0][2].drop).toEqual([3]);
    expect(m.cells[0][3].drop).toEqual([1]);
    expect(m.cells[0][4].drop).toEqual([4]);
    expect(chartTitle(m, cols, spec)).toBe("撮像依頼 → 撮像 → 画像 → 判読 → 通報 の残り");
  });
  it("分ける列の値ごとに並べ、押すとその記録（進まなかった数も）", () => {
    const m = build(cols, rows, all(rows), { ...spec, color: 1 }) as MoreModel & { kind: "funnel" };
    expect(m.groups).toEqual(["第1班", "第2班"]);
    expect(m.cells[1].map((c) => c.value)).toEqual([2, 2, 1, 1, 0]);
    const out = chartOption({ model: m, columns: cols, rows, spec: { ...spec, color: 1 }, palette });
    const series = out.option.series as S[];
    expect(series.map((x) => x.id)).toEqual(["v0", "d0", "v1", "d1"]);
    expect(series[0].type).toBe("custom");
    expect(series[0].data[1].value).toEqual([1, -1 / 3, 1 / 3]);
    expect(out.rowsAt("v1", 2)).toEqual([4]);
    expect(out.rowsAt("d1", 2)).toEqual([3]);
    expect(out.tipAt("d0", 1)).toEqual([["チーム", "第1班"], ["進まなかった", "撮像依頼 → 撮像"], ["件数", "1"], ["前の段から", "33%"]]);
    // 帯の文字（段・件数・最初からの割合）
    const api = { value: (i: number) => series[0].data[1].value[i], coord: (v: number[]) => [v[0] * 100, v[1] * 10], size: () => [0, 10] };
    const g = series[0].renderItem({ dataIndex: 1, coordSys: { x: 0, y: 0, width: 100, height: 50 } }, api);
    expect(g.children.at(-1).style.text).toBe("撮像  2 件（67%）");
    const dropApi = { ...api, value: (i: number) => series[1].data[1].value[i] };
    expect(series[1].renderItem({ dataIndex: 1, coordSys: { x: 0, y: 0, width: 400, height: 50 } }, dropApi).children[1].style.text).toBe("−1（33%）");
    expect((out.option as S).graphic.map((g: S) => g.style.text)).toEqual(["第1班", "第2班"]);
  });
  it("値のある段: 空・0・なし・未 は進まなかった", () => {
    for (const v of [null, "", 0, "0", "なし", "未", "false"]) expect(reached(v as SqlValue), String(v)).toBe(false);
    for (const v of [1, "撮像済み", "2026-12-20", "IMG-1"]) expect(reached(v as SqlValue), String(v)).toBe(true);
  });
  it("段が 2 つないと描かない・形の見当", () => {
    expect(build(cols, rows, all(rows), { ...spec, levels: [] })).toBeNull();
    expect(guessMore("funnel", ["text", "number", "number"])).toEqual({ kind: "funnel", x: 0, ys: [], color: -1, levels: [1, 2] });
    expect(pickShown("撮像依頼の流れをファネルで", cols, rows).chart?.kind).toBe("funnel");
  });
  it("撮像依頼の流れ: 出力履歴・判読済み・観測記録・通報記録から段の列（ない表の段は 0）", () => {
    const r = new Resolver(FUNNEL_TABLES.map((t) => ({ name: t, kind: t, roles: {}, columns: [] })));
    const m = requestFunnelOf(r)!;
    expect(m.missing).toEqual([]);
    expect(m.data).toMatchObject({ name: "撮像依頼の流れ", key: "REQ_ID", time: "START_AT" });
    expect(m.data.text.startsWith("SELECT d.*, 1 AS \"撮像依頼\"")).toBe(true);
    expect(m.data.text.endsWith("FROM TBL_IMAGING_REQUEST d")).toBe(true);
    expect(m.chart).toEqual({ kind: "funnel", x: "撮像依頼", ys: [], color: "REQUEST_GROUP", levels: ["撮像", "画像", "判読", "通報"] });
    expect(m.data.text).toContain(`CASE WHEN EXISTS (SELECT 1 FROM TBL_REQUEST_HISTORY h WHERE h."REQ_ID" = d."REQ_ID" AND (h."CAPTURED" = '撮像済み' OR h."IMAGE_ID" IS NOT NULL AND h."IMAGE_ID" <> '')) THEN 1 ELSE 0 END AS "撮像"`);
    expect(m.data.text).toContain(`JOIN TBL_ALERT_LOG a ON a."OBS_ID" = o."OBS_ID"`);
    const p = funnelPanel({ id: "f", kind: "chart", title: "", x: 0, y: 0, w: 6, h: 5, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null }, m, "撮像依頼の流れ", []);
    expect(builtPanel(p).text).toBe(`SELECT * FROM "撮像依頼の流れ"`);
    expect(builtPanel(p).chart).toEqual(m.chart);
    const few = requestFunnelOf(new Resolver([{ name: "TBL_IMAGING_REQUEST", kind: "TBL_IMAGING_REQUEST", roles: {}, columns: [] }]))!;
    expect(few.missing).toEqual(["撮像", "画像", "判読", "通報"]);
    expect(few.data.text).toContain(`0 AS "通報"`);
  });
});
