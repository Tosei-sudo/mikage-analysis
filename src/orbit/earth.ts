// 軌道と地球（MIKAGE の mikage/core/plan/orbit.py を移したもの。決まりと数は同じ）。
// SGP4 は satellite.js（MIKAGE は Python の sgp4。どちらも Vallado の SGP4・WGS72・改良モード）、グリニッジ恒星時、太陽の向き
// （Vallado の簡易式。satellite.js の sunPos と同じ）、軌跡を横・前後に見るための向き。DOM なし（単体テストと Worker が読む）。
import { sgp4, twoline2satrec, type SatRec } from "satellite.js";

export type Vec = [number, number, number];

export const DEG = 180 / Math.PI;
export const RAD = Math.PI / 180;
export const TWO_PI = 2 * Math.PI;
/** 地球の平均半径（km）。 */
export const R = 6371.0088;
/** 地球の自転（rad/s）。 */
export const OMEGA = 7.2921159e-5;
export const E2 = 0.00669437999014;
// WGS 84（satellite.js と同じ）
const A = 6378.137;
const B = 6356.7523142;
const F = (A - B) / A;
const E2_SJS = 2 * F - F * F;
/** 地球の極半径（km）。 */
export const POLAR_RADIUS = 6356.752;
export const MU = 398600.4418;

/** Python の math.fmod（符号は割られる数）。JS の % と同じ。 */
const fmod = (a: number, b: number) => a % b;

/** ms の時刻のユリウス日。 */
export const julian = (ms: number): number => ms / 86400000 + 2440587.5;
export const msOfJulian = (jd: number): number => (jd - 2440587.5) * 86400000;

/** グリニッジ平均恒星時（rad。satellite.js と同じ IAU-82）。 */
export function gstime(jd: number): number {
  const tut1 = (jd - 2451545.0) / 36525.0;
  let temp = -6.2e-6 * tut1 * tut1 * tut1 + 0.093104 * tut1 * tut1 + (876600.0 * 3600 + 8640184.812866) * tut1 + 67310.54841;
  temp = fmod((temp * RAD) / 240.0, TWO_PI);
  return temp < 0 ? temp + TWO_PI : temp;
}

/** 太陽の向き（ECI・au。satellite.js の sunPos と同じ）。 */
export function sunPosition(jd: number): Vec {
  const tut1 = (jd - 2451545) / 36525;
  const meanlong = fmod(280.46 + 36000.77 * tut1, 360);
  let meananomaly = fmod((357.5277233 + 35999.05034 * tut1) * RAD, TWO_PI);
  if (meananomaly < 0) meananomaly += TWO_PI;
  const eclplong = fmod(meanlong + 1.914666471 * Math.sin(meananomaly) + 0.019994643 * Math.sin(2.0 * meananomaly), 360.0) * RAD;
  const obliquity = (23.439291 - 0.0130042 * tut1) * RAD;
  const magr = 1.000140612 - 0.016708617 * Math.cos(meananomaly) - 0.000139589 * Math.cos(2.0 * meananomaly);
  return [magr * Math.cos(eclplong), magr * Math.cos(obliquity) * Math.sin(eclplong), magr * Math.sin(obliquity) * Math.sin(eclplong)];
}

export function eciToEcf(p: readonly number[], gmst: number): Vec {
  const c = Math.cos(gmst);
  const s = Math.sin(gmst);
  return [p[0] * c + p[1] * s, p[0] * -s + p[1] * c, p[2]];
}

/** ECI の位置の経度・緯度（rad）・高さ（km。satellite.js と同じ）。 */
export function eciToGeodetic(p: readonly number[], gmst: number): [number, number, number] {
  const [x, y, z] = p;
  const r = Math.sqrt(x * x + y * y);
  const longitude = fmod(fmod(Math.atan2(y, x) - gmst + Math.PI, TWO_PI) + TWO_PI, TWO_PI) - Math.PI;
  let latitude = Math.atan2(z, Math.sqrt(x * x + y * y));
  let c = 0;
  for (let i = 0; i < 20; i++) {
    c = 1 / Math.sqrt(1 - E2_SJS * (Math.sin(latitude) * Math.sin(latitude)));
    latitude = Math.atan2(z + A * c * E2_SJS * Math.sin(latitude), r);
  }
  const height = r / Math.cos(latitude) - A * c;
  return [longitude, latitude, height];
}

