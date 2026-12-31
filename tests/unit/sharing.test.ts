// ダッシュボードのチームでの共有の決まり（src/dash/sharing.ts）: 相手の足し方・一覧の札・相手の説明・選べる相手。
import { describe, expect, it } from "vitest";
import type { TeamBook } from "../../src/dash/places";
import { type Member, canSave, memberNote, offersOf, sharedWithMe, sharedWords, withMember } from "../../src/dash/sharing";

const team = (name: string, members: string[] = [], parent = "", active = true) => ({ name, members, order: null, active, note: "", parent, portal: "" });
const BOOK: TeamBook = {
  teams: [team("海上部", ["sato"]), team("海上1課", ["tanaka", "ito"], "海上部"), team("航空班", ["yamada"]), team("旧体制", ["old"], "", false)],
  users: [{ user: "yamada", team: "航空班", recorder: "山田" }, { user: "CORP\\suzuki", team: "", recorder: "" }],
};
const SEA: Member = { kind: "team", name: "海上部", role: "edit" };
const YAMADA: Member = { kind: "user", name: "yamada", role: "view" };

describe("共有の相手", () => {
  it("足す・もういる相手はできることだけ変える（チームと人は別、大文字・小文字は同じ）", () => {
    expect(withMember([SEA], YAMADA)).toEqual([SEA, YAMADA]);
    expect(withMember([SEA, YAMADA], { ...YAMADA, name: "Yamada", role: "edit" })).toEqual([SEA, { ...YAMADA, role: "edit" }]);
    expect(withMember([YAMADA], { ...YAMADA, kind: "team" })).toHaveLength(2);
    expect(["", "海上部 と共有", "海上部 ほか 1 と共有"]).toEqual([sharedWords([]), sharedWords([SEA]), sharedWords([SEA, YAMADA])]);
  });

  it("できること: 編集は作成者と「編集できる」、「共有された」は作成者を除く", () => {
    expect((["owner", "edit", "view", ""] as const).map((role) => [canSave({ role }), sharedWithMe({ role })])).toEqual([[true, false], [true, true], [false, true], [false, false]]);
  });

  it("相手の説明: 下のチームも含むか・今はないか・人のチーム", () => {
    const note = (kind: "team" | "user", name: string, book: TeamBook | null = BOOK) => memberNote({ kind, name }, book);
    expect([note("team", "海上部"), note("team", " 航空班")]).toEqual(["チーム・下のチームも含む", "チーム"]);
    expect(note("team", "陸上班")).toContain("現在はなし");
    expect(note("team", "旧体制")).toContain("使用停止");
    expect([note("user", "YAMADA"), note("user", "ito"), note("user", "nobody"), note("user", "ito", null), note("team", "陸上班", null)]).toEqual(["航空班", "海上1課", "", "", "チーム"]);
  });
});

describe("選べる相手", () => {
  const names = (q: string, taken: Member[] = [], kinds?: Member["kind"][]) => offersOf(q, BOOK, taken, kinds).map((o) => `${o.kind}:${o.name}`);

  it("使用中のチーム → 人の順。もういる相手は出さない", () => {
    expect(names("")).toEqual(["team:海上部", "team:海上1課", "team:航空班", "user:CORP\\suzuki", "user:ito", "user:old", "user:sato", "user:tanaka", "user:yamada"]);
    expect(names("海上", [SEA])).toEqual(["team:海上1課", "user:海上"]);
    expect(names("YAMADA")).toEqual(["user:yamada"]);
    expect(names("yamada", [YAMADA])).toEqual([]);
    expect(names("", [], ["user"]).some((x) => x.startsWith("team"))).toBe(false);
  });

  it("記録者名でも探せる。表にないユーザー名は最後に「人」として", () => {
    expect(offersOf("山田", BOOK, [])[0]).toEqual({ kind: "user", name: "yamada", note: "山田・航空班" });
    expect(names("new.person")).toEqual(["user:new.person"]);
    expect(names("航空班")).toEqual(["team:航空班"]);
    // 作成者を選ぶとき（人だけ）は、チームの名前もユーザー名として
    expect(names("航空班", [], ["user"])).toEqual(["user:航空班"]);
    expect(offersOf(" boss ", null, []).map((o) => o.name)).toEqual(["boss"]);
    expect(offersOf(" ", null, [])).toEqual([]);
  });
});
