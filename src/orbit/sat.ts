// 衛星の位置（衛星カタログの TLE から SGP4 で。MIKAGE のビューアー・撮像計画と同じ satellite.js）。
// SQL の関数 SAT_POINT・SAT_LAT・SAT_LON・SAT_ALT_KM・SAT_TRACK・SAT_EPOCH の中身（sql/engine.ts）。DOM なし（単体テストが読む）。
import { eciToGeodetic, gstime, propagate, twoline2satrec, type SatRec } from "satellite.js";

/** 地上軌跡の既定（前後の分）と長さの上限（前と後を合わせた分）。 */
export const TRACK_MINUTES = 15;
export const TRACK_MAX_MINUTES = 1440;
/** 地上軌跡の点の間（秒）。長い軌跡は点を 600 個までに。 */
const TRACK_STEP_S = 30;
const TRACK_MAX_POINTS = 600;

/** 読んだ TLE（同じ 2 行を毎秒読み直さない）。読めない TLE は null。 */
const recs = new Map<string, SatRec | null>();
const MAX_RECS = 5000;

const tleText = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** 2 行の TLE → 軌道要素（読めなければ null）。 */
export function satrecOf(line1: unknown, line2: unknown): SatRec | null {
  const a = tleText(line1);
  const b = tleText(line2);
  if (!a.startsWith("1 ") || !b.startsWith("2 ")) return null;
  const key = `${a}\n${b}`;
  if (recs.has(key)) return recs.get(key)!;
  let rec: SatRec | null = null;
  try {
    const r = twoline2satrec(a, b);
    // 形の違う行は satellite.js が NaN の要素のまま返す: 平均運動・離心率・傾斜角で見分ける
    rec = r.error || !(r.no > 0) || !Number.isFinite(r.ecco) || !Number.isFinite(r.inclo) || !Number.isFinite(r.jdsatepoch) ? null : r;
  } catch {
    rec = null;
  }
  if (recs.size >= MAX_RECS) recs.delete(recs.keys().next().value!);
  recs.set(key, rec);
  return rec;
}

export interface SatPosition {
  /** 経度（−180〜180 度）・緯度（度）・高度（km）。 */
  lon: number;
  lat: number;
  altKm: number;
}

/** ms の時刻の衛星の真下の点（計算できなければ null: 読めない TLE・落ちた衛星）。 */
export function positionAt(rec: SatRec, ms: number): SatPosition | null {
  const date = new Date(ms);
  let pv;
  try {
    pv = propagate(rec, date);
  } catch {
    return null;
  }
  if (!pv || !pv.position || typeof pv.position !== "object") return null;
  const g = eciToGeodetic(pv.position, gstime(date));
  const lon = (((g.longitude * 180) / Math.PI + 540) % 360) - 180;
  const lat = (g.latitude * 180) / Math.PI;
  if (![lon, lat, g.height].every(Number.isFinite)) return null;
  return { lon, lat, altKm: g.height };
}

/** TLE の元期（1 行目の 19〜32 桁目 YYDDD.DDDDDDDD）→ ms（読めなければ null）。 */
export function epochMs(line1: unknown): number | null {
  const a = tleText(line1);
  const m = /^(\d{2})(\d{3}\.\d+)$/.exec(a.slice(18, 32).trim());
  if (!a.startsWith("1 ") || !m) return null;
  const yy = Number(m[1]);
  const year = yy < 57 ? 2000 + yy : 1900 + yy;
  const days = Number(m[2]);
  if (!(days >= 1 && days < 367)) return null;
  return Date.UTC(year, 0, 1) + (days - 1) * 86_400_000;
}

/** ms の前後 minutes 分の地上軌跡（trackBetween）。 */
export function trackAt(rec: SatRec, ms: number, minutes = TRACK_MINUTES): number[][][] {
  const span = Math.max(0, minutes) * 60_000;
  return trackBetween(rec, ms - span, ms + span);
}

/**
 * start から end まで（ms）の地上軌跡（経度・緯度の線。経度 ±180 度をまたぐところで分ける）。
 * またぐところは ±180 度の点を補って、線が地図の端まで届くように。
 */
export function trackBetween(rec: SatRec, start: number, end: number): number[][][] {
  if (!(end > start)) return [];
  const step = Math.max(TRACK_STEP_S * 1000, (end - start) / TRACK_MAX_POINTS);
  const parts: number[][][] = [];
  let line: number[][] = [];
  let prev: SatPosition | null = null;
  for (let t = start; t <= end + 1; t += step) {
    const p = positionAt(rec, t);
    if (!p) {
      if (line.length > 1) parts.push(line);
      line = [];
      prev = null;
      continue;
    }
    if (prev && Math.abs(p.lon - prev.lon) > 180) {
      // 経度 ±180 度をまたいだ: またぐ緯度を補って線を分ける
      const east = prev.lon > 0;
      const lon2 = east ? p.lon + 360 : p.lon - 360;
      const f = ((east ? 180 : -180) - prev.lon) / (lon2 - prev.lon);
      const lat = prev.lat + f * (p.lat - prev.lat);
      line.push([east ? 180 : -180, round(lat)]);
      if (line.length > 1) parts.push(line);
      line = [[east ? -180 : 180, round(lat)]];
    }
    line.push([round(p.lon), round(p.lat)]);
    prev = p;
  }
  if (line.length > 1) parts.push(line);
  return parts;
}

const round = (v: number) => Math.round(v * 1e5) / 1e5;

/** 点の WKT。 */
export const pointWkt = (p: SatPosition): string => `POINT (${round(p.lon)} ${round(p.lat)})`;

/** 線の WKT（1 本は LINESTRING、分かれていれば MULTILINESTRING。なければ null）。 */
export function lineWkt(parts: number[][][]): string | null {
  if (!parts.length) return null;
  const ring = (l: number[][]) => `(${l.map((c) => `${c[0]} ${c[1]}`).join(", ")})`;
  return parts.length === 1 ? `LINESTRING ${ring(parts[0])}` : `MULTILINESTRING (${parts.map(ring).join(", ")})`;
}
