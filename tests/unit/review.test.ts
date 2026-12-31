// ダッシュボードの「承認してから公開」の決まり（src/dash/review.ts）: 確認用の ID・できること・公開中との違い・自動の点検・新しい版。
import { describe, expect, it } from "vitest";
import { type DashItem, type Panel, newLayout } from "../../src/dash/model";
import { backToPublished, canOf, changeRows, checksOf, draftIdOf, homeId, isAsked, newDraft, newerThan, panelMarks, viaDraft } from "../../src/dash/review";
import { publishNotices } from "../../src/dash/notices";

const panel = (id: string, title: string, more: Partial<Panel> = {}): Panel =>
  ({ id, kind: "number", title, x: 0, y: 0, w: 4, h: 3, lang: "sql", text: "SELECT 1 AS n", chart: null, map: [], number: null, ...more }) as unknown as Panel;
const item = (more: Partial<DashItem> = {}): DashItem =>
  ({ id: "DB-0123ABCD", title: "港", description: "", owner: "suzuki", shared: true, revision: 4, updated: 1, mine: true, role: "owner", members: [], publishing: "review", layout: newLayout(), ...more });
const asked = (by: string) => ({ state: "asked" as const, by, at: 10, note: "", returnedBy: "", returnedAt: null });
const version = (panels: Panel[], more = {}) => ({ title: "港", description: "", shared: true, layout: { ...newLayout(), panels }, ...more });

describe("確認用と公開中", () => {
  it("確認用の ID は MIKAGE と同じ決まり。お気に入りなどは公開中の ID で", () => {
    expect(draftIdOf("DB-0123ABCD")).toBe("DR-0123ABCD");
    expect(draftIdOf("mine")).toBe("");
    expect(homeId({ id: "DR-0123ABCD", draftOf: "DB-0123ABCD" })).toBe("DB-0123ABCD");
    expect(homeId({ id: "DB-0123ABCD" })).toBe("DB-0123ABCD");
  });

  it("編集を始めると確認用になり、保存せずにやめると公開中に戻る", () => {
    const it0 = item();
    expect([viaDraft(it0), viaDraft(item({ publishing: "" })), viaDraft(newDraft(it0))]).toEqual([true, false, false]);
    expect(newDraft(it0)).toMatchObject({ id: "DR-0123ABCD", draftOf: "DB-0123ABCD", published: 4, revision: 0, asked: null, layout: it0.layout });
    expect(backToPublished(newDraft(it0))).toEqual(it0);
  });

  it("申請した人は承認できない。承認なしの公開は作成者だけ、見るだけの人は何もできない", () => {
    const draft = (more: Partial<DashItem> = {}) => item({ id: "DR-0123ABCD", draftOf: "DB-0123ABCD", revision: 1, role: "edit", ...more });
    expect(canOf(draft(), "yamada")).toEqual({ ask: true, unask: false, approve: false, alone: false });
    expect(canOf(draft({ asked: asked("yamada") }), "YAMADA")).toEqual({ ask: false, unask: true, approve: false, alone: false });
    expect(canOf(draft({ asked: asked("yamada"), role: "owner" }), "suzuki")).toEqual({ ask: false, unask: true, approve: true, alone: true });
    expect(canOf(draft({ asked: { ...asked("yamada"), state: "returned" } }), "yamada")).toEqual({ ask: true, unask: false, approve: false, alone: false });
    const none = { ask: false, unask: false, approve: false, alone: false };
    expect(canOf(draft({ role: "view", asked: asked("yamada") }), "sato")).toEqual(none);
    // まだ保存していない確認用・公開中
    expect(canOf(draft({ revision: 0, role: "owner" }), "suzuki")).toEqual(none);
    expect(canOf(item(), "suzuki")).toEqual(none);
  });
});

