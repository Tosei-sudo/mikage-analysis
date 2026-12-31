// 結果のグラフの中身（棒・折れ線・面・散布図・ヒストグラム・円・カレンダーヒート）。DOM なし（単体テストが読む）。描くのは Chart.tsx（ECharts）。
// 色は決まった順の 8 色（--s1〜--s8）。散布図の色分けは 3 つまで（ほかは「その他」）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { clockText, dayText, msOfText, partsOf } from "../../core/zone";
import { leastOf, mostOf } from "../../many";
import { type Unusual, type UnusualOpt, labelTime, unusualOf, unusualOptOf, unusualByName } from "./chart-unusual";
import { type MoreKind, type MoreModel, type MoreSpec, MORE_KINDS, buildMore, isMoreKind, moreMarkKeys, moreSeries } from "./chart-more";

export type ChartKind = "bar" | "line" | "area" | "scatter" | "hist" | "pie" | "heat" | MoreKind;
export const CHART_KINDS: [ChartKind, string][] = [
  ["bar", "棒"], ["line", "折れ線"], ["area", "面"], ["scatter", "散布図"], ["hist", "ヒストグラム"], ["pie", "円"], ["heat", "カレンダーヒート"],
  // 足した形（サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー・タイムライン。chart-more.ts）
  ...MORE_KINDS,
];
export const isChartKind = (v: unknown): v is ChartKind => CHART_KINDS.some(([k]) => k === v);

/** カレンダーヒートの行・列（日時の列から取り出すもの）。 */
export type TimePart = "weekday" | "hour" | "day" | "month" | "year";
export const TIME_PARTS: [TimePart, string][] = [["weekday", "曜日"], ["hour", "時"], ["day", "日"], ["month", "月"], ["year", "年"]];

/** 基準線（値の軸の上の線。目標・上限など）。 */
export interface ChartGuide { value: number; label: string; color?: string }
/** 網掛け（横軸・項目の範囲。日付の範囲など）。 */
export interface ChartBand { from: string; to: string; label: string; color?: string }

/** グラフの細かな決め方（なければ既定）。 */
export interface ChartOpts {
  /** 棒の向き（h: 横棒、v: 縦棒。なしは自動: 並びのある項目（日付・月・曜日・幅）は縦棒、ほかは横棒）。 */
  orient?: "h" | "v";
  /** 積み上げ（棒・面・折れ線）。percent は 100% 積み上げ。 */
  stack?: "stack" | "percent";
  /** 滑らかな線（折れ線・面）。 */
  smooth?: boolean;
  /** 棒・円の並び（value: 値の大きい順、valueAsc: 小さい順、name: 名前の順。なしは問いの順）。タイムラインの行（なしは始まりの早い順、data: データの順）。 */
  sort?: "value" | "valueAsc" | "name" | "data";
  /** 値を印に添える。 */
  labels?: boolean;
  /** 凡例の位置。 */
  legendAt?: "top" | "bottom" | "left" | "right";
  /** 横軸の文字を斜めに。 */
  rotate?: boolean;
  /** ヒストグラムのビンの数（なしは行の数から）。 */
  bins?: number;
  /** 平均・中央値の線（ヒストグラム・折れ線・面・棒）。 */
  marks?: ("avg" | "median")[];
  /** 右の軸に出す系列（値の列の名前。折れ線・面・縦棒）。 */
  right?: string[];
  guides?: ChartGuide[];
  bands?: ChartBand[];
  /** 円の内側の半径（%。0 は円、30〜70 でドーナツ）。 */
  donut?: number;
  /** 円で、全体のこの割合（%）より小さいものを「その他」に。 */
  other?: number;
  /** カレンダーヒートの行と列。 */
  heat?: { rows: TimePart; cols: TimePart };
  /** いつもと違うに印（折れ線・面・棒。ふだんの幅の外の点に印、折れ線・面は幅を帯に）。 */
  unusual?: UnusualOpt;
}

