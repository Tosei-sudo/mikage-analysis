// 分析の平面: 経度・緯度を、調べる範囲のまん中に合わせた平面（m）に直す。凸包・範囲の内外・境界までの距離・近い組。
import { TooBig } from "./basic";

const R = 6371008.8;
const RAD = Math.PI / 180;

/** 平面の原点（経度・緯度）。 */
export interface Origin { lon0: number; lat0: number }

/** 経度・緯度 → 平面（m）。範囲が数百 km までなら距離の狂いは小さい（正距円筒を原点の緯度で）。 */
export function toPlane(lon: number, lat: number, o: Origin): [number, number] {
  return [R * Math.cos(o.lat0 * RAD) * (lon - o.lon0) * RAD, R * (lat - o.lat0) * RAD];
}

export function fromPlane(x: number, y: number, o: Origin): [number, number] {
  return [o.lon0 + x / (R * Math.cos(o.lat0 * RAD) * RAD), o.lat0 + y / (R * RAD)];
}

/** Web メルカトル（EPSG:3857）→ 経度・緯度。 */
export function mercatorToLonLat(x: number, y: number): [number, number] {
  return [(x / 6378137) / RAD, Math.atan(Math.sinh(y / 6378137)) / RAD];
}

/** 経度・緯度の並びのまん中（範囲の中心）。 */
export function originOf(lons: ArrayLike<number>, lats: ArrayLike<number>): Origin {
  let a = Infinity, b = -Infinity, c = Infinity, d = -Infinity;
  for (let i = 0; i < lons.length; i++) {
    a = Math.min(a, lons[i]);
    b = Math.max(b, lons[i]);
    c = Math.min(c, lats[i]);
    d = Math.max(d, lats[i]);
  }
  return Number.isFinite(a) ? { lon0: (a + b) / 2, lat0: (c + d) / 2 } : { lon0: 0, lat0: 0 };
}

export type Ring = [number, number][];

/** 凸包（反時計回り。点が 3 つより少なければその点だけ）。 */
export function convexHull(xs: ArrayLike<number>, ys: ArrayLike<number>): Ring {
  const idx = Array.from({ length: xs.length }, (_x, i) => i).sort((a, b) => xs[a] - xs[b] || ys[a] - ys[b]);
  const cross = (o: number, a: number, b: number) => (xs[a] - xs[o]) * (ys[b] - ys[o]) - (ys[a] - ys[o]) * (xs[b] - xs[o]);
  const lower: number[] = [];
  for (const i of idx) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], i) <= 0) lower.pop();
    lower.push(i);
  }
  const upper: number[] = [];
  for (let k = idx.length - 1; k >= 0; k--) {
    const i = idx[k];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], i) <= 0) upper.pop();
    upper.push(i);
  }
  const hull = lower.slice(0, -1).concat(upper.slice(0, -1));
  return hull.map((i) => [xs[i], ys[i]]);
}

/** 輪の面積（符号なし）。 */
export function ringArea(r: Ring): number {
  let s = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) s += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return Math.abs(s) / 2;
}

/**
 * 調べる範囲: いくつかの輪（外の輪と穴）。内外は偶奇で決める（穴は穴として扱われる）。
 * 面積は外の輪の和から穴を引いたもの（輪どうしは重ならないとする）。
 */
export class Win {
  readonly rings: Ring[];
  readonly area: number;
  readonly bbox: [number, number, number, number];
  private readonly segs: Float64Array;
  private readonly grid: Map<number, number[]>;
  private readonly cell: number;

  constructor(rings: Ring[], area?: number) {
    this.rings = rings.filter((r) => r.length >= 3);
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (const r of this.rings) for (const [x, y] of r) {
      a = Math.min(a, x);
      b = Math.min(b, y);
      c = Math.max(c, x);
      d = Math.max(d, y);
    }
    this.bbox = [a, b, c, d];
    if (area !== undefined) this.area = area;
    else {
      // 偶奇: 他の輪の中にある輪は穴
      let s = 0;
      this.rings.forEach((r, i) => {
        const depth = this.rings.filter((o, k) => k !== i && pointInRing(o, r[0][0], r[0][1])).length;
        s += (depth % 2 ? -1 : 1) * ringArea(r);
      });
      this.area = s;
    }
    const segs: number[] = [];
    for (const r of this.rings) for (let i = 0, j = r.length - 1; i < r.length; j = i++) segs.push(r[j][0], r[j][1], r[i][0], r[i][1]);
    this.segs = Float64Array.from(segs);
    // 境界までの距離を早く求めるための格子（各マスに、そのマスにかかる辺）
    const span = Math.max(c - a, d - b, 1);
    this.cell = span / 64;
    this.grid = new Map();
    for (let s = 0; s < this.segs.length; s += 4) {
      const [x1, y1, x2, y2] = [this.segs[s], this.segs[s + 1], this.segs[s + 2], this.segs[s + 3]];
      const i0 = Math.floor(Math.min(x1, x2) / this.cell), i1 = Math.floor(Math.max(x1, x2) / this.cell);
      const j0 = Math.floor(Math.min(y1, y2) / this.cell), j1 = Math.floor(Math.max(y1, y2) / this.cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const k = key(i, j);
        const list = this.grid.get(k);
        if (list) list.push(s);
        else this.grid.set(k, [s]);
      }
    }
  }

