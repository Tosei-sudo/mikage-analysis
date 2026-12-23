// 3D マップの幕・立体・浮いた面の三角形と、線の並び（場面の座標。DOM・WebGL なし）。
import type SimpleGeometry from "ol/geom/SimpleGeometry";
import { ShapeUtils, Vector2 } from "three";
import { newell } from "../b3d/shape";

export type P3 = [number, number, number];

/** 三角形の置き場: 位置（3 つずつ）・陰影（頂点ごと。1 が元の色）・濃さ・持ち主（記録の番号）。 */
export class Faces {
  readonly at: number[] = [];
  readonly shade: number[] = [];
  readonly fade: number[] = [];
  readonly owner: number[] = [];

  tri(a: P3, b: P3, c: P3, shade: number, fade: number, owner: number): void {
    this.at.push(...a, ...b, ...c);
    for (let i = 0; i < 3; i++) {
      this.shade.push(shade);
      this.fade.push(fade);
      this.owner.push(owner);
    }
  }

  /**
   * 上から見て長い辺（most m より）を真ん中で分けて、細かい三角形に（地球の丸みに沿うように）。分けるかどうかは辺の長さだけで
   * 決めるので、となりの三角形との間に隙間はできない。
   */
  fine(a: P3, b: P3, c: P3, most: number, shade: number, fade: number, owner: number): void {
    const long = (p: P3, q: P3) => Math.hypot(p[0] - q[0], p[1] - q[1]) > most;
    const half = (p: P3, q: P3): P3 => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2];
    const go = (x: P3, y: P3, z: P3) => this.fine(x, y, z, most, shade, fade, owner);
    const [ab, bc, ca] = [long(a, b), long(b, c), long(c, a)];
    if (ab && bc && ca) {
      const [p, q, r] = [half(a, b), half(b, c), half(c, a)];
      go(a, p, r);
      go(p, b, q);
      go(r, q, c);
      go(p, q, r);
    } else if (ab) {
      const p = half(a, b);
      go(a, p, c);
      go(p, b, c);
    } else if (bc || ca) go(b, c, a);
    else this.tri(a, b, c, shade, fade, owner);
  }

  quad(a: P3, b: P3, c: P3, d: P3, shade: number, fade: number, owner: number): void {
    this.tri(a, b, c, shade, fade, owner);
    this.tri(a, c, d, shade, fade, owner);
  }
}

/** 線の置き場: 両端と持ち主・役（形そのもの・下ろした縦線・立体の縁）。 */
export interface Seg {
  a: P3;
  b: P3;
  owner: number;
  role: "line" | "post" | "edge";
}

/** 立てた面の陰影（北西からの光。向きで明るさを変え、角が分かるように）。 */
export function sideShade(dx: number, dy: number): number {
  const l = Math.hypot(dx, dy) || 1;
  // 裏と表を区別しない（重なっても同じ明るさ）
  return 0.86 + 0.14 * Math.abs((dx - dy) / l / Math.SQRT2);
}

/** 線の下に下ろす幕（bottom は点ごとの下端）。 */
export function curtain(out: Faces, line: P3[], bottom: (p: P3) => number, fade: number, owner: number): void {
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    if (a[0] === b[0] && a[1] === b[1]) continue;
    out.quad([a[0], a[1], bottom(a)], [b[0], b[1], bottom(b)], b, a, sideShade(b[0] - a[0], b[1] - a[1]), fade, owner);
  }
}

/** 輪（閉じていれば最後の点を落とす）。 */
export function openRing(ring: P3[]): P3[] {
  const [a, b] = [ring[0], ring[ring.length - 1]];
  return ring.length > 1 && a[0] === b[0] && a[1] === b[1] && a[2] === b[2] ? ring.slice(0, -1) : ring;
}

/** 面（外の輪と穴。傾いていても、立った面でも）を三角形に。 */
export function surface(out: Faces, rings: P3[][], shade: number, fade: number, owner: number, most = Infinity): void {
  const open = rings.map(openRing).filter((r) => r.length >= 3);
  if (!open.length) return;
  // 法線のいちばん大きい軸を落とした平面で分ける（つぶれた面は三角形なし = 縁だけ）
  const n = newell(open[0]).map(Math.abs);
  const [u, v] = n[2] >= n[0] && n[2] >= n[1] ? [0, 1] : n[0] >= n[1] ? [1, 2] : [2, 0];
  const [outer, ...holes] = open.map((r) => r.map((p) => new Vector2(p[u], p[v])));
  const pts = open.flat();
  for (const [a, b, c] of ShapeUtils.triangulateShape(outer, holes)) out.fine(pts[a], pts[b], pts[c], most, shade, fade, owner);
}

