// チケットの画面の決まり（src/tickets/model.ts・project/draft.ts）。時刻は日本時間。
import { describe, expect, it } from "vitest";
import type { Option, Project, Row, Setting } from "../../src/tickets/api";
import * as m from "../../src/tickets/model";
import { NOTHING, isDirty, moveBefore, problemOf, withOptions, withSet } from "../../src/tickets/project/draft";

const at = (text: string) => Date.parse(`${text}+09:00`);
const NOW = at("2026-12-27T15:00:00");
const row = (part: Partial<Row> = {}): Row => ({
  id: "TK-1", no: "TKT-000001", project: "P1", title: "題名", kind: "K1", state: "S1", stateClass: "TODO", priority: "MIDDLE", impact: "", assignee: "", reporter: "ito", reportedAt: NOW - m.DAY,
  part: "", labels: [], start: null, due: null, foundVersion: "", fixedVersion: "", parent: "", sprint: "", release: "", estimate: null, spent: null, rank: 0, responseDue: null, respondedAt: null,
  resolveDue: null, closedAt: null, pausedAt: null, approval: "", errorCode: "", level: "", sameCount: 0, custom: {}, activityAt: NOW, revision: 1, unread: false, watching: false, blocked: false, blockedBy: [], ...part,
});
const state = (id: string, order: number, stateClass: Option["stateClass"], part: Partial<Option> = {}): Option => ({ id, project: "P1", type: "STATE", name: id, color: "gray", order, active: true, stateClass, limit: null, pauses: false, ...part });
const project: Project = { id: "P1", name: "開発", description: "", color: "blue", template: "DEV", owner: "sato", managers: ["sato"], createAll: true, createTeams: [], workAll: false, workTeams: ["T1"], viewMode: "ALL", maxLevel: "", archived: false, order: 1, revision: 3, can: { create: true, work: false, manage: false } };
const eye: m.Eye = { user: "sato", now: NOW };

describe("日付と期限", () => {
  it("日付の欄: 開始はその日の 0 時、期限はその日の終わり", () => {
    expect(m.dayValue("2026-12-29", false)).toBe(at("2026-12-29T00:00:00"));
    expect(m.dayValue("2026-12-29", true)).toBe(at("2026-12-29T23:59:59"));
    expect(m.dayValue("2026-12", true)).toBeNull();
    expect(m.dayField(at("2026-12-29T23:59:59"))).toBe("2026-12-29");
  });
  it("期限の超過は暦の日で数える", () => {
    expect(m.targetOf(row({ due: at("2026-12-25T23:59:59") }), NOW)).toMatchObject({ text: "2 日超過", tone: "bad" });
    expect(m.targetOf(row({ due: at("2026-12-26T23:59:59") }), NOW).text).toBe("1 日超過");
    expect(m.targetOf(row({ due: at("2026-12-27T23:59:59") }), NOW)).toMatchObject({ text: "今日まで", tone: "warn" });
    expect(m.targetOf(row({ due: at("2026-12-29T23:59:59") }), NOW).text).toBe("12/29");
  });
  it("目標: 初動が先、止めている間は超過にしない", () => {
    expect(m.targetOf(row({ responseDue: NOW + 80 * 60_000, resolveDue: NOW + 3 * m.DAY }), NOW)).toMatchObject({ text: "初動 残り 1 時間 20 分", tone: "warn" });
    expect(m.targetOf(row({ responseDue: NOW - m.HOUR }), NOW).text).toBe("初動 1 時間超過");
    expect(m.targetOf(row({ respondedAt: NOW, resolveDue: NOW - m.HOUR, pausedAt: NOW }), NOW)).toMatchObject({ text: "停止中" });
    expect(m.isOver(row({ resolveDue: NOW - 1, pausedAt: NOW }), NOW)).toBe(false);
    expect(m.isOver(row({ resolveDue: NOW - 1 }), NOW)).toBe(true);
    expect(m.isOver(row({ due: NOW - 1, stateClass: "DONE" }), NOW)).toBe(false);
  });
  it("完了: 終わった日と、期限を過ぎていたか", () => {
    expect(m.targetOf(row({ stateClass: "DONE", closedAt: at("2026-12-26T10:00:00") }), NOW)).toMatchObject({ text: "12/26 完了", tone: "muted" });
    expect(m.targetOf(row({ stateClass: "DONE", closedAt: at("2026-12-26T10:00:00"), due: at("2026-12-25T23:59:59") }), NOW)).toMatchObject({ text: "12/26 完了（超過）", tone: "warn" });
  });
  it("週は月曜から", () => expect(m.weekStart(NOW)).toBe(at("2026-12-21T00:00:00")));
});

