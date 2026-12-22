// 地点の雲量の予報（SQL の関数 CLOUD_COVER の中身）: 「雲量マップ」と同じ予報の、その地点の升・いちばん近い時刻の値。
// SQL の関数は待てないので、まだ読んでいない時刻は NULL を返して覚え、読み終えたら onCloudsRead で知らせる（ダッシュボードが問い直す）。
// 待てる所（データの読み込み・SQL の画面）は withClouds で、読んでから計算し直す。予報の読み方は setCloudOpener で渡す
// （ページは src/dash/cloud-setup.ts。NOAA の GFS なら地点は外に送らない）。DOM なし（単体テストが読む）。
import { msOfText } from "../core/zone";
import { shapeOf } from "../sql/geo";

/** 読んだ予報: 時刻の並びと、地点の値。 */
export interface PointForecast {
  /** 予報の時刻（ms、早い順）。 */
  times: readonly number[];
  /** 地点の times[index] の雲量（0〜100、値なしは null）。まだ読んでいなければ undefined（fill が読む物に足す）。 */
  get(lon: number, lat: number, index: number): number | null | undefined;
  /** get が undefined を返した物を読む。読めなかった物があれば、その理由（しばらくは null を返す）。なければ ""。 */
  fill(): Promise<string>;
}

/** 開いた予報を使う間（ms。過ぎたら、いちばん新しい予報を開き直す）。開けなかったら RETRY_MS は聞き直さない。 */
const KEEP_MS = 60 * 60_000;
const RETRY_MS = 60_000;
/** 予報の時刻からこれより離れた日時は、予報なし（3 時間ごとの予報の半分）。 */
const NEAR_MS = 90 * 60_000;
/** 日付だけのときに平均する、その地点の日中の時刻（時）。 */
const DAYTIME = [9, 12, 15];
const HOUR = 3600_000;
const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

let opener: (() => Promise<PointForecast>) | null = null;
let forecast: PointForecast | null = null;
let openedAt = 0;
let failedAt = 0;
/** 読んでいないので NULL を返した数（増えていたら、読んでから計算し直す）。 */
let misses = 0;
let job: Promise<void> | null = null;
const listeners = new Set<(problem: string) => void>();

/** 予報の読み方（ページの始めに 1 回）。渡し直すと、読んだ予報を忘れる。 */
export function setCloudOpener(f: (() => Promise<PointForecast>) | null): void {
  opener = f;
  forgetClouds();
}

/** 読んだ予報を忘れる（設定ファイルを開き直した）。 */
export function forgetClouds(): void {
  forecast = null;
  openedAt = failedAt = 0;
}

/** 予報を読み終えたら呼ぶ（problem は読めなかった理由。なければ ""）。外すときは返した関数を呼ぶ。 */
export function onCloudsRead(f: (problem: string) => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** 文が CLOUD_COVER を使うか。 */
export const usesClouds = (text: string): boolean => /\bCLOUD_COVER\s*\(/i.test(text);

/** まだ読んでいない予報で NULL を返した数。 */
export const cloudMisses = (): number => misses;

const stale = () => Date.now() - openedAt > KEEP_MS;

async function read(): Promise<void> {
  // 今の文が使う時刻を集め終えてから
  await Promise.resolve();
  let problem = "";
  if (!forecast || stale()) {
    try {
      forecast = await opener!();
      openedAt = Date.now();
      failedAt = 0;
    } catch (e) {
      failedAt = Date.now();
      // 前に開いた予報があれば、しばらくそれを使う
      if (forecast) openedAt = Date.now() - KEEP_MS + RETRY_MS;
      problem = (e as Error).message;
    }
  }
  if (forecast) problem = (await forecast.fill()) || problem;
  job = null;
  for (const f of listeners) {
    try {
      f(problem);
    } catch {
      /* 問い直しの失敗はほかに広げない */
    }
  }
}

const wake = () => { job ??= read(); };

/** 地点の、日時 ms の雲量（%。予報の外・値なし・まだ読んでいないものは null）。 */
export function cloudCoverAt(lon: number, lat: number, ms: number): number | null {
  if (!opener || !(Math.abs(lat) <= 90) || !Number.isFinite(lon) || !Number.isFinite(ms)) return null;
  if (!forecast) {
    if (failedAt && Date.now() - failedAt < RETRY_MS) return null;
    misses++;
    wake();
    return null;
  }
  if (stale()) wake();
  const at = nearest(forecast.times, ms);
  if (at < 0) return null;
  const v = forecast.get(lon, lat, at);
  if (v !== undefined) return v;
  misses++;
  wake();
  return null;
}

/** いちばん近い時刻の番号（NEAR_MS より離れていれば -1）。 */
function nearest(times: readonly number[], ms: number): number {
  let lo = 0;
  let hi = times.length - 1;
  if (hi < 0) return -1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= ms) lo = mid;
    else hi = mid;
  }
  const at = Math.abs(times[hi] - ms) < Math.abs(times[lo] - ms) ? hi : lo;
  return Math.abs(times[at] - ms) <= NEAR_MS ? at : -1;
}

