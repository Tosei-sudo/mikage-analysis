// 東西にいくらでも続く地図の座標。地図は日付変更線の先も同じ世界をくり返して描くので、画面の範囲・囲んだ形・描いた形の x は
// ±180° を超えることがある。記録は真ん中の世界（-180〜180°）にあるので、比べる・渡す前にここで直す。座標は Web メルカトル。
import type { Extent } from "ol/extent";
import type Geometry from "ol/geom/Geometry";
import LineString from "ol/geom/LineString";
import MultiLineString from "ol/geom/MultiLineString";
import { transform, transformExtent } from "ol/proj";
import { wrapPolygon } from "../orbit/track";

const HALF = 20037508.342789244;
/** 世界 1 つの幅。 */
export const WORLD = 2 * HALF;

/** 経度・緯度の範囲 [西, 南, 東, 北]。西は -180 以上 180 未満。日付変更線をまたぐと東が 180 を超える（[170, 20, 200, 40]）。 */
export type LonLatBox = [number, number, number, number];

/** x のある世界（真ん中の世界は 0、東隣は 1）。 */
export const worldOf = (x: number): number => Math.floor((x + HALF) / WORLD);

/** 範囲を、x にいちばん近い世界へずらす（寄せるときに、世界を何周も飛ばない）。 */
export function nearTo(ext: Extent, x: number): Extent {
  const k = Math.round((x - (ext[0] + ext[2]) / 2) / WORLD);
  return k ? [ext[0] + k * WORLD, ext[1], ext[2] + k * WORLD, ext[3]] : ext;
}

/** 範囲を、記録のあるところ（真ん中の世界と、日付変更線をまたぐ形がはみ出す半分ずつ）に重なるようにずらす量。 */
function shifts(ext: Extent): number[] {
  const out: number[] = [];
  for (let k = Math.ceil((-WORLD - ext[2]) / WORLD); k * WORLD + ext[0] <= WORLD; k++) out.push(k ? k * WORLD : 0);
  return out;
}

/** 囲んだ範囲・形を、記録のあるところに重なるだけずらしたもの（どれかに入れば、囲んだ中）。 */
export const extentCopies = (ext: Extent): Extent[] => shifts(ext).map((dx) => [ext[0] + dx, ext[1], ext[2] + dx, ext[3]]);
export function copiesOf<G extends Geometry>(g: G): G[] {
  return shifts(g.getExtent()).map((dx) => {
    const c = g.clone() as G;
    if (dx) c.translate(dx, 0);
    return c;
  });
}

/** 画面の範囲に見えている世界のずれ（記録を描く分だけ。pad は画面の外の余裕）。 */
export function shownWorlds(ext: Extent, pad = 0): number[] {
  const out: number[] = [];
  for (let k = worldOf(ext[0] - pad); k <= worldOf(ext[2] + pad); k++) out.push(k ? k * WORLD : 0);
  return out;
}

/** 地図の範囲 → 経度・緯度の範囲。世界が全部見えていれば経度は -180〜180。 */
export function lonLatBox(ext: Extent): LonLatBox {
  const [x0, x1] = ext[2] - ext[0] >= WORLD ? [-HALF, HALF] : [ext[0] - worldOf(ext[0]) * WORLD, ext[2] - worldOf(ext[0]) * WORLD];
  const [w, s, e, n] = transformExtent([x0, ext[1], x1, ext[3]], "EPSG:3857", "EPSG:4326");
  return [w, Math.max(-90, s), e, Math.min(90, n)];
}

/** 経度・緯度の範囲を、-180〜180 の中の 1 つか 2 つに分ける（日付変更線をまたぐと 2 つ）。 */
export function splitBox([w, s, e, n]: LonLatBox): LonLatBox[] {
  return e > 180 ? [[w, s, 180, n], [-180, s, e - 360, n]] : [[w, s, e, n]];
}

/** 地図に描いた輪 → 経度・緯度の輪（閉じない。-180〜180 の中。日付変更線をまたぐと、そこで切って 2 つに）。 */
export function lonLatRings(ring: readonly (readonly number[])[]): [number, number][][] {
  const xs = ring.map((c) => c[0]);
  const dx = worldOf((Math.min(...xs) + Math.max(...xs)) / 2) * WORLD;
  const pts = ring.map(([x, y]) => transform([x - dx, y], "EPSG:3857", "EPSG:4326") as [number, number]);
  const rings = pts.some(([lon]) => Math.abs(lon) > 180) ? wrapPolygon(pts) : [pts];
  return rings.map((r) => {
    const [a, b] = [r[0], r[r.length - 1]];
    return r.length > 1 && a[0] === b[0] && a[1] === b[1] ? r.slice(0, -1) : r;
  });
}

/** 2 点を近いほうの向きで結ぶ線（日付変更線をまたぐときは、そこで切った 2 本: 地図の反対側まで横切らない）。 */
export function lineBetween(a: number[], b: number[]): LineString | MultiLineString {
  const d = b[0] - a[0];
  if (Math.abs(d) <= HALF) return new LineString([a, b]);
  const edge = d < 0 ? HALF : -HALF;
  const run = d < 0 ? d + WORLD : d - WORLD;
  const y = run ? a[1] + ((b[1] - a[1]) * (edge - a[0])) / run : a[1];
  return new MultiLineString([[a, [edge, y]], [[-edge, y], b]]);
}
