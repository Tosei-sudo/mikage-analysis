// その日の仕事の通し（MIKAGE の mikage/core/request/workflow.py のうち、割り当ての前に要るところ）:
// 雲の予報を聞く場所（forecastPlaces）、軌道で割り当てる衛星（orbiting）、SAR の衛星（radarOf）、依頼ごとのその日の雲量（cloudsOf）。
// 書き出し（出力履歴・ショット・繰り上げ）は MIKAGE の仕事なので移さない。DOM なし。
import type { CloudSeries } from "../orbit/weather";
import { asksWeather, carriesOver } from "./daily";
import { type ImagingRequest, occursOn } from "./model";
import type { Passes } from "./passes";
import type { SatelliteSpec } from "./plan";
import type { Day } from "./py";
import { systemOfSatellite } from "./route";
import type { ExportSystem } from "./systems";
import { type Clouds, DAYLIGHT, cloudWhen, daytimeCloud, noClouds, placesOf } from "./weather";

/**
 * その日の光学の依頼が要る予報の場所: その日の依頼と、未撮像（missed）でその日へ持ち越すもの（daily.gather も取る）。
 * 種別「任意」で光学の衛星も撮れるものも（光学のパスを比べる）。
 */
export function forecastPlaces(requests: readonly ImagingRequest[], day: Day, sats: readonly SatelliteSpec[],
  missed: Iterable<string> = []): [number, number][] {
  const seen = new Map<string, [number, number]>();
  const miss = new Set(missed);
  for (const req of requests) {
    if ((occursOn(req, day) || (miss.has(req.id) && carriesOver(req, day))) && asksWeather(req, sats)) {
      for (const p of placesOf(req)) {
        const key = `${p[0]},${p[1]}`;
        if (!seen.has(key)) seen.set(key, p);
      }
    }
  }
  return [...seen.values()];
}

/** パスで割り当てる衛星の番号: 軌道で割り当てるシステム（orbit が false でない）の衛星。 */
export function orbiting(systems: readonly ExportSystem[], sats: readonly SatelliteSpec[]): Set<number> {
  const out = new Set<number>();
  sats.forEach((sat, i) => {
    const own = systemOfSatellite(sat, systems);
    if (own !== null && own.orbit) out.add(i);
  });
  return out;
}

/** SAR の衛星（モード）の番号: そのパスに雲は効かない。 */
export const radarOf = (sats: readonly SatelliteSpec[]): Set<number> => new Set(sats.flatMap((s, i) => (s.sar ? [i] : [])));

export interface CloudsOptions {
  /** 雲量を見る地方時。 */
  hours?: readonly [number, number];
  /** 軌道（パス）。null は日中の平均。 */
  passes?: Passes | null;
  /** パスで割り当てる衛星の番号（null は軌道の分かるすべて）。 */
  sats?: ReadonlySet<number> | null;
  /** SAR の衛星の番号（radarOf）: そのパスは雲量なし、数えない。 */
  radar?: ReadonlySet<number>;
}

/**
 * 依頼ごとのその日の雲量（予報のないところは null）。軌道があれば、光学の依頼のその日のパスそれぞれに、その時刻の雲量を付け
 * （op.cloud）、依頼の雲量はいちばん雲の少ないパスの。パス（かその時刻の予報）がなければ日中の平均。
 */
export function cloudsOf(requests: readonly ImagingRequest[], day: Day, forecasts: ReadonlyMap<string, CloudSeries>,
  o: CloudsOptions = {}): Clouds {
  const out = noClouds();
  const hours = o.hours ?? DAYLIGHT;
  const radar = o.radar ?? new Set<number>();
  for (const r of requests) {
    const timed: number[] = [];
    if (o.passes) {
      for (const op of o.passes.of(r, day)) {
        if (o.sats && !o.sats.has(op.satellite)) continue;
        if (radar.has(op.satellite)) {
          op.cloud = null;
          continue;
        }
        op.cloud = forecasts.size ? cloudWhen(r, forecasts, op.time) : null;
        if (op.cloud !== null) timed.push(op.cloud);
      }
    }
    if (timed.length) {
      out.values.set(r.id, Math.min(...timed));
      out.timed.add(r.id);
    } else out.values.set(r.id, daytimeCloud(r, forecasts, day, hours));
  }
  return out;
}
