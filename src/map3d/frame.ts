// 3D マップの座標: 場面の真ん中のまわりの m（x は東、y は北、z は海抜の高さ）。平面の地図（Web メルカトル）を、真ん中の緯度で
// 縮めて m にする（真ん中から南北に離れるほど大きさがずれる。遠く離れた所を見るときは真ん中を取り直す）。DOM なし。
import { WORLD } from "../map/world";

export const HALF = WORLD / 2;
const R = 6378137;

export interface Frame {
  /** 真ん中（Web メルカトル）。 */
  x: number;
  y: number;
  /** Web メルカトルの 1 m が、真ん中の緯度の地面で何 m か。 */
  k: number;
}

/** 真ん中（Web メルカトル）→ 場面。極の近くは大きさが 0 に近づくので、緯度 85° までの大きさ。 */
export function frameAt(x: number, y: number): Frame {
  return { x, y, k: Math.max(0.087, 1 / Math.cosh(y / R)) };
}
export const toLocal = (f: Frame, x: number, y: number): [number, number] => [(x - f.x) * f.k, (y - f.y) * f.k];
export const toMap = (f: Frame, x: number, y: number): [number, number] => [x / f.k + f.x, y / f.k + f.y];

/** 場面の真ん中を取り直すほど離れたか（大きさのずれが 1 割を超えるか、2,000 km より遠い）。 */
export function farFrom(f: Frame, x: number, y: number): boolean {
  const k = frameAt(x, y).k;
  return Math.abs(k / f.k - 1) > 0.1 || Math.hypot(x - f.x, y - f.y) * f.k > 2_000_000;
}

/** タイル（z・x・y。Web メルカトルの普通の区切り）の範囲 [西, 南, 東, 北]（Web メルカトル）。 */
export function tileBox(z: number, x: number, y: number): [number, number, number, number] {
  const s = WORLD / 2 ** z;
  return [-HALF + x * s, HALF - (y + 1) * s, -HALF + (x + 1) * s, HALF - y * s];
}
