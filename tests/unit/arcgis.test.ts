// ArcGIS ダッシュボード並みにした回（2026-12-18〜）: グラフの形と見た目、集計（中央値・標準偏差・まとめ方）、
// 新しいパネル（ゲージ・リスト・詳細・条件）、数値の文字と色の決まり、条件のパネルの値 → データの条件。
import * as echarts from "echarts";
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, medianOf, setSqlite, stddevOf } from "../../src/sql/engine";
import { setZone, msAt } from "../../src/core/zone";
import { binCond, whereOf } from "../../src/dash/link";
import { DataStore } from "../../src/dash/data";
import {
  type BuildSpec, type Panel, binSql, buildChart, buildKinds, buildSql, compact, freeSpot, gridRows, layoutValue, measureName, newLayout, paramsOf, parseLayout, selectorSql,
} from "../../src/dash/model";
import { DATE_PRESETS, presetRange, selValueOfParams, selectorLabel, selectorValues, selectorWhere } from "../../src/dash/selector";
import { bandColor, fill, gaugeMax, numberVars, ruleFor } from "../../src/dash/values";
import { build, optsOf, type ChartSpec } from "../../src/ui/sql/chart-model";
import { chartOption, type Palette } from "../../src/ui/sql/chart-option";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("jst");
});

const B = (o: Partial<BuildSpec>): BuildSpec => ({ group: "", time: "", measure: "count", of: "", split: "", ...o });
const palette: Palette = { series: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777", "#888888"], other: "#999999", ink: "#000000", muted: "#777777", grid: "#eeeeee", surface: "#ffffff", font: "sans-serif" };
type S = { id: string; type: string; name: string; stack?: string; itemStyle?: { color?: string }; data: unknown[]; yAxisIndex?: number; markLine?: { data: { name: string }[] }; markArea?: unknown };
const seriesOf = (o: Record<string, unknown>) => o.series as S[];

describe("集計の関数 MEDIAN・STDDEV", () => {
  it("中央値・標準偏差（標本）。数でない値・NULL は数えない", () => {
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([4, 1, 3, 2])).toBe(2.5);
    expect(medianOf([])).toBeNull();
    expect(stddevOf([2, 4, 4, 4, 5, 5, 7, 9])).toBeCloseTo(2.138, 3);
    expect(stddevOf([1])).toBeNull();
    const db = new Database();
    db.add("T", [col("G"), col("V", "REAL")], [["a", 1], ["a", 3], ["a", null], ["b", 10], ["b", 20], ["b", 30], ["c", null]]);
    expect(db.run("SELECT G, MEDIAN(V), STDDEV(V) FROM T GROUP BY G ORDER BY G").rows).toEqual([["a", 2, Math.SQRT2], ["b", 20, 10], ["c", null, null]]);
    expect(db.run("SELECT MEDIAN(V) FROM T WHERE 0").rows).toEqual([[null]]);
  });
});