const ORIENTS = ["h", "v"], STACKS = ["stack", "percent"], SORTS = ["value", "valueAsc", "name", "data"], LEGEND_AT = ["top", "bottom", "left", "right"];
const PARTS = TIME_PARTS.map(([k]) => k as string);
const optText = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** グラフの細かな決め方を読む（読めるものだけ。空なら undefined）。 */
export function optsOf(v: unknown): ChartOpts | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out: ChartOpts = {};
  if (ORIENTS.includes(o.orient as string)) out.orient = o.orient as ChartOpts["orient"];
  if (STACKS.includes(o.stack as string)) out.stack = o.stack as ChartOpts["stack"];
  if (o.smooth === true) out.smooth = true;
  if (SORTS.includes(o.sort as string)) out.sort = o.sort as ChartOpts["sort"];
  if (o.labels === true) out.labels = true;
  if (LEGEND_AT.includes(o.legendAt as string)) out.legendAt = o.legendAt as ChartOpts["legendAt"];
  if (o.rotate === true) out.rotate = true;
  if (finite(o.bins)) out.bins = Math.min(100, Math.max(2, Math.round(o.bins)));
  if (Array.isArray(o.marks)) {
    const m = (["avg", "median"] as const).filter((k) => (o.marks as unknown[]).includes(k));
    if (m.length) out.marks = m;
  }
  if (Array.isArray(o.right)) {
    const r = o.right.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 8).map((x) => x.slice(0, 200));
    if (r.length) out.right = r;
  }
  if (Array.isArray(o.guides)) {
    const g = o.guides.flatMap((x) => (x && typeof x === "object" && finite((x as ChartGuide).value)
      ? [{ value: (x as ChartGuide).value, label: optText((x as ChartGuide).label, 80), ...(isHex((x as ChartGuide).color) ? { color: (x as ChartGuide).color } : {}) }] : [])).slice(0, 8);
    if (g.length) out.guides = g;
  }
  if (Array.isArray(o.bands)) {
    const b = o.bands.flatMap((x) => {
      const y = x as ChartBand;
      return x && typeof x === "object" && optText(y.from) && optText(y.to) ? [{ from: optText(y.from), to: optText(y.to), label: optText(y.label, 80), ...(isHex(y.color) ? { color: y.color } : {}) }] : [];
    }).slice(0, 8);
    if (b.length) out.bands = b;
  }
  if (finite(o.donut) && o.donut > 0) out.donut = Math.min(80, Math.round(o.donut));
  if (finite(o.other) && o.other > 0) out.other = Math.min(50, o.other);
  const h = o.heat as Record<string, unknown> | undefined;
  if (h && typeof h === "object" && PARTS.includes(h.rows as string) && PARTS.includes(h.cols as string)) out.heat = { rows: h.rows as TimePart, cols: h.cols as TimePart };
  const u = unusualOptOf(o.unusual);
  if (u) out.unusual = u;
  return Object.keys(out).length ? out : undefined;
}
/** 凡例: auto は系列が 2 つ以上のとき、show はいつも、hide は出さない。 */
export type LegendMode = "auto" | "show" | "hide";
export const LEGEND_MODES: [LegendMode, string][] = [["auto", "自動（系列が 2 つ以上）"], ["show", "表示"], ["hide", "非表示"]];
export interface ChartSpec {
  kind: ChartKind;
  x: number;
  /** 棒・折れ線の値の列（-1 は件数）。 */
  ys: number[];
  /** 色分けの列（-1 はなし）。 */
  color: number;
  /** 2 段目からの列（サンキー・ツリーマップ・サンバースト。chart-more.ts）。 */
  levels?: number[];
  /** 系列ごとの色（系列の名前 → #rrggbb。ないものは決まった順の色）。 */
  colors?: Record<string, string>;
  legend?: LegendMode;
  /** 細かな決め方。 */
  opts?: ChartOpts;
}

/** 色として使える値（#rrggbb）。 */
export const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
/** 系列の色の決め方を読む（#rrggbb だけ、40 まで）。 */
export function colorsOf(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, c]) => k.length <= 200 && isHex(c)).slice(0, 40)) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
}

export const SLOTS = 8;
const SCATTER_SLOTS = 3;
export const MAX_BARS = 40;
/** 並びのある項目の棒の上限（日ごとの 2 年分ほど。抜けも 0 の棒で並べる）。 */
export const MAX_SEQ_BARS = 1000;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/;

export function columnKinds(columns: string[], rows: SqlValue[][]): ("number" | "date" | "text")[] {
  return columns.map((_c, i) => {
    let n = 0, num = 0, date = 0;
    for (const r of rows.slice(0, 2000)) {
      const v = r[i];
      if (v === null) continue;
      n++;
      if (isNum(v) || typeof v === "bigint") num++;
      else if (typeof v === "string" && DATE.test(v)) date++;
    }
    if (!n) return "text";
    if (num === n) return "number";
    if (date >= n * 0.9) return "date";
    return "text";
  });
}

