// 項目のまとめ方（ダッシュボードの「項目と値を選ぶ」と SQL の画面の「簡易集計」で共通。DOM なし）。
// 日時の列: 分〜年ごと（日時の文字「YYYY-MM-DD HH:MM:SS」を切る）と、部分を取り出す月（1〜12 月）・曜日・日（1〜31 日）・時（0〜23 時）。
// 数の列: 幅ごと（0〜1・1〜2 …。差の日数の分布など）。
// まとめた値（グラフの項目）から、元の記録の条件に戻す（選ぶとほかのパネルを絞り込む）。

/** 日時のまとめ方。 */
export type TimeBin = "" | "minute" | "hour" | "day" | "week" | "month" | "quarter" | "year" | "monthOfYear" | "weekday" | "dayOfMonth" | "hourOfDay";
export const TIME_BINS: [TimeBin, string][] = [
  ["", "そのまま"], ["minute", "分ごと"], ["hour", "時ごと"], ["day", "日ごと"], ["week", "週ごと（月曜から）"], ["month", "月ごと"], ["quarter", "四半期ごと"], ["year", "年ごと"],
  ["monthOfYear", "月（1〜12 月）"], ["weekday", "曜日"], ["dayOfMonth", "日（1〜31 日）"], ["hourOfDay", "時（0〜23 時）"],
];
export const isTimeBin = (v: unknown): v is TimeBin => TIME_BINS.some(([k]) => k === v);
/** 日時の部分を取り出すまとめ方（年をまたいで同じ月・曜日…を合わせる）。 */
export const PART_BINS = new Set<TimeBin>(["monthOfYear", "weekday", "dayOfMonth", "hourOfDay"]);
export const binLabel = (bin: TimeBin) => TIME_BINS.find(([k]) => k === bin)?.[1] ?? "";

/** まとめ方: 日時のまとめ方か、数の幅（正の数）。 */
export type Bin = TimeBin | number;

/** 曜日の名前（WEEKDAY の 1〜7 の順）。 */
export const WEEKDAY_NAMES = "月火水木金土日";

/** 日時の列 g（SQL の式）をまとめ方で切る SQL（値はそのまま並べて時の順になる文字。部分は「1 月」「月」「3 日」「9 時」）。 */
export function binSql(g: string, bin: Exclude<TimeBin, "">): string {
  switch (bin) {
    case "minute": return `substr(${g}, 1, 10) || ' ' || substr(${g}, 12, 5)`;
    case "hour": return `substr(${g}, 1, 10) || ' ' || substr(${g}, 12, 2) || ':00'`;
    case "day": return `substr(${g}, 1, 10)`;
    case "week": return `date(substr(${g}, 1, 10), '-6 days', 'weekday 1')`;
    case "month": return `substr(${g}, 1, 7)`;
    case "quarter": return `substr(${g}, 1, 4) || '-Q' || ((CAST(substr(${g}, 6, 2) AS INTEGER) + 2) / 3)`;
    case "year": return `substr(${g}, 1, 4)`;
    case "monthOfYear": return `MONTH(${g}) || ' 月'`;
    case "weekday": return `substr('${WEEKDAY_NAMES}', WEEKDAY(${g}), 1)`;
    case "dayOfMonth": return `DAY(${g}) || ' 日'`;
    case "hourOfDay": return `HOUR(${g}) || ' 時'`;
  }
}

/** 部分のまとめ方の並べ順の SQL（集計の ORDER BY に。文字の順では並ばないため）。ほかは null（値の文字の順でよい）。 */
export function binOrder(g: string, bin: TimeBin): string | null {
  switch (bin) {
    case "monthOfYear": return `MIN(MONTH(${g}))`;
    case "weekday": return `MIN(WEEKDAY(${g}))`;
    case "dayOfMonth": return `MIN(DAY(${g}))`;
    case "hourOfDay": return `MIN(HOUR(${g}))`;
    default: return null;
  }
}

