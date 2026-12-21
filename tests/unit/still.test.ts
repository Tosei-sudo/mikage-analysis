// 地図の点の間引き（同じ見た目で同じ画素に重なる点は、いちばん上だけ描く）と、離れた縮尺の観測記録の印。
import Feature from "ol/Feature";
import Point from "ol/geom/Point";
import { describe, expect, it } from "vitest";
import { obsMarkStyles, type ObsMark } from "../../src/map/obs-marks";
import { topmost } from "../../src/map/still";

describe("重なる点の間引き", () => {
  // 600 点: 前の 300 は (0,0) の近く、後ろの 300 は 100 m ずつ離れる
  const xy = Array.from({ length: 600 }, (_, i) => (i < 300 ? [i * 0.01, 0] : [(i - 299) * 100, 0]));

  it("同じ画素に重なる同じ見た目は、いちばん上（後ろ）だけ残す", () => {
    const seen = topmost(xy, () => "赤");
    const shown = xy.map((_, i) => i).filter((i) => seen(i, 10));
    expect(shown).toEqual([299, ...Array.from({ length: 300 }, (_, k) => 300 + k)]);
  });

  it("見た目が違えば残し、見た目の空の点（薄い・名札のある）はすべて残す", () => {
    const seen = topmost(xy, (i) => (i < 100 ? "" : i % 2 ? "赤" : "青"));
    const shown = xy.map((_, i) => i).filter((i) => i < 300 && seen(i, 10));
    expect(shown).toEqual([...Array.from({ length: 100 }, (_, k) => k), 298, 299]);
  });

  it("寄ると離れた点に分かれる（縮尺ごとに決め直す）", () => {
    const seen = topmost(xy, () => "赤");
    expect(seen(0, 1000)).toBe(false);
    expect(seen(0, 0.001)).toBe(true);
    expect(seen(0, 1000)).toBe(false);
  });

  it("少ない点・位置のない点はそのまま描く", () => {
    expect(topmost([[0, 0], [0, 0]], () => "赤")(0, 10)).toBe(true);
    const some = topmost([...xy, [NaN, NaN]], (i) => (i === 600 ? "" : "赤"));
    expect(some(600, 10)).toBe(true);
    expect(some(0, 10)).toBe(false);
  });
});

describe("離れた縮尺の観測記録の印", () => {
  const mark = (state: ObsMark["state"]) => {
    const f = new Feature(new Point([0, 0]));
    f.set("obs", { state, label: "", ends: [[50, 0], [-50, 0]], outline: [[50, 10], [50, -10], [-50, -10], [-50, 10]] } satisfies ObsMark);
    return f;
  };
  const count = (state: ObsMark["state"], sel: boolean, resolution: number) => obsMarkStyles(mark(state), "#2a78d6", sel, 1, "#000000", resolution).length;

  it("丸に隠れる外形・線・矢印は描かない（100 m の記録）", () => {
    expect(count("在", false, 1)).toBe(6); // 外形 2・線 2・矢印・丸
    expect(count("在", false, 20)).toBe(2); // 5 画素: 矢印・丸
    expect(count("在", false, 100)).toBe(1); // 1 画素: 丸だけ
  });

  it("選んだ印と白抜きの印は、離れてもすべて描く", () => {
    expect(count("在", true, 100)).toBe(count("在", true, 1));
    expect(count("不在", false, 100)).toBe(count("不在", false, 1));
  });
});
