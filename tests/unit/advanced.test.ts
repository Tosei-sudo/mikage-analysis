// ダッシュボードの高度な 10（2026-12-19 第 4 弾）: いつもと違う・目標と見通し・指標・知らせ・ドリル。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { setSqlite } from "../../src/sql/engine";
import { msAt, setZone } from "../../src/core/zone";
import { DataStore } from "../../src/dash/data";
import { type BuildSpec, type Panel, layoutValue, newLayout, parseLayout } from "../../src/dash/model";
import { labelTime, unusualOf, unusualOptOf } from "../../src/ui/sql/chart-unusual";
import { build, optsOf, type ChartSpec } from "../../src/ui/sql/chart-model";
import { chartOption, type Palette } from "../../src/ui/sql/chart-option";
import { forecast, goalSpecOf, goalWords, spanOf, timedValues, yearBefore } from "../../src/dash/forecast";
import { MetricError, expandMetrics, metricRefs, metricSql, metricsOf, renameMetric, type Metric } from "../../src/dash/metrics";
import { alertsOf, checkAlerts, panelLevels, panelValue, type AlertRule } from "../../src/dash/alerts";
import { drillBuild, drillOf, drillSql, stepLabel, throughOf, throughValue, timeLadder } from "../../src/dash/drill";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("jst");
});

const palette: Palette = { series: ["#111111", "#222222", "#333333", "#444444", "#555555", "#666666", "#777777", "#888888"], other: "#999999", ink: "#000000", muted: "#777777", grid: "#eeeeee", surface: "#ffffff", font: "sans-serif" };
type S = { id: string; type: string; data: unknown[]; stack?: string; itemStyle?: { borderColor?: string }; markArea?: { data: unknown[] } };
const day = (d: number) => msAt(2026, 11, d);
const P = (o: Partial<Panel>): Panel => ({
  id: "p", kind: "number", title: "", x: 0, y: 0, w: 3, h: 2, lang: "sql", text: "SELECT 1", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null, ...o,
});

describe("いつもと違うに印", () => {
  it("全体: 平均 ±kσ の外。件数（0 以上）は幅の下を 0 に", () => {
    const ys = [10, 11, 9, 10, 12, 10, 40, 10];
    const u = unusualOf(ys.map(() => NaN), ys, { by: "all", k: 2 });
    expect(u.flag).toEqual([0, 0, 0, 0, 0, 0, 1, 0]);
    expect(u.count).toBe(1);
    expect(u.lo[0]).toBe(0);
    expect(u.hi[0]).toBeGreaterThan(30);
    // 点が少ないと幅を出さない
    expect(unusualOf([NaN, NaN], [1, 100], { by: "all", k: 2 }).count).toBe(0);
  });

  it("同じ曜日: その点を除いた同じ曜日の点から。日時でなければ全体に", () => {
    // 2026-11-02 は月曜。月曜はいつも 50、ほかの曜日は 5。最後の月曜だけ 5
    const ts: number[] = [];
    const ys: number[] = [];
    for (let d = 2; d <= 30; d++) { ts.push(day(d)); ys.push((d - 2) % 7 === 0 ? (d === 30 ? 5 : 50) : 5 + (d % 2)); }
    const u = unusualOf(ts, ys, { by: "weekday", k: 2 });
    expect(u.by).toBe("weekday");
    // 11-30（月曜）は同じ曜日（50）より少ない
    expect(u.flag[ys.length - 1]).toBe(-1);
    // 月曜の 50 はほかの日（5）より大きいが、同じ曜日どうしではふだんどおり
    expect(u.flag[0]).toBe(0);
    expect(unusualOf(ts.map(() => NaN), ys, { by: "weekday", k: 2 }).by).toBe("all");
  });

  it("決め方を読む・項目の日付", () => {
    expect(unusualOptOf({ by: "month", k: 9 })).toEqual({ by: "month", k: 4 });
    expect(unusualOptOf({ by: "x" })).toBeUndefined();
    expect(optsOf({ unusual: { by: "all" } })).toEqual({ unusual: { by: "all", k: 2 } });
    expect(labelTime("2026-11")).toBe(msAt(2026, 11, 1));
    expect(labelTime("2026-Q4")).toBe(msAt(2026, 10, 1));
    expect(labelTime("貨物船")).toBeNaN();
  });

  it("グラフ: 折れ線は幅の帯と輪、棒は縁。吹き出しに「ふだん」", () => {
    const columns = ["日", "件数"];
    const rows = [5, 6, 5, 7, 6, 5, 30, 6].map((v, i) => [`2026-11-0${i + 1}`, v]);
    const spec: ChartSpec = { kind: "line", x: 0, ys: [1], color: -1, opts: { unusual: { by: "all", k: 2 } } };
    const m = build(columns, rows, rows.map((_r, i) => i), spec)!;
    expect(m.note).toContain("いつもと違う 1 点");
    const out = chartOption({ model: m, columns, rows, spec, palette });
    const series = (out.option.series as S[]);
    expect(series.map((s) => s.id)).toEqual(["v0", "wl0", "wh0", "u0"]);
    expect(series.find((s) => s.id === "wh0")!.stack).toBe("w0");
    expect(series.find((s) => s.id === "u0")!.data).toHaveLength(1);
    expect(out.rowsAt("u0", 0)).toEqual([6]);
    expect(out.tipAt("u0", 0).find(([k]) => k === "いつもと違う")?.[1]).toMatch(/^多い（ふだん 0〜/);
    const bar: ChartSpec = { ...spec, kind: "bar" };
    const mb = build(columns, rows, rows.map((_r, i) => i), bar)!;
    const sb = (chartOption({ model: mb, columns, rows, spec: bar, palette }).option.series as S[])[0];
    const borders = (sb.data as { itemStyle: { borderColor?: string } }[]).map((d) => d.itemStyle.borderColor);
    expect(borders.filter(Boolean)).toHaveLength(1);
    expect(sb.markArea?.data).toHaveLength(1);
  });
});

