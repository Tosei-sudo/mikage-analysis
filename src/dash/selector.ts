// 条件のパネル（一覧から選ぶ・数の範囲・日付の範囲）の値 → データの条件・共通の条件の値・上の欄の言葉。
// DOM なし（単体テストが読む）。日付は時刻の表示（日本時間・UTC。core/zone.ts）の日。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { quoteName } from "../sql/text";
import { dayText, msAt, partsOf } from "../core/zone";
import { literal } from "./link";
import type { SelValue, SelectorSpec } from "./model";

/** 日付の決まった範囲（今日から数える）。 */
export const DATE_PRESETS: [string, string][] = [
  ["today", "今日"], ["yesterday", "昨日"], ["7d", "直近 7 日"], ["30d", "直近 30 日"], ["thisMonth", "今月"], ["lastMonth", "先月"], ["thisYear", "今年"],
];
const PRESET_LABEL = Object.fromEntries(DATE_PRESETS) as Record<string, string>;

/** 決まった範囲の始まりと終わりの日（YYYY-MM-DD。どちらも含む）。知らない名前は null。 */
export function presetRange(key: string, now: number = Date.now()): [string, string] | null {
  const p = partsOf(now);
  const day = (y: number, m: number, d: number) => dayText(msAt(y, m, d, 12));
  const today = day(p.year, p.month, p.day);
  switch (key) {
    case "today": return [today, today];
    case "yesterday": { const y = day(p.year, p.month, p.day - 1); return [y, y]; }
    case "7d": return [day(p.year, p.month, p.day - 6), today];
    case "30d": return [day(p.year, p.month, p.day - 29), today];
    case "thisMonth": return [day(p.year, p.month, 1), day(p.year, p.month + 1, 0)];
    case "lastMonth": return [day(p.year, p.month - 1, 1), day(p.year, p.month, 0)];
    case "thisYear": return [day(p.year, 1, 1), day(p.year, 12, 31)];
    default: return null;
  }
}

/** 何も選んでいないか。 */
export function isEmpty(v: SelValue | null | undefined): boolean {
  return !v || (!v.list?.length && !v.lo && !v.hi && !v.preset);
}

const NUM = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 範囲（下限・上限。日付の決まった範囲は今日から）。 */
export function rangeOf(s: SelectorSpec, v: SelValue, now: number = Date.now()): [string, string] {
  if (s.mode === "date" && v.preset) return presetRange(v.preset, now) ?? ["", ""];
  const ok = (x: string | undefined) => (x && (s.mode === "date" ? DAY.test(x) : NUM.test(x)) ? x : "");
  return [ok(v.lo), ok(v.hi)];
}

/** データの条件（SQL の WHERE。選んでいなければ ""）。 */
export function selectorWhere(s: SelectorSpec, v: SelValue | null | undefined, now: number = Date.now()): string {
  if (!s.column || !v || isEmpty(v)) return "";
  const c = quoteName(s.column);
  if (s.mode === "list") {
    const list = v.list ?? [];
    const plain = [...new Set(list.filter((x) => x !== null).map((x) => literal(x as SqlValue)))];
    const parts = [...(plain.length === 1 ? [`${c} = ${plain[0]}`] : plain.length ? [`${c} IN (${plain.join(", ")})`] : []), ...(list.includes(null) ? [`${c} IS NULL`] : [])];
    return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0] ?? "";
  }
  const [lo, hi] = rangeOf(s, v, now);
  const col = s.mode === "date" ? `substr(${c}, 1, 10)` : c;
  const lit = (x: string) => (s.mode === "date" ? literal(x) : String(Number(x)));
  const parts = [...(lo ? [`${col} >= ${lit(lo)}`] : []), ...(hi ? [`${col} <= ${lit(hi)}`] : [])];
  return parts.join(" AND ");
}

/** 共通の条件に入れる値（:param・:param2。選んでいなければ空の文字）。 */
export function selectorValues(s: SelectorSpec, v: SelValue | null | undefined, now: number = Date.now()): Record<string, string> {
  if (!s.param) return {};
  if (s.mode === "list") {
    const x = v?.list?.[0];
    return { [s.param]: x === null || x === undefined ? "" : String(x) };
  }
  const [lo, hi] = v && !isEmpty(v) ? rangeOf(s, v, now) : ["", ""];
  return { [s.param]: lo, ...(s.param2 ? { [s.param2]: hi } : {}) };
}

