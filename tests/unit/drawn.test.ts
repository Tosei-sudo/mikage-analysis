// 入力の部品が地図のパネルで置く点・描く範囲（src/dash/drawn.ts）。
import { beforeEach, describe, expect, it } from "vitest";
import * as dr from "../../src/dash/drawn";

beforeEach(() => {
  dr.drawAsk.value = null;
  dr.drawnShapes.value = {};
  dr.shownShapes.value = {};
});

describe("地図で置く・描く", () => {
  it("頼む・同じ頼みをもう一度でやめる・描き終えたら部品の形", () => {
    dr.askDraw("ref", "point", "参考情報の場所");
    expect(dr.drawAsk.value).toEqual({ owner: "ref", kind: "point", label: "参考情報の場所", how: "new" });
    dr.askDraw("ref", "point", "参考情報の場所");
    expect(dr.drawAsk.value).toBeNull();
    dr.askDraw("ref", "point", "参考情報の場所");
    dr.finishDraw({ kind: "point", point: [139.65, 35.28] });
    expect(dr.drawAsk.value).toBeNull();
    expect(dr.drawnShapes.value.ref).toEqual({ kind: "point", point: [139.65, 35.28] });
    // 頼んでいないときに描き終えても何もしない
    dr.finishDraw({ kind: "point", point: [1, 2] });
    expect(dr.drawnShapes.value.ref.point).toEqual([139.65, 35.28]);
  });

  it("範囲を足す: 描いた範囲（なければ今の範囲）に 1 か所足す", () => {
    const a: [number, number][] = [[0, 0], [1, 0], [1, 1]];
    const b: [number, number][] = [[5, 5], [6, 5], [6, 6]];
    dr.showShape("ev", { kind: "polygon", rings: [a] });
    dr.askDraw("ev", "polygon", "イベントの範囲", true);
    expect(dr.drawAsk.value?.how).toBe("add");
    dr.finishDraw({ kind: "polygon", rings: [b] });
    const got = dr.drawnShapes.value.ev.rings!;
    expect(got).toHaveLength(2);
    expect(dr.shapeText(dr.drawnShapes.value.ev)).toBe("範囲（2 か所・頂点 6）");
    // 足さない頼みは置き換える
    dr.askDraw("ev", "polygon", "イベントの範囲");
    dr.finishDraw({ kind: "polygon", rings: [a] });
    expect(dr.drawnShapes.value.ev.rings).toEqual([a]);
  });

  it("やめる・忘れる（部品ごと）", () => {
    dr.askDraw("a", "polygon", "A");
    dr.stopDraw("b");
    expect(dr.drawAsk.value?.owner).toBe("a");
    dr.setDrawn("a", { kind: "point", point: [1, 2] });
    dr.showShape("a", { kind: "point", point: [3, 4] });
    dr.forget("a");
    expect(dr.drawAsk.value).toBeNull();
    expect(dr.drawnShapes.value).toEqual({});
    expect(dr.shownShapes.value).toEqual({});
  });

  it("形の言葉（MIKAGE と同じ言い方）・輪を閉じる・開く", () => {
    expect(dr.shapeText(null)).toBe("形なし");
    expect(dr.shapeText({ kind: "point", point: [139.65, 35.28] })).toBe("地点 139.65000, 35.28000");
    const r: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    expect(dr.shapeText({ kind: "polygon", rings: [r] })).toBe("範囲（頂点 4）");
    const far: [number, number][] = [[5, 5], [6, 5], [6, 6]];
    expect(dr.shapeText({ kind: "polygon", rings: [r, far] }, "地域")).toBe("地域（2 か所・頂点 7）");
    const hole: [number, number][] = [[0.2, 0.2], [0.8, 0.2], [0.8, 0.8]];
    expect(dr.shapeText({ kind: "polygon", rings: [r, hole] }, "地域")).toBe("地域（頂点 7・穴 1）");
    expect(dr.hasShape({ kind: "polygon", rings: [[[0, 0], [1, 1]]] })).toBe(false);
    const closed = dr.closedRings({ kind: "polygon", rings: [r] });
    expect(closed[0]).toHaveLength(5);
    expect(dr.openRings(closed)).toEqual([r]);
    expect(dr.openRings([[[0, 0], ["x", 1]], "no"])).toEqual([]);
  });
});

