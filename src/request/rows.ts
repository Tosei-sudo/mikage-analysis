// MIKAGE の表の行（属性名 → 値）を依頼・出力履歴・撮像の範囲・チームに（mikage/core/request の store.py の request_of・
// history_row_of・shot_row_of、groups.py の groups_of・tree と同じ読み方）。表の名前は設定ファイルの fields（役割 → 属性名）。
// DOM なし（単体テスト・比べるテストが読む）。
import { clampPriority, clockMinutes, type ImagingRequest } from "./model";
import type { HistoryRow, ShotRow } from "./quota";
import { casefold, cmp, text } from "./py";
import { kinds } from "../orbit/kinds";

export const CATEGORIES = ["定点", "臨時"] as const;
export const ACHIEVES = ["毎回", "期間内1回"] as const;
export const STATUSES = ["有効", "停止", "完了", "申請中", "差し戻し", "却下"] as const;
export const LOOK_SIDES = ["任意", "右", "左"] as const;
export const ORBIT_DIRS = ["任意", "昇交", "降交"] as const;
export const TIMES_OF_DAY = ["任意", "昼", "夜", "時刻"] as const;
export const SHAPE_KINDS = ["範囲", "点"] as const;
export const CAPTURED = ["未判定", "撮像済み", "未撮像"] as const;
/** 出力履歴の要求外（システムの自分の計画。追いかけも繰り上げもしない）。 */
export const UNREQUESTED = "要求外";

type Attrs = Record<string, unknown>;
type Fields = Record<string, string>;

const isNum = (v: unknown): v is number => typeof v === "number" && !Number.isNaN(v);
const trim = (v: unknown): string => text(v).trim();
const get = (a: Attrs, f: Fields, role: string): unknown => (f[role] ? a[f[role]] : undefined);

/** 数で持つ番号（管理番号・識別番号）: 数の属性の整数は「.0」なしで。 */
function code(v: unknown): string {
  if (typeof v === "number" && Number.isInteger(v)) return String(v);
  return trim(v);
}