/** 共通の条件の値 → 選んだ値（パネルの見た目に戻す）。 */
export function selValueOfParams(s: SelectorSpec, values: Record<string, string>): SelValue | null {
  if (!s.param) return null;
  const a = values[s.param] ?? "";
  if (s.mode === "list") return a ? { list: [a] } : null;
  const b = s.param2 ? values[s.param2] ?? "" : "";
  return a || b ? { ...(a ? { lo: a } : {}), ...(b ? { hi: b } : {}) } : null;
}

const short = (t: string) => (t.length > 24 ? `${t.slice(0, 24)}…` : t);

/** 上の欄の言葉（「種類 = 貨物船」「長さ 10〜50」「撮像日時 直近 7 日」）。 */
export function selectorLabel(s: SelectorSpec, v: SelValue | null | undefined): string {
  if (!v || isEmpty(v)) return "";
  if (s.mode === "list") {
    const list = v.list ?? [];
    const first = list[0] === null ? "（空）" : short(String(list[0]));
    return `${s.column} = ${first}${list.length > 1 ? ` ほか ${list.length - 1}` : ""}`;
  }
  if (s.mode === "date" && v.preset) return `${s.column} ${PRESET_LABEL[v.preset] ?? v.preset}`;
  const [lo, hi] = [v.lo ?? "", v.hi ?? ""];
  return `${s.column} ${lo && hi ? `${lo}〜${hi}` : lo ? `${lo} 以上` : `${hi} 以下`}`;
}

// ---- 共有のリンクの値（?種類=船舶,漁船・?撮像日=30d・?長さ=10~200） ---------------------------------------

/** アドレスに入れる名前（題、なければ列）。 */
export const selectorKey = (title: string, s: SelectorSpec) => (title.trim() || s.column).slice(0, 80);

/** 値 → アドレスの文字（一覧は , でつなぐ。値の中の , と \ は \ を前に。空は「（空）」）。 */
export function selectorText(s: SelectorSpec, v: SelValue | null | undefined): string {
  if (isEmpty(v)) return "";
  if (s.mode === "list") return (v!.list ?? []).map((x) => (x === null ? EMPTY : String(x).replace(/[\\,]/g, "\\$&"))).join(",");
  if (v!.preset) return v!.preset;
  return `${v!.lo ?? ""}~${v!.hi ?? ""}`;
}

const EMPTY = "（空）";

/** アドレスの文字 → 値（読めなければ null）。 */
export function selectorFromText(s: SelectorSpec, text: string): SelValue | null {
  const t = text.trim();
  if (!t) return null;
  if (s.mode === "list") {
    const list: string[] = [];
    let cur = "";
    for (let i = 0; i < t.length; i++) {
      if (t[i] === "\\" && i + 1 < t.length) cur += t[++i];
      else if (t[i] === ",") { list.push(cur); cur = ""; }
      else cur += t[i];
    }
    list.push(cur);
    const out = list.map((x): string | null => (x === EMPTY ? null : x.trim())).filter((x) => x !== "");
    return out.length ? { list: (s.multiple ? out : out.slice(0, 1)).slice(0, 500) } : null;
  }
  if (s.mode === "date") {
    const key = DATE_PRESETS.find(([k, l]) => k === t || l.replace(/\s/g, "") === t.replace(/\s/g, ""))?.[0];
    if (key) return { preset: key };
  }
  const m = /^([^~]*)~([^~]*)$/.exec(t);
  if (!m) return null;
  const ok = (x: string) => (s.mode === "date" ? DAY.test(x) : NUM.test(x));
  const lo = m[1].trim();
  const hi = m[2].trim();
  if ((lo && !ok(lo)) || (hi && !ok(hi)) || (!lo && !hi)) return null;
  return { ...(lo ? { lo } : {}), ...(hi ? { hi } : {}) };
}
