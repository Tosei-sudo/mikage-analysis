// 地図の描き方「画像のクイックルック」（B9）: フットプリントの四隅とサムネイルを貼る変換。
import { describe, expect, it } from "vitest";
import { quicklookCorners, triangleTransforms } from "../../src/map/quicklook";
import { drawAs } from "../../src/map/spec";
import { parseNote } from "../../src/notes/note";

type Pt = [number, number];
const apply = (m: number[], [u, v]: Pt): Pt => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]];

describe("四隅", () => {
  it("4 つの角の外周はそのまま、北西の角から時計回り", () => {
    // 反時計回り・南西から始まる外周（閉じた点つき）
    const ring: Pt[] = [[0, 0], [10, 1], [11, 6], [1, 5], [0, 0]];
    expect(quicklookCorners(ring)).toEqual([[1, 5], [11, 6], [10, 1], [0, 0]]);
    // 1 点目を左上に
    expect(quicklookCorners(ring, "ring")).toEqual([[0, 0], [1, 5], [11, 6], [10, 1]]);
  });

  it("一直線の点は除き、角の多い外周はいちばん小さい長方形", () => {
    expect(quicklookCorners([[0, 0], [5, 0], [10, 0], [10, 10], [0, 10], [0, 0]])).toEqual([[0, 10], [10, 10], [10, 0], [0, 0]]);
    const oct: Pt[] = [[1, 0], [3, 0], [4, 1], [4, 3], [3, 4], [1, 4], [0, 3], [0, 1]];
    const c = quicklookCorners(oct)!;
    expect(c).toHaveLength(4);
    for (const p of c) expect(Math.abs(p[0] - 2) + Math.abs(p[1] - 2)).toBeCloseTo(4);
    expect(quicklookCorners([[0, 0], [1, 1], [0, 0]])).toBeNull();
  });
});

describe("サムネイルを貼る変換", () => {
  it("画像の角が四隅（画素）に重なる", () => {
    const px: Pt[] = [[10, 10], [110, 20], [100, 120], [0, 100]];
    const [t1, t2] = triangleTransforms(px, 200, 100);
    const near = (a: Pt, b: Pt) => {
      expect(a[0]).toBeCloseTo(b[0]);
      expect(a[1]).toBeCloseTo(b[1]);
    };
    near(apply(t1, [0, 0]), px[0]);
    near(apply(t1, [200, 0]), px[1]);
    near(apply(t1, [0, 100]), px[3]);
    near(apply(t2, [200, 0]), px[1]);
    near(apply(t2, [200, 100]), px[2]);
    near(apply(t2, [0, 100]), px[3]);
  });
});

describe("決め方", () => {
  it("面の列がなければ理由、向きは保存して読み直せる", () => {
    expect(drawAs("quicklook", undefined, "画像", ["LON", "LAT"], [[135, 35]])).toMatch(/SHAPE/);
    const spec = drawAs("quicklook", undefined, "画像", ["IMAGE_ID", "SHAPE"], [["A", "POLYGON ((0 0, 1 0, 1 1, 0 1, 0 0))"]]);
    expect(typeof spec).toBe("object");
    const note = parseNote(JSON.stringify({ format: "mikage-analysis-note", version: 1, entries: [{ text: "x", map: [{ ...(spec as object), ql: { order: "ring" } }] }] }));
    expect(note.entries[0].map[0]).toMatchObject({ draw: "quicklook", ql: { order: "ring" } });
  });
});
