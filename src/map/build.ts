// 結果の行から地図の形を作る（層の決め方 LayerSpec に従う）。座標は Web メルカトル（EPSG:3857）。
import Feature from "ol/Feature";
import WKT from "ol/format/WKT";
import type Geometry from "ol/geom/Geometry";
import LineString from "ol/geom/LineString";
import MultiPoint from "ol/geom/MultiPoint";
import MultiPolygon from "ol/geom/MultiPolygon";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import MultiLineString from "ol/geom/MultiLineString";
import { fromLonLat, toLonLat } from "ol/proj";
import { getCenter, type Extent, createEmpty, extend, isEmpty } from "ol/extent";
import type { LayerSpec, Place } from "./spec";
import { categoryScale, divergingScale, emergingScale, hotspotScale, oneColor, valueScale, type Scale } from "./colors";
import { timeOf } from "./time";
import { CLASS_COLORS, type ObsState, endsOf, obsColumns, obsRows, outlineOf, topClass } from "../dash/obs";
import { type ObsMark, obsLegendExtras } from "./obs-marks";
import { quicklookCorners } from "./quicklook";
import { lineBetween } from "./world";
import type { Used } from "../core/classification";

export interface LayerData {
  columns: string[];
  rows: unknown[][];
  /** 結果を作った時刻（今の結果と同じなら、地図で選んだ行を結果でも選ぶ）。 */
  at: number;
  /** 問い（SQL か SPARQL）。 */
  text: string;
  /** 読んだ表と機密区分。 */
  used?: Used;
}

/** 地域の ID → 形（地域の ID の列で位置を取るとき）。 */
export type AreaShapes = Map<string, Geometry>;

export interface Built {
  /** 点・線・面の層の形（ヒートマップ・格子では空）。 */
  features: Feature[];
  /** ヒートマップ・格子の点: [x, y, 行の番号, 重み, 時刻]。 */
  points: [number, number, number, number, number | null][];
  scale: Scale;
  /** 大きさの列の [最小, 最大]。 */
  sizeRange: [number, number] | null;
  /** 位置がなくて描けなかった行の数。 */
  skipped: number;
  /** 時刻のある行の [最初, 最後]。 */
  timeRange: [number, number] | null;
  extent: Extent;
}

