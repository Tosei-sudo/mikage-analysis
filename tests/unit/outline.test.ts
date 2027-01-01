// 「外形の入力」の計算: 点から大きさ・四角、画面の位置、はじめの広さ、並び、前回の外形。
import { describe, expect, it } from "vitest";
import type { Rec } from "../../src/outline/api";
import * as m from "../../src/outline/model";

const rec = (id: string, more: Partial<Rec> = {}): Rec => ({
  id, objectId: `o-${id}`, name: id, kind: "船舶 > 貨物船", activity: "", note: "", satellite: "", updatedAt: 1, points: 1, imageId: "I", imageName: "I.tif", imageTime: 100,
  lon: 139, lat: 35, file: "I.tif", px: 1, py: 2, length: null, width: null, heading: null, ...more,
});
const near = (got: readonly (readonly number[])[], want: number[][]) => got.forEach((p, i) => p.forEach((v, k) => expect(v).toBeCloseTo(want[i][k], 6)));

describe("外形の入力の計算", () => {
  it("後端・前端・側面から、長さ・向き・幅（MIKAGE と同じ球で測る: 地図の 1 m より 0.1% 短い）", () => {
    const size = m.sizeOf([[0, -50], [0, 70], [10, 5]])!;
    expect([size.length.toFixed(1), size.heading, size.width!.toFixed(1)]).toEqual(["119.9", 0, "20.0"]);
    expect(m.sizeOf([[0, 0], [-10, 0]])!.heading).toBe(270);
    expect(m.sizeOf([[0, 0]])).toBeNull();
    // 幅は、前後を結ぶ線からの距離の 2 倍（前後にずれていても、反対側でも同じ）
    expect(m.sizeOf([[0, -50], [0, 70], [-10, 300]])!.width).toBeCloseTo(size.width!);
  });
  it("四角は前後を結ぶ線の両側に同じ幅で", () => {
    near(m.cornersOf([[0, -50], [0, 70], [-10, 5]]), [[10, -50], [10, 70], [-10, 70], [-10, -50]]);
  });
  it("元の点（切り出しの中心）が外形の中にあるか: 前後・左右のどちらに外れても外", () => {
    expect(m.holdsPlace([[0, -50], [0, 70], [10, 5]])).toBe(true);
    expect(m.holdsPlace([[5, -50], [5, 70], [15, 5]])).toBe(true);
    expect(m.holdsPlace([[15, -50], [15, 70], [25, 5]])).toBe(false);
    expect(m.holdsPlace([[0, 10], [0, 70], [10, 30]])).toBe(false);
    expect(m.holdsPlace([[0, -70], [0, -10], [10, -30]])).toBe(false);
    // 斜めに置いても同じ
    expect(m.holdsPlace([[-30, -30], [30, 30], [10, -10]])).toBe(true);
    expect(m.holdsPlace([[0, -60], [60, 0], [35, -35]])).toBe(false);
  });
  it("記録の長さ・向き・幅 → 点 → 同じ大きさ", () => {
    const points = m.pointsOf({ length: 120, heading: 62, width: 20 });
    const size = m.sizeOf(points)!;
    expect([size.length, size.heading, size.width].map((v) => Number(v!.toFixed(6)))).toEqual([120, 62, 20]);
    expect(m.pointsOf({ length: 120, heading: 62, width: null })).toHaveLength(2);
    expect(m.pointsOf({ length: null, heading: null, width: null })).toEqual([]);
  });
  it("前回の外形は、1 点の記録には全部、2 点の記録には幅だけ", () => {
    const before = { ...rec("b", { length: 100, width: 30, heading: 90 }) };
    expect(m.sizeText(m.sizeOf(m.fromBefore(rec("a"), before)))).toBe("100 m × 30 m・090°");
    expect(m.sizeText(m.sizeOf(m.fromBefore(rec("a", { points: 2, length: 80, heading: 45 }), before)))).toBe("80 m × 30 m・045°");
  });
  it("押し間違い（前の点・前後を結ぶ線に近すぎる）と、大きすぎるものは点にしない", () => {
    expect(m.slipOf([[0, 0]], 2)).toBe("");
    expect(m.slipOf([[0, 0], [1, 1]], 2)).toContain("前端は");
    expect(m.slipOf([[0, 0], [0, 50]], 2)).toBe("");
    expect(m.slipOf([[0, 0], [0, 50], [0.5, 20]], 2)).toContain("側面は");
    expect(m.slipOf([[0, 0], [0, 50], [8, 20]], 2)).toBe("");
    expect(m.slipOf([[0, 0], [0, 6000]], 2)).toContain("6,000 m は 1 つの対象物として記録不可");
  });
  it("大きさの言い方", () => {
    expect(m.sizeText({ length: 54.2, heading: 359.7, width: 8.25 })).toBe("54 m × 8.3 m・000°");
    expect(m.sizeText({ length: 54.2, heading: 7, width: null })).toBe("54 m・007°");
    expect(m.sizeText({ length: null, heading: null, width: null })).toBe("");
  });
});