describe("データから作るパネル: 集計とまとめ方", () => {
  it("中央値・標準偏差・値の種類の数", () => {
    expect(buildSql("chart", "観測", B({ group: "種類", measure: "median", of: "長さ" }))).toBe(`SELECT "種類", MEDIAN("長さ") AS "長さの中央値" FROM "観測" GROUP BY 1 ORDER BY "長さの中央値" DESC`);
    expect(buildSql("number", "観測", B({ measure: "stddev", of: "長さ" }))).toBe(`SELECT STDDEV("長さ") AS "長さの標準偏差" FROM "観測"`);
    expect(buildSql("gauge", "観測", B({ measure: "distinct", of: "画像" }))).toBe(`SELECT COUNT(DISTINCT "画像") AS "画像の値の種類の数" FROM "観測"`);
    expect(measureName(B({ measure: "distinct", of: "画像" }))).toBe("画像の値の種類の数");
    for (const k of ["list", "details", "map"] as const) expect(buildSql(k, "観測", B({ group: "種類" }))).toBe(`SELECT * FROM "観測"`);
  });

  it("分・時・日・週（月曜）・月・四半期・年ごと: SQLite で切り、選んだ値はその期間の記録", () => {
    const db = new Database();
    const times = ["2026-12-14 08:05:10", "2026-12-14T08:59:00", "2026-12-20 23:00:00", "2026-12-21 00:00:00", "2026-03-31 12:00:00", "2026-04-01 00:00:00", null];
    db.add("T", [col("ID", "INTEGER"), col("撮像日時")], times.map((t, i) => [i, t]));
    const cut = (bin: Parameters<typeof binSql>[1]) => db.run(`SELECT ${binSql(`"撮像日時"`, bin)} FROM T ORDER BY ID`).rows.map((r) => r[0]);
    expect(cut("minute").slice(0, 2)).toEqual(["2026-12-14 08:05", "2026-12-14 08:59"]);
    expect(cut("hour").slice(0, 2)).toEqual(["2026-12-14 08:00", "2026-12-14 08:00"]);
    // 2026-12-14 は月曜、20 日は日曜、21 日は月曜
    expect(cut("week").slice(0, 4)).toEqual(["2026-12-14", "2026-12-14", "2026-12-14", "2026-12-21"]);
    expect(cut("quarter").slice(4, 7)).toEqual(["2026-Q1", "2026-Q2", null]);
    const ids = (where: string | null) => db.run(`SELECT ID FROM T WHERE ${where} ORDER BY ID`).rows.map((r) => r[0]);
    expect(ids(binCond("撮像日時", "2026-12-14 08:00", "hour"))).toEqual([0, 1]);
    expect(ids(binCond("撮像日時", "2026-12-14 08:05", "minute"))).toEqual([0]);
    expect(ids(binCond("撮像日時", "2026-12-14", "week"))).toEqual([0, 1, 2]);
    expect(ids(binCond("撮像日時", "2026-Q2", "quarter"))).toEqual([5]);
    expect(ids(binCond("撮像日時", "2026-12", "month"))).toEqual([0, 1, 2, 3]);
    expect(binCond("撮像日時", "2026-12-14", "hour")).toBeNull();
    // 項目（日時）と色分け（種類）の組: まとめ方は日時の列だけ
    const w = whereOf(["撮像日時", "種類"], [["2026-12-14", "貨物船"]], { 撮像日時: "week" });
    expect(w).toBe(`(substr("撮像日時", 1, 10) BETWEEN '2026-12-14' AND '2026-12-20' AND "種類" = '貨物船')`);
    // まとめ方がなければ、これまでどおり日時の頭（分の頭も）
    expect(whereOf(["撮像日時"], [["2026-12-14 08:05"]])).toContain(`substr("撮像日時", 1, 16) = '2026-12-14 08:05'`);
  });

  it("グラフの形: 分〜週ごとは折れ線、月〜年ごとは棒が既定。選んだ形と見た目は残す", () => {
    expect(buildKinds(B({ time: "hour" }))[0]).toBe("line");
    expect(buildKinds(B({ time: "quarter" }))).toEqual(["bar", "line", "area", "pie"]);
    expect(buildChart(B({ group: "撮像日時", time: "week", split: "種類" }))).toEqual({ kind: "line", x: "撮像日時", ys: ["件数"], color: "種類" });
    const keep = { kind: "area" as const, x: "", ys: [], color: "", opts: { stack: "percent" as const } };
    expect(buildChart(B({ group: "撮像日時", time: "day", split: "種類" }), keep)).toEqual({ opts: { stack: "percent" }, kind: "area", x: "撮像日時", ys: ["件数"], color: "種類" });
    // 月ごとは面も折れ線もそのまま。ヒートマップは描けない → 棒。円は色分けしない
    expect(buildChart(B({ group: "撮像日時", time: "month" }), keep).kind).toBe("area");
    expect(buildChart(B({ group: "撮像日時", time: "month" }), { ...keep, kind: "heat" }).kind).toBe("bar");
    expect(buildChart(B({ group: "種類", split: "活動" }), { kind: "pie", x: "", ys: [], color: "" }).color).toBe("");
    expect(buildChart(B({ group: "種類", split: "活動" }), { kind: "bar", x: "", ys: [], color: "" }).color).toBe("活動");
  });
});

