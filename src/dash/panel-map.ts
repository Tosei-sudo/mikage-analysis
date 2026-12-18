// 地図のパネル（パネルごとに小さな OpenLayers の地図）。地図の画面のレイヤーの決め方（LayerSpec）で描き、式の色・大きさ・文字を重ねる。
// 時間の帯・まとめる・記号は使わない（パネルは全体を一目で見るもの。詳しくは「SQL で開く」から地図の画面で）。
import { signal } from "@preact/signals-react";
import OlMap from "ol/Map";
import View from "ol/View";
import Feature, { type FeatureLike } from "ol/Feature";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import Polygon from "ol/geom/Polygon";
import LineString from "ol/geom/LineString";
import type CircleGeom from "ol/geom/Circle";
import { defaults as defaultControls } from "ol/control/defaults";
import ScaleLine from "ol/control/ScaleLine";
import { getArea, getLength } from "ol/sphere";
import DragBox from "ol/interaction/DragBox";
import Draw from "ol/interaction/Draw";
import DragPan from "ol/interaction/DragPan";
import type { Geometry } from "ol/geom";
import type { Extent } from "ol/extent";
import { fromLonLat } from "ol/proj";
import { createEmpty, extend, intersects, isEmpty } from "ol/extent";
import { unByKey } from "ol/Observable";
import type { EventsKey } from "ol/events";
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
import { measureText } from "./values";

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
  /** 印を付ける行（選択・強調。押して絞り込みで選んでいる行）。 */
  selected: Set<number>;
  areas: AreaShapes | null;
  /** 問いの目印（変われば寄せ直す: 問い・共通の条件の値）。 */
  fitKey?: string;
  /** 全体の答えの目印（自動更新・更新で読み直すと変わる。地図を動かしていなければ寄せ直す。絞り込みでは変えない）。 */
  dataKey?: string;
}

/** 背景地図を読めなかった理由（パネルはどれも同じ背景地図。読めたら空）。 */
export const baseProblem = signal("");

/** 地図の道具: 四角・投げ縄・円で選ぶ、距離・面積を測る。 */
export type MapTool = "" | "box" | "lasso" | "circle" | "length" | "area";

/** 凡例（レイヤーごと。heat は色の帯）。 */
export interface LegendGroup {
  name: string;
  items: [string, string][];
  heat?: boolean;
}

export class PanelMap {
  private map: OlMap;
  private layers: Layer[] = [];
  private base: BaseLayer | null = null;
  private baseFor = "";
  /** 寄せた問い・答え（同じなら寄せ直さない）。 */
  private fitted = "";
  private fittedData = "";
  /** 寄せてから、人が地図を動かした（読み直しても寄せ直さない）。 */
  private moved = false;
  /** 大きさが 0 の間に寄せようとした（見えたら寄せる）。 */
  private fitLater = false;
  private extent = createEmpty();
  private input: MapInput | null = null;
  private ro: ResizeObserver;

  private tool: MapTool = "";
  private box: DragBox;
  private lasso: Draw;
  private circle: Draw;
  private measure: { length: Draw; area: Draw };
  private measured = new VectorSource();
  private byExtent = false;
  /** 今の答えの範囲（全体に戻す）。 */
  private dataExtent = createEmpty();
  /** 光らせている行（寄せたとき）。 */
  private flashing = new Set<number>();
  private flashOn = false;
  private flashTimer = 0;
  private scale: ScaleLine | null = null;
  /** 測った長さ・面積（道具を変えるまで残す）。 */
  onMeasure: (text: string) => void = () => {};