/** SPARQL の結果の、接頭辞つきの IRI（地域:NA-000001・種類:建物 など）。 */
const IRI = /^[^\s:]+:\S+$/;
/** 形状の WKT。 */
const WKT = /^\s*(?:MULTI)?(?:POINT|LINESTRING|POLYGON)\s*(?:Z\s*|M\s*|ZM\s*)?\(/i;

/** 結果に合うグラフ（文字の列と数の列 → 棒、日付 → 折れ線、数 2 つ → 散布図、数 1 つ → ヒストグラム）。 */
export function autoSpec(columns: string[], rows: SqlValue[][]): ChartSpec {
  const kinds = columnKinds(columns, rows);
  const nums = kinds.flatMap((k, i) => (k === "number" ? [i] : []));
  const date = kinds.indexOf("date");
  // 文字の列は、IRI（SPARQL の「組織:ORG-0001」など）でない列（名前）を先に使う。形状（SHAPE の WKT）は軸にしない。
  const wkt = (i: number) => /^SHAPE$/i.test(columns[i]) || rows.slice(0, 200).some((r) => typeof r[i] === "string" && WKT.test(r[i] as string));
  const texts = kinds.flatMap((k, i) => (k === "text" && !wkt(i) ? [i] : []));
  const iri = (i: number) => rows.slice(0, 200).every((r) => r[i] === null || (typeof r[i] === "string" && IRI.test(r[i] as string)));
  const text = texts.find((i) => !iri(i)) ?? texts[0] ?? -1;
  // 日付と文字の列があれば、文字の列で色分けした折れ線（日ごと・種別ごとの件数など）。
  if (date >= 0) return text >= 0 ? { kind: "line", x: date, ys: [nums.length ? nums[0] : -1], color: text } : { kind: "line", x: date, ys: nums.length ? nums.slice(0, SLOTS) : [-1], color: -1 };
  if (text >= 0) return { kind: "bar", x: text, ys: [nums.length ? nums[0] : -1], color: -1 };
  if (nums.length >= 2) return { kind: "scatter", x: nums[0], ys: [nums[1]], color: -1 };
  if (nums.length === 1) return { kind: "hist", x: nums[0], ys: [], color: -1 };
  return { kind: "bar", x: 0, ys: [-1], color: -1 };
}

/** きりのよい目盛り。 */
export function ticks(lo: number, hi: number, n = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}
export const fmtNum = (v: number) => (Math.abs(v) >= 1e6 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(2) : v.toLocaleString("ja-JP", { maximumFractionDigits: 3 }));
// 表の日時の文字は時刻の表示（日本時間・UTC、core/zone.ts）の時刻。
export const timeOf = (v: unknown) => (typeof v === "string" && DATE.test(v) ? msOfText(v.slice(0, 19)) ?? NaN : isNum(v) ? v : NaN);
/** 時刻の軸の文字（2 日より短い幅なら時刻、ほかは日付）。 */
export const fmtTime = (ms: number, span: number) => (span < 2 * 86400000 ? clockText(ms) : dayText(ms));

/** 文字の幅の見込み（11px の文字: 半角 6.5px・全角 11px）。 */
export const textWidth = (text: string) => [...text].reduce((s, ch) => s + (ch.charCodeAt(0) < 0x2e80 ? 6.5 : 11), 0);
export function clip(text: string, px: number): string {
  if (textWidth(text) <= px) return text;
  let out = "";
  for (const ch of text) {
    if (textWidth(out + ch + "…") > px) break;
    out += ch;
  }
  return out + "…";
}

/** 点（折れ線では同じ横軸の行を足した 1 点）。 */
export interface Point { x: number; y: number; rows: number[] }
export interface Bar { label: string; values: number[]; rows: number[] }
export interface Bin { lo: number; hi: number; rows: number[] }
export interface Group { name: string; points: Point[]; other: boolean }
export interface Cell { r: number; c: number; value: number; rows: number[] }
/** 平均・中央値（線を引く値）。 */
export interface Stats { avg: number | null; median: number | null }
/** いつもと違う（棒は系列 1 つのときの [0]、折れ線・面は系列ごと）。 */
interface Unusuals { unusual?: Unusual[] }
interface BarLike extends Unusuals {
  bars: Bar[]; series: string[]; /** 「その他」の系列の番号（なしは -1）。 */ otherAt: number; labelWidth: number; note: string; stats: Stats;
  /** 並びのある項目（日付・時刻のまとめ・月や曜日・数の幅）: 抜けも 0 の棒で並べた。既定の向きは縦棒。 */
  ordered?: boolean;
}
interface XyLike extends Unusuals {
  groups: Group[]; time: boolean; xlo: number; xhi: number; ylo: number; yhi: number; note: string; labelWidth: number; stats: Stats;
  /** 折れ線・面の横軸が日付でも数でもない項目（年月・曜日・種別…）: 項目の並び（点の x はこの番号）。 */
  names?: string[];
}
export type Model =
  | ({ kind: "bar" } & BarLike) | ({ kind: "pie" } & BarLike)
  | { kind: "hist"; bins: Bin[]; lo: number; hi: number; note: string; labelWidth: number; stats: Stats }
  | ({ kind: "line" } & XyLike) | ({ kind: "area" } & XyLike) | ({ kind: "scatter" } & XyLike)
  | { kind: "heat"; rowNames: string[]; colNames: string[]; cells: Cell[]; max: number; note: string; labelWidth: number; stats: Stats }
  | MoreModel;
/** 足した形の中身か（chart-more.ts）。 */
export const isMoreModel = (m: Model): m is MoreModel => isMoreKind(m.kind);
export type XyModel = Model & { kind: "line" | "area" | "scatter" };

const num = (v: unknown) => (isNum(v) ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const NO_STATS: Stats = { avg: null, median: null };

/** 平均と中央値。 */
export function statsOf(values: number[]): Stats {
  const v = values.filter((x) => Number.isFinite(x));
  if (!v.length) return NO_STATS;
  const s = [...v].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return { avg: v.reduce((a, b) => a + b, 0) / v.length, median: s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2 };
}

/** 円で 1 つずつ見せる数の上限（ほかは「その他」）。 */
export const PIE_SLICES = 12;
const WEEKDAYS = ["月", "火", "水", "木", "金", "土", "日"];

/** 日時（ミリ秒）の部分（曜日は月曜 0、時 0〜23、日 1〜31、月 1〜12、年）。時刻の表示の時刻で。 */
export function partOf(ms: number, part: TimePart): number {
  const p = partsOf(ms);
  if (part === "hour") return p.hour;
  if (part === "day") return p.day;
  if (part === "month") return p.month;
  if (part === "year") return p.year;
  return (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7;
}
/** 部分の名前（「月」「9 時」「3 日」「11 月」「2026 年」）。 */
export const partName = (part: TimePart, v: number) => (part === "weekday" ? WEEKDAYS[v] : part === "hour" ? `${v} 時` : part === "day" ? `${v} 日` : part === "month" ? `${v} 月` : `${v} 年`);
const PART_RANGE: Record<Exclude<TimePart, "year">, [number, number]> = { weekday: [0, 6], hour: [0, 23], day: [1, 31], month: [1, 12] };

/** 名前の比べ方（数は数として、ほかは日本語の順）。 */
const byName = (a: string, b: string) => {
  const [x, y] = [Number(a), Number(b)];
  return a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b, "ja");
};

// ---- 並びのある項目（日付の軸の棒） -------------------------------------------------------------------
// 項目の文字が日付（2026-07-01）・時刻のまとめ（2026-07-01 09:00）・月（2026-07）・四半期（2026-Q3）・年（2026）、
// 日時の部分（7 月・月・3 日・9 時）、数の幅（0〜1）なら、並びの順に、抜けた日・月なども 0 の棒で並べる。

/** 並び: 項目の文字 → 番号（step おき）と、番号 → 文字。lo・hi は決まった範囲（月 1〜12 など）。 */
interface Seq { at: (label: string) => number; label: (i: number) => string; step: number; lo?: number; hi?: number }
const pad2 = (n: number) => String(n).padStart(2, "0");
const DAY_MS = 86_400_000;
const WIDTH_LABEL = /^(-?\d+(?:\.\d+)?(?:e[+-]\d+)?)〜(-?\d+(?:\.\d+)?(?:e[+-]\d+)?)$/;

/** SQLite の printf('%g') と同じ数の文字（有効数字 6 桁、桁が大きい・小さいときは 1e+06 の形）。 */
export function gText(v: number): string {
  if (v === 0 || !Number.isFinite(v)) return v === 0 ? "0" : String(v);
  const r = Number(v.toPrecision(6));
  const e = Math.floor(Math.log10(Math.abs(r)));
  if (e < -4 || e >= 6) {
    const [m, x] = r.toExponential(5).split("e");
    const mant = m.includes(".") ? m.replace(/0+$/, "").replace(/\.$/, "") : m;
    const n = Number(x);
    return `${mant}e${n < 0 ? "-" : "+"}${pad2(Math.abs(n))}`;
  }
  return String(r);
}

/** 項目の文字の並び（どの形でもなければ null）。 */
export function seqOf(labels: string[]): Seq | null {
  if (!labels.length) return null;
  const all = (re: RegExp) => labels.every((l) => re.test(l));
  if (all(/^\d{4}-\d{2}-\d{2}$/)) {
    const at = (l: string) => Date.parse(`${l}T00:00:00Z`) / DAY_MS;
    // 週ごと（月曜の日付だけ）は 7 日おき
    const week = labels.length >= 2 && labels.every((l) => new Date(at(l) * DAY_MS).getUTCDay() === 1);
    return { at, label: (i) => new Date(i * DAY_MS).toISOString().slice(0, 10), step: week ? 7 : 1 };
  }
  if (all(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)) {
    const at = (l: string) => Date.parse(`${l.replace(" ", "T")}:00Z`) / 60_000;
    return { at, label: (i) => new Date(i * 60_000).toISOString().slice(0, 16).replace("T", " "), step: labels.every((l) => l.endsWith(":00")) ? 60 : 1 };
  }
  if (all(/^\d{4}-\d{2}$/)) return { at: (l) => Number(l.slice(0, 4)) * 12 + Number(l.slice(5, 7)) - 1, label: (i) => `${Math.floor(i / 12)}-${pad2((i % 12) + 1)}`, step: 1 };
  if (all(/^\d{4}-Q[1-4]$/)) return { at: (l) => Number(l.slice(0, 4)) * 4 + Number(l[6]) - 1, label: (i) => `${Math.floor(i / 4)}-Q${(i % 4) + 1}`, step: 1 };
  if (all(/^\d{4}$/)) return { at: Number, label: String, step: 1 };
  const part = (unit: string, lo: number, hi: number): Seq => ({ at: (l) => Number(l.slice(0, -unit.length - 1)), label: (i) => `${i} ${unit}`, step: 1, lo, hi });
  if (all(/^\d{1,2} 月$/)) return part("月", 1, 12);
  if (all(/^\d{1,2} 日$/)) return part("日", 1, 31);
  if (all(/^\d{1,2} 時$/)) return part("時", 0, 23);
  if (all(/^[月火水木金土日]$/)) return { at: (l) => WEEKDAYS.indexOf(l), label: (i) => WEEKDAYS[i], step: 1, lo: 0, hi: 6 };
  const widths = labels.map((l) => WIDTH_LABEL.exec(l)).map((m) => (m ? Number(m[2]) - Number(m[1]) : NaN));
  if (widths.every((w) => w > 0) && widths.every((w) => Math.abs(w - widths[0]) <= Math.abs(widths[0]) * 1e-6)) {
    const w = Number(widths[0].toPrecision(6));
    return { at: (l) => Math.round(Number(WIDTH_LABEL.exec(l)![1]) / w), label: (i) => `${gText(i * w)}〜${gText(i * w + w)}`, step: 1 };
  }
  return null;
}

/** 並びのある項目の棒: 並びの順に、抜けも 0 の棒で（多すぎれば抜けは埋めずに並べるだけ）。並びでなければ null。 */
export function seqBars(all: Bar[], n: number): Bar[] | null {
  const seq = seqOf(all.map((b) => b.label));
  if (!seq) return null;
  const by = new Map(all.map((b) => [seq.at(b.label), b]));
  const idx = [...by.keys()];
  if (by.size !== all.length || idx.some((i) => !Number.isFinite(i))) return null;
  const lo = Math.min(seq.lo ?? Infinity, ...idx), hi = Math.max(seq.hi ?? -Infinity, ...idx);
  const sorted = () => [...all].sort((a, b) => seq.at(a.label) - seq.at(b.label));
  if ((hi - lo) / seq.step + 1 > MAX_SEQ_BARS) return sorted();
  const out: Bar[] = [];
  for (let i = lo; i <= hi; i += seq.step) out.push(by.get(i) ?? { label: seq.label(i), values: Array(n).fill(0), rows: [] });
  // 刻みに乗らない項目があれば埋めずに並べるだけ
  return out.length - out.filter((b) => !b.rows.length && !by.has(seq.at(b.label))).length === all.length ? out : sorted();
}

/** 折れ線・面の横軸の項目（日付でも数でもない文字のとき）: 棒と同じ並びで、並びのあるもの（年月・曜日…）は抜けも入れる。日付・数なら null。 */
function lineNames(values: SqlValue[]): string[] | null {
  const first = values.find((v) => v !== null && v !== "");
  if (typeof first !== "string" || DATE.test(first)) return null;
  const labels = [...new Set(values.map((v) => cellText(v) || "（空）"))];
  return seqBars(labels.map((label) => ({ label, values: [0], rows: [] })), 1)?.map((b) => b.label) ?? labels;
}

/** 棒を縦に並べるか（向きの決め方。なしは並びのある項目なら縦棒）。 */
export const barVertical = (model: Model, opts: ChartOpts | undefined) => (opts?.orient ? opts.orient === "v" : model.kind === "bar" && Boolean(model.ordered));

/** いつもと違う点の注記（「いつもと違う 3 点（同じ曜日の平均 ±2σ の外）」。なければ ""）。 */
function unusualNote(u: Unusual[] | undefined): string {
  if (!u?.length) return "";
  const count = u.reduce((a, x) => a + x.count, 0);
  return count ? `いつもと違う ${count} 点（${unusualByName(u[0].by)}の平均から外れた点）` : "";
}

/** 中身を作る材料: 列・行・使う行の番号・決め方・合わせる全体（なければ null）。 */
interface Source { columns: string[]; rows: SqlValue[][]; view: number[]; spec: ChartSpec; opts: ChartOpts; frame: Model | null }

/** 項目・色分けの値の名前。 */
const keyText = (v: SqlValue) => cellText(v) || "（空）";

/**
 * グラフの中身。given（同じ決め方で全体から作った中身）を渡すと、それに合わせる: 棒の並び・ヒストグラムの区切り・
 * 色分けの組・軸の幅を同じにする（ダッシュボードで、絞り込んだ分を全体に重ねて出すため）。
 */
export function build(columns: string[], rows: SqlValue[][], view: number[], spec: ChartSpec, given: Model | null = null): Model | null {
  if (spec.x < 0 || spec.x >= columns.length) return null;
  const frame = given && given.kind === spec.kind ? given : null;
  if (!view.length && !frame) return null;
  if (isMoreKind(spec.kind)) return buildMore(columns, rows, view, spec as MoreSpec, frame as MoreModel | null);
  // 「データの順」はタイムラインの行だけ（棒・円はもともと問いの順）
  const opts = spec.opts?.sort === "data" ? { ...spec.opts, sort: undefined } : spec.opts ?? {};
  const src: Source = { columns, rows, view, spec, opts, frame };
  if (spec.kind === "bar" || spec.kind === "pie") return barsOf(src);
  if (spec.kind === "hist") return histOf(src);
  if (spec.kind === "heat") return heatModel(columns, rows, view, spec, frame?.kind === "heat" ? frame : null);
  return xyOf(src);
}

// ---- 棒・円 -------------------------------------------------------------------------------------------

/** 棒の系列。at は行 → 系列の番号（値の列ごとの系列なら null）。 */
interface BarSeries { series: string[]; otherAt: number; at: ((r: number) => number) | null }

const barValue = (rows: SqlValue[][], r: number, y: number) => (y < 0 ? 1 : num(rows[r][y]) || 0);

/** 棒の色分け: 色分けの列の値ごとの系列（多い順の 8 つ、ほかは「その他」）。 */
function splitSeries({ rows, view, spec, frame }: Source, y: number): BarSeries {
  const keyOf = (r: number) => keyText(rows[r][spec.color]);
  let keep: string[];
  if (frame?.kind === "bar") keep = frame.series.filter((_s, i) => i !== frame.otherAt);
  else {
    const totals = new Map<string, number>();
    for (const r of view) { const k = keyOf(r); totals.set(k, (totals.get(k) ?? 0) + Math.abs(barValue(rows, r, y))); }
    keep = [...totals].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).slice(0, SLOTS).map(([k]) => k);
  }
  const at = new Map(keep.map((k, i) => [k, i]));
  const hasOther = view.some((r) => !at.has(keyOf(r))) || (frame?.kind === "bar" && frame.otherAt >= 0);
  const otherAt = hasOther ? keep.length : -1;
  return { series: hasOther ? [...keep, "その他"] : keep, otherAt, at: (r) => at.get(keyOf(r)) ?? otherAt };
}

/** 項目ごとの棒（はじめて出た順）。 */
function barsByLabel({ rows, view, spec }: Source, ys: number[], { series, at }: BarSeries): Map<string, Bar> {
  const by = new Map<string, Bar>();
  for (const r of view) {
    const label = keyText(rows[r][spec.x]);
    let b = by.get(label);
    if (!b) by.set(label, (b = { label, values: Array(series.length).fill(0), rows: [] }));
    if (at) b.values[at(r)] += barValue(rows, r, ys[0]);
    else ys.forEach((y, k) => { b!.values[k] += barValue(rows, r, y); });
    b.rows.push(r);
  }
  return by;
}

const barTotal = (b: Bar) => b.values.reduce((a, v) => a + v, 0);
/** 決めた並び（値の大きい順・小さい順・名前の順）の比べ方。 */
const BAR_ORDER: Record<"name" | "value" | "valueAsc", (a: Bar, b: Bar) => number> = {
  name: (a, b) => byName(a.label, b.label), value: (a, b) => barTotal(b) - barTotal(a), valueAsc: (a, b) => barTotal(a) - barTotal(b),
};

/** 棒の並び。ordered は、日付・月などの並びで、抜けも 0 の棒で並べた印。 */
function inOrder({ spec, opts, frame }: Source, by: Map<string, Bar>, n: number): { all: Bar[]; ordered: boolean } {
  const all = [...by.values()];
  if (frame?.kind === "bar" || frame?.kind === "pie") {
    const known = new Set(frame.bars.map((b) => b.label));
    return {
      all: [...frame.bars.map((f) => by.get(f.label) ?? { label: f.label, values: Array(n).fill(0), rows: [] }), ...all.filter((b) => !known.has(b.label))],
      ordered: frame.kind === "bar" && Boolean(frame.ordered),
    };
  }
  const seq = spec.kind !== "pie" && !opts.sort ? seqBars(all, n) : null;
  if (seq) return { all: seq, ordered: true };
  if (opts.sort) all.sort(BAR_ORDER[opts.sort as keyof typeof BAR_ORDER] ?? BAR_ORDER.valueAsc);
  return { all, ordered: false };
}

/** 円: 小さいもの（全体の other % 未満・12 を超える分）を「その他」に。 */
function pieModel({ opts, frame }: Source, all: Bar[], series: string[]): Model {
  const sum = all.reduce((a, b) => a + Math.abs(b.values[0]), 0) || 1;
  const order = frame?.kind === "pie" ? all : [...all].sort((a, b) => Math.abs(b.values[0]) - Math.abs(a.values[0]));
  // 全体に合わせるときは、扇も全体と同じ（絞っても、扇の並びと色が変わらないように）
  const known = frame?.kind === "pie" ? new Set(frame.bars.map((b) => b.label)) : null;
  const big = new Set(order.filter((b, i) => b.label !== "その他" && (known ? known.has(b.label) : i < PIE_SLICES && Math.abs(b.values[0]) / sum * 100 >= (opts.other ?? 0))));
  const rest = all.filter((b) => !big.has(b));
  const bars = all.filter((b) => big.has(b));
  let note = "";
  if (rest.length) {
    bars.push({ label: "その他", values: [rest.reduce((a, b) => a + b.values[0], 0)], rows: rest.flatMap((b) => b.rows) });
    const n = rest.filter((b) => b.rows.length).length;
    if (n) note = `${n} 件を「その他」に集約`;
  }
  return { kind: "pie", bars, series, otherAt: -1, labelWidth: 0, note, stats: NO_STATS };
}

function barsOf(src: Source): Model {
  const { columns, spec, opts } = src;
  const pie = spec.kind === "pie";
  const split = !pie && spec.color >= 0 && spec.color < columns.length && spec.color !== spec.x;
  const ys = pie || split ? [spec.ys[0] ?? -1] : spec.ys.length ? spec.ys.slice(0, SLOTS) : [-1];
  const parts = split ? splitSeries(src, ys[0]) : { series: ys.map((y) => (y < 0 ? "件数" : columns[y])), otherAt: -1, at: null };
  const { series, otherAt } = parts;
  const { all, ordered } = inOrder(src, barsByLabel(src, ys, parts), series.length);
  if (pie) return pieModel(src, all, series);
  const max = ordered ? MAX_SEQ_BARS : MAX_BARS;
  const bars = all.slice(0, max);
  // 平均・中央値の線は記録のある棒で（抜けを埋めた 0 の棒は入れない）
  const real = ordered ? bars.filter((b) => b.rows.length) : bars;
  // いつもと違う: 系列が 1 つで、100% 積み上げでないとき（項目が日付なら同じ曜日・同じ月とも比べられる）
  const one = series.length === 1;
  const unusual = opts.unusual && one && opts.stack !== "percent" ? [unusualOf(bars.map((b) => labelTime(b.label)), bars.map((b) => b.values[0]), opts.unusual)] : undefined;
  const notes = [all.length > max ? `先頭の ${max} 件（他 ${all.length - max} 件は表で確認）` : "", unusualNote(unusual)].filter(Boolean);
  return { kind: "bar", bars, series, otherAt, labelWidth: Math.max(0, ...bars.map((b) => textWidth(b.label))) + 12,
    note: notes.join("。"), stats: one ? statsOf(real.map((b) => b.values[0])) : NO_STATS, ...(unusual ? { unusual } : {}), ...(ordered ? { ordered } : {}) };
}

// ---- ヒストグラム -------------------------------------------------------------------------------------

function histOf({ rows, view, spec, opts, frame }: Source): Model | null {
  const pts = view.map((r) => [num(rows[r][spec.x]), r] as const).filter(([v]) => Number.isFinite(v));
  let lo: number, hi: number, n: number;
  if (frame?.kind === "hist") {
    ({ lo, hi } = frame);
    n = frame.bins.length;
  } else {
    if (!pts.length) return null;
    lo = leastOf(pts, ([v]) => v);
    hi = mostOf(pts, ([v]) => v);
    if (lo === hi) { lo -= 0.5; hi += 0.5; }
    n = opts.bins ?? Math.min(30, Math.max(5, Math.round(Math.sqrt(pts.length))));
  }
  const width = (hi - lo) / n;
  const bins: Bin[] = Array.from({ length: n }, (_v, i) => ({ lo: lo + i * width, hi: lo + (i + 1) * width, rows: [] as number[] }));
  for (const [v, r] of pts) {
    const i = Math.floor((v - lo) / width);
    if (i >= 0 && i <= n) bins[Math.min(n - 1, i)].rows.push(r);
  }
  return { kind: "hist", bins, lo, hi, note: "", labelWidth: 0, stats: statsOf(pts.map(([v]) => v)) };
}

// ---- 折れ線・面・散布図 -------------------------------------------------------------------------------

/** 横軸の読み方: 項目の並び（names）・日時（time）・数。of は値 → 横軸の数（読めなければ NaN）。 */
interface XScale { names: string[] | null; time: boolean; of: (v: SqlValue) => number }

function xScaleOf({ rows, view, spec }: Source, lineLike: boolean, f: XyLike | null): XScale {
  const names = !lineLike ? null : f ? f.names ?? null : lineNames(view.map((r) => rows[r][spec.x]));
  const nameAt = new Map(names?.map((n, i) => [n, i]));
  const time = lineLike && !names && (f ? f.time : typeof rows[view[0]]?.[spec.x] === "string");
  return { names, time, of: (v) => (names ? nameAt.get(keyText(v)) ?? NaN : time ? timeOf(v) : num(v)) };
}

/** 色分けの列の値ごとの組（多い順。ほかは「その他」）。 */
function groupsByColor({ rows, view, spec }: Source, y: number, x: XScale, f: XyLike | null): Group[] {
  let keep: string[];
  if (f) keep = f.groups.filter((g) => !g.other).map((g) => g.name);
  else {
    const counts = new Map<string, number>();
    for (const r of view) { const k = keyText(rows[r][spec.color]); counts.set(k, (counts.get(k) ?? 0) + 1); }
    const cap = spec.kind === "scatter" ? SCATTER_SLOTS : SLOTS;
    keep = [...counts].sort((a, b) => b[1] - a[1]).slice(0, cap).map(([k]) => k);
  }
  const named = new Map<string, Group>(keep.map((k) => [k, { name: k, points: [], other: false }]));
  const other: Group = { name: "その他", points: [], other: true };
  for (const r of view) {
    const at = x.of(rows[r][spec.x]);
    const v = y < 0 ? 1 : num(rows[r][y]);
    if (!Number.isFinite(at) || !Number.isFinite(v)) continue;
    (named.get(keyText(rows[r][spec.color])) ?? other).points.push({ x: at, y: v, rows: [r] });
  }
  return other.points.length || f?.groups.some((g) => g.other) ? [...named.values(), other] : [...named.values()];
}

/** 値の列ごとの組。 */
function groupsByValue({ columns, rows, view, spec }: Source, ys: number[], x: XScale): Group[] {
  return ys.slice(0, spec.kind === "scatter" ? 1 : SLOTS).map((y) => {
    const points: Point[] = [];
    for (const r of view) {
      const at = x.of(rows[r][spec.x]);
      const v = y < 0 ? 1 : num(rows[r][y]);
      if (Number.isFinite(at) && Number.isFinite(v)) points.push({ x: at, y: v, rows: [r] });
    }
    return { name: y < 0 ? "件数" : columns[y], points, other: false };
  });
}

/** 横軸の順に並べ、同じ横軸の値は足して 1 点にする（線が縦に行き来しないように）。足したものがあれば true。 */
function mergeSameX(groups: Group[]): boolean {
  let merged = false;
  for (const g of groups) {
    g.points.sort((a, b) => a.x - b.x);
    const out: Point[] = [];
    for (const p of g.points) {
      const last = out[out.length - 1];
      if (last && last.x === p.x) { last.y += p.y; last.rows.push(...p.rows); merged = true; } else out.push({ ...p, rows: [...p.rows] });
    }
    g.points = out;
  }
  return merged;
}

/** 軸の範囲（全体に合わせるときは、全体の範囲も入れる）。 */
function xyRange(all: Point[], names: string[] | null, lineLike: boolean, f: XyLike | null) {
  let [xlo, xhi] = [Math.min(leastOf(all, (p) => p.x), f?.xlo ?? Infinity), Math.max(mostOf(all, (p) => p.x), f?.xhi ?? -Infinity)];
  let [ylo, yhi] = [Math.min(leastOf(all, (p) => p.y), f?.ylo ?? Infinity), Math.max(mostOf(all, (p) => p.y), f?.yhi ?? -Infinity)];
  if (!Number.isFinite(xlo)) [xlo, xhi, ylo, yhi] = [0, 1, 0, 1];
  if (names) [xlo, xhi] = [0, names.length - 1];
  if (xlo === xhi) { xlo -= 1; xhi += 1; }
  if (lineLike) ylo = Math.min(0, ylo);
  if (ylo === yhi) { ylo -= 1; yhi += 1; }
  return { xlo, xhi, ylo, yhi };
}

function xyOf(src: Source): Model | null {
  const { columns, view, spec, opts, frame } = src;
  const f = frame?.kind === "line" || frame?.kind === "area" || frame?.kind === "scatter" ? frame : null;
  const lineLike = spec.kind === "line" || spec.kind === "area";
  const x = xScaleOf(src, lineLike, f);
  const { names, time } = x;
  const ys = spec.ys.length ? spec.ys : [-1];
  const groups = spec.color >= 0 && spec.color < columns.length ? groupsByColor(src, ys[0], x, f) : groupsByValue(src, ys, x);
  const merged = lineLike && mergeSameX(groups);
  const all = groups.flatMap((g) => g.points);
  const used = all.reduce((n, p) => n + p.rows.length, 0);
  if (!all.length && !f) return null;
  const range = xyRange(all, names, lineLike, f);
  const dropped = spec.color >= 0 || groups.length === 1 ? view.length - used : 0;
  // いつもと違う: 折れ線・面の系列ごと（積み上げでないとき）
  const unusual = opts.unusual && lineLike && !opts.stack ? groups.map((g) => unusualOf(g.points.map((p) => (names ? labelTime(names[p.x]) : time ? p.x : NaN)), g.points.map((p) => p.y), opts.unusual!)) : undefined;
  const notes = [merged ? "同じ横軸の行は値を合計して 1 点に表示" : "", dropped > 0 ? `値のない ${dropped} 行は表示なし` : "", unusualNote(unusual)].filter(Boolean);
  return { kind: spec.kind as "line", groups, time, ...range, labelWidth: 0, note: notes.join("。"),
    stats: groups.length === 1 ? statsOf(groups[0].points.map((p) => p.y)) : NO_STATS, ...(unusual ? { unusual } : {}), ...(names ? { names } : {}) };
}

/** カレンダーヒート: 日時の列（横軸の列）の曜日・時などを行と列に、件数（値の列があれば合計）で塗る。 */
function heatModel(columns: string[], rows: SqlValue[][], view: number[], spec: ChartSpec, frame: (Model & { kind: "heat" }) | null): Model | null {
  const { rows: rp, cols: cp } = spec.opts?.heat ?? { rows: "weekday", cols: "hour" };
  const y = spec.ys[0] ?? -1;
  const cells = new Map<string, Cell>();
  const years = new Set<number>();
  let skipped = 0;
  for (const r of view) {
    const t = timeOf(rows[r][spec.x]);
    if (!Number.isFinite(t)) { skipped++; continue; }
    const [a, b] = [partOf(t, rp), partOf(t, cp)];
    if (rp === "year") years.add(a);
    if (cp === "year") years.add(b);
    const v = y < 0 ? 1 : num(rows[r][y]);
    if (!Number.isFinite(v)) { skipped++; continue; }
    const k = `${a}|${b}`;
    const c = cells.get(k) ?? { r: a, c: b, value: 0, rows: [] };
    c.value += v;
    c.rows.push(r);
    cells.set(k, c);
  }
  if (!cells.size && !frame) return null;
  const range = (part: TimePart, had: string[] | undefined): number[] => {
    if (part !== "year") { const [lo, hi] = PART_RANGE[part]; return Array.from({ length: hi - lo + 1 }, (_v, i) => lo + i); }
    const ys = new Set([...years, ...(had ?? []).map((n) => Number.parseInt(n, 10))]);
    return [...ys].filter(Number.isFinite).sort((a, b) => a - b);
  };
  const rv = range(rp, frame?.rowNames);
  const cv = range(cp, frame?.colNames);
  const out = [...cells.values()].map((c) => ({ ...c, r: rv.indexOf(c.r), c: cv.indexOf(c.c) })).filter((c) => c.r >= 0 && c.c >= 0);
  const max = Math.max(frame?.max ?? 0, ...out.map((c) => c.value), 0);
  return {
    kind: "heat", rowNames: rv.map((v) => partName(rp, v)), colNames: cv.map((v) => partName(cp, v)), cells: out, max,
    note: skipped ? `日時のない ${skipped} 行は表示なし` : "", labelWidth: Math.max(0, ...rv.map((v) => textWidth(partName(rp, v)))) + 12, stats: NO_STATS,
  };
}

/** 系列の名前（凡例・色の決め方の並び。「その他」は other）。円は項目ごと。 */
export function seriesOf(model: Model): { name: string; other: boolean }[] {
  if (isMoreModel(model)) return moreSeries(model);
  if (model.kind === "pie") return model.bars.map((b) => ({ name: b.label, other: b.label === "その他" }));
  if (model.kind === "bar") return model.series.map((name, i) => ({ name, other: i === model.otherAt }));
  if (model.kind === "hist") return [{ name: "件数", other: false }];
  if (model.kind === "heat") return [];
  return model.groups.map((g) => ({ name: g.name, other: g.other }));
}

type MarkKey = [string, { x: unknown; y: number; series: string; row: number | null }];

/** 印ごとの [鍵, 中身]（ダッシュボードの式 style(x) に渡す。x は横軸の値、y は縦軸の値、series は系列、row は元の行の番号）。 */
export function markKeys(model: Model, columns: string[], rows: SqlValue[][], spec: ChartSpec): MarkKey[] {
  if (isMoreModel(model)) return moreMarkKeys(model);
  if (model.kind === "bar" || model.kind === "pie") return model.bars.flatMap((b, i) => b.values.map((v, s) => [`b${i}.${s}`, { x: b.label, y: v, series: model.series[s], row: b.rows[0] ?? null }] as MarkKey));
  if (model.kind === "hist") return model.bins.map((b, i) => [`h${i}`, { x: `${fmtNum(b.lo)} 〜 ${fmtNum(b.hi)}`, y: b.rows.length, series: "件数", row: b.rows[0] ?? null }]);
  if (model.kind === "heat") return model.cells.map((c, i) => [`m${i}`, { x: `${model.rowNames[c.r]}・${model.colNames[c.c]}`, y: c.value, series: "", row: c.rows[0] ?? null }]);
  return model.groups.flatMap((g, s) => g.points.map((p, i) => [`c${s}.${i}`, { x: model.names ? model.names[p.x] : model.time ? rows[p.rows[0]]?.[spec.x] ?? null : p.x, y: p.y, series: g.name, row: p.rows[0] ?? null }] as MarkKey));
}

/** 範囲（データの値）に入る点の行（折れ線・面は横の範囲だけ、散布図は四角）。 */
export function rowsInRange(model: Model, x0: number, x1: number, y0: number, y1: number): number[] {
  if (model.kind !== "line" && model.kind !== "area" && model.kind !== "scatter") return [];
  const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
  const hit = model.groups.flatMap((g) => g.points).filter((p) => p.x >= ax && p.x <= bx && (model.kind !== "scatter" || (p.y >= ay && p.y <= by))).flatMap((p) => p.rows);
  return [...new Set(hit)];
}
