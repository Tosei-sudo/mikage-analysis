// 地図のパネル（パネルごとに小さな OpenLayers の地図）。地図の画面のレイヤーの決め方（LayerSpec）で描き、式の色・大きさ・文字を重ねる。
// 時間の帯・まとめる・記号は使わない（パネルは全体を一目で見るもの。詳しくは「SQL で開く」から地図の画面で）。
import OlMap from "ol/Map";
import View from "ol/View";
import Feature, { type FeatureLike } from "ol/Feature";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import Polygon from "ol/geom/Polygon";
import { defaults as defaultControls } from "ol/control/defaults";
import { fromLonLat } from "ol/proj";
import { createEmpty, extend, isEmpty } from "ol/extent";
import { Circle as CircleStyle, Fill, Stroke, Style, Text } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import type Layer from "ol/layer/Layer";
import { build, radiusOf, type AreaShapes, type LayerData } from "../map/build";
import { binPoints } from "../map/grid";
import { heatLayer } from "../map/heat";
import { OTHER, cssColor, rgb, valueScale } from "../map/colors";
import { baseLayer, viaMikageUrl } from "../map/basemap";
import type { LayerSpec } from "../map/spec";
import { mikage } from "../core/mikage";
import * as ms from "../ui/map/state";
import type { Look } from "./script";

const surface = () => cssColor("--surface") || "#ffffff";
const ink = () => cssColor("--foreground") || "#1d2433";

let probe: CanvasRenderingContext2D | null = null;
/** CSS の色 → rgba(…)（不透明度を掛ける）。 */
function rgba(color: string, alpha: number): string {
  probe ??= document.createElement("canvas").getContext("2d");
  let c = color;
  if (probe) {
    probe.fillStyle = "#888888";
    probe.fillStyle = color;
    c = String(probe.fillStyle);
  }
  const m = /rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(c);
  const [r, g, b] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : rgb(c);
  const a = (m ? Number(m[4]) : 1) * alpha;
  return `rgba(${r},${g},${b},${Math.round(a * 1000) / 1000})`;
}

export interface MapInput {
  specs: LayerSpec[];
  data: LayerData;
  /** 行ごとの見た目（式の style）。 */
  looks: (Look | null)[] | null;
  /** 押して絞り込みで選んでいる行。 */
  selected: Set<number>;
  areas: AreaShapes | null;
}

export class PanelMap {
  private map: OlMap;
  private layers: Layer[] = [];
  private base: BaseLayer | null = null;
  private baseFor = "";
  /** 寄せた結果（同じ結果なら寄せ直さない）。 */
  private fitted = "";
  /** 大きさが 0 の間に寄せようとした（見えたら寄せる）。 */
  private fitLater = false;
  private extent = createEmpty();
  private input: MapInput | null = null;
  private ro: ResizeObserver;