describe("目標・上限と見通し", () => {
  it("期間の区切り（年度は 4 月から）", () => {
    const now = msAt(2026, 2, 10, 12);
    expect(spanOf("fiscal", now)).toEqual([msAt(2025, 4, 1), msAt(2026, 4, 1)]);
    expect(spanOf("quarter", now)).toEqual([msAt(2026, 1, 1), msAt(2026, 4, 1)]);
    expect(spanOf("month", now, 1)).toEqual([msAt(2025, 2, 1), msAt(2025, 3, 1)]);
    expect(yearBefore(msAt(2028, 2, 29))).toBe(msAt(2027, 2, 28));
  });

  it("直線: 今までの速さのまま。目標に届く日・上限を超える日", () => {
    // 11 月の 1 日〜15 日に毎日 10（今は 16 日の 0 時）→ 30 日で 300
    const values = Array.from({ length: 15 }, (_v, i) => ({ t: day(i + 1) + 3600000, v: 10 }));
    const now = day(16);
    const g = forecast(values, { span: "month", method: "linear" }, 200, now);
    expect(g.actual).toBe(150);
    expect(g.projected).toBeCloseTo(300);
    expect(g.cross).toBeCloseTo(day(21));
    expect(goalWords(g, { kind: "goal", value: "", unit: "件", digits: null })).toEqual({ text: "このペースでは、11 月 21 日ごろに目標に到達し、月末に 300 件（目標の 150%）", tone: "good" });
    const lim = forecast(values, { span: "month", method: "linear" }, 250, now);
    expect(goalWords(lim, { kind: "limit", value: "", unit: "", digits: null }).tone).toBe("bad");
    expect(goalWords(forecast(values, { span: "month", method: "linear" }, 1000, now), { kind: "goal", value: "", unit: "", digits: null }).text).toContain("あと 700 不足");
  });

  it("季節: 去年の同じ期間の伸び方。去年がなければ直線", () => {
    // 去年の 11 月: 前半 50、後半 150（今年の前半 100 → 期末 400）
    const values = [{ t: msAt(2025, 11, 5), v: 50 }, { t: msAt(2025, 11, 25), v: 150 }, { t: day(5), v: 100 }];
    const g = forecast(values, { span: "month", method: "season" }, null, day(16));
    expect(g.method).toBe("season");
    expect(g.projected).toBeCloseTo(400);
    expect(g.ahead[g.ahead.length - 1]).toEqual([msAt(2026, 12, 1), 400]);
    expect(forecast([{ t: day(5), v: 100 }], { span: "month", method: "season" }, null, day(16)).method).toBe("linear");
  });

  it("答えの行から（日時の列を探す・件数）・決め方を読む", () => {
    const { values } = timedValues(["名前", "日時"], [["a", "2026-11-01 10:00:00"], ["b", "2026-11-02"], ["c", null]], { time: "", value: "" });
    expect(values.map((x) => x.v)).toEqual([1, 1]);
    expect(timedValues(["日時"], [], { time: "X", value: "" }).problem).toBe("日時の列「X」なし");
    expect(goalSpecOf({ kind: "limit", span: "fiscal", target: 500, method: "season", digits: 9 })).toMatchObject({ kind: "limit", span: "fiscal", target: 500, method: "season", digits: null });
  });
});

