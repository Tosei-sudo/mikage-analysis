// 撮像の機会の計算 1 回分（ワーカーでも、ワーカーのない所（単体テスト）でも同じもの）: 種別を決め、障害情報を衛星に
// 付け、撮像の機会を探し、障害で撮れない機会を除き、地上局の表があれば登録までの見込みを付ける（MIKAGE の撮像計画ドックの
// 「計算」と同じ順）。DOM なし。
import { type PlanOptions, type PlanResult, type PlanTarget, planAccess } from "./access";
import { addDeliveries } from "./delivery";
import { DEFAULT_KINDS, satelliteKindsOf, setKinds } from "./kinds";
import { DEFAULT_OUTAGE_FIELDS, attach, leaveOut, outageOf, type Outage } from "./outages";
import type { SatelliteSpec } from "./satellites";
import type { DownlinkNetwork } from "./stations";

export type { PlanResult };

export interface PlanJob {
  /** 衛星（障害情報は付けない: outageRows から付け直す）。 */
  sats: SatelliteSpec[];
  /** 衛星ごとの発注のシステム（sats と同じ並び）。 */
  systems: string[];
  /** 障害情報の行（DEFAULT_OUTAGE_FIELDS の属性名、日時はミリ秒）。 */
  outageRows: Record<string, unknown>[];
  /** 設定ファイルの satelliteKinds（null は既定）。 */
  kindsValue: unknown;
  targets: PlanTarget[];
  options: PlanOptions;
  /** 今（ms）: 障害で撮れない機会を除く。 */
  now: number;
  /** 地上局と工程（あれば、機会ごとに登録までの見込みも）。 */
  network?: DownlinkNetwork | null;
}

/** 衛星から障害情報を外す（Worker に渡す形）。 */
export const bareSats = (sats: SatelliteSpec[]): SatelliteSpec[] => sats.map(({ outages: _o, ...s }) => s);

export function planJob(job: PlanJob, progress?: (done: number) => void): PlanResult {
  setKinds(job.kindsValue ? satelliteKindsOf(job.kindsValue) : DEFAULT_KINDS);
  const outages = job.outageRows.map((r) => outageOf(r, DEFAULT_OUTAGE_FIELDS)).filter((o): o is Outage => o !== null);
  const index = new Map(job.sats.map((s, i) => [s, i]));
  const sats = outages.length ? attach(job.sats, outages, (s) => job.systems[index.get(s) ?? -1] ?? "") : job.sats;
  const { network } = job;
  const result = planAccess(sats, job.targets, job.options, network && progress ? (f) => progress(f * 0.8) : progress);
  if (outages.length) leaveOut(result, sats, job.now);
  if (network) addDeliveries(result.opportunities, sats, job.systems, network, progress && ((f) => progress(0.8 + f * 0.2)));
  return result;
}
