// 地上局・下ろせる衛星とシステム・処理の工程（MIKAGE の mikage/core/plan/stations.py を移したもの。決まりは同じ）。
// 設定ファイルの groundStations が指す 3 つの表（TBL_GROUND_STATION・TBL_GROUND_STATION_LINK・TBL_PROCESS_STEP）の行 → 使う形。
// 衛星が使う地上局は、その衛星の行（SAT_ID）があればその行だけ、なければ発注のシステムの行。通る工程は当たるもののうち、
// 同じ工程名では対象をいちばん細かく書いた行（0 分は通らない）。分は人が登録した値で、ここでは集計しない。
// いつ登録されるかは delivery.ts。DOM なし（単体テストと Worker が読む）。Worker に渡すので、クラスではなくただの値。
import { parseShape } from "../sql/geo";
import { kinds } from "./kinds";
import { plain } from "./names";

/** 役割 → 属性名の既定（地上局・紐付け・工程）。 */
export const DEFAULT_STATION_FIELDS: Record<string, string> = {
  id: "STATION_ID", name: "STATION_NAME", operator: "OPERATOR_NAME", minElevation: "MIN_ELEVATION", note: "NOTE",
};
export const DEFAULT_STATION_LINK_FIELDS: Record<string, string> = {
  id: "LINK_ID", station: "STATION_ID", satellite: "SAT_ID", system: "SYSTEM_NAME", receive: "RECEIVE_MIN", wait: "WAIT_MIN", waitLong: "WAIT_LONG_MIN", note: "NOTE",
};
export const DEFAULT_STEP_FIELDS: Record<string, string> = {
  id: "STEP_ID", name: "STEP_NAME", order: "STEP_ORDER", satellite: "SAT_ID", system: "SYSTEM_NAME", station: "STATION_ID", kind: "SENSOR_TYPE",
  typical: "TYPICAL_MIN", long: "LONG_MIN", from: "TIME_FROM", to: "TIME_TO", weekdays: "WEEKDAYS_ONLY", source: "SOURCE", note: "NOTE",
};
/** 最低仰角のない地上局の値（度）。 */
export const MIN_ELEVATION = 5;
const DAY_MINUTES = 1440;

/** 地上局（TBL_GROUND_STATION の 1 行）。 */
export interface GroundStation {
  id: string;
  name: string;
  lon: number;
  lat: number;
  /** 受けられる最も低い仰角（度）。 */
  minElevation: number;
  operator: string;
  note: string;
}

/** 地上局を使える衛星か、システムの衛星（TBL_GROUND_STATION_LINK の 1 行）。 */
export interface StationLink {
  id: string;
  station: string;
  /** 衛星（SAT_ID。"" はシステムの行）。 */
  satellite: string;
  system: string;
  /** 受信にかかる分。 */
  receive: number;
  /** 撮像から受信までの分（標準・長め）。TLE のない衛星だけが使う（null は未登録）。 */
  wait: number | null;
  waitLong: number | null;
}

/** 受信から登録までの工程（TBL_PROCESS_STEP の 1 行）。 */
export interface ProcessStep {
  id: string;
  name: string;
  order: number;
  typical: number;
  /** 長くかかったときの分（なければ標準と同じ）。 */
  long: number;
  /** 対象（"" はすべて）。 */
  satellite: string;
  system: string;
  station: string;
  kind: string;
  /** 稼働時間（日本時間の 0 時からの分。null はいつでも）。終わりが始まりより前なら日をまたぐ。 */
  hours: [number, number] | null;
  weekdays: boolean;
  /** 分の元の統計（登録した人の書いた期間・件数）。 */
  source: string;
}

/** 地上局・使える衛星・受信のあとの工程。 */
export interface DownlinkNetwork {
  stations: GroundStation[];
  links: StationLink[];
  steps: ProcessStep[];
  /** 使えなかった行と、その理由。 */
  problems: string[];
}

type Row = (name: string) => unknown;

