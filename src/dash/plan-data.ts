// 撮像計画の表示の部品（上限シミュレーション・撮れそうにない依頼）が読むもの: 撮像依頼の台帳（依頼・出力履歴の開いた行・年間撮像上限）、
// 衛星（衛星カタログ・撮像モード・衛星名の対応表・障害情報: src/orbit/load.ts。障害情報のシステムは requestExports の割り当てで）、
// 雲量の予報（その日の依頼の場所）。部品どうしで使い回す（同じ台帳で、年間撮像上限を読んだ日の範囲に入る間）。
// ページのメモリにだけ持つ（閉じれば消える）。MIKAGE の ui/limit_sim_dialog.py の _load と同じもの。
import { signal } from "@preact/signals-react";
import { limit } from "../core/limit";
import { zoneName } from "../core/zone";
import { configRaw, loadSatellites } from "../orbit/load";
import { type CloudForecastConfig, type CloudSeries, DEFAULT_CLOUD_FORECAST, cloudForecastOf, fetchClouds, isLocal } from "../orbit/weather";
import type { SatelliteSpec } from "../request/plan";
import type { Day } from "../request/py";
import { type LedgerData, type RequestStore, exportSystems, readLedger, Stopped } from "../request/read";
import { systemOfSatellite } from "../request/route";
import { horizonDays, missedIds } from "../request/simulate";
import type { ExportSystem } from "../request/systems";
import { forecastPlaces } from "../request/workflow";
import { type LimitAnswer, type LimitJob, bareSats } from "./limit-job";
import { runLimitJob } from "./limit-run";

/** 設定ファイルの雲量の予報（cloudForecast。false・設定ファイルなしは null、書かなければ MIKAGE と同じ既定）。 */
export function cloudConfig(): CloudForecastConfig | null {
  const raw = configRaw();
  if (!raw) return null;
  return "cloudForecast" in raw ? cloudForecastOf(raw.cloudForecast) : DEFAULT_CLOUD_FORECAST;
}

/** 予報をこのページで聞けるか（ファイルの予報は MIKAGE が読む）。 */
export const forecastUsable = (c: CloudForecastConfig | null): boolean => c !== null && !isLocal(c) && Boolean(c.url);

/** 読んだもの。 */
export interface PlanData {
  ledger: LedgerData;
  sats: SatelliteSpec[];
  satNotes: string[];
  /** 障害情報の行と設定ファイルの satelliteKinds（ワーカーで衛星に付け直す）。 */
  outageRows: Record<string, unknown>[];
  kindsValue: unknown;
  /** 雲量の予報の読み先（設定ファイルの cloudForecast。なければ null）。 */
  cloudConfig: CloudForecastConfig | null;
  /** 衛星を読んだときの表示の上限の鍵。 */
  cap: string;
  /** 年間撮像上限を読んだ日の範囲。 */
  first: Day;
  last: Day;
}

let kept: PlanData | null = null;
let reading: { key: string; promise: Promise<PlanData> } | null = null;

const capNow = () => limit.peek()?.key ?? "";
const covers = (d: PlanData | null, store: number, run: Day[]) =>
  d !== null && d.ledger.store.index === store && d.cap === capNow() && d.first <= run[0] && run[run.length - 1] <= d.last;

/** 設定ファイルを読み直した回数。部品は、変わったら作り直す（台帳・システム・上限の表も、読み直した設定ファイルのもので）。 */
export const configTurn = signal(0);
// 設定ファイルを読み直したら、前の設定ファイルで読んだものを使わない
if (typeof window !== "undefined") window.addEventListener("mikage:config", () => {
  kept = null;
  reading = null;
  forecastKept = null;
  configTurn.value++;
});

/** 衛星（障害情報のシステムは MIKAGE と同じく requestExports の割り当てで: route.system_names）。 */
type Sats = Pick<PlanData, "sats" | "satNotes" | "outageRows" | "kindsValue" | "cloudConfig" | "cap">;

async function satellites(force: boolean): Promise<Sats> {
  const { systems } = exportSystems();
  const cap = capNow();
  const r = await loadSatellites({ force, systemOf: (s) => systemOfSatellite(s, systems)?.system ?? "" });
  return { sats: r.sats, satNotes: r.problems.slice(0, 3), outageRows: r.outageRows, kindsValue: r.kindsValue, cloudConfig: r.clouds, cap };
}

