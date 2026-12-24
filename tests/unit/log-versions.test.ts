// ログ分析「MIKAGE のバージョン」: バージョンの読み取り・新旧・台数・選んだファイルの行・絞り込み（src/logs/versions.ts）。
import { describe, expect, it } from "vitest";
import type { AuditRow } from "../../src/logs/model";
import { mergeUses, pick, qgisText, summarize, usesOfRows, versionOf, versionRow, versionText, type Use } from "../../src/logs/versions";

const T = Date.UTC(2026, 11, 24, 3, 0);
const DAY = 86_400_000;
const use = (user: string, version: string, over: Partial<Use> = {}): Use => ({ user, computer: `PC-${user}`, tool: "", version, qgis: "3.34.4-Prizren", started: T, last: T + 60_000, ...over });

describe("MIKAGE のバージョン", () => {
  it("番号と、後ろの作成日時（UTC）", () => {
    expect(versionOf("0.4.0.20261224093000")).toEqual({ text: "0.4.0.20261224093000", number: [0, 4, 0], made: Date.UTC(2026, 11, 24, 9, 30) });
    expect(versionText(versionOf("0.4.0.20261224093000"))).toBe("0.4.0（2026-12-24 18:30）");
    expect(versionText(versionOf("0.4.0"))).toBe("0.4.0（日時なし）");
    expect(versionOf("0.4.0.1234")?.number).toEqual([0, 4, 0, 1234]);
    expect([versionOf(""), versionText(null), versionText(null, "開発中")]).toEqual([null, "不明", "開発中"]);
    expect(qgisText("3.34.4-Prizren")).toBe("3.34.4");
  });

  it("古いもの → 新旧の分からないもの → 最新の順。日時のないものは、同じ番号なら決めつけない", () => {
    const s = summarize([use("a", "0.4.0.20261224093000"), use("b", "0.4.0"), use("c", "0.4.0.20261210093000"), use("d", "0.3.0"), use("e", ""), use("f", "0.4.0.20261224063000"),
      use("a", "0.4.0", { computer: "PC-b" })]);
    expect(s.rows.map((r) => [r.user, r.stateText])).toEqual([["d", "古い"], ["c", "古い（最新の 14 日前）"], ["f", "古い（最新の 3 時間前）"], ["e", "不明"], ["a", "新旧不明"], ["b", "新旧不明"], ["a", "最新"]]);
    expect([s.latest?.text, s.people, s.computers, s.latestComputers, s.oldComputers]).toEqual(["0.4.0.20261224093000", 6, 6, 1, 3]);
    // 同じ PC を 2 人で使っていれば 1 台
    expect(s.groups.map((g) => [g.version, g.computers])).toEqual([["0.4.0.20261224093000", 1], ["0.4.0.20261224063000", 1], ["0.4.0.20261210093000", 1], ["0.4.0", 1], ["0.3.0", 1], ["", 1]]);
  });

  it("どれも日時がなければ、番号の古いものだけが古い", () => {
    const s = summarize([use("a", "0.4.0"), use("b", "0.4.0"), use("c", "0.10.0")]);
    expect(s.rows.map((r) => [r.user, r.state])).toEqual([["a", "old"], ["b", "old"], ["c", "unsure"]]);
    expect(summarize([]).latest).toBeNull();
  });

  it("選んだファイルの行から、人と PC ごとに後の起動。定期照合は別の行", () => {
    const row = (ms: number, session: string, kind: string, action: string, detail = {}): AuditRow => ({ ms, user: "Sato", computer: "pc-01", session, kind, action, detail });
    const got = usesOfRows([
      row(T - DAY, "1", "session", "start", { plugin: "0.4.0", qgis: "3.34.4" }), row(T - DAY + 5, "1", "edit", "add"),
      row(T, "2", "session", "start", { plugin: "0.4.1", qgis: "3.34.4" }), row(T + 5, "2", "edit", "add"),
      row(T + 9, "3", "session", "start", { plugin: "0.3.0", tool: "scheduled_follow" }), row(T - 90 * DAY, "4", "edit", "add")], T - 7 * DAY);
    expect(got.map((u) => [u.tool, u.version, u.started, u.last])).toEqual([["", "0.4.1", T, T + 5], ["scheduled_follow", "0.3.0", T + 9, T + 9]]);
    // MIKAGE が読んだ行と合わせる（起動の行のないものは、最後の記録だけ）
    const all = mergeUses([{ ...use("sato", "", { computer: "PC-01" }), started: null, last: T + 99 }], got);
    expect(all.map((u) => [u.tool, u.version, u.last])).toEqual([["", "0.4.1", T + 99], ["scheduled_follow", "0.3.0", T + 9]]);
  });

  it("絞り込みと CSV", () => {
    const { rows } = summarize([use("sato", "0.4.0.20261224093000"), use("ito", "0.4.0.20261210093000"), use("svc", "0.4.0.20261210093000", { tool: "scheduled_follow", qgis: "", started: null })]);
    expect(pick(rows, "", true, null).map((r) => r.user).sort()).toEqual(["ito", "svc"]);
    expect(pick(rows, "定期照合", false, null).map((r) => r.user)).toEqual(["svc"]);
    expect(pick(rows, "pc- 12-24", false, null).map((r) => r.user)).toEqual(["sato"]);
    expect(pick(rows, "", false, "0.4.0.20261224093000")).toHaveLength(1);
    expect(versionRow(rows.at(-1)!)).toEqual(["sato", "PC-sato", "", "0.4.0.20261224093000", "2026-12-24 18:30:00", "最新", "3.34.4-Prizren", "2026-12-24 12:00:00", "2026-12-24 12:01:00"]);
  });
});
