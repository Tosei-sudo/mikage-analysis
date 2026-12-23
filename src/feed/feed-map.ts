// 新着画像の右の地図（OpenLayers）: 検索の範囲（破線）・カードの範囲（フットプリント）・指したカードの強調・範囲を描く。
// 背景地図は地図の画面と同じ選び方（設定ファイルの baseMaps、直接か MIKAGE を通して読む）。
import { effect } from "@preact/signals-react";
import OlMap from "ol/Map";
import View from "ol/View";
import Feature from "ol/Feature";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import Polygon from "ol/geom/Polygon";
import MultiLineString from "ol/geom/MultiLineString";
import MultiPoint from "ol/geom/MultiPoint";
import type Geometry from "ol/geom/Geometry";
import Draw from "ol/interaction/Draw";
import { defaults as defaultControls } from "ol/control/defaults";
import ScaleLine from "ol/control/ScaleLine";
import { fromLonLat, transformExtent } from "ol/proj";
import { containsExtent, createEmpty, extend, isEmpty, type Extent } from "ol/extent";
import { Circle as CircleStyle, Fill, Stroke, Style } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import { splitBox } from "../dash/aoi";
import { baseLayer, retryLater } from "../map/basemap";
import { baseWay } from "../map/base-way";
import { lonLatBox, lonLatRings, nearTo } from "../map/world";
import { status } from "../core/esri.js";
import * as ms from "../ui/map/state";
import type { Shape } from "./model";

let map: OlMap | null = null;
const areaSource = new VectorSource();
const footSource = new VectorSource();
let current: string | null = null;
let draw: Draw | null = null;
let base: BaseLayer | null = null;
let baseFor = "\0";
let picked: (key: string) => void = () => {};

const cssVar = (name: string, fallback: string) =>
  (typeof document !== "undefined" && getComputedStyle(document.documentElement).getPropertyValue(name).trim()) || fallback;

const areaStyle = () => {
  const color = cssVar("--destructive", "#c62828");
  return new Style({
    stroke: new Stroke({ color, width: 2, lineDash: [8, 6] }),
    image: new CircleStyle({ radius: 7, stroke: new Stroke({ color, width: 2.5 }), fill: new Fill({ color: "rgba(198,40,40,0.15)" }) }),
  });
};

function footStyle(f: Feature): Style {
  const on = f.get("key") === current;
  const accent = cssVar("--primary", "#2257c9");
  if (on) return new Style({ stroke: new Stroke({ color: "#f47230", width: 3 }), fill: new Fill({ color: "rgba(244,114,48,0.25)" }), zIndex: 2 });
  return new Style({
    // 判読済みは薄く
    stroke: new Stroke({ color: accent, width: f.get("done") ? 1 : 2 }),
    fill: new Fill({ color: f.get("done") ? "rgba(34,87,201,0.03)" : "rgba(34,87,201,0.10)" }),
    zIndex: f.get("done") ? 0 : 1,
  });
}

function polygonOf(rings: number[][][]): Polygon {
  return new Polygon(rings.map((r) => r.map(([x, y]) => fromLonLat([x, y]))));
}

/** 範囲の形（面・線・点）を地図の形に。 */
function geometriesOf(shape: Shape | null): Geometry[] {
  if (!shape) return [];
  const out: Geometry[] = [];
  if (shape.rings?.length) out.push(polygonOf(shape.rings));
  if (shape.paths?.length) out.push(new MultiLineString(shape.paths.map((p) => p.map(([x, y]) => fromLonLat([x, y])))));
  if (shape.points?.length) out.push(new MultiPoint(shape.points.map(([x, y]) => fromLonLat([x, y]))));
  return out;
}

/** 地図を置く（2 回目からは置き場所を変えるだけ）。 */
export function mountFeedMap(target: HTMLElement, onPick: (key: string) => void): void {
  picked = onPick;
  if (map) {
    map.setTarget(target);
    return;
  }
  map = new OlMap({
    target,
    controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }).extend([new ScaleLine()]),
    view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 5, maxZoom: 20 }),
    layers: [
      new VectorLayer({ source: footSource, style: (f) => footStyle(f as Feature), zIndex: 2 }),
      new VectorLayer({ source: areaSource, style: areaStyle(), zIndex: 3 }),
    ],
  });
  map.on("singleclick", (e) => {
    if (draw) return;
    // いちばん上（小さい・新しい）のカードを選ぶ
    const hits = map!.getFeaturesAtPixel(e.pixel, { layerFilter: (l) => (l as VectorLayer).getSource() === footSource, hitTolerance: 3 });
    const keys = hits.map((f) => f.get("key") as string).filter(Boolean);
    if (keys.length) picked(keys.includes(current ?? "") ? keys[(keys.indexOf(current!) + 1) % keys.length] : keys[0]);
  });
  map.on("pointermove", (e) => {
    if (e.dragging || draw) return;
    const hit = map!.hasFeatureAtPixel(e.pixel, { layerFilter: (l) => (l as VectorLayer).getSource() === footSource, hitTolerance: 3 });
    (map!.getTargetElement() as HTMLElement).style.cursor = hit ? "pointer" : "";
  });
  new ResizeObserver(() => map?.updateSize()).observe(target);
  effect(() => {
    void setBase(ms.baseMap.value);
  });
}

