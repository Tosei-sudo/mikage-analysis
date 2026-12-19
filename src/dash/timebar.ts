// 時刻の帯と再生（第 4 弾）: ダッシュボード全体に時刻の帯を出し、▶ で 1 日ずつ（1 週・1 か月ずつ）期間を進めて、
// データのパネル（地図・グラフ・数値…）を一緒に動かす。期間は第 3 弾の期間の切り替え（データごとの日時の列）で絞る。DOM なし。
import { addDays, addMonths } from "./compare";

export type TimeStep = "day" | "week" | "month";
export const TIME_STEPS: [TimeStep, string][] = [["day", "1 日ずつ"], ["week", "1 週ずつ"], ["month", "1 か月ずつ"]];
/** 進める速さ（1 こまの間。ミリ秒）。 */
export const SPEEDS: [number, string][] = [[2000, "ゆっくり"], [1000, "ふつう"], [500, "速く"]];
/** こまの数の上限（日ずつで長い範囲は、帯のはじめを後ろに寄せる）。 */
export const MAX_STEPS = 400;

export interface TimebarSpec {
  step: TimeStep;
  /** そこまでの累計（はじめから今のこまの終わりまで）。false は今のこまだけ。 */
  cumulative: boolean;
  /** 1 こまの間（ミリ秒）。 */
  ms: number;
}

export const newTimebar = (): TimebarSpec => ({ step: "day", cumulative: false, ms: 1000 });

export function timebarOf(v: unknown): TimebarSpec | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const step = TIME_STEPS.some(([k]) => k === o.step) ? (o.step as TimeStep) : "day";
  const ms = SPEEDS.some(([k]) => k === o.ms) ? (o.ms as number) : 1000;
  return { step, cumulative: o.cumulative === true, ms };
}

/** 範囲 [lo, hi] のこま（それぞれのはじめと終わりの日。週は月曜から、月は 1 日から。最後のこまは hi まで）。 */
export function timeSteps(lo: string, hi: string, step: TimeStep): [string, string][] {
  const out: [string, string][] = [];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(lo) || !/^\d{4}-\d{2}-\d{2}$/.test(hi) || hi < lo) return out;
  let a = lo;
  if (step === "week") {
    const wd = (new Date(`${lo}T00:00:00Z`).getUTCDay() + 6) % 7;
    a = addDays(lo, -wd);
  } else if (step === "month") a = `${lo.slice(0, 8)}01`;
  while (a <= hi) {
    const next = step === "day" ? addDays(a, 1) : step === "week" ? addDays(a, 7) : addMonths(a, 1);
    const end = addDays(next, -1);
    out.push([a, end > hi ? hi : end]);
    a = next;
  }
  return out.length > MAX_STEPS ? out.slice(out.length - MAX_STEPS) : out;
}

/** こま i の期間の値（期間の切り替えの「YYYY-MM-DD~YYYY-MM-DD」。累計ははじめのこまから）。 */
export function stepPeriod(steps: [string, string][], i: number, cumulative: boolean): string {
  const s = steps[Math.max(0, Math.min(steps.length - 1, i))];
  if (!s) return "";
  return `${cumulative ? steps[0][0] : s[0]}~${s[1]}`;
}

/** 今の期間がどのこまか（なければ -1）。 */
export function stepIndex(steps: [string, string][], period: string, cumulative: boolean): number {
  return steps.findIndex((_s, i) => stepPeriod(steps, i, cumulative) === period);
}

/** こまの文字（「12 月 3 日」「12 月 1 日の週」「2026 年 12 月」）。 */
export function stepText(s: [string, string], step: TimeStep): string {
  const [y, m, d] = s[0].split("-").map(Number);
  if (step === "month") return `${y} 年 ${m} 月`;
  if (step === "week") return `${y} 年 ${m} 月 ${d} 日の週`;
  return `${y} 年 ${m} 月 ${d} 日`;
}
