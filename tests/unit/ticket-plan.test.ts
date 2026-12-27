import { dayValue } from "../../src/tickets/model";
import { describe, expect, it } from "vitest";
import type { Plan, Row } from "../../src/tickets/api";
import { endOfDay, lengthWord, minutesWord, shortDay, spanWord, weekdayText } from "../../src/tickets/more/days";
import { daysLeft, inOrder, nextName, nextPlan, plansOf, rankAt, rowsIn, totalOf } from "../../src/tickets/plan/plans";
import { arrowsOf, dragged, groupsOf, progressOf, rangeOf, spanOf, ticksOf } from "../../src/tickets/plan/roadmap";

const day = (t: string) => dayValue(t, false)!;
const NOW = day("2026-12-28") + 10 * 3_600_000;
let n = 0;
const row = (v: Partial<Row>): Row => ({
  id: `TK-${++n}`, no: `TKT-${String(n).padStart(6, "0")}`, project: "P", title: "", kind: "", state: "", stateClass: "TODO", priority: "MIDDLE", impact: "", assignee: "", reporter: "", reportedAt: NOW,
  part: "", labels: [], start: null, due: null, foundVersion: "", fixedVersion: "", parent: "", sprint: "", release: "", estimate: null, spent: null, rank: n * 1000, responseDue: null, respondedAt: null,
  resolveDue: null, closedAt: null, pausedAt: null, approval: "", errorCode: "", level: "", sameCount: 0, custom: {}, activityAt: NOW, revision: 1, unread: false, watching: false, blocked: false, blockedBy: [], ...v,
});
const plan = (v: Partial<Plan>): Plan => ({ id: "S1", project: "P", type: "SPRINT", name: "スプリント 1", goal: "", start: null, end: null, status: "PLANNED", notes: "", order: 0, ...v });

describe("日付の言葉", () => {
  it("日・期間・長さ", () => {
    expect(shortDay(day("2026-12-28"), NOW)).toBe("12/28");
    expect([shortDay(day("2027-01-06"), NOW), shortDay(day("2027-12-06"), NOW)]).toEqual(["1/6", "2027/12/6"]);
    expect(weekdayText(day("2026-12-28"))).toBe("月");
    expect(spanWord(day("2026-12-28"), day("2026-12-30"), NOW)).toBe("12/28 〜 12/30");
    expect(spanWord(null, day("2026-12-30"), NOW)).toBe("12/30 まで");
    expect([minutesWord(45), minutesWord(90), lengthWord(5.25), lengthWord(60), lengthWord(null)]).toEqual(["45 分", "1.5 時間", "5.3 時間", "2.5 日", "—"]);
    expect(dayValue("2026-02", false)).toBeNull();
  });
});

describe("計画", () => {
  it("進行中 → 予定（早い順）→ 終了（新しい順）", () => {
    const list = [plan({ id: "a", status: "DONE", end: day("2026-11-01") }), plan({ id: "b", start: day("2027-02-01") }), plan({ id: "c", start: day("2027-01-12") }), plan({ id: "d", status: "ACTIVE" }),
      plan({ id: "e", status: "DONE", end: day("2026-12-01") }), plan({ id: "x", type: "RELEASE" }), plan({ id: "y", project: "Q" })];
    expect(plansOf(list, "P", "SPRINT").map((p) => p.id)).toEqual(["d", "c", "b", "e", "a"]);
    expect(plansOf(list, "P", "SPRINT", false).map((p) => p.id)).toEqual(["d", "c", "b"]);
  });
  it("計画なしには完了を出さない。合計は見積もりのないものを数える", () => {
    const rows = [row({ sprint: "S1", estimate: 3, spent: 1 }), row({ stateClass: "DONE" }), row({ rank: -5 }), row({ sprint: "S1", stateClass: "DONE", estimate: 2 }), row({ sprint: "S1" })];
    expect(rowsIn(rows, "P", "SPRINT", "").map((r) => r.id)).toEqual([rows[2].id]);
    expect(totalOf(rowsIn(rows, "P", "SPRINT", "S1"))).toEqual({ count: 3, todo: 2, doing: 0, done: 1, hours: 5, doneHours: 2, spent: 1, unsized: 1 });
  });
  it("順番の値: 端・間・同じ値の間", () => {
    const list = [row({ id: "a", rank: 10 }), row({ id: "b", rank: 20 }), row({ id: "c", rank: 20 }), row({ id: "d", rank: 5000 })];
    expect(rankAt([], 0)).toEqual({ rank: 0, others: [] });
    expect(rankAt(list, 0).rank).toBe(-990);
    expect(rankAt(list, 1)).toEqual({ rank: 15, others: [] });
    expect(rankAt(list, 4).rank).toBe(6000);
    const tie = rankAt(list, 2);
    expect(tie).toEqual({ rank: 1020, others: [{ id: "c", rank: 2020 }] });
    const after = [...list.map((r) => ({ ...r, rank: tie.others.find((o) => o.id === r.id)?.rank ?? r.rank })), row({ id: "new", rank: tie.rank })];
    expect(inOrder(after).map((r) => r.id)).toEqual(["a", "b", "new", "c", "d"]);
  });
  it("次の計画の案", () => {
    expect([nextName("スプリント 9"), nextName("1.4.0"), nextName("初回")]).toEqual(["スプリント 10", "1.4.1", ""]);
    expect([nextName("12 月前半"), nextName("12 月後半")]).toEqual(["12 月後半", "1 月前半"]);
    const next = nextPlan([plan({ name: "スプリント 3", start: day("2026-12-21"), end: endOfDay(day("2027-01-03")) })], "SPRINT", NOW);
    expect(next).toEqual({ name: "スプリント 4", start: day("2027-01-04"), end: endOfDay(day("2027-01-17")) });
    expect(nextPlan([], "SPRINT", NOW)).toEqual({ name: "スプリント 1", start: day("2026-12-28"), end: endOfDay(day("2027-01-10")) });
    expect(daysLeft(plan({ end: endOfDay(day("2026-12-30")) }), NOW)).toBe(3);
  });
});