describe("グラフの形と見た目", () => {
  const columns = ["種類", "活動", "件数", "長さ"];
  const rows = [["貨物船", "航行", 3, 120], ["貨物船", "停泊", 2, 80], ["漁船", "航行", 1, 15], ["漁船", "停泊", 0, 12]];
  const all = rows.map((_r, i) => i);

  it("見た目の値を確かめて読む（知らない値は落とす）", () => {
    expect(optsOf({ orient: "v", stack: "percent", bins: 500, donut: 99, guides: [{ value: 5, label: "目標", color: "#ff0000" }, { value: "x" }], heat: { rows: "weekday", cols: "hour" }, marks: ["avg", "x"], bogus: 1 }))
      .toEqual({ orient: "v", stack: "percent", bins: 100, donut: 80, guides: [{ value: 5, label: "目標", color: "#ff0000" }], heat: { rows: "weekday", cols: "hour" }, marks: ["avg"] });
    expect(optsOf({ orient: "x" })).toBeUndefined();
  });

  it("縦の積み上げ棒: 系列ごとの色が凡例と同じ・0 は文字なし・外側の系列だけ角を丸める", () => {
    const spec: ChartSpec = { kind: "bar", x: 0, ys: [2], color: 1, opts: { orient: "v", stack: "stack", labels: true } };
    const model = build(columns, rows, all, spec)!;
    const b = chartOption({ model, columns, rows, spec, palette });
    const s = seriesOf(b.option);
    expect(s.map((x) => x.stack)).toEqual(["v", "v"]);
    expect(s.map((x) => x.itemStyle?.color)).toEqual(b.legend.map((x) => x.color));
    const fmt = (s[0] as unknown as { label: { formatter: (p: { value: unknown }) => string } }).label.formatter;
    expect(fmt({ value: 0 })).toBe("");
    expect(fmt({ value: 3 })).toBe("3");
  });

  it("100% 積み上げ: 項目ごとの割合", () => {
    const spec: ChartSpec = { kind: "bar", x: 0, ys: [2], color: 1, opts: { stack: "percent" } };
    const model = build(columns, rows, all, spec)!;
    const s = seriesOf(chartOption({ model, columns, rows, spec, palette }).option);
    const v = (k: number) => (s[k].data as { value: number }[]).map((d) => Math.round(d.value));
    expect(v(0).map((x, i) => x + v(1)[i])).toEqual([100, 100]);
  });

  it("円: 上位とその他、0 の項目は扇を描かない", () => {
    const spec: ChartSpec = { kind: "pie", x: 0, ys: [2], color: -1, opts: { donut: 50 } };
    const model = build(columns, rows, all, spec)!;
    expect(model.kind).toBe("pie");
    const zero = build(columns, [["貨物船", "航行", 5], ["漁船", "航行", 0]], [0, 1], spec)!;
    const s = seriesOf(chartOption({ model: zero, columns, rows, spec, palette }).option)[0];
    expect(s.type).toBe("pie");
    expect((s.data as { value: unknown }[]).map((d) => d.value)).toEqual([5, "-"]);
  });

  it("カレンダーヒート: 曜日 × 時の件数", () => {
    const cols = ["撮像日時"];
    const r = [["2026-12-14 08:10:00"], ["2026-12-14 08:50:00"], ["2026-12-15 09:00:00"]];
    const spec: ChartSpec = { kind: "heat", x: 0, ys: [], color: -1 };
    const m = build(cols, r, [0, 1, 2], spec)!;
    if (m.kind !== "heat") throw new Error(m.kind);
    const cell = (row: string, colName: string) => m.cells.find((c) => m.rowNames[c.r] === row && m.colNames[c.c] === colName)?.value;
    expect(cell("月", "8 時")).toBe(2);
    expect(cell("火", "9 時")).toBe(1);
    expect(m.max).toBe(2);
  });

  it("右の軸・基準線・網掛け", () => {
    const cols = ["日", "件数", "長さ"];
    const r = [["2026-12-01", 3, 100], ["2026-12-02", 5, 300]];
    const spec: ChartSpec = { kind: "line", x: 0, ys: [1, 2], color: -1, opts: { right: ["長さ"], guides: [{ value: 4, label: "目標" }], bands: [{ from: "2026-12-01", to: "2026-12-02", label: "演習" }] } };
    const model = build(cols, r, [0, 1], spec)!;
    const o = chartOption({ model, columns: cols, rows: r, spec, palette }).option;
    const s = seriesOf(o).filter((x) => x.id.startsWith("v"));
    expect(s.map((x) => x.yAxisIndex)).toEqual([0, 1]);
    expect((o.yAxis as unknown[]).length).toBe(2);
    expect(s[0].markLine?.data.map((d) => d.name)).toContain("目標");
    expect(s[0].markArea).toBeTruthy();
  });

  it("件数の軸は整数の目盛りだけ（小数の値・割合の軸はそのまま）", () => {
    const cols = ["日", "件数", "長さ", "種別"];
    const r = [["2026-12-01", 1, 0.4, "光学"], ["2026-12-02", 0, 0.2, "SAR"], ["2026-12-03", 1, 0.3, "光学"]];
    /** 描いた軸（向き・番号）の目盛りの文字。 */
    const axisTexts = (spec: Partial<ChartSpec>, dim: "xAxis" | "yAxis" = "yAxis", at = 0) => {
      const full: ChartSpec = { kind: "line", x: 0, ys: [1], color: -1, ...spec };
      const { option } = chartOption({ model: build(cols, r, [0, 1, 2], full)!, columns: cols, rows: r, spec: full, palette, animation: false });
      const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 480, height: 320 });
      chart.setOption(option);
      const axis = (chart as unknown as { getModel(): { getComponent(k: string, i: number): { axis: { getViewLabels(): { formattedLabel: string }[] } } } }).getModel().getComponent(dim, at).axis;
      const texts = axis.getViewLabels().map((x) => x.formattedLabel);
      chart.dispose();
      return texts;
    };
    for (const spec of [{ kind: "line" }, { kind: "area", opts: { stack: "stack" } }, { kind: "bar", opts: { orient: "v" } }] as const) expect(axisTexts(spec as Partial<ChartSpec>), spec.kind).toEqual(["0", "1"]);
    expect(axisTexts({ kind: "bar", opts: { orient: "h" } }, "xAxis")).toEqual(["0", "1"]);
    expect(axisTexts({ kind: "bar", ys: [-1], color: 3, opts: { orient: "v" } })).toEqual(["0", "1"]);
    expect(axisTexts({ kind: "scatter", x: 1, ys: [1] }, "xAxis")).toEqual(["0", "1"]);
    // 小数の値・割合
    expect(axisTexts({ ys: [2] })).toContain("0.1");
    expect(axisTexts({ kind: "bar", color: 3, opts: { stack: "percent", orient: "v" } })).toContain("20%");
    // 右の軸は、右に出す列の値で決める
    const both = { ys: [1, 2], opts: { right: ["長さ"] } };
    expect(axisTexts(both)).toEqual(["0", "1"]);
    expect(axisTexts(both, "yAxis", 1)).toContain("0.1");
    expect(axisTexts({ ys: [1, 2], opts: { right: ["件数"] } }, "yAxis", 1)).toEqual(["0", "1"]);
  });
});