describe("見える範囲", () => {
  const b = { w: 1000, h: 500 };
  it("画面の点と、切り出しの中心からの距離", () => {
    const v = { x: 10, y: -20, reach: 100 };
    expect(m.spanOf(v, b)).toBe(200);
    near([m.placeAt(v, b, 500, 250), m.placeAt(v, b, 0, 0)], [[10, -20], [-90, 30]]);
    near([m.pixelAt(v, b, [-90, 30])], [[0, 0]]);
  });
  it("拡大は押さえた所を動かさず、ドラッグは絵についてくる", () => {
    const v = { x: 0, y: 0, reach: 100 };
    const z = m.zoomed(v, b, 800, 100, 0.5);
    expect(z.reach).toBe(50);
    near([m.placeAt(z, b, 800, 100)], [m.placeAt(v, b, 800, 100)]);
    near([m.placeAt(m.dragged(v, b, 30, -40), b, 530, 210)], [[0, 0]]);
    expect(m.zoomed(v, b, 0, 0, 0.001).reach).toBe(10);
  });
  it("はじめは、長さ（なければ前回の長さ）が収まる広さ。どちらもなければ、その分類でさっき見ていた広さ", () => {
    expect(m.firstLook(rec("a", { length: 100 }), 30).reach).toBe(170);
    expect(m.firstLook(rec("a", { before: rec("b", { length: 50, width: 60 }) }), 30).reach).toBe(102);
    expect([m.firstLook(rec("a"), 30).reach, m.firstLook(rec("a"), undefined).reach]).toEqual([30, 200]);
  });
});

describe("並び", () => {
  it("もう並んでいる記録は足さない（一覧の取得後に変わったものだけ、並べ直す）", () => {
    const list = [m.entryOf(1, rec("a")), { ...m.entryOf(2, rec("b")), state: "left" as const }, { ...m.entryOf(3, rec("c")), state: "saved" as const }];
    expect(m.newOnes(list, [rec("a"), rec("b"), rec("c"), rec("d")]).map((r) => r.id)).toEqual(["b", "d"]);
  });
  it("2 点の記録は後端・前端が置いてあり、戻った記録は側面だけ置き直す", () => {
    const two = m.entryOf(1, rec("a", { points: 2, length: 50, heading: 0 }));
    expect([two.points.length, two.own, m.entryOf(2, rec("b")).points.length]).toEqual([2, true, 0]);
    expect(m.reopened({ ...m.entryOf(2, rec("b")), shape: [[0, 0], [0, 9], [3, 3]] })).toEqual([[0, 0], [0, 9]]);
  });
  it("今記録した外形は、同じ対象物のこれからの記録の前回の外形に（撮像日時が近い方）", () => {
    const e = m.entryOf(1, rec("a", { objectId: "o", imageTime: 100 }));
    const saved = rec("s", { objectId: "o", imageTime: 90, points: 3, length: 10, width: 4, heading: 1 });
    const got = m.withBefore(e, saved);
    expect(got.r.before).toMatchObject({ id: "s", length: 10, width: 4 });
    expect(m.withBefore(got, { ...saved, id: "far", imageTime: 50 })).toBe(got);
    expect(m.withBefore(got, { ...saved, id: "near", imageTime: 99 }).r.before!.id).toBe("near");
    // 測り直した同じ記録は、新しい形に
    expect(m.withBefore(got, { ...saved, length: 11 }).r.before!.length).toBe(11);
    expect(m.withBefore(e, { ...saved, objectId: "other" })).toBe(e);
    expect(m.withBefore(e, { ...saved, points: 2 })).toBe(e);
  });
  it("分類の数は、上の分類に下の分も", () => {
    expect([...m.belowToo([{ name: "船舶", rows: 1 }, { name: "船舶 > 貨物船", rows: 2 }, { name: "航空機 > 旅客機", rows: 3 }])]).toEqual([["船舶", 3], ["船舶 > 貨物船", 2], ["航空機", 3], ["航空機 > 旅客機", 3]]);
  });
});
