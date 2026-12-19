// 空間の集計（SQL なし）: 面のデータ（地名・関心地域の形）ごとに、別のデータの記録のうち
// 面の中にあるもの（ST_INTERSECTS）・近くにあるもの（ST_NEAR: km 以内）を数える・足す。
// パネルのデータは面のデータ（押した面で絞り込める。記録のデータへは「位置でつなぐ」で伝わる）。
// 記録の位置は形状（WKT）の列か、経度と緯度の列（点を作って測る）。
import { quoteName } from "../sql/text";
import { columnRoles } from "../map/spec";

export type SpatialHow = "inside" | "near";
export const SPATIAL_HOWS: [SpatialHow, string][] = [["inside", "面の中"], ["near", "近く（km 以内）"]];
/** 近さの上限（km）。 */
export const MAX_KM = 500;

/** 記録の位置: 形状（WKT）の列か、経度と緯度の列。 */
export type SpatialAt = { kind: "wkt"; col: string } | { kind: "lonlat"; lon: string; lat: string };

export interface SpatialSpec {
  /** 数える記録のデータの名前。 */
  records: string;
  at: SpatialAt;
  how: SpatialHow;
  /** 近くの距離（km。how が near のとき）。 */
  km: number;
  /** 面の形の列（面のデータの。既定 SHAPE）。 */
  shape: string;
}

const str = (v: unknown) => (typeof v === "string" ? v.slice(0, 200) : "");

/** 構成の JSON から読む（使えなければ null）。 */
export function spatialOf(v: unknown): SpatialSpec | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const records = str(o.records);
  const a = (o.at ?? {}) as Record<string, unknown>;
  const at: SpatialAt | null = a.kind === "wkt" && str(a.col) ? { kind: "wkt", col: str(a.col) }
    : a.kind === "lonlat" && str(a.lon) && str(a.lat) ? { kind: "lonlat", lon: str(a.lon), lat: str(a.lat) } : null;
  if (!records || !at) return null;
  const how: SpatialHow = o.how === "near" ? "near" : "inside";
  const km = typeof o.km === "number" && Number.isFinite(o.km) ? Math.min(MAX_KM, Math.max(0.01, o.km)) : 1;
  return { records, at, how, km, shape: str(o.shape) || "SHAPE" };
}

/** 記録のデータの位置の列を探す（形状の列、なければ経度と緯度。なければ null）。 */
export function spatialAtOf(columns: string[], rows: unknown[][]): SpatialAt | null {
  const r = columnRoles(columns, rows);
  if (r.wkt.length) return { kind: "wkt", col: r.wkt[0] };
  if (r.lon.length && r.lat.length) return { kind: "lonlat", lon: r.lon[0], lat: r.lat[0] };
  return null;
}

/** 記録の位置の WKT の式（経度と緯度なら点を作る。値がなければ NULL）。 */
export function atSql(at: SpatialAt, alias = ""): string {
  const c = (name: string) => `${alias ? `${alias}.` : ""}${quoteName(name)}`;
  if (at.kind === "wkt") return c(at.col);
  return `CASE WHEN ${c(at.lon)} IS NULL OR ${c(at.lat)} IS NULL THEN NULL ELSE 'POINT (' || ${c(at.lon)} || ' ' || ${c(at.lat)} || ')' END`;
}

/** 面と記録を結ぶ条件（a: 面、r: 記録の位置 __at）。 */
export function spatialJoin(s: SpatialSpec): string {
  const area = `a.${quoteName(s.shape)}`;
  return s.how === "near" ? `ST_NEAR(${area}, r."__at", ${Number(s.km)}) = 1` : `ST_INTERSECTS(${area}, r."__at") = 1`;
}

/**
 * 空間の集計の SQL: 面のデータ areas の group の列ごとに、記録を measure で（value は「件数」などの列の名前、
 * agg は記録の列 r."列" を使う集計の式。件数は COUNT(r."__at")）。withShape: 面の形の列も返す（地図）。
 * 記録のない面も 0 件で出す（LEFT JOIN）。
 */
export function spatialSql(areas: string, group: string, s: SpatialSpec, value: string, agg: string, withShape: boolean, records = s.records): string {
  const g = `a.${quoteName(group)}`;
  const shape = withShape ? `, a.${quoteName(s.shape)} AS ${quoteName(s.shape)}` : "";
  return `SELECT ${g} AS ${quoteName(group)}${shape}, ${agg} AS ${quoteName(value)} FROM ${quoteName(areas)} AS a `
    + `LEFT JOIN (SELECT *, ${atSql(s.at)} AS "__at" FROM ${quoteName(records)}) AS r ON ${spatialJoin(s)} `
    + `GROUP BY ${g}${withShape ? `, a.${quoteName(s.shape)}` : ""} ORDER BY ${quoteName(value)} DESC, 1`;
}

/** 集計の式（記録の列で）。count は面の中・近くの記録の数（ない面は 0）。 */
export function spatialAgg(measure: string, of: string): string {
  const c = `r.${quoteName(of)}`;
  switch (measure) {
    case "sum": return `TOTAL(${c})`;
    case "avg": return `AVG(${c})`;
    case "max": return `MAX(${c})`;
    case "min": return `MIN(${c})`;
    case "median": return `MEDIAN(${c})`;
    case "stddev": return `STDDEV(${c})`;
    case "distinct": return `COUNT(DISTINCT ${c})`;
    default: return `COUNT(r."__at")`;
  }
}

/** 説明の文（「観測記録のうち面の中のもの」「観測記録のうち 2 km 以内のもの」）。 */
export function spatialText(s: SpatialSpec): string {
  return s.how === "near" ? `${s.records} のうち ${s.km} km 以内のもの` : `${s.records} のうち面の中のもの`;
}
