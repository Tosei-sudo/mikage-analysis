// 上限シミュレーションの 1 回分の組み立て（MIKAGE の ui/limit_sim_dialog.py の _simulate と同じ: 期間の衛星のパスを 1 回求め、
// 設定の上限と試す上限のそれぞれで、その日の雲量（軌道で割り当てる衛星のパスの時刻の予報）と期間内1回の残りの機会を見込んで回す）。
// 上限シミュレーション・撮れそうにない依頼の部品と、Python と比べるテスト（tests/compare/request-orbit.test.ts）が使う。DOM なし。
import type { CloudSeries } from "../orbit/weather";
import { type Chances, chancesOf, wanted } from "./chances";
import type { ImagingRequest } from "./model";
import type { Passes } from "./passes";
import type { SatelliteSpec } from "./plan";
import { type Day, daysBetween } from "./py";
import type { HistoryRow, QuotaData } from "./quota";
import { type Simulation, horizonDays, missedIds, simulate } from "./simulate";
import type { ExportSystem } from "./systems";
import type { Clouds } from "./weather";
import { cloudsOf, orbiting, radarOf } from "./workflow";

export interface LimitRun {
  /** 期間の衛星のパス（runPasses。設定の上限と試す上限で同じもの）。 */
  passes: Passes | null;
  /** 雲量の予報（場所 → 時系列。空は雲を見ない）。 */
  forecasts: ReadonlyMap<string, CloudSeries>;
  history: readonly HistoryRow[];
  quotas: QuotaData | null;
  /** 残りの撮像機会を見る日数（requestStores[].lookAheadDays。0 は見ない）。 */
  lookAhead: number;
  /** 障害の判定の時刻（ms）。 */
  now: number;
  cancelled?: (() => boolean) | null;
}

/** systems の上限で start から days 日を回す（台帳は写しで、書かない）。 */
export function simulateRun(requests: readonly ImagingRequest[], start: Day, days: number, systems: readonly ExportSystem[],
  sats: readonly SatelliteSpec[], r: LimitRun): Simulation {
  const { passes, forecasts } = r;
  const used = orbiting(systems, sats);
  const radar = radarOf(sats);
  const clouds = forecasts.size ? (day: Day): Clouds => cloudsOf(requests, day, forecasts, { passes, sats: used, radar }) : null;
  const missed = missedIds(r.history);
  const run = horizonDays(start, days);
  const lastDay = run[run.length - 1];
  const chances = r.lookAhead > 0 && passes !== null
    ? (ledger: readonly ImagingRequest[], day: Day, dayClouds: Clouds): Map<string, Chances> =>
      chancesOf(wanted(ledger, day, day === start ? missed : []), day, passes, passes, sats,
        { forecasts, used, clouds: dayClouds, days: Math.min(r.lookAhead, daysBetween(lastDay, day)) })
    : null;
  return simulate(requests, start, days, systems, sats, {
    clouds, history: r.history, quotas: r.quotas, passes, chances, now: r.now, cancelled: r.cancelled ?? null,
  });
}
