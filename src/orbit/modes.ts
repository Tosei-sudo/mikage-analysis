// センサーの撮像モード（MIKAGE の mikage/core/plan/modes.py を移したもの。決まりは同じ）。
// 衛星はセンサー（なければシリーズ・衛星名）を名乗り、そのセンサーのモードごとに 1 行ずつ並ぶ（モードの値が衛星の値に代わる）。
// モードは設定ファイルの sensorCatalogs に書くか（sensors）、表（url と fields）から読む。衛星とモードの紐付け（satelliteModes）に
// 行のある衛星は、センサー名ではなくその行のモードだけを使う（衛星は SAT_ID、モードは MODE_ID で指す）。DOM なし（単体テストと Worker が読む）。
import { type SatelliteKinds, kinds as kindsInUse } from "./kinds";
import { type LookSide, type SatelliteSpec, lookSideOf, platformKey, squintOf, sunOf } from "./satellites";

export const SENSOR_ROLES = [
  "sensor", "mode", "kind", "maxOffNadir", "minOffNadir", "swath", "length", "lookSide",
  "scenesPerPass", "minInterval", "maxPerDay", "leadTime", "resolution", "primary", "shotsPerPass", "minSunElevation", "maxSquint",
  "modeId",
] as const;
/** satelliteModes（TBL_SATELLITE_MODE_LINK）の役割と、既定の属性名。 */
export const DEFAULT_MODE_LINK_FIELDS: Record<string, string> = { id: "LINK_ID", satellite: "SAT_ID", mode: "MODE_ID", primary: "IS_DEFAULT" };
const NUMBER_ROLES = ["maxOffNadir", "minOffNadir", "swath", "length", "scenesPerPass", "minInterval", "maxPerDay", "leadTime", "resolution", "shotsPerPass"] as const;
const TABLE = /\/(FeatureServer|MapServer)\/\d+\/?$/i;
const YES = /^(1|true|yes|y|はい|既定|標準)$/i;
const NAME = /^[A-Za-z0-9_.]+$/;

/** センサーの 1 つの撮像モード（null の値は衛星のまま）。 */
export interface SensorMode {
  sensor: string;
  mode: string;
  sar: boolean | null;
  /** 種別の名前（表が種別を書いているとき。sar・daylight もそこから）。null は衛星のまま。 */
  kindName: string | null;
  daylight: boolean | null;
  maxOffNadir: number | null;
  minOffNadir: number | null;
  /** km。 */
  swath: number | null;
  /** km（なければ幅）。 */
  length: number | null;
  lookSide: LookSide | null;
  scenesPerPass: number | null;
  minInterval: number | null;
  maxPerDay: number | null;
  leadTime: number | null;
  resolution: number | null;
  primary: boolean | null;
  shotsPerPass: number | null;
  minSunElevation: number | null;
  maxSquint: number | null;
  /** モード ID（MODE_ID。紐付けの行がこれで指す）。"" はなし。 */
  modeId: string;
}

/** 衛星とモードの紐付けの 1 行（satellite は SAT_ID、mode は MODE_ID）。 */
export interface ModeLink {
  satellite: string;
  mode: string;
  /** この衛星のふだんのモード。 */
  primary: boolean;
}

/** 設定ファイルの sensorCatalogs の 1 つ。 */
export interface SensorCatalog {
  label: string;
  fields: Record<string, string>;
  swathUnit: "km" | "m";
  sarPattern: RegExp | null;
  modes: SensorMode[];
  url: string | null;
  where: string | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const textOf = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "boolean" ? String(v) : String(v)).trim();

