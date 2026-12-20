// 表示の部品「雲量マップ」（設計の文書の A4。MIKAGE の「雲量マップ」ドックと同じ格子・色・時刻の送り方）の中身:
// 見え方（opts）、予報（サービスの升ごとの予報・MIKAGE の窓口の予報ファイルの格子）を 1 つの形（CloudMapData）に、
// 1 時刻の格子を地図の行（升の面・雲量・経度・緯度）と塗りに、文字（状況・予報の元・凡例）。DOM なし（単体テストが読む）。
import { type CloudGridPlaces, type CloudStyle, STYLES, STYLE_LABELS, cloudTimeText, gridPlaces, leadText, styleCss } from "../orbit/cloud-grid";
import { type CloudForecastConfig, type CloudForecasts, PAST_DAYS, keyOf } from "../orbit/weather";
import { pyRound } from "../request/py";
import { polygonWkt } from "./view-layers";

/** 見え方（パネルの編集）。 */
export interface CloudOpts {
  /** 塗り方（MIKAGE のドックの「表示」）。 */
  style: CloudStyle;
  /** サービスに聞くとき、今日より前の日数（MIKAGE のドックの「過去分」）。 */
  past: number;
  /** 開いたら再生する（大画面向け）。 */
  play: boolean;
}

export const DEFAULT_CLOUD_OPTS: CloudOpts = { style: "color", past: 0, play: false };

export function cloudOptsOf(opts: Record<string, unknown>): CloudOpts {
  const d = DEFAULT_CLOUD_OPTS;
  const past = typeof opts.past === "number" && Number.isFinite(opts.past) ? Math.max(0, Math.min(PAST_DAYS, Math.trunc(opts.past))) : d.past;
  return {
    style: opts.style === "white" || opts.style === "color" ? opts.style : d.style,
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

/** 地図に塗る格子の予報（時刻の並びと、点ごと（北の行から・行の中は西から）の時刻ごとの雲量 %。ないところは null）。 */
export interface CloudMapData extends CloudGridPlaces {
  /** 予報の名前（設定ファイルの label）。 */
  label: string;
  /** 予報ファイルの名前（MIKAGE が読んだもの。サービスは ""）。 */
  file: string;
  /** 予報を作った時刻（ms。分からなければ NaN）。 */
  issued: number;
  times: number[];
  cover: (number | null)[][];
  /** 取った範囲（経度・緯度 [西, 南, 東, 北]）。 */
  box: [number, number, number, number];
}

const value = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** サービスの升ごとの予報 → 格子（時刻は全部の升の時刻を合わせたもの。その時刻の値がない升は null。MIKAGE の write_service_file と同じ）。 */
export function dataOfForecasts(grid: CloudGridPlaces, forecasts: CloudForecasts, label: string, box: CloudMapData["box"]): CloudMapData {
  const all = new Set<number>();
  for (const s of forecasts.values()) for (const t of s.times) if (Number.isFinite(t)) all.add(t);
  const times = [...all].sort((a, b) => a - b);
  const cover = gridPlaces(grid).map((p) => {
    const s = forecasts.get(keyOf(p));
    if (!s) return times.map(() => null);
    const at = new Map<number, number>();
    s.times.forEach((t, i) => at.set(t, s.cover[i]));
    return times.map((t) => value(at.get(t)));
  });
  return { ...grid, label, file: "", issued: forecasts.issued ?? NaN, times, cover, box };
}

/** MIKAGE の窓口（cloud_map の grid）の答え → 格子（形が違えば理由を投げる）。 */
export function dataOfWindow(answer: unknown, box: CloudMapData["box"]): CloudMapData {
  const a = answer as Record<string, unknown> | null;
  const nums = (v: unknown): v is number[] => Array.isArray(v) && v.every((x) => typeof x === "number" && Number.isFinite(x));
  if (!a || typeof a !== "object" || typeof a.step !== "number" || !nums(a.lons) || !nums(a.lats) || !nums(a.times) || !Array.isArray(a.cover)
    || a.cover.length !== a.lons.length * a.lats.length) throw new Error("MIKAGE の雲量の格子の形が違う（MIKAGE を更新）");
  const times = a.times;
  const cover = (a.cover as unknown[]).map((row) => times.map((_, i) => (Array.isArray(row) ? value(row[i]) : null)));
  return {
    step: a.step, lons: a.lons, lats: a.lats, label: typeof a.label === "string" ? a.label : "", file: typeof a.file === "string" ? a.file : "",
    issued: value(a.issued) ?? NaN, times, cover, box,
  };
}

/** 1 時刻の地図の行（升の面・雲量・経度・緯度。値のない升は出さない）と塗り。雲量は 0〜100 の整数（MIKAGE が格子のファイルに書く値）。 */
export function cellRows(data: CloudMapData, index: number, style: CloudStyle): { columns: string[]; rows: unknown[][]; fills: string[] } {
  const rows: unknown[][] = [];
  const fills: string[] = [];
  const h = data.step / 2;
  const w = data.lons.length;
  data.cover.forEach((values, k) => {
    const v = values[index];
    if (v === null || v === undefined) return;
    const lon = data.lons[k % w];
    const lat = data.lats[Math.floor(k / w)];
    const s = Math.max(-90, lat - h);
    const n = Math.min(90, lat + h);
    const pct = Math.max(0, Math.min(100, pyRound(v)));
    rows.push([polygonWkt([[[lon - h, s], [lon + h, s], [lon + h, n], [lon - h, n]]]), pct, lon, lat]);
    fills.push(styleCss(style, pct));
  });
  return { columns: ["SHAPE", "雲量（%）", "経度", "緯度"], rows, fills };
}

/** 時刻の文字（「2026-11-08 06:00 UTC（日本時間 15:00）・予報 +6 h」。MIKAGE のドックと同じ）。 */
export function frameText(data: CloudMapData, index: number): string {
  const t = data.times[index];
  if (t === undefined) return "";
  const lead = leadText(t, data.issued);
  return cloudTimeText(t) + (lead ? `・${lead}` : "");
}

/** 取った格子の様子（「Open-Meteo: 9 × 7 点（0.25° 間隔）・384 時刻」。MIKAGE のドックと同じ。ファイルは名前と予報の作成）。 */
export function statusText(data: CloudMapData): string {
  let text = `${data.label}${data.file ? `（${data.file}）` : ""}: ${data.lons.length} × ${data.lats.length} 点（${data.step}° 間隔）・${data.times.length} 時刻`;
  if (Number.isFinite(data.issued)) text += `・予報の作成 ${cloudTimeText(data.issued, "utc")}`;
  return text;
}

/** 予報の元（MIKAGE のドックの文。window: MIKAGE から開いた）。 */
export function sourceText(config: CloudForecastConfig | null, window: boolean): string {
  if (!config) return "雲量予報は使わない（組織の設定）";
  if (config.url) return `${config.label}（地図の表示範囲を最大 20 × 20 点で取得）`;
  return window
    ? `${config.label}: 予報ファイル（MIKAGE が読む。地図の表示範囲を最大 20 × 20 点で取得）`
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
export function movedAway(got: CloudMapData["box"], now: CloudMapData["box"] | null): boolean {
  if (!now) return false;
  const area = (b: CloudMapData["box"]) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
  const inter: CloudMapData["box"] = [Math.max(got[0], now[0]), Math.max(got[1], now[1]), Math.min(got[2], now[2]), Math.min(got[3], now[3])];
  const a = area(now);
  const g = area(got);
  if (!(a > 0 && g > 0)) return false;
  return area(inter) < a / 2 || a > g * 4 || g > a * 4;
}