describe("絞り込みと検索", () => {
  const list = [row({ id: "a", assignee: "sato" }), row({ id: "b", stateClass: "DONE", closedAt: NOW, assignee: "sato" }), row({ id: "c", labels: ["本番"], priority: "HIGH" })];
  const ids = (f: m.Filter) => list.filter((r) => m.passes(r, f, eye)).map((r) => r.id).join("");
  it("項目の中はどれか、項目どうしは全部", () => {
    expect(ids(m.OPEN_ONLY)).toBe("ac");
    expect(ids({ state: ["@open"], assignee: ["@me"] })).toBe("a");
    expect(ids({ assignee: ["@me", "@none"] })).toBe("abc");
    // ユーザー名の大文字・小文字は、窓口と同じで区別しない
    expect(list.filter((r) => m.passes(r, { assignee: ["@me"] }, { ...eye, user: "SATO" })).length).toBe(2);
    expect(ids({ label: ["本番"], priority: ["HIGH", "URGENT"] })).toBe("c");
    expect(ids({ closed: ["@today"] })).toBe("b");
  });
  it("知らない項目・値でないものは捨てる（保存した検索）", () => {
    expect(m.cleanFilter({ state: ["@open", 3, ""], x: ["1"], assignee: "sato", kind: [] })).toEqual({ state: ["@open"] });
    expect(m.sameFilter({ state: ["a", "b"] }, { state: ["b", "a"], kind: [] })).toBe(true);
  });
  it("言葉: 全角半角・かなを見ない。空白で区切るとすべて含むもの", () => {
    const r = row({ no: "TKT-000128", title: "ＮＩＴＦ を開くとエラー", errorCode: "E305" });
    expect(m.matches(r, m.wordsOf("nitf えらー"))).toBe(true);
    expect(m.matches(r, m.wordsOf("128"))).toBe(true);
    expect(m.matches(r, m.wordsOf("nitf 地図"))).toBe(false);
  });
  it("番号", () => {
    expect(m.numberOf("tkt-128")).toBe("TKT-000128");
    expect(m.numberOf(" ＃128 ")).toBe("TKT-000128");
    expect(m.numberOf("128")).toBe("");
  });
  it("並べ替え: 期限のないものは、どちら向きでも後ろ", () => {
    const names: m.Names = { state: () => undefined, person: (u) => u, project: (p) => p };
    const rows = [row({ id: "none" }), row({ id: "late", due: NOW + 2 * m.DAY }), row({ id: "soon", due: NOW + m.DAY })];
    expect(m.sortRows(rows, { key: "due", desc: false }, names).map((r) => r.id)).toEqual(["soon", "late", "none"]);
    expect(m.sortRows(rows, { key: "due", desc: true }, names).map((r) => r.id)).toEqual(["late", "soon", "none"]);
  });
});

describe("権限と進める先", () => {
  const states = [state("S1", 1, "TODO"), state("S2", 2, "DOING"), state("S3", 3, "DONE"), state("S4", 4, "DONE", { active: false })];
  const flow = (moves: object, active = true): Setting => ({ id: "TS-1", project: "P1", type: "FLOW", name: "", owner: "", shared: false, active, body: { moves }, ranAt: null, order: 0, revision: 1 });
  it("進める人か、担当の本人", () => {
    expect(m.canWork(row(), project, "sato")).toBe(false);
    expect(m.canWork(row({ assignee: "sato" }), project, "sato")).toBe(true);
    expect(m.canWork(row({ assignee: "Sato" }), project, "sato")).toBe(true);
    expect(m.canWork(row(), project, "")).toBe(false);
    expect(m.canWork(row(), { ...project, can: { ...project.can, work: true } }, "sato")).toBe(true);
    expect(m.canWork(row({ assignee: "sato" }), { ...project, archived: true }, "sato")).toBe(false);
  });
  it("「進める順番」に行のない状態からは、どこへでも", () => {
    expect(m.movesOf("S1", states, undefined)).toEqual(["S2", "S3"]);
    expect(m.movesOf("S1", states, flow({ S1: ["S2"] }))).toEqual(["S2"]);
    expect(m.movesOf("S2", states, flow({ S1: ["S2"] }))).toEqual(["S1", "S3"]);
    expect(m.movesOf("S1", states, flow({ S1: ["S2"] }, false))).toEqual(["S2", "S3"]);
  });
});

