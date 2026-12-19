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
    expect(dr.drawAsk.value).toEqual({ owner: "ref", kind: "point", label: "参考情報の場所", add: false });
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
    dr.finishDraw({ kind: "polygon", rings: [b] });
    expect(dr.drawnShapes.value.ev.rings).toEqual([a, b]);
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
    expect(dr.shapeText({ kind: "polygon", rings: [r, r.slice(0, 3)] }, "地域")).toBe("地域（2 か所・頂点 7）");
    expect(dr.hasShape({ kind: "polygon", rings: [[[0, 0], [1, 1]]] })).toBe(false);
    const closed = dr.closedRings({ kind: "polygon", rings: [r] });
    expect(closed[0]).toHaveLength(5);
    expect(dr.openRings(closed)).toEqual([r]);
    expect(dr.openRings([[[0, 0], ["x", 1]], "no"])).toEqual([]);
  });
});
