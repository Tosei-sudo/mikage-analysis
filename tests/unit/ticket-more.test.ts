// チケットの詳細の続き・保存した検索・ログ分析から起票の決まり（DOM なし）。
import { describe, expect, it } from "vitest";
import type { Failure, Group } from "../../src/logs/match";
import type { Line } from "../../src/logs/model";
import type { Home, Project, Row, Setting } from "../../src/tickets/api";
import { findSql, itemWord } from "../../src/tickets/detail/items";
import { logCode, logKey, ticketOfFailure } from "../../src/tickets/from-log";
import { hoursOf } from "../../src/tickets/more/days";
import { countOf, mayEdit, readSearch, sameSearch, searchesFor } from "../../src/tickets/search/searches";
import * as m from "../../src/tickets/model";

const now = Date.UTC(2026, 11, 27, 3);
const row = (part: Partial<Row>): Row => ({
  id: "TK-1", no: "TKT-000001", project: "TP-1", title: "保存が断られる", kind: "", state: "", stateClass: "TODO", priority: "MIDDLE", impact: "", assignee: "", reporter: "", reportedAt: now, part: "", labels: [],
  start: null, due: null, foundVersion: "", fixedVersion: "", parent: "", sprint: "", release: "", estimate: null, spent: null, rank: 0, responseDue: null, respondedAt: null, resolveDue: null, closedAt: null, pausedAt: null,
  approval: "", errorCode: "", level: "", sameCount: 0, custom: {}, activityAt: now, revision: 1, unread: false, watching: false, blocked: false, blockedBy: [], ...part,
});

describe("作業時間の書き方", () => {
  it.each([["1.5", 1.5], ["1:30", 1.5], ["90分", 1.5], ["1時間半", 1.5], ["１．５ 時間", 1.5], ["2h", 2], ["1h30m", 1.5], ["1時間15分", 1.25]])("%s", (text, want) => expect(hoursOf(text)).toBeCloseTo(want));
  it.each(["", "0", "半", "あとで", "-1", "1:75"])("読めない: %s", (text) => expect(hoursOf(text)).toBeNull());
});

describe("つなぐデータの検索", () => {
  it("ID と名前の列で探し、記号は文字として扱う", () => {
    const sql = findSql({ name: "TBL_IMAGING_REQUEST", roles: { id: "REQUEST_ID", name: "TITLE", managementNo: "MANAGE_NO" } }, "REQUEST", "10%_港's");
    expect(sql).toBe(`SELECT "REQUEST_ID" AS 識別子, "TITLE" AS 名前 FROM "TBL_IMAGING_REQUEST" WHERE "REQUEST_ID" LIKE '%10\\%\\_港''s%' ESCAPE '\\' OR "TITLE" LIKE '%10\\%\\_港''s%' ESCAPE '\\' OR "MANAGE_NO" LIKE '%10\\%\\_港''s%' ESCAPE '\\' LIMIT 8`);
  });
  it("名前の列がなければ ID を名前に", () => expect(findSql({ name: "TBL_IMAGE_CATALOG", roles: { id: "IMAGE_ID" } }, "IMAGE", "IMG")).toContain(`"IMAGE_ID" AS 名前`));
  it("知らない種類は「データ」", () => expect([itemWord("IMAGE"), itemWord("X")]).toEqual(["画像", "データ"]));
});

