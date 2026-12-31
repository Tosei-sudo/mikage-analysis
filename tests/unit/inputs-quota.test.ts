// 入力の部品「年間撮像上限」（チームの配分）: 部品の一覧、帯の割合、ドラッグで移せるか・断る言葉、移す枚数の確かめと移した後、
// 配分の設定の確かめ（MIKAGE の core/request/quota.py の plan_move・plan_set と同じ言葉）、年・記録の日時の言葉。
import { describe, expect, it } from "vitest";
import { inputPart } from "../../src/dash/inputs";
import {
  type QuotaRow, afterMove, barOf, capacityOf, dropWord, firstScenes, logTime, movableFrom, paceWord, scenesProblem, shareChanges, shareDraft, yearWord,
} from "../../src/dash/quota";
import { msAt } from "../../src/core/zone";

const quota = (more: Partial<QuotaRow> = {}): QuotaRow => ({
  sensor: "SAR-Y", mode: "スポットライト", label: "SAR-Y（スポットライト）", limit: 400, period: "2026/4/1〜2027/3/31", first: "2026-04-01", last: "2027-03-31",
  initial: 0, used: 276, pending: 5, uncounted: 0, consumed: 276, remaining: 119, pace: 0.975, ahead: false, paceText: "", note: "", shots: 4, shared: true,
  pools: [
    { team: "第1班", word: "第1班の配分", share: 150, used: 140, pending: 5, remaining: 5 },
    { team: "第2班", word: "第2班の配分", share: 150, used: 126, pending: 0, remaining: 24 },
    { team: "", word: "未配分", share: 100, used: 10, pending: 0, remaining: 90 },
  ],
  teams: [
    { team: "第1班", depth: 0, share: 150, ownUsed: 140, ownPending: 0, pool: "第1班", used: 140, pending: 5, remaining: 5 },
    { team: "第1班の1", depth: 1, share: null, ownUsed: 0, ownPending: 5, pool: "第1班" },
    { team: "第2班", depth: 0, share: 150, ownUsed: 126, ownPending: 0, pool: "第2班", used: 126, pending: 0, remaining: 24 },
  ],
  ...more,
});

describe("部品の一覧", () => {
  it("年間撮像上限は対象なし（部品が自分で一覧を出す）", () => {
    expect(inputPart("quota")).toMatchObject({ label: "年間撮像上限", target: null });
  });
});

describe("帯とペース", () => {
  it("撮像済み・見込みの割合（合わせて 100% まで。超えたら印）", () => {
    expect(barOf(100, 50, 400)).toEqual({ used: 25, pending: 12.5, over: false });
    expect(barOf(380, 40, 400)).toEqual({ used: 95, pending: 5, over: true });
    expect(barOf(5, 0, 0)).toEqual({ used: 0, pending: 0, over: true });
    expect(barOf(0, 0, null)).toEqual({ used: 0, pending: 0, over: false });
    expect(paceWord(1.183)).toBe("118%");
    expect(paceWord(null)).toBe("");
  });
  it("年の言葉（今年は数えた日の時点）", () => {
    expect(yearWord(0, "2026-12-19")).toBe("今年（12/19 時点）");
    expect(yearWord(-1)).toBe("昨年");
    expect(yearWord(1, "2027-12-19")).toBe("来年（12/19 時点）");
  });
});

describe("ドラッグで配分を移す", () => {
  it("配分があって残りのあるチーム（未配分も）からだけ始められる", () => {
    const q = quota();
    expect([movableFrom(q, "第1班"), movableFrom(q, "第2班"), movableFrom(q, ""), movableFrom(q, "第1班の1")]).toEqual([true, true, true, false]);
    const gone = quota({ pools: [{ team: "第1班", word: "", share: 150, used: 150, pending: 0, remaining: 0 }] });
    expect(movableFrom(gone, "第1班")).toBe(false);
    expect(movableFrom(quota({ limit: null }), "第1班")).toBe(false);
  });
  it("落とすと何になるか: 配分のあるチームへ移す・配分のないチームには作る・同じチームは断る", () => {
    const q = quota();
    expect(dropWord(q, "第2班", "第1班")).toEqual({ ok: true, word: "第1班へ移動" });
    expect(dropWord(q, "第2班", "")).toEqual({ ok: true, word: "未配分へ移動" });
    expect(dropWord(q, "", "第1班の1")).toEqual({ ok: true, word: "第1班の1に配分を作成" });
    expect(dropWord(q, "第2班", "第2班")).toEqual({ ok: false, word: "移動先は別のチームを指定" });
    expect(dropWord(q, "第1班の1", "第2班")).toEqual({ ok: false, word: "「第1班の1」に配分なし" });
  });
  it("移す枚数は 1 以上の整数で、移す元の残りまで。移した後の残り", () => {
    const q = quota();
    expect(firstScenes(q, "第2班")).toBe(10);
    expect(firstScenes(q, "第1班")).toBe(5);
    expect(scenesProblem(q, "第2班", "第1班", "10")).toBe("");
    expect(scenesProblem(q, "第2班", "第1班", "0")).toBe("移動する枚数は 1 以上の整数");
    expect(scenesProblem(q, "第2班", "第1班", "2.5")).toBe("移動する枚数は 1 以上の整数");
    expect(scenesProblem(q, "第2班", "第1班", "25")).toBe("移動できるのは「第2班」の残り 24 枚まで");
    expect(afterMove(q, "第2班", "第1班", 10)).toEqual({ from: 14, to: 15, toBefore: 5 });
    expect(afterMove(q, "", "第1班の1", 20)).toEqual({ from: 70, to: 20, toBefore: 0 });
  });
});

describe("配分を設定", () => {
  it("欄の初めの値・変わったチームだけ送る・空は配分をなくす", () => {
    const q = quota();
    const draft = shareDraft(q);
    expect(draft).toEqual({ "第1班": "150", "第1班の1": "", "第2班": "150" });
    expect(capacityOf(q)).toBe(400);
    expect(shareChanges(q, { ...draft, "第1班の1": "30", "第2班": "" })).toEqual({ changes: { "第1班の1": 30, "第2班": null }, total: 180, problem: "" });
    expect(shareChanges(q, draft)).toEqual({ changes: {}, total: 300, problem: "" });
  });
  it("0 以上の整数・合計は上限 − 当初の消費枚数まで", () => {
    const q = quota({ initial: 50 });
    expect(shareChanges(q, { "第1班": "-1", "第2班": "150" }).problem).toBe("「第1班」の配分は 0 以上の整数（空でなし）");
    expect(shareChanges(q, { "第1班": "200", "第2班": "160" }).problem).toBe("配分の合計 360 枚が配分できる 350 枚（上限 400 枚・当初 50 枚）を超える");
  });
});

describe("配分の記録", () => {
  it("日時は月/日 時:分（年が違えば年も）", () => {
    const now = msAt(2026, 12, 19, 12, 0);
    expect(logTime(msAt(2026, 12, 18, 15, 2), now)).toBe("12/18 15:02");
    expect(logTime(msAt(2025, 12, 1, 9, 30), now)).toBe("2025/12/01 09:30");
    expect(logTime(null, now)).toBe("");
  });
});
