// 時刻の表示（tsudo 2026-12-15「時間表示を、日本時間とUTCで個人で切り替えられるようにしたいな」、範囲は「画面と入力欄すべて」）:
// 日時を出す・読む時刻。MIKAGE から開いたときは MIKAGE の個人設定「時刻の表示」（日本時間・UTC、MIKAGE の
// core/time_display.py）。MIKAGE なし（開発・テスト）のときは日本時間。どちらも PC の時刻設定には左右されない。
//
// 画面に出す日時は UTC のとき後ろに「 UTC」を付ける（`timeText`）。表の値（SQL の日時の文字）は比べられるように
// 印なしの「YYYY-MM-DD HH:MM:SS」（`valueText`）で、文字からミリ秒に戻すのも同じ時刻（`msOfText`）。
// ファイル名の日時（地図_20261215_1023.pptx など）はこれまでどおり PC の時刻。

import { signal } from "@preact/signals-react";

export type ZoneName = "jst" | "utc";

/** 選んだ時刻（既定は日本時間）。 */
export const zoneName = signal<ZoneName>("jst");

/** MIKAGE の設定の値（"utc" のときだけ UTC）を使う。 */
export function setZone(name: unknown): void {
  zoneName.value = name === "utc" ? "utc" : "jst";
}

/** 選んだ時刻と UTC との差（ミリ秒）。日本時間は夏時間なしの +9 時間。 */
export const offsetMs = (): number => (zoneName.value === "utc" ? 0 : 9 * 3600000);

/** 画面の日時の後ろに付ける印（UTC のとき「 UTC」、日本時間は何も付けない）。 */
export const mark = (): string => (zoneName.value === "utc" ? " UTC" : "");

export interface Parts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  ms: number;
}

/** ある時点（1970 年からのミリ秒）の、選んだ時刻での年月日・時分秒。 */
export function partsOf(ms: number): Parts {
  const d = new Date(ms + offsetMs());
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours(), minute: d.getUTCMinutes(), second: d.getUTCSeconds(), ms: d.getUTCMilliseconds() };
}

/** 選んだ時刻の年月日・時分秒の時点（ミリ秒）。月は 1〜12。範囲外の日・時は繰り上がる（Date.UTC と同じ）。 */
export function msAt(year: number, month: number, day: number, hour = 0, minute = 0, second = 0, ms = 0): number {
  return Date.UTC(year, month - 1, day, hour, minute, second, ms) - offsetMs();
}

const p2 = (n: number) => String(n).padStart(2, "0");
const p4 = (n: number) => String(n).padStart(4, "0");

/** 「YYYY-MM-DD」（選んだ時刻の日）。 */
export function dayText(ms: number): string {
  const p = partsOf(ms);
  return `${p4(p.year)}-${p2(p.month)}-${p2(p.day)}`;
}

/** 表の値の日時「YYYY-MM-DD HH:MM:SS」（印なし: SQL で比べる文字）。`minutes` なら秒を省く。 */
export function valueText(ms: number, minutes = false): string {
  const p = partsOf(ms);
  const text = `${dayText(ms)} ${p2(p.hour)}:${p2(p.minute)}`;
  return minutes ? text : `${text}:${p2(p.second)}`;
}

/** 画面の日時「YYYY-MM-DD HH:MM」（`seconds` なら秒まで）。UTC のときは後ろに「 UTC」。 */
export function timeText(ms: number, seconds = false): string {
  return valueText(ms, !seconds) + mark();
}

/** 画面の時刻「HH:MM」。UTC のときは後ろに「 UTC」。 */
export function clockText(ms: number): string {
  const p = partsOf(ms);
  return `${p2(p.hour)}:${p2(p.minute)}${mark()}`;
}

/** 選んだ時刻でちょうど 0 時 0 分 0 秒か。 */
export function isMidnight(ms: number): boolean {
  const p = partsOf(ms);
  return p.hour === 0 && p.minute === 0 && p.second === 0 && p.ms === 0;
}

const TEXT = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * 日時の文字 → ミリ秒（読めなければ null）。「YYYY-MM-DD[ HH:MM[:SS[.fff]]]」は選んだ時刻の日時として読み、
 * 後ろに Z や +09:00 があればその時刻で読む。後ろの「 UTC」（画面の日時を写したもの）は UTC として読む。
 */
export function msOfText(text: string): number | null {
  let t = text.trim();
  let utc = false;
  if (/\sUTC$/i.test(t)) {
    utc = true;
    t = t.replace(/\s*UTC$/i, "");
  }
  const m = TEXT.exec(t);
  if (!m) return null;
  if (m[8]) {
    const v = Date.parse(t.replace(" ", "T"));
    return Number.isFinite(v) ? v : null;
  }
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Number((m[7] ?? "0").slice(0, 3).padEnd(3, "0"));
  const at = Date.UTC(y, mo - 1, d, Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), ms);
  const check = new Date(at);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) return null;
  return at - (utc ? 0 : offsetMs());
}