const lifted = (ring: P3[], by: number): P3[] => ring.map(([x, y, z]) => [x, y, z + by]);

export interface AreaForm {
  /** 厚み（上の面まで。なければ厚みのない面）。 */
  thick: number | null;
  /** 地面まで下ろすときの下端。 */
  bottom: ((p: P3) => number) | null;
  /** 塗りの濃さ（下ろした幕・立体の側面）と、面そのものの濃さ。 */
  fade: number;
  owner: number;
  /** 三角形の辺の長さの上限（m。地球の丸みに沿うように分ける）。 */
  most?: number;
}

/** 浮いた面・下限〜上限の立体・地面までの立体と、その縁の線。 */
export function area(out: Faces, edges: Seg[], rings: P3[][], f: AreaForm): void {
  const tops = f.thick ? rings.map((r) => lifted(r, f.thick!)) : rings;
  // 透けて重なる順: 下の面・側面・上の面（見下ろすので、上の面がいちばん手前）
  if (f.thick && !f.bottom) surface(out, rings, 0.8, f.fade, f.owner, f.most);
  const line = (ring: P3[], role: Seg["role"]): void => {
    for (let i = 1; i < ring.length; i++) edges.push({ a: ring[i - 1], b: ring[i], owner: f.owner, role });
  };
  for (const [i, r] of tops.entries()) {
    line(r, "line");
    if (f.bottom) curtain(out, r, f.bottom, f.fade, f.owner);
    else if (f.thick) {
      const low = rings[i];
      const under = new Map(r.map((p, k) => [p, low[k][2]]));
      curtain(out, r, (p) => under.get(p)!, f.fade, f.owner);
      line(low, "edge");
    }
  }
  surface(out, tops, 1, f.fade, f.owner, f.most);
}

/** 線を、長さ most より短い区切りに分ける（地面からの高さで置く線が、山や谷をまたがないように）。 */
export function split(line: P3[], most: number, cap = 400): P3[] {
  const total = line.reduce((s, p, i) => (i ? s + Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]) : 0), 0);
  const step = Math.max(most, total / cap);
  const out: P3[] = [line[0]];
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1], line[i]];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
    for (let k = 1; k <= n; k++) out.push(k === n ? b : [a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n, a[2] + ((b[2] - a[2]) * k) / n]);
  }
  return out;
}

/** 視線と三角形（at の i から 9 つ）の交わり。当たらなければ Infinity。 */
export function cross(o: P3, d: P3, at: ArrayLike<number>, i: number): number {
  const [ax, ay, az] = [at[i], at[i + 1], at[i + 2]];
  const [e1x, e1y, e1z] = [at[i + 3] - ax, at[i + 4] - ay, at[i + 5] - az];
  const [e2x, e2y, e2z] = [at[i + 6] - ax, at[i + 7] - ay, at[i + 8] - az];
  const [px, py, pz] = [d[1] * e2z - d[2] * e2y, d[2] * e2x - d[0] * e2z, d[0] * e2y - d[1] * e2x];
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-9) return Infinity;
  const [tx, ty, tz] = [o[0] - ax, o[1] - ay, o[2] - az];
  const u = (tx * px + ty * py + tz * pz) / det;
  if (u < 0 || u > 1) return Infinity;
  const [qx, qy, qz] = [ty * e1z - tz * e1y, tz * e1x - tx * e1z, tx * e1y - ty * e1x];
  const v = (d[0] * qx + d[1] * qy + d[2] * qz) / det;
  if (v < 0 || u + v > 1) return Infinity;
  const t = (e2x * qx + e2y * qy + e2z * qz) / det;
  return t > 0 ? t : Infinity;
}

/** 形の部分ごとの輪・線（場面の座標。z は座標の順の高さ）。線は部分 1 つに 1 本、面は外の輪と穴。 */
export function partsOf(g: SimpleGeometry, z: number[], at: (x: number, y: number, lead: number) => [number, number]): P3[][][] {
  const flat = g.getFlatCoordinates();
  let k = 0;
  const point = (c: number[]): P3 => [...at(c[0], c[1], flat[0]), z[k++] ?? 0];
  const c = g.getCoordinates() as unknown;
  const type = g.getType();
  if (type === "LineString") return [[(c as number[][]).map(point)]];
  if (type === "MultiLineString") return (c as number[][][]).map((l) => [l.map(point)]);
  if (type === "Polygon") return [(c as number[][][]).map((r) => r.map(point))];
  return (c as number[][][][]).map((p) => p.map((r) => r.map(point)));
}
