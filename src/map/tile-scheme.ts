// ArcGIS の VectorTileServer のタイルの区切り方（サーバーの情報 ?f=json の tileInfo）。
// Web メルカトルの標準の区切り（Esri・Google と同じ）とは限らない（社内のサーバーは緯度経度・平面直角座標系のことがある）。
// 標準の区切りと決めつけて読むと、背景地図が大きくずれる（緯度経度のタイルなら南極のあたりに重なる）。
import Projection from "ol/proj/Projection";
import { addCoordinateTransforms, addProjection, fromLonLat, get as getProjection, toLonLat } from "ol/proj";
import type { Extent } from "ol/extent";
import { type Tm, tmForward, tmInverse, tmOfWkid, tmOfWkt } from "./tm";

interface SpatialRef {
  wkid?: number;
  latestWkid?: number;
  wkt?: string;
}

export interface EsriService {
  tiles?: string[];
  maxzoom?: number;
  minLOD?: number;
  maxLOD?: number;
  tileInfo?: { rows?: number; cols?: number; origin?: { x?: number; y?: number }; spatialReference?: SpatialRef; lods?: { level?: number; resolution?: number }[] };
  fullExtent?: { xmin?: number; ymin?: number; xmax?: number; ymax?: number; spatialReference?: SpatialRef };
}

export interface TileScheme {
  /** タイルの座標系（OpenLayers に登録したもの）。 */
  projection: string;
  origin: [number, number];
  /** 段ごとの解像度（タイルの座標系の単位 / 画素）。タイルのある段まで（その先は拡大して描く）。 */
  resolutions: number[];
  tileSize: number;
  minZoom: number;
  extent?: Extent;
  /** スタイルの zoom を決める解像度（地図の Web メルカトルの m / 画素。段の番号 = zoom）。 */
  styleResolutions: number[];
}

const MERCATOR = new Set([102100, 102113, 3857, 3785, 900913]);
/** 緯度経度（WGS84・JGD2000・JGD2011 ほか、GRS80 と同じ大きさの楕円体）。測地系の差は数 cm〜数 m で、背景地図では無視する。 */
const GEOGRAPHIC = new Set([4326, 4612, 6668, 4019, 4269, 4258, 4283, 4167, 4617, 4189, 4170, 4674, 4490]);

const wkidOf = (sr?: SpatialRef) => sr?.latestWkid ?? sr?.wkid;

/** 横メルカトルの座標系を OpenLayers に登録して、その名前を返す（地図の Web メルカトル・緯度経度との行き来つき）。 */
function tmProjection(p: Tm): string {
  const code = `MIKAGE-TM:${p.lat0}:${p.lon0}:${p.k0}:${p.fe}:${p.fn}`;
  if (getProjection(code)) return code;
  addProjection(new Projection({ code, units: "m" }));
  addCoordinateTransforms(code, "EPSG:4326", (c) => tmInverse(p, c), (c) => tmForward(p, c));
  addCoordinateTransforms(code, "EPSG:3857", (c) => fromLonLat(tmInverse(p, c)), (c) => tmForward(p, toLonLat(c)));
  return code;
}

