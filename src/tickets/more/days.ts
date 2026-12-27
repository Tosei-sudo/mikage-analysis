// 日付の計算（チケットの計画・ロードマップ・カレンダー）。日は、選んだ時刻（日本時間か UTC。core/zone.ts）の 0 時のミリ秒で持つ。DOM なし。
import { partsOf } from "../../core/zone";
import { DAY, dayStart as dayOf, shortDay as shortDayAt } from "../model";

/** dayOf: その時点の日の 0 時。endOfDay: 期限に使う、その日の終わり。 */
export { DAY, HOUR, dayEnd as endOfDay, dayStart as dayOf } from "../model";
export const addDays = (ms: number, n: number): number => ms + n * DAY;
/** b の日 − a の日。 */
export const daysBetween = (a: number, b: number): number => Math.round((dayOf(b) - dayOf(a)) / DAY);

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
/** 0 = 日 … 6 = 土。 */
export function weekday(ms: number): number {
  const p = partsOf(ms);
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
}
export const weekdayText = (ms: number): string => WEEK[weekday(ms)];

/** 「1/6」。遠い年なら「2027/1/6」。 */
export const shortDay = (ms: number, now = Date.now()): string => shortDayAt(ms, now);
/** 「1/6（水）」。 */
export const dayWord = (ms: number, now = Date.now()): string => `${shortDay(ms, now)}（${weekdayText(ms)}）`;
/** 「12/28 〜 1/10」。片方がなければ「1/10 まで」「12/28 から」。 */
export function spanWord(start: number | null, end: number | null, now = Date.now()): string {
  if (start !== null && end !== null) return `${shortDay(start, now)} 〜 ${shortDay(end, now)}`;
  if (end !== null) return `${shortDay(end, now)} まで`;
  return start !== null ? `${shortDay(start, now)} から` : "";
}

/** 時間（分から）: 「45 分」「2 時間」「1.5 時間」。 */
export function minutesWord(m: number): string {
  if (m < 60) return `${m} 分`;
  const h = Math.round((m / 60) * 10) / 10;
  return `${h.toLocaleString("ja-JP")} 時間`;
}
/** 時間の数: 「1.5」。 */
export const hoursNumber = (h: number): string => (Math.round(h * 10) / 10).toLocaleString("ja-JP");
/** 作業時間（15 分の単位まで見えるように、小数 2 桁）。 */
export const workNumber = (h: number): string => (Math.round(h * 100) / 100).toLocaleString("ja-JP");
/** 長さ（時間）: 24 時間より長ければ日で「2.5 日」。 */
export function lengthWord(hours: number | null): string {
  if (hours === null) return "—";
  return hours < 24 ? `${hoursNumber(hours)} 時間` : `${hoursNumber(hours / 24)} 日`;
}
/** 時間の書き方を数に（1.5・1:30・90分・1時間半・2h）。読めなければ null。 */
export function hoursOf(text: string): number | null {
  const t = text.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
  const clock = /^(\d+):([0-5]?\d)$/.exec(t);
  if (clock) return Number(clock[1]) + Number(clock[2]) / 60;
  if (/^\d+(?:\.\d+)?$/.test(t)) return Number(t) > 0 ? Number(t) : null;
  const m = /^(?:(\d+(?:\.\d+)?)(?:時間|h))?(半)?(?:(\d+)(?:分|m))?$/.exec(t);
  if (!m || (!m[1] && !m[3])) return null;
  const h = Number(m[1] ?? 0) + (m[2] ? 0.5 : 0) + Number(m[3] ?? 0) / 60;
  return h > 0 ? h : null;
}