async function setBase(id: string): Promise<void> {
  if (!map || id === baseFor) return;
  baseFor = id;
  if (base) map.removeLayer(base);
  base = null;
  const b = ms.baseMaps().find((x) => x.id === id);
  if (!b) return;
  try {
    const layer = await baseLayer(b, await baseWay(b));
    if (baseFor !== id) return;
    layer.setZIndex(0);
    base = layer;
    map.getLayers().insertAt(0, layer);
  } catch (e) {
    if (baseFor !== id) return;
    status(`背景地図「${b.label}」の取得に失敗: ${(e as Error).message}`, "bad");
    retryLater("新着画像の地図", () => {
      if (baseFor !== id) return;
      baseFor = "\0";
      void setBase(id);
    });
  }
}

/** 検索の範囲（null は範囲なし）。 */
export function setArea(shape: Shape | null): void {
  areaSource.clear();
  for (const g of geometriesOf(shape)) areaSource.addFeature(new Feature({ geometry: g }));
}

/** カードの範囲（絞り込みに合うカード）。 */
export function setFootprints(cards: { key: string; footprint: number[][][] | null; done: number | null }[]): void {
  footSource.clear();
  for (const c of cards) {
    if (c.footprint && c.footprint.length) footSource.addFeature(new Feature({ geometry: polygonOf(c.footprint), key: c.key, done: c.done !== null }));
  }
}

/** 指したカードを強調（pan: 見えていなければそこへ）。 */
export function highlight(key: string | null, pan = false): void {
  current = key;
  footSource.changed();
  if (!pan || !map || !key) return;
  const f = footSource.getFeatures().find((x) => x.get("key") === key);
  const at = f?.getGeometry()?.getExtent();
  if (!at) return;
  const view = map.getView();
  const ext = nearTo(at, view.getCenter()?.[0] ?? 0);
  const shown = view.calculateExtent(map.getSize());
  if (!containsExtent(shown, ext)) view.fit(ext, { padding: [40, 40, 40, 40], maxZoom: Math.max(view.getZoom() ?? 10, 10), duration: 250 });
}

/** 範囲（なければカードすべて）が入るように寄せる。 */
export function fitTo(shape: Shape | null): void {
  if (!map) return;
  const ext: Extent = createEmpty();
  for (const g of geometriesOf(shape)) extend(ext, g.getExtent());
  if (isEmpty(ext)) for (const f of footSource.getFeatures()) extend(ext, f.getGeometry()!.getExtent());
  if (isEmpty(ext)) return;
  map.getView().fit(ext, { padding: [30, 30, 30, 30], maxZoom: 14 });
}

/** 経緯度の四角（[西, 南, 東, 北]）がちょうど入るように（余白なし: 「右の地図の範囲」を開き直しても広げない）。 */
export function fitBox(box: [number, number, number, number]): void {
  if (!map) return;
  map.getView().fit(transformExtent(box, "EPSG:4326", "EPSG:3857"), { padding: [0, 0, 0, 0] });
}

/** 今の地図の範囲（経緯度 [西, 南, 東, 北]）。 */
export function viewBox(): [number, number, number, number] | null {
  if (!map || !map.getSize()) return null;
  // 日付変更線をまたいでいれば、広く見えている側だけ
  const boxes = splitBox(lonLatBox(map.getView().calculateExtent(map.getSize())));
  const wide = boxes.reduce((a, b) => (b[2] - b[0] > a[2] - a[0] ? b : a));
  return wide.map((v) => Math.round(v * 1e6) / 1e6) as [number, number, number, number];
}

/** 範囲を描く（ダブルクリックで終わり。Esc で取り消し）。終わったら done に経緯度の輪。 */
export function startDraw(done: (rings: number[][][] | null) => void): void {
  if (!map) return;
  stopDraw();
  draw = new Draw({ type: "Polygon", source: new VectorSource() });
  const d = draw;
  d.on("drawend", (e) => {
    const g = e.feature.getGeometry() as Polygon;
    // 閉じた輪で渡す（日付変更線をまたいで描けば 2 つの輪）
    const rings = g.getCoordinates().flatMap((r) => lonLatRings(r)).map((r) => [...r, r[0]].map((c) => c.map((v) => Math.round(v * 1e6) / 1e6)));
    // drawend の中で外すと OpenLayers が困るので、次に回す
    setTimeout(() => { stopDraw(); done(rings); }, 0);
  });
  const esc = (ev: KeyboardEvent) => { if (ev.key === "Escape") { stopDraw(); done(null); } };
  window.addEventListener("keydown", esc, { once: true });
  map.addInteraction(d);
}

export function stopDraw(): void {
  if (map && draw) map.removeInteraction(draw);
  draw = null;
}

export function drawing(): boolean {
  return draw !== null;
}

export function updateFeedMapSize(): void {
  map?.updateSize();
}
