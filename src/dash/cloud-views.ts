// 表示の部品「雲量マップ」（設計の文書の A4。MIKAGE の「雲量マップ」ドックと同じ色・時刻の送り方）の中身:
// 見え方（opts）、1 時刻の格子を地図の画像に、文字（状況・予報の元・凡例）。予報を読むのは cloud-source.ts。DOM なし（単体テストが読む）。
import { NO_VALUE, type Raster, type RasterGrid } from "../map/raster";
import type { LonLatBox } from "../map/world";
import { type CloudStyle, STYLES, STYLE_LABELS, cloudTimeText, leadText, styleColor, styleCss } from "../orbit/cloud-grid";
import { GFS_LABEL } from "../orbit/gfs";
import { type CloudForecastConfig, PAST_DAYS } from "../orbit/weather";
import { pyRound } from "../request/py";
import { clockText, timeText } from "../core/zone";

/** 見え方（パネルの編集）。 */
export interface CloudOpts {
  /** 塗り方（MIKAGE のドックの「表示」に、モノクロを足したもの）。 */
  style: CloudStyle;
  /** サービスに聞くとき、今日より前の日数（MIKAGE のドックの「過去分」）。 */
  past: number;
  /** 開いたら再生する（大画面向け）。 */
  play: boolean;
}

export const DEFAULT_CLOUD_OPTS: CloudOpts = { style: "mono", past: 0, play: false };

export function cloudOptsOf(opts: Record<string, unknown>): CloudOpts {
  const d = DEFAULT_CLOUD_OPTS;
  const past = typeof opts.past === "number" && Number.isFinite(opts.past) ? Math.max(0, Math.min(PAST_DAYS, Math.trunc(opts.past))) : d.past;
  return {
    style: typeof opts.style === "string" && Object.hasOwn(STYLES, opts.style) ? (opts.style as CloudStyle) : d.style,
    past,
    play: typeof opts.play === "boolean" ? opts.play : d.play,
  };
}

/** 保存する見え方（既定と同じものは書かない）。 */
export function cloudOptsValue(o: CloudOpts): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(DEFAULT_CLOUD_OPTS) as (keyof CloudOpts)[]) if (o[k] !== DEFAULT_CLOUD_OPTS[k]) out[k] = o[k];
  return out;
}

/** 1 時刻ずつ読む予報の格子（src/dash/cloud-source.ts が作る）。 */
export interface CloudSource {
  /** 予報の名前（設定ファイルの label。NOAA は「NOAA GFS」）。 */
  label: string;
  /** 予報ファイルの名前（MIKAGE が読んだもの。サービスは ""）。 */
  file: string;
  /** 予報の元の格子の全体か、地図の表示範囲を最大 20 × 20 点で聞いたものか（点なら取った範囲を box に）。 */
  whole: boolean;
  box: LonLatBox | null;
  grid: RasterGrid;
  /** 時刻（昇順）と、それぞれの予報を作った時刻（ms。分からなければ NaN）。 */
  times: number[];
  issued: number[];
  /** その時刻の格子の名前（読んだものを覚えておく鍵。同じ予報なら読み直しても同じ）。 */
  key: (index: number) => string;
  /** その時刻の雲量（升ごとの 0〜100。値なしは 255）。 */
  read: (index: number) => Promise<Uint8Array>;
}

/** 雲量（%）→ 1 バイト（0〜100 の整数。MIKAGE が格子のファイルに書く値と同じ丸め）。 */
export const coverByte = (v: number | null | undefined): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(100, pyRound(v))) : NO_VALUE);

/** 塗り方の色の表（値 0〜255 → 色。値なしは透明）。 */
export function rasterColors(style: CloudStyle): Uint8Array {
  const out = new Uint8Array(1024);
  for (let v = 0; v < NO_VALUE; v++) out.set(styleColor(style, v), v * 4);
  return out;
}

/** 1 時刻の格子の画像。 */
export const rasterOf = (grid: RasterGrid, values: Uint8Array, style: CloudStyle): Raster => ({ ...grid, values, colors: rasterColors(style), name: "雲量（%）" });

/** 時刻の文字（「2026-11-08 06:00 UTC（日本時間 15:00）・予報 +6 h」。MIKAGE のドックと同じ）。 */
export function frameText(source: Pick<CloudSource, "times" | "issued">, index: number): string {
  const t = source.times[index];
  if (t === undefined) return "";
  const lead = leadText(t, source.issued[index]);
  return cloudTimeText(t) + (lead ? `・${lead}` : "");
}

/** 時刻 ms の前後の予報（times の番号 a・b と、a から b へ進んだ割合 f）。予報の外は null。 */
export function around(times: readonly number[], ms: number): { a: number; b: number; f: number } | null {
  const last = times.length - 1;
  if (last < 0 || !(ms >= times[0] && ms <= times[last])) return null;
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= ms) lo = mid;
    else hi = mid;
  }
  if (ms === times[lo] || lo === hi) return { a: lo, b: lo, f: 0 };
  return ms === times[hi] ? { a: hi, b: hi, f: 0 } : { a: lo, b: hi, f: (ms - times[lo]) / (times[hi] - times[lo]) };
}

