// 時刻の値（結果の日時は「YYYY-MM-DD HH:MM:SS」の地方時の文字、数ならエポックのミリ秒）→ ミリ秒。
const DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(Z|[+-]\d{2}:?\d{2})?$/;

export function timeOf(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e11 ? v : v * 1000; // 秒らしければミリ秒に
  if (typeof v !== "string") return null;
  const m = DATE.exec(v.trim());
  if (!m) return null;
  if (m[8]) {
    const t = Date.parse(v.trim().replace(" ", "T"));
    return Number.isFinite(t) ? t : null;
  }
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] ?? 0), Number(m[5] ?? 0), Number(m[6] ?? 0), Number((m[7] ?? "0").slice(0, 3).padEnd(3, "0"))).getTime();
  return Number.isFinite(t) ? t : null;
}

export const DAY = 86400000;

/** 時刻の帯の目盛りの幅（ミリ秒）: 全体を n 本くらいに分ける、きりのよい幅。 */
export function binWidth(span: number, n = 60): number {
  const steps = [60000, 300000, 900000, 3600000, 3 * 3600000, 6 * 3600000, 12 * 3600000, DAY, 2 * DAY, 7 * DAY, 14 * DAY, 30 * DAY, 91 * DAY, 182 * DAY, 365 * DAY];
  return steps.find((s) => span / s <= n) ?? 365 * DAY;
}

/** 時刻の度数（[始まり, 件数] の並び）。 */
export function histogram(times: number[], lo: number, hi: number): { width: number; start: number; counts: number[] } {
  const width = binWidth(Math.max(1, hi - lo));
  const start = Math.floor(lo / width) * width;
  const n = Math.max(1, Math.floor((hi - start) / width) + 1);
  const counts = new Array<number>(n).fill(0);
  for (const t of times) {
    const i = Math.floor((t - start) / width);
    if (i >= 0 && i < n) counts[i]++;
  }
  return { width, start, counts };
}

const p2 = (n: number) => String(n).padStart(2, "0");
/** 帯の目盛りの言葉。 */
export function timeLabel(t: number, width: number): string {
  const d = new Date(t);
  const day = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  return width < DAY ? `${day} ${p2(d.getHours())}:${p2(d.getMinutes())}` : day;
}