/**
 * 日付のその地点の日中（9・12・15 時）の時刻（ms）。時差は経度から 3 時間きざみで（日本は +9 時間。どの地点も 3 時間ごとの予報の時刻に
 * そろうので、読む時刻が少なくて済む）。
 */
export function daytimeOf(day: string, lon: number): number[] {
  const m = DAY_ONLY.exec(day);
  if (!m) return [];
  const zone = Math.round(lon / 45) * 3;
  return DAYTIME.map((h) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + (h - zone) * HOUR);
}

const num = (v: unknown): number | null => (typeof v === "bigint" ? Number(v) : typeof v === "number" && Number.isFinite(v) ? v : null);

/** 形（WKT）の真ん中（範囲の中心）。読めなければ null。 */
function middle(wkt: string): [number, number] | null {
  const b = shapeOf(wkt)?.box;
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null;
}

/**
 * SQL の CLOUD_COVER(経度, 緯度[, 日時])・CLOUD_COVER(形状[, 日時]): 地点（形なら範囲の中心）の雲量の予報（%、整数）。
 * 日時を書かなければ今。日付だけ（YYYY-MM-DD）はその地点の日中（9・12・15 時）の平均。日時が NULL・読めない・予報の外は NULL。
 */
export function cloudCover(now: number, ...args: unknown[]): number | null {
  const shape = typeof args[0] === "string";
  if (!shape && args.length < 2) return null;
  const place = shape ? middle(args[0] as string) : [num(args[0]), num(args[1])];
  if (!place || place[0] === null || place[1] === null) return null;
  const [lon, lat] = place as [number, number];
  const rest = args.slice(shape ? 1 : 2);
  if (!rest.length) return cloudCoverAt(lon, lat, now);
  const when = rest[0];
  const text = typeof when === "string" ? when.trim() : "";
  if (DAY_ONLY.test(text)) {
    // すべての時刻を聞く（まだ読んでいない時刻をまとめて読めるように）
    const got = daytimeOf(text, lon).map((ms) => cloudCoverAt(lon, lat, ms)).filter((v): v is number => v !== null);
    return got.length ? Math.round(got.reduce((a, b) => a + b, 0) / got.length) : null;
  }
  const ms = text ? msOfText(text) : num(when);
  return ms === null ? null : cloudCoverAt(lon, lat, ms);
}

/**
 * run（SQL の実行）の中の CLOUD_COVER がまだ読んでいない予報を使ったら、読み終えるのを待って実行し直す（はじめは時刻の並び、
 * 次に使う時刻、と 2 回で済む。読めなければ NULL のまま）。
 */
export async function withClouds<T>(run: () => T, cancelled: () => boolean = () => false): Promise<T> {
  for (let i = 0; ; i++) {
    const before = misses;
    const out = run();
    if (misses === before || !job || i >= 5 || cancelled()) return out;
    await job;
  }
}
