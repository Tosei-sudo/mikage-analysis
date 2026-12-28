// 新着画像の画面の決まり: 更新で入った画像はいちばん下に、条件から外れた画像は消える、絞り込み、条件の説明、
// 判読済み・画像の評価・判読の履歴。
import { describe, expect, it } from "vitest";
import {
  NO_FILTERS, areaText, clock, conditionsProblem, conditionsText, dateOk, daysAgo, defaultConditions, doneText, fold, historyByDay, intervalText, joinWhen,
  lineRating, matches, mergeCards, nextAt, pageTitle, ratingOf, ratingTone, splitWhen, timeText, undone,
  type Card, type CatalogEntry, type Details, type Head, type Review,
} from "../../src/feed/model";
import { setZone } from "../../src/core/zone";

function head(key: string, extra: Partial<Head> = {}): Head {
  return {
    key, id: key.toUpperCase(), catalog: "衛星画像", acquired: 0, registered: null, sensor: "S1", rows: [], footprint: null,
    files: true, thumb: false, details: true, markable: true, done: null, review: null, records: 0, ...extra,
  };
}
const card = (key: string, extra: Partial<Card> = {}): Card => ({ ...head(key), arrived: null, ...extra });
const CATALOGS: CatalogEntry[] = [{ label: "衛星画像", kind: "catalog", roles: {}, keyword: [], files: true, withoutFiles: false }];

describe("更新で重ねる", () => {
  it("はじめは答えの順（古いものが上）、新着の印なし", () => {
    const { cards, arrived } = mergeCards([], [head("a"), head("b")], 1000, true);
    expect(cards.map((c) => [c.key, c.arrived])).toEqual([["a", null], ["b", null]]);
    expect(arrived).toEqual([]);
  });
  it("残った画像は今の順のまま、外れた画像は消え、入った画像はいちばん下に入った時刻つき", () => {
    const before = [card("a"), card("b"), card("c", { arrived: 500 })];
    // 答えは撮像日時の順: 遅れて登録された古い画像 x も、いちばん下に入る
    const { cards, arrived } = mergeCards(before, [head("x"), head("b", { done: 1000 }), head("c"), head("d")], 2000, false);
    expect(cards.map((c) => [c.key, c.arrived])).toEqual([["b", null], ["c", 500], ["x", 2000], ["d", 2000]]);
    // 判読済み・評価は MIKAGE の答え（DB）のとおり
    expect(cards[0].done).toBe(1000);
    expect(arrived.map((c) => c.key)).toEqual(["x", "d"]);
  });
  it("条件を変えたら並べ直す（新着の印は付けない）", () => {
    const { cards } = mergeCards([card("a")], [head("b"), head("a")], 3000, true);
    expect(cards.map((c) => [c.key, c.arrived])).toEqual([["b", null], ["a", null]]);
  });
});

describe("絞り込み", () => {
  const d: Details = { key: "a", sections: [{ heading: "施設（1 件）", lines: [{ text: "横須賀本港（Yokosuka Port）", color: null }] }], pending: false };
  it("未判読のみ: この画面で判読済みにしたカードは切り替えるまで残る。判読済みにできないカードは残す", () => {
    const f = { ...NO_FILTERS, undoneOnly: true };
    expect(matches(card("a", { done: 5 }), f, undefined, new Set())).toBe(false);
    expect(matches(card("a", { done: 0 }), f, undefined, new Set())).toBe(false);
    expect(matches(card("a", { done: 5 }), f, undefined, new Set(["a"]))).toBe(true);
    expect(matches(card("a"), f, undefined, new Set())).toBe(true);
    expect(matches(card("a", { markable: false }), f, undefined, new Set())).toBe(true);
    expect([undone(card("a")), undone(card("a", { done: 0 })), undone(card("a", { markable: false }))]).toEqual([true, false, false]);
  });
  it("観測記録: まだない・ある", () => {
    expect(matches(card("a", { records: 2 }), { ...NO_FILTERS, records: "none" }, undefined, new Set())).toBe(false);
    expect(matches(card("a", { records: 0 }), { ...NO_FILTERS, records: "none" }, undefined, new Set())).toBe(true);
    expect(matches(card("a", { records: 2 }), { ...NO_FILTERS, records: "some" }, undefined, new Set())).toBe(true);
    expect(matches(card("a", { records: null }), { ...NO_FILTERS, records: "some" }, undefined, new Set())).toBe(false);
  });
  it("センサー", () => {
    expect(matches(card("a", { sensor: "S2" }), { ...NO_FILTERS, sensor: "S1" }, undefined, new Set())).toBe(false);
  });
  it("写っている地物: 読んだカードだけで決め、まだなら調べ中。全角・カタカナも同じに比べる", () => {
    const f = { ...NO_FILTERS, feature: "ﾖｺｽｶ" };
    expect(matches(card("a"), { ...NO_FILTERS, feature: "横須賀" }, d, new Set())).toBe(true);
    expect(matches(card("a"), { ...NO_FILTERS, feature: "yokosuka" }, d, new Set())).toBe(true);
    expect(matches(card("a"), { ...NO_FILTERS, feature: "長浦" }, d, new Set())).toBe(false);
    expect(matches(card("a"), f, undefined, new Set())).toBeUndefined();
    expect(matches(card("a", { details: false }), f, undefined, new Set())).toBe(false);
    expect(fold("ヨコスカ ＡＢＣ")).toBe("よこすか abc");
  });
});

