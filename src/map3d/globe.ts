// 3D マップの地球の丸み: 場面の平らな座標（frame.ts。真ん中のまわりの Web メルカトルを m にしたもの + 海抜の高さ）を、真ん中の地面に
// 立てた軸（x は東、y は北、z は上。原点は真ん中の海面）で見た、球の上の位置にする。形はどれも平らな座標で作っておき、描くときに GPU で
// 曲げる（GLSL の bend）。押した所・ラベル・タイルの選び方は、同じ式を CPU で。DOM なし。
import type { Frame } from "./frame";

/** 地球の半径（m。Web メルカトルと同じ球）。 */
export const R = 6378137;
export type V3 = [number, number, number];

/** 真ん中の緯度の値（曲げるときに毎回使う）。 */
export interface Bend {
  /** 場面の 1 m が、経度（Web メルカトルの縦も）の何ラジアンか。 */
  rate: number;
  /** 真ん中の、Web メルカトルの縦（ラジアン）・緯度の sin と cos。 */
  y0: number;
  sin0: number;
  cos0: number;
}
export function bendOf(f: Frame): Bend {
  const y0 = f.y / R;
  return { rate: 1 / (f.k * R), y0, sin0: Math.tanh(y0), cos0: 1 / Math.cosh(y0) };
}

/** 場面の点の真上の向き（単位ベクトル）と、海面の下がり（1 - 上向きの成分。近くでも桁落ちしないように）。 */
function normal(b: Bend, x: number, y: number): [number, number, number] {
  const [dl, dy] = [x * b.rate, y * b.rate];
  const t = Math.sinh(dy / 2) / Math.cosh(b.y0 + dy / 2);
  const w = 1 + t * t;
  const cos = 1 / Math.cosh(b.y0 + dy);
  const s = Math.sin(dl / 2);
  const q = 2 * s * s * cos;
  return [cos * Math.sin(dl), (2 * t) / w + q * b.sin0, (2 * t * t) / w + q * b.cos0];
}

/** 平らな場面の点（z は海抜の高さ）→ 球の上。 */
export function bend(b: Bend, x: number, y: number, z: number): V3 {
  const [e, n, drop] = normal(b, x, y);
  return [(R + z) * e, (R + z) * n, z - (R + z) * drop];
}

/** 真上の向き。 */
export function upAt(b: Bend, x: number, y: number): V3 {
  const [e, n, drop] = normal(b, x, y);
  return [e, n, 1 - drop];
}

/** その場の東・北・上の向き。 */
export function axesAt(b: Bend, x: number, y: number): { east: V3; north: V3; up: V3 } {
  const up = upAt(b, x, y);
  const dl = x * b.rate;
  const [s, c] = [Math.sin(dl), Math.cos(dl)];
  // 経度の向き: 真ん中の軸で見た (cos dl, -sin0 sin dl... ) = 自転の向き
  const east: V3 = [c, b.sin0 * s, -b.cos0 * s];
  const north: V3 = [up[1] * east[2] - up[2] * east[1], up[2] * east[0] - up[0] * east[2], up[0] * east[1] - up[1] * east[0]];
  return { east, north, up };
}

/** 球の上・空の点 → 平らな場面の点（z は海抜の高さ）。真ん中の反対側では x が ±半周。 */
export function unbend(b: Bend, p: V3): V3 {
  const c = p[2] + R;
  const r = Math.hypot(p[0], p[1], c);
  // 海抜の高さ（近くでも桁落ちしないように、差の積で）
  const z = (p[0] * p[0] + p[1] * p[1] + p[2] * (p[2] + 2 * R)) / (r + R);
  const [e, n, u] = [p[0] / r, p[1] / r, c / r];
  const sin = Math.max(-1 + 1e-12, Math.min(1 - 1e-12, n * b.cos0 + u * b.sin0));
  const dl = Math.atan2(e, u * b.cos0 - n * b.sin0);
  return [dl / b.rate, (Math.atanh(sin) - b.y0) / b.rate, z];
}

/** 視線（o から単位の向き d）が、海抜 z の球に当たるまでの長さ（手前。当たらなければ null）。 */
export function strike(o: V3, d: V3, z: number): number | null {
  const [cx, cy, cz] = [o[0], o[1], o[2] + R];
  const half = cx * d[0] + cy * d[1] + cz * d[2];
  const high = (o[0] * o[0] + o[1] * o[1] + o[2] * (o[2] + 2 * R)) - z * (2 * R + z);
  const disc = half * half - high;
  if (disc < 0) return null;
  const t = high > 0 ? -half - Math.sqrt(disc) : -half + Math.sqrt(disc);
  return t >= 0 ? t : null;
}

/** 目の高さ high（m）から、海抜 top の先の端が見えなくなる角度（地球の中心で。ラジアン）。 */
export const horizonAngle = (high: number, top = 0): number => Math.acos(R / (R + Math.max(0, high))) + Math.acos(R / (R + Math.max(0, top)));

/** GLSL の bend（平らな場面の点 → 球の上）と、その場の真上の向き。uBend = (rate, y0, sin0, cos0)。 */
export const BEND_GLSL = /* glsl */ `
#define RADIUS ${R.toFixed(1)}
uniform highp vec4 uBend;
// 小さい値でも桁落ちしない sin・sinh
highp float sinS(highp float x) {
  if (abs(x) > 0.3) return sin(x);
  highp float q = x * x;
  return x * (1.0 - q / 6.0 * (1.0 - q / 20.0 * (1.0 - q / 42.0)));
}
highp float sinhS(highp float x) {
  highp float q = x * x;
  if (abs(x) > 0.5) return 0.5 * (exp(x) - exp(-x));
  return x * (1.0 + q / 6.0 * (1.0 + q / 20.0 * (1.0 + q / 42.0)));
}
highp float coshS(highp float x) { return 0.5 * (exp(x) + exp(-x)); }
// xy: 真上の向きの東・北、z: 海面の下がり
highp vec3 bendN(highp vec2 p) {
  highp vec2 d = p * uBend.x;
  highp float t = sinhS(d.y * 0.5) / coshS(uBend.y + d.y * 0.5);
  highp float w = 1.0 + t * t;
  highp float c = 1.0 / coshS(uBend.y + d.y);
  highp float s = sinS(d.x * 0.5);
  highp float q = 2.0 * s * s * c;
  return vec3(c * sinS(d.x), 2.0 * t / w + q * uBend.z, 2.0 * t * t / w + q * uBend.w);
}
highp vec3 bend(highp vec3 p) {
  highp vec3 n = bendN(p.xy);
  highp float r = RADIUS + p.z;
  return vec3(r * n.xy, p.z - r * n.z);
}
highp vec3 bendUp(highp vec2 p) {
  highp vec3 n = bendN(p);
  return vec3(n.xy, 1.0 - n.z);
}
`;
