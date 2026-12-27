// 日照域（試作）: 太陽高度で地図を塗り分け、昼夜の境目と太陽高度の線を引く。計算は撮像計画と同じ earth.ts。
import { DEG, RAD, eciToEcf, gstime, julian, sunPosition, unit } from "./earth";

/** 太陽の真下の点の向き（地球に固定した向き。測地の上向きと内積を取ると sin 高度）。 */
export const sunVector = (ms: number) => { const jd = julian(ms); return unit(eciToEcf(sunPosition(jd), gstime(jd))); };

/** 太陽高度が h 度の線（太陽の真下の点から 90 − h 度の円）。 */
export function sunLine(ms: number, h: number, n = 720): [number, number][] {
  const s = sunVector(ms);
  const a = unit(Math.abs(s[2]) < 0.9 ? [-s[1], s[0], 0] : [1, 0, 0]);
  const b = [s[1] * a[2] - s[2] * a[1], s[2] * a[0] - s[0] * a[2], s[0] * a[1] - s[1] * a[0]];
  const [c, r] = [Math.sin(h * RAD), Math.cos(h * RAD)];
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * 2 * Math.PI;
    const p = [0, 1, 2].map((k) => c * s[k] + r * (Math.cos(t) * a[k] + Math.sin(t) * b[k]));
    return [Math.atan2(p[1], p[0]) * DEG, Math.asin(Math.max(-1, Math.min(1, p[2]))) * DEG];
  });
}

export interface Sun { ms: number; min: number }
const HALF = 20037508.342789244;
const NIGHT: [number, number, number] = [15, 23, 60];
const LOW = NIGHT;

/** Web メルカトルの範囲を w × h の画素に塗る（画素ごとに sin 高度 = A(緯度) + B(緯度)・cos(経度差)）。 */
export function paintSun(sun: Sun, box: readonly number[], w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint32Array(w * h);
  const s = sunVector(sun.ms);
  const [x0, y0, x1, y1] = box;
  const cols = Float64Array.from({ length: w }, (_, i) => { const l = ((x0 + ((x1 - x0) * (i + 0.5)) / w) / HALF) * Math.PI; return Math.cos(l) * s[0] + Math.sin(l) * s[1]; });
  const [low, dusk] = [Math.sin(sun.min * RAD), Math.sin(-12 * RAD)];
  const px = (c: number[], a: number) => ((Math.round(a * 255) << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
  const lowPx = px(LOW, 0.13);
  const night = Uint32Array.from({ length: 65 }, (_, i) => px(NIGHT, 0.3 + (0.22 * i) / 64));
  for (let j = 0, k = 0; j < h; j++) {
    const lat = Math.atan(Math.sinh(((y1 - ((y1 - y0) * (j + 0.5)) / h) / HALF) * Math.PI));
    const [a, b] = [Math.sin(lat) * s[2], Math.cos(lat)];
    for (let i = 0; i < w; i++, k++) {
      const v = a + b * cols[i];
      if (v >= low) continue;
      out[k] = v >= 0 ? lowPx : night[v <= dusk ? 64 : (v / dusk) * 64 | 0];
    }
  }
  return new Uint8ClampedArray(out.buffer);
}
