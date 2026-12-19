// 地図のパネル（パネルごとに小さな OpenLayers の地図）。地図の画面のレイヤーの決め方（LayerSpec）で描き、式の色・大きさ・文字を重ねる。
// 時間の帯・まとめる・記号は使わない（パネルは全体を一目で見るもの。詳しくは「SQL で開く」から地図の画面で）。
// 1 つの地図に、元の違うレイヤー（パネルの問いと、重ねたレイヤー）を描く。元ごとに「組」（key はパネル・レイヤーのパネルの id）で、
// 変わった組だけ描き直す（1 秒ごとに動く衛星の位置だけを描き直し、ほかはそのまま）。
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
import { fromLonLat, toLonLat } from "ol/proj";
import Point from "ol/geom/Point";
import { createEmpty, extend, intersects, isEmpty } from "ol/extent";
import { unByKey } from "ol/Observable";
import type { EventsKey } from "ol/events";
import { Circle as CircleStyle, Fill, Icon, Stroke, Style, Text } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import type Layer from "ol/layer/Layer";
import { build, radiusOf, type AreaShapes, type LayerData } from "../map/build";
import { obsMarkStyles } from "../map/obs-marks";
import { binPoints } from "../map/grid";
import { heatLayer } from "../map/heat";
import { OTHER, cssColor, rgb, valueScale } from "../map/colors";
import { baseLayer } from "../map/basemap";
import { baseWay } from "../map/base-way";
import type { LayerSpec } from "../map/spec";
import * as ms from "../ui/map/state";
import { symbolOf } from "../ui/map/ctl";
import { markCanvas } from "../icons/icons";
import type { Look } from "./script";
import { measureText } from "./values";
import { hasShape, type DrawKind, type Shape } from "./drawn";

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

/** 1 つの元のレイヤー（組）。 */
export interface MapInput {
  /** 組の名前（パネル・レイヤーのパネルの id）。 */
  key: string;
  specs: LayerSpec[];
  data: LayerData;
  /** 行ごとの見た目（式の style）。 */
  looks: (Look | null)[] | null;
  /** 印を付ける行（選択・強調。押して絞り込みで選んでいる行）。 */
  selected: Set<number>;
  areas: AreaShapes | null;
  /** 凡例の見出しの前に付ける題（重ねたレイヤーの題）。 */
  title?: string;
}

/** 地図で押した記録（組と行）。 */
export interface Hit {
  key: string;
  row: number;
}

interface Group {
  /** 描いたときに渡されたもの（同じなら描き直さない）。 */
  source: MapInput;
  /** 描いているもの（印を付ける行だけ select で変わる）。 */
  input: MapInput;
  layers: Layer[];
  legend: LegendGroup[];
  extent: Extent;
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
  private groups = new Map<string, Group>();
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
  /** 光らせている行（寄せたとき。組 → 行）。 */
  private flashing = new Map<string, Set<number>>();
  /** 記号の点の見た目（記号・色・大きさ・印ごと）。 */
  private iconStyles = new Map<string, Style>();
  private flashOn = false;
  private flashTimer = 0;
  private scale: ScaleLine | null = null;
  /** 測った長さ・面積（道具を変えるまで残す）。 */
  onMeasure: (text: string) => void = () => {};
  /** 入力の部品のために点を置く・範囲を描く（drawn.ts）。描いている間は押しても記録を選ばない。 */
  private drawing: DrawKind | null = null;
  private drawPoint: Draw;
  private drawPolygon: Draw;
  /** 描いた形・部品の今の形（地図の上に重ねる）。 */
  private sketch = new VectorSource();
  /** 描き終えた（経度・緯度の形）。 */
  onDrawn: (shape: Shape) => void = () => {};