  contains(x: number, y: number): boolean {
    if (x < this.bbox[0] || x > this.bbox[2] || y < this.bbox[1] || y > this.bbox[3]) return false;
    let inside = false;
    for (const r of this.rings) if (pointInRing(r, x, y)) inside = !inside;
    return inside;
  }

  /** 境界までの距離（limit より遠ければ Infinity）。 */
  edgeDistance(x: number, y: number, limit = Infinity): number {
    const ci = Math.floor(x / this.cell);
    const cj = Math.floor(y / this.cell);
    const maxRing = Number.isFinite(limit) ? Math.ceil(limit / this.cell) + 1 : Infinity;
    let best = Infinity;
    const seen = new Set<number>();
    for (let ring = 0; ring <= maxRing; ring++) {
      for (let i = ci - ring; i <= ci + ring; i++) for (let j = cj - ring; j <= cj + ring; j++) {
        if (Math.max(Math.abs(i - ci), Math.abs(j - cj)) !== ring) continue;
        const list = this.grid.get(key(i, j));
        if (!list) continue;
        for (const s of list) {
          if (seen.has(s)) continue;
          seen.add(s);
          const d = segDist(x, y, this.segs[s], this.segs[s + 1], this.segs[s + 2], this.segs[s + 3]);
          if (d < best) best = d;
        }
      }
      // 次の輪のマスはどれも ring × cell より遠い
      if (best <= ring * this.cell) break;
      if (ring > 4096) break;
    }
    return best <= limit ? best : Infinity;
  }

  /** 範囲の中に一様に n 点（棄却法）。 */
  randomPoints(n: number, rnd: () => number): { x: Float64Array; y: Float64Array } {
    const x = new Float64Array(n);
    const y = new Float64Array(n);
    const [a, b, c, d] = this.bbox;
    let k = 0;
    let tries = 0;
    while (k < n) {
      const px = a + rnd() * (c - a);
      const py = b + rnd() * (d - b);
      if (this.contains(px, py)) {
        x[k] = px;
        y[k] = py;
        k++;
      }
      if (++tries > n * 10000) throw new TooBig("範囲が細すぎるため、点を配置できない");
    }
    return { x, y };
  }
}

const key = (i: number, j: number) => (i + 1048576) * 2097152 + (j + 1048576);

function pointInRing(r: Ring, x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segDist(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1, dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - x1) * dx + (py - y1) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

/** 近い組（i < j、距離 r 以下）。 */
export interface Pairs { i: Int32Array; j: Int32Array; d: Float64Array; length: number }

/**
 * 距離 r 以下の組を全部（格子で探す）。組が limit を超えたら TooBig。
 */
export function pairsWithin(xs: ArrayLike<number>, ys: ArrayLike<number>, r: number, limit = 20_000_000): Pairs {
  const n = xs.length;
  let cap = Math.max(1024, n * 8);
  let I = new Int32Array(cap), J = new Int32Array(cap), D = new Float64Array(cap);
  let m = 0;
  if (!(r > 0) || n < 2) return { i: I.subarray(0, 0), j: J.subarray(0, 0), d: D.subarray(0, 0), length: 0 };
  const cells = new Map<number, number[]>();
  for (let k = 0; k < n; k++) {
    const c = key(Math.floor(xs[k] / r), Math.floor(ys[k] / r));
    const list = cells.get(c);
    if (list) list.push(k);
    else cells.set(c, [k]);
  }
  const r2 = r * r;
  for (let a = 0; a < n; a++) {
    const ci = Math.floor(xs[a] / r), cj = Math.floor(ys[a] / r);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
      const list = cells.get(key(ci + di, cj + dj));
      if (!list) continue;
      for (const b of list) {
        if (b <= a) continue;
        const dx = xs[a] - xs[b], dy = ys[a] - ys[b];
        const d2 = dx * dx + dy * dy;
        if (d2 > r2) continue;
        if (m === cap) {
          if (cap >= limit) throw new TooBig(`近い組が ${limit.toLocaleString("ja-JP")} を超過。距離を短くするか、範囲・期間を絞る`);
          cap = Math.min(limit, cap * 2);
          const I2 = new Int32Array(cap), J2 = new Int32Array(cap), D2 = new Float64Array(cap);
          I2.set(I);
          J2.set(J);
          D2.set(D);
          [I, J, D] = [I2, J2, D2];
        }
        I[m] = a;
        J[m] = b;
        D[m] = Math.sqrt(d2);
        m++;
      }
    }
  }
  return { i: I.subarray(0, m), j: J.subarray(0, m), d: D.subarray(0, m), length: m };
}

/** 並び xs（昇順）の中で v 以上の最初の位置。 */
export function lowerBound(xs: ArrayLike<number>, v: number): number {
  let lo = 0, hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 並び xs（昇順）の中で v より大きい最初の位置。 */
export function upperBound(xs: ArrayLike<number>, v: number): number {
  let lo = 0, hi = xs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (xs[mid] <= v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
