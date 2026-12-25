// 撮像計画の衛星（MIKAGE の mikage/core/plan/satellites.py と kinds.py の計算に要るところを移したもの。決まりは同じ）。
// 衛星カタログの行（属性名の対応 fields で読む）→ 衛星の諸元、地上局、衛星の種別（satelliteKinds: 日照・雲）。
// DOM なし（単体テストと Worker が読む）。
import { type SatelliteKinds, kinds as kindsInUse } from "./kinds";
import type { Outage } from "./outages";

/** 衛星の諸元の既定（カタログにも設定ファイルにもないとき）。 */
export const BUILT_IN_DEFAULTS: Record<string, number> = {
  maxOffNadir: 30, minOffNadir: 0, swath: 10, scenesPerPass: 1, minInterval: 0, maxPerDay: 0, leadTime: 0, shotsPerPass: 0, maxSquint: 0,
};
/** 衛星ごとの太陽高度の下限の範囲（度）。 */
export const SUN_RANGE: [number, number] = [-18, 90];
/** 前後の傾きの上限（度）。 */
export const MAX_SQUINT = 60;

export type LookSide = "both" | "left" | "right";

/** 計画に使う衛星（またはその撮像モード）。大きさは km、角度は度。 */
export interface SatelliteSpec {
  /** 衛星に付いた機密区分の文（core/classification.ts の join。なしは表の区分）。 */
  said?: string;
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
  lookSide: LookSide;
  /** 雲に止められない（SAR）。 */
  sar: boolean;
  /** 日照のあるときだけ撮る（種別の daylight）。 */
  daylight: boolean;
  /** 種別の名前（光学・SAR・IR …）。 */
  kindName: string;
  /** どこから（衛星カタログの題名）。 */
  source: string;
  sensor?: string | null;
  mode?: string | null;
  resolution?: number | null;
  system?: string | null;
  aliases?: string[];
  shotsPerPass?: number;
  /** カタログの種別の値（そのまま）。 */
  kind?: string | null;
  /** 太陽高度の下限（度。null は計画の値）。 */
  minSunElevation?: number | null;
  /** 前後の傾きの上限（度。0 は真横だけ）。 */
  maxSquint: number;
  /** 同じ衛星のモードのうち、ふだん使うもの（modes.withModes。1 行の衛星は印なし）。 */
  primary?: boolean;
  /** 当たる衛星の障害情報（outages.attach で付ける。時刻は問わない）。 */
  outages?: Outage[];
  /** 衛星 ID（SAT_ID。モードの紐付けがこれで指す）。"" はなし。 */
  satId?: string;
}

/** 地上局。 */
export interface GroundStation {
  name: string;
  lon: number;
  lat: number;
  /** 受けられる最も低い仰角（度）。 */
  minElevation: number;
}

/** 日照のある衛星が撮る最も低い太陽（度）: 衛星の値、なければ計画の値。 */
export const sunLimit = (sat: SatelliteSpec, common: number): number => (sat.minSunElevation ?? common);

/** モードではなく衛星そのもの（モードは間隔と 1 日の上限を分け合う）。 */
export const platformKey = (sat: Pick<SatelliteSpec, "source" | "id">): string => `${sat.source}\n${sat.id}`;

/** 「ICEYE-X27（スポットライト）」。 */
export const satelliteLabel = (sat: Pick<SatelliteSpec, "name" | "mode">): string => (sat.mode ? `${sat.name}（${sat.mode}）` : sat.name);

/** 見る側の指定に、衛星が見られる側（なければ null）。 */
export function sideFor(sat: SatelliteSpec, side: string | null | undefined): LookSide | null {
  if (!side) return sat.lookSide;
  return sat.lookSide === "both" || sat.lookSide === side ? (side as LookSide) : null;
}

/** 名前の示すシリーズ（末尾の番号を除いた名前: SkySat-C12 → SkySat）。 */
export function seriesOf(name: string): string {
  let base = name.replace(/\s*\(.*\)\s*$/, "");
  base = base.replace(/[\s\-_]*[A-Za-z]?\d+[A-Za-z]?$/, "");
  base = base.replace(/[\s\-_]+$/, "").trim();
  return base || name.trim() || "—";
}

/** 文の中の TLE の 2 行（前に名前の行があればそれも）。 */
export function tleLines(text: string): { name: string; tle1: string; tle2: string } | null {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("1 ") && i + 1 < lines.length && lines[i + 1].startsWith("2 ")) {
      return { name: i > 0 ? lines[i - 1].replace(/^0 /, "") : "", tle1: l, tle2: lines[i + 1] };
    }
  }
  return null;
}

/** right・R・右 … → right、left・L・左 … → left、ほかは both。 */
export function lookSideOf(value: unknown): LookSide {
  const text = typeof value === "string" ? value.trim() : "";
  if (/^(r|right|右)/i.test(text)) return "right";
  if (/^(l|left|左)/i.test(text)) return "left";
  return "both";
}

/** Number(value)（有限のとき。空は null）。 */
export function numberOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || Array.isArray(value) || (typeof value === "object")) return null;
  if (typeof value === "boolean") return value ? 1 : 0;
  const n = typeof value === "string" ? Number(value.trim() || "0") : Number(value);
  return Number.isFinite(n) ? n : null;
}

const blank = (v: unknown) => typeof v === "boolean" || (typeof v === "string" && !v.trim());
/** 衛星の太陽高度の下限（範囲の中に。なければ null）。 */
export function sunOf(value: unknown): number | null {
  const n = blank(value) ? null : numberOf(value);
  return n === null ? null : Math.min(SUN_RANGE[1], Math.max(SUN_RANGE[0], n));
}
/** 衛星の前後の傾きの上限（0〜MAX_SQUINT。なければ null）。 */
export function squintOf(value: unknown): number | null {
  const n = blank(value) ? null : numberOf(value);
  return n === null ? null : Math.min(MAX_SQUINT, Math.max(0, n));
}

