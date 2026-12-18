// 横メルカトル（ガウス・クリューゲル）の計算。平面直角座標系・UTM の背景地図のタイルを、地図（Web メルカトル）に重ねるため。
// 国土地理院の計算式（河瀬 2011、n の 5 次・6 次まで）。楕円体は GRS80（WGS84 との差は 1 mm 未満）。
// 座標は Esri と同じ順（x = 東向き、y = 北向き）。

export interface Tm {
  /** 原点の緯度・経度（度）。 */
  lat0: number;
  lon0: number;
  /** 縮尺係数。 */
  k0: number;
  /** 原点に足す値（m）。 */
  fe: number;
  fn: number;
}

const A = 6378137;
const F = 298.257222101;
const n = 1 / (2 * F - 1);
const [n2, n3, n4, n5, n6] = [n ** 2, n ** 3, n ** 4, n ** 5, n ** 6];
const AJ = [1 + n2 / 4 + n4 / 64, (-3 / 2) * (n - n3 / 8 - n5 / 64), (15 / 16) * (n2 - n4 / 4), (-35 / 48) * (n3 - (5 / 16) * n5), (315 / 512) * n4, (-693 / 1280) * n5];
const ALPHA = [
  0,
  n / 2 - (2 / 3) * n2 + (5 / 16) * n3 + (41 / 180) * n4 - (127 / 288) * n5,
  (13 / 48) * n2 - (3 / 5) * n3 + (557 / 1440) * n4 + (281 / 630) * n5,
  (61 / 240) * n3 - (103 / 140) * n4 + (15061 / 26880) * n5,
  (49561 / 161280) * n4 - (179 / 168) * n5,
  (34729 / 80640) * n5,
];
const BETA = [
  0,
  n / 2 - (2 / 3) * n2 + (37 / 96) * n3 - (1 / 360) * n4 - (81 / 512) * n5,
  (1 / 48) * n2 + (1 / 15) * n3 - (437 / 1440) * n4 + (46 / 105) * n5,
  (17 / 480) * n3 - (37 / 840) * n4 - (209 / 4480) * n5,
  (4397 / 161280) * n4 - (11 / 504) * n5,
  (4583 / 161280) * n5,
];
const DELTA = [
  0,
  2 * n - (2 / 3) * n2 - 2 * n3 + (116 / 45) * n4 + (26 / 45) * n5 - (2854 / 675) * n6,
  (7 / 3) * n2 - (8 / 5) * n3 - (227 / 45) * n4 + (2704 / 315) * n5 + (2323 / 945) * n6,
  (56 / 15) * n3 - (136 / 35) * n4 - (1262 / 105) * n5 + (73814 / 2835) * n6,
  (4279 / 630) * n4 - (332 / 35) * n5 - (399572 / 14175) * n6,
  (4174 / 315) * n5 - (144838 / 6237) * n6,
  (601676 / 22275) * n6,
];
const RAD = Math.PI / 180;
const C = (2 * Math.sqrt(n)) / (1 + n);

/** 赤道から緯度 lat（ラジアン）までの子午線の長さ（縮尺係数を掛けたもの）。 */
function meridian(k0: number, lat: number): number {
  let s = AJ[0] * lat;
  for (let j = 1; j <= 5; j++) s += AJ[j] * Math.sin(2 * j * lat);
  return ((k0 * A) / (1 + n)) * s;
}

