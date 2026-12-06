// 空間・時空間の分析: 答えのわかっている小さな例と照らす。
import { describe, expect, it } from "vitest";
import { fdrCut, mannKendall, pTwoSided, rng, shuffle } from "../../src/stats/basic";
import { Win, convexHull, fromPlane, pairsWithin, ringArea, toPlane } from "../../src/stats/geom";
import { defaultRs, kFunction } from "../../src/stats/kfunc";
import { knox, mantel } from "../../src/stats/knox";
import { classify, emerging, hotSpots } from "../../src/stats/hotspot";
import { coLocation, itemSets } from "../../src/stats/colocation";

const square = (s: number) => new Win([[[0, 0], [s, 0], [s, s], [0, s]]]);

describe("道具", () => {
  it("種を決めた乱数は同じ並びになる", () => {
    const a = rng(7), b = rng(7);
    const xs = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(xs);
    expect(xs.every((v) => v >= 0 && v < 1)).toBe(true);
    const p = shuffle(Int32Array.from([0, 1, 2, 3, 4, 5]), rng(1));
    expect([...p].sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("正規分布の両側の p 値", () => {
    expect(pTwoSided(0)).toBeCloseTo(1, 6);
    expect(pTwoSided(1.959964)).toBeCloseTo(0.05, 5);
    expect(pTwoSided(-2.575829)).toBeCloseTo(0.01, 5);
    expect(pTwoSided(6)).toBeLessThan(1e-8);
  });

  it("FDR（Benjamini-Hochberg）", () => {
    expect(fdrCut([0.01, 0.02, 0.03, 0.5], 0.05)).toBe(0.03);
    expect(fdrCut([0.2, 0.3], 0.05)).toBe(-1);
  });

  it("Mann-Kendall（1〜5 は S=10、z≈2.20、p≈0.027）", () => {
    const t = mannKendall([1, 2, 3, 4, 5]);
    expect(t.s).toBe(10);
    expect(t.z).toBeCloseTo(2.2045, 3);
    expect(t.p).toBeCloseTo(0.0275, 3);
    expect(mannKendall([3, 3, 3, 3]).p).toBe(1);
    expect(mannKendall([5, 4, 3, 2, 1]).z).toBeLessThan(0);
  });
});

describe("平面と範囲", () => {
  it("経度・緯度 ↔ 平面（1 度の緯度は約 111 km）", () => {
    const o = { lon0: 139.7, lat0: 35 };
    const [x, y] = toPlane(139.7, 36, o);
    expect(x).toBeCloseTo(0, 6);
    expect(y / 1000).toBeCloseTo(111.2, 0);
    const back = fromPlane(...toPlane(140.1, 35.3, o), o);
    expect(back[0]).toBeCloseTo(140.1, 9);
    expect(back[1]).toBeCloseTo(35.3, 9);
  });

  it("凸包と面積", () => {
    const xs = [0, 10, 10, 0, 5, 3], ys = [0, 0, 10, 10, 5, 7];
    const h = convexHull(xs, ys);
    expect(h).toHaveLength(4);
    expect(ringArea(h)).toBe(100);
  });

  it("範囲の内外・境界までの距離・穴", () => {
    const w = square(100);
    expect(w.area).toBe(10000);
    expect(w.contains(50, 50)).toBe(true);
    expect(w.contains(150, 50)).toBe(false);
    expect(w.edgeDistance(50, 50)).toBeCloseTo(50, 9);
    expect(w.edgeDistance(10, 50)).toBeCloseTo(10, 9);
    expect(w.edgeDistance(50, 50, 20)).toBe(Infinity);
    const holed = new Win([[[0, 0], [100, 0], [100, 100], [0, 100]], [[40, 40], [60, 40], [60, 60], [40, 60]]]);
    expect(holed.area).toBe(9600);
    expect(holed.contains(50, 50)).toBe(false);
    expect(holed.contains(20, 50)).toBe(true);
    expect(holed.edgeDistance(30, 50)).toBeCloseTo(10, 9);
    const pts = holed.randomPoints(200, rng(3));
    for (let i = 0; i < 200; i++) expect(holed.contains(pts.x[i], pts.y[i])).toBe(true);
  });

  it("近い組は総当たりと同じ", () => {
    const r = rng(11);
    const xs = Array.from({ length: 300 }, () => r() * 1000), ys = Array.from({ length: 300 }, () => r() * 1000);
    const p = pairsWithin(xs, ys, 60);
    let brute = 0;
    for (let i = 0; i < 300; i++) for (let j = i + 1; j < 300; j++) if (Math.hypot(xs[i] - xs[j], ys[i] - ys[j]) <= 60) brute++;
    expect(p.length).toBe(brute);
    for (let k = 0; k < p.length; k++) expect(p.i[k]).toBeLessThan(p.j[k]);
  });
});

describe("K 関数", () => {
  it("手で数えられる例（クロスと 1 種類）", () => {
    const w = square(100);
    const x = Float64Array.from([50, 50, 55]), y = Float64Array.from([50, 60, 50]);
    const cross = kFunction(w, { x, y, type: Uint8Array.from([0, 0, 1]), mode: "cross", rs: [5, 10, 20], nsim: 0, seed: 1 });
    expect(cross.k).toEqual([5000, 5000, 10000]);
    expect(cross.nA).toBe(2);
    expect(cross.nB).toBe(1);
    const uni = kFunction(w, { x, y, type: Uint8Array.from([0, 0, 1]), mode: "uni", rs: [5, 10, 20], nsim: 0, seed: 1 });
    expect(uni.k).toEqual([0, 10000, 10000]);
  });

  it("端の近くの点は、その距離では中心にしない", () => {
    const w = square(100);
    const x = Float64Array.from([3, 50, 6]), y = Float64Array.from([50, 50, 50]);
    // A(3,50) は境界まで 3 m → r=5 では中心にならない。A(50,50) のまわりに B はない
    const k = kFunction(w, { x, y, type: Uint8Array.from([0, 0, 1]), mode: "cross", rs: [2, 5], nsim: 0, seed: 1 });
    expect(k.k[0]).toBe(0);
    expect(k.k[1]).toBe(0);
  });

  it("B がいつも A のそばにあれば、近い距離で包絡線より上", () => {
    const r = rng(5);
    const n = 150;
    const xs: number[] = [], ys: number[] = [], ts: number[] = [];
    for (let i = 0; i < n; i++) {
      const x = 50 + r() * 900, y = 50 + r() * 900;
      xs.push(x, x + 2);
      ys.push(y, y);
      ts.push(0, 1);
    }
    const w = square(1000);
    const res = kFunction(w, { x: Float64Array.from(xs), y: Float64Array.from(ys), type: Uint8Array.from(ts), mode: "cross", rs: defaultRs(w, 20, 100), nsim: 39, seed: 2 });
    expect(res.above.length).toBeGreaterThan(0);
    expect(res.above[0][0]).toBeLessThanOrEqual(10);
    expect(res.l[0]).toBeGreaterThan(res.hi[0]);
  });

  it("一様にばらまいた点は、ほとんど包絡線の中", () => {
    const w = square(1000);
    const pts = w.randomPoints(300, rng(9));
    const res = kFunction(w, { x: pts.x, y: pts.y, type: new Uint8Array(300), mode: "uni", rs: defaultRs(w, 20), nsim: 39, seed: 4 });
    const out = res.l.filter((v, i) => v > res.hi[i] || v < res.lo[i]).length;
    expect(out).toBeLessThanOrEqual(4);
    expect(Math.max(...res.l.map(Math.abs))).toBeLessThan(25);
  });
});

/** 30 のまとまり（3 点、10 m 以内・同じ日）。まとまりどうしは km 離れ、10 日ずつずれる。 */
function clusters() {
  const x: number[] = [], y: number[] = [], t: number[] = [];
  for (let c = 0; c < 30; c++) for (let k = 0; k < 3; k++) {
    x.push(c * 5000 + k * 3);
    y.push((c % 5) * 7000 + k * 2);
    t.push(c * 10 * 86400000 + k * 3600000);
  }
  return { x: Float64Array.from(x), y: Float64Array.from(y), t: Float64Array.from(t) };
}

describe("ノックス検定・マンテル検定", () => {
  it("近い場所で近い時期の組が多い（観測 90、期待 ≈ 2.02、p = 1/100）", () => {
    const d = clusters();
    const r = knox({ ...d, ds: [100], dt: [2 * 86400000], nsim: 99, seed: 1 });
    expect(r.cells).toHaveLength(1);
    expect(r.cells[0].observed).toBe(90);
    expect(r.cells[0].expected).toBeCloseTo((90 * 90) / 4005, 6);
    expect(r.cells[0].p).toBeCloseTo(0.01, 9);
    expect(r.pairs).toBe(4005);
  });

  it("目盛りを並べると累積で数える", () => {
    const d = clusters();
    const r = knox({ ...d, ds: [5, 100], dt: [2 * 3600000, 2 * 86400000], nsim: 0, seed: 1 });
    // 5 m 以内・2 時間以内: 各まとまりで (0,1) と (1,2)（距離 3.6 m・1 時間）
    expect(r.cells.find((c) => c.ds === 5 && c.dt === 2 * 3600000)!.observed).toBe(60);
    expect(r.cells.find((c) => c.ds === 100 && c.dt === 2 * 86400000)!.observed).toBe(90);
  });

  it("マンテル: 近いほど近い時期なら正の相関で p が小さい", () => {
    const d = clusters();
    const r = mantel({ ...d, nsim: 99, seed: 3, maxN: 3000 });
    expect(r.r).toBeGreaterThan(0.3);
    expect(r.p).toBeLessThanOrEqual(0.02);
    expect(r.sample.length).toBeGreaterThan(0);
    const few = mantel({ ...d, nsim: 9, seed: 3, maxN: 40 });
    expect(few.n).toBe(40);
    expect(few.total).toBe(90);
  });
});

describe("時空間ホットスポット", () => {
  // 10 × 10 の四角の格子（1 km）に、毎日 2 点ずつ 10 日。(5,5) の最後の日だけ 30 点足す
  function cube() {
    const x: number[] = [], y: number[] = [], t: number[] = [];
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) for (let d = 0; d < 10; d++) for (let k = 0; k < 2; k++) {
      x.push(i * 1000 + 500);
      y.push(j * 1000 + 500);
      t.push(d * 86400000 + 3600000);
    }
    for (let k = 0; k < 30; k++) {
      x.push(5500);
      y.push(5500);
      t.push(9 * 86400000 + 7200000);
    }
    return { x: Float64Array.from(x), y: Float64Array.from(y), t: Float64Array.from(t) };
  }

  it("Gi* と FDR: 増えた場所と隣が最後の日にホット", () => {
    const d = cube();
    const c = hotSpots({ ...d, w: null, cell: 1000, shape: "square", step: 86400000, end: 10 * 86400000, near: 1010, back: 1 });
    expect(c.L).toBe(100);
    expect(c.T).toBe(10);
    expect(c.neighbors).toBeCloseTo((4 * 3 + 32 * 4 + 64 * 5) / 100, 9);
    const l55 = c.centers.findIndex(([cx, cy]) => cx === 5500 && cy === 5500);
    expect(c.value[l55 * c.T + 9]).toBe(32);
    // 平均 2.03、標準偏差 √(5.02 − 2.03²)、近さは 5 か所 × 2 日 = 10 箱
    const sd = Math.sqrt(5.02 - 2.03 * 2.03);
    expect(c.z[l55 * c.T + 9]).toBeCloseTo((50 - 20.3) / (sd * Math.sqrt((1000 * 10 - 100) / 999)), 6);
    expect(c.level[l55 * c.T + 9]).toBe(3);
    expect(c.level[l55 * c.T + 5]).toBe(0);
    const hot = Array.from(c.level).filter((v) => v > 0).length;
    expect(hot).toBe(5);
    const e = emerging(c);
    expect(e.pattern[l55]).toBe("新しい");
    expect(e.hot[l55]).toBe(true);
    expect(e.pattern.filter((p) => p === "新しい")).toHaveLength(5);
    expect(e.pattern.filter((p) => p === null)).toHaveLength(95);
  });

  it("六角形の格子でも数え漏れがない", () => {
    const r = rng(8);
    const n = 2000;
    const x = Float64Array.from({ length: n }, () => r() * 20000), y = Float64Array.from({ length: n }, () => r() * 20000), t = Float64Array.from({ length: n }, () => r() * 30 * 86400000);
    const c = hotSpots({ x, y, t, w: null, cell: 2000, shape: "hex", step: 7 * 86400000, end: 30 * 86400000, near: 2010, back: 1 });
    expect(c.count.reduce((a, b) => a + b, 0)).toBe(n);
    // 内側の六角形は隣が 6 つ（自分を入れて 7）
    expect(c.neighbors).toBeGreaterThan(5);
    expect(c.neighbors).toBeLessThanOrEqual(7);
    expect(c.rings[0]).toHaveLength(6);
    // 隣どうしの中心は 2000 m
    const [a, b] = [c.centers[0], c.centers.find((q) => Math.abs(Math.hypot(q[0] - c.centers[0][0], q[1] - c.centers[0][1]) - 2000) < 1e-6)];
    expect(b).toBeDefined();
    expect(a).toBeDefined();
  });

  it("エマージングの種類の決め方", () => {
    const k = (s: number[], z = 0, p = 1) => classify(s, z, p);
    expect(k([0, 0, 0, 1]).pattern).toBe("新しい");
    expect(k([0, 0, 1, 1]).pattern).toBe("連続する");
    expect(k(new Array(10).fill(2), 3, 0.001).pattern).toBe("強まる");
    expect(k(new Array(10).fill(2)).pattern).toBe("持続する");
    expect(k(new Array(10).fill(2), -3, 0.001).pattern).toBe("弱まる");
    expect(k([1, 0, 1, 0, 1]).pattern).toBe("散発する");
    expect(k([-1, 0, 0, 1]).pattern).toBe("振動する");
    expect(k([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0])).toEqual({ pattern: "過去の", hot: true });
    expect(k([0, 0, 0, -1])).toEqual({ pattern: "新しい", hot: false });
    expect(k([-2, -2, -2, -2, -2, -2, -2, -2, -2, -2], -3, 0.001)).toEqual({ pattern: "強まる", hot: false });
    expect(k([0, 0, 0, 0]).pattern).toBe(null);
  });
});

describe("共起パターン", () => {
  it("場所: A のそばにいつも B、C は離れている", () => {
    const r = rng(21);
    const x: number[] = [], y: number[] = [], type: number[] = [];
    for (let i = 0; i < 60; i++) {
      const px = r() * 10000, py = r() * 10000;
      x.push(px, px + 3);
      y.push(py, py + 1);
      type.push(0, 1);
    }
    for (let i = 0; i < 60; i++) {
      x.push(20000 + r() * 10000);
      y.push(r() * 10000);
      type.push(2);
    }
    const res = coLocation({ x: Float64Array.from(x), y: Float64Array.from(y), t: null, type: Uint8Array.from(type), names: ["A", "B", "C"], d: 10, dt: null, minPI: 0.5, maxSize: 3, nsim: 19, seed: 1 });
    expect(res.patterns).toHaveLength(1);
    expect(res.patterns[0].types).toEqual([0, 1]);
    expect(res.patterns[0].pi).toBe(1);
    expect(res.patterns[0].instances).toBeGreaterThanOrEqual(60);
    expect(res.patterns[0].p).toBeCloseTo(0.05, 9);
    expect(res.examples[0][0]).toHaveLength(2);
  });

  it("場所: 3 つの種類がいつも一緒なら大きさ 3 の組", () => {
    const x: number[] = [], y: number[] = [], type: number[] = [];
    for (let i = 0; i < 20; i++) {
      x.push(i * 1000, i * 1000 + 2, i * 1000 + 1);
      y.push(0, 0, 2);
      type.push(0, 1, 2);
    }
    const res = coLocation({ x: Float64Array.from(x), y: Float64Array.from(y), t: null, type: Uint8Array.from(type), names: ["A", "B", "C"], d: 5, dt: null, minPI: 0.5, maxSize: 4, nsim: 0, seed: 1 });
    const three = res.patterns.find((p) => p.types.length === 3)!;
    expect(three.types).toEqual([0, 1, 2]);
    expect(three.instances).toBe(20);
    expect(three.pi).toBe(1);
    expect(res.patterns).toHaveLength(4);
  });

  it("場所と時間: 時間差が大きい組は近いと見ない", () => {
    const x = Float64Array.from([0, 1, 100, 101]), y = new Float64Array(4);
    const t = Float64Array.from([0, 3600000, 0, 10 * 86400000]);
    const res = coLocation({ x, y, t, type: Uint8Array.from([0, 1, 0, 1]), names: ["A", "B"], d: 5, dt: 86400000, minPI: 0.1, maxSize: 2, nsim: 0, seed: 1 });
    expect(res.patterns[0].instances).toBe(1);
    expect(res.patterns[0].pi).toBe(0.5);
  });

  it("まとまり: 支持度・確信度・リフト", () => {
    const res = itemSets({ baskets: [[0, 1], [0, 1, 2], [0, 2], [1, 2], [0, 1, 2]], names: ["a", "b", "c"], minSupport: 0.4, minConfidence: 0.5, maxSize: 3 });
    const set = (items: number[]) => res.sets.find((s) => s.items.join() === items.join());
    expect(set([0, 1])!.count).toBe(3);
    expect(set([0, 1, 2])!.support).toBeCloseTo(0.4, 9);
    const rule = res.rules.find((r) => r.from.join() === "0" && r.to.join() === "1")!;
    expect(rule.confidence).toBeCloseTo(0.75, 9);
    expect(rule.lift).toBeCloseTo(0.9375, 9);
    const big = res.rules.find((r) => r.from.join() === "0,1" && r.to.join() === "2")!;
    expect(big.confidence).toBeCloseTo(2 / 3, 9);
    expect(big.lift).toBeCloseTo(2 / 3 / 0.8, 9);
  });
});
