// 入力「画像の評価」: 評価と可視率の連動（MIKAGE の観測記録の「評価…」と同じ決まり）と、保存する行。
import { describe, expect, it } from "vitest";
import { type Rated, afterSave, fits, pickVisible, pressRating, ratingFor, restore, seen, toSave, unrated, unsaved, visibleFor } from "../../src/dash/inputs/ratings";

const row = (patch: Partial<Rated> = {}): Rated => ({ key: "a", name: "A 港", rating: "", visible: null, reasons: [], note: "", saved: false, draft: false, ...patch });

describe("評価と可視率", () => {
  it("合う組は 可 100%・一部 10〜90%・不可 0〜90%（— はどれとも合わない）", () => {
    const steps = [0, 10, 50, 90, 100];
    expect(steps.filter((v) => fits("可", v))).toEqual([100]);
    expect(steps.filter((v) => fits("一部", v))).toEqual([10, 50, 90]);
    expect(steps.filter((v) => fits("不可", v))).toEqual([0, 10, 50, 90]);
    expect(["可", "一部", "不可"].map((r) => fits(r, null))).toEqual([false, false, false]);
  });
  it("評価を選ぶと可視率が、可視率を選ぶと評価が付いてくる（合っていればそのまま）", () => {
    expect([visibleFor("可", 50), visibleFor("不可", null), visibleFor("不可", 100), visibleFor("一部", 100), visibleFor("一部", 30), visibleFor("", 30)]).toEqual([100, 0, 0, null, 30, 30]);
    expect([ratingFor(50, "可"), ratingFor(100, ""), ratingFor(0, "一部"), ratingFor(50, "不可"), ratingFor(null, "可")]).toEqual(["一部", "可", "不可", "不可", "可"]);
  });
  it("評価を押す: もう一度押すと外れる。案は 1 度目で確かめ、外さない", () => {
    expect(pressRating(row(), "可")).toMatchObject({ rating: "可", visible: 100 });
    expect(pressRating(row({ rating: "可", visible: 100 }), "可")).toMatchObject({ rating: "", visible: 100 });
    expect(pressRating(row({ rating: "一部", visible: 60, draft: true }), "一部")).toMatchObject({ rating: "一部", visible: 60, draft: false });
    expect(pressRating(row({ rating: "一部", visible: 60, draft: true }), "不可")).toMatchObject({ rating: "不可", visible: 60, draft: false });
  });
  it("可視率だけ選んでも評価が付く", () => {
    expect(pickVisible(row(), 40)).toMatchObject({ rating: "一部", visible: 40 });
    expect(pickVisible(row({ rating: "一部", visible: 60, draft: true }), 100)).toMatchObject({ rating: "可", visible: 100, draft: false });
  });
});

describe("保存する行", () => {
  const before = [row({ key: "a" }), row({ key: "b", rating: "可", visible: 100, saved: true }), row({ key: "c", rating: "一部", visible: 50, draft: true }), row({ key: "d", rating: "可", visible: 100, saved: true })];
  it("案はそのままでも保存する。保存済みで評価を外した行は消す。変えていない保存済みは数えない", () => {
    const now = [before[0], { ...before[1], rating: "" }, before[2], before[3]];
    expect(toSave(now, before).map((r) => r.key)).toEqual(["b", "c"]);
    // 案を押して確かめただけでも保存する
    expect(toSave([before[0], before[1], pressRating(before[2], "一部"), before[3]], before).map((r) => r.key)).toEqual(["c"]);
  });
  it("理由・メモだけの行は保存されないので知らせ、保存のあとも打ったものを残す", () => {
    const typed = [row({ key: "a", reasons: ["雲"], note: "あとで" }), { ...before[1], note: "直し" }];
    expect(unrated(typed).map((r) => r.key)).toEqual(["a"]);
    expect(toSave(typed, before).map((r) => r.key)).toEqual(["b"]);
    expect(afterSave([before[0], before[1]], typed)[0]).toMatchObject({ reasons: ["雲"], note: "あとで" });
  });
  it("書けなかった行があれば、その行の直した値を残す（書けた行は保存した値）", () => {
    const rows = [row({ key: "a", rating: "可", visible: 100, draft: true }), { ...before[1], rating: "不可", visible: 0 }];
    const saved = [row({ key: "a", rating: "可", visible: 100, saved: true }), before[1]];
    expect(afterSave(saved, rows, false)).toEqual([saved[0], { ...before[1], rating: "不可", visible: 0 }]);
  });
  it("書きかけの行（案を確かめただけの行も）を、開き直した行に戻す", () => {
    const now = [before[0], { ...before[1], note: "直し" }, pressRating(before[2], "一部"), before[3]];
    const kept = unsaved(now, before);
    expect(kept.map((r) => r.key)).toEqual(["b", "c"]);
    // 開き直すまでに、ほかの人が d を保存し直した・地名 a が一覧から消えた
    const again = [before[1], before[2], { ...before[3], note: "ほかの人" }];
    expect(restore(again, kept)).toEqual([now[1], now[2], again[2]]);
    expect(unsaved(before, before)).toEqual([]);
  });
  it("基準外の地名は「基準外も表示」を押すまで隠す。評価・書きかけのある行は隠さない", () => {
    const other = row({ outside: true });
    expect([seen(row(), row()), seen(other, other)]).toEqual([true, false]);
    expect([seen({ ...other, rating: "可" }, other), seen({ ...other, note: "雲" }, other)]).toEqual([true, true]);
  });
});
