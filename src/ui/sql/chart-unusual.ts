// いつもと違うに印（2026-12-19 第 4 弾）: 時系列の値の「ふだんの幅」と、その外の点。DOM なし（単体テストが読む）。
// ふだんの幅 = 平均 ± k × 標準偏差。全体（グラフに出ているすべての点）・同じ曜日・同じ月（ほかの年）の 3 通り。
// 同じ曜日・同じ月は、その点を除いた同じ曜日（月）の点から（自分の値で幅が広がらないように）。点が足りなければ幅なし。
import { msAt, msOfText, partsOf } from "../../core/zone";

export type UnusualBy = "all" | "weekday" | "month";
export const UNUSUAL_BY: [UnusualBy, string][] = [["all", "全体の平均から"], ["weekday", "同じ曜日の平均から"], ["month", "同じ月の平均から（ほかの年）"]];
export const isUnusualBy = (v: unknown): v is UnusualBy => UNUSUAL_BY.some(([k]) => k === v);
/** 幅（標準偏差の何倍）の選べる値。 */
export const UNUSUAL_K = [1.5, 2, 2.5, 3] as const;

export interface UnusualOpt {
  by: UnusualBy;
  /** 標準偏差の何倍の外を「いつもと違う」に（既定 2）。 */
  k: number;
}

export interface Unusual {
  /** 点ごとのふだんの幅（決められない点は null）。 */
  lo: (number | null)[];
  hi: (number | null)[];
  /** 点ごと: 1 多い、-1 少ない、0 ふだんどおり（幅のない点も 0）。 */
  flag: (-1 | 0 | 1)[];
  /** いつもと違う点の数。 */
  count: number;
  /** 実際に使った比べ方（日時でない横軸では全体）。 */
  by: UnusualBy;
}

/** 「全体」で幅を出す点の数の下限。 */
export const MIN_ALL = 5;
/** 同じ曜日・同じ月で、その点のほかに要る点の数。 */
export const MIN_SAME = 2;

/** 読める決め方（なければ undefined）。 */
export function unusualOptOf(v: unknown): UnusualOpt | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  if (!isUnusualBy(o.by)) return undefined;
  const k = typeof o.k === "number" && Number.isFinite(o.k) ? Math.min(4, Math.max(1, o.k)) : 2;
  return { by: o.by, k };
}

function meanSd(v: number[]): [number, number] {
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = v.length > 1 ? Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1)) : 0;
  return [m, sd];
}

/** 曜日（月曜 0）・月（1〜12）。時刻の表示の時刻で。 */
function keyOf(ms: number, by: "weekday" | "month"): number {
  const p = partsOf(ms);
  if (by === "month") return p.month;
  return (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7;
}

/**
 * 点（ys）のふだんの幅と印。times は点の日時（ミリ秒。日時でなければ NaN）。
 * 値がすべて 0 以上なら、幅の下は 0 より下にしない（件数が負になることはない）。
 */
export function unusualOf(times: number[], ys: number[], opt: UnusualOpt): Unusual {
  const n = ys.length;
  const timed = times.length === n && n > 0 && times.every((t) => Number.isFinite(t));
  const by: UnusualBy = opt.by !== "all" && timed ? opt.by : "all";
  const lo: (number | null)[] = Array(n).fill(null);
  const hi: (number | null)[] = Array(n).fill(null);
  const ok = ys.map((y) => Number.isFinite(y));
  const nonNeg = ys.every((y, i) => !ok[i] || y >= 0);
  const put = (i: number, m: number, sd: number) => {
    lo[i] = nonNeg ? Math.max(0, m - opt.k * sd) : m - opt.k * sd;
    hi[i] = m + opt.k * sd;
  };
  if (by === "all") {
    const v = ys.filter((_y, i) => ok[i]);
    if (v.length >= MIN_ALL) {
      const [m, sd] = meanSd(v);
      for (let i = 0; i < n; i++) put(i, m, sd);
    }
  } else {
    const keys = times.map((t) => keyOf(t, by));
    const groups = new Map<number, number[]>();
    keys.forEach((k, i) => { if (ok[i]) (groups.get(k) ?? groups.set(k, []).get(k)!).push(i); });
    for (let i = 0; i < n; i++) {
      const others = (groups.get(keys[i]) ?? []).filter((j) => j !== i).map((j) => ys[j]);
      if (others.length < MIN_SAME) continue;
      const [m, sd] = meanSd(others);
      put(i, m, sd);
    }
  }
  let count = 0;
  const flag = ys.map((y, i): -1 | 0 | 1 => {
    if (!ok[i] || lo[i] === null || hi[i] === null) return 0;
    // 幅が 0（ふだんの値がすべて同じ）のときも、違う値は印に
    const f = y > hi[i]! + 1e-9 ? 1 : y < lo[i]! - 1e-9 ? -1 : 0;
    if (f) count++;
    return f;
  });
  return { lo, hi, flag, count, by };
}

/** 項目の文字の日時（「2026-11-03」「2026-11-03 09:00」、月ごとの「2026-11」、四半期の「2026-Q4」。ほかは NaN）。 */
export function labelTime(label: string): number {
  if (/^\d{4}-\d{2}-\d{2}/.test(label)) return msOfText(label.slice(0, 19)) ?? NaN;
  const m = /^(\d{4})-(\d{2})$/.exec(label);
  if (m) return msAt(Number(m[1]), Number(m[2]), 1);
  const q = /^(\d{4})-Q([1-4])$/.exec(label);
  if (q) return msAt(Number(q[1]), (Number(q[2]) - 1) * 3 + 1, 1);
  return NaN;
}

/** 吹き出しの文字（「多い（ふだん 12〜30）」）。fmt は数の書き方。 */
export function unusualText(u: Unusual, i: number, fmt: (v: number) => string): string {
  const f = u.flag[i];
  if (!f || u.lo[i] === null || u.hi[i] === null) return "";
  return `${f > 0 ? "多い" : "少ない"}（ふだん ${fmt(u.lo[i]!)}〜${fmt(u.hi[i]!)}）`;
}

/** 比べ方の短い名前（注記）。 */
export const unusualByName = (by: UnusualBy) => (by === "weekday" ? "同じ曜日" : by === "month" ? "同じ月" : "全体");