const textOf = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
function numberOf(v: unknown): number | null {
  if (v === null || v === undefined || typeof v === "boolean" || (typeof v === "string" && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
/** 表の分（0 以上。空・読めない値は null）。 */
function minutesOf(v: unknown): number | null {
  const n = numberOf(v);
  return n !== null && n >= 0 ? n : null;
}
const yes = (v: unknown): boolean => (typeof v === "number" || typeof v === "bigint" || typeof v === "boolean" ? Boolean(v)
  : ["1", "true", "yes", "はい", "あり", "○", "平日"].includes(textOf(v).toLowerCase()));

/** 「10:00」「9:30」「24:00」「10時」→ 0 時からの分（0〜1440。ほかは null）。 */
export function clockMinutes(text: unknown): number | null {
  const m = /^(\d{1,2})\s*[:時]\s*(\d{1,2})?\s*分?$/.exec(textOf(text).normalize("NFKC"));
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2] ?? 0);
  return h > 24 || mi > 59 || h * 60 + mi > DAY_MINUTES ? null : h * 60 + mi;
}
const clockText = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

/** 「平日 08:00〜20:00」（いつでも動く工程は ""）。 */
export const hoursText = (step: ProcessStep): string =>
  [...(step.weekdays ? ["平日"] : []), ...(step.hours ? [`${clockText(step.hours[0])}〜${clockText(step.hours[1])}`] : [])].join(" ");

// ---- 行 --------------------------------------------------------------------------------------------

/** 地上局の行（shape は形状の WKT）→ 地上局（使えなければ null と problems）。 */
export function stationOf(row: Row, shape: unknown, fields: Record<string, string>, problems: string[]): GroundStation | null {
  const id = textOf(row(fields.id));
  const name = textOf(row(fields.name)) || id;
  if (!id) {
    problems.push(`地上局「${name || "名前なし"}」: 地上局 ID なし`);
    return null;
  }
  const at = typeof shape === "string" ? parseShape(shape)?.points[0] : undefined;
  if (!at || !Number.isFinite(at[0]) || !Number.isFinite(at[1]) || Math.abs(at[1]) > 90 || Math.abs(at[0]) > 180) {
    problems.push(`地上局「${name}」: 位置なし`);
    return null;
  }
  let low = numberOf(row(fields.minElevation));
  if (low !== null && !(low >= 0 && low < 90)) {
    problems.push(`地上局「${name}」: 最低仰角 ${low}° は 0〜90° の外（${MIN_ELEVATION}° で計算）`);
    low = null;
  }
  return { id, name, lon: at[0], lat: at[1], minElevation: low ?? MIN_ELEVATION, operator: textOf(row(fields.operator)), note: textOf(row(fields.note)) };
}

/** 紐付けの行 → 紐付け（使えなければ null と problems）。 */
export function linkOf(row: Row, fields: Record<string, string>, stations: GroundStation[], problems: string[]): StationLink | null {
  const [station, satellite, system] = ["station", "satellite", "system"].map((r) => textOf(row(fields[r])));
  const what = `地上局の紐付け（${satellite || system || "衛星・システムなし"} → ${station || "地上局なし"}）`;
  if (!satellite && !system) {
    problems.push(`${what}: 衛星もシステムもなし`);
    return null;
  }
  if (!stations.some((g) => g.id === station)) {
    problems.push(`${what}: 地上局の表にない地上局 ID`);
    return null;
  }
  const wait = minutesOf(row(fields.wait));
  return {
    id: textOf(row(fields.id)), station, satellite, system, receive: minutesOf(row(fields.receive)) ?? 0,
    wait, waitLong: wait === null ? null : Math.max(wait, minutesOf(row(fields.waitLong)) ?? 0),
  };
}

/** 工程の行 → 工程（使えなければ null と problems）。 */
export function stepOf(row: Row, fields: Record<string, string>, problems: string[]): ProcessStep | null {
  const name = textOf(row(fields.name));
  const typical = minutesOf(row(fields.typical));
  if (!name || typical === null) {
    problems.push(`工程「${name || "名前なし"}」: ${name ? "標準の分" : "工程名"}なし（計算に入れない）`);
    return null;
  }
  const texts = [textOf(row(fields.from)), textOf(row(fields.to))];
  const [first, last] = texts.map(clockMinutes);
  let hours: [number, number] | null = null;
  if (texts.some(Boolean)) {
    if (first === null || last === null) problems.push(`工程「${name}」: 稼働時間「${texts[0]}〜${texts[1]}」は HH:MM 以外（24 時間として計算）`);
    else if (first % DAY_MINUTES !== last % DAY_MINUTES) hours = [first % DAY_MINUTES, last || DAY_MINUTES];
  }
  return {
    id: textOf(row(fields.id)), name, order: numberOf(row(fields.order)) ?? 0, typical, long: Math.max(typical, minutesOf(row(fields.long)) ?? 0),
    satellite: textOf(row(fields.satellite)), system: textOf(row(fields.system)), station: textOf(row(fields.station)), kind: textOf(row(fields.kind)),
    hours, weekdays: yes(row(fields.weekdays)), source: textOf(row(fields.source)),
  };
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** 3 つの表の行 → 使う形（同じ地上局 ID の 2 行目は使わない）。 */
export function networkOf(rows: { stations: { row: Row; shape: unknown }[]; links: Row[]; steps: Row[] },
  fields: { stations: Record<string, string>; links: Record<string, string>; steps: Record<string, string> }): DownlinkNetwork {
  const problems: string[] = [];
  const stations = new Map<string, GroundStation>();
  for (const { row, shape } of rows.stations) {
    const g = stationOf(row, shape, fields.stations, problems);
    if (!g) continue;
    const had = stations.get(g.id);
    if (had) problems.push(`地上局「${g.name}」: 地上局 ID ${g.id} が「${had.name}」と重複（使わない）`);
    else stations.set(g.id, g);
  }
  const known = [...stations.values()];
  const links = rows.links.map((r) => linkOf(r, fields.links, known, problems)).filter((k): k is StationLink => k !== null);
  const steps = rows.steps.map((r) => stepOf(r, fields.steps, problems)).filter((s): s is ProcessStep => s !== null);
  return {
    stations: known.sort((a, b) => byText(a.id, b.id)), links: links.sort((a, b) => byText(a.id, b.id)),
    steps: steps.sort((a, b) => a.order - b.order || byText(a.id, b.id)), problems,
  };
}

// ---- 衛星の使う地上局と工程 ------------------------------------------------------------------------------

/** 衛星が使える地上局と紐付け: 衛星の行があればそれだけ、なければシステムの行（どちらもなければ []）。 */
export function linksOf(network: DownlinkNetwork, satId: string, system: string): [GroundStation, StationLink][] {
  let own = network.links.filter((k) => k.satellite && k.satellite === satId);
  if (!own.length) own = network.links.filter((k) => !k.satellite && k.system && plain(k.system) === plain(system));
  const found = new Map<string, [GroundStation, StationLink]>();
  for (const link of own) {
    const station = network.stations.find((g) => g.id === link.station);
    if (station && !found.has(station.id)) found.set(station.id, [station, link]);
  }
  return [...found.values()];
}

/** 工程の種別が衛星の種別か（種別の名前、なければ衛星カタログの種別と同じ読み方）。 */
function isKind(text: string, kind: string): boolean {
  const own = kinds().named(text) ?? kinds().matched(text);
  return plain(own ? own.name : text) === plain(kind);
}

/** 対象をどれだけ細かく書いた行か（埋まった列の数、同じ数なら衛星・地上局・システム・種別の順）。 */
function weightOf(s: ProcessStep): number {
  const [a, b, c, d] = [s.satellite, s.station, s.system, s.kind].map((x) => Number(Boolean(x)));
  return (a + b + c + d) * 16 + a * 8 + b * 4 + c * 2 + d;
}

/** 衛星の画像がその地上局で受信されたあとに通る工程（順番どおり）。 */
export function stepsOf(network: DownlinkNetwork, satId: string, system: string, station: string, kind: string): ProcessStep[] {
  const best = new Map<string, ProcessStep>();
  for (const s of network.steps) {
    if ((s.satellite && s.satellite !== satId) || (s.system && plain(s.system) !== plain(system))) continue;
    if ((s.station && s.station !== station) || (s.kind && !isKind(s.kind, kind))) continue;
    const other = best.get(s.name);
    if (!other || weightOf(s) > weightOf(other)) best.set(s.name, s);
  }
  return [...best.values()].filter((s) => s.typical > 0 || s.long > 0).sort((a, b) => a.order - b.order || byText(a.id, b.id));
}
