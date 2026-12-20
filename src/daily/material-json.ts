// 材料の項目の形（MIKAGE の day_material の satellite_json・outage_json・clouds_json・material_settings と同じ項目名）。DOM なし。
import type { Outage } from "../orbit/outages";
import type { SatelliteSpec } from "../orbit/satellites";
import type { CloudForecasts } from "../orbit/weather";

/** 材料に入れる設定ファイルの項目（計算が読むところだけ。MIKAGE の day_material.SETTINGS_KEYS）。 */
export const SETTINGS_KEYS = ["requestStores", "requestExports", "imageCatalogs", "cloudForecast", "timeZones", "satelliteKinds"];

/** 設定ファイルのうち材料に入れるところ（サインイン・ほかのサービス・PC のフォルダなどは送らない）。 */
export const materialSettings = (raw: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(SETTINGS_KEYS.filter((k) => k in raw).map((k) => [k, raw[k]]));

/** 障害情報（MIKAGE の Outage の項目名で）。 */
export function outageJson(o: Outage): Record<string, unknown> {
  const closed = [...o.closed].map((k) => {
    const [a, s] = k.split(",");
    return [a === "true", s];
  }).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
  return {
    id: o.id, satellite: o.satellite, start: o.start, sensor: o.sensor, mode: o.mode, reason: o.reason, expected: o.expected, recovered: o.recovered,
    stop: o.stop, closed, max_off_nadir: o.maxOffNadir, max_per_day: o.maxPerDay, scenes_per_pass: o.scenesPerPass, min_interval: o.minInterval,
    no_night: o.noNight, other: o.other, note: o.note, system: o.system, orders_per_day: o.ordersPerDay, scenes_per_day: o.scenesPerDay,
    object_id: null, updated_at: null,
  };
}

/** 衛星（MIKAGE の SatelliteSpec の項目名で。種別の名前は kind_given、日照は daylight_given）。 */
export function satelliteJson(s: SatelliteSpec): Record<string, unknown> {
  return {
    name: s.name, id: s.id, tle1: s.tle1, tle2: s.tle2, maxOffNadir: s.maxOffNadir, minOffNadir: s.minOffNadir, swath: s.swath, length: s.length,
    scenesPerPass: s.scenesPerPass, minInterval: s.minInterval, maxPerDay: s.maxPerDay, leadTime: s.leadTime, series: s.series, lookSide: s.lookSide,
    sar: s.sar, source: s.source, sensor: s.sensor ?? null, mode: s.mode ?? null, resolution: s.resolution ?? null, primary: s.primary ?? null,
    system: s.system ?? null, aliases: [...(s.aliases ?? [])], shotsPerPass: s.shotsPerPass ?? 0, outages: (s.outages ?? []).map(outageJson),
    kind: s.kind ?? null, kind_given: s.kindName, daylight_given: s.daylight, minSunElevation: s.minSunElevation ?? null, maxSquint: s.maxSquint,
  };
}

/** 雲量予報の答え（MIKAGE の clouds_json: 升ごと、ないところは null）。 */
export function cloudsJson(found: CloudForecasts) {
  const num = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    issued: num(found.issued),
    series: Object.fromEntries([...found].map(([k, v]) => [k, { times: [...v.times], cover: v.cover.map(num) }])),
  };
}
