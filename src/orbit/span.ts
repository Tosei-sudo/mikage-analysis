// 衛星の関数（SAT_TRACK・SAT_REACH）の時間の引数: 前の分・後の分と日時、または始めと終わりの日時。DOM なし（単体テストが読む）。
import { msOfText } from "../core/zone";

/** 時点（時間の引数が日時だけ、または何もない）か、期間（ms）。 */
export type Span = { at: number } | { start: number; end: number };

const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MINUTE = 60_000;

const isNumber = (v: unknown): v is number | bigint => typeof v === "number" || typeof v === "bigint";

/**
 * 日時の引数 → ms（日時の文字は時刻の表示の時刻で。数は 1970 年からのミリ秒。なし・NULL は今）。読めなければ null。
 * end: 期間の終わり（日付だけならその日の終わりまで）。
 */
function timeOf(v: unknown, now: number, end = false): number | null {
  if (v === undefined || v === null) return now;
  if (isNumber(v)) return Number(v);
  if (typeof v !== "string") return null;
  const t = v.trim();
  const ms = msOfText(t);
  return ms !== null && end && DAY_ONLY.test(t) ? ms + 86_400_000 : ms;
}

const minutesOf = (v: unknown): number | null => {
  const m = isNumber(v) ? Number(v) : NaN;
  return Number.isFinite(m) ? m : null;
};

/** 日時の前 before 分から後 after 分まで（終わりが始めより前なら null）。 */
function around(at: number | null, before: number | null, after: number | null): Span | null {
  if (at === null || before === null || after === null) return null;
  const start = at - before * MINUTE;
  const end = at + after * MINUTE;
  return end < start ? null : { start, end };
}

/**
 * 時間の引数（衛星の名前・TLE のあと）→ 時点か期間。数は分、日時の文字（NULL は今）は日時:
 * ()→ 今の時点・(日時)→ その時点・(分)→ 今の前後その分・(分, 日時)→ その日時の前後・(前, 後)→ 今の前 前 分から後 後 分まで・
 * (前, 後, 日時)→ その日時の前後・(始め, 終わり)→ その間（終わりが日付だけならその日の終わりまで）。読めなければ null。
 */
export function spanOf(args: unknown[], now: number): Span | null {
  const [a, b, c] = args;
  switch (args.length) {
    case 0:
      return { at: now };
    case 1: {
      if (isNumber(a)) return around(now, minutesOf(a), minutesOf(a));
      const at = timeOf(a, now);
      return at === null ? null : { at };
    }
    case 2:
      if (isNumber(a) && isNumber(b)) return around(now, minutesOf(a), minutesOf(b));
      if (isNumber(a)) return around(timeOf(b, now), minutesOf(a), minutesOf(a));
      if (isNumber(b)) return null;
      {
        const start = timeOf(a, now);
        const end = timeOf(b, now, true);
        return start === null || end === null || end < start ? null : { start, end };
      }
    case 3:
      return isNumber(a) && isNumber(b) ? around(timeOf(c, now), minutesOf(a), minutesOf(b)) : null;
    default:
      return null;
  }
}