/** start から days 日の計算に要るもの（reload で読み直す。cancelled で止める: Stopped）。 */
export async function planData(store: RequestStore, start: Day, days: number, reload = false, cancelled: () => boolean = () => false): Promise<PlanData> {
  const run = horizonDays(start, days);
  if (!reload && covers(kept, store.index, run)) return kept!;
  const key = `${store.index}\n${run[0]}\n${run[run.length - 1]}\n${capNow()}`;
  if (!reload && reading?.key === key) return reading.promise;
  const sats: Promise<Sats> = !reload && kept?.cap === capNow() ? Promise.resolve(kept) : satellites(reload);
  const turn = configTurn.peek();
  const promise = (async (): Promise<PlanData> => {
    const [ledger, s] = await Promise.all([readLedger(store, start, days, cancelled), sats]);
    return {
      ledger, sats: s.sats, satNotes: s.satNotes, outageRows: s.outageRows, kindsValue: s.kindsValue, cloudConfig: s.cloudConfig, cap: s.cap,
      first: run[0], last: run[run.length - 1],
    };
  })();
  reading = { key, promise };
  try {
    const data = await promise;
    if (turn === configTurn.peek()) {
      kept = data;
      forecastKept = null;
    }
    return data;
  } finally {
    if (reading?.promise === promise) reading = null;
  }
}

/** 雲量の予報（場所 → 時系列）と、その様子（取れなかった理由など。空は言うことなし）。 */
export interface Forecasts {
  forecasts: Map<string, CloudSeries>;
  note: string;
}

let forecastKept: { key: string; value: Forecasts } | null = null;

async function askJson(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: "omit" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

/**
 * start から days 日の依頼の場所の雲量の予報（MIKAGE の上限シミュレーションと同じ場所: その日の光学の依頼と、初日は未撮像で持ち越すもの）。
 * 同じ台帳・日なら読んだものを使う（reload で読み直す）。予報がファイル（MIKAGE が読む）のときは見ない。
 */
export async function planForecasts(data: PlanData, start: Day, days: number, reload = false, cancelled: () => boolean = () => false): Promise<Forecasts> {
  const cfg = data.cloudConfig;
  const none = (note: string): Forecasts => ({ forecasts: new Map(), note });
  if (!cfg) return none("");
  if (!forecastUsable(cfg)) return none("雲量予報はファイル（MIKAGE が読み込み）: この部品では使用しない");
  const key = `${data.ledger.store.index}\n${data.ledger.at}\n${start}\n${days}`;
  if (!reload && forecastKept?.key === key) return forecastKept.value;
  const missed = missedIds(data.ledger.history);
  const places = new Map<string, [number, number]>();
  horizonDays(start, days).forEach((d, i) => {
    for (const p of forecastPlaces(data.ledger.requests, d, data.sats, i === 0 ? missed : [])) places.set(`${p[0]},${p[1]}`, p);
  });
  let value: Forecasts;
  if (!places.size) value = none("");
  else {
    try {
      const forecasts = await fetchClouds(cfg, [...places.values()], askJson, cancelled);
      if (cancelled()) throw new Stopped();
      value = { forecasts, note: "" };
    } catch (e) {
      if (e instanceof Stopped) throw e;
      value = none(`雲量予報の取得に失敗: ${(e as Error).message}`);
    }
  }
  forecastKept = { key, value };
  return value;
}

/** 試算の答えと、言っておくこと（読めなかったところ）。 */
export interface PlanRun {
  answer: LimitAnswer;
  notes: string[];
}

/**
 * 読んだもので、設定の上限（systems）と want の試算をワーカーで回す（MIKAGE の上限シミュレーションの _simulate と同じ: 衛星のパスを
 * 1 回求め、雲量の予報（weather のとき）と期間内1回の残りの機会を見込む）。owner はパネル（次の試算で前のものを止める）。
 * busy に今していることを言う。
 */
export async function planRun(owner: string, data: PlanData, start: Day, days: number, systems: readonly ExportSystem[], want: LimitJob["want"],
  o: { weather: boolean; reload?: boolean; cancelled: () => boolean; busy?: (text: string) => void }): Promise<PlanRun> {
  const notes = [...data.ledger.notes, ...data.satNotes];
  let forecasts = new Map<string, CloudSeries>();
  if (o.weather) {
    o.busy?.("雲量予報を取得中…");
    const f = await planForecasts(data, start, days, o.reload ?? false, o.cancelled);
    forecasts = f.forecasts;
    if (f.note) notes.push(f.note);
  }
  if (o.cancelled()) throw new Stopped();
  o.busy?.("試算中…");
  const { requests, history, quotas } = data.ledger;
  const answer = await runLimitJob(owner, {
    requests, history, quotas, sats: bareSats(data.sats), outageRows: data.outageRows, kindsValue: data.kindsValue, systems: [...systems],
    forecasts, lookAhead: data.ledger.store.lookAhead, now: Date.now(), utc: zoneName.peek() === "utc", start, days, want,
  });
  if (o.cancelled()) throw new Stopped();
  return { answer, notes };
}
