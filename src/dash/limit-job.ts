// 上限シミュレーション・撮れそうにない依頼の計算の 1 回分（ワーカーで流す。衛星が多い・台帳が大きいと数秒かかるので、画面が止まら
// ないように）。ワーカーとの間はクラスを渡せないので、年間撮像上限は中身のまま受けて QuotaData に戻し、障害情報は行のまま受けて
// 衛星に付け直す（src/orbit/plan-job.ts と同じ）。答えは画面に出す形（limit-sim.ts）にして返す。DOM なし。
import { DEFAULT_KINDS, satelliteKindsOf, setKinds } from "../orbit/kinds";
import { DEFAULT_OUTAGE_FIELDS, type Outage, attach, outageOf, setOutageDisplay } from "../orbit/outages";
import type { CloudSeries } from "../orbit/weather";
import { simulateRun } from "../request/limits";
import type { ImagingRequest } from "../request/model";
import type { SatelliteSpec } from "../request/plan";
import type { Day } from "../request/py";
import { type HistoryRow, QuotaData } from "../request/quota";
import { systemOfSatellite } from "../request/route";
import { runPasses } from "../request/simulate";
import type { ExportSystem } from "../request/systems";
import { type ExpiredRow, type RequestOutlook, type SummaryRow, dayRows, expiredRows, outlooks, summaryRows } from "./limit-sim";

export interface LimitJob {
  requests: ImagingRequest[];
  history: HistoryRow[];
  /** 年間撮像上限（QuotaData の中身。ないときは null）。 */
  quotas: QuotaData | null;
  /** 衛星（障害情報を外したもの: bareSats）。 */
  sats: SatelliteSpec[];
  /** 障害情報の行（src/orbit/load.ts の outageRows）。 */
  outageRows: Record<string, unknown>[];
  /** 設定ファイルの satelliteKinds。 */
  kindsValue: unknown;
  /** 設定の出力するシステム（障害情報のシステムの当たり方にも）。 */
  systems: ExportSystem[];
  forecasts: Map<string, CloudSeries>;
  lookAhead: number;
  now: number;
  /** 理由の日時を UTC で書く（MIKAGE の「時刻の表示」。ワーカーは画面の設定を読めないので渡す）。 */
  utc: boolean;
  start: Day;
  days: number;
  /** 上限シミュレーション（設定の値と試す上限）か、撮れそうにない依頼（設定の値で、依頼ごとの見込み）。 */
  want: { kind: "limits"; tried: ExportSystem[]; labels: [string, string][] } | { kind: "outlooks"; /** 日本時間の今日（期限までの日数）。 */ today: Day };
}

export type LimitAnswer =
  | { kind: "limits"; sums: SummaryRow[]; days: { cells: (string | number)[]; expired: number }[]; expired: ExpiredRow[] }
  | { kind: "outlooks"; outlooks: RequestOutlook[] };

/** 障害情報を外した衛星（ワーカーへ渡す形）。 */
export const bareSats = (sats: readonly SatelliteSpec[]): SatelliteSpec[] => sats.map(({ outages: _o, ...s }) => s as SatelliteSpec);

/** 1 回分を計算する（ワーカーの中で。ワーカーのない所ではその場で）。 */
export function limitJob(job: LimitJob): LimitAnswer {
  setKinds(job.kindsValue ? satelliteKindsOf(job.kindsValue) : DEFAULT_KINDS);
  setOutageDisplay(job.utc);
  const quotas = job.quotas ? Object.assign(new QuotaData(), job.quotas) : null;
  const outages = job.outageRows.map((r) => outageOf(r, DEFAULT_OUTAGE_FIELDS)).filter((o): o is Outage => o !== null);
  const sats = outages.length ? attach(job.sats, outages, (s) => systemOfSatellite(s, job.systems)?.system ?? "") : job.sats;
  const { requests, start, days } = job;
  // 衛星のパスは 1 回だけ（設定の値と試す上限で同じもの）
  const passes = runPasses(requests, start, days, sats, job.now);
  const run = { passes, forecasts: job.forecasts, history: job.history, quotas, lookAhead: job.lookAhead, now: job.now };
  const base = simulateRun(requests, start, days, job.systems, sats, run);
  if (job.want.kind === "outlooks") return { kind: "outlooks", outlooks: outlooks(base, requests, start, job.want.today) };
  const trial = simulateRun(requests, start, days, job.want.tried, sats, run);
  return { kind: "limits", sums: summaryRows(base, trial), days: dayRows(trial, new Map(job.want.labels)), expired: expiredRows(trial) };
}