describe("条件", () => {
  it("はじめの条件は直近 7 日・範囲なし", () => {
    expect(defaultConditions("衛星画像")).toEqual({ catalog: "衛星画像", area: { kind: "none" }, acquired: { kind: "days", days: 7 }, registered: { kind: "none" }, sensors: [], keyword: "" });
  });
  it("短い説明", () => {
    const c = { ...defaultConditions(""), area: { kind: "region" as const, id: "NA-1", name: "横須賀港" }, sensors: ["S1", "S2"], maxAngle: 20, keyword: "臨時" };
    expect(conditionsText(c, CATALOGS)).toBe("衛星画像・共有の関心地域「横須賀港」・撮像 直近 7 日・S1、S2・角度 20° まで・「臨時」");
    expect(conditionsText({ ...defaultConditions("x"), acquired: { kind: "dates", from: "2026-12-01", to: "" } }, CATALOGS)).toBe("x・範囲なし・撮像 2026-12-01〜…");
    // MIKAGE の持つ範囲は種類の呼び方（設定ファイルのもの）と名前で。レイヤーは選択した地物だけかも。
    const labels = { saved: "保存した範囲", region: "共有の関心地域", interest: "私の関心", list: "管理番号リスト", layer: "レイヤー" };
    expect(areaText({ kind: "interest", id: "p1", name: "岸壁" }, labels)).toBe("私の関心「岸壁」");
    expect(areaText({ kind: "layer", id: "l1", name: "港の点", selectedOnly: true }, labels)).toBe("レイヤー「港の点」（選択した地物）");
    expect(areaText({ kind: "list", id: "x" })).toBe("管理番号リスト「x」");
    expect(conditionsProblem({ ...defaultConditions("x"), area: { kind: "saved", id: "" } })).toBe("範囲を選択");
    expect(conditionsProblem({ ...defaultConditions("x"), area: { kind: "saved", id: "a" } })).toBe("");
  });
  it("おかしい条件は理由", () => {
    expect(conditionsProblem(defaultConditions("x"))).toBe("");
    expect(conditionsProblem({ ...defaultConditions("x"), acquired: { kind: "days", days: 0 } })).toBe("撮像日時の日数は 1 以上で入力");
    expect(conditionsProblem({ ...defaultConditions("x"), acquired: { kind: "dates", from: "12/1", to: "" } })).toContain("形式");
    expect(conditionsProblem({ ...defaultConditions("x"), area: { kind: "drawn", rings: [] } })).toContain("描く");
    expect(conditionsProblem({ ...defaultConditions("x"), azimuthFrom: 90 })).toBe("方位角は始めと終わりの両方を入力");
    expect(conditionsProblem({ ...defaultConditions("x"), azimuthFrom: 350, azimuthTo: 10 })).toBe("");
    expect(dateOk("2026-12-01 10:00")).toBe(true);
    expect(dateOk("2026-12-01T10:00")).toBe(true);
    expect(dateOk("2026/12/01")).toBe(false);
    expect(conditionsProblem({ ...defaultConditions("x"), acquired: { kind: "dates", from: "", to: "" } })).toBe("撮像日時の始めか終わりの日付を入力");
  });
  it("日時の欄: 日付（カレンダー）と時刻（空なら終日）に分け、つなぎ直す", () => {
    expect(splitWhen("2026-12-01 10:30")).toEqual({ day: "2026-12-01", time: "10:30" });
    expect(splitWhen("2026-12-01T10:30:15")).toEqual({ day: "2026-12-01", time: "10:30:15" });
    // 前に保存した日付だけの条件は、時刻の欄が空（終日）
    expect(splitWhen("2026-12-01")).toEqual({ day: "2026-12-01", time: "" });
    expect(splitWhen("")).toEqual({ day: "", time: "" });
    expect(splitWhen("12/1")).toEqual({ day: "", time: "" });
    expect(joinWhen("2026-12-01", "10:30")).toBe("2026-12-01 10:30");
    expect(joinWhen("2026-12-01", "")).toBe("2026-12-01");
    // 時刻だけでは端にならない
    expect(joinWhen("", "10:30")).toBe("");
    for (const t of ["2026-12-01 10:30", "2026-12-01"]) expect(dateOk(joinWhen(splitWhen(t).day, splitWhen(t).time))).toBe(true);
  });
  it("直近 n 日から日時へ: 始めは今の n 日前（MIKAGE の「時刻の表示」で）", () => {
    const now = Date.UTC(2026, 11, 17, 19, 26, 40);
    setZone("jst");
    expect(daysAgo(7, now)).toBe("2026-12-11 04:26");
    setZone("utc");
    expect(daysAgo(7, now)).toBe("2026-12-10 19:26");
    expect(daysAgo(0.5, now)).toBe("2026-12-17 07:26");
    setZone("jst");
  });
});