describe("計算した指標", () => {
  const metrics: Metric[] = [
    { name: "判読率", data: "新着", expr: "SUM(CASE WHEN 判読 = 1 THEN 1 ELSE 0 END) * 100.0 / COUNT(*)", unit: "%", digits: 1, note: "" },
    { name: "倍", data: "", expr: "指標(判読率) * 2", unit: "", digits: null, note: "" },
    { name: "輪A", data: "", expr: "指標(輪B)", unit: "", digits: null, note: "" },
    { name: "輪B", data: "", expr: "指標(輪A)", unit: "", digits: null, note: "" },
  ];

  it("指標(名前) を式に（文字列・コメントの中はそのまま、入れ子も）", () => {
    expect(metricRefs("SELECT 指標(判読率), 指標(\"倍\") -- 指標(x)")).toEqual(["判読率", "倍"]);
    expect(expandMetrics("SELECT 種類, 指標( 判読率 ) AS r, '指標(判読率)' FROM 新着 GROUP BY 1", metrics))
      .toBe("SELECT 種類, (SUM(CASE WHEN 判読 = 1 THEN 1 ELSE 0 END) * 100.0 / COUNT(*)) AS r, '指標(判読率)' FROM 新着 GROUP BY 1");
    expect(expandMetrics("SELECT 指標(倍)", metrics)).toContain("((SUM(CASE");
    expect(() => expandMetrics("SELECT 指標(ない)", metrics)).toThrow(MetricError);
    expect(() => expandMetrics("SELECT 指標(輪A)", metrics)).toThrow(/循環/);
    expect(renameMetric("SELECT 指標(判読率), '指標(判読率)'", "判読率", "読んだ率")).toBe("SELECT 指標(読んだ率), '指標(判読率)'");
  });

  it("データの中で使える・値だけの SQL・読み込み", () => {
    const store = new DataStore();
    store.load("新着", { columns: ["種類", "判読"], rows: [["A", 1], ["A", 0], ["B", 1], ["B", 1]], cut: false });
    expect(store.run(metricSql(metrics[0], metrics), {}).rows).toEqual([[75]]);
    expect(store.run(expandMetrics("SELECT 種類, 指標(判読率) FROM 新着 GROUP BY 1 ORDER BY 1", metrics), {}).rows).toEqual([["A", 50], ["B", 100]]);
    const problems: string[] = [];
    expect(metricsOf([metrics[0], { ...metrics[0] }, { name: "1x", expr: "1" }, { name: "空", expr: " " }], problems)).toHaveLength(1);
    expect(problems).toEqual(["同じ名前の指標「判読率」が 2 つ"]);
  });

  it("ダッシュボードに残る（ないデータの指標はデータによらないものに）", () => {
    const l = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), data: [{ name: "新着", lang: "sql", text: "SELECT 1", key: "" }], metrics: [metrics[0], { ...metrics[1], data: "ない" }] }))));
    expect(l.metrics!.map((m) => [m.name, m.data])).toEqual([["判読率", "新着"], ["倍", ""]]);
  });
});