describe("新しいパネルの構成", () => {
  const P = (o: Partial<Panel>): Panel => ({ id: "p", kind: "number", title: "", x: 0, y: 0, w: 3, h: 2, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null, ...o });

  it("ゲージ・リスト・条件・地図の決め方・数値の文字と色の決まりが保存で残る（知らない値は直す）", () => {
    const l = newLayout();
    l.panels = [
      P({ id: "n", number: { value: "件数", reference: "前日", unit: "件", top: "今日", bottom: "{差}", factor: 0.001, digits: 1, icon: "ship", rules: [{ on: "diff", op: ">", value: 0, color: "#ff0000", background: "" }] } }),
      P({ id: "g", kind: "gauge", gauge: { value: "率", min: 0, max: 100, maxColumn: "", style: "bar", unit: "%", factor: 100, digits: 0, bands: [{ to: 80, color: "#ff0000" }, { to: 50, color: "#00ff00" }] } }),
      P({ id: "l", kind: "list", list: { line: "{種類}", sub: "", search: false } }),
      P({ id: "s", kind: "selector", data: "観測", dock: "side", selector: { mode: "list", column: "種類", param: "", param2: "", style: "checks", multiple: true, values: [], initial: { list: ["貨物船", null] } } }),
      P({ id: "m", kind: "map", mapOpts: { popup: false, legend: true } }),
    ];
    l.data = [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "" }];
    const problems: string[] = [];
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))), problems);
    expect(problems).toEqual([]);
    const by = Object.fromEntries(back.panels.map((p) => [p.id, p]));
    expect(by.n.number).toEqual(l.panels[0].number);
    // 色の帯は小さい順に
    expect(by.g.gauge?.bands.map((b) => b.to)).toEqual([50, 80]);
    expect(by.l.list).toEqual({ line: "{種類}", sub: "", search: false });
    expect(by.s).toMatchObject({ dock: "side", selector: { mode: "list", style: "checks", multiple: true, initial: { list: ["貨物船", null] } } });
    expect(by.m.mapOpts).toEqual({ popup: false, legend: true });
    // 共通の条件に入れる条件は 1 つだけ・開いたときの値なし。:名前 の形でなければ落とす
    const odd = parseLayout({ format: "mikage-dashboard", version: 1, panels: [{ id: "x", kind: "selector", selector: { mode: "list", column: "a", param: "種類", style: "checks", multiple: true, initial: { list: ["a"] } } }, { id: "y", kind: "selector", selector: { mode: "number", param: "1x", param2: "上限" } }] });
    expect(odd.panels[0].selector).toMatchObject({ param: "種類", multiple: false, initial: null });
    expect(odd.panels[1].selector).toMatchObject({ param: "", param2: "上限" });
    expect(parseLayout({ format: "mikage-dashboard", version: 1, panels: [{ kind: "number", number: { value: "a", rules: [{ op: "~", value: 1 }], icon: "bomb", color: "javascript:x" } }] }).panels[0].number).toEqual({ value: "a", reference: "", unit: "" });
  });

  it("上の欄・左の欄の条件は格子に並べない", () => {
    const grid = [P({ id: "a", x: 0, y: 0, w: 6, h: 2 }), P({ id: "s", kind: "selector", dock: "top", x: 0, y: 0, w: 12, h: 9 })];
    expect(gridRows(grid)).toBe(2);
    expect(freeSpot(grid, 6, 2)).toEqual({ x: 6, y: 0 });
    expect(compact(grid).map((p) => [p.id, p.y])).toEqual([["a", 0], ["s", 0]]);
  });

  it("条件のパネルの :名前 は共通の条件に（範囲は 2 つ）", () => {
    const panels = [P({ kind: "selector", selector: { mode: "date", column: "撮像日時", param: "開始", param2: "終了", style: "dropdown", multiple: false, values: [], initial: null } })];
    expect(paramsOf(panels).map((p) => p.name)).toEqual(["開始", "終了"]);
  });

  it("候補・範囲を読む SQL", () => {
    const s = { mode: "list" as const, column: "種類", param: "", param2: "", style: "dropdown" as const, multiple: false, values: [], initial: null };
    expect(selectorSql("観測", s)).toBe(`SELECT "種類", COUNT(*) AS "件数" FROM "観測" GROUP BY 1 ORDER BY 1`);
    expect(selectorSql("観測", { ...s, mode: "date", column: "撮像日時" })).toBe(`SELECT MIN(substr("撮像日時", 1, 10)) AS "最小", MAX(substr("撮像日時", 1, 10)) AS "最大" FROM "観測"`);
  });
});

