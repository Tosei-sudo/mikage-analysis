// 第 4 弾（高度 10）の続き: 前の期間と比べる（範囲・ずらした項目・並べた列・増減の文字）、時刻の帯（こま・期間の値）、
// 構成の JSON（目標・ドリル・ドリルスルー・比べる・時刻の帯・指標を値に・空間の集計）。
import { describe, expect, it } from "vitest";
import { addMonths, changeOf, changeText, compareRange, mergeCompare, shiftLabel, shiftOf } from "../../src/dash/compare";
import { stepIndex, stepPeriod, stepText, timeSteps, timebarOf } from "../../src/dash/timebar";
import { buildSql, layoutValue, parseLayout } from "../../src/dash/model";

describe("前の期間と比べる", () => {
  it("比べる範囲: 前の期間（月ずつは月で）・前の週・前の月・前の年", () => {
    expect(compareRange(["2026-12-01", "2026-12-31"], "prev")).toEqual(["2026-11-01", "2026-11-30"]);
    expect(compareRange(["2026-03-01", "2026-03-31"], "prev")).toEqual(["2026-02-01", "2026-02-28"]);
    // 30 日までの月の前は 31 日まで
    expect(compareRange(["2026-11-01", "2026-11-30"], "prev")).toEqual(["2026-10-01", "2026-10-31"]);
    expect(compareRange(["2026-02-01", "2026-02-28"], "month")).toEqual(["2026-01-01", "2026-01-31"]);
    expect(compareRange(["2026-12-10", "2026-12-16"], "prev")).toEqual(["2026-12-03", "2026-12-09"]);
    expect(compareRange(["2026-12-10", "2026-12-16"], "week")).toEqual(["2026-12-03", "2026-12-09"]);
    expect(compareRange(["2026-12-19", "2026-12-19"], "month")).toEqual(["2026-11-19", "2026-11-19"]);
    expect(compareRange(["2026-01-01", "2026-12-31"], "year")).toEqual(["2025-01-01", "2025-12-31"]);
    expect(compareRange(["2026-12-01", "2026-12-31"], "year")).toEqual(["2025-12-01", "2025-12-31"]);
    expect(compareRange(["", ""], "prev")).toBeNull();
    expect(addMonths("2026-03-31", -1)).toBe("2026-02-28");
  });

  it("項目の文字をずらして重ねる（日・月・四半期・年）", () => {
    const year = shiftOf(["2026-01-01", "2026-12-31"], "year")!;
    expect(shiftLabel("2025-11", year)).toBe("2026-11");
    expect(shiftLabel("2025-11-03", year)).toBe("2026-11-03");
    expect(shiftLabel("2025-Q4", year)).toBe("2026-Q4");
    expect(shiftLabel("2025", year)).toBe("2026");
    expect(shiftLabel("関東", year)).toBe("関東");
    const week = shiftOf(["2026-12-10", "2026-12-16"], "week")!;
    expect(shiftLabel("2026-12-03", week)).toBe("2026-12-10");
  });

  it("グラフに前の値の列を並べる（前にしかない項目は足さない）・増減の文字", () => {
    const s = shiftOf(["2026-01-01", "2026-12-31"], "year")!;
    const m = mergeCompare(["月", "件数"], [["2026-01", 10], ["2026-02", 12]], { columns: ["月", "件数"], rows: [["2025-01", 8], ["2025-03", 5]] }, 1, ["件数"], "year", s);
    expect(m.columns).toEqual(["月", "件数", "件数（前の年）"]);
    expect(m.rows).toEqual([["2026-01", 10, 8], ["2026-02", 12, null]]);
    expect(changeText(changeOf(130, 120)!)).toBe("▲ 10（+8.3%）");
    expect(changeText(changeOf(90, 100)!)).toBe("▼ 10（−10.0%）");
    expect(changeText(changeOf(5, 0)!)).toBe("▲ 5");
    expect(changeOf(null, 3)).toBeNull();
  });
});

describe("時刻の帯", () => {
  it("こま（日・週は月曜から・月は 1 日から。最後は範囲の終わりまで）", () => {
    expect(timeSteps("2026-12-01", "2026-12-03", "day")).toEqual([["2026-12-01", "2026-12-01"], ["2026-12-02", "2026-12-02"], ["2026-12-03", "2026-12-03"]]);
    expect(timeSteps("2026-12-02", "2026-12-15", "week")).toEqual([["2026-11-30", "2026-12-06"], ["2026-12-07", "2026-12-13"], ["2026-12-14", "2026-12-15"]]);
    expect(timeSteps("2026-10-15", "2026-12-10", "month")).toEqual([["2026-10-01", "2026-10-31"], ["2026-11-01", "2026-11-30"], ["2026-12-01", "2026-12-10"]]);
    expect(timeSteps("2026-12-10", "2026-12-01", "day")).toEqual([]);
    expect(timeSteps("2020-01-01", "2026-12-31", "day")).toHaveLength(400);
  });

  it("期間の値（累計ははじめから）・今のこま・文字・読み込み", () => {
    const steps = timeSteps("2026-12-01", "2026-12-03", "day");
    expect(stepPeriod(steps, 1, false)).toBe("2026-12-02~2026-12-02");
    expect(stepPeriod(steps, 2, true)).toBe("2026-12-01~2026-12-03");
    expect(stepIndex(steps, "2026-12-01~2026-12-02", true)).toBe(1);
    expect(stepIndex(steps, "all", false)).toBe(-1);
    expect(stepText(steps[0], "day")).toBe("2026 年 12 月 1 日");
    expect(stepText(["2026-12-01", "2026-12-31"], "month")).toBe("2026 年 12 月");
    expect(timebarOf({ step: "week", ms: 500, cumulative: true })).toEqual({ step: "week", ms: 500, cumulative: true });
    expect(timebarOf({ step: "hour", ms: 3 })).toEqual({ step: "day", ms: 1000, cumulative: false });
  });
});

