// 格子の画像（src/map/raster.ts）: 升のまま・細かければ平均・東西のくり返し・格子の外と値なしは透明・押した升。
import { describe, expect, it } from "vitest";
import { type Raster, cellAt, cellAtMap, cellRow, paintRaster, recordOf } from "../../src/map/raster";

const HALF = 20037508.342789244;
const X = (lon: number) => (lon / 180) * HALF;
const Y = (lat: number) => (Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360)) / Math.PI) * HALF;
/** 値がそのまま赤になる色の表（値なしは透明）。 */
const colors = new Uint8Array(1024);
for (let v = 0; v < 255; v++) colors.set([v, 0, 0, 255], v * 4);
const raster = (width: number, height: number, west: number, north: number, step: number, at: (c: number, r: number) => number): Raster => ({
  width, height, west, north, dx: step, dy: -step, colors, name: "雲量（%）", values: Uint8Array.from({ length: width * height }, (_, i) => at(i % width, Math.floor(i / width))),
});
/** 画素の値（透明は null）。 */
const red = (px: Uint8ClampedArray, i: number) => (px[i * 4 + 3] ? px[i * 4] : null);

describe("塗る", () => {
  it("升が画素より大きければ、画素の真ん中の升の値のまま（間をつながない）", () => {
    const r = raster(4, 2, 100, 20, 10, (c, y) => c + y * 10);
    const px = paintRaster(r, [X(100), Y(0), X(140), Y(20)], 8, 4);
    expect(Array.from({ length: 8 }, (_, i) => red(px, i))).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(Array.from({ length: 8 }, (_, i) => red(px, 24 + i))).toEqual([10, 10, 11, 11, 12, 12, 13, 13]);
  });

  it("升が画素より小さければ、画素の中の升の平均（値なしは除く）", () => {
    const r = raster(4, 2, 0, 2, 1, (c, y) => (y ? 255 : [10, 30, 255, 50][c]));
    const px = paintRaster(r, [X(0), Y(0), X(4), Y(2)], 2, 1);
    expect([red(px, 0), red(px, 1)]).toEqual([20, 50]);
  });

  it("世界を 1 画素ずつの幅でも、どの升もどれか 1 つの画素に入る", () => {
    const r = raster(1440, 721, -0.125, 90.125, 0.25, () => 60);
    const px = paintRaster(r, [-HALF, -HALF, HALF, HALF], 100, 100);
    expect(new Set(Array.from({ length: 10000 }, (_, i) => red(px, i)))).toEqual(new Set([60]));
  });

  it("東西はくり返す: 経度 0° から始まる格子でも西経・日付変更線の先まで", () => {
    const r = raster(36, 1, 0, 10, 10, (c) => c);
    const px = paintRaster(r, [X(-20), Y(1), X(20), Y(9)], 4, 1);
    expect(Array.from({ length: 4 }, (_, i) => red(px, i))).toEqual([34, 35, 0, 1]);
    const far = paintRaster(r, [X(170), Y(1), X(200), Y(9)], 3, 1);
    expect(Array.from({ length: 3 }, (_, i) => red(far, i))).toEqual([17, 18, 19]);
    const round = paintRaster(r, [X(-380), Y(1), X(-360), Y(9)], 2, 1);
    expect(Array.from({ length: 2 }, (_, i) => red(round, i))).toEqual([34, 35]);
  });

  it("格子の外と値なしは透明", () => {
    const r = raster(2, 1, 100, 10, 10, (c) => (c ? 255 : 7));
    const px = paintRaster(r, [X(90), Y(-10), X(130), Y(10)], 4, 2);
    expect(Array.from({ length: 8 }, (_, i) => red(px, i))).toEqual([null, 7, null, null, null, null, null, null]);
  });

  it("緯度の行は Web メルカトルの縮尺に合わせる", () => {
    const r = raster(1, 80, 0, 80, 1, (_, y) => y);
    const px = paintRaster(r, [X(0), Y(0), X(1), Y(80)], 1, 400);
    for (const lat of [5, 40, 70.5]) {
      const row = Math.floor(((Y(80) - Y(lat)) / (Y(80) - Y(0))) * 400);
      expect(Math.abs(red(px, row)! - (80 - Math.ceil(lat)))).toBeLessThanOrEqual(1);
    }
  });
});

describe("押した升", () => {
  const r = raster(1440, 721, -0.125, 90.125, 0.25, (c, y) => (c === 5 && y === 0 ? 255 : (c + y) % 101));

  it("場所 → 升の番号（世界を回っても同じ。値なし・格子の外は -1）", () => {
    const i = 220 * 1440 + 558;
    expect(cellAt(r, 139.5, 35)).toBe(i);
    expect(cellAt(r, 139.5 - 360, 35)).toBe(i);
    expect(cellAtMap(r, X(139.5) + 2 * HALF, Y(35))).toBe(i);
    expect(cellAt(r, 1.25, 90)).toBe(-1);
    expect(cellAt(raster(2, 1, 100, 10, 10, () => 1), 99, 5)).toBe(-1);
    expect(cellAt(raster(2, 1, 100, 10, 10, () => 1), 105, -1)).toBe(-1);
  });

  it("升 → 値と、升の真ん中の経度（-180〜180）・緯度", () => {
    expect(cellRow(r, 220 * 1440 + 558)).toEqual({ columns: ["雲量（%）", "経度", "緯度"], row: [(558 + 220) % 101, 139.5, 35] });
    expect(cellRow(r, 1439)?.row.slice(1)).toEqual([-0.25, 90]);
    expect(cellRow(r, 5)).toBeNull();
    const data = { columns: ["a"], rows: [[1]] };
    expect(recordOf({ data }, 0)).toEqual({ columns: ["a"], row: [1] });
    expect(recordOf({ data }, 1)).toBeNull();
    expect(recordOf({ data, raster: r }, 0)?.row[0]).toBe(0);
  });
});