/** 経度・緯度（rad）・高さの ECEF（km。satellite.js と同じ）。 */
export function geodeticToEcf(lon: number, lat: number, height = 0): Vec {
  const normal = A / Math.sqrt(1 - E2_SJS * (Math.sin(lat) * Math.sin(lat)));
  return [
    (normal + height) * Math.cos(lat) * Math.cos(lon),
    (normal + height) * Math.cos(lat) * Math.sin(lon),
    (normal * (1 - E2_SJS) + height) * Math.sin(lat),
  ];
}

// ---- ベクトル ------------------------------------------------------------------------------------

export const dot = (a: readonly number[], b: readonly number[]): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: readonly number[], b: readonly number[]): Vec => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const cross = (a: readonly number[], b: readonly number[]): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const norm = (a: readonly number[]): number => Math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2]);
export function unit(a: readonly number[]): Vec {
  const n = norm(a);
  return [a[0] / n, a[1] / n, a[2] / n];
}

/** WGS 84 の楕円体の上の場所（度）の ECEF（km）。 */
export const ecefOf = (lonLat: readonly number[]): Vec => geodeticToEcf(lonLat[0] * RAD, lonLat[1] * RAD, 0);

/** 場所の測地の上向き。 */
export function upOf(lonLat: readonly number[]): Vec {
  const lon = lonLat[0] * RAD;
  const lat = lonLat[1] * RAD;
  return [Math.cos(lat) * Math.cos(lon), Math.cos(lat) * Math.sin(lon), Math.sin(lat)];
}

/** 地球の中心からの向きの経度・測地緯度（度）。 */
export function lonLatOf(p: readonly number[]): [number, number] {
  const lon = Math.atan2(p[1], p[0]) * DEG;
  const geocentric = Math.atan2(p[2], Math.hypot(p[0], p[1]));
  return [lon, Math.atan(Math.tan(geocentric) / (1 - E2)) * DEG];
}

/** Python の (x + 360) % 360（結果はいつも 0 以上）。 */
export const mod360 = (x: number): number => ((x % 360) + 360) % 360;

/** 場所から見た向き v の方位（北から時計回りの度）。 */
export function azimuthOf(lonLat: readonly number[], v: readonly number[]): number {
  const lon = lonLat[0] * RAD;
  const lat = lonLat[1] * RAD;
  const east: Vec = [-Math.sin(lon), Math.cos(lon), 0];
  const north: Vec = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)];
  return mod360(Math.atan2(dot(v, east), dot(v, north)) * DEG + 360);
}

/** 場所から見た太陽の高度・方位（度）。 */
export function sunAngles(lonLat: readonly number[], ms: number): { elevation: number; azimuth: number } {
  const jd = julian(ms);
  const toSun = unit(eciToEcf(sunPosition(jd), gstime(jd)));
  const lon = lonLat[0] * RAD;
  const lat = lonLat[1] * RAD;
  const east: Vec = [-Math.sin(lon), Math.cos(lon), 0];
  const north: Vec = [-Math.sin(lat) * Math.cos(lon), -Math.sin(lat) * Math.sin(lon), Math.cos(lat)];
  const elevation = Math.asin(Math.max(-1, Math.min(1, dot(toSun, upOf(lonLat))))) * DEG;
  const azimuth = mod360(Math.atan2(dot(toSun, east), dot(toSun, north)) * DEG + 360);
  return { elevation, azimuth };
}

/** 場所の太陽高度（度）。 */
export const sunElevation = (lonLat: readonly number[], ms: number): number => sunAngles(lonLat, ms).elevation;

/** 衛星の真下の点から central rad 離れた点を distance km から見るオフナディア角（度）。 */
export const offNadirFor = (central: number, distance: number): number => Math.atan2(R * Math.sin(central), distance - R * Math.cos(central)) * DEG;

/** オフナディア角 offNadir 度で見た点の、衛星の真下の点からの地上の距離（km。届かなければ地平線まで）。 */
export function groundRange(offNadir: number, distance: number): number {
  const s = (distance / R) * Math.sin(offNadir * RAD);
  const lam = s >= 1 ? Math.acos(R / distance) : Math.asin(s) - offNadir * RAD;
  return R * lam;
}