describe("かんばん", () => {
  it("列: 1 つのプロジェクトは状態、すべてなら区分", () => {
    const states = [state("S2", 2, "DOING", { limit: 4 }), state("S1", 1, "TODO"), state("S9", 9, "DONE", { active: false })];
    expect(m.lanesOf(states, true).map((l) => [l.key, l.limit])).toEqual([["S1", null], ["S2", 4]]);
    expect(m.lanesOf(states, false).map((l) => [l.key, l.states])).toEqual([["@TODO", ["S1"]], ["@DOING", ["S2"]], ["@DONE", ["S9"]]]);
    expect(m.stateIn(states, "P1", "DOING")).toBe("S2");
    expect(m.stateIn(states, "P1", "DONE")).toBe("");
  });
  it("順: 前後の間に入れる", () => {
    const list = [row({ id: "a", rank: 1 }), row({ id: "b", rank: 2 }), row({ id: "c", rank: 3 })];
    expect(m.rankAt(list, "b", "x")).toBe(1.5);
    expect(m.rankAt(list, "a", "x")).toBe(0);
    expect(m.rankAt(list, "", "x")).toBe(4);
    expect(m.rankAt(list, "c", "b")).toBe(2);
    expect(m.rankAt([], "", "x")).toBe(0);
  });
  it("完了の列は、新しく終わった順", () => {
    expect(m.laneOrder([row({ id: "a", closedAt: 1, rank: 1 }), row({ id: "b", closedAt: 2, rank: 2 })], "DONE").map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("ほか", () => {
  it("古い答えは、あとから届いても捨てる", () => {
    const now = new Map([["TK-1", row({ revision: 3, title: "新" })]]);
    expect(m.mergeRows(now, [row({ revision: 2, title: "古" })]).get("TK-1")!.title).toBe("新");
    expect(m.mergeRows(now, [], ["TK-1"]).size).toBe(0);
  });
  it("@ は、ユーザー名か名前のいちばん長いもの", () => {
    const names: [string, string][] = [["suzuki", "suzuki"], ["鈴木", "suzuki"], ["鈴木一郎", "ichiro"]];
    expect(m.mentionParts("@鈴木さん、＠鈴木一郎 と @Suzuki。@誰か", names)).toEqual([
      { text: "@鈴木", user: "suzuki" }, { text: "さん、", user: "" }, { text: "＠鈴木一郎", user: "ichiro" }, { text: " と ", user: "" }, { text: "@Suzuki", user: "suzuki" }, { text: "。@誰か", user: "" }]);
  });
});

describe("プロジェクトの設定の下書き", () => {
  const states = [state("S1", 1, "TODO"), state("S2", 2, "DOING"), state("S3", 3, "DONE")];
  it("元と同じに戻したら、変更なし", () => {
    const d = withSet(NOTHING, project, { name: "別の名前" });
    expect(isDirty(d)).toBe(true);
    expect(isDirty(withSet(d, project, { name: "開発" }))).toBe(false);
    expect(isDirty(withOptions(NOTHING, states, [...states]))).toBe(false);
    expect(isDirty(withOptions(NOTHING, states, moveBefore(states, "S3", "S1")))).toBe(true);
  });
  it("並べ替え", () => {
    expect(moveBefore(states, "S3", "S1").map((s) => s.id)).toEqual(["S3", "S1", "S2"]);
    expect(moveBefore(states, "S1", "").map((s) => s.id)).toEqual(["S2", "S3", "S1"]);
  });
  it("保存できない理由", () => {
    expect(problemOf(project, NOTHING)).toBe("");
    expect(problemOf(project, withSet(NOTHING, project, { name: " " }))).toBe("プロジェクトの名前を入力");
    expect(problemOf(project, withSet(NOTHING, project, { createAll: false }))).toContain("作成できる人");
    expect(problemOf(project, { ...NOTHING, options: states.slice(0, 2) })).toContain("「完了」の区分");
    expect(problemOf(project, { ...NOTHING, options: [...states, state("S5", 5, "DOING", { name: "S2" })] })).toBe("同じ名前が 2 つ: S2");
  });
});

describe("過去の日付の期限", () => {
  it("何日前かを暦の日で数える", () => {
    expect([m.pastDay(at("2026-12-19T23:59:59"), NOW), m.pastDay(at("2026-12-26T23:59:59"), NOW)]).toEqual(["12/19（8 日前）", "12/26（1 日前）"]);
    expect(m.pastDay(at("2025-12-27T23:59:59"), NOW)).toBe("2025/12/27（365 日前）");
  });
});