/** 数（文字の数も）。読めなければ null。 */
export function numberOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim()) {
    const t = v.trim();
    if (!/^[+-]?(\d+\.?\d*(e[+-]?\d+)?|\.\d+(e[+-]?\d+)?|inf(inity)?|nan)$/i.test(t)) return null;
    const n = Number(/^[+-]?inf/i.test(t) ? (t.startsWith("-") ? -Infinity : Infinity) : t);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

const choice = <T extends string>(v: unknown, choices: readonly T[], fallback: T): T => {
  const t = trim(v);
  return (choices as readonly string[]).includes(t) ? (t as T) : fallback;
};

const list = (v: unknown): string[] => trim(v).split(/[,、]/).map((s) => s.trim()).filter(Boolean);

const NAIVE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;

/** 日時の値の ms（数か ISO の文字。ゾーンのない「2026-10-01 01:23:45」は UTC、ArcGIS の見せ方）。読めなければ NaN。 */
export function timeOf(v: unknown): number {
  if (isNum(v)) return v;
  if (typeof v !== "string" || !v.trim()) return NaN;
  let t = v.trim();
  if (NAIVE.test(t)) t = `${t.replace(" ", "T")}Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) t = `${t}T00:00:00Z`;
  const n = Date.parse(t);
  return Number.isFinite(n) ? n : NaN;
}

const times = (v: unknown): number | null => {
  const n = numberOf(v);
  return n !== null && n >= 1 ? Math.trunc(n) : null;
};

const hours = (v: unknown): number | null => {
  const n = numberOf(v);
  return n !== null && n >= 0 ? n : null;
};

/** 分 → 「HH:MM」（null は ""）。 */
export function clockText(minutes: number | null): string {
  if (minutes === null) return "";
  const m = Math.trunc(minutes);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** 形状（Esri の JSON）の環（経度・緯度）。 */
function ringsOf(geometry: unknown): number[][][] {
  const rings = geometry && typeof geometry === "object" ? (geometry as { rings?: unknown }).rings : null;
  if (!Array.isArray(rings)) return [];
  return rings.map((r) => (Array.isArray(r) ? r.map((p) => (Array.isArray(p) ? p.slice(0, 2).map(Number) : [])) : []));
}

const objectIdOf = (a: Attrs, oid: string): number | null => (isNum(a[oid]) ? Math.trunc(a[oid] as number) : null);

/** 撮像依頼の行の依頼（ID がなければ null）。 */
export function requestOf(a: Attrs, geometry: unknown, f: Fields, oid = "OBJECTID"): ImagingRequest | null {
  const id = trim(get(a, f, "id"));
  if (!id) return null;
  const p = numberOf(get(a, f, "priority"));
  const boost = numberOf(get(a, f, "boost"));
  const named = trim(get(a, f, "namedAreaId"));
  return {
    id, name: trim(get(a, f, "name")) || id, managementNo: code(get(a, f, "managementNo")), identificationNo: code(get(a, f, "identificationNo")),
    group: trim(get(a, f, "group")), category: choice(get(a, f, "category"), CATEGORIES, "臨時"),
    achieve: choice(get(a, f, "achieve"), ACHIEVES, "期間内1回"), start: timeOf(get(a, f, "start")), end: timeOf(get(a, f, "end")),
    repeat: trim(get(a, f, "repeat")) || "毎日", status: choice(get(a, f, "status"), STATUSES, "有効"),
    priority: clampPriority(p !== null ? p : 500), boost: Math.max(0, Math.trunc(boost || 0)),
    kind: choice(get(a, f, "kind"), kinds().requestKinds(), "任意"), // 設定ファイルの satelliteKinds（既定は光学・SAR・IR）
    series: list(get(a, f, "series")), satellites: list(get(a, f, "satellites")), modes: list(get(a, f, "modes")),
    offNadirMin: numberOf(get(a, f, "offNadirMin")), offNadirMax: numberOf(get(a, f, "offNadirMax")),
    incidenceMin: numberOf(get(a, f, "incidenceMin")), incidenceMax: numberOf(get(a, f, "incidenceMax")),
    lookSide: choice(get(a, f, "lookSide"), LOOK_SIDES, "任意"), orbitDir: choice(get(a, f, "orbitDir"), ORBIT_DIRS, "任意"),
    resolution: numberOf(get(a, f, "resolution")), timeOfDay: choice(get(a, f, "timeOfDay"), TIMES_OF_DAY, "任意"),
    timeFrom: clockText(clockMinutes(get(a, f, "timeFrom"))), timeTo: clockText(clockMinutes(get(a, f, "timeTo"))),
    cloudNoGo: numberOf(get(a, f, "cloudNoGo")), systems: list(get(a, f, "systems")),
    timesMin: times(get(a, f, "timesMin")) ?? 1, timesMax: times(get(a, f, "timesMax")), timesGap: hours(get(a, f, "timesGap")),
    shapeKind: choice(get(a, f, "shapeKind"), SHAPE_KINDS, "範囲"), namedAreaId: named,
    requester: trim(get(a, f, "requester")), note: trim(get(a, f, "note")),
    created: numberOf(get(a, f, "created")), updated: numberOf(get(a, f, "updated")),
    rings: ringsOf(geometry), objectId: objectIdOf(a, oid),
  };
}

/** 依頼の並び（名前、同じなら ID。MIKAGE の load_requests と同じ）。 */
export const requestOrder = (rs: ImagingRequest[]): ImagingRequest[] =>
  rs.map((r, i) => ({ r, i })).sort((x, y) => cmp([x.r.name, x.r.id], [y.r.name, y.r.id]) || x.i - y.i).map((x) => x.r);

/** 出力履歴の行（要求外・依頼 ID のない行は null）。 */
export function historyRowOf(a: Attrs, f: Fields): HistoryRow | null {
  if (!trim(get(a, f, "requestId")) || trim(get(a, f, "result")) === UNREQUESTED) return null;
  const done = numberOf(get(a, f, "boostDone"));
  return {
    day: trim(get(a, f, "day")).slice(0, 10), requestId: trim(get(a, f, "requestId")), result: trim(get(a, f, "result")) || "採用",
    captured: choice(get(a, f, "captured"), CAPTURED, "未判定"), adoption: trim(get(a, f, "adoption")),
    boostDone: Math.trunc(done || 0), shotId: trim(get(a, f, "shotId")),
  };
}

/** 撮像の範囲の行。 */
export function shotRowOf(a: Attrs, f: Fields): ShotRow {
  const scenes = numberOf(get(a, f, "scenes"));
  const uncounted = numberOf(get(a, f, "uncounted"));
  const pass = get(a, f, "passTime");
  return {
    shotId: trim(get(a, f, "shotId")), day: trim(get(a, f, "day")).slice(0, 10), satellite: trim(get(a, f, "satellite")),
    passTime: pass !== null && pass !== undefined ? timeOf(pass) : null, scenes: scenes !== null ? Math.trunc(scenes) : null,
    requestId: trim(get(a, f, "requestId")), sensor: trim(get(a, f, "sensor")), mode: trim(get(a, f, "mode")),
    captured: choice(get(a, f, "captured"), CAPTURED, "未判定"), uncounted: uncounted !== null ? Math.max(0, Math.trunc(uncounted)) : null,
    team: trim(get(a, f, "team")),
  };
}

/** チーム（依頼グループ）の行のうち、上限の計算が使うもの。 */
export interface Team {
  name: string;
  order: number | null;
  parent: string;
}

const same = (a: string, b: string) => casefold((a || "").trim()) === casefold((b || "").trim());

/** チームの表の行 → チーム（SORT_ORDER、同じなら名前の順。同じ名前の 2 つ目は 1 つ目にまとめる）。 */
export function teamsOf(rows: Iterable<Attrs>, f: Fields): Team[] {
  const out = new Map<string, Team>();
  for (const a of rows) {
    const name = trim(get(a, f, "name"));
    if (!name) continue;
    let order: unknown = get(a, f, "order");
    if (typeof order === "string") order = numberOf(order);
    const g: Team = { name, order: isNum(order) && Number.isFinite(order) ? order : null, parent: trim(get(a, f, "parent")) };
    const key = casefold(name);
    const first = out.get(key);
    if (first) out.set(key, { ...first, parent: first.parent || g.parent });
    else out.set(key, g);
  }
  return [...out.values()].map((g, i) => ({ g, i }))
    .sort((x, y) => cmp([x.g.order === null ? 1 : 0, x.g.order ?? 0, casefold(x.g.name)], [y.g.order === null ? 1 : 0, y.g.order ?? 0, casefold(y.g.name)]) || x.i - y.i)
    .map((x) => x.g);
}

function parentOf(teams: Team[], g: Team): Team | null {
  if (!g.parent.trim()) return null;
  const p = teams.find((t) => same(t.name, g.parent)) ?? null;
  return p === null || same(p.name, g.name) ? null : p;
}

/** チームの木の順（上のチームのすぐあとにその下のチーム、兄弟は表の順）と深さ。 */
export function teamTree(teams: Team[]): [Team, number][] {
  const out: [Team, number][] = [];
  const seen = new Set<string>();
  const walk = (g: Team, depth: number) => {
    const key = casefold(g.name);
    if (seen.has(key)) return;
    seen.add(key);
    out.push([g, depth]);
    for (const child of teams) if (same(child.parent, g.name) && parentOf(teams, child) !== null) walk(child, depth + 1);
  };
  for (const g of teams) if (parentOf(teams, g) === null) walk(g, 0);
  for (const g of teams) walk(g, 0);
  return out;
}