const sq = (x: number, y: number, w: number): [number, number][] => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
const area = (rings: [number, number][][]): number => rings.reduce((t, r) => {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return t + a / 2;
}, 0);

describe("部分・重なりをまとめる・頂点を直す・部分を消す", () => {
  it("部分: 入れ子の深さで外の輪と穴（MIKAGE の polygons_of と同じ）", () => {
    const outer = sq(0, 0, 10);
    const hole = sq(2, 2, 6);
    const island = sq(4, 4, 2);
    const far = sq(20, 0, 1);
    const parts = dr.partsOf([outer, hole, island, far]);
    expect(parts).toEqual([[outer, hole], [island], [far]]);
  });

  it("足す: 重なる部分は 1 つに・離れていれば 2 か所", () => {
    const joined = dr.joinRings([sq(0, 0, 2)], [sq(1, 1, 2)]);
    expect(dr.partsOf(joined)).toHaveLength(1);
    expect(Math.abs(area(joined))).toBeCloseTo(7);
    const apart = dr.joinRings([sq(0, 0, 1)], [sq(5, 5, 1)]);
    expect(dr.partsOf(apart)).toHaveLength(2);
    // 穴のある範囲に、穴をふさぐ範囲を足す → 穴なし
    const filled = dr.joinRings([sq(0, 0, 10), sq(2, 2, 6)], [sq(1, 1, 8)]);
    expect(dr.shapeText({ kind: "polygon", rings: filled })).toBe("範囲（頂点 4）");
    expect(dr.joinRings([], [sq(0, 0, 1)])).toEqual([sq(0, 0, 1)]);
  });

  it("頂点を直す: 今の形を写して直し、直した形が部品の描いた形に", () => {
    dr.showShape("org", { kind: "polygon", rings: [sq(0, 0, 1)] });
    expect(dr.askEdit("org", "vertices", "共有の関心地域")).toBe(true);
    expect(dr.drawAsk.value).toEqual({ owner: "org", kind: "polygon", label: "共有の関心地域", how: "vertices" });
    expect(dr.drawnShapes.value.org.rings).toEqual([sq(0, 0, 1)]);
    dr.editShape({ kind: "polygon", rings: [sq(0, 0, 2)] });
    expect(dr.drawnShapes.value.org.rings).toEqual([sq(0, 0, 2)]);
    expect(dr.drawAsk.value?.how).toBe("vertices");
    // もう一度押すと終わる
    dr.askEdit("org", "vertices", "共有の関心地域");
    expect(dr.drawAsk.value).toBeNull();
    // 頼んでいないときの直しは受けない
    dr.editShape({ kind: "polygon", rings: [sq(0, 0, 3)] });
    expect(dr.drawnShapes.value.org.rings).toEqual([sq(0, 0, 2)]);
    // 形がなければ直せない
    expect(dr.askEdit("none", "vertices", "x")).toBe(false);
  });

  it("部分を消す: 押した部分を外す・最後の 1 つは外さない・1 つになったら終わる", () => {
    dr.setDrawn("org", { kind: "polygon", rings: [sq(0, 0, 10), sq(2, 2, 6), sq(20, 0, 1), sq(30, 0, 1)] });
    expect(dr.askEdit("org", "remove", "共有の関心地域")).toBe(true);
    expect(dr.removePart(0)).toBe(true); // 穴ごと外れる
    expect(dr.drawnShapes.value.org.rings).toEqual([sq(20, 0, 1), sq(30, 0, 1)]);
    expect(dr.drawAsk.value?.how).toBe("remove");
    expect(dr.removePart(5)).toBe(false);
    expect(dr.removePart(1)).toBe(true);
    expect(dr.drawnShapes.value.org.rings).toEqual([sq(20, 0, 1)]);
    expect(dr.drawAsk.value).toBeNull();
    expect(dr.removePart(0)).toBe(false);
    // 1 か所だけの範囲は部分を消せない
    expect(dr.askEdit("org", "remove", "共有の関心地域")).toBe(false);
  });

  it("地図の上の案内", () => {
    expect(dr.askText({ kind: "point", how: "new" })).toBe("地図をクリックして指定");
    expect(dr.askText({ kind: "polygon", how: "remove" })).toBe("削除する部分をクリック");
    expect(dr.askText({ kind: "polygon", how: "vertices" })).toContain("ダブルクリックで削除");
  });
});
