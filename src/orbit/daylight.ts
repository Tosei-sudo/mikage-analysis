// 日照域: 太陽高度で地図を塗り分け、昼夜の境目と太陽高度の線を引く。地点の太陽高度は SQL の関数 SUN_ELEVATION でも出す。
// 太陽の向きは撮像計画と同じ計算（earth.ts）。地面は地球の丸みだけを見る（山・建物の影と、大気の屈折は入れない。暦の
// 日の出・日の入りは屈折と太陽の大きさを入れた時刻なので、東京の冬で 5 分ほど違う）。DOM なし（単体テストが読む）。
import { latOf, lonOf, type Painted } from "../map/raster";
import { DEG, RAD, type Vec, eciToEcf, gstime, julian, sunElevation, sunPosition, unit } from "./earth";
import { DAY_ONLY, msOfArg, pointArgs } from "./point-args";

/** 太陽の向き（地球に固定した座標の単位ベクトル）。地点の真上の向きとの内積が、太陽高度の sin。 */
export function sunVector(ms: number): Vec {
  const jd = julian(ms);
  return unit(eciToEcf(sunPosition(jd), gstime(jd)));
}

/** 太陽高度が h 度の線（経度・緯度の n + 1 点の閉じた輪）: 太陽の真下の点から 90 − h 度の円。 */
export function sunLine(ms: number, h: number, n = 720): [number, number][] {
  const s = sunVector(ms);
  // 太陽の向きに垂直な 2 つの向き（太陽は南北の回帰線の間にいるので、s の東西の向きは 0 にならない）
  const a = unit([-s[1], s[0], 0]);
  const b: Vec = [s[1] * a[2] - s[2] * a[1], s[2] * a[0] - s[0] * a[2], s[0] * a[1] - s[1] * a[0]];
  const along = Math.sin(h * RAD);
  const across = Math.cos(h * RAD);
  return Array.from({ length: n + 1 }, (_x, i): [number, number] => {
    const t = ((i % n) / n) * 2 * Math.PI;
    const [x, y, z] = [0, 1, 2].map((k) => along * s[k] + across * (Math.cos(t) * a[k] + Math.sin(t) * b[k]));
    return [Math.atan2(y, x) * DEG, Math.asin(Math.max(-1, Math.min(1, z))) * DEG];
  });
}

/** 塗る色（紺）と濃さ: 下限までの低い太陽・日の入りの直後・夜（太陽高度 DARK 度から下）。 */
const NAVY = [15, 23, 60];
const LOW_ALPHA = 0.13;
const DUSK_ALPHA = 0.3;
const NIGHT_ALPHA = 0.52;
const DARK = -12;
/** 日の入りから夜までの濃さの段。 */
const STEPS = 64;
/** 凡例の色（白い地図の上の見え方）。 */
export const SUN_COLORS = { day: "#ffffff", low: "#dfe1e7", night: "#8a90a8" };

const pixel = (alpha: number): number => ((Math.round(alpha * 255) << 24) | (NAVY[2] << 16) | (NAVY[1] << 8) | NAVY[0]) >>> 0;
const LOW = pixel(LOW_ALPHA);
const NIGHT = Uint32Array.from({ length: STEPS + 1 }, (_x, i) => pixel(DUSK_ALPHA + ((NIGHT_ALPHA - DUSK_ALPHA) * i) / STEPS));

/** ms の日照域の画像: 太陽高度 min 度以上は透明、0〜min 度は薄く、0 度未満は低いほど濃く。 */
export function sunImage(ms: number, min: number): Painted {
  const s = sunVector(ms);
  const day = Math.sin(min * RAD);
  const dark = Math.sin(DARK * RAD);
  return {
    // 画素ごとに sin(太陽高度) = sin(緯度)・s.z + cos(緯度)・(cos(経度)・s.x + sin(経度)・s.y)。後ろの括弧は列ごとに 1 回
    paint(box, w, h) {
      const out = new Uint32Array(w * h);
      const [x0, y0, x1, y1] = box;
      const column = Float64Array.from({ length: w }, (_x, i) => {
        const lon = lonOf(x0 + ((x1 - x0) * (i + 0.5)) / w) * RAD;
        return Math.cos(lon) * s[0] + Math.sin(lon) * s[1];
      });
      for (let j = 0, k = 0; j < h; j++) {
        const lat = latOf(y1 - ((y1 - y0) * (j + 0.5)) / h) * RAD;
        const base = Math.sin(lat) * s[2];
        const cos = Math.cos(lat);
        for (let i = 0; i < w; i++, k++) {
          const v = base + cos * column[i];
          if (v < 0) out[k] = NIGHT[v <= dark ? STEPS : Math.floor((v / dark) * STEPS)];
          else if (v < day) out[k] = LOW;
        }
      }
      return new Uint8ClampedArray(out.buffer);
    },
  };
}

/** 日付のその地点の、太陽がいちばん高いとき（南中）の太陽高度。 */
function highest(lat: number, lon: number, day: string): number | null {
  const noon = Date.parse(`${day}T12:00:00Z`);
  if (!Number.isFinite(noon)) return null;
  // 太陽の真下の緯度は 1 日に 0.4 度しか動かないので、その経度の正午の値で足りる
  return 90 - Math.abs(lat - Math.asin(sunVector(noon - lon * 240_000)[2]) * DEG);
}

/**
 * SQL の SUN_ELEVATION(形状[, 日時])・SUN_ELEVATION(経度, 緯度[, 日時]): 地点（形なら範囲の中心）の太陽高度（度。0.01 度まで。夜は負）。
 * 日時を書かなければ今。日付だけ（YYYY-MM-DD）はその日の南中（太陽がいちばん高いとき）。日時が NULL・読めないものは NULL。
 */
export function sunElevationOf(now: number, ...args: unknown[]): number | null {
  const at = pointArgs(args);
  if (!at) return null;
  const { lon, lat, when } = at;
  const day = typeof when === "string" ? DAY_ONLY.exec(when.trim()) : null;
  const ms = when === undefined ? now : day ? 0 : msOfArg(when);
  const h = ms === null ? null : day ? highest(lat, lon, day[0]) : sunElevation([lon, lat], ms);
  return h === null || !Number.isFinite(h) ? null : Math.round(h * 100) / 100;
}
