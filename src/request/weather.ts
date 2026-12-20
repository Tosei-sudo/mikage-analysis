// 依頼の日の天気（光学）: 雲量が優先度に何をするか（MIKAGE の mikage/core/request/weather.py のうち雲量の段のところ）。
// 範囲の雲量（予報の格子点の平均、撮像時刻の予報）は撮像計画の予報の移植（src/orbit/weather.ts）が入ったら足す。DOM なし。
import { clampPriority } from "./model";
import { floorDiv } from "./py";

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
