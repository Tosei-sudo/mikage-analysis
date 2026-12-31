// 光学の撮像の雲量の予報（設定ファイルの cloudForecast。MIKAGE の mikage/core/plan/weather.py を移したもの。決まりは同じ）。
// Open-Meteo の形の予報のサービス（url）に、場所を 0.25° の升にまとめて 50 か所ずつ聞く（雲量は 1 時間ごと、16 日先まで）。
// 閉じたネットワークの予報ファイル（file・folder）は MIKAGE が読む（表示の窓口）。
// 場所はサービスに送るので、聞くのは使う人が予報を入れたときだけ。DOM なし（単体テストと Worker が読む）。

/** Open-Meteo の形の予報 API（url）か、予報ファイル（file）・フォルダ（folder）。 */
export interface CloudForecastConfig {
  url: string;
  label: string;
  file: string;
  folder: string;
}
export const DEFAULT_CLOUD_FORECAST: CloudForecastConfig = { url: "https://api.open-meteo.com/v1/forecast", label: "Open-Meteo", file: "", folder: "" };
/** 予報の届く先（日）。 */
export const FORECAST_DAYS = 16;
/** これより近い場所（度）は 1 つの予報。 */
export const GRID = 0.25;
/** 1 回に聞く場所の数。 */
export const PER_REQUEST = 50;
/** 今日より前に聞ける日数（Open-Meteo の past_days）。 */
export const PAST_DAYS = 92;

/** ファイルから読む（サービスに聞かない）か。 */
export const isLocal = (c: CloudForecastConfig): boolean => Boolean(c.file || c.folder);

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const isUrl = (v: unknown): v is string => typeof v === "string" && /^https?:\/\/\S+$/i.test(v.trim());

/** 設定ファイルの cloudForecast（url・file・folder のどれか 1 つ、false はなし。読めなければ既定）。 */
export function cloudForecastOf(value: unknown, problems: string[] = []): CloudForecastConfig | null {
  if (value === false || value === null || value === undefined) return null;
  if (isObj(value)) {
    const label = typeof value.label === "string" && value.label.trim() ? value.label.trim() : "";
    const paths = (["file", "folder"] as const).filter((k) => k in value);
    if (paths.length === 1 && !("url" in value)) {
      const path = value[paths[0]];
      if (typeof path === "string" && path.trim()) return { url: "", label: label || "雲量予報（取り込み）", file: "", folder: "", [paths[0]]: path.trim() };
    } else if (!paths.length && isUrl(value.url)) return { url: value.url, label: label || "雲量予報", file: "", folder: "" };
  }
  problems.push('cloudForecast は { "url": "…/v1/forecast" }・{ "folder": "…" }・{ "file": "….tif" } のいずれか 1 つか false で指定');
  return DEFAULT_CLOUD_FORECAST;
}

/** 1 か所の 1 時間ごとの雲量: 時刻（ms）と %（ないところは NaN）。 */
export interface CloudSeries {
  times: number[];
  cover: number[];
}

/** 升ごとの予報（keyOf）と、予報を作った時刻（issued、ms。分からなければ NaN）。 */
export type CloudForecasts = Map<string, CloudSeries> & { issued?: number };

/** ms の雲量（前後の時刻の間をつなぐ。予報の外は null）。 */
export function cloudAt(series: CloudSeries, ms: number): number | null {
  const { times, cover } = series;
  if (!times.length || ms < times[0] || ms > times[times.length - 1]) return null;
  let lo = 0;
  let hi = times.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= ms) lo = mid;
    else hi = mid;
  }
  const a = cover[lo];
  const b = cover[hi];
  if (!(Number.isFinite(a) && Number.isFinite(b))) return Number.isFinite(a) ? a : Number.isFinite(b) ? b : null;
  const f = times[hi] === times[lo] ? 0 : (ms - times[lo]) / (times[hi] - times[lo]);
  return a + (b - a) * f;
}

const jsRound = (x: number) => Math.floor(x + 0.5);
/** 数を JavaScript の書き方で（35.75・140・0）。 */
const numberText = (v: number) => (v === 0 ? "0" : String(v));