function numberOf(value: unknown): number | null {
  if (value === null || value === undefined || value === "" || Array.isArray(value) || isRecord(value)) return null;
  const n = typeof value === "boolean" ? (value ? 1 : 0) : typeof value === "string" ? (value.trim() ? Number(value.trim()) : NaN) : Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const yes = (v: unknown) => v === true || (v === 1) || YES.test(textOf(v));

const empty = (sensor: string, mode: string): SensorMode => ({
  sensor, mode, sar: null, kindName: null, daylight: null, maxOffNadir: null, minOffNadir: null, swath: null, length: null, lookSide: null,
  scenesPerPass: null, minInterval: null, maxPerDay: null, leadTime: null, resolution: null, primary: null, shotsPerPass: null, minSunElevation: null, maxSquint: null, modeId: "",
});

/** 名前の付いた値からモード（数は確かめ、大きさは scale で km に）。センサー名がなければ null。種別は衛星と同じ読み方。 */
export function modeFrom(get: (role: string) => unknown, scale: number, sarPattern: RegExp | null = null, kinds: SatelliteKinds | null = null): SensorMode | null {
  const sensor = textOf(get("sensor"));
  if (!sensor) return null;
  const m = empty(sensor, textOf(get("mode")));
  const kind = get("kind");
  if (typeof kind === "string" || typeof kind === "boolean") {
    const ks = kinds ?? kindsInUse();
    const own = typeof kind === "string" ? (kind.trim() ? ks.ofText(kind, sarPattern) : null) : ks.ofFlag(kind);
    if (own) {
      m.sar = own.radar;
      m.kindName = own.name;
      m.daylight = own.daylight;
    }
  }
  for (const key of NUMBER_ROLES) {
    const v = numberOf(get(key));
    if (v !== null) m[key] = key === "swath" || key === "length" ? v * scale : v;
  }
  m.minSunElevation = sunOf(get("minSunElevation"));
  m.maxSquint = squintOf(get("maxSquint"));
  const side = textOf(get("lookSide"));
  if (side) m.lookSide = lookSideOf(side);
  if (yes(get("primary"))) m.primary = true;
  return m;
}

function patternOf(value: unknown, problems: string[], at: string): RegExp | null {
  if (typeof value === "string" && value) {
    try {
      return new RegExp(value, "i");
    } catch {
      problems.push(`${at} の sarPattern は正規表現として読み込み不可`);
    }
  }
  return null;
}

/** sensorCatalogs の 1 つ → 読み方（使えなければ null。理由は problems に）。 */
export function sensorCatalogOf(value: unknown, problems: string[], index: number): SensorCatalog | null {
  const at = `sensorCatalogs[${index}]`;
  if (!isRecord(value)) {
    problems.push(`${at} はオブジェクトで指定`);
    return null;
  }
  const sar = patternOf(value.sarPattern, problems, at);
  const unit = value.swathUnit === "m" ? "m" : "km";
  const scale = unit === "m" ? 0.001 : 1;
  const label = typeof value.label === "string" && value.label ? value.label : `センサーカタログ ${index + 1}`;
  const sensors = value.sensors;
  if (Array.isArray(sensors)) {
    // ここに書いたもの: センサーに書いた値は、モードが書いていなければそのモードにも
    const modes: SensorMode[] = [];
    sensors.forEach((s, i) => {
      if (!isRecord(s) || typeof s.sensor !== "string" || !s.sensor.trim()) {
        problems.push(`${at}.sensors[${i}] に sensor（センサー名）なし`);
        return;
      }
      const listed = Array.isArray(s.modes) && s.modes.length ? s.modes : [{}];
      listed.forEach((m: unknown, j: number) => {
        if (!isRecord(m)) {
          problems.push(`${at}.sensors[${i}].modes[${j}] はオブジェクトで指定`);
          return;
        }
        const get = (role: string): unknown => {
          if (role === "sensor") return s.sensor;
          if (role === "mode") return m.mode !== null && m.mode !== undefined ? m.mode : m.name;
          return m[role] !== null && m[role] !== undefined ? m[role] : s[role];
        };
        const mode = modeFrom(get, scale, sar);
        if (mode) modes.push(mode);
      });
    });
    return { label, fields: {}, swathUnit: unit, sarPattern: sar, modes, url: null, where: null };
  }
  const url = value.url;
  if (typeof url !== "string" || !TABLE.test(url.split("?", 1)[0])) {
    problems.push(`${at} は sensors（モードの一覧）か、…/FeatureServer/1 のようなテーブルの url を記述`);
    return null;
  }
  if (!isRecord(value.fields)) {
    problems.push(`${at} に fields（属性名の対応）なし`);
    return null;
  }
  const fields: Record<string, string> = {};
  for (const role of SENSOR_ROLES) {
    const name = value.fields[role];
    if (name === null || name === undefined || name === "") continue;
    if (typeof name === "string" && NAME.test(name)) fields[role] = name;
    else problems.push(`${at} の fields.${role} は属性名（英数字と _）で指定`);
  }
  if (!fields.sensor) {
    problems.push(`${at} に fields.sensor（センサー名の属性）なし`);
    return null;
  }
  const where = typeof value.where === "string" && value.where.trim() ? value.where.trim() : null;
  return { label, fields, swathUnit: unit, sarPattern: sar, modes: [], url: url.split("?", 1)[0].replace(/\/+$/, ""), where };
}

/** センサーの表の行 → モード（センサー名がなければ null）。 */
export function sensorModeOf(attributes: Record<string, unknown>, catalog: SensorCatalog, kinds: SatelliteKinds | null = null): SensorMode | null {
  const get = (role: string) => (catalog.fields[role] ? attributes[catalog.fields[role]] : null);
  const m = modeFrom(get, catalog.swathUnit === "m" ? 0.001 : 1, catalog.sarPattern, kinds);
  if (m) m.modeId = textOf(get("modeId"));
  return m;
}

/** 紐付けの表の行 → 紐付け（衛星かモードの ID がなければ null）。 */
export function modeLinkOf(row: (name: string) => unknown, fields: Record<string, string>): ModeLink | null {
  const satellite = textOf(row(fields.satellite)), mode = textOf(row(fields.mode));
  return satellite && mode ? { satellite, mode, primary: yes(row(fields.primary)) } : null;
}

const key = (text: string | null | undefined) => (text ?? "").trim().toLowerCase();

/** モード ID → モード（並びはモードの順。同じ ID が 2 つあれば先のもの）。 */
function byIdOf(modes: SensorMode[]): Map<string, SensorMode> {
  const out = new Map<string, SensorMode>();
  for (const m of modes) if (m.modeId && !out.has(key(m.modeId))) out.set(key(m.modeId), m);
  return out;
}

/** 紐付けの誤り: センサーモードにないモードを指す行（withModes は使わない）。 */
export function linkProblems(modes: SensorMode[], links: ModeLink[]): string[] {
  const known = byIdOf(modes);
  const lost = [...new Set(links.filter((l) => !known.has(key(l.mode))).map((l) => l.mode))].sort();
  return lost.length ? [`衛星とモードの紐付け: センサーモードにないモード ID ${lost.slice(0, 3).join("、")}${lost.length > 3 ? " …" : ""}（${lost.length} 件）`] : [];
}

/**
 * 衛星を撮像モードごとに並べる（モードの値が衛星の値に代わる）: 紐付け（links）のある衛星はそのモード、なければセンサー
 * （なければシリーズ・衛星名）のモード。モードを名乗る衛星はそのモードの値に。1 つの衛星の行のうち 1 つが primary（印のある
 * 紐付け、なければ印のあるモード、なければ最初）。1 行の衛星は印なし。
 */
export function withModes(sats: SatelliteSpec[], modes: SensorMode[], links: ModeLink[] = []): SatelliteSpec[] {
  const bySensor = new Map<string, SensorMode[]>();
  for (const m of modes) {
    const k = key(m.sensor);
    if (!bySensor.has(k)) bySensor.set(k, []);
    bySensor.get(k)!.push(m);
  }
  const byId = byIdOf(modes);
  const linked = new Map<string, Map<string, boolean>>();
  for (const l of links) {
    if (!byId.has(key(l.mode))) continue;
    const k = key(l.satellite);
    if (!linked.has(k)) linked.set(k, new Map());
    const own = linked.get(k)!;
    own.set(key(l.mode), (own.get(key(l.mode)) ?? false) || l.primary);
  }
  const modesOf = (sat: SatelliteSpec): SensorMode[] => {
    const own = sat.satId ? linked.get(key(sat.satId)) : undefined;
    if (!own) return [sat.sensor, sat.series, sat.name].map((k) => bySensor.get(key(k))).find((x) => x?.length) ?? [];
    const found = [...byId].filter(([k]) => own.has(k));
    // 紐付けに印があれば、ふだんのモードは衛星ごとに（共有するモードの行の印は見ない）
    return [...own.values()].some(Boolean) ? found.map(([k, m]) => ({ ...m, primary: own.get(k) || null })) : found.map(([, m]) => m);
  };
  const apply = (sat: SatelliteSpec, m: SensorMode): SatelliteSpec => {
    const swath = m.swath ?? sat.swath;
    const out: SatelliteSpec = {
      ...sat,
      sensor: sat.sensor ?? m.sensor,
      sar: m.sar ?? sat.sar,
      kindName: m.kindName || sat.kindName,
      daylight: m.daylight ?? sat.daylight,
      maxOffNadir: m.maxOffNadir ?? sat.maxOffNadir,
      minOffNadir: m.minOffNadir ?? sat.minOffNadir,
      swath,
      length: m.length ?? (m.swath ?? sat.length),
      lookSide: m.lookSide ?? sat.lookSide,
      scenesPerPass: m.scenesPerPass !== null ? Math.max(1, Math.floor(m.scenesPerPass + 0.5)) : sat.scenesPerPass,
      minInterval: m.minInterval ?? sat.minInterval,
      maxPerDay: m.maxPerDay !== null ? Math.floor(m.maxPerDay + 0.5) : sat.maxPerDay,
      leadTime: m.leadTime ?? sat.leadTime,
      shotsPerPass: m.shotsPerPass !== null ? Math.max(0, Math.floor(m.shotsPerPass + 0.5)) : sat.shotsPerPass,
      minSunElevation: m.minSunElevation ?? sat.minSunElevation,
      maxSquint: m.maxSquint ?? sat.maxSquint,
    };
    if (m.mode) out.mode = m.mode;
    if (m.resolution !== null) out.resolution = m.resolution;
    if (m.primary) out.primary = true;
    return out;
  };
  const out: SatelliteSpec[] = [];
  for (const sat of sats) {
    const found = modesOf(sat);
    if (!found.length) out.push(sat);
    else if (sat.mode) {
      const same = found.find((m) => key(m.mode) === key(sat.mode));
      out.push(same ? apply(sat, same) : { ...sat });
    } else out.push(...found.map((m) => apply(sat, m)));
  }
  const groups = new Map<string, SatelliteSpec[]>();
  for (const s of out) {
    const k = platformKey(s);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(s);
  }
  for (const items of groups.values()) {
    if (items.length < 2) continue;
    const usual = items.find((s) => s.primary) ?? items[0];
    for (const s of items) s.primary = s === usual;
  }
  return out;
}