  constructor(target: HTMLElement, private onPick: (row: number | null, add: boolean, pixel: number[]) => void, private onHover: (text: string, x: number, y: number) => void,
    private onArea: (rows: number[], add: boolean, extent: boolean) => void = () => {}, onMove: () => void = () => {}) {
    this.map = new OlMap({
      target,
      controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }),
      view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 4, maxZoom: 21 }),
    });
    this.map.on("singleclick", (e) => {
      if (this.tool) return;
      const ev = e.originalEvent as MouseEvent;
      this.onPick(this.rowAt(e.pixel), ev.ctrlKey || ev.metaKey || ev.shiftKey, e.pixel);
    });
    this.map.on("movestart", () => onMove());
    // 四角・投げ縄で囲んで選ぶ（道具を選んでいる間は地図を動かさない）
    let add = false;
    const keep = (e: { originalEvent: Event }) => { const ev = e.originalEvent as MouseEvent; add = ev.ctrlKey || ev.metaKey || ev.shiftKey; return true; };
    this.box = new DragBox({ condition: keep, className: "ol-dragbox panelBox" });
    this.box.on("boxend", () => {
      const g = this.box.getGeometry();
      this.onArea(this.rowsWhere((geom) => geom.intersectsExtent(g.getExtent()) && (geom.getType() !== "Point" || g.intersectsCoordinate((geom as unknown as { getCoordinates(): number[] }).getCoordinates()))), add, false);
    });
    this.lasso = new Draw({ type: "Polygon", freehand: true, freehandCondition: () => true, condition: keep, stopClick: true });
    this.lasso.on("drawend", (e) => {
      const poly = e.feature.getGeometry() as Polygon;
      const ext = poly.getExtent();
      this.onArea(this.rowsWhere((geom) => {
        if (!intersects(geom.getExtent(), ext)) return false;
        const pts = vertices(geom);
        return pts.some((c) => poly.intersectsCoordinate(c));
      }), add, false);
    });
    // 円で囲んで選ぶ（中心から半径の中の点。線・面は頂点が 1 つでも入れば）
    this.circle = new Draw({ type: "Circle", condition: keep, stopClick: true });
    this.circle.on("drawend", (e) => {
      const c = e.feature.getGeometry() as CircleGeom;
      const ext = c.getExtent();
      this.onArea(this.rowsWhere((geom) => intersects(geom.getExtent(), ext) && vertices(geom).some((v) => c.intersectsCoordinate(v))), add, false);
    });
    // 測る（球面の長さ・面積。描いた線は次に描くか道具を変えるまで残す）
    const measured = new VectorLayer({
      source: this.measured, zIndex: 50,
      style: new Style({ stroke: new Stroke({ color: ink(), width: 2, lineDash: [6, 4] }), fill: new Fill({ color: rgba(ink(), 0.08) }), image: new CircleStyle({ radius: 3, fill: new Fill({ color: ink() }) }) }),
    });
    this.map.addLayer(measured);
    const measureDraw = (type: "LineString" | "Polygon") => {
      const d = new Draw({ type, stopClick: true, style: new Style({ stroke: new Stroke({ color: ink(), width: 2, lineDash: [6, 4] }), fill: new Fill({ color: rgba(ink(), 0.08) }), image: new CircleStyle({ radius: 4, stroke: new Stroke({ color: ink(), width: 1.5 }) }) }) });
      let listen: EventsKey | null = null;
      d.on("drawstart", (e) => {
        this.measured.clear();
        const g = e.feature.getGeometry()!;
        listen = g.on("change", () => this.onMeasure(this.measureOf(g as LineString | Polygon)));
      });
      d.on("drawend", (e) => {
        if (listen) unByKey(listen);
        this.measured.addFeature(e.feature);
        this.onMeasure(this.measureOf(e.feature.getGeometry() as LineString | Polygon));
      });
      return d;
    };
    this.measure = { length: measureDraw("LineString"), area: measureDraw("Polygon") };
    for (const i of [this.box, this.lasso, this.circle, this.measure.length, this.measure.area]) {
      i.setActive(false);
      this.map.addInteraction(i);
    }
    this.map.on("moveend", () => { if (this.byExtent) this.extentRows(); });
    this.map.on("pointermove", (e) => {
      if (e.dragging) return;
      const row = this.rowAt(e.pixel);
      (this.map.getTargetElement() as HTMLElement).style.cursor = row !== null ? "pointer" : "";
      this.onHover(row !== null ? this.tipOf(row) : "", e.pixel[0], e.pixel[1]);
    });
    // 地図の外へ出たら吹き出しを消す（pointermove は地図の中だけ）
    target.addEventListener("pointerleave", () => this.onHover("", 0, 0));
    // 人が動かした（ドラッグ・ホイール・ダブルクリック・＋−）: 自動更新で読み直しても、見ている範囲のまま
    const moved = () => { this.moved = true; };
    this.map.on("pointerdrag", moved);
    this.map.on("dblclick", moved);
    target.addEventListener("wheel", moved, { passive: true });
    target.addEventListener("click", (e) => { if ((e.target as Element | null)?.closest?.(".ol-zoom")) moved(); });
    this.ro = new ResizeObserver(() => {
      this.map.updateSize();
      if (this.fitLater) this.fit();
    });
    this.ro.observe(target);
  }

  /** 道具を選ぶ（"" で地図を動かす。測るときは地図も動かせる）。 */
  setTool(tool: MapTool): void {
    this.tool = tool;
    this.box.setActive(tool === "box");
    this.lasso.setActive(tool === "lasso");
    this.circle.setActive(tool === "circle");
    this.measure.length.setActive(tool === "length");
    this.measure.area.setActive(tool === "area");
    if (tool !== "length" && tool !== "area") {
      this.measured.clear();
      this.onMeasure("");
    }
    const pan = !tool || tool === "length" || tool === "area";
    for (const i of this.map.getInteractions().getArray()) if (i instanceof DragPan) i.setActive(pan);
    (this.map.getTargetElement() as HTMLElement).style.cursor = tool ? "crosshair" : "";
  }

  private measureOf(g: LineString | Polygon): string {
    const proj = this.map.getView().getProjection();
    return g.getType() === "Polygon" ? `面積 ${measureText("area", getArea(g, { projection: proj }))}` : `距離 ${measureText("length", getLength(g, { projection: proj }))}`;
  }

  /** 縮尺を出す・消す。 */
  setScale(on: boolean): void {
    if (on && !this.scale) {
      this.scale = new ScaleLine({ units: "metric", className: "ol-scale-line panelScale" });
      this.map.addControl(this.scale);
    } else if (!on && this.scale) {
      this.map.removeControl(this.scale);
      this.scale = null;
    }
  }

  /** 全体に戻す（今の答えがすべて入るように）。 */
  home(): void {
    if (isEmpty(this.dataExtent)) return;
    this.moved = false;
    this.extent = this.dataExtent;
    this.fit();
  }

  /** 行の範囲へ寄せて光らせる（寄せる行がなければ何もしない）。 */
  zoomTo(rows: Iterable<number>, flash = true): boolean {
    const want = new Set(rows);
    if (!want.size) return false;
    const ext = createEmpty();
    for (const l of this.layers) {
      const src = (l as VectorLayer).getSource?.() as VectorSource | null | undefined;
      if (!src || typeof src.getFeatures !== "function") continue;
      for (const f of src.getFeatures()) {
        const r = f.get("row");
        const rs = (f.get("rows") as number[] | undefined) ?? [];
        if ((typeof r === "number" && want.has(r)) || rs.some((x) => want.has(x))) extend(ext, f.getGeometry()!.getExtent());
      }
    }
    if (isEmpty(ext)) return false;
    const size = this.map.getSize();
    if (size && size[0] && size[1]) this.map.getView().fit(ext, { padding: [40, 40, 40, 40], maxZoom: 15, duration: 300 });
    if (flash) this.flash(want);
    return true;
  }

  /** 少しの間、点滅させる（選んだものがどこにあるかを見せる）。 */
  private flash(rows: Set<number>): void {
    window.clearInterval(this.flashTimer);
    this.flashing = rows;
    let n = 0;
    this.flashTimer = window.setInterval(() => {
      this.flashOn = n % 2 === 0 && n < 6;
      for (const l of this.layers) l.changed();
      if (++n > 6) {
        window.clearInterval(this.flashTimer);
        this.flashing = new Set();
      }
    }, 220);
  }

  /** 表示範囲で絞り込む（地図を動かすたびに、見えている行を選び直す）。 */
  setExtentFilter(on: boolean): void {
    this.byExtent = on;
    if (on) this.extentRows();
  }

  private extentRows(): void {
    const size = this.map.getSize();
    if (!size || !size[0] || !size[1]) return;
    const ext: Extent = this.map.getView().calculateExtent(size);
    this.onArea(this.rowsWhere((geom) => geom.intersectsExtent(ext)), false, true);
  }

  /** 形が条件に合う行（点・線・面・格子のマス）。 */
  private rowsWhere(test: (geom: Geometry) => boolean): number[] {
    const out = new Set<number>();
    for (const l of this.layers) {
      const src = (l as VectorLayer).getSource?.() as VectorSource | null | undefined;
      if (!src || typeof src.getFeatures !== "function") continue;
      for (const f of src.getFeatures()) {
        const geom = f.getGeometry();
        if (!geom || !test(geom)) continue;
        const r = f.get("row");
        if (typeof r === "number") out.add(r);
        for (const x of (f.get("rows") as number[] | undefined) ?? []) out.add(x);
      }
    }
    return [...out];
  }

  /** 印を付ける行だけ変える（描き直さない）。 */
  select(selected: Set<number>): void {
    if (!this.input) return;
    this.input = { ...this.input, selected };
    for (const l of this.layers) l.changed();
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

  /** 描き直す（凡例を返す）。 */
  set(input: MapInput): LegendGroup[] {
    this.input = input;
    for (const l of this.layers) this.map.removeLayer(l);
    this.layers = [];
    const legend: LegendGroup[] = [];
    const extent = createEmpty();
    for (const spec of input.specs) {
      if (!spec.visible) continue;
      const built = build(spec, input.data, input.areas ?? undefined);
      if (!isEmpty(built.extent)) extend(extent, built.extent);
      let layer: Layer;
      if (spec.draw === "heat") {
        const max = built.points.reduce((m, p) => Math.max(m, Math.abs(p[3])), 1e-9);
        layer = heatLayer({ points: () => built.points.map((p) => [p[0], p[1], spec.weight ? Math.abs(p[3]) / max : 1]), radius: () => spec.radius, opacity: () => 1 }) as unknown as Layer;
        legend.push({ name: spec.name, items: [], heat: true });
      } else if (spec.draw === "grid") {
        const cells = binPoints(built.points.map((p) => [p[0], p[1], p[2], p[3]]), spec.cell, spec.cellShape, spec.weight ? spec.agg : "count");
        const scale = valueScale(cells.map((c) => c.value));
        legend.push({ name: spec.name, items: scale.legend });
        layer = new VectorLayer({
          source: new VectorSource({ features: cells.map((c) => new Feature({ geometry: new Polygon([c.ring]), rows: c.rows, value: c.value })) }),
          style: (f) => {
            const sel = this.input?.selected ?? new Set<number>();
            const any = sel.size > 0 && (f.get("rows") as number[]).some((i) => sel.has(i));
            return new Style({ fill: new Fill({ color: rgba(scale.color(f.get("value")) ?? OTHER, sel.size && !any ? 0.3 : 0.78) }), stroke: new Stroke({ color: any ? ink() : rgba(surface(), 0.8), width: any ? 2.5 : 0.6 }) });
          },
        });
      } else {
        layer = new VectorLayer({ source: new VectorSource({ features: built.features }), style: this.featureStyle(spec, built.scale.color, built.sizeRange), renderBuffer: 40 });
        legend.push({ name: spec.name, items: built.scale.legend });
      }
      layer.setOpacity(spec.opacity);
      this.layers.push(layer);
      this.map.addLayer(layer);
    }
    this.dataExtent = extent;
    const key = `${input.fitKey ?? input.data.at}|${input.specs.length}`;
    const dataKey = input.dataKey ?? String(input.data.at);
    if (!isEmpty(extent) && (key !== this.fitted || (dataKey !== this.fittedData && !this.moved))) {
      this.fitted = key;
      this.fittedData = dataKey;
      this.moved = false;
      this.extent = extent;
      this.fit();
    }
    this.setBase(ms.baseMap.peek());
    return legend;
  }

  private fit(): void {
    const size = this.map.getSize();
    this.fitLater = !size || size[0] === 0 || size[1] === 0;
    if (this.fitLater || isEmpty(this.extent)) return;
    this.map.getView().fit(this.extent, { padding: [24, 24, 24, 24], maxZoom: 15 });
  }

  private featureStyle(spec: LayerSpec, color: (v: unknown) => string, sizeRange: [number, number] | null) {
    return (f: FeatureLike): Style | Style[] => {
      const input = this.input!;
      const row = f.get("row") as number;
      const look = input.looks?.[row] ?? null;
      const sel = input.selected.has(row) || (this.flashOn && this.flashing.has(row));
      const c = look?.color ?? color(f.get("c"));
      // 印があるときは、印のないものを薄く
      const alpha = (look?.opacity ?? 1) * (input.selected.size && !sel ? 0.3 : 1);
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

  /** 背景地図を変える（"" はなし）。 */
  setBase(id: string): void {
    void this.loadBase(id);
  }

  private async loadBase(id: string): Promise<void> {
    if (id === this.baseFor) return;
    this.baseFor = id;
    if (this.base) this.map.removeLayer(this.base);
    this.base = null;
    const b = ms.baseMaps().find((x) => x.id === id);
    if (!b) {
      baseProblem.value = "";
      return;
    }
    try {
      const layer = await baseLayer(b, mikage.on ? viaMikageUrl : undefined);
      if (this.baseFor !== id) return;
      layer.setZIndex(-1);
      this.base = layer;
      this.map.getLayers().insertAt(0, layer);
      baseProblem.value = "";
    } catch (e) {
      // 背景地図なしで描き、理由はパネルの下に（ダッシュボードだけ開いた人には地図の画面が見えない）
      if (this.baseFor === id) baseProblem.value = `背景地図「${b.label}」の取得に失敗: ${(e as Error).message}`;
    }
  }

  /** 地図の大きさを測り直す。 */
  updateSize(): void {
    this.map.updateSize();
  }

  dispose(): void {
    window.clearInterval(this.flashTimer);
    this.ro.disconnect();
    this.map.setTarget(undefined);
  }
}

/** 形の頂点（投げ縄に入るかを見る）。 */
function vertices(geom: Geometry): number[][] {
  const c = (geom as unknown as { getCoordinates?(): unknown }).getCoordinates?.();
  const out: number[][] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v) && typeof v[0] === "number") out.push(v as number[]);
    else if (Array.isArray(v)) for (const x of v) walk(x);
  };
  walk(c);
  return out;
}