/** 場所（経度・緯度）の升の鍵（「緯度,経度」）。 */
export function keyOf(place: readonly number[]): string {
  const [lon, lat] = place;
  return `${numberText(jsRound(lat / GRID) * GRID)},${numberText(jsRound(lon / GRID) * GRID)}`;
}

/** 応答の 1 か所 → 予報（形が違えば null）。 */
export function seriesOf(entry: unknown): CloudSeries | null {
  const hourly = isObj(entry) ? entry.hourly : null;
  if (!isObj(hourly) || !Array.isArray(hourly.time) || !Array.isArray(hourly.cloud_cover)) return null;
  const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const times = hourly.time.map((t) => (num(t) ? t * 1000 : Date.parse(`${t}Z`)));
  const cover = hourly.cloud_cover.map((v) => (num(v) ? v : NaN));
  return { times: times.map((t) => (Number.isFinite(t) ? t : NaN)), cover };
}

/** 場所の予報を聞く URL（升の鍵とその URL。past_days は今日より前も）。 */
export function forecastUrls(config: CloudForecastConfig, places: readonly (readonly number[])[], pastDays = 0): [string[], string][] {
  const cells = new Map<string, [number, number]>();
  for (const p of places) {
    const key = keyOf(p);
    if (!cells.has(key)) {
      const [lat, lon] = key.split(",").map(Number);
      cells.set(key, [lon, lat]);
    }
  }
  const keys = [...cells.keys()];
  const out: [string[], string][] = [];
  for (let i = 0; i < keys.length; i += PER_REQUEST) {
    const batch = keys.slice(i, i + PER_REQUEST);
    const query = new URLSearchParams({
      latitude: batch.map((k) => cells.get(k)![1].toFixed(2)).join(","),
      longitude: batch.map((k) => cells.get(k)![0].toFixed(2)).join(","),
      hourly: "cloud_cover",
      forecast_days: String(FORECAST_DAYS),
      timezone: "GMT",
      timeformat: "unixtime",
    });
    if (pastDays > 0) query.set("past_days", String(Math.min(PAST_DAYS, Math.trunc(pastDays))));
    out.push([batch, `${config.url}${config.url.includes("?") ? "&" : "?"}${query.toString()}`]);
  }
  return out;
}

/** 場所の予報を升ごとにサービスへ聞く（ask は URL を聞いて JSON を返す。予報ファイルは MIKAGE の窓口で）。 */
export async function fetchClouds(config: CloudForecastConfig, places: readonly (readonly number[])[], ask: (url: string) => Promise<unknown>,
  cancelled?: () => boolean, pastDays = 0): Promise<CloudForecasts> {
  const out: CloudForecasts = new Map();
  for (const [batch, url] of forecastUrls(config, places, pastDays)) {
    if (cancelled?.()) break;
    const value = await ask(url);
    const entries = Array.isArray(value) ? value : [value];
    batch.forEach((key, k) => {
      const series = k < entries.length ? seriesOf(entries[k]) : null;
      if (series) out.set(key, series);
    });
  }
  return out;
}

interface CloudOp {
  satellite: number;
  target: number;
  time: number;
  cloud?: number | null;
}

/** 光学の衛星の機会に、その時刻の予報の雲量（cloud、%）を付ける（予報の外・SAR はなし）。付けた数を返す。 */
export function applyClouds(ops: CloudOp[], sats: readonly { sar: boolean }[], targets: readonly { center: readonly number[] }[], forecasts: Map<string, CloudSeries>): number {
  let n = 0;
  for (const op of ops) {
    op.cloud = null;
    if (sats[op.satellite].sar) continue;
    const series = forecasts.get(keyOf(targets[op.target].center));
    const cover = series ? cloudAt(series, op.time) : null;
    if (cover !== null) {
      op.cloud = jsRound(cover);
      n++;
    }
  }
  return n;
}

/** 光学の機会が要る予報の場所（now から予報の届く先まで）。 */
export function placesFor(ops: CloudOp[], sats: readonly { sar: boolean }[], targets: readonly { center: readonly number[] }[], now: number): number[][] {
  const until = now + FORECAST_DAYS * 86400000;
  const seen = new Set<number>();
  for (const op of ops) if (!sats[op.satellite].sar && now - 3600000 <= op.time && op.time <= until) seen.add(op.target);
  return [...seen].map((t) => [...targets[t].center]);
}