  constructor(target: HTMLElement, private onPick: (row: number) => void, private onHover: (text: string, x: number, y: number) => void) {
    this.map = new OlMap({
      target,
      controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }),
      view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 4, maxZoom: 21 }),
    });
    this.map.on("singleclick", (e) => {
      const row = this.rowAt(e.pixel);
      if (row !== null) this.onPick(row);
    });
    this.map.on("pointermove", (e) => {
      if (e.dragging) return;
      const row = this.rowAt(e.pixel);
      (this.map.getTargetElement() as HTMLElement).style.cursor = row !== null ? "pointer" : "";
      this.onHover(row !== null ? this.tipOf(row) : "", e.pixel[0], e.pixel[1]);
    });
    this.ro = new ResizeObserver(() => {
      this.map.updateSize();
      if (this.fitLater) this.fit();
    });
    this.ro.observe(target);
  }

  private rowAt(pixel: number[]): number | null {
    let row: number | null = null;
    this.map.forEachFeatureAtPixel(pixel, (f) => {
      const r = f.get("row");
      if (typeof r === "number") row = r;
      const rows = f.get("rows") as number[] | undefined;
      if (rows?.length) row = rows[0];
      return row !== null;
    }, { hitTolerance: 4 });
    return row;
  }

  private tipOf(row: number): string {
    const d = this.input?.data;
    if (!d) return "";
    const r = d.rows[row];
    const look = this.input?.looks?.[row];
    const lines = d.columns.filter((c) => !/^SHAPE$/i.test(c)).slice(0, 6).map((c) => {
      const v = r[d.columns.indexOf(c)];
      const t = v === null || v === undefined ? "" : String(v);
      return `${c}: ${t.length > 40 ? t.slice(0, 40) + "…" : t}`;
    });
    return [look?.label, ...lines].filter(Boolean).join("\n");
  }

  /** 描き直す。 */
  set(input: MapInput): void {
    this.input = input;
    for (const l of this.layers) this.map.removeLayer(l);
    this.layers = [];
    const extent = createEmpty();
    for (const spec of input.specs) {
      if (!spec.visible) continue;
      const built = build(spec, input.data, input.areas ?? undefined);
      if (!isEmpty(built.extent)) extend(extent, built.extent);
      let layer: Layer;
      if (spec.draw === "heat") {
        const max = built.points.reduce((m, p) => Math.max(m, Math.abs(p[3])), 1e-9);
        layer = heatLayer({ points: () => built.points.map((p) => [p[0], p[1], spec.weight ? Math.abs(p[3]) / max : 1]), radius: () => spec.radius, opacity: () => 1 }) as unknown as Layer;
      } else if (spec.draw === "grid") {
        const cells = binPoints(built.points.map((p) => [p[0], p[1], p[2], p[3]]), spec.cell, spec.cellShape, spec.weight ? spec.agg : "count");
        const scale = valueScale(cells.map((c) => c.value));
        const sel = input.selected;
        layer = new VectorLayer({
          source: new VectorSource({ features: cells.map((c) => new Feature({ geometry: new Polygon([c.ring]), rows: c.rows, value: c.value })) }),
          style: (f) => {
            const any = sel.size > 0 && (f.get("rows") as number[]).some((i) => sel.has(i));
            return new Style({ fill: new Fill({ color: rgba(scale.color(f.get("value")) ?? OTHER, 0.78) }), stroke: new Stroke({ color: any ? ink() : rgba(surface(), 0.8), width: any ? 2.5 : 0.6 }) });
          },
        });
      } else {
        layer = new VectorLayer({ source: new VectorSource({ features: built.features }), style: this.featureStyle(spec, built.scale.color, built.sizeRange), renderBuffer: 40 });
      }
      layer.setOpacity(spec.opacity);
      this.layers.push(layer);
      this.map.addLayer(layer);
    }
    const key = `${input.data.at}|${input.specs.length}`;
    if (key !== this.fitted && !isEmpty(extent)) {
      this.fitted = key;
      this.extent = extent;
      this.fit();
    }
    void this.setBase(ms.baseMap.peek());
  }

  private fit(): void {
    const size = this.map.getSize();
    this.fitLater = !size || size[0] === 0 || size[1] === 0;
    if (this.fitLater || isEmpty(this.extent)) return;
    this.map.getView().fit(this.extent, { padding: [24, 24, 24, 24], maxZoom: 15 });
  }

  private featureStyle(spec: LayerSpec, color: (v: unknown) => string, sizeRange: [number, number] | null) {
    const input = this.input!;
    return (f: FeatureLike): Style | Style[] => {
      const row = f.get("row") as number;
      const look = input.looks?.[row] ?? null;
      const sel = input.selected.has(row);
      const c = look?.color ?? color(f.get("c"));
      const alpha = look?.opacity ?? 1;
      const type = f.getGeometry()!.getType();
      const text = look?.label ? new Text({ text: look.label, font: "11px system-ui, sans-serif", offsetY: -14, fill: new Fill({ color: ink() }), stroke: new Stroke({ color: surface(), width: 3 }) }) : undefined;
      if (type === "Point" || type === "MultiPoint") {
        const r = f.get("vertex") ? 2.5 : look?.size ?? radiusOf(f.get("s"), sizeRange);
        return new Style({
          image: new CircleStyle({ radius: sel ? r + 2 : r, fill: new Fill({ color: rgba(c, alpha) }), stroke: new Stroke({ color: sel ? ink() : surface(), width: sel ? 2.5 : 1.2 }) }),
          text, zIndex: sel ? 10 : 1,
        });
      }
      if (type === "LineString" || type === "MultiLineString") {
        return new Style({ stroke: new Stroke({ color: sel ? ink() : rgba(c, alpha), width: sel ? 4 : look?.size ?? 2, lineDash: f.get("gap") ? [4, 6] : undefined, lineCap: "round" }), text, zIndex: sel ? 10 : 1 });
      }
      return new Style({ fill: new Fill({ color: rgba(c, 0.42 * alpha) }), stroke: new Stroke({ color: sel ? ink() : rgba(c, alpha), width: sel ? 3 : 1.2 }), text, zIndex: sel ? 10 : 1 });
    };
  }

  private async setBase(id: string): Promise<void> {
    if (id === this.baseFor) return;
    this.baseFor = id;
    if (this.base) this.map.removeLayer(this.base);
    this.base = null;
    const b = ms.baseMaps().find((x) => x.id === id);
    if (!b) return;
    try {
      const layer = await baseLayer(b, mikage.on ? viaMikageUrl : undefined);
      if (this.baseFor !== id) return;
      layer.setZIndex(-1);
      this.base = layer;
      this.map.getLayers().insertAt(0, layer);
    } catch {
      /* 背景地図なしで描く（地図の画面が理由を出す） */
    }
  }

  dispose(): void {
    this.ro.disconnect();
    this.map.setTarget(undefined);
  }
}
