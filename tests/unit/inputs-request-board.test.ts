// 入力の部品「撮像依頼の有効・無効」（まとめ役のボード）と「撮像依頼の詳細」: 部品の一覧、ドラッグで離すと何になるか・置けない理由
// （MIKAGE の core/dash_inputs/request_board.py と同じ決まり）、カードの絞り込み。
import { describe, expect, it } from "vitest";
import { inputPart } from "../../src/dash/inputs";
import { type BoardCard, cardShown, dayText, dropOf, laneOf, movable, moveOf } from "../../src/dash/request-board";

const card = (id: string, status: string, more: Partial<BoardCard> = {}): BoardCard => ({
  store: "撮像依頼", id, name: `依頼 ${id}`, group: "第2班", status, period: "", priority: "", requester: "sato", asked: "", state: status,
  updated: 1, lane: laneOf(status) ?? "off", end: null, approvedBy: "", approvedAt: null, ...more,
});

describe("部品の一覧", () => {
  it("ボードは撮像依頼の表を読み、選択はカードの一覧を絞る（対象選びの欄なし）。詳細は 1 件ずつ", () => {
    expect(inputPart("request_board")).toMatchObject({ label: "撮像依頼の有効・無効", target: { word: "撮像依頼", kind: "TBL_IMAGING_REQUEST", guesses: ["REQ_ID"], scope: true } });
    expect(inputPart("request_detail")).toMatchObject({ label: "撮像依頼の詳細", target: { kind: "TBL_IMAGING_REQUEST", most: 1, optional: true } });
    expect(inputPart("request_detail")?.target?.scope).toBeUndefined();
  });
});

describe("枠へ動かす決まり", () => {
  it("申請中は承認・差し戻し・却下、有効は停止、停止は再開。同じ枠は何もしない", () => {
    expect(moveOf("申請中", "active")).toEqual({ action: "承認", reason: false });
    expect(moveOf("申請中", "returned")).toEqual({ action: "差し戻し", reason: true });
    expect(moveOf("申請中", "off")).toEqual({ action: "却下", reason: true });
    expect(moveOf("有効", "off")).toEqual({ action: "停止", reason: false });
    expect(moveOf("停止", "active")).toEqual({ action: "再開", reason: false });
    expect(moveOf("有効", "active")).toBeNull();
  });
  it("置けない動きは理由つき（承認済みを申請中・差し戻しへ、差し戻し中・却下済み）", () => {
    expect(moveOf("有効", "draft")).toEqual({ refused: "承認済みは申請中への変更不可（停止する場合は無効へ）" });
    expect(moveOf("有効", "returned")).toEqual({ refused: "承認済みは差し戻し不可（停止する場合は無効へ）" });
    expect(moveOf("差し戻し", "active")).toEqual({ refused: "差し戻し中（申請者の再申請待ち）" });
    expect(moveOf("却下", "active")).toEqual({ refused: "却下済みは変更不可" });
    expect([movable("申請中"), movable("有効"), movable("停止"), movable("差し戻し"), movable("却下")]).toEqual([true, true, true, false, false]);
  });
  it("何枚かを落とす: 動くものと置けないもの、理由を聞くか、離すと何になるか", () => {
    const d = dropOf([card("A", "申請中"), card("B", "有効"), card("C", "停止")], "off");
    expect(d.moving.map((c) => c.id)).toEqual(["A", "B"]);
    expect(d.refused).toEqual([]);
    expect(d.reason).toBe("却下");
    expect(d.word).toBe("離すと却下・停止（2 件）");
    const back = dropOf([card("B", "有効")], "draft");
    expect(back.moving).toEqual([]);
    expect(back.word).toBe("承認済みは申請中への変更不可（停止する場合は無効へ）");
    expect(dropOf([card("A", "申請中")], "active")).toMatchObject({ reason: "", word: "離すと承認" });
  });
});

describe("カードの絞り込み", () => {
  const c = card("R-1", "申請中", { name: "横須賀 定点", group: "第2班-1", requester: "tanaka" });
  it("チーム（下のチームも）・ほかのパネルの選択の ID・言葉", () => {
    expect(cardShown(c, { under: null, scope: null, find: "" })).toBe(true);
    expect(cardShown(c, { under: ["第2班", "第2班-1"], scope: null, find: "" })).toBe(true);
    expect(cardShown(c, { under: ["第3班"], scope: null, find: "" })).toBe(false);
    expect(cardShown(c, { under: null, scope: new Set(["R-2"]), find: "" })).toBe(false);
    expect(cardShown(c, { under: null, scope: new Set(["R-1"]), find: "ｔａｎａｋａ" })).toBe(true);
    expect(cardShown(c, { under: null, scope: null, find: "浦賀" })).toBe(false);
  });
  it("日付は日本時間の月/日", () => {
    expect(dayText(Date.UTC(2026, 11, 16, 16, 0))).toBe("12/17");
    expect(dayText(Date.UTC(2026, 11, 16, 16, 0), true)).toBe("2026/12/17");
    expect(dayText(null)).toBe("");
  });
});
