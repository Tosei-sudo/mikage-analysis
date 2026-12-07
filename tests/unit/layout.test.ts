// ネットワーク図の配置（試作 A・B がワーカーで使う計算）。
import { describe, expect, it } from "vitest";
import { layoutStep, type LayoutState } from "../../src/graph/layout-core";

function state(n: number, links: [number, number][], fixed: number[] = []): LayoutState {
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const cnt = new Float64Array(n);
  for (const [a, b] of links) { cnt[a]++; cnt[b]++; }
  const st: LayoutState = {
    n, x: new Float64Array(n), y: new Float64Array(n), vx: new Float64Array(n), vy: new Float64Array(n),
    w: new Float64Array(n).fill(52), fixed: new Uint8Array(n),
    ls: Int32Array.from(links.map((l) => l[0])), lt: Int32Array.from(links.map((l) => l[1])),
    dist: new Float64Array(links.length).fill(37), strength: Float64Array.from(links.map(([a, b]) => 1 / Math.min(cnt[a], cnt[b]))),
    bias: Float64Array.from(links.map(([a, b]) => cnt[a] / (cnt[a] + cnt[b]))),
    pull: 0.012, alpha: 1, target: 0, alphaMin: 0.002, decay: 1 - Math.pow(0.002, 1 / 300), calm: 0, ticks: 0,
  };
  for (let i = 0; i < n; i++) { st.x[i] = (rnd() - 0.5) * 400; st.y[i] = (rnd() - 0.5) * 400; }
  for (const i of fixed) st.fixed[i] = 1;
  return st;
}
const run = (st: LayoutState) => { let k = 0; while (layoutStep(st) && k < 1000) k++; return k; };
const dist = (st: LayoutState, a: number, b: number) => Math.hypot(st.x[a] - st.x[b], st.y[a] - st.y[b]);

describe("配置", () => {
  it("つながった点は近く、つながっていない点は離れる", () => {
    // 2 つの星（0 と 10 が中心）
    const links: [number, number][] = [];
    for (let i = 1; i < 10; i++) links.push([0, i]);
    for (let i = 11; i < 20; i++) links.push([10, i]);
    const st = state(20, links);
    run(st);
    const inStar = [1, 2, 3].map((i) => dist(st, 0, i));
    for (const d of inStar) expect(d).toBeLessThan(120);
    expect(dist(st, 0, 10)).toBeGreaterThan(Math.max(...inStar));
  });

  it("300 回より前に止まる（動きが小さくなったら）", () => {
    const links: [number, number][] = [];
    for (let i = 1; i < 300; i++) links.push([i, Math.floor(i / 3)]);
    const st = state(300, links);
    const ticks = run(st);
    expect(ticks).toBeLessThan(300);
    expect(st.alpha).toBeLessThanOrEqual(st.alphaMin);
  });

  it("つかんだ点は動かない・ドラッグ中（target > 0）は止まらない", () => {
    const st = state(30, Array.from({ length: 29 }, (_x, i) => [i + 1, 0] as [number, number]), [0]);
    const [x0, y0] = [st.x[0], st.y[0]];
    st.target = 0.25;
    for (let i = 0; i < 400; i++) expect(layoutStep(st)).toBe(true);
    expect([st.x[0], st.y[0]]).toEqual([x0, y0]);
    st.target = 0;
    run(st);
    expect([st.x[0], st.y[0]]).toEqual([x0, y0]);
  });

  it("点が同じ位置に重なっていても数にならない値（NaN）を出さない", () => {
    const st = state(50, [[0, 1], [1, 2]]);
    st.x.fill(5); st.y.fill(5);
    run(st);
    for (let i = 0; i < 50; i++) { expect(Number.isFinite(st.x[i])).toBe(true); expect(Number.isFinite(st.y[i])).toBe(true); }
  });
});
