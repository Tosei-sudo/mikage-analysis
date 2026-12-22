// 地点の雲量の予報（orbit/cloud-point.ts の PointForecast）を、「雲量マップ」と同じ予報の読み方（cloud-source.ts）で:
// - 格子（予報ファイル・NOAA の GFS）: 使う時刻の格子を読み、使う升の値だけを覚える（格子は FrameStore から忘れてもよい）
// - 組織の予報サービス（Open-Meteo の形）: 使う地点だけを聞く
// DOM なし（単体テストが読む）。
import { NO_VALUE, gridCell } from "../map/raster";
import type { PointForecast } from "../orbit/cloud-point";
import { type CloudForecastConfig, type CloudSeries, FORECAST_DAYS, cloudAt, fetchClouds, keyOf } from "../orbit/weather";
import type { FrameStore } from "./cloud-source";
import type { CloudSource } from "./cloud-views";

/** 同時に読む時刻の数。 */
const AT_ONCE = 6;
/** 読めなかった物を、もう一度読むまで（ms）。 */
const RETRY_MS = 60_000;
const HOUR = 3600_000;
const DAY = 24 * HOUR;

/** 読めなかった物（鍵 → 時刻）。しばらくは読み直さない。 */
class Failed<K> {
  private at = new Map<K, number>();
  add(key: K): void {
    this.at.set(key, Date.now());
  }
  has(key: K): boolean {
    const t = this.at.get(key);
    if (t === undefined) return false;
    if (Date.now() - t < RETRY_MS) return true;
    this.at.delete(key);
    return false;
  }
}

/** 格子の予報から。 */
export function gridForecast(source: CloudSource, store: FrameStore): PointForecast {
  const kept = new Map<number, Map<number, number | null>>();
  const wanted = new Map<number, Set<number>>();
  const failed = new Failed<number>();
  const keep = (index: number, cell: number, values: Uint8Array): number | null => {
    const v = values[cell] === NO_VALUE ? null : values[cell];
    let of = kept.get(index);
    if (!of) kept.set(index, (of = new Map()));
    of.set(cell, v);
    return v;
  };
  return {
    times: source.times,
    get(lon, lat, index) {
      const cell = gridCell(source.grid, lon, lat);
      if (cell < 0) return null;
      const had = kept.get(index)?.get(cell);
      if (had !== undefined) return had;
      const values = store.peek(source, index);
      if (values) return keep(index, cell, values);
      if (failed.has(index)) return null;
      let of = wanted.get(index);
      if (!of) wanted.set(index, (of = new Set()));
      of.add(cell);
      return undefined;
    },
    async fill() {
      const list = [...wanted];
      wanted.clear();
      let problem = "";
      let next = 0;
      const work = async () => {
        for (let i = next++; i < list.length; i = next++) {
          const [index, cells] = list[i];
          try {
            const values = await store.load(source, index);
            for (const c of cells) keep(index, c, values);
          } catch (e) {
            failed.add(index);
            problem = (e as Error).message;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, work));
      return problem;
    },
  };
}

/** 点で聞く予報サービスから（now の日の past 日前から）。 */
export function placeForecast(config: CloudForecastConfig, ask: (url: string) => Promise<unknown>, now: number, past: number): PointForecast {
  const start = Math.floor(now / DAY) * DAY - past * DAY;
  const times = Array.from({ length: (past + FORECAST_DAYS) * 24 }, (_x, i) => start + i * HOUR);
  const kept = new Map<string, CloudSeries>();
  const wanted = new Map<string, [number, number]>();
  const failed = new Failed<string>();
  return {
    times,
    get(lon, lat, index) {
      const key = keyOf([lon, lat]);
      const series = kept.get(key);
      if (series) {
        const v = cloudAt(series, times[index]);
        return v === null ? null : Math.round(v);
      }
      if (failed.has(key)) return null;
      wanted.set(key, [lon, lat]);
      return undefined;
    },
    async fill() {
      const list = [...wanted];
      wanted.clear();
      if (!list.length) return "";
      let problem = "";
      try {
        for (const [key, series] of await fetchClouds(config, list.map(([, p]) => p), ask, undefined, past)) kept.set(key, series);
      } catch (e) {
        problem = (e as Error).message;
      }
      for (const [key] of list) if (!kept.has(key)) failed.add(key);
      return problem || (list.every(([key]) => kept.has(key)) ? "" : `${config.label} の答えに値のない地点あり`);
    },
  };
}