describe("しきい値で知らせ", () => {
  const num = P({ id: "n", kind: "number", title: "今日の新着", number: { value: "件数", reference: "", unit: "件" } });
  const tbl = P({ id: "t", kind: "table", title: "一覧" });
  const rules: AlertRule[] = [
    { id: "a1", panel: "n", on: "value", column: "", op: "<=", value: 0, level: "bad", text: "" },
    { id: "a2", panel: "t", on: "rows", column: "", op: ">", value: 2, level: "warn", text: "{パネル}が {値} 行（{しきい値} 超え）" },
  ];

  it("値・行の数で当てはまれば知らせ（文・縁の色）", () => {
    const fired = checkAlerts(rules, [num, tbl], { n: { columns: ["件数"], rows: [[0]] }, t: { columns: ["a"], rows: [[1], [2], [3]] } });
    expect(fired.map((f) => f.text)).toEqual(["今日の新着: 0（0 以下）", "一覧が 3 行（2 超え）"]);
    expect(panelLevels(fired)).toEqual({ n: "bad", t: "warn" });
    expect(checkAlerts(rules, [num, tbl], { n: { columns: ["件数"], rows: [[5]] } })).toEqual([]);
  });

  it("値の読み方（列・最初の数の列・いつもと違う点の数・見通しの割合）", () => {
    expect(panelValue(tbl, { columns: ["名前", "数"], rows: [["a", 7]] }, { on: "value", column: "" })).toBe(7);
    expect(panelValue(tbl, { columns: ["名前", "数"], rows: [["a", 7]] }, { on: "value", column: "名前" })).toBeNull();
    const chart = P({ id: "c", kind: "chart", chart: { kind: "line", x: "日", ys: ["件数"], color: "", opts: { unusual: { by: "all", k: 2 } } } });
    const rows = [5, 6, 5, 7, 6, 5, 30, 6].map((v, i) => [`2026-11-0${i + 1}`, v]);
    expect(panelValue(chart, { columns: ["日", "件数"], rows }, { on: "unusual", column: "" })).toBe(1);
    const goal = P({ id: "g", kind: "goal", goal: { ...goalSpecOf({}), span: "month", target: 200 } });
    const g = Array.from({ length: 15 }, (_v, i) => [`2026-11-${String(i + 1).padStart(2, "0")} 01:00:00`]);
    expect(panelValue(goal, { columns: ["日時"], rows: g }, { on: "projected", column: "" }, day(16))).toBeCloseTo(15);
  });

  it("読み込み（見るパネルがないものは落とす）", () => {
    const problems: string[] = [];
    expect(alertsOf([...rules, { ...rules[0], id: "x", panel: "ない" }, { ...rules[0], op: "~" }], [num, tbl], problems).map((a) => a.id)).toEqual(["a1", "a2"]);
    expect(problems).toHaveLength(1);
    const l = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), panels: [num], alerts: rules }))));
    expect(l.alerts!.map((a) => a.id)).toEqual(["a1"]);
  });
});

describe("ドリルダウン・ドリルスルー", () => {
  const b: BuildSpec = { group: "撮像日時", time: "year", measure: "count", of: "", split: "種類" };

  it("日時の段（年 → 月 → 日 → 時）と、たどった段の SQL", () => {
    const d = { levels: timeLadder(b) };
    expect(d.levels.map((l) => l.time)).toEqual(["month", "day", "hour"]);
    expect(drillBuild(b, d, [{ value: "2026", label: "2026 年" }])).toMatchObject({ group: "撮像日時", time: "month", split: "" });
    const sql = drillSql("chart", "記録", b, d, [{ value: "2026", label: "" }, { value: "2026-11", label: "" }]);
    expect(sql).toContain(`FROM (SELECT * FROM "記録" WHERE substr("撮像日時", 1, 4) = '2026' AND substr("撮像日時", 1, 7) = '2026-11') AS "記録"`);
    const store = new DataStore();
    store.load("記録", { columns: ["撮像日時", "種類"], rows: [["2026-11-03 10:00:00", "A"], ["2026-11-03 12:00:00", "A"], ["2026-11-04 09:00:00", "B"], ["2026-12-01 00:00:00", "A"], ["2025-11-03 00:00:00", "A"]], cut: false });
    expect(store.run(sql, {}).rows).toEqual([["2026-11-03", 2], ["2026-11-04", 1]]);
  });

  it("列の段・空の値・パンくずの文字", () => {
    const g: BuildSpec = { group: "地域", time: "", measure: "count", of: "", split: "" };
    const d = drillOf({ levels: [{ column: "地名" }, { column: "" }] })!;
    expect(d.levels).toEqual([{ column: "地名", time: "" }]);
    expect(drillSql("chart", "T", g, d, [{ value: null, label: "" }])).toContain(`WHERE ("地域" IS NULL OR "地域" = '')`);
    expect(stepLabel({ column: "x", time: "month" }, "2026-11")).toBe("11 月");
    expect(stepLabel({ column: "x", time: "day" }, "2026-11-03")).toBe("11 月 3 日");
    expect(stepLabel({ column: "x", time: "quarter" }, "2026-Q4")).toBe("2026 年 第 4 四半期");
  });

  it("ドリルスルーの決め方と値", () => {
    expect(throughOf({ dashboard: "D-1", param: "地名", column: "", label: "" })).toEqual({ dashboard: "D-1", param: "地名", column: "", label: "" });
    expect(throughOf({ dashboard: "../x", param: "a" })).toBeNull();
    const t = throughOf({ dashboard: "D", param: "p", column: "ID" })!;
    expect(throughValue(t, ["名前", "ID"], ["舞鶴", "NA-1"], "舞鶴")).toBe("NA-1");
    expect(throughValue({ ...t, column: "" }, [], undefined, "舞鶴")).toBe("舞鶴");
  });
});
