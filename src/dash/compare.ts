// 前の期間と比べる: 上の欄の期間（第 3 弾の期間の切り替え）を、前の期間・前の週・前の月・前の年にずらして同じ問いを
// もう 1 度実行し、数値には前の値と増減・増減率を、グラフには前の期間の値を系列として並べる。DOM なし（単体テストが読む）。
// 日付の計算は暦のまま（時刻の表示に左右されない。「YYYY-MM-DD」の文字で）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";

export type CompareHow = "prev" | "week" | "month" | "year";
export const COMPARE_HOWS: [CompareHow, string][] = [["prev", "前の期間"], ["week", "前の週"], ["month", "前の月"], ["year", "前の年"]];
export const isCompareHow = (v: unknown): v is CompareHow => COMPARE_HOWS.some(([k]) => k === v);
export const compareName = (how: CompareHow) => COMPARE_HOWS.find(([k]) => k === how)![1];

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const ymd = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
};
const at = (day: string): number | null => {
  const m = DAY.exec(day);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) : null;
};
const DAY_MS = 86400000;

/** 日を n 日ずらす。 */
export function addDays(day: string, n: number): string {
  const t = at(day);
  return t === null ? day : ymd(t + n * DAY_MS);
}

/** 日を n か月ずらす（月末を越えればその月の末日: 3-31 の 1 か月前は 2-28）。 */
export function addMonths(day: string, n: number): string {
  const m = DAY.exec(day);
  if (!m) return day;
  const y = +m[1];
  const mo = +m[2] - 1 + n;
  const last = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate();
  return ymd(Date.UTC(y, mo, Math.min(+m[3], last)));
}

/** 範囲がひと月ずつか（1 日から月末まで）。そうなら月の数、違えば 0。 */
function wholeMonths(lo: string, hi: string): number {
  const a = DAY.exec(lo);
  const b = DAY.exec(hi);
  if (!a || !b || a[3] !== "01" || addDays(hi, 1).slice(8) !== "01") return 0;
  return (+b[1] - +a[1]) * 12 + (+b[2] - +a[2]) + 1;
}

/** ずらし方（前の期間: 範囲がひと月ずつなら月で、ほかは同じ日数）。 */
export interface Shift {
  days: number;
  months: number;
}

export function shiftOf(range: [string, string], how: CompareHow): Shift | null {
  const [lo, hi] = range;
  if (!DAY.test(lo) || !DAY.test(hi) || hi < lo) return null;
  if (how === "week") return { days: 7, months: 0 };
  if (how === "month") return { days: 0, months: 1 };
  if (how === "year") return { days: 0, months: 12 };
  const months = wholeMonths(lo, hi);
  if (months) return { days: 0, months };
  return { days: Math.round((at(hi)! - at(lo)!) / DAY_MS) + 1, months: 0 };
}

const back = (day: string, s: Shift) => (s.months ? addMonths(day, -s.months) : addDays(day, -s.days));

/** 比べる範囲（期間が決まっていなければ null）。月でずらすときの終わりは、その月の末日。 */
export function compareRange(range: [string, string], how: CompareHow): [string, string] | null {
  const s = shiftOf(range, how);
  if (!s) return null;
  const lo = back(range[0], s);
  let hi = back(range[1], s);
  // 月末までの範囲は、ずらした先も月末まで（2-28 → 1-31、9-30 → 8-31）
  if (s.months && addDays(range[1], 1).slice(8) === "01") hi = addDays(addMonths(addDays(hi, 1).slice(0, 8) + "01", 0), -1) < hi ? hi : addDays(addMonths(hi.slice(0, 8) + "01", 1), -1);
  return [lo, hi];
}

/**
 * 前の期間の項目の文字を、今の期間に重ねるためにずらす（日・日時・月・四半期・年の文字。ほかはそのまま）:
 * 前の年の「2025-11」は「2026-11」に。
 */
export function shiftLabel(label: string, s: Shift): string {
  let m = /^(\d{4}-\d{2}-\d{2})(.*)$/.exec(label);
  if (m) return (s.months ? addMonths(m[1], s.months) : addDays(m[1], s.days)) + m[2];
  if (s.days) return label;
  m = /^(\d{4})-(\d{2})$/.exec(label);
  if (m) return addMonths(`${label}-01`, s.months).slice(0, 7);
  m = /^(\d{4})-Q([1-4])$/.exec(label);
  if (m && s.months % 3 === 0) {
    const q = +m[1] * 4 + (+m[2] - 1) + s.months / 3;
    return `${Math.floor(q / 4)}-Q${(q % 4) + 1}`;
  }
  m = /^(\d{4})$/.exec(label);
  if (m && s.months % 12 === 0) return String(+m[1] + s.months / 12);
  return label;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "bigint" ? Number(v) : null);

/** 増減（前の値がなければ null）。rate は前の値が 0 のとき null。 */
export interface Change {
  before: number;
  diff: number;
  rate: number | null;
}

export function changeOf(now: unknown, before: unknown): Change | null {
  const a = num(now);
  const b = num(before);
  if (a === null || b === null) return null;
  return { before: b, diff: a - b, rate: b === 0 ? null : (a - b) / Math.abs(b) };
}

/** 増減の文字（「▲ 12（+8.3%）」「▼ 3（−2.0%）」「± 0」）。fmt: 数の書き方。 */
export function changeText(c: Change, fmt: (v: number) => string = (v) => v.toLocaleString("ja-JP")): string {
  const rate = c.rate === null ? "" : `（${c.rate >= 0 ? "+" : "−"}${Math.abs(c.rate * 100).toFixed(1)}%）`;
  if (c.diff === 0) return `± 0${rate}`;
  return `${c.diff > 0 ? "▲" : "▼"} ${fmt(Math.abs(c.diff))}${rate}`;
}

/**
 * グラフに前の期間を並べる: 今の結果に、前の期間の結果の値の列を「値（前の年）」として足す。
 * keys: 項目の列（はじめの何列か。日時の項目はずらして合わせる）、values: 値の列。前にしかない項目は足さない。
 */
export function mergeCompare(columns: string[], rows: SqlValue[][], before: { columns: string[]; rows: SqlValue[][] }, keys: number, values: string[], how: CompareHow, s: Shift):
  { columns: string[]; rows: SqlValue[][]; added: string[] } {
  const name = compareName(how);
  const added = values.map((v) => `${v}（${name}）`);
  const at = values.map((v) => before.columns.indexOf(v));
  const index = new Map<string, SqlValue[]>();
  for (const r of before.rows) {
    const key = JSON.stringify(r.slice(0, keys).map((v, i) => (i === 0 && typeof v === "string" ? shiftLabel(v, s) : v)));
    if (!index.has(key)) index.set(key, r);
  }
  return {
    columns: [...columns, ...added],
    rows: rows.map((r) => {
      const b = index.get(JSON.stringify(r.slice(0, keys)));
      return [...r, ...at.map((i) => (b && i >= 0 ? b[i] : null))];
    }),
    added,
  };
}