describe("構成の JSON（第 4 弾）", () => {
  const raw = {
    format: "mikage-dashboard", version: 1, refresh: 0, height: "fit", params: [],
    data: [{ name: "地域", lang: "sql", text: "SELECT 1", key: "" }, { name: "記録", lang: "sql", text: "SELECT 1", key: "" }],
    links: [],
    metrics: [{ name: "達成率", data: "記録", expr: "AVG(DONE) * 100", unit: "%" }],
    alerts: [{ id: "a1", panel: "p1", on: "value", column: "", op: ">", value: 10, level: "bad", text: "多い" }],
    timebar: { step: "month", ms: 2000, cumulative: true },
    panels: [
      { id: "p1", kind: "chart", title: "", x: 0, y: 0, w: 6, h: 4, data: "記録", text: "", build: { group: "DAY", time: "year", measure: "count", of: "", split: "", metric: "達成率" },
        drill: { levels: [{ column: "DAY", time: "month" }] }, through: { dashboard: "D2", param: "月", column: "", label: "詳しく" }, compare: "year" },
      { id: "p2", kind: "goal", title: "年間上限", x: 6, y: 0, w: 4, h: 4, data: "記録", text: "SELECT * FROM 記録",
        goal: { kind: "limit", time: "DAY", value: "", target: 500, span: "fiscal", method: "season", unit: "件" } },
      { id: "p3", kind: "map", title: "", x: 0, y: 4, w: 6, h: 4, data: "地域", text: "",
        build: { group: "NAME", time: "", measure: "count", of: "", split: "", spatial: { records: "記録", at: { kind: "lonlat", lon: "LON", lat: "LAT" }, how: "near", km: 2 } } },
      { id: "p4", kind: "text", title: "", x: 6, y: 4, w: 4, h: 2, text: "", compare: "year", drill: { levels: [] } },
    ],
  };

  it("読んで書き戻す（使えないものは落とす）", () => {
    const problems: string[] = [];
    const l = parseLayout(raw, problems);
    expect(problems).toEqual([]);
    const [p1, p2, p3, p4] = l.panels;
    expect(p1.compare).toBe("year");
    expect(p1.drill).toEqual({ levels: [{ column: "DAY", time: "month" }] });
    expect(p1.through).toEqual({ dashboard: "D2", param: "月", column: "", label: "詳しく" });
    expect(p1.build?.metric).toBe("達成率");
    expect(p2.goal).toMatchObject({ kind: "limit", target: 500, span: "fiscal", method: "season", unit: "件" });
    expect(p3.build?.spatial).toEqual({ records: "記録", at: { kind: "lonlat", lon: "LON", lat: "LAT" }, how: "near", km: 2, shape: "SHAPE" });
    expect(p4.compare).toBeUndefined();
    expect(p4.drill).toBeUndefined();
    expect(l.timebar).toEqual({ step: "month", ms: 2000, cumulative: true });
    expect(l.metrics?.[0].name).toBe("達成率");
    expect(l.alerts?.[0].panel).toBe("p1");
    const again = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))));
    expect(again).toEqual(l);
  });

  it("作る SQL: 指標を値に・空間の集計（地図は面の形も）・目標は記録", () => {
    const l = parseLayout(raw);
    expect(buildSql("chart", "記録", l.panels[0].build!)).toBe(`SELECT substr("DAY", 1, 4) AS "DAY", 指標("達成率") AS "達成率" FROM "記録" GROUP BY 1 ORDER BY 1`);
    const map = buildSql("map", "地域", l.panels[2].build!);
    expect(map).toContain(`SELECT a."NAME" AS "NAME", a."SHAPE" AS "SHAPE", COUNT(r."__at") AS "件数" FROM "地域" AS a LEFT JOIN`);
    expect(map).toContain(`ST_NEAR(a."SHAPE", r."__at", 2) = 1`);
    expect(buildSql("table", "地域", l.panels[2].build!)).not.toContain(`a."SHAPE" AS`);
    expect(buildSql("goal", "記録", { group: "", time: "", measure: "count", of: "", split: "" })).toBe(`SELECT * FROM "記録"`);
  });
});
