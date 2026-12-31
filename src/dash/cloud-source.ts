// 「雲量マップ」の予報の読み方。どれも 1 時刻の格子の全体を 1 度に読み（CloudSource）、読んだものは覚えておく（FrameStore）:
// - 予報ファイル: MIKAGE の表示の窓口（mikage/view/cloud_map の info・frame）が、元の格子のまま返す
// - NOAA の GFS: ページが公開の置き場から直接読む（src/orbit/gfs.ts）。全球 0.25° の元の格子
// - 組織の予報サービス（Open-Meteo の形）: 点でしか聞けないので、地図の表示範囲を最大 20 × 20 点で
// DOM なし（単体テストが読む）。
import type { RasterGrid } from "../map/raster";
import type { LonLatBox } from "../map/world";
import { gridPlaces, mapGrid } from "../orbit/cloud-grid";
import { GFS_GRID, GFS_LABEL, type GfsAsk, type GfsFrame, gfsDay, gfsFrames, gfsPath, latestRun, readGfs } from "../orbit/gfs";
import { type CloudForecastConfig, fetchClouds, keyOf } from "../orbit/weather";
import { type CloudSource, coverByte } from "./cloud-views";

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** MIKAGE の窓口（予報ファイル）。info はファイルの形、frame はその時刻の格子の全体。 */
export async function fileSource(info: () => Promise<unknown>, frame: (query: { version: string; time: number }) => Promise<Uint8Array>): Promise<CloudSource> {
  const a = (await info()) as Record<string, unknown> | null;
  const grid = a && { width: a.width, height: a.height, west: a.west, north: a.north, dx: a.dx, dy: a.dy };
  if (!a || !grid || !Object.values(grid).every(num) || !(grid.dx && grid.dy) || !Array.isArray(a.times) || !a.times.every(num) || typeof a.version !== "string") {
    throw new Error("MIKAGE の雲量の応答の形式が異なる（MIKAGE の更新が必要）");
  }
  const shape = grid as unknown as RasterGrid;
  const times = a.times as number[];
  const version = a.version;
  const issued = num(a.issued) ? a.issued : NaN;
  return {
    label: String(a.label ?? ""), file: String(a.file ?? ""), whole: true, box: null, grid: shape, times, issued: times.map(() => issued),
    key: (i) => `file:${version}:${times[i]}`,
    read: async (i) => {
      const values = await frame({ version, time: times[i] });
      if (values.length !== shape.width * shape.height) throw new Error("MIKAGE の雲量の応答の大きさが異なる（MIKAGE の更新が必要）");
      return values;
    },
  };
}

/** NOAA の GFS（now の時点の、いちばん新しい回）。 */
export const gfsSource = async (ask: GfsAsk, now: number, past: number): Promise<CloudSource> => gfsOf(ask, gfsFrames(await latestRun(ask, now), now, past));

/** NOAA の GFS の、過ぎた日（ms を含む UTC の日）の分。 */
export const gfsPast = (ask: GfsAsk, ms: number): CloudSource => gfsOf(ask, gfsDay(ms));

function gfsOf(ask: GfsAsk, frames: GfsFrame[]): CloudSource {
  return {
    label: GFS_LABEL, file: "", whole: true, box: null, grid: GFS_GRID, times: frames.map((f) => f.time), issued: frames.map((f) => f.run),
    key: (i) => `gfs:${gfsPath(frames[i].run, frames[i].hour)}`,
    read: (i) => readGfs(ask, frames[i]),
  };
}

let asked = 0;

/** 予報サービス（Open-Meteo の形）を、範囲の最大 20 × 20 点で。時刻は全部の点の時刻を合わせたもの（その時刻の値がない点は値なし）。 */
export async function pointSource(config: CloudForecastConfig, box: LonLatBox, ask: (url: string) => Promise<unknown>, cancelled: () => boolean, past: number): Promise<CloudSource> {
  const places = mapGrid(...box);
  const { step, lons, lats } = places;
  const forecasts = await fetchClouds(config, gridPlaces(places), ask, cancelled, past);
  const all = new Set<number>();
  for (const s of forecasts.values()) for (const t of s.times) if (Number.isFinite(t)) all.add(t);
  const times = [...all].sort((a, b) => a - b);
  const series = gridPlaces(places).map((p) => {
    const s = forecasts.get(keyOf(p));
    return new Map(s?.times.map((t, i) => [t, s.cover[i]]));
  });
  const n = ++asked;
  const issued = forecasts.issued ?? NaN;
  return {
    label: config.label, file: "", whole: false, box, times, issued: times.map(() => issued),
    grid: { width: lons.length, height: lats.length, west: lons[0] - step / 2, north: lats[0] + step / 2, dx: step, dy: -step },
    key: (i) => `points:${n}:${times[i]}`,
    read: async (i) => Uint8Array.from(series, (s) => coverByte(s.get(times[i]))),
  };
}

/** 読んだ格子を覚えておく所（合わせて budget バイトまで。古く使ったものから忘れる。読んでいる途中のものは 1 度だけ読む）。 */
export class FrameStore {
  private kept = new Map<string, Uint8Array>();
  private reading = new Map<string, Promise<Uint8Array>>();
  private size = 0;
  constructor(private readonly budget: number) {}

  /** 覚えているもの（なければ null）。 */
  peek(source: CloudSource, index: number): Uint8Array | null {
    const key = source.key(index);
    const values = this.kept.get(key);
    if (!values) return null;
    this.kept.delete(key);
    this.kept.set(key, values);
    return values;
  }

  load(source: CloudSource, index: number): Promise<Uint8Array> {
    const have = this.peek(source, index);
    if (have) return Promise.resolve(have);
    const key = source.key(index);
    const now = this.reading.get(key);
    if (now) return now;
    const next = source.read(index).then((values) => {
      this.kept.set(key, values);
      this.size += values.length;
      for (const [k, v] of this.kept) {
        if (this.size <= this.budget || k === key) break;
        this.kept.delete(k);
        this.size -= v.length;
      }
      return values;
    }).finally(() => this.reading.delete(key));
    this.reading.set(key, next);
    return next;
  }
}