describe("ロードマップ", () => {
  const names = { person: (u: string) => u, project: (u: string) => u, plan: (u: string) => u, kind: (u: string) => u };
  it("帯の期間と進み", () => {
    expect(spanOf(row({}), NOW)).toBeNull();
    expect(spanOf(row({ due: day("2026-12-30") + 17 * 3_600_000 }), NOW)).toEqual({ from: day("2026-12-30"), to: day("2026-12-31"), openStart: true, openEnd: false });
    expect(spanOf(row({ start: day("2026-12-26") }), NOW)).toMatchObject({ from: day("2026-12-26"), to: day("2026-12-29"), openEnd: true });
    expect(progressOf(row({ estimate: 4, spent: 1 }), [])).toBe(0.25);
    expect(progressOf(row({ estimate: 4, spent: 9 }), [])).toBe(0.95);
    expect(progressOf(row({}), [row({ stateClass: "DONE" }), row({})])).toBe(0.5);
    expect(progressOf(row({}), [])).toBeNull();
  });
  it("親子は字下げ、輪になった親子も落とさない。担当なしは最後", () => {
    const a = row({ id: "A", start: day("2026-12-28"), due: day("2026-12-31") });
    const b = row({ id: "B", parent: "A", assignee: "sato" });
    const x = row({ id: "X", parent: "Y" });
    const y = row({ id: "Y", parent: "X" });
    const rows = [b, a, x, y];
    expect(groupsOf(rows, rows, "parent", names, NOW)[0].lines.map((l) => [l.row.id, l.depth])).toEqual([["A", 0], ["B", 1], ["X", 0], ["Y", 1]]);
    expect(groupsOf(rows, rows, "assignee", names, NOW).map((g) => g.name)).toEqual(["sato", "担当なし"]);
  });
  it("前後関係の線: 先のチケットの期限が後の開始を越えると遅れ", () => {
    const a = row({ id: "A", start: day("2026-12-28"), due: day("2027-01-05") });
    const b = row({ id: "B", start: day("2027-01-04"), due: day("2027-01-08"), blockedBy: ["A", "なし"] });
    const c = row({ id: "C", start: day("2027-01-06"), due: day("2027-01-08"), blockedBy: ["A"] });
    const lines = groupsOf([a, b, c], [a, b, c], "parent", names, NOW)[0].lines;
    expect(arrowsOf(lines)).toEqual([{ from: "A", to: "B", late: true }, { from: "A", to: "C", late: false }]);
  });
  it("期間は月曜から。目盛り", () => {
    const r = rangeOf([], [plan({ start: day("2026-12-21"), end: day("2027-01-03") })], NOW, "month");
    expect(weekdayText(r.from)).toBe("月");
    expect(r.from).toBeLessThanOrEqual(day("2026-12-07"));
    const t = ticksOf({ from: day("2026-12-28"), to: day("2027-02-03") }, "month");
    expect(t.months.map((m) => m.text)).toEqual(["2026 年 12 月", "2027 年 1 月", "2 月"]);
    expect(t.marks.map((m) => m.text)).toEqual(["28", "4", "11", "18", "25", "1"]);
  });
  it("帯のドラッグ: 期限の時刻はそのまま、端は反対を越えない", () => {
    const r = { start: day("2026-12-28"), due: day("2026-12-30") + 17 * 3_600_000 };
    expect(dragged(r, "move", 2)).toEqual({ start: day("2026-12-30"), due: day("2027-01-01") + 17 * 3_600_000 });
    expect(dragged(r, "end", -5)).toEqual({ due: day("2026-12-28") + 17 * 3_600_000 });
    expect(dragged(r, "start", 9)).toEqual({ start: day("2026-12-30") });
    expect(dragged({ start: null, due: r.due }, "start", -3)).toEqual({ start: day("2026-12-27") });
    expect(dragged(r, "move", 0)).toBeNull();
  });
});