const wkt = new WKT();
const IN = { dataProjection: "EPSG:4326", featureProjection: "EPSG:3857" } as const;

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** 高さ（Z）のある WKT（POINT Z (…) など）。 */
const HAS_Z = /^\s*[A-Z]+\s*ZM?\s*\(/i;
/** 高さを除いた WKT（2D の地図は高さを使わない）。 */
const flatWkt = (v: string): string => (HAS_Z.test(v)
  ? v.replace(/^(\s*[A-Z]+)\s*ZM?/i, "$1 ").replace(/(-?[\d.]+(?:e[-+]?\d+)?\s+-?[\d.]+(?:e[-+]?\d+)?)(?:\s+-?[\d.]+(?:e[-+]?\d+)?)+/gi, "$1") : v);

/** 位置の列の値 → 形（読めなければ null）。z: 高さも（3D マップ。座標が [x, y, z] になる）。 */
export function geometryOf(place: Place, row: unknown[], idx: (c: string) => number, areas?: AreaShapes, z = false): Geometry | null {
  if (place.kind === "lonlat") {
    const lon = num(row[idx(place.lon)]);
    const lat = num(row[idx(place.lat)]);
    if (lon === null || lat === null || Math.abs(lon) > 180 || Math.abs(lat) > 90) return null;
    return new Point(fromLonLat([lon, lat]));
  }
  const v = row[idx(place.col)];
  if (v === null || v === undefined || v === "") return null;
  if (place.kind === "area") {
    // SPARQL の結果の 地域:NA-000001 のような IRI でも合わせる
    const key = String(v).trim();
    return (areas?.get(key) ?? areas?.get(key.replace(/^[^:\s]+:/, "")))?.clone() ?? null;
  }
  if (typeof v !== "string") return null;
  try {
    const g = wkt.readGeometry(z ? v : flatWkt(v), IN);
    return g && !isEmpty(g.getExtent()) ? g : null;
  } catch {
    return null;
  }
}

/** 形の代表の点（面は内側の点、線は中ほど）。 */
export function centerOf(g: Geometry): [number, number] {
  if (g instanceof Point) return g.getCoordinates() as [number, number];
  if (g instanceof Polygon) return g.getInteriorPoint().getCoordinates().slice(0, 2) as [number, number];
  if (g instanceof MultiPolygon) {
    const polys = g.getPolygons();
    const big = polys.reduce((a, b) => (b.getArea() > a.getArea() ? b : a), polys[0]);
    return big.getInteriorPoint().getCoordinates().slice(0, 2) as [number, number];
  }
  if (g instanceof LineString) return g.getCoordinateAt(0.5) as [number, number];
  if (g instanceof MultiLineString) return g.getLineString(0)!.getCoordinateAt(0.5) as [number, number];
  if (g instanceof MultiPoint) return g.getPoint(0)!.getCoordinates() as [number, number];
  return getCenter(g.getExtent()) as [number, number];
}

function scaleOf(spec: LayerSpec, rows: unknown[][], idx: (c: string) => number): Scale {
  if (!spec.color || idx(spec.color) < 0) return oneColor(spec.name, spec.icon?.color);
  const i = idx(spec.color);
  const values = rows.map((r) => r[i]);
  if (spec.colorMode === "value") return valueScale(values);
  if (spec.colorMode === "diverging") return divergingScale(values);
  if (spec.colorMode === "hotspot") return hotspotScale(values);
  if (spec.colorMode === "emerging") return emergingScale(values);
  return categoryScale(values, spec.icons);
}

/** 層を作る。z: 形の高さ（Z）も持つ（3D マップ）。 */
export function build(spec: LayerSpec, data: LayerData, areas?: AreaShapes, z = false): Built {
  const cols = new Map(data.columns.map((c, i) => [c, i]));
  const idx = (c: string) => cols.get(c) ?? -1;
  const ti = spec.time ? idx(spec.time) : -1;
  const ci = spec.color ? idx(spec.color) : -1;
  const si = spec.size ? idx(spec.size) : -1;
  const wi = spec.weight ? idx(spec.weight) : -1;
  const gi = spec.group ? idx(spec.group) : -1;
  const obsList = spec.draw === "obs" ? obsRows(data.columns, data.rows, obsColumns(data.columns, spec.obs ?? {})) : null;
  const scale = obsList ? obsScale(obsList.map((o) => topClass(o.kind)), new Set(obsList.map((o) => o.state))) : scaleOf(spec, data.rows, idx);
  const extent = createEmpty();
  const features: Feature[] = [];
  const points: Built["points"] = [];
  let skipped = 0;
  let tmin = Infinity;
  let tmax = -Infinity;
  const timeAt = (r: unknown[]) => {
    if (ti < 0) return null;
    const t = timeOf(r[ti]);
    if (t !== null) {
      if (t < tmin) tmin = t;
      if (t > tmax) tmax = t;
    }
    return t;
  };
  let sizeRange: [number, number] | null = null;
  if (si >= 0) {
    const vals = data.rows.map((r) => num(r[si])).filter((v): v is number => v !== null);
    if (vals.length) sizeRange = [vals.reduce((a, b) => Math.min(a, b)), vals.reduce((a, b) => Math.max(a, b))];
  }
  const props = (r: unknown[], i: number, t: number | null) => ({ row: i, t, c: ci >= 0 ? r[ci] : null, s: si >= 0 ? num(r[si]) : null });

  if (spec.draw === "heat" || spec.draw === "grid") {
    data.rows.forEach((r, i) => {
      const g = geometryOf(spec.place, r, idx, areas, z);
      if (!g) return void skipped++;
      const [x, y] = centerOf(g);
      extend(extent, [x, y, x, y]);
      const w = wi >= 0 ? num(r[wi]) ?? 0 : 1;
      points.push([x, y, i, w, timeAt(r)]);
    });
  } else if (spec.draw === "pair") {
    data.rows.forEach((r, i) => {
      const a = geometryOf(spec.place, r, idx, areas, z);
      const b = spec.place2 ? geometryOf(spec.place2, r, idx, areas, z) : null;
      if (!a || !b) return void skipped++;
      const [ca, cb] = [centerOf(a), centerOf(b)];
      for (const [x, y] of [ca, cb]) extend(extent, [x, y, x, y]);
      features.push(new Feature({ geometry: lineBetween(ca, cb), ...props(r, i, timeAt(r)) }));
    });
  } else if (spec.draw === "track") {
    // 個体ごとに時刻の順につなぐ。間が空いたところ（ふだんの間隔の 3 倍より長い）は点線
    const groups = new Map<string, { xy: [number, number]; t: number | null; i: number }[]>();
    data.rows.forEach((r, i) => {
      const g = geometryOf(spec.place, r, idx, areas, z);
      if (!g) return void skipped++;
      const xy = centerOf(g);
      extend(extent, [xy[0], xy[1], xy[0], xy[1]]);
      const key = gi >= 0 ? String(r[gi] ?? "") : "";
      const list = groups.get(key) ?? [];
      list.push({ xy, t: timeAt(r), i });
      groups.set(key, list);
    });
    // who は個体（ラベルは個体のいちばん新しい位置に出す: labels.ts）
    for (const [who, list] of groups) {
      if (ti >= 0) list.sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
      const dts = list.slice(1).map((p, k) => (p.t ?? 0) - (list[k].t ?? 0)).filter((d) => d > 0).sort((a, b) => a - b);
      const usual = dts.length ? dts[Math.floor(dts.length / 2)] : 0;
      for (let k = 1; k < list.length; k++) {
        const a = list[k - 1];
        const b = list[k];
        const r = data.rows[b.i];
        const gap = usual > 0 && a.t !== null && b.t !== null && b.t - a.t > 3 * usual;
        features.push(new Feature({ geometry: lineBetween(a.xy, b.xy), ...props(r, b.i, b.t), t0: a.t, gap, seg: true, from: a.i }));
      }
      for (const p of list) features.push(new Feature({ geometry: new Point(p.xy), ...props(data.rows[p.i], p.i, p.t), vertex: true, who }));
    }
  } else if (spec.draw === "quicklook") {
    // 画像のクイックルック: フットプリントの面と、サムネイルを貼る四隅（地図の座標）。上の行ほど上に描く（新しい順の問いなら新しい画像が上）
    for (let i = data.rows.length - 1; i >= 0; i--) {
      const r = data.rows[i];
      const g = geometryOf(spec.place, r, idx, areas, z);
      if (!g) {
        skipped++;
        continue;
      }
      const poly = g instanceof Polygon ? g : g instanceof MultiPolygon ? g.getPolygons().reduce((a, b) => (b.getArea() > a.getArea() ? b : a)) : null;
      const ring = poly?.getLinearRing(0)?.getCoordinates() as [number, number][] | undefined;
      extend(extent, g.getExtent());
      features.push(new Feature({ geometry: g, ...props(r, i, timeAt(r)), ql: ring ? quicklookCorners(ring, spec.ql?.order) : null }));
    }
  } else if (obsList) {
    // 観測記録の印: 記録の位置に、長さと向き（前端・後端）・幅（外形）を地図の座標で
    const cols = obsColumns(data.columns, spec.obs ?? {});
    const [li, wd, hd] = [idx(cols.length), idx(cols.width), idx(cols.heading)];
    const byRow = new Map(obsList.map((o) => [o.i, o]));
    data.rows.forEach((r, i) => {
      const o = byRow.get(i);
      let g = o ? geometryOf(spec.place, r, idx, areas, z) : null;
      if (!g || !o) return void skipped++;
      if (!(g instanceof Point)) g = new Point(centerOf(g));
      const [lon, lat] = toLonLat((g as Point).getCoordinates());
      const [len, wid, head] = [li >= 0 ? num(r[li]) : null, wd >= 0 ? num(r[wd]) : null, hd >= 0 ? num(r[hd]) : null];
      const ends = o.state === "不可" ? null : endsOf(lon, lat, len, head);
      const outline = o.state === "在" ? outlineOf(lon, lat, len, wid, head) : null;
      const mark: ObsMark = {
        state: o.state, label: `${spec.tag === "name" ? o.name : o.title}${o.state === "在" ? (o.activity ? `・${o.activity}` : "") : `（${o.state}）`}`,
        ends: ends ? [fromLonLat(ends[0]), fromLonLat(ends[1])] : null, outline: outline ? outline.map((p) => fromLonLat(p)) : null,
      };
      extend(extent, g.getExtent());
      features.push(new Feature({ geometry: g, ...props(r, i, timeAt(r)), c: topClass(o.kind) || null, obs: mark }));
    });
  } else {
    data.rows.forEach((r, i) => {
      let g = geometryOf(spec.place, r, idx, areas, z);
      if (!g) return void skipped++;
      if (spec.draw === "point" && !(g instanceof Point) && !(g instanceof MultiPoint)) g = new Point(centerOf(g));
      extend(extent, g.getExtent());
      features.push(new Feature({ geometry: g, ...props(r, i, timeAt(r)) }));
    });
  }
  return { features, points, scale, sizeRange, skipped, timeRange: tmin <= tmax ? [tmin, tmax] : null, extent };
}

/** 観測記録の印の色（大分類ごと。MIKAGE の印の色の順を名前の順に）と凡例（消失・不在・不可の印も）。 */
function obsScale(tops: string[], states: Set<ObsState>): Scale {
  const named = [...new Set(tops.filter(Boolean))].sort((a, b) => a.localeCompare(b, "ja"));
  const custom = Object.fromEntries(named.map((k, i) => [k, { color: CLASS_COLORS[i % CLASS_COLORS.length] }]));
  const s = categoryScale(tops, custom);
  return { ...s, legend: [...s.legend, ...obsLegendExtras(states)] };
}

/** 大きさの列の値 → 点の半径（px）。 */
export function radiusOf(v: number | null, range: [number, number] | null): number {
  if (v === null || !range) return 5;
  const [lo, hi] = range;
  if (hi <= lo) return 7;
  const f = Math.sqrt(Math.max(0, (v - lo) / (hi - lo)));
  return 3 + f * 11;
}