/** 数の列 g を幅 w ごとに切る SQL（値は「0〜1」の文字。空は NULL のまま: printf は NULL を 0 と書くため）。 */
export function widthSql(g: string, w: number): string {
  return `CASE WHEN ${g} IS NOT NULL THEN printf('%g〜%g', floor(${g} / ${num(w)}) * ${num(w)}, floor(${g} / ${num(w)}) * ${num(w)} + ${num(w)}) END`;
}
/** 幅ごとの並べ順（小さい順）。 */
export const widthOrder = (g: string, w: number) => `MIN(floor(${g} / ${num(w)}))`;

/** 幅の見当（値の幅をおよそ 10 に分ける、きりのよい数）。 */
export function niceWidth(lo: number, hi: number): number {
  const span = hi - lo;
  if (!(span > 0) || !Number.isFinite(span)) return 1;
  const raw = span / 10;
  const p = 10 ** Math.floor(Math.log10(raw));
  return Number(([1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw).toPrecision(6));
}

const num = (v: number) => String(Number(v.toPrecision(12)));
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** 日付の文字に日を足す（YYYY-MM-DD）。 */
function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** まとめ方 bin の値 v（binSql・widthSql の形）の記録の条件（形が違えば null）。col は列の名前（引用符なし）。 */
export function binCond(col: string, v: string, bin: Bin): string | null {
  const name = `"${col.replace(/"/g, '""')}"`;
  if (typeof bin === "number") {
    const m = /^(-?[\d.]+(?:e[+-]?\d+)?)〜/.exec(v);
    return m && bin > 0 && Number.isFinite(Number(m[1])) ? `floor(${name} / ${num(bin)}) = ${Math.round(Number(m[1]) / bin)}` : null;
  }
  const day = `substr(${name}, 1, 10)`;
  let m: RegExpExecArray | null;
  switch (bin) {
    case "minute":
      return (m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(v)) ? `(${day} = ${lit(m[1])} AND substr(${name}, 12, 5) = ${lit(m[2])})` : null;
    case "hour":
      return (m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):00$/.exec(v)) ? `(${day} = ${lit(m[1])} AND substr(${name}, 12, 2) = ${lit(m[2])})` : null;
    case "day":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${day} = ${lit(v)}` : null;
    case "week":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) ? `${day} BETWEEN ${lit(v)} AND ${lit(addDays(v, 6))}` : null;
    case "month":
      return /^\d{4}-\d{2}$/.test(v) ? `substr(${name}, 1, 7) = ${lit(v)}` : null;
    case "quarter": {
      if (!(m = /^(\d{4})-Q([1-4])$/.exec(v))) return null;
      const q = Number(m[2]);
      return `substr(${name}, 1, 7) BETWEEN ${lit(`${m[1]}-${String(q * 3 - 2).padStart(2, "0")}`)} AND ${lit(`${m[1]}-${String(q * 3).padStart(2, "0")}`)}`;
    }
    case "year":
      return /^\d{4}$/.test(v) ? `substr(${name}, 1, 4) = ${lit(v)}` : null;
    case "monthOfYear":
      return (m = /^(\d{1,2}) 月$/.exec(v)) ? `MONTH(${name}) = ${Number(m[1])}` : null;
    case "weekday": {
      const i = v.length === 1 ? WEEKDAY_NAMES.indexOf(v) : -1;
      return i >= 0 ? `WEEKDAY(${name}) = ${i + 1}` : null;
    }
    case "dayOfMonth":
      return (m = /^(\d{1,2}) 日$/.exec(v)) ? `DAY(${name}) = ${Number(m[1])}` : null;
    case "hourOfDay":
      return (m = /^(\d{1,2}) 時$/.exec(v)) ? `HOUR(${name}) = ${Number(m[1])}` : null;
    default:
      return null;
  }
}
