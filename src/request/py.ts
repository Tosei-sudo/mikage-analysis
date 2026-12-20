// MIKAGE の Python（mikage/core/request）を同じ答えになるように移すための小道具。
// Python の round（偶数への丸め）・切り捨て除算・余り・タプルの比べ方・casefold・isalnum と、JST の日（"2026-12-20" の文字）の計算。
// DOM なし（単体テストと比べるテストが読む）。

/** Python の round(x)（ちょうど半分は偶数へ）。 */
export function pyRound(x: number): number {
  if (!Number.isFinite(x)) return x;
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** Python の math.radians（x * (π / 180)、掛ける順も同じ）。 */
export const radians = (d: number): number => d * (Math.PI / 180);

/** Python の int(x)（0 へ向けて切り捨て）。 */
export const pyInt = (x: number): number => Math.trunc(x);

/** Python の a // b。 */
export const floorDiv = (a: number, b: number): number => Math.floor(a / b);

/** Python の a % b（b の符号）。 */
export const pyMod = (a: number, b: number): number => a - b * Math.floor(a / b);

/** Python の str.casefold（ここで比べる名前は英数字と日本語なので小文字にするだけ）。 */
export const casefold = (s: string): string => s.toLowerCase();

/** 英数字だけを小文字で（Python の "".join(ch for ch in s.lower() if ch.isalnum()): `WorldView-3` → `worldview3`）。 */
export function plain(s: unknown): string {
  const t = s === null || s === undefined ? "" : String(s);
  return Array.from(t.toLowerCase()).filter((ch) => /[\p{L}\p{N}]/u.test(ch)).join("");
}

/** Python の 「x or ""」の文字（None → ""）。 */
export const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

export type Key = number | string | boolean | null | Key[];

/** Python のタプルの比べ方（False < True、短いほうが先）。 */
export function cmp(a: Key, b: Key): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = cmp(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  const x = typeof a === "boolean" ? Number(a) : a;
  const y = typeof b === "boolean" ? Number(b) : b;
  if (typeof x === "string" && typeof y === "string") return x < y ? -1 : x > y ? 1 : 0;
  if (typeof x === "number" && typeof y === "number") return x < y ? -1 : x > y ? 1 : 0;
  throw new TypeError(`比べられない値: ${String(a)} / ${String(b)}`);
}

/** Python の sorted(items, key=key)（同じ値は元の順）。 */
export function sortedBy<T>(items: Iterable<T>, key: (t: T) => Key): T[] {
  const list = Array.from(items).map((t, i) => ({ t, k: key(t), i }));
  list.sort((p, q) => cmp(p.k, q.k) || p.i - q.i);
  return list.map((x) => x.t);
}

/** Python の min(items, key=key, default=fallback)（同じ値は先のもの）。 */
export function minBy<T>(items: Iterable<T>, key: (t: T) => Key): T | undefined {
  let best: T | undefined;
  let bestKey: Key = null;
  let first = true;
  for (const t of items) {
    const k = key(t);
    if (first || cmp(k, bestKey) < 0) {
      best = t;
      bestKey = k;
      first = false;
    }
  }
  return best;
}

/** Python の max(items, key=key)（同じ値は先のもの）。 */
export function maxBy<T>(items: Iterable<T>, key: (t: T) => Key): T | undefined {
  let best: T | undefined;
  let bestKey: Key = null;
  let first = true;
  for (const t of items) {
    const k = key(t);
    if (first || cmp(k, bestKey) > 0) {
      best = t;
      bestKey = k;
      first = false;
    }
  }
  return best;
}

/** Python の dict.fromkeys(items)（重なりを除いて元の順）。 */
export const unique = <T>(items: Iterable<T>): T[] => Array.from(new Set(items));

// ---------------------------------------------------------------- 日（JST）

/** JST の日（"2026-12-20"）。Python の date。 */
export type Day = string;

const HOUR = 3600000;
export const DAY_MS = 24 * HOUR;
/** 日の区切りは日本標準時。 */
export const JST_MS = 9 * HOUR;

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** 年・月・日 → 日。 */
export const dayOf = (y: number, m: number, d: number): Day => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** 日の年・月・日。 */
export function dayParts(day: Day): [number, number, number] {
  return [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
}

/** 日の通し番号（1970-01-01 が 0）。 */
export function dayNumber(day: Day): number {
  const [y, m, d] = dayParts(day);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

/** 通し番号 → 日。 */
export function dayOfNumber(n: number): Day {
  const t = new Date(n * DAY_MS);
  return dayOf(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}

/** day + n 日（Python の day + timedelta(days=n)）。 */
export const addDays = (day: Day, n: number): Day => dayOfNumber(dayNumber(day) + n);

/** (a - b).days。 */
export const daysBetween = (a: Day, b: Day): number => dayNumber(a) - dayNumber(b);

/** 月曜が 0 の曜日（Python の date.weekday()）。 */
export const weekday = (day: Day): number => pyMod(dayNumber(day) + 3, 7);

/** JST の日の最初と最後の時刻（ms）。 */
export function dayBounds(day: Day): [number, number] {
  const start = dayNumber(day) * DAY_MS - JST_MS;
  return [start, start + DAY_MS - 1];
}

/** 時刻（ms）の JST の日。 */
export const jstDay = (ms: number): Day => dayOfNumber(Math.floor((ms + JST_MS) / DAY_MS));

/** 時刻（ms）の JST の時・分・秒（小数つき）。 */
export function jstClock(ms: number): { hour: number; minute: number; second: number } {
  const inDay = pyMod(ms + JST_MS, DAY_MS);
  const hour = Math.floor(inDay / HOUR);
  const minute = Math.floor((inDay - hour * HOUR) / 60000);
  return { hour, minute, second: (inDay - hour * HOUR - minute * 60000) / 1000 };
}

/** "2026-11-12" か "2026/11/12…" の頭 10 文字 → 日（読めなければ null）。 */
export function dayOfText(v: unknown): Day | null {
  const t = text(v).trim().slice(0, 10).replace(/\//g, "-");
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (mo < 1 || mo > 12 || d < 1) return null;
  const day = dayOf(y, mo, d);
  return dayParts(dayOfNumber(dayNumber(day)))[2] === d ? day : null;
}
