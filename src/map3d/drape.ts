// 3D マップの地面に貼る形: 高さのない線・面・画像の範囲・格子のマスと、観測記録の外形・線・矢印を、2D の地図と同じ見た目
// （OpenLayers の Style）で地面のタイルの絵に描く。日付変更線の先のタイルには、同じ世界をずらして描く。
import type Feature from "ol/Feature";
import type { FeatureLike } from "ol/Feature";
import { getCenter } from "ol/extent";
import type Geometry from "ol/geom/Geometry";
import type LineString from "ol/geom/LineString";
import type SimpleGeometry from "ol/geom/SimpleGeometry";
import CanvasImmediateRenderer from "ol/render/canvas/Immediate";
import VectorSource from "ol/source/Vector";
import type { Style } from "ol/style";
import { extentCopies } from "../map/world";
import { type MapImage, cellAtMap } from "../map/raster";
import { fillCanvas } from "../map/raster-layer";
import type { Hit } from "../dash/panel-map";
import type { Drape } from "./terrain";

export interface DrapedLayer {
  source: VectorSource;
  /** 見た目（文字は除く。文字は場面の上に重ねる）。 */
  style: (f: FeatureLike, resolution: number) => Style | Style[];
  /** 選んでいる・点滅している（上に描く）。 */
  picked: (f: FeatureLike) => boolean;
  opacity: number;
}

/** 地面に貼る画像（雲量の格子・日照域）。key は組の名前。 */
export interface DrapedRaster {
  raster: MapImage;
  key: string;
}
export type Draped = DrapedLayer | DrapedRaster;
const isRaster = (l: Draped): l is DrapedRaster => "raster" in l;

export function drapedLayer(features: Feature[], rest: Omit<DrapedLayer, "source">): DrapedLayer {
  const source = new VectorSource({ wrapX: false });
  for (const f of features) source.addFeature(f);
  return { source, ...rest };
}

/** 縁の太さ・矢印の分、タイルの外の形も描く（px）。 */
const REACH = 16;

export class Drapes implements Drape {
  constructor(readonly layers: Draped[]) {}

  touches(box: [number, number, number, number]): boolean {
    const wide = grown(box, ((box[2] - box[0]) / 512) * REACH);
    return this.layers.some((l) => isRaster(l) || extentCopies(wide).some((e) => l.source.forEachFeatureInExtent(e, () => true)));
  }

  paint(g: CanvasRenderingContext2D, box: [number, number, number, number], px: number): void {
    const res = (box[2] - box[0]) / px;
    const wide = grown(box, res * REACH);
    for (const l of this.layers) {
      if (isRaster(l)) {
        g.drawImage(fillCanvas(sheetOf(px), l.raster, box), 0, 0);
        continue;
      }
      for (const e of extentCopies(wide)) {
        const found = l.source.getFeaturesInExtent(e);
        if (!found.length) continue;
        // ずらした世界の、タイルの真ん中
        const [cx, cy] = getCenter(e);
        const m = [1 / res, 0, 0, -1 / res, px / 2 - cx / res, px / 2 + cy / res];
        g.save();
        g.globalAlpha = l.opacity;
        const r = new CanvasImmediateRenderer(g, 1, e, m, (res * res) / 4, 0);
        const run = (f: Feature): void => {
          const styles = l.style(f, res);
          for (const s of Array.isArray(styles) ? styles : [styles]) draw(g, r, m, f, s, res);
        };
        for (const f of found) if (!l.picked(f)) run(f);
        for (const f of found) if (l.picked(f)) run(f);
        g.restore();
      }
    }
  }

  /** 地面の点（Web メルカトル）にある記録（上のものから。格子の画像の升は、形がなければ）。tolerance は m。 */
  at(x: number, y: number, tolerance: number): Hit | null {
    const f = this.featureAt(x, y, tolerance);
    if (f) {
      const rows = f.get("rows") as number[] | undefined;
      return { key: f.get("g") as string, row: rows ? rows[0] : (f.get("row") as number) };
    }
    for (const l of [...this.layers].reverse()) {
      const cell = isRaster(l) ? cellAtMap(l.raster, x, y) : -1;
      if (isRaster(l) && cell >= 0) return { key: l.key, row: cell };
    }
    return null;
  }

  private featureAt(x: number, y: number, tolerance: number): Feature | null {
    for (const l of [...this.layers].reverse()) {
      if (isRaster(l)) continue;
      for (const e of extentCopies([x - tolerance, y - tolerance, x + tolerance, y + tolerance])) {
        const [cx, cy] = getCenter(e);
        const found = l.source.getFeaturesInExtent(e).filter((f) => {
          // 押せない組（日照域の線）
          if (f.get("g") === undefined) return false;
          const geom = f.getGeometry() as Geometry;
          if (geom.intersectsCoordinate([cx, cy])) return true;
          if (/Polygon/.test(geom.getType())) return false;
          const p = (geom as LineString).getClosestPoint([cx, cy]);
          return Math.hypot(p[0] - cx, p[1] - cy) <= tolerance;
        });
        if (found.length) return found[found.length - 1];
      }
    }
    return null;
  }
}

let sheet: HTMLCanvasElement | null = null;
/** 格子の画像を塗る作業用の 1 枚。 */
function sheetOf(px: number): HTMLCanvasElement {
  sheet ??= document.createElement("canvas");
  if (sheet.width !== px) sheet.width = sheet.height = px;
  return sheet;
}

const grown = (b: number[], by: number): number[] => [b[0] - by, b[1] - by, b[2] + by, b[3] + by];

function draw(g: CanvasRenderingContext2D, r: CanvasImmediateRenderer, m: number[], f: Feature, s: Style, res: number): void {
  const own = s.getRenderer();
  if (!own) {
    r.drawFeature(f, s);
    return;
  }
  // 自分で描く見た目（クイックルックのサムネイル）: 座標を px にして渡す
  const geom = s.getGeometryFunction()(f) as SimpleGeometry | undefined;
  const px = (c: unknown): unknown => (Array.isArray(c) && typeof c[0] === "number" ? [m[0] * (c[0] as number) + m[4], m[3] * (c[1] as number) + m[5]] : (c as unknown[]).map(px));
  if (geom) own(px(geom.getCoordinates()) as number[], { context: g, feature: f, geometry: geom, pixelRatio: 1, resolution: res, rotation: 0 });
}
