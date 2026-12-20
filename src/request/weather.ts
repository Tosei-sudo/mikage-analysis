// 依頼の日の天気（光学）: 範囲の雲量と、それが優先度に何をするか（MIKAGE の mikage/core/request/weather.py を移したもの）。
// 範囲の雲量は予報の格子点（0.25°）の平均。軌道があればパスの時刻の予報（前後の予報を時刻の近さで按分、src/orbit/weather.ts の cloudAt）、
// なければその日の日中（地方時 9〜15 時）の平均。DOM なし。
import { type CloudSeries, GRID, cloudAt, keyOf } from "../orbit/weather";
import { type ImagingRequest, bboxOf, centerOf, clampPriority, inRings } from "./model";
import { type Day, dayBounds, floorDiv } from "./py";

/** 雲量の 10 の位: 0〜9 % → 0 … 90 % 以上 → 9。 */
export const cloudStep = (cover: number): number => Math.trunc(Math.min(9, Math.max(0, Math.floor(cover / 10))));

/** 優先度の 1 の位を雲量の段に（予報がなければそのまま）。 */
export function withCloud(priority: number, cover: number | null): number {
  if (cover === null) return clampPriority(priority);
  return clampPriority(floorDiv(priority, 10) * 10 + cloudStep(cover));
}

/** request id → その日の雲量（予報なしは null）と、撮像時刻の雲量（いちばん雲の少ないパス）の依頼（timed）。 */
export interface Clouds {
  values: Map<string, number | null>;
  timed: Set<string>;
}

export const noClouds = (): Clouds => ({ values: new Map(), timed: new Set() });

// ---------------------------------------------------------------- 範囲の雲量（予報の格子点）

/** 雲量を見る地方時（太陽時）。 */
export const DAYLIGHT: readonly [number, number] = [9, 15];
/** 1 つの範囲で予報を聞く格子点の最多。 */
export const MOST_POINTS = 25;

/** 小数 6 桁に（Python の round(x, 6)。格子点は 0.25 の倍数なので丸めの向きは問わない）。 */
const round6 = (x: number): number => Number(x.toFixed(6));

/** 範囲の雲量を表す場所（経度・緯度）: 範囲の中の格子点（0.25°）、なければ真ん中。 */
export function placesOf(req: ImagingRequest): [number, number][] {
  const box = bboxOf(req.rings);
  const middle = centerOf(req.rings);
  if (box === null || middle === null) return [];
  const [w, s, e, n] = box;
  let points: [number, number][] = [];
  let x = Math.ceil(w / GRID) * GRID;
  while (x <= e + 1e-9) {
    let y = Math.ceil(s / GRID) * GRID;
    while (y <= n + 1e-9) {
      if (inRings(req.rings, x, y)) points.push([round6(x), round6(y)]);
      y += GRID;
    }
    x += GRID;
  }
  if (!points.length) return [middle];
  if (points.length > MOST_POINTS) {
    const step = points.length / MOST_POINTS;
    points = Array.from({ length: MOST_POINTS }, (_, i) => points[Math.trunc(i * step)]);
  }
  return points;
}

/** その日の日中（地方時 hours[0]〜hours[1] 時）の範囲の雲量の平均（%。予報がなければ null）。 */
export function daytimeCloud(req: ImagingRequest, forecasts: ReadonlyMap<string, CloudSeries>, day: Day,
  hours: readonly [number, number] = DAYLIGHT): number | null {
  const [first] = dayBounds(day);
  const values: number[] = [];
  for (const [lon, lat] of placesOf(req)) {
    const series = forecasts.get(keyOf([lon, lat]));
    if (series === undefined) continue;
    // 地方時 = UTC + 経度 / 15 時。JST の日は前の日の 15 時（UTC）から
    const utcMidnight = first + 9 * 3600000;
    const shift = (lon / 15) * 3600000;
    for (let h = hours[0]; h <= hours[1] + 1e-9; h += 1) {
      const v = cloudAt(series, utcMidnight + h * 3600000 - shift);
      if (v !== null && Number.isFinite(v)) values.push(v);
    }
  }
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

/** ある時刻の範囲の雲量の平均（%。予報の時刻の間は時刻の近さで按分。予報がなければ null）。 */
export function cloudWhen(req: ImagingRequest, forecasts: ReadonlyMap<string, CloudSeries>, ms: number): number | null {
  const values: number[] = [];
  for (const place of placesOf(req)) {
    const series = forecasts.get(keyOf(place));
    const v = series !== undefined ? cloudAt(series, ms) : null;
    if (v !== null && Number.isFinite(v)) values.push(v);
  }
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}