/** 座標系の名前と、その単位 1 つが地図（Web メルカトル）で何 m か（スタイルの zoom を決めるため）。対応しない座標系は null。 */
function projectionOf(sr: SpatialRef | undefined, center: [number, number] | null): { projection: string; toMercator: number } | null {
  const wkid = wkidOf(sr);
  if (wkid === undefined && !sr?.wkt) return { projection: "EPSG:3857", toMercator: 1 };
  if (wkid !== undefined && MERCATOR.has(wkid)) return { projection: "EPSG:3857", toMercator: 1 };
  if ((wkid !== undefined && GEOGRAPHIC.has(wkid)) || (wkid === undefined && /^\s*GEOGCS\[[^\]]*SPHEROID\["[^"]*",\s*6378137(?:\.0*)?\s*,/i.test(sr?.wkt ?? ""))) {
    // 経度 1 度は Web メルカトルで 2πR / 360 m（R = 6378137）
    return { projection: "EPSG:4326", toMercator: (Math.PI * 6378137) / 180 };
  }
  const tm = (wkid !== undefined ? tmOfWkid(wkid) : null) ?? (sr?.wkt ? tmOfWkt(sr.wkt) : null);
  if (!tm) return null;
  // 横メルカトルの 1 m は、Web メルカトルでは 1 / cos(緯度) m（範囲の真ん中の緯度で見積もる）
  const lat = center ? tmInverse(tm, center)[1] : tm.lat0;
  return { projection: tmProjection(tm), toMercator: 1 / Math.cos((Math.max(-80, Math.min(80, lat)) * Math.PI) / 180) };
}

const finite = (...v: unknown[]): boolean => v.every((x) => typeof x === "number" && Number.isFinite(x));

/**
 * サーバーの情報からタイルの区切り方を読む。tileInfo がなければ Web メルカトルの標準の区切り。
 * 対応しない座標系（旧日本測地系など）は、ずれた地図を出さずに投げる。
 */
export function tileScheme(service: EsriService): TileScheme {
  const info = service.tileInfo ?? {};
  const sr = info.spatialReference;
  const fe = service.fullExtent;
  const sameSr = !fe?.spatialReference || wkidOf(fe.spatialReference) === wkidOf(sr);
  const extent: Extent | undefined = fe && sameSr && finite(fe.xmin, fe.ymin, fe.xmax, fe.ymax) && fe.xmin! < fe.xmax! && fe.ymin! < fe.ymax! ? [fe.xmin!, fe.ymin!, fe.xmax!, fe.ymax!] : undefined;
  const center: [number, number] | null = extent ? [(extent[0] + extent[2]) / 2, (extent[1] + extent[3]) / 2] : null;
  const proj = projectionOf(sr, center);
  if (!proj) {
    const name = wkidOf(sr) !== undefined ? `wkid ${wkidOf(sr)}` : "WKT";
    throw new Error(`背景地図のタイルの座標系（${name}）には未対応。対応: Web メルカトル・緯度経度・平面直角座標系・UTM（旧日本測地系は除く）`);
  }
  const lods = (info.lods ?? [])
    .filter((l): l is { level: number; resolution: number } => finite(l.level, l.resolution) && l.resolution! > 0 && l.level! >= 0 && l.level! <= 30)
    .sort((a, b) => a.level - b.level);
  const tileSize = finite(info.rows) && info.rows! > 0 ? info.rows! : 512;
  let resolutions: number[];
  let origin: [number, number];
  if (lods.length && finite(info.origin?.x, info.origin?.y)) {
    origin = [info.origin!.x!, info.origin!.y!];
    // 段の番号 = URL の {z}。段が 0 から始まらなければ、手前を倍の解像度で埋める（読まない段。minZoom で外す）
    resolutions = [];
    for (const l of lods) resolutions[l.level] = l.resolution;
    for (let z = lods[0].level - 1; z >= 0; z--) resolutions[z] = resolutions[z + 1] * 2;
    for (let z = 1; z < resolutions.length; z++) if (resolutions[z] === undefined) resolutions[z] = resolutions[z - 1] / 2;
  } else if (proj.projection === "EPSG:3857") {
    origin = [-20037508.342789244, 20037508.342789244];
    resolutions = Array.from({ length: 23 }, (_, z) => (2 * 20037508.342789244) / tileSize / 2 ** z);
  } else {
    throw new Error("背景地図のサーバーの情報に、タイルの区切り（tileInfo の origin・lods）がない");
  }
  // タイルがあるのは maxLOD まで（maxzoom は拡大して見せる上限）
  const last = finite(service.maxLOD) ? service.maxLOD! : finite(service.maxzoom) ? service.maxzoom! : resolutions.length - 1;
  resolutions = resolutions.slice(0, Math.max(1, Math.min(resolutions.length, last + 1)));
  const minZoom = Math.max(0, Math.min(resolutions.length - 1, finite(service.minLOD) ? service.minLOD! : lods.length ? lods[0].level : 0));
  // スタイルの zoom は段の番号。拡大して見せる先（24 段まで）は半分ずつ
  const styleResolutions = resolutions.map((r) => r * proj.toMercator);
  while (styleResolutions.length < 25) styleResolutions.push(styleResolutions[styleResolutions.length - 1] / 2);
  return { projection: proj.projection, origin, resolutions, tileSize, minZoom, extent, styleResolutions };
}