describe("条件のパネルの値", () => {
  const list = { mode: "list" as const, column: "種類", param: "", param2: "", style: "checks" as const, multiple: true, values: [], initial: null };
  const num = { ...list, mode: "number" as const, column: "長さ" };
  const date = { ...list, mode: "date" as const, column: "撮像日時" };

  it("決まった範囲は今日から（時刻の表示の日）", () => {
    // 日本時間 2026-12-18 08:00 = UTC 12-17 23:00
    const now = msAt(2026, 12, 18, 8);
    expect(presetRange("today", now)).toEqual(["2026-12-18", "2026-12-18"]);
    expect(presetRange("yesterday", now)).toEqual(["2026-12-17", "2026-12-17"]);
    expect(presetRange("7d", now)).toEqual(["2026-12-12", "2026-12-18"]);
    expect(presetRange("lastMonth", now)).toEqual(["2026-11-01", "2026-11-30"]);
    expect(presetRange("thisMonth", msAt(2027, 1, 5))).toEqual(["2027-01-01", "2027-01-31"]);
    expect(presetRange("lastMonth", msAt(2027, 1, 5))).toEqual(["2026-12-01", "2026-12-31"]);
    expect(presetRange("thisYear", now)).toEqual(["2026-01-01", "2026-12-31"]);
    expect(DATE_PRESETS.every(([k]) => presetRange(k, now))).toBe(true);
  });

  it("データの条件", () => {
    expect(selectorWhere(list, { list: ["貨物船"] })).toBe(`"種類" = '貨物船'`);
    expect(selectorWhere(list, { list: ["貨物船", "漁船's", null] })).toBe(`("種類" IN ('貨物船', '漁船''s') OR "種類" IS NULL)`);
    expect(selectorWhere(list, { list: [] })).toBe("");
    expect(selectorWhere(num, { lo: "10", hi: "50.5" })).toBe(`"長さ" >= 10 AND "長さ" <= 50.5`);
    expect(selectorWhere(num, { lo: "1; DROP" })).toBe("");
    expect(selectorWhere(date, { lo: "2026-12-01" })).toBe(`substr("撮像日時", 1, 10) >= '2026-12-01'`);
    expect(selectorWhere(date, { preset: "today" }, msAt(2026, 12, 18, 8))).toBe(`substr("撮像日時", 1, 10) >= '2026-12-18' AND substr("撮像日時", 1, 10) <= '2026-12-18'`);
  });

  it("データの置き場で絞る（選択と同じく一時ビューに）", () => {
    const s = new DataStore();
    s.load("観測", { columns: ["種類", "長さ", "撮像日時"], rows: [["貨物船", 120, "2026-12-01 10:00:00"], ["漁船", 15, "2026-12-10 10:00:00"], [null, 40, "2026-12-18 07:00:00"]], cut: false });
    const n = (conds: string[]) => s.run(`SELECT COUNT(*) FROM "観測"`, {}, () => conds).rows[0][0];
    expect(n([selectorWhere(list, { list: ["漁船", null] })])).toBe(2);
    expect(n([selectorWhere(num, { lo: "20" }), selectorWhere(date, { hi: "2026-12-05" })])).toBe(1);
    s.close();
  });

  it("共通の条件に入れる値と、その値から戻す見た目", () => {
    const d = { ...date, param: "開始", param2: "終了" };
    expect(selectorValues(d, { preset: "today" }, msAt(2026, 12, 18, 8))).toEqual({ 開始: "2026-12-18", 終了: "2026-12-18" });
    expect(selectorValues(d, null)).toEqual({ 開始: "", 終了: "" });
    expect(selValueOfParams(d, { 開始: "2026-12-01", 終了: "" })).toEqual({ lo: "2026-12-01" });
    const l = { ...list, param: "種類", multiple: false };
    expect(selectorValues(l, { list: ["貨物船"] })).toEqual({ 種類: "貨物船" });
    expect(selValueOfParams(l, { 種類: "" })).toBeNull();
  });

  it("上の欄の言葉", () => {
    expect(selectorLabel(list, { list: ["貨物船", "漁船"] })).toBe("種類 = 貨物船 ほか 1");
    expect(selectorLabel(num, { lo: "10" })).toBe("長さ 10 以上");
    expect(selectorLabel(date, { preset: "7d" })).toBe("撮像日時 直近 7 日");
    expect(selectorLabel(date, { lo: "2026-12-01", hi: "2026-12-05" })).toBe("撮像日時 2026-12-01〜2026-12-05");
  });
});