// ---- 衛星カタログの行 ----------------------------------------------------------------------------

/** 衛星カタログ（設定ファイルの satelliteCatalogs の 1 つ）の読み方。 */
export interface SatelliteCatalog {
  label: string;
  /** 役割 → 属性名。 */
  fields: Record<string, string>;
  swathUnit: "km" | "m";
  defaults: Record<string, number>;
  sarPattern: RegExp | null;
}

const DEFAULT_KEYS = ["maxOffNadir", "minOffNadir", "swath", "scenesPerPass", "minInterval", "maxPerDay", "leadTime", "shotsPerPass", "maxSquint"];

/** 設定ファイルの satelliteCatalogs の 1 つ → 読み方（fields は読んだ役割 → 属性名）。 */
export function satelliteCatalogOf(value: unknown, fields: Record<string, string>, index = 0): SatelliteCatalog {
  const v = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const given: Record<string, number> = {};
  const d = v.defaults && typeof v.defaults === "object" ? (v.defaults as Record<string, unknown>) : {};
  for (const key of DEFAULT_KEYS) {
    const x = d[key];
    if (typeof x === "number" && Number.isFinite(x) && x >= 0) given[key] = x;
  }
  let sarPattern: RegExp | null = null;
  if (typeof v.sarPattern === "string" && v.sarPattern) {
    try {
      sarPattern = new RegExp(v.sarPattern, "i");
    } catch {
      sarPattern = null;
    }
  }
  return {
    label: typeof v.label === "string" && v.label ? v.label : `衛星カタログ ${index + 1}`,
    fields, swathUnit: v.swathUnit === "m" ? "m" : "km", defaults: { ...BUILT_IN_DEFAULTS, ...given }, sarPattern,
  };
}

/** 値の文字（JavaScript の String と同じ。数の 1.0 は "1"）。 */
function jsString(v: unknown): string {
  if (v === null || v === undefined) return "";
  return String(v);
}
const textOf = (v: unknown) => (v === null || v === undefined ? "" : jsString(v).trim());

/** 衛星カタログの行の属性 → 衛星（TLE が読めなければその理由の文字）。 */
export function satelliteOf(attributes: Record<string, unknown>, catalog: SatelliteCatalog, kinds: SatelliteKinds = kindsInUse()): SatelliteSpec | string {
  const { fields, defaults } = catalog;
  const get = (role: string) => (fields[role] ? attributes[fields[role]] : null);
  const text = fields.tle ? jsString(get("tle")) : `${jsString(get("tle1"))}\n${jsString(get("tle2"))}`;
  const tle = tleLines(text);
  const rawName = get("name");
  let name = (rawName !== null && rawName !== undefined ? jsString(rawName) : tle ? tle.name : "").trim();
  if (!name && tle) name = `NORAD ${tle.tle1.slice(2, 7).trim()}`;
  if (!tle) return `${name || "名前のない衛星"}: TLE なし`;
  const scale = catalog.swathUnit === "m" ? 0.001 : 1;
  const width = numberOf(get("swath"));
  const swath = (width !== null ? width : defaults.swath / scale) * scale;
  const length = numberOf(get("length"));
  const num = (role: string, fallback: number) => numberOf(get(role)) ?? fallback;
  const kind = get("kind");
  const own = kinds.ofText(kind, catalog.sarPattern);
  const round = (x: number) => Math.floor(x + 0.5);
  return {
    name, id: textOf(get("id")) || name, tle1: tle.tle1, tle2: tle.tle2,
    maxOffNadir: num("maxOffNadir", defaults.maxOffNadir), minOffNadir: num("minOffNadir", defaults.minOffNadir),
    swath, length: length === null ? swath : length * scale,
    scenesPerPass: Math.max(1, round(num("scenesPerPass", defaults.scenesPerPass))),
    minInterval: Math.max(0, num("minInterval", defaults.minInterval)),
    maxPerDay: Math.max(0, round(num("maxPerDay", defaults.maxPerDay))),
    leadTime: Math.max(0, num("leadTime", defaults.leadTime)),
    series: textOf(get("series")) || seriesOf(name), lookSide: lookSideOf(get("lookSide")),
    sar: own.radar, daylight: own.daylight, kindName: own.name, source: catalog.label,
    sensor: textOf(get("sensor")) || null, mode: textOf(get("mode")) || null, resolution: numberOf(get("resolution")),
    system: textOf(get("system")) || null, kind: textOf(kind) || null,
    shotsPerPass: Math.max(0, round(num("shotsPerPass", defaults.shotsPerPass ?? 0))),
    minSunElevation: sunOf(get("minSunElevation")),
    maxSquint: squintOf(get("maxSquint")) ?? Math.min(MAX_SQUINT, defaults.maxSquint ?? 0),
    satId: textOf(get("satId")),
  };
}

/** 設定ファイルの groundStations → 地上局（読めないものは飛ばす）。 */
export function groundStationsOf(value: unknown): GroundStation[] {
  if (!Array.isArray(value)) return [];
  const out: GroundStation[] = [];
  value.forEach((v, i) => {
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    const { lon, lat, minElevation } = o;
    if (typeof lon !== "number" || typeof lat !== "number" || Math.abs(lat) > 90 || Math.abs(lon) > 180) return;
    const low = typeof minElevation === "number" && minElevation >= 0 && minElevation < 90 ? minElevation : 5;
    out.push({ name: typeof o.name === "string" && o.name ? o.name : `地上局 ${i + 1}`, lon, lat, minElevation: low });
  });
  return out;
}
