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
import DoubleClickZoom from "ol/interaction/DoubleClickZoom";
import Modify from "ol/interaction/Modify";
import Collection from "ol/Collection";
import MultiPoint from "ol/geom/MultiPoint";
import { altKeyOnly, doubleClick, singleClick } from "ol/events/condition";
import type { Geometry } from "ol/geom";
import type { Extent } from "ol/extent";
import { fromLonLat, toLonLat, transformExtent } from "ol/proj";
import Point from "ol/geom/Point";
import { createEmpty, extend, intersects, isEmpty } from "ol/extent";
import { unByKey } from "ol/Observable";
import type { EventsKey } from "ol/events";
import { Circle as CircleStyle, Fill, Icon, Stroke, Style, Text } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import type Layer from "ol/layer/Layer";
import { build, radiusOf, type AreaShapes, type Built, type LayerData } from "../map/build";
import { LABEL_RESOLUTION, obsMarkStyles } from "../map/obs-marks";
import { stillLayer, topmost } from "../map/still";
import { cellText, labelLayer, labelText } from "../map/labels";
import { GlMarks } from "../map/gl-marks";
import { drawWay, useGl } from "../map/gpu";
import { quicklookStyles } from "../map/quicklook";
import { type QuickSource, quicklookSource } from "./quicklook";
import { mapExtent } from "./view-layers";
import { binPoints } from "../map/grid";
import { heatLayer } from "../map/heat";
import { textScale as readScale } from "../core/look";
import { OTHER, colorsFrom, cssColor, rgb, valueScale } from "../map/colors";
import { sharedBase } from "../map/basemap";
import { baseWay } from "../map/base-way";
import { type LonLatBox, WORLD, copiesOf, lonLatBox, lonLatRings, nearTo, worldOf } from "../map/world";
import type { LayerSpec } from "../map/spec";
import * as ms from "../ui/map/state";
import { symbolOf } from "../ui/map/ctl";
import { markCanvas } from "../icons/icons";
import type { Look } from "./script";
import { measureText } from "./values";
import { hasShape, partsOf, type DrawAsk, type DrawKind, type Shape } from "./drawn";

// 画面の色（1 回の描画の間は読み直さない。記録ごとに読むと重い）。パネルごとに色を変えられるので、描く地図の要素から読む
let theme: { surface: string; ink: string } | null = null;
function colors(): { surface: string; ink: string } {
  if (!theme) {
    theme = { surface: cssColor("--surface") || "#ffffff", ink: cssColor("--foreground") || "#1d2433" };
    queueMicrotask(() => { theme = null; });
  }
  return theme;
}
/** これから描く地図の色を読む。 */
function colorsOf(el: Element): void {
  theme = null;
  colorsFrom(el, colors);
}
const surface = () => colors().surface;
const ink = () => colors().ink;

/** パネルの文字の倍率（CSS の変数 --fs。なければ 1。色と同じく、1 回の描画の間は読み直さない）。 */
const scales = new Map<HTMLElement, number>();
function textScale(el: HTMLElement | null | undefined): number {
  if (!el) return 1;
  let v = scales.get(el);
  if (v === undefined) {
    v = readScale(el);
    if (!scales.size) queueMicrotask(() => scales.clear());
    scales.set(el, v);
  }
  return v;
}

