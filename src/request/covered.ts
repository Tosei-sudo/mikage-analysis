// 依頼の範囲のうち撮像済み・撮像待ちのところ（MIKAGE の mikage/core/request/covered.py のうち日次の計算が使うところ）。
// 期間内1回・1 日 1 回・範囲の依頼だけが、前の日に撮った（出した）ところを除く。割合は範囲に散らした点で測る（軌道での割り当てを移すときに足す）。
// DOM なし。
import { type ImagingRequest, timesOf } from "./model";
import { dayParts } from "./py";

/** 撮れたとする範囲の割合（撮像計画の目標と同じ）。 */
export const GOAL = 0.95;

/** 依頼の範囲のうち撮像済み（taken）と、前の日に出してまだ照合していない撮像待ち（waiting）の外形。 */
export interface Covered {
  taken: number[][][][];
  waiting: number[][][][];
  waitingDays: string[];
}

export const newCovered = (): Covered => ({ taken: [], waiting: [], waitingDays: [] });

export const isArea = (r: ImagingRequest): boolean => r.shapeKind !== "点" && r.rings.length > 0;

/** 撮った範囲を後の日に除くか: 期間内1回・1 日 1 回・範囲。 */
export const subtracts = (r: ImagingRequest): boolean => r.achieve === "期間内1回" && timesOf(r)[1] <= 1 && isArea(r);

/** 撮像済みと、それ以外の撮像待ち（範囲の割合 0〜1）。 */
export interface Shares {
  taken: number;
  waiting: number;
}

export const noShares = (): Shares => ({ taken: 0, waiting: 0 });
export const both = (s: Shares): number => s.taken + s.waiting;

export const percent = (share: number): number => Math.trunc(Math.floor(share * 100 + 0.5));

/** "2026-11-10" → 「11/10」。 */
export function shortDay(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const [, m, d] = dayParts(day);
  return `${m}/${d}`;
}