  constructor(target: HTMLElement, private onPick: (hit: Hit | null, add: boolean, pixel: number[]) => void, private onHover: (text: string, x: number, y: number) => void,
    private onArea: (rows: Map<string, number[]>, add: boolean, extent: boolean) => void = () => {}, onMove: () => void = () => {}) {
    this.map = new OlMap({
      target,
      controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }),
      view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 4, maxZoom: 21 }),
    });
    this.map.on("singleclick", (e) => {
      if (this.tool || this.drawing) return;
      const ev = e.originalEvent as MouseEvent;
      this.onPick(this.hitAt(e.pixel), ev.ctrlKey || ev.metaKey || ev.shiftKey, e.pixel);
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
      source: this.measured, zIndex: 10_000,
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
    // 入力の部品の点・範囲（描いた形は部品のものになり、地図の上には sketch で出す）
    this.map.addLayer(new VectorLayer({ source: this.sketch, zIndex: 10_001, style: sketchStyle }));
    const drawStyle = new Style({ stroke: new Stroke({ color: SKETCH, width: 2, lineDash: [6, 4] }), fill: new Fill({ color: rgba(SKETCH, 0.12) }),
      image: new CircleStyle({ radius: 5, stroke: new Stroke({ color: SKETCH, width: 2 }), fill: new Fill({ color: rgba(SKETCH, 0.3) }) }) });
    this.drawPoint = new Draw({ type: "Point", stopClick: true, style: drawStyle });
    this.drawPolygon = new Draw({ type: "Polygon", stopClick: true, style: drawStyle });
    const done = (geom: Geometry) => {
      if (geom instanceof Point) {
        const [x, y] = toLonLat(geom.getCoordinates());
        this.onDrawn({ kind: "point", point: [x, y] });
      } else if (geom instanceof Polygon) {
        const outer = geom.getCoordinates()[0] ?? [];
        const ring = outer.map((c) => toLonLat(c) as [number, number]);
        if (ring.length > 1) ring.pop();
        if (ring.length >= 3) this.onDrawn({ kind: "polygon", rings: [ring] });
      }
    };
    for (const d of [this.drawPoint, this.drawPolygon]) {
      d.on("drawend", (e) => done(e.feature.getGeometry()!));
      d.setActive(false);
      this.map.addInteraction(d);
    }
    this.map.on("moveend", () => { if (this.byExtent) this.extentRows(); });
    this.map.on("pointermove", (e) => {
      if (e.dragging) return;
      const hit = this.hitAt(e.pixel);
      (this.map.getTargetElement() as HTMLElement).style.cursor = hit && !this.drawing ? "pointer" : this.drawing ? "crosshair" : "";
      this.onHover(hit ? this.tipOf(hit) : "", e.pixel[0], e.pixel[1]);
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
    if (tool && this.drawing) {
      // 選ぶ・測る道具に替えた: この地図では描かない
      this.drawing = null;
      this.drawPoint.setActive(false);
      this.drawPolygon.setActive(false);
    }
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

  /** 入力の部品のために点を置く・範囲を描く（null でやめる）。ほかの道具は外す。 */
  setDraw(kind: DrawKind | null): void {
    if (kind === this.drawing) return;
    if (kind && this.tool) this.setTool("");
    this.drawing = kind;
    this.drawPoint.abortDrawing();
    this.drawPolygon.abortDrawing();
    this.drawPoint.setActive(kind === "point");
    this.drawPolygon.setActive(kind === "polygon");
    (this.map.getTargetElement() as HTMLElement).style.cursor = kind ? "crosshair" : this.tool ? "crosshair" : "";
  }

  /** 描いた形・部品の今の形を重ねる（drawn: 描いたばかりの形。今の形は薄く）。 */
  setSketch(shapes: { shape: Shape; drawn: boolean }[]): void {
    this.sketch.clear();
    for (const { shape, drawn } of shapes) {
      if (!hasShape(shape)) continue;
      if (shape.kind === "polygon") {
        // 1 か所ずつ（穴にしない）
        for (const r of shape.rings ?? []) {
          if (r.length < 3) continue;
          const f = new Feature(new Polygon([[...r, r[0]].map((c) => fromLonLat(c))]));
          f.set("drawn", drawn);
          this.sketch.addFeature(f);
        }
        continue;
      }
      const f = new Feature(new Point(fromLonLat(shape.point!)));
      f.set("drawn", drawn);
      this.sketch.addFeature(f);
    }
  }

  /** 描いた形へ寄せる（見えていなければ）。 */
  showSketch(): void {
    const ext = this.sketch.getExtent();
    if (!ext || isEmpty(ext)) return;
    const view = this.map.getView();
    const now = view.calculateExtent(this.map.getSize());
    if (intersects(now, ext) && !(this.sketch.getFeatures().length === 1 && (view.getZoom() ?? 0) < 5)) return;
    view.fit(ext, { padding: [40, 40, 40, 40], maxZoom: 14, duration: 250 });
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

  /** すべての組の層（描いている順）。 */
  private allLayers(): Layer[] {
    return [...this.groups.values()].flatMap((g) => g.layers);
  }

  /** 組の層の形（key は組の名前）。 */
  private *features(): Generator<[string, Feature]> {
    for (const [key, g] of this.groups) {
      for (const l of g.layers) {
        const src = (l as VectorLayer).getSource?.() as VectorSource | null | undefined;
        if (!src || typeof src.getFeatures !== "function") continue;
        for (const f of src.getFeatures()) yield [key, f as Feature];
      }
    }
  }

  /** 行の範囲へ寄せて光らせる（組 → 行。寄せる行がなければ何もしない）。 */
  zoomTo(rows: Map<string, Iterable<number>>, flash = true): boolean {
    const want = new Map([...rows].map(([k, v]) => [k, new Set(v)] as const).filter(([, v]) => v.size));
    if (!want.size) return false;
    const ext = createEmpty();
    for (const [key, f] of this.features()) {
      const w = want.get(key);
      if (!w) continue;
      const r = f.get("row");
      const rs = (f.get("rows") as number[] | undefined) ?? [];
      if ((typeof r === "number" && w.has(r)) || rs.some((x) => w.has(x))) extend(ext, f.getGeometry()!.getExtent());
    }
    if (isEmpty(ext)) return false;
    const size = this.map.getSize();
    if (size && size[0] && size[1]) this.map.getView().fit(ext, { padding: [40, 40, 40, 40], maxZoom: 15, duration: 300 });
    if (flash) this.flash(want);
    return true;
  }

  /** 少しの間、点滅させる（選んだものがどこにあるかを見せる）。 */
  private flash(rows: Map<string, Set<number>>): void {
    window.clearInterval(this.flashTimer);
    this.flashing = rows;
    let n = 0;
    this.flashTimer = window.setInterval(() => {
      this.flashOn = n % 2 === 0 && n < 6;
      for (const l of this.allLayers()) l.changed();
      if (++n > 6) {
        window.clearInterval(this.flashTimer);
        this.flashing = new Map();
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

  /** 形が条件に合う行（点・線・面・格子のマス。組 → 行）。 */
  private rowsWhere(test: (geom: Geometry) => boolean): Map<string, number[]> {
    const out = new Map<string, Set<number>>();
    for (const key of this.groups.keys()) out.set(key, new Set());
    for (const [key, f] of this.features()) {
      const geom = f.getGeometry();
      if (!geom || !test(geom)) continue;
      const set = out.get(key)!;
      const r = f.get("row");
      if (typeof r === "number") set.add(r);
      for (const x of (f.get("rows") as number[] | undefined) ?? []) set.add(x);
    }
    return new Map([...out].map(([k, v]) => [k, [...v]]));
  }

  /** 印を付ける行だけ変える（描き直さない）。 */
  select(key: string, selected: Set<number>): void {
    const g = this.groups.get(key);
    if (!g || g.input.selected === selected) return;
    g.input = { ...g.input, selected };
    for (const l of g.layers) l.changed();
  }

  /** 押したところの記録（上に描いた組から）。 */
  private hitAt(pixel: number[]): Hit | null {
    let hit: Hit | null = null;
    this.map.forEachFeatureAtPixel(pixel, (f) => {
      const key = f.get("g");
      if (typeof key !== "string") return false;
      const r = f.get("row");
      const rows = f.get("rows") as number[] | undefined;
      const row = typeof r === "number" ? r : rows?.length ? rows[0] : null;
      if (row !== null) hit = { key, row };
      return hit !== null;
    }, { hitTolerance: 4 });
    return hit;
  }

  /** 記録の行（組と行）。 */
  rowOf(hit: Hit): { columns: string[]; row: unknown[] } | null {
    const d = this.groups.get(hit.key)?.input.data;
    return d && d.rows[hit.row] ? { columns: d.columns, row: d.rows[hit.row] } : null;
  }

  private tipOf(hit: Hit): string {
    const input = this.groups.get(hit.key)?.input;
    const d = input?.data;
    if (!d) return "";
    const row = hit.row;
    const r = d.rows[row];
    if (!r) return "";
    const look = input?.looks?.[row];
    const lines = d.columns.filter((c) => !/^SHAPE$/i.test(c)).slice(0, 6).map((c) => {
      const v = r[d.columns.indexOf(c)];
      const t = v === null || v === undefined ? "" : String(v);
      return `${c}: ${t.length > 40 ? t.slice(0, 40) + "…" : t}`;
    });
    return [look?.label ?? (this.groups.size > 1 ? input?.title : ""), ...lines].filter(Boolean).join("\n");
  }

  /**
   * 描く（組ごと。前と同じ組（同じ入力）は描き直さない）。凡例を返す。
   * fitKey: 問いの目印（変われば寄せ直す: 問い・共通の条件の値）。dataKey: 全体の答えの目印（読み直すと変わる。地図を動かしていなければ
   * 寄せ直す。絞り込み・更新の間隔の計算し直しでは変えない）。
   */
  set(inputs: MapInput[], fitKey: string, dataKey: string): LegendGroup[] {
    const keys = new Set(inputs.map((x) => x.key));
    for (const [key, g] of this.groups) {
      if (keys.has(key)) continue;
      for (const l of g.layers) this.map.removeLayer(l);
      this.groups.delete(key);
    }
    const next = new Map<string, Group>();
    inputs.forEach((input, gi) => {
      const had = this.groups.get(input.key);
      const g = had && had.source === input ? had : this.draw(input, had);
      // 後の組ほど上に（組の中は決めた順）
      g.layers.forEach((l, i) => l.setZIndex(gi * 100 + i));
      next.set(input.key, g);
    });
    this.groups = next;
    const extent = createEmpty();
    for (const g of next.values()) if (!isEmpty(g.extent)) extend(extent, g.extent);
    this.dataExtent = extent;
    const key = `${fitKey}|${inputs.map((x) => x.specs.length).join(",")}`;
    if (!isEmpty(extent) && (key !== this.fitted || (dataKey !== this.fittedData && !this.moved))) {
      this.fitted = key;
      this.fittedData = dataKey;
      this.moved = false;
      this.extent = extent;
      this.fit();
    }
    this.setBase(ms.baseMap.peek());
    return [...next.values()].flatMap((g) => g.legend);
  }

  /** 1 つの組を描き直す（前の層は外す）。 */
  private draw(input: MapInput, had: Group | undefined): Group {
    for (const l of had?.layers ?? []) this.map.removeLayer(l);
    const g: Group = { source: input, input, layers: [], legend: [], extent: createEmpty() };
    const key = input.key;
    const name = (n: string) => (input.title ? (n && n !== input.title ? `${input.title}: ${n}` : input.title) : n);
    for (const spec of input.specs) {
      if (!spec.visible) continue;
      const built = build(spec, input.data, input.areas ?? undefined);
      if (!isEmpty(built.extent)) extend(g.extent, built.extent);
      let layer: Layer;
      if (spec.draw === "heat") {
        const max = built.points.reduce((m, p) => Math.max(m, Math.abs(p[3])), 1e-9);
        layer = heatLayer({ points: () => built.points.map((p) => [p[0], p[1], spec.weight ? Math.abs(p[3]) / max : 1]), radius: () => spec.radius, opacity: () => 1 }) as unknown as Layer;
        g.legend.push({ name: name(spec.name), items: [], heat: true });
      } else if (spec.draw === "grid") {
        const cells = binPoints(built.points.map((p) => [p[0], p[1], p[2], p[3]]), spec.cell, spec.cellShape, spec.weight ? spec.agg : "count");
        const scale = valueScale(cells.map((c) => c.value));
        g.legend.push({ name: name(spec.name), items: scale.legend });
        layer = new VectorLayer({
          source: new VectorSource({ features: cells.map((c) => new Feature({ geometry: new Polygon([c.ring]), rows: c.rows, value: c.value, g: key })) }),
          style: (f) => {
            const sel = this.groups.get(key)?.input.selected ?? new Set<number>();
            const any = sel.size > 0 && (f.get("rows") as number[]).some((i) => sel.has(i));
            return new Style({ fill: new Fill({ color: rgba(scale.color(f.get("value")) ?? OTHER, sel.size && !any ? 0.3 : 0.78) }), stroke: new Stroke({ color: any ? ink() : rgba(surface(), 0.8), width: any ? 2.5 : 0.6 }) });
          },
        });
      } else {
        for (const f of built.features) f.set("g", key, true);
        layer = new VectorLayer({ source: new VectorSource({ features: built.features }), style: this.featureStyle(key, spec, built.scale.color, built.sizeRange), renderBuffer: 40, declutter: spec.draw === "obs" });
        g.legend.push({ name: name(spec.name), items: built.scale.legend });
      }
      layer.setOpacity(spec.opacity);
      g.layers.push(layer);
      this.map.addLayer(layer);
    }
    return g;
  }

  private fit(): void {
    const size = this.map.getSize();
    this.fitLater = !size || size[0] === 0 || size[1] === 0;
    if (this.fitLater || isEmpty(this.extent)) return;
    this.map.getView().fit(this.extent, { padding: [24, 24, 24, 24], maxZoom: 15 });
  }

  private featureStyle(key: string, spec: LayerSpec, color: (v: unknown) => string, sizeRange: [number, number] | null) {
    return (f: FeatureLike, resolution: number): Style | Style[] => {
      const input = this.groups.get(key)?.input;
      if (!input) return [];
      const row = f.get("row") as number;
      const look = input.looks?.[row] ?? null;
      const sel = input.selected.has(row) || (this.flashOn && Boolean(this.flashing.get(key)?.has(row)));
      const c = look?.color ?? color(f.get("c"));
      // 印があるときは、印のないものを薄く
      const alpha = (look?.opacity ?? 1) * (input.selected.size && !sel ? 0.3 : 1);
      // 観測記録の印（MIKAGE と同じ形）
      if (spec.draw === "obs") return obsMarkStyles(f, c, sel, alpha, ink(), resolution);
      const type = f.getGeometry()!.getType();
      const text = look?.label ? new Text({ text: look.label, font: "11px system-ui, sans-serif", offsetY: -14, fill: new Fill({ color: ink() }), stroke: new Stroke({ color: surface(), width: 3 }) }) : undefined;
      if (type === "Point" || type === "MultiPoint") {
        const r = f.get("vertex") ? 2.5 : look?.size ?? radiusOf(f.get("s"), sizeRange);
        // 点の記号（形・絵・画像。値ごとの記号があればそれ）
        const v = f.get("c");
        const icon = spec.draw === "point" && (spec.icon || spec.icons) ? symbolOf(spec, v === null || v === undefined || v === "" ? null : String(v)) : undefined;
        if (icon) {
          const size = Math.max(r, icon.glyph || icon.image ? 8 : r) + (sel ? 2 : 0);
          const fill = rgba(c, alpha);
          const id = `${JSON.stringify(icon)}|${fill}|${size}|${sel}`;
          let mark = this.iconStyles.get(id);
          if (!mark) {
            if (this.iconStyles.size > 500) this.iconStyles.clear();
            mark = new Style({ image: new Icon({ img: markCanvas(icon, size, { fill, edge: surface(), ring: sel ? ink() : undefined, ringWidth: 2.5 }, 2), scale: 0.5 }), zIndex: sel ? 10 : 1 });
            this.iconStyles.set(id, mark);
          }
          return text ? [mark, new Style({ text })] : mark;
        }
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
      const layer = await baseLayer(b, await baseWay(b));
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

/** 描いた形の色（MIKAGE の「関心地域・地点」の既定の色）。 */
const SKETCH = "#f97316";
/** 描いた形（濃い）と部品の今の形（薄い点線）。 */
function sketchStyle(f: FeatureLike): Style {
  const drawn = Boolean(f.get("drawn"));
  const c = drawn ? SKETCH : "#64748b";
  return new Style({
    stroke: new Stroke({ color: c, width: drawn ? 2.5 : 1.5, lineDash: drawn ? undefined : [4, 4] }),
    fill: new Fill({ color: rgba(c, drawn ? 0.15 : 0.06) }),
    image: new CircleStyle({ radius: drawn ? 6 : 5, stroke: new Stroke({ color: c, width: 2 }), fill: new Fill({ color: rgba(c, drawn ? 0.45 : 0.15) }) }),
  });
}
