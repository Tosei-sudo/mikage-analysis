// 日次の計算が使う撮像計画（MIKAGE の mikage/core/plan）の名前の受け口。
// 撮像計画の移植（src/orbit/、別のスレッド）が入るまでの最小の形: 衛星（モードごと）・種別（既定の 光学・SAR・IR）・
// 障害情報なし（数え方の道で使う onDay・stopped・warningOf・systemLimits・outageReason は「障害なし」の答え）。
// 入ったら、ここを src/orbit/ からの export に置き換える（名前は同じ）。DOM なし。
import { plain as plainName } from "./py";

/** 依頼の種別「任意」。 */
export const ANY_KIND = "任意";
/** 衛星の障害で見送り（衛星の障害情報）。 */
export const OUTAGE = "衛星の障害";
export const OUTAGE_REASONS: readonly string[] = [OUTAGE];
/** 障害のある衛星で採用したときの注意の頭。 */
export const OUTAGE_WARNING = "衛星の障害あり（";
/** 障害のあるシステムで採用したときの注意の頭。 */
export const SYSTEM_WARNING = "システムの障害あり（";

/** 衛星 1 機（またはそのモード 1 つ）。大きさは km、角度は度。 */
export interface SatelliteSpec {
  name: string;
  id: string;
  tle1: string;
  tle2: string;
  maxOffNadir: number;
  minOffNadir: number;
  swath: number;
  length: number;
  scenesPerPass: number;
  minInterval: number;
  maxPerDay: number;
  leadTime: number;
  series: string;
  lookSide: string;
  sar: boolean;
  source: string;
  sensor: string | null;
  mode: string | null;
  resolution: number | null;
  system: string | null;
  aliases: string[];
  shotsPerPass: number;
  /** 種別（satelliteKinds の名前: 光学・SAR・IR）。 */
  kindName: string;
  /** 昼だけ撮る。 */
  daylight: boolean;
  minSunElevation: number | null;
  maxSquint: number;
}

/** 衛星（モードでなく機体）。モードどうしで間隔と 1 日の上限を分け合う。 */
export const platformKey = (s: SatelliteSpec): string => `${s.source}\n${s.id}`;

/** 「ICEYE-X27（スポットライト）」。 */
export const satelliteLabel = (s: SatelliteSpec): string => (s.mode ? `${s.name}（${s.mode}）` : s.name);

/** 英数字だけを小文字で（MIKAGE の names.plain）。 */
export const plain = plainName;

export interface SatelliteKind {
  name: string;
  daylight: boolean;
  /** 雲で地面が見えない（雲量の予報・実施しない雲量）。 */
  clouds: boolean;
}

/** 種別の並び（satelliteKinds）。 */
export class SatelliteKinds {
  constructor(readonly items: readonly SatelliteKind[] = BUILT_IN) {}
  [Symbol.iterator]() {
    return this.items[Symbol.iterator]();
  }
  /** その名前の種別（NFKC・大文字小文字を区別しない）。 */
  named(name: unknown): SatelliteKind | null {
    const n = String(name ?? "").normalize("NFKC").trim().toLowerCase();
    if (!n) return null;
    return this.items.find((k) => k.name.normalize("NFKC").toLowerCase() === n) ?? null;
  }
}

export const BUILT_IN: readonly SatelliteKind[] = [
  { name: "光学", daylight: true, clouds: true },
  { name: "SAR", daylight: false, clouds: false },
  { name: "IR", daylight: false, clouds: true },
];

let current = new SatelliteKinds();
/** 使っている種別。 */
export const kinds = (): SatelliteKinds => current;
/** 種別を決める（設定ファイルの satelliteKinds）。 */
export function setKinds(k: SatelliteKinds): void {
  current = k;
}

/** その日の衛星（障害のより厳しい値）。障害情報なし: そのまま。 */
export const onDay = (sats: readonly SatelliteSpec[], _day: string, _now: number): SatelliteSpec[] => [...sats];

/** その日のどこかで撮像を止める障害（なければ null）。 */
export const stopped = (_sat: SatelliteSpec, _start: number, _end: number, _now: number): unknown | null => null;

/** その日に障害のある衛星の注意（なければ ""）。 */
export const warningOf = (_sat: SatelliteSpec, _start: number, _end: number, _now: number): string => "";

/** その日のシステムの障害の上限（件数・枚数）。 */
export const systemLimits = (_sats: readonly SatelliteSpec[], _system: string, _day: string, _now: number): Record<string, number> => ({});

/** 障害で見送りの理由。 */
export const outageReason = (_hits: readonly unknown[], _now: number): string => OUTAGE;