describe("公開中との違い", () => {
  it("パネルごとに 1 行。位置だけのものはまとめ、印は付けない", () => {
    const before = version([panel("a", "件数"), panel("b", "消す"), panel("c", "動かす", { y: 3 }), panel("d", "これも", { y: 6 })]);
    const after = version([panel("a", "数", { text: "SELECT 2 AS n" }), panel("c", "動かす", { x: 4 }), panel("d", "これも", { x: 8 }), panel("e", "足した")], { title: "港の週" });
    const rows = changeRows(before, after);
    expect(rows.map((r) => `${r.mark} ${r.text} ${r.panel ?? ""}`.trim())).toEqual([
      "changed 数値「数」の題・問い a", "added 数値「足した」 e", "removed 数値「消す」", "moved パネル 2 枚の位置・大きさ", "changed 題名を「港」から「港の週」に変更",
    ]);
    expect([...panelMarks(rows)]).toEqual([["a", "changed"], ["e", "added"]]);
    expect(changeRows(before, before)).toEqual([]);
  });
});

describe("自動の点検", () => {
  const panels = [panel("a", "件数"), panel("b", "表")];
  const done = (rows: unknown[] = [[1]]) => ({ state: "done" as const, answer: { rows } });
  it("読めないもの・データのないもの・式の誤りを言う。読んでいる間は null", () => {
    expect(checksOf(panels, { a: done(), b: { state: "running" } })).toBeNull();
    expect(checksOf(panels, { a: done(), b: done() })).toEqual([{ ok: true, text: "2 枚のパネルをすべて読み込み" }, { ok: true, text: "すべてのパネルにデータあり" }]);
    expect(checksOf(panels, { a: { state: "error", error: "該当する列なし: X" }, b: { ...done([]), scriptError: "x is not defined" } })).toEqual([
      { ok: false, text: "数値「件数」の読み込みに失敗: 該当する列なし: X", panel: "a" }, { ok: false, text: "数値「表」にデータなし", panel: "b" }, { ok: false, text: "数値「表」の式に誤り: x is not defined", panel: "b" },
    ]);
    expect(checksOf(panels, { a: { state: "many" } })![0].text).toContain("未読み込み");
    // データを読めないときは、それを 1 度だけ（使うパネルの数だけ並べない）
    expect(checksOf(panels, { a: { state: "error" }, b: { state: "error" } }, { 観測: { state: "error", error: "権限なし" } })).toEqual([{ ok: false, text: "データ「観測」の読み込みに失敗: 権限なし" }]);
    expect(checksOf([], {})).toEqual([{ ok: true, text: "データを読み込むパネルなし" }]);
  });
});

describe("新しい版に気付く", () => {
  it("版が進んだ・確認用がなくなった・削除された", () => {
    expect(newerThan(item(), { revision: 4 })).toBe("");
    expect(newerThan(item(), { revision: 5 })).toBe("newer");
    expect(newerThan(item(), { gone: true })).toBe("gone");
    const draft = item({ id: "DR-0123ABCD", draftOf: "DB-0123ABCD", revision: 2 });
    expect(newerThan(draft, { revision: 0 })).toBe("gone");
    // まだ保存していない確認用: ほかの人が先に保存した
    expect([newerThan({ ...draft, revision: 0 }, { revision: 0 }), newerThan({ ...draft, revision: 0 }, { revision: 1 })]).toEqual(["", "newer"]);
  });

  it("部品「通知の流れ」に、申請と差し戻しを出す", () => {
    const d = { id: "DR-0123ABCD", revision: 1, updated: 1, updatedBy: "yamada" };
    const list = [{ title: "港", draft: { ...d, asked: { ...asked("yamada"), at: 100, note: "見てください" } } }, { title: "空港", draft: { ...d, asked: { ...asked("yamada"), state: "returned" as const, note: "単位", returnedBy: "suzuki", returnedAt: 200 } } },
      { title: "確認用だけ", draft: { ...d, asked: null } }, { title: "なし" }];
    expect(publishNotices(list, 50).map((n) => [n.kind, n.at, n.title, n.sub, n.draft])).toEqual([
      ["publish", 100, "yamada が公開を申請", "「港」・見てください", "DR-0123ABCD"], ["publish", 200, "suzuki が差し戻し", "「空港」・単位", "DR-0123ABCD"],
    ]);
    expect(publishNotices(list, 150)).toHaveLength(1);
    expect(list.map(isAsked)).toEqual([true, false, false, false]);
  });
});