/** 前後の予報の間の雲量（升ごとの内挿。撮像の機会の雲量と同じ、時刻の割合で。片方が値なしなら、ある方）。 */
export function between(a: Uint8Array, b: Uint8Array, f: number): Uint8Array {
  if (a === b || f <= 0) return a;
  const out = new Uint8Array(a.length);
  const w = Math.round(f * 256);
  for (let i = 0; i < out.length; i++) {
    const x = a[i];
    const y = b[i];
    out[i] = x === NO_VALUE ? y : y === NO_VALUE ? x : (x * (256 - w) + y * w + 128) >> 8;
  }
  return out;
}

/** ページの時刻の雲量の元（「10:00 と 11:00 の予報から内挿・予報 +31 h」。予報の時刻ちょうどなら「10:00 の予報・…」）。 */
export function aroundText(source: Pick<CloudSource, "times" | "issued">, at: { a: number; b: number }): string {
  const { times, issued } = source;
  const lead = leadText(times[at.a], issued[at.a]);
  return (at.a === at.b ? `${clockText(times[at.a])} の予報` : `${clockText(times[at.a])} と ${clockText(times[at.b])} の予報から内挿`) + (lead ? `・${lead}` : "");
}

/** 予報の届く範囲（「2026-12-26 09:00〜2027-01-11 03:00」）。 */
export const spanText = (times: readonly number[]): string => (times.length ? `${timeText(times[0])}〜${timeText(times[times.length - 1])}` : "");

const degrees = (v: number) => String(Math.round(Math.abs(v) * 1e4) / 1e4);

/** 取った格子の様子（「NOAA GFS: 1440 × 721 升（0.25° 間隔）・209 時刻・予報の作成 …」。ファイルは名前も）。 */
export function statusText(source: CloudSource): string {
  const { grid, times, issued } = source;
  const step = degrees(grid.dx) === degrees(grid.dy) ? degrees(grid.dx) : `${degrees(grid.dx)} × ${degrees(grid.dy)}`;
  let text = `${source.label}${source.file ? `（${source.file}）` : ""}: ${grid.width} × ${grid.height} ${source.whole ? "升" : "点"}（${step}° 間隔）・${times.length} 時刻`;
  const last = issued[issued.length - 1];
  if (Number.isFinite(last)) text += `・予報の作成 ${cloudTimeText(last, "utc")}`;
  return text;
}

/** 予報の読み方: MIKAGE が読む予報ファイル・NOAA の GFS（既定のサービス Open-Meteo の代わりに元の格子を）・組織の予報サービス（点で聞く）。 */
export type CloudWay = "file" | "gfs" | "points";
export function wayOf(config: CloudForecastConfig): CloudWay {
  if (!config.url) return "file";
  try {
    return /(^|\.)open-meteo\.com$/i.test(new URL(config.url).hostname) ? "gfs" : "points";
  } catch {
    return "points";
  }
}

const POINTS = "地図の表示範囲を最大 20 × 20 点で取得";

/** 予報の元（window: MIKAGE から開いた。way: 今の読み方（NOAA に届かないときは点に替わる）。 */
export function sourceText(config: CloudForecastConfig | null, window: boolean, way: CloudWay | null = config && wayOf(config)): string {
  if (!config) return "雲量予報は使わない（組織の設定）";
  if (way === "gfs") return `${GFS_LABEL}（予報の元の格子 0.25° のまま、世界全体）`;
  if (way === "points") return `${config.label}（${POINTS}）`;
  return window
    ? `${config.label}: 予報ファイル（MIKAGE が読む。元の格子のまま、ファイルの全体）`
    : `${config.label}: 予報ファイルは MIKAGE から開いたときだけ（MIKAGE の「解析・処理 ▸ 統合データ分析（ブラウザ）」から開く）`;
}

/** 凡例の帯（CSS の linear-gradient。0〜100 % を 10 % ごと）。 */
export function legendGradient(style: CloudStyle): string {
  const stops = Array.from({ length: 11 }, (_, i) => `${styleCss(style, i * 10)} ${i * 10}%`);
  return `linear-gradient(to right, ${stops.join(", ")})`;
}

export const styleLabel = (style: CloudStyle): string => STYLE_LABELS[style];

/** 地図の凡例の項目（MIKAGE の色の帯と同じ段: 「雲量 0 %」「雲量 30 %」…）。 */
export const legendItems = (style: CloudStyle): [string, string][] => STYLES[style].map(([v]) => [styleCss(style, v), `雲量 ${v} %`]);

/** 今の地図の範囲が、取った範囲から外れたか（半分以上がはみ出す・大きさが 4 倍以上違う）。 */
export function movedAway(got: LonLatBox, now: LonLatBox | null): boolean {
  if (!now) return false;
  const area = (b: LonLatBox) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const inter: LonLatBox = [Math.max(got[0], now[0]), Math.max(got[1], now[1]), Math.min(got[2], now[2]), Math.min(got[3], now[3])];
  const a = area(now);
  const g = area(got);
  if (!(a > 0 && g > 0)) return false;
  return area(inter) < a / 2 || a > g * 4 || g > a * 4;
}