describe("時刻と題", () => {
  it("次の更新・間隔の名前・タブの題", () => {
    expect(nextAt(1000, 5)).toBe(301000);
    expect(nextAt(1000, 0)).toBeNull();
    expect(nextAt(null, 5)).toBeNull();
    expect(intervalText(10)).toBe("10 分ごと");
    expect(intervalText(0)).toBe("停止");
    expect(pageTitle(3)).toBe("（3）新着画像 - MIKAGE");
    expect(pageTitle(0)).toBe("新着画像 - MIKAGE");
    expect(clock(Date.UTC(2026, 11, 12, 0, 5))).toBe("09:05");
  });

  it("カードの撮像日時は秒まで（MIKAGE の画像カタログと同じ）、ほかは分まで", () => {
    const t = Date.UTC(2026, 11, 15, 0, 5, 7);
    expect(timeText(t, true)).toBe("2026-12-15 09:05:07");
    expect(timeText(t)).toBe("2026-12-15 09:05");
    expect(timeText(null, true)).toBe("");
  });

  it("MIKAGE の「時刻の表示」が UTC なら UTC で、後ろに UTC", () => {
    const t = Date.UTC(2026, 11, 15, 0, 5, 7);
    setZone("utc");
    try {
      expect(timeText(t, true)).toBe("2026-12-15 00:05:07 UTC");
      expect(timeText(t)).toBe("2026-12-15 00:05 UTC");
      expect(clock(t)).toBe("00:05 UTC");
    } finally {
      setZone("jst");
    }
  });
});

describe("判読済みと画像の評価", () => {
  it("判読済みの印の時刻（月/日 時:分、UTC は印つき。時刻のない行は空）", () => {
    const t = Date.UTC(2026, 11, 17, 20, 10);
    expect(doneText(t)).toBe("12/18 05:10");
    setZone("utc");
    expect(doneText(t)).toBe("12/17 20:10 UTC");
    setZone("jst");
    expect(doneText(0)).toBe("");
    expect(doneText(null)).toBe("");
  });
  it("評価の色は画像カタログの「評価」の列と同じ。共有の関心地域の行はその地域の評価", () => {
    expect([ratingTone("可"), ratingTone("一部"), ratingTone("不可"), ratingTone("")]).toEqual(["good", "part", "bad", ""]);
    expect([ratingOf("不可（可視率 20%・雲）"), ratingOf("一部（不可 1/3）"), ratingOf("可"), ratingOf("ほか")]).toEqual(["不可", "一部", "可", ""]);
    const review: Review = { text: "一部（不可 1/2）", rating: "一部", lines: [], whole: "", areas: { "NA-1": "不可（可視率 20%）", "名前:長浦": "可" } };
    expect(lineRating({ text: "横須賀港（港湾）", color: null, key: "NA-1" }, review)).toBe("不可（可視率 20%）");
    expect(lineRating({ text: "長浦", color: "#dc2626", key: "名前:長浦" }, review)).toBe("可");
    // 鍵のない行（個人の関心地域・写っている地物のレイヤー）・評価のない地域・評価なし
    expect(lineRating({ text: "本港", color: null }, review)).toBe("");
    expect(lineRating({ text: "館山", color: null, key: "NA-9" }, review)).toBe("");
    expect(lineRating({ text: "横須賀港", color: null, key: "NA-1" }, null)).toBe("");
  });
  it("判読の履歴は日ごと（選んだ時刻の日）、新しいものが先", () => {
    const at = (d: number, h: number) => Date.UTC(2026, 11, d, h);
    const item = (id: string, t: number | null) => ({ imageId: id, at: t, catalog: "", sensor: "", imageTime: null });
    // 12/17 16:00 UTC は日本時間で 12/18 01:00
    const groups = historyByDay([item("A", at(17, 1)), item("B", at(17, 16)), item("C", at(17, 3)), item("D", null)]);
    expect(groups.map((g) => [g.day, g.items.map((x) => x.imageId)])).toEqual([["2026-12-18", ["B"]], ["2026-12-17", ["C", "A"]], ["日時なし", ["D"]]]);
    setZone("utc");
    expect(historyByDay([item("A", at(17, 1)), item("B", at(17, 16))]).map((g) => g.day)).toEqual(["2026-12-17"]);
    setZone("jst");
  });
});