let probe: CanvasRenderingContext2D | null = null;
const rgbaKept = new Map<string, string>();
/** CSS の色 → rgba(…)（不透明度を掛ける）。 */
function rgba(color: string, alpha: number): string {
  const key = `${color}|${alpha}`;
  let out = rgbaKept.get(key);
  if (out === undefined) {
    if (rgbaKept.size > 2000) rgbaKept.clear();
    rgbaKept.set(key, (out = rgbaOf(color, alpha)));
  }
  return out;
}
function rgbaOf(color: string, alpha: number): string {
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

/** 測る線・面。 */
const measureStyle = (image: CircleStyle) => new Style({ stroke: new Stroke({ color: ink(), width: 2, lineDash: [6, 4] }), fill: new Fill({ color: rgba(ink(), 0.08) }), image });

type LookOf = (f: FeatureLike, resolution: number) => Style | Style[];
/** ラベルの層の重なりの始まり（印の層より上）。 */
const LABELS_Z = 5000;
/** この件数から、GPU のある PC では WebGL で描く（少なければ Canvas で足りる）。 */
const GL_FROM = 1000;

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
  /** false: 地図をこれに寄せない（表示の部品が地図の表示範囲から作ったもの）。 */
  fit?: boolean;
  /** 凡例の項目（色・文字。表示の部品が見た目で塗るもの: 雲量の段）。なければ層の色分けから。 */
  legend?: [string, string][];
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

/** 地図の見ている所（パネルを作り直したときに引き継ぐ）。 */
export interface MapSeat {
  center: number[];
  resolution: number;
  fitted: string;
  fittedData: string;
  moved: boolean;
}

export class PanelMap {
  private map: OlMap;
  private groups = new Map<string, Group>();
  private base: { layer: BaseLayer; drop: () => void } | null = null;
  private baseFor = "";
  /** 外した層の後片付け（次のコマを描いてから）。 */
  private doomed: (() => void)[] = [];
  /** 寄せた問い・答え（同じなら寄せ直さない）。 */
  private fitted = "";
  private fittedData = "";
  /** 寄せてから、人が地図を動かした（読み直しても寄せ直さない）。 */
  private moved = false;
  /** 大きさが 0 の間に寄せようとした（見えたら寄せる）。 */
  private fitLater = false;
  private extent = createEmpty();
  private ro: ResizeObserver;
  private offWay: () => void;

  private tool: MapTool = "";
  private box: DragBox;
  private lasso: Draw;
  private circle: Draw;
  private measure: { length: Draw; area: Draw };
  /** 測った線・面（wrapX: false … くり返しの世界で測っても、測った所に残す）。 */
  private measured = new VectorSource({ wrapX: false });
  private byExtent = false;
  /** 今の答えの範囲（全体に戻す）。 */
  private dataExtent = createEmpty();
  /** 光らせている行（寄せたとき。組 → 行）。 */
  private flashing = new Map<string, Set<number>>();
  /** 使い回す見た目（形・記号・色・大きさ・印ごと）。 */
  private styles = new Map<string, Style>();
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
  private sketchLayer: VectorLayer<VectorSource>;
  /** 描き終えた（経度・緯度の形）。 */
  onDrawn: (shape: Shape) => void = () => {};
  /** 部品の範囲を地図で直している（vertices: 頂点を動かす。remove: 押した部分を外す）。 */
  private editing: { owner: string; how: "vertices" | "remove" } | null = null;
  private modify: Modify;
  /** 頂点を直している部品の部分（Modify が動かす）。 */
  private editFeatures = new Collection<Feature<Geometry>>();
  /** 頂点を直した（経度・緯度の形: 部品の範囲すべて）。 */
  onEdited: (shape: Shape) => void = () => {};
  /** 表示範囲で絞り込む地図の、見えている範囲（mapExtent と同じ形）。 */
  onExtent: (box: [number, number, number, number]) => void = () => {};
  /** 部分を消すで押した部分（partsOf の順の番号）。 */
  onPart: (index: number) => void = () => {};

  constructor(target: HTMLElement, private onPick: (hit: Hit | null, add: boolean, pixel: number[]) => void, private onHover: (text: string, x: number, y: number) => void,
    private onArea: (rows: Map<string, number[]>, add: boolean) => void = () => {}, onMove: () => void = () => {}) {
    this.map = new OlMap({
      target,
      controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }),
      // 横に長いパネルでも世界の全体（衛星の軌跡など）が入る縮尺まで引ける
      view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 4, maxZoom: 21, showFullExtent: true }),
    });
    this.map.on("precompose", () => colorsOf(target));
    this.map.on("singleclick", (e) => {
      if (this.editing?.how === "remove") {
        const part = this.partAt(e.pixel);
        if (part !== null) this.onPart(part);
        return;
      }
      if (this.tool || this.drawing || this.editing) return;
      const ev = e.originalEvent as MouseEvent;
      this.onPick(this.hitAt(e.pixel), ev.ctrlKey || ev.metaKey || ev.shiftKey, e.pixel);
    });
    this.map.on("movestart", () => onMove());
    // 四角・投げ縄で囲んで選ぶ（道具を選んでいる間は地図を動かさない）
    let add = false;
    const keep = (e: { originalEvent: Event }) => { const ev = e.originalEvent as MouseEvent; add = ev.ctrlKey || ev.metaKey || ev.shiftKey; return true; };
    this.box = new DragBox({ condition: keep, className: "ol-dragbox panelBox" });
    this.box.on("boxend", () => {
      const boxes = copiesOf(this.box.getGeometry());
      this.onArea(this.rowsWhere((geom) => boxes.some((g) => geom.intersectsExtent(g.getExtent()) && (geom.getType() !== "Point" || g.intersectsCoordinate((geom as unknown as { getCoordinates(): number[] }).getCoordinates())))), add);
    });
    this.lasso = new Draw({ type: "Polygon", freehand: true, freehandCondition: () => true, condition: keep, stopClick: true });
    this.lasso.on("drawend", (e) => {
      this.onArea(this.rowsWhere(inside(copiesOf(e.feature.getGeometry() as Polygon))), add);
    });
    // 円で囲んで選ぶ（中心から半径の中の点。線・面は頂点が 1 つでも入れば）
    this.circle = new Draw({ type: "Circle", freehand: true, freehandCondition: () => true, condition: keep, stopClick: true });
    this.circle.on("drawend", (e) => {
      this.onArea(this.rowsWhere(inside(copiesOf(e.feature.getGeometry() as CircleGeom))), add);
    });
    // 測る（球面の長さ・面積。描いた線は次に描くか道具を変えるまで残す）
    const measured = new VectorLayer({
      source: this.measured, zIndex: 10_000,
      style: () => measureStyle(new CircleStyle({ radius: 3, fill: new Fill({ color: ink() }) })),
    });
    this.map.addLayer(measured);
    const measureDraw = (type: "LineString" | "Polygon") => {
      const d = new Draw({ type, stopClick: true, style: () => measureStyle(new CircleStyle({ radius: 4, stroke: new Stroke({ color: ink(), width: 1.5 }) })) });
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
    this.sketchLayer = new VectorLayer({ source: this.sketch, zIndex: 10_001, style: sketchStyle });
    this.map.addLayer(this.sketchLayer);
    const drawStyle = new Style({ stroke: new Stroke({ color: SKETCH, width: 2, lineDash: [6, 4] }), fill: new Fill({ color: rgba(SKETCH, 0.12) }),
      image: new CircleStyle({ radius: 5, stroke: new Stroke({ color: SKETCH, width: 2 }), fill: new Fill({ color: rgba(SKETCH, 0.3) }) }) });
    this.drawPoint = new Draw({ type: "Point", stopClick: true, style: drawStyle });
    this.drawPolygon = new Draw({ type: "Polygon", stopClick: true, style: drawStyle });
    const done = (geom: Geometry) => {
      if (geom instanceof Point) {
        const [x, y] = toLonLat(geom.getCoordinates());
        this.onDrawn({ kind: "point", point: [x, y] });
      } else if (geom instanceof Polygon) {
        const rings = lonLatRings(geom.getCoordinates()[0] ?? []).filter((r) => r.length >= 3);
        if (rings.length) this.onDrawn({ kind: "polygon", rings });
      }
    };
    for (const d of [this.drawPoint, this.drawPolygon]) {
      d.on("drawend", (e) => done(e.feature.getGeometry()!));
      d.setActive(false);
      this.map.addInteraction(d);
    }
    // 頂点を直す: 頂点をドラッグで動かす・辺をドラッグで頂点を足す・ダブルクリック（Alt＋クリック）で頂点を消す
    this.modify = new Modify({
      features: this.editFeatures, pixelTolerance: 12,
      deleteCondition: (e) => doubleClick(e) || (altKeyOnly(e) && singleClick(e)),
      style: new Style({ image: new CircleStyle({ radius: 7, stroke: new Stroke({ color: SKETCH, width: 2 }), fill: new Fill({ color: "#ffffff" }) }) }),
    });
    this.modify.on("modifyend", () => {
      const ed = this.editing;
      if (ed?.how !== "vertices") return;
      const rings: [number, number][][] = [];
      for (const f of this.editFeatures.getArray()) {
        const g = f.getGeometry();
        if (!(g instanceof Polygon)) continue;
        for (const ring of g.getCoordinates()) rings.push(...lonLatRings(ring).filter((r) => r.length >= 3));
      }
      if (rings.length) this.onEdited({ kind: "polygon", rings });
    });
    this.modify.setActive(false);
    this.map.addInteraction(this.modify);
    this.map.on("postrender", () => this.sweep());
    this.map.on("moveend", () => {
      if (this.editing?.how === "vertices") this.toHomeWorld();
      this.tellExtent();
    });
    this.map.on("pointermove", (e) => {
      if (e.dragging) return;
      const hit = this.hitAt(e.pixel);
      const el = this.map.getTargetElement() as HTMLElement;
      if (this.editing) {
        // 部分を消す: 消せる部分の上で指の形。頂点を直す: Modify の印に任せる
        el.style.cursor = this.editing.how === "remove" && this.partAt(e.pixel) !== null ? "pointer" : "";
        this.onHover("", 0, 0);
        return;
      }
      el.style.cursor = hit && !this.drawing ? "pointer" : this.drawing ? "crosshair" : "";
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
      // 何も描いていない地図は動かすまで moveend が来ないことがある: 大きさが決まったら表示範囲を知らせる
      this.tellExtent();
    });
    this.ro.observe(target);
    let first = true;
    this.offWay = drawWay.subscribe(() => {
      if (!first) this.redraw();
      first = false;
    });
  }

  /** 道具を選ぶ（"" で地図を動かす。測るときは地図も動かせる）。 */
  setTool(tool: MapTool): void {
    if (tool && (this.drawing || this.editing)) {
      // 選ぶ・測る道具に替えた: この地図では描かない・直さない
      this.drawing = null;
      this.drawPoint.setActive(false);
      this.drawPolygon.setActive(false);
      this.setEditing(null);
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

  /**
   * 入力の部品の頼み（drawn.ts の DrawAsk。null でやめる）: new・add は点を置く・範囲を描く、vertices は部品の範囲の頂点を
   * 直す、remove は押した部分を外す。ほかの道具は外す。
   */
  setDraw(ask: Pick<DrawAsk, "owner" | "kind" | "how"> | null): void {
    const draw = ask && (ask.how === "new" || ask.how === "add") ? ask.kind : null;
    const edit = ask && (ask.how === "vertices" || ask.how === "remove") ? { owner: ask.owner, how: ask.how } : null;
    if ((draw || edit) && this.tool) this.setTool("");
    if (draw !== this.drawing) {
      this.drawing = draw;
      this.drawPoint.abortDrawing();
      this.drawPolygon.abortDrawing();
      this.drawPoint.setActive(draw === "point");
      this.drawPolygon.setActive(draw === "polygon");
    }
    this.setEditing(edit);
    (this.map.getTargetElement() as HTMLElement).style.cursor = draw || this.tool ? "crosshair" : "";
  }

  /** 範囲を直すのを始める・やめる（頂点を直す間はダブルクリックで寄らない: 頂点を消す）。 */
  private setEditing(edit: { owner: string; how: "vertices" | "remove" } | null): void {
    const had = this.editing;
    if (had?.owner === edit?.owner && had?.how === edit?.how) return;
    this.editing = edit;
    this.modify.setActive(edit?.how === "vertices");
    if (edit?.how === "vertices") this.toHomeWorld();
    for (const i of this.map.getInteractions().getArray()) if (i instanceof DoubleClickZoom) i.setActive(edit?.how !== "vertices");
    this.markEditing();
  }

  /** 今見ている世界の x（寄せる先を決める）。 */
  private centerX(): number {
    return this.map.getView().getCenter()?.[0] ?? 0;
  }

  /** くり返しの世界を見ていたら、同じ場所の真ん中の世界へ（見た目は同じ。頂点は真ん中の世界でしかつかめない）。 */
  private toHomeWorld(): void {
    const view = this.map.getView();
    const c = view.getCenter();
    if (c && worldOf(c[0])) view.setCenter([c[0] - worldOf(c[0]) * WORLD, c[1]]);
  }

  /** 直している部品の部分に印（頂点の点・押せる部分）を付け、Modify に渡す。 */
  private markEditing(): void {
    const ed = this.editing;
    this.editFeatures.clear();
    for (const f of this.sketch.getFeatures()) {
      const mine = Boolean(ed && f.get("owner") === ed.owner && f.get("drawn") && f.getGeometry() instanceof Polygon);
      f.set("editing", mine ? ed!.how : "", true);
      if (mine && ed!.how === "vertices") this.editFeatures.push(f);
    }
    this.sketch.changed();
  }

  /** 部分を消すで押した部分の番号（直している部品の部分の上でなければ null）。 */
  private partAt(pixel: number[]): number | null {
    const ed = this.editing;
    if (!ed) return null;
    let found: number | null = null;
    this.map.forEachFeatureAtPixel(pixel, (f) => {
      if (f.get("owner") === ed.owner && f.get("drawn") && typeof f.get("part") === "number") {
        found = f.get("part") as number;
        return true;
      }
      return false;
    }, { layerFilter: (l) => l === this.sketchLayer, hitTolerance: 2 });
    return found;
  }

  /**
   * 描いた形・部品の今の形を重ねる（drawn: 描いたばかりの形。今の形は薄く）。範囲は部分ごと（外の輪と穴: MIKAGE と同じ
   * 入れ子の決め方）に 1 つの形（part: partsOf の順の番号。部分を消すで押した部分を知る）。
   */
  setSketch(shapes: { owner?: string; shape: Shape; drawn: boolean }[]): void {
    this.sketch.clear();
    for (const { owner, shape, drawn } of shapes) {
      if (!hasShape(shape)) continue;
      if (shape.kind === "polygon") {
        partsOf(shape.rings ?? []).forEach((part, i) => {
          const f = new Feature(new Polygon(part.map((r) => [...r, r[0]].map((c) => fromLonLat(c)))));
          f.setProperties({ drawn, owner: owner ?? "", part: i });
          this.sketch.addFeature(f);
        });
        continue;
      }
      const f = new Feature(new Point(fromLonLat(shape.point!)));
      f.setProperties({ drawn, owner: owner ?? "" });
      this.sketch.addFeature(f);
    }
    this.markEditing();
  }

  /** 描いた形へ寄せる（見えていなければ）。 */
  showSketch(): void {
    const drawn = this.sketch.getExtent();
    if (!drawn || isEmpty(drawn)) return;
    const ext = nearTo(drawn, this.centerX());
    const view = this.map.getView();
    const now = view.calculateExtent(this.map.getSize());
    if (intersects(now, ext) && !(this.sketch.getFeatures().length === 1 && (view.getZoom() ?? 0) < 5)) return;
    view.fit(ext, { padding: [40, 40, 40, 40], maxZoom: 14, duration: 250 });
  }

  /** 縮尺を出す・消す。 */
  setScale(on: boolean): void {
    if (on && !this.scale) {
      this.scale = new ScaleLine({ units: "metric" });
      this.map.addControl(this.scale);
    } else if (!on && this.scale) {
      this.map.removeControl(this.scale);
      this.scale = null;
    }
  }

  /** 経緯度の範囲 [西, 南, 東, 北] へ寄せる（MIKAGE と連動: QGIS の地図の範囲）。動かしたことにして、読み直しでは戻さない。 */
  fitLonLat(box: [number, number, number, number]): void {
    const view = this.map.getView();
    const ext = transformExtent(box, "EPSG:4326", view.getProjection());
    if (!ext.every(Number.isFinite) || isEmpty(ext)) return;
    this.moved = true;
    const size = this.map.getSize();
    if (size && size[0] && size[1]) view.fit(nearTo(ext, this.centerX()), { duration: 250 });
  }

  /** 今見ている所。まだ寄せていなければ null。 */
  seat(): MapSeat | null {
    const view = this.map.getView();
    const center = view.getCenter();
    const resolution = view.getResolution();
    if (!center || !resolution || this.fitLater || !(this.fitted || this.moved)) return null;
    return { center, resolution, fitted: this.fitted, fittedData: this.fittedData, moved: this.moved };
  }

  /** 前の地図が見ていた所から始める（同じ問い・答えなら寄せ直さない）。 */
  resume(seat: MapSeat): void {
    this.fitted = seat.fitted;
    this.fittedData = seat.fittedData;
    this.moved = seat.moved;
    this.map.getView().setCenter(seat.center);
    this.map.getView().setResolution(seat.resolution);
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
        // WebGL の層の形は、上に重ねる名札の層にもある
        if (l.get("named")) continue;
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
    if (size && size[0] && size[1]) this.map.getView().fit(nearTo(ext, this.centerX()), { padding: [40, 40, 40, 40], maxZoom: 15, duration: 300 });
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

  /** 表示範囲を表示の部品へ（view-layers の mapExtent。日付変更線をまたぐと東が 180 を超える: map/world.ts の LonLatBox）。 */
  private tellExtent(): void {
    const size = this.map.getSize();
    if (!size || !size[0] || !size[1]) return;
    const view = this.map.getView();
    if (!view.isDef()) return;
    const next = lonLatBox(view.calculateExtent(size)).map((x) => Math.round(x * 1e5) / 1e5) as LonLatBox;
    if (!next.every(Number.isFinite) || next[0] >= next[2] || next[1] >= next[3]) return;
    if (this.byExtent) this.onExtent(next);
    const had = mapExtent.peek();
    if (!had || had.some((v, i) => v !== next[i])) mapExtent.value = next;
  }

  /** 表示範囲で絞り込む地図にする・やめる（見えている範囲を、今と、動かすたびに onExtent で知らせる）。 */
  setExtentFilter(on: boolean): void {
    this.byExtent = on;
    if (on) this.tellExtent();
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
    let z = -1;
    const take = (f: FeatureLike, layer: Layer): boolean => {
      const key = f.get("g");
      if (typeof key !== "string") return false;
      const r = f.get("row");
      const rows = f.get("rows") as number[] | undefined;
      const row = typeof r === "number" ? r : rows?.length ? rows[0] : null;
      if (row === null) return false;
      hit = { key, row };
      z = layer.getZIndex() ?? 0;
      return true;
    };
    // 記録の層だけ調べる（背景地図のベクトルタイルまで調べると、マウスを動かすだけで重い）
    // （ラベルの文字は押せない。下の印・面を押したことになる）
    const mine = new Set<Layer>(this.allLayers().filter((l) => !l.get("label")));
    this.map.forEachFeatureAtPixel(pixel, (f, layer) => take(f, layer), { hitTolerance: 4, layerFilter: (l) => mine.has(l) });
    // WebGL の層は自分で調べる（上にある層が勝つ）
    const at = this.map.getCoordinateFromPixel(pixel) as number[] | null;
    const resolution = this.map.getView().getResolution();
    for (const l of mine) {
      if (!(l instanceof GlMarks) || !at || !resolution || (l.getZIndex() ?? 0) < z) continue;
      const f = l.hit(at, resolution, 4);
      if (f) take(f, l);
    }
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
      this.dropLayers(g);
      this.groups.delete(key);
    }
    const next = new Map<string, Group>();
    inputs.forEach((input, gi) => {
      const had = this.groups.get(input.key);
      const g = had && had.source === input ? had : this.drawHere(input, had);
      // 後の組ほど上に（組の中は決めた順）
      stack(g, gi);
      next.set(input.key, g);
    });
    this.groups = next;
    const extent = createEmpty();
    for (const g of next.values()) if (g.input.fit !== false && !isEmpty(g.extent)) extend(extent, g.extent);
    this.dataExtent = extent;
    const key = `${fitKey}|${inputs.filter((x) => x.fit !== false).map((x) => x.specs.length).join(",")}`;
    if (!isEmpty(extent) && (key !== this.fitted || (dataKey !== this.fittedData && !this.moved))) {
      this.fitted = key;
      this.fittedData = dataKey;
      this.moved = false;
      this.extent = extent;
      this.fit();
    }
    return [...next.values()].flatMap((g) => g.legend);
  }

  /** 1 つの組を、この地図のいるパネルの色で描き直す。 */
  private drawHere(input: MapInput, had: Group | undefined): Group {
    const el = this.map.getTargetElement() ?? document.documentElement;
    colorsOf(el);
    return colorsFrom(el, () => this.draw(input, had));
  }

  /** 1 つの組を描き直す（前の層は外す）。 */
  private draw(input: MapInput, had: Group | undefined): Group {
    if (had) this.dropLayers(had);
    const g: Group = { source: input, input, layers: [], legend: [], extent: createEmpty() };
    const key = input.key;
    const name = (n: string) => (input.title ? (n && n !== input.title ? `${input.title}: ${n}` : input.title) : n);
    for (const spec of input.specs) {
      if (!spec.visible) continue;
      const built = build(spec, input.data, input.areas ?? undefined);
      if (!isEmpty(built.extent)) extend(g.extent, built.extent);
      const add = (l: Layer) => {
        l.setOpacity(spec.opacity);
        g.layers.push(l);
        this.map.addLayer(l);
      };
      let layer: Layer;
      let tags: Layer | null = null;
      if (spec.draw === "heat") {
        const max = built.points.reduce((m, p) => Math.max(m, Math.abs(p[3])), 1e-9);
        layer = heatLayer({ points: () => built.points.map((p) => [p[0], p[1], spec.weight ? Math.abs(p[3]) / max : 1]), radius: () => spec.radius, opacity: () => 1 }) as unknown as Layer;
        g.legend.push({ name: name(spec.name), items: [], heat: true });
      } else if (spec.draw === "grid") {
        const cells = binPoints(built.points.map((p) => [p[0], p[1], p[2], p[3]]), spec.cell, spec.cellShape, spec.weight ? spec.agg : "count");
        const scale = valueScale(cells.map((c) => c.value));
        g.legend.push({ name: name(spec.name), items: scale.legend });
        const shapes = cells.map((c) => new Feature({ geometry: new Polygon([c.ring]), rows: c.rows, value: c.value, g: key }));
        layer = stillLayer(shapes, (f) => {
          const sel = this.groups.get(key)?.input.selected ?? new Set<number>();
          const any = sel.size > 0 && (f.get("rows") as number[]).some((i) => sel.has(i));
          const fill = rgba(scale.color(f.get("value")) ?? OTHER, sel.size && !any ? 0.3 : 0.78);
          return this.kept(`cell|${fill}|${any}`, () => new Style({ fill: new Fill({ color: fill }), stroke: new Stroke({ color: any ? ink() : rgba(surface(), 0.8), width: any ? 2.5 : 0.6 }) }));
        });
        tags = this.labels(key, spec, shapes, input, null);
      } else {
        built.features.forEach((f, i) => {
          f.set("g", key, true);
          f.set("i", i, true);
        });
        // 画像のクイックルック: サムネイルは MIKAGE から（読めたら描き直す）
        let quick: QuickSource | null = null;
        // 名札（見た目の label）は重なるものを間引く（印は間引かない: declutterMode "none"）。ラベルを決めた層では labels の層に出す
        const labels = !spec.label && Boolean(input.looks?.some((l) => l?.label));
        const style = this.featureStyle(key, spec, built.scale.color, built.sizeRange, () => quick, stackedPoints(spec, built.features, input.looks));
        // GPU のある PC で記録が多ければ、点と印は WebGL で。「不可」の印と名札は Canvas で上に重ねる
        const over = this.addGl(key, spec, built, labels, style, add);
        layer = stillLayer(over.rest, over.style, spec.draw === "obs" || labels);
        if (spec.draw === "quicklook") quick = quicklookSource(input.data, () => layer.changed());
        g.legend.push({ name: name(spec.name), items: input.legend ?? (quick?.note ? [...built.scale.legend, ["transparent", quick.note]] : built.scale.legend) });
        tags = this.labels(key, spec, built.features, input, built.sizeRange);
      }
      add(layer);
      if (tags) {
        // 印の不透明度はラベルに掛けない（薄い面でも文字は読める）
        g.layers.push(tags);
        this.map.addLayer(tags);
      }
    }
    return g;
  }

  /** ラベルの層（決めていなければ null）。式の見た目の label があればその文字。 */
  private labels(key: string, spec: LayerSpec, features: Feature[], input: MapInput, sizeRange: [number, number] | null): Layer | null {
    const label = spec.label;
    if (!label?.text.trim()) return null;
    const { columns, rows } = input.data;
    const picked = (f: FeatureLike, set: Set<number> | undefined) => Boolean(set?.size) && ((f.get("rows") as number[] | undefined) ?? [f.get("row") as number]).some((i) => set!.has(i));
    const layer = labelLayer({
      spec: label, draw: spec.draw, features,
      text: (f) => {
        if (spec.draw === "grid") return cellText(label.text, f.get("value") as number);
        const row = f.get("row") as number;
        return input.looks?.[row]?.label ?? labelText(label.text, columns, rows[row]);
      },
      look: (f) => {
        const selected = this.groups.get(key)?.input.selected;
        const sel = picked(f, selected) || (this.flashOn && picked(f, this.flashing.get(key)));
        return { sel, dim: Boolean(selected?.size) && !sel };
      },
      radius: (f) => {
        if (spec.draw === "obs") return 8;
        const r = f.get("vertex") ? 2.5 : input.looks?.[f.get("row") as number]?.size ?? radiusOf(f.get("s"), sizeRange);
        return spec.draw === "point" && (spec.icon || spec.icons) ? Math.max(r, 8) : r;
      },
      scale: () => textScale(this.map.getTargetElement()),
    });
    // 記録の形は印の層にある（範囲・行き先を探すときに 2 度数えない）
    layer?.set("named", true);
    layer?.set("label", true);
    return layer;
  }

  /** WebGL で描けるものを WebGL の層に入れ、残り（上に重ねて Canvas で描く形と見た目）を返す。 */
  private addGl(key: string, spec: LayerSpec, built: Built, labels: boolean, style: LookOf, add: (l: Layer) => void): { rest: Feature[]; style: LookOf } {
    const all = built.features;
    const marks = spec.draw === "obs" || (spec.draw === "point" && !spec.icon && !spec.icons);
    if (!marks || all.length < GL_FROM || !useGl()) return { rest: all, style };
    const can = (f: Feature) => f.getGeometry() instanceof Point && (f.get("obs") as { state: string } | undefined)?.state !== "不可";
    const mine = all.filter(can);
    const layer = GlMarks.make({
      features: mine,
      look: (f) => {
        const input = this.groups.get(key)?.input;
        const row = f.get("row") as number;
        const look = input?.looks?.[row] ?? null;
        const sel = Boolean(input?.selected.has(row)) || (this.flashOn && Boolean(this.flashing.get(key)?.has(row)));
        const alpha = (look?.opacity ?? 1) * (input?.selected.size && !sel ? 0.3 : 1);
        return { color: rgba(look?.color ?? built.scale.color(f.get("c")), alpha), sel, radius: look?.size ?? radiusOf(f.get("s"), built.sizeRange) };
      },
      ink: () => rgba(ink(), 1), surface: () => rgba(surface(), 1),
      onLost: () => this.redraw(),
    });
    if (!layer) return { rest: all, style };
    add(layer);
    const drawn = new Set<FeatureLike>(mine);
    if ((spec.draw !== "obs" || spec.label) && !labels) return { rest: all.filter((f) => !drawn.has(f)), style };
    // 名札は 1 つの層にまとめる（重なりの間引きは層ごとなので）。WebGL で描いた記録は名札だけ
    layer.set("named", true);
    return {
      rest: all,
      style: (f, resolution) => {
        if (!drawn.has(f)) return style(f, resolution);
        const input = this.groups.get(key)?.input;
        // 観測記録の名札は、寄ったときと選んだものだけ
        if (spec.draw === "obs" && resolution > LABEL_RESOLUTION && !input?.selected.has(f.get("row") as number)) return [];
        const s = style(f, resolution);
        return (Array.isArray(s) ? s : [s]).filter((x) => x.getText());
      },
    };
  }

  /** すべて描き直す（描き方が変わった: WebGL が途切れた・好みを変えた）。 */
  private redraw(): void {
    let gi = 0;
    for (const [key, g] of this.groups) {
      const next = this.drawHere(g.source, g);
      next.input = g.input;
      stack(next, gi);
      this.groups.set(key, next);
      gi++;
    }
  }

  private dropLayers(g: Group): void {
    for (const l of g.layers) {
      this.map.removeLayer(l);
      // WebGL は持てる数に限りがあるので、作り直す層のためにすぐ返す
      if (l instanceof GlMarks) l.release();
      this.doomed.push(() => l.dispose());
    }
  }

  /**
   * 外した層を捨てる。OpenLayers は次のコマを描くまで前のコマの層を調べる（マウスを動かした・文字の形を読めた）ので、
   * 外してすぐ捨てると、空の層を調べてエラーになる。
   */
  private sweep(): void {
    for (const drop of this.doomed.splice(0)) drop();
  }

  private fit(): void {
    const size = this.map.getSize();
    this.fitLater = !size || size[0] === 0 || size[1] === 0;
    if (this.fitLater || isEmpty(this.extent)) return;
    // 上は道具のボタンの下に印が隠れないように空ける（低いパネルは空けると印が集まりすぎるので空けない）
    this.map.getView().fit(nearTo(this.extent, this.centerX()), { padding: [size![1] >= 200 ? 46 : 24, 24, 24, 24], maxZoom: 15 });
  }

  /** 同じ見た目の Style を使い回す（id は見た目を決めるものすべて。画面の色も含める）。 */
  private kept(id: string, make: () => Style): Style {
    const key = `${id}|${ink()}|${surface()}`;
    let s = this.styles.get(key);
    if (!s) {
      if (this.styles.size > 500) this.styles.clear();
      this.styles.set(key, (s = make()));
    }
    return s;
  }

  private featureStyle(key: string, spec: LayerSpec, color: (v: unknown) => string, sizeRange: [number, number] | null, quick: () => QuickSource | null, seen: (i: number, resolution: number) => boolean) {
    return (f: FeatureLike, resolution: number): Style | Style[] => {
      const input = this.groups.get(key)?.input;
      if (!input) return [];
      const row = f.get("row") as number;
      const look = input.looks?.[row] ?? null;
      const sel = input.selected.has(row) || (this.flashOn && Boolean(this.flashing.get(key)?.has(row)));
      // 同じ見た目の点の下に隠れるもの（印を付けている間は、薄いものが重なるのですべて描く）
      if (!sel && !input.selected.size && !seen(f.get("i") as number, resolution)) return [];
      const c = look?.color ?? color(f.get("c"));
      // 印があるときは、印のないものを薄く
      const alpha = (look?.opacity ?? 1) * (input.selected.size && !sel ? 0.3 : 1);
      // 観測記録の印（MIKAGE と同じ形）
      if (spec.draw === "obs") return obsMarkStyles(f, c, sel, alpha, ink(), resolution, !spec.label);
      if (spec.draw === "quicklook") return quicklookStyles(f, quick()?.thumb(row) ?? null, c, sel, alpha, ink(), resolution);
      const type = f.getGeometry()!.getType();
      const text = look?.label && !spec.label ? new Text({ text: look.label, font: "11px system-ui, sans-serif", offsetY: -14, fill: new Fill({ color: ink() }), stroke: new Stroke({ color: surface(), width: 3 }) }) : undefined;
      if (type === "Point" || type === "MultiPoint") {
        const r = f.get("vertex") ? 2.5 : look?.size ?? radiusOf(f.get("s"), sizeRange);
        // 点の記号（形・絵・画像。値ごとの記号があればそれ）
        const v = f.get("c");
        const icon = spec.draw === "point" && (spec.icon || spec.icons) ? symbolOf(spec, v === null || v === undefined || v === "" ? null : String(v)) : undefined;
        if (icon) {
          const size = Math.max(r, icon.glyph || icon.image ? 8 : r) + (sel ? 2 : 0);
          const fill = rgba(c, alpha);
          const mark = this.kept(`icon|${JSON.stringify(icon)}|${fill}|${size}|${sel}`, () => new Style({
            image: new Icon({ declutterMode: "none", img: markCanvas(icon, size, { fill, edge: surface(), ring: sel ? ink() : undefined, ringWidth: 2.5 }, 2), scale: 0.5 }), zIndex: sel ? 10 : 1,
          }));
          return named(mark, text);
        }
        return named(this.kept(`dot|${rgba(c, alpha)}|${r}|${sel}`, () => new Style({
          image: new CircleStyle({ declutterMode: "none", radius: sel ? r + 2 : r, fill: new Fill({ color: rgba(c, alpha) }), stroke: new Stroke({ color: sel ? ink() : surface(), width: sel ? 2.5 : 1.2 }) }),
          zIndex: sel ? 10 : 1,
        })), text);
      }
      if (type === "LineString" || type === "MultiLineString") {
        const width = sel ? 4 : look?.size ?? 2;
        const gap = Boolean(f.get("gap"));
        return named(this.kept(`line|${rgba(c, alpha)}|${width}|${gap}|${sel}`, () => new Style({
          stroke: new Stroke({ color: sel ? ink() : rgba(c, alpha), width, lineDash: gap ? [4, 6] : undefined, lineCap: "round" }), zIndex: sel ? 10 : 1,
        })), text);
      }
      // 面の塗り（そのままの色・枠なし。雲量の格子）
      const fill = look?.fill;
      if (fill) return named(this.kept(`fill|${fill}|${sel}`, () => new Style({ fill: new Fill({ color: fill }), stroke: sel ? new Stroke({ color: ink(), width: 3 }) : undefined, zIndex: sel ? 10 : 1 })), text);
      return named(this.kept(`area|${rgba(c, alpha)}|${alpha}|${sel}`, () => new Style({
        fill: new Fill({ color: rgba(c, 0.42 * alpha) }), stroke: new Stroke({ color: sel ? ink() : rgba(c, alpha), width: sel ? 3 : 1.2 }), zIndex: sel ? 10 : 1,
      })), text);
    };
  }

  /** 背景地図を変える（"" はなし）。 */
  setBase(id: string): void {
    void this.loadBase(id);
  }

  private async loadBase(id: string): Promise<void> {
    if (id === this.baseFor) return;
    this.baseFor = id;
    this.dropBase();
    const b = ms.baseMaps().find((x) => x.id === id);
    if (!b) {
      baseProblem.value = "";
      return;
    }
    try {
      const got = await sharedBase(b, await baseWay(b));
      if (this.baseFor !== id || this.base) return got.drop();
      got.layer.setZIndex(-1);
      this.base = got;
      this.map.getLayers().insertAt(0, got.layer);
      baseProblem.value = "";
    } catch (e) {
      // 背景地図なしで描き、理由はパネルの下に（ダッシュボードだけ開いた人には地図の画面が見えない）
      if (this.baseFor === id) baseProblem.value = `背景地図「${b.label}」の取得に失敗: ${(e as Error).message}`;
    }
  }

  private dropBase(): void {
    if (!this.base) return;
    this.map.removeLayer(this.base.layer);
    this.doomed.push(this.base.drop);
    this.base = null;
  }

  /** 地図の大きさを測り直す。 */
  updateSize(): void {
    this.map.updateSize();
  }

  dispose(): void {
    window.clearInterval(this.flashTimer);
    this.ro.disconnect();
    this.map.setTarget(undefined);
    // 読んでいる途中の背景地図も、読めたら捨てる
    this.baseFor = "";
    this.dropBase();
    this.offWay();
    for (const g of this.groups.values()) this.dropLayers(g);
    this.groups.clear();
    // 画面から外したので、もう次のコマは来ない
    this.sweep();
  }
}

/** 組の層の重なり: 後の組ほど上、組の中は決めた順。ラベルはどの組の印よりも上。 */
const stack = (g: Group, at: number) => g.layers.forEach((l, i) => l.setZIndex((l.get("label") ? LABELS_Z : 0) + at * 100 + i));

/** 使い回す見た目に名札を付ける（名札は記録ごとに違うので別の Style に）。 */
const named = (style: Style, text: Text | undefined): Style | Style[] => (text ? [style, new Style({ text, zIndex: style.getZIndex() })] : style);

/** 同じ見た目の点の下に隠れるか（点と、離れた縮尺の観測記録の印。map/still.ts の topmost）。 */
function stackedPoints(spec: LayerSpec, features: Feature[], looks: (Look | null)[] | null): (i: number, resolution: number) => boolean {
  if (spec.draw !== "point" && spec.draw !== "obs") return () => true;
  const xy = features.map((f) => { const g = f.getGeometry(); return g instanceof Point ? g.getFlatCoordinates() : [NaN, NaN]; });
  const seen = topmost(xy, (i) => {
    const f = features[i];
    const l = looks?.[f.get("row") as number];
    if (Number.isNaN(xy[i][0]) || l?.label || (l?.opacity ?? 1) < 1) return "";
    return `${f.get("c")}|${f.get("s")}|${(f.get("obs") as { state: string } | undefined)?.state ?? ""}|${l?.color ?? ""}|${l?.size ?? ""}`;
  });
  // 名札の出る縮尺の観測記録は、どの記録の名札も出せるようにすべて描く
  return spec.draw === "obs" ? (i, resolution) => resolution <= LABEL_RESOLUTION || seen(i, resolution) : seen;
}

/** 囲んだ形（世界ごとの写し）のどれかに、頂点が 1 つでも入るか。 */
function inside(shapes: Geometry[]): (geom: Geometry) => boolean {
  return (geom) => shapes.some((s) => intersects(geom.getExtent(), s.getExtent()) && vertices(geom).some((c) => s.intersectsCoordinate(c)));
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
/** 頂点を直している形の頂点の印。 */
const VERTEX = new Style({
  image: new CircleStyle({ radius: 4, stroke: new Stroke({ color: SKETCH, width: 1.5 }), fill: new Fill({ color: "#ffffff" }) }),
  geometry: (f) => {
    const g = f.getGeometry();
    return g instanceof Polygon ? new MultiPoint(g.getCoordinates().flatMap((r) => r.slice(0, -1))) : undefined;
  },
});
/** 描いた形（濃い）と部品の今の形（薄い点線）。直している形は頂点の印・消せる部分は太い点線。 */
function sketchStyle(f: FeatureLike): Style | Style[] {
  const drawn = Boolean(f.get("drawn"));
  const editing = String(f.get("editing") ?? "");
  const c = drawn ? SKETCH : "#64748b";
  const base = new Style({
    stroke: new Stroke({ color: c, width: editing === "remove" ? 3 : drawn ? 2.5 : 1.5, lineDash: drawn && editing !== "remove" ? undefined : [6, 4] }),
    fill: new Fill({ color: rgba(c, editing === "remove" ? 0.22 : drawn ? 0.15 : 0.06) }),
    image: new CircleStyle({ radius: drawn ? 6 : 5, stroke: new Stroke({ color: c, width: 2 }), fill: new Fill({ color: rgba(c, drawn ? 0.45 : 0.15) }) }),
  });
  return editing === "vertices" ? [base, VERTEX] : base;
}