/** 経度・緯度（度）→ x（東）・y（北）（m）。 */
export function tmForward(p: Tm, lonLat: ArrayLike<number>): [number, number] {
  const phi = lonLat[1] * RAD;
  const dl = (lonLat[0] - p.lon0) * RAD;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - C * Math.atanh(C * Math.sin(phi)));
  const tb = Math.sqrt(1 + t * t);
  const xi = Math.atan2(t, Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / tb);
  let north = xi;
  let east = eta;
  for (let j = 1; j <= 5; j++) {
    north += ALPHA[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    east += ALPHA[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const ab = ((p.k0 * A) / (1 + n)) * AJ[0];
  return [ab * east + p.fe, ab * north - meridian(p.k0, p.lat0 * RAD) + p.fn];
}

/** x（東）・y（北）（m）→ 経度・緯度（度）。 */
export function tmInverse(p: Tm, xy: ArrayLike<number>): [number, number] {
  const ab = ((p.k0 * A) / (1 + n)) * AJ[0];
  const xi = (xy[1] - p.fn + meridian(p.k0, p.lat0 * RAD)) / ab;
  const eta = (xy[0] - p.fe) / ab;
  let xi2 = xi;
  let eta2 = eta;
  for (let j = 1; j <= 5; j++) {
    xi2 -= BETA[j] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    eta2 -= BETA[j] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xi2) / Math.cosh(eta2));
  let phi = chi;
  for (let j = 1; j <= 6; j++) phi += DELTA[j] * Math.sin(2 * j * chi);
  return [p.lon0 + Math.atan2(Math.sinh(eta2), Math.cos(xi2)) / RAD, phi / RAD];
}

/** 平面直角座標系の原点（I〜XIX 系。緯度・経度、度）。 */
const ZONES: [number, number][] = [
  [33, 129.5], [33, 131], [36, 132 + 1 / 6], [33, 133.5], [36, 134 + 1 / 3], [36, 136], [36, 137 + 1 / 6], [36, 138.5], [36, 139 + 5 / 6], [40, 140 + 5 / 6],
  [44, 140.25], [44, 142.25], [44, 144.25], [26, 142], [26, 127.5], [26, 124], [26, 131], [20, 136], [26, 154],
];

const zone = (z: number): Tm => ({ lat0: ZONES[z - 1][0], lon0: ZONES[z - 1][1], k0: 0.9999, fe: 0, fn: 0 });
const utm = (z: number, south = false): Tm => ({ lat0: 0, lon0: z * 6 - 183, k0: 0.9996, fe: 500000, fn: south ? 10000000 : 0 });

/** 横メルカトルの座標系の番号（EPSG。平面直角座標系 JGD2011・JGD2000、UTM JGD2011・JGD2000・WGS84）の決まり。ほかは null。 */
export function tmOfWkid(wkid: number): Tm | null {
  if (wkid >= 6669 && wkid <= 6687) return zone(wkid - 6668); // JGD2011 平面直角座標系
  if (wkid >= 2443 && wkid <= 2461) return zone(wkid - 2442); // JGD2000 平面直角座標系
  if (wkid >= 6688 && wkid <= 6692) return utm(wkid - 6637); // JGD2011 UTM 51〜55
  if (wkid >= 3097 && wkid <= 3101) return utm(wkid - 3046); // JGD2000 UTM 51〜55
  if (wkid >= 32601 && wkid <= 32660) return utm(wkid - 32600); // WGS84 UTM 北
  if (wkid >= 32701 && wkid <= 32760) return utm(wkid - 32700, true); // WGS84 UTM 南
  return null;
}

/** Esri の WKT の横メルカトル（楕円体 GRS80・WGS84、単位 m）の決まり。ほかは null。 */
export function tmOfWkt(wkt: string): Tm | null {
  if (!/^\s*PROJCS\[/i.test(wkt) || !/PROJECTION\["(?:Transverse_Mercator|Gauss_Kruger)"\]/i.test(wkt)) return null;
  const sph = /SPHEROID\["[^"]*",\s*([\d.]+)\s*,\s*([\d.]+)/i.exec(wkt);
  if (!sph || Math.abs(Number(sph[1]) - A) > 1 || Math.abs(Number(sph[2]) - F) > 0.001) return null;
  const unit = /UNIT\["[^"]*",\s*([\d.]+)\s*\]/gi;
  let last = "";
  for (let m = unit.exec(wkt); m; m = unit.exec(wkt)) last = m[1];
  if (Number(last) !== 1) return null;
  const par = (name: string, dflt: number) => {
    const m = new RegExp(`PARAMETER\\["${name}",\\s*(-?[\\d.]+(?:e-?\\d+)?)`, "i").exec(wkt);
    return m ? Number(m[1]) : dflt;
  };
  return { lat0: par("Latitude_Of_Origin", 0), lon0: par("Central_Meridian", 0), k0: par("Scale_Factor", 1), fe: par("False_Easting", 0), fn: par("False_Northing", 0) };
}