describe("保存した検索", () => {
  const setting = (part: Partial<Setting>): Setting => ({ id: "TG-1", project: "", type: "SEARCH", name: "自分の未完了", owner: "sudo", shared: false, active: true, body: {}, ranAt: null, order: 0, revision: 1, ...part });
  it("壊れた中身は、決まった値に", () => {
    expect(readSearch(null)).toEqual({ view: "list", filter: {}, sort: m.DEFAULT_SORT, q: "" });
    expect(readSearch({ view: "board", filter: { state: ["@open"], よそ: ["x"] }, sort: { key: "no", desc: true }, q: " 保存 " })).toEqual({ view: "board", filter: { state: ["@open"] }, sort: { key: "no", desc: true }, q: "保存" });
  });
  it("当てはまる数: 条件と言葉。未完了だけの条件に言葉があれば、完了も数える", () => {
    const rows = [row({ id: "a", assignee: "sudo" }), row({ id: "b", title: "地図が消える" }), row({ id: "c", stateClass: "DONE", closedAt: now })];
    const eye = { user: "sudo", now };
    expect(countOf(readSearch({ filter: { state: ["@open"], assignee: ["@me"] } }), rows, eye)).toBe(1);
    expect(countOf(readSearch({ filter: m.OPEN_ONLY }), rows, eye)).toBe(2);
    expect(countOf(readSearch({ filter: m.OPEN_ONLY, q: "保存" }), rows, eye)).toBe(2);
  });
  it("同じ検索か: 値の順は見ない", () => {
    expect(sameSearch(readSearch({ filter: { priority: ["HIGH", "URGENT"] } }), readSearch({ filter: { priority: ["URGENT", "HIGH"] } }))).toBe(true);
    expect(sameSearch(readSearch({ q: "a" }), readSearch({ q: "b" }))).toBe(false);
  });
  it("出すもの: 自分のものと公開されたもの。選んだプロジェクトと、すべてのプロジェクト用", () => {
    const list = [setting({ id: "1" }), setting({ id: "2", owner: "sato" }), setting({ id: "3", owner: "sato", shared: true }), setting({ id: "4", project: "TP-2" }), setting({ id: "5", project: "TP-1", order: -1 }), setting({ id: "6", type: "SLA" })];
    expect(searchesFor(list, "TP-1", "SUDO").map((s) => s.id)).toEqual(["5", "1", "3"]);
    expect(searchesFor(list, "", "sudo").map((s) => s.id)).toEqual(["1", "3"]);
  });
  it("直せるのは、作った本人・そのプロジェクトの管理者・開発者グループ", () => {
    const boss = { can: { create: true, work: true, manage: true } } as Project;
    expect(mayEdit(setting({}), "Sudo", undefined, false)).toBe(true);
    expect(mayEdit(setting({}), "sato", boss, false)).toBe(false);
    expect(mayEdit(setting({ project: "TP-1" }), "sato", boss, false)).toBe(true);
    expect(mayEdit(setting({}), "sato", undefined, true)).toBe(true);
  });
});

describe("ログ分析から起票", () => {
  const line = { key: "k", at: now, raw: now, sure: true, side: "mikage", level: "error", from: "PC-01", user: "sudo", host: "", service: "", layer: "", url: "https://example.local/x", kind: "edit", action: "adds", result: "失敗",
    text: "ORA-01438: 値が列の精度を超えています", code: "E305", rows: 1, ms: 120, refused: [], refusedCut: 0, repeated: 0, trace: "", session: "", request: "" } as unknown as Line;
  const f: Failure = { line, cause: { id: "ORA-01438", title: "数値の桁が列の桁数を超過", why: "桁が多い", remedy: "列の桁を広げる" }, server: [], because: [], table: "TBL_OBSERVATION" };
  const g = { times: 14, first: now, last: now, people: ["a", "b", "c"], failures: [f], key: "g", cause: f.cause, table: f.table, rows: 14, server: 0, serverOnly: false } as Group;
  it("題名・内容・エラーコード・同じエラーの印・種類", () => {
    const home = { options: [{ id: "TO-1", project: "TP-1", type: "KIND", name: "不具合", color: "red", order: 1, active: true }] } as Pick<Home, "options">;
    const set = ticketOfFailure(f, g, home, "TP-1");
    expect(set).toMatchObject({ title: "数値の桁が列の桁数を超過（TBL_OBSERVATION）", kind: "TO-1", errorCode: "ORA-01438", errorKey: "log:ORA-01438|TBL_OBSERVATION" });
    expect(set.body).toContain("同じ原因: 14 回");
    expect(set.context).toMatchObject({ error: "ORA-01438 数値の桁が列の桁数を超過", detail: line.text });
  });
  it("規則の名前（番号でないもの）は、エラーコードにしない", () => {
    expect(logCode({ ...f, cause: { ...f.cause, id: "timeout" }, line: { ...line, code: "" } })).toBe("");
    expect(logCode({ ...f, cause: { ...f.cause, id: "timeout" } })).toBe("E305");
    expect(logKey({ ...f, table: "あ".repeat(80) })).toHaveLength(64);
  });
});