/** 地上軌跡の進む速さ（地球の rad/s）。 */
export const trackRate = (orbitRadius: number): number => Math.sqrt(MU / orbitRadius ** 3);

// ---- SGP4 ----------------------------------------------------------------------------------------

/** ある時刻の衛星: ECEF の位置と速度（km・km/s）、北へ進むか、GMST、ECI の位置。 */
export interface State {
  r: Vec;
  v: Vec;
  north: boolean;
  gmst: number;
  eci: Vec;
}

/** 読んだ TLE（MIKAGE の Orbit）。 */
export class Orbit {
  readonly satrec: SatRec;
  /** TLE の元期（ms）。 */
  readonly epoch: number;
  readonly ok: boolean;

  constructor(tle1: string, tle2: string) {
    this.satrec = twoline2satrec(tle1, tle2);
    this.epoch = msOfJulian(this.satrec.jdsatepoch);
    const r = this.satrec;
    this.ok = !r.error && Number.isFinite(r.no) && r.no > 0 && Number.isFinite(r.ecco) && Number.isFinite(r.inclo);
  }

  /** ECI の位置・速度（km・km/s）。SGP4 が失敗すれば null。 */
  private eciAt(ms: number): { p: Vec; v: Vec } | null {
    let pv;
    try {
      pv = sgp4(this.satrec, (ms - this.epoch) / 60000.0);
    } catch {
      return null;
    }
    if (!pv || !pv.position || typeof pv.position !== "object" || !pv.velocity || typeof pv.velocity !== "object") return null;
    const p: Vec = [pv.position.x, pv.position.y, pv.position.z];
    if (!Number.isFinite(p[0])) return null;
    return { p, v: [pv.velocity.x, pv.velocity.y, pv.velocity.z] };
  }

  /** ms の時刻の状態（SGP4 が失敗すれば null）。 */
  state(ms: number): State | null {
    const e = this.eciAt(ms);
    if (!e) return null;
    const gmst = gstime(julian(ms));
    const r = eciToEcf(e.p, gmst);
    const vr = eciToEcf(e.v, gmst);
    // 衛星の下で地球が回る: v_ecef = R·v_eci − ω × r
    return { r, v: [vr[0] + OMEGA * r[1], vr[1] - OMEGA * r[0], vr[2]], north: e.v[2] > 0, gmst, eci: e.p };
  }

  /** times（ms）の ECEF の位置と速度（3 つずつ並べた配列。SGP4 が失敗した時刻は NaN）。 */
  states(times: ArrayLike<number>): { r: Float64Array; v: Float64Array } {
    const n = times.length;
    const r = new Float64Array(n * 3);
    const v = new Float64Array(n * 3);
    for (let i = 0; i < n; i++) {
      const st = this.state(times[i]);
      if (!st) {
        r.fill(Number.NaN, i * 3, i * 3 + 3);
        v.fill(Number.NaN, i * 3, i * 3 + 3);
        continue;
      }
      r.set(st.r, i * 3);
      v.set(st.v, i * 3);
    }
    return { r, v };
  }
}

// ---- 向き ----------------------------------------------------------------------------------------

/** ある時刻の軌道の向き: 軌道面の法線、軌跡に沿う向き、上。 */
export interface Frame {
  n: Vec;
  a: Vec;
  w: Vec;
}

export function frameOf(r: readonly number[], v: readonly number[]): Frame {
  const n = unit(cross(r, v));
  const a = unit(cross(n, r));
  const w = cross(a, n);
  return { n, a, w };
}

/** 点の、軌跡を横切る角（左が正）と沿う角（rad）。 */
export const trackAngles = (p: readonly number[], f: Frame): [number, number] => [
  Math.asin(Math.max(-1, Math.min(1, dot(p, f.n)))), Math.atan2(dot(p, f.a), dot(p, f.w)),
];

/** 軌跡を x rad 横切り、y rad 沿った点。 */
export function pointAt(f: Frame, x: number, y: number): Vec {
  const c = Math.cos(x);
  const sx = Math.sin(x);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  return [0, 1, 2].map((i) => sx * f.n[i] + c * (cy * f.w[i] + sy * f.a[i])) as Vec;
}

/** JavaScript の Math.round（MIKAGE の _js_round と同じ: 半分は上へ）。 */
export const jsRound = (x: number): number => Math.floor(x + 0.5);
