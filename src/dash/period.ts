// 期間の一斉切り替え（上の欄の「すべて・今日・7 日・30 日…」）: データごとの日時の列を、選んだ期間で絞る。DOM なし（単体テストが読む）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { newSelector } from "./model";
import { DATE_PRESETS, presetRange, selectorWhere } from "./selector";

/** 上の欄のボタン（決まった範囲。ほかは「期間を指定」）。 */
export const PERIODS: [string, string][] = [["all", "すべて"], ["today", "今日"], ["7d", "7 日"], ["30d", "30 日"], ["90d", "90 日"], ["thisMonth", "今月"], ["thisYear", "今年"]];
/** 設定で選べる、はじめの期間。 */
export const PERIOD_STARTS: [string, string][] = [["", "出さない"], ...PERIODS.map(([k, l]): [string, string] => [k, `出す（はじめは${l}）`])];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** 日時の値（「YYYY-MM-DD」「YYYY-MM-DD HH:MM(:SS)」「…T…」）。 */
const TIME_TEXT = /^\d{4}-\d{2}-\d{2}([ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/;
/** 期間に使わない日時（記録を作った・変えた・消した日時。撮像・判読の日時を先に）。 */
const BOOKKEEPING = /^(CREATED|UPDATED|DELETED|EDITED|SYSTEM_REGISTERED|REGISTERED)_|_(CREATED|UPDATED|DELETED|EDITED)(_|$)|^(CREATED|UPDATED|DELETED|LAST_EDITED)/i;

/** 期間の値（"all"・決まった範囲の名前・「YYYY-MM-DD~YYYY-MM-DD」）が読めるか。 */
export function isPeriod(v: string): boolean {
  if (v === "all" || DATE_PRESETS.some(([k]) => k === v)) return true;
  const m = /^([^~]*)~([^~]*)$/.exec(v);
  return Boolean(m && (m[1] || m[2]) && (!m[1] || DAY.test(m[1])) && (!m[2] || DAY.test(m[2])));
}

/** 期間の言葉（「直近 7 日」「2026-12-01〜2026-12-18」）。 */
export function periodLabel(v: string): string {
  if (!v || v === "all") return "すべて";
  const preset = DATE_PRESETS.find(([k]) => k === v);
  if (preset) return preset[1];
  const [lo, hi] = v.split("~");
  return lo && hi ? `${lo}〜${hi}` : lo ? `${lo} から` : `${hi} まで`;
}

/** 期間の始まりと終わりの日（"" は決めない）。 */
export function periodRange(v: string, now: number = Date.now()): [string, string] {
  if (!v || v === "all") return ["", ""];
  const preset = presetRange(v, now);
  if (preset) return preset;
  const [lo = "", hi = ""] = v.split("~");
  return [DAY.test(lo) ? lo : "", DAY.test(hi) ? hi : ""];
}

/** 日時の列 column を期間 v で絞る条件（"" は絞らない）。 */
export function periodWhere(column: string, v: string, now: number = Date.now()): string {
  if (!column || !v || v === "all" || !isPeriod(v)) return "";
  const s = { ...newSelector(), mode: "date" as const, column };
  if (DATE_PRESETS.some(([k]) => k === v)) return selectorWhere(s, { preset: v }, now);
  const [lo, hi] = periodRange(v, now);
  return selectorWhere(s, { ...(lo ? { lo } : {}), ...(hi ? { hi } : {}) }, now);
}

/**
 * 期間で絞る日時の列の見当: 値が日時の文字の列（はじめの 20 件がすべて日時）のうち、記録を作った・変えた日時でないもの
 * （なければ日時の列のどれか）。なければ ""。
 */
export function guessTimeColumn(columns: string[], rows: SqlValue[][]): string {
  const timeLike = columns.filter((_c, i) => {
    let seen = 0;
    for (const r of rows) {
      const v = r[i];
      if (v === null || v === undefined || v === "") continue;
      if (typeof v !== "string" || !TIME_TEXT.test(v)) return false;
      if (++seen >= 20) break;
    }
    return seen > 0;
  });
  return timeLike.find((c) => !BOOKKEEPING.test(c)) ?? timeLike[0] ?? "";
}