describe("数値・ゲージ・リスト・文字の値", () => {
  it("{名前} の差し込み（決めた名前、なければ 1 行目の列。知らない名前はそのまま）", () => {
    expect(fill("{種類} は {件数} 件{{注}} {不明}", { 件数: "1,234" }, ["種類", "件数"], ["貨物船", 9])).toBe("貨物船 は 1,234 件{注} {不明}");
    expect(fill("{長さ}", {}, ["長さ"], [1234.5678], 1)).toBe("1,234.6");
  });

  it("換算・差・比・色の決まり", () => {
    const v = numberVars(2500, 2000, 3, "km", 0.001, 2);
    expect(v.vars).toMatchObject({ 値: "2.50", 比べる値: "2.00", 差: "+0.50", 比: "125.0%", 行数: "3" });
    const rules = [{ on: "diff" as const, op: "<" as const, value: 0, color: "blue", background: "" }, { on: "value" as const, op: ">=" as const, value: 2, color: "red", background: "" }];
    expect(ruleFor(rules, v.value, v.diff)?.color).toBe("red");
    expect(ruleFor(rules, 1, -1)?.color).toBe("blue");
    expect(ruleFor(rules, 1, 1)).toBeNull();
    expect(numberVars("abc", null, 0, "").vars.値).toBe("abc");
  });

  it("ゲージの最大（列があれば 1 行目）と帯の色", () => {
    const g = { value: "v", min: 0, max: 100, maxColumn: "目標", style: "meter" as const, unit: "", factor: 1, digits: null, bands: [{ to: 50, color: "green" }, { to: 80, color: "orange" }] };
    expect(gaugeMax(g, ["v", "目標"], [10, 250])).toBe(250);
    expect(gaugeMax({ ...g, maxColumn: "" }, ["v"], [10])).toBe(100);
    expect(bandColor(g, 30)).toBe("green");
    expect(bandColor(g, 70)).toBe("orange");
    expect(bandColor(g, 95)).toBe("orange");
    expect(bandColor({ ...g, bands: [] }, 95)).toBeNull();
  });
});
