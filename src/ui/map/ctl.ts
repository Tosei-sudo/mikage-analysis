// 地図（OpenLayers）の操作: 層を作り直す・時間と選択で描き直す・指した行・選ぶ・寄せる・画像と GeoJSON で保存。
import { effect, signal, untracked } from "@preact/signals-react";
import OlMap from "ol/Map";
import View from "ol/View";
import Feature, { type FeatureLike } from "ol/Feature";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import Cluster from "ol/source/Cluster";
import Polygon from "ol/geom/Polygon";
import Point from "ol/geom/Point";
import type LineString from "ol/geom/LineString";
import MultiLineString from "ol/geom/MultiLineString";
import GeoJSON from "ol/format/GeoJSON";
import DragBox from "ol/interaction/DragBox";
import { platformModifierKeyOnly } from "ol/events/condition";
import { defaults as defaultControls } from "ol/control/defaults";
import ScaleLine from "ol/control/ScaleLine";
import { fromLonLat } from "ol/proj";
import { containsExtent, createEmpty, extend, intersects, isEmpty, type Extent } from "ol/extent";
import { Circle as CircleStyle, Fill, Icon, RegularShape, Stroke, Style, Text } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import type Layer from "ol/layer/Layer";
import { status } from "../../core/esri.js";
import { build, radiusOf, type Built } from "../../map/build";
import { binPoints, type Cell } from "../../map/grid";
import { heatLayer } from "../../map/heat";
import { OTHER, cssColor, valueScale, withAlpha, type Scale } from "../../map/colors";
import { baseLayer, retryLater } from "../../map/basemap";
import { baseWay } from "../../map/base-way";
import { extentCopies, nearTo } from "../../map/world";
import { mikage } from "../../core/mikage";
import { DRAW_LABEL, AGG_LABEL } from "../../map/spec";
import { obsMarkStyles } from "../../map/obs-marks";
import { cellText, labelLayer, labelText } from "../../map/labels";
import * as masters from "../../dash/masters";
import type { ClassNames } from "../../obs/title";
import * as sql from "../sql/state";
import * as ms from "./state";
import { drawMark, markCanvas, onImageReady, plainIcon, type IconSpec } from "../../icons/icons";
import { levelOf } from "../../core/classification";
import { drawCorners, sourceNote } from "../../export/figure";
import { pptxMaker } from "../../export/parts";
import { fileStamp, saveBlob, saveCanvas } from "../../export/save";
import { S } from "../../core/data.js";
import { timeText } from "../../core/zone";

interface Rec {
  layer: ms.MapLayer;
  built: Built;
  ol: Layer;
  /** ラベルの層（どのレイヤーの印よりも上）。 */
  labels?: Layer;
  /** 点・線・面の層の形（時間で絞る前）。 */
  source?: VectorSource;
  /** まとめる層の中身（時間で絞ったもの）。 */
  inner?: VectorSource;
  /** 格子の色（時間で絞る前の全部の格子で決める）。 */
  gridScale?: Scale;
  cells?: Cell[];
  /** 時間の列がある層。 */
  timed: boolean;
  /** 名札に使った分類の呼び方（観測記録の印。obs/title.ts）。 */
  names?: ClassNames;
  /** 点の記号（凡例の値ごと。ふつうの丸は null）。 */
  icons: Map<string, { icon: IconSpec; id: number } | null>;
}

/** 時間の帯に出す、見えている層の時刻（行ごと）。 */
export const timeStats = signal<{ range: [number, number]; times: number[] } | null>(null);
/** 見えている層の凡例。 */
export const legends = signal<{ id: number; name: string; draw: string; items: [string, string, IconSpec?][]; note: string; heat?: boolean }[]>([]);

let map: OlMap | null = null;
let base: BaseLayer | null = null;
let baseFor = "";
const recs = new Map<number, Rec>();
const byOl = new Map<Layer, Rec>();
let fitPending = true;
/** 最後に寄せたのが自動で、そのあと人が地図を動かしていない（大きさが変わったら寄せ直す）。 */
let autoFitted = false;
/** 今の結果のレイヤーの、最後に見えるか確かめた結果（outOfView）。 */
let seenAt = 0;
/** 最後に自分で寄せたときの地図の大きさ（大きさが変わったら寄せ直す）。 */
let fitSize = "";
let tip: HTMLDivElement | null = null;

const surface = () => cssColor("--surface") || "#ffffff";
const ink = () => cssColor("--foreground") || "#1d2433";

function inWindow(t: number | null | undefined, t0?: number | null): boolean {
  const w = ms.timeWindow.value;
  if (!w) return true;
  if (t === null || t === undefined) return false;
  if (t < w[0] || t > w[1]) return false;
  return t0 === null || t0 === undefined || t0 >= w[0];
}

const selectedSet = (rec: Rec) => (ms.linked(rec.layer) ? sql.selected.value : null);

/** この行を出すか: 「選択した行で絞り込み」（今の結果の層だけ）と、時間の帯。 */
function shows(rec: Rec, row: number, t: number | null | undefined, t0?: number | null): boolean {
  if (sql.onlySelected.peek() && !(selectedSet(rec)?.has(row) ?? true)) return false;
  return !rec.timed || inWindow(t, t0);
}
const showsFeature = (rec: Rec, f: FeatureLike) => shows(rec, f.get("row"), f.get("t"), f.get("t0"));

// ---- 形の描き方 ----------------------------------------------------------------------------------

const styleCache = new Map<string, Style>();
function cached(key: string, make: () => Style): Style {
  let s = styleCache.get(key);
  if (!s) {
    if (styleCache.size > 4000) styleCache.clear();
    styleCache.set(key, (s = make()));
  }
  return s;
}

function pointStyle(color: string, r: number, sel: boolean): Style {
  return cached(`p|${color}|${r}|${sel}`, () => new Style({
    image: new CircleStyle({ radius: sel ? r + 2 : r, fill: new Fill({ color }), stroke: new Stroke({ color: sel ? ink() : surface(), width: sel ? 2.5 : 1.2 }) }),
    zIndex: sel ? 10 : 1,
  }));
}

/** 記号の点（形・絵・画像を Canvas に描いて使う。2 倍で描いて半分に）。 */
function iconStyle(id: number, icon: IconSpec, color: string, r: number, sel: boolean): Style {
  return cached(`i|${id}|${color}|${r}|${sel}`, () => new Style({
    image: new Icon({ img: markCanvas(icon, sel ? r + 2 : r, { fill: color, edge: surface(), ring: sel ? ink() : undefined, ringWidth: 2.5 }, 2), scale: 0.5 }),
    zIndex: sel ? 10 : 1,
  }));
}

let iconSeq = 0;
/** 層の記号と値ごとの記号を合わせたもの（値ごとに形・絵・画像のどれかを選んでいればそれ、なければ層の記号）。 */
export function symbolOf(spec: ms.MapLayer["spec"], key: string | null): IconSpec | undefined {
  const per = key !== null ? spec.icons?.[key] : undefined;
  const pick = (i?: IconSpec): IconSpec | undefined => (i && (i.shape || i.glyph || i.image) ? { ...(i.shape ? { shape: i.shape } : {}), ...(i.glyph ? { glyph: i.glyph } : {}), ...(i.image ? { image: i.image } : {}), ...(i.size ? { size: i.size } : {}) } : undefined);
  return pick(per) ?? pick(spec.icon);
}

/** 点の記号（ふつうの丸なら null）。 */
function iconFor(rec: Rec, v: unknown): { icon: IconSpec; id: number } | null {
  const s = rec.layer.spec;
  if (s.draw !== "point" || (!s.icon && !s.icons)) return null;
  const key = rec.built.scale.key?.(v) ?? null;
  const k = key ?? "\u0000";
  let got = rec.icons.get(k);
  if (got === undefined) {
    const icon = symbolOf(s, key);
    got = plainIcon(icon) ? null : { icon: icon!, id: ++iconSeq };
    rec.icons.set(k, got);
  }
  return got;
}

function lineStyle(color: string, sel: boolean, gap: boolean): Style {
  return cached(`l|${color}|${sel}|${gap}`, () => new Style({ stroke: new Stroke({ color: sel ? ink() : color, width: sel ? 4 : 2, lineDash: gap ? [4, 6] : undefined, lineCap: "round" }), zIndex: sel ? 10 : 1 }));
}

function areaStyle(color: string, sel: boolean): Style {
  return cached(`a|${color}|${sel}`, () => new Style({
    fill: new Fill({ color: withAlpha(color, 0.42) }),
    stroke: new Stroke({ color: sel ? ink() : color, width: sel ? 3 : 1.2 }),
    image: new CircleStyle({ radius: sel ? 7 : 5, fill: new Fill({ color }), stroke: new Stroke({ color: sel ? ink() : surface(), width: sel ? 2.5 : 1.2 }) }),
    zIndex: sel ? 10 : 1,
  }));
}

function arrowStyle(line: LineString | MultiLineString, color: string, sel: boolean): Style {
  // 日付変更線で切った線は、着く側の切れに
  const [a, b] = line instanceof MultiLineString ? line.getCoordinates().at(-1)! : line.getCoordinates();
  return new Style({
    geometry: new Point(b),
    image: new RegularShape({ points: 3, radius: sel ? 7 : 5.5, fill: new Fill({ color: sel ? ink() : color }), rotation: Math.PI / 2 - Math.atan2(b[1] - a[1], b[0] - a[0]) }),
    zIndex: sel ? 11 : 2,
  });
}

function featureStyle(rec: Rec) {
  return (f: FeatureLike, resolution = 1): Style | Style[] | undefined => {
    if (!showsFeature(rec, f)) return undefined;
    const sel = Boolean(selectedSet(rec)?.has(f.get("row")));
    const color = rec.built.scale.color(f.get("c"));
    if (rec.layer.spec.draw === "obs") return obsMarkStyles(f, color, sel, 1, ink(), resolution, !rec.layer.spec.label);
    const type = f.getGeometry()!.getType();
    if (type === "Point" || type === "MultiPoint") {
      const r = f.get("vertex") ? 2.5 : radiusOf(f.get("s"), rec.built.sizeRange);
      if (rec.layer.spec.draw === "area") return areaStyle(color, sel);
      const ic = iconFor(rec, f.get("c"));
      if (ic) return iconStyle(ic.id, ic.icon, color, Math.round(Math.max(r, ic.icon.glyph || ic.icon.image ? 8 : r) * 2) / 2, sel);
      return pointStyle(color, Math.round(r * 2) / 2, sel);
    }
    if (type === "LineString" || type === "MultiLineString") {
      const s = lineStyle(color, sel, Boolean(f.get("gap")));
      return rec.layer.spec.draw === "pair" ? [s, arrowStyle(f.getGeometry() as LineString | MultiLineString, color, sel)] : s;
    }
    return areaStyle(color, sel);
  };
}

function clusterStyle(rec: Rec) {
  const one = featureStyle(rec);
  return (f: FeatureLike): Style | Style[] | undefined => {
    const members = f.get("features") as Feature[];
    if (members.length === 1) return one(members[0]);
    const sel = selectedSet(rec);
    const any = sel ? members.some((m) => sel.has(m.get("row"))) : false;
    const count = new Map<string, number>();
    for (const m of members) {
      const c = rec.built.scale.color(m.get("c"));
      count.set(c, (count.get(c) ?? 0) + 1);
    }
    const color = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const r = Math.min(26, 9 + Math.log2(members.length) * 3);
    return new Style({
      image: new CircleStyle({ radius: r, fill: new Fill({ color: withAlpha(color, 0.85) }), stroke: new Stroke({ color: any ? ink() : surface(), width: any ? 2.5 : 1.5 }) }),
      text: new Text({ text: members.length.toLocaleString("ja-JP"), font: "600 11px system-ui, sans-serif", fill: new Fill({ color: "#fff" }) }),
      zIndex: any ? 10 : 3,
    });
  };
}

function cellStyle(rec: Rec) {
  return (f: FeatureLike): Style => {
    const sel = selectedSet(rec);
    const any = sel ? (f.get("rows") as number[]).some((i) => sel.has(i)) : false;
    const color = rec.gridScale?.color(f.get("value")) ?? OTHER;
    return cached(`g|${color}|${any}`, () => new Style({ fill: new Fill({ color: withAlpha(color, 0.78) }), stroke: new Stroke({ color: any ? ink() : withAlpha(surface(), 0.8), width: any ? 2.5 : 0.6 }), zIndex: any ? 10 : 1 }));
  };
}

// ---- 層を作る ------------------------------------------------------------------------------------

function heatPoints(rec: Rec): [number, number, number][] {
  const pts = rec.built.points.filter((p) => shows(rec, p[2], p[4]));
  const max = rec.built.points.reduce((m, p) => Math.max(m, Math.abs(p[3])), 1e-9);
  return pts.map((p) => [p[0], p[1], rec.layer.spec.weight ? Math.abs(p[3]) / max : 1]);
}

function gridCells(rec: Rec, all = false): Cell[] {
  const s = rec.layer.spec;
  const pts = rec.built.points.filter((p) => all || shows(rec, p[2], p[4])).map((p) => [p[0], p[1], p[2], p[3]] as [number, number, number, number]);
  return binPoints(pts, s.cell, s.cellShape, s.weight ? s.agg : "count");
}

function cellFeatures(cells: Cell[]): Feature[] {
  return cells.map((c) => new Feature({ geometry: new Polygon([c.ring]), rows: c.rows, value: c.value, count: c.count }));
}

function makeRec(layer: ms.MapLayer): Rec {
  const built = build(layer.spec, layer.data, ms.areaShapes.value ?? undefined);
  const timed = Boolean(layer.spec.time) && built.timeRange !== null;
  const rec = { layer, built, timed, icons: new Map() } as Rec;
  const s = layer.spec;
  if (s.draw === "heat") {
    rec.ol = heatLayer({ points: () => heatPoints(rec), radius: () => rec.layer.spec.radius, opacity: () => 1 }) as unknown as Layer;
  } else if (s.draw === "grid") {
    const all = gridCells(rec, true);
    rec.gridScale = valueScale(all.map((c) => c.value));
    rec.cells = timed || sql.onlySelected.peek() ? gridCells(rec) : all;
    rec.source = new VectorSource({ features: cellFeatures(rec.cells) });
    rec.ol = new VectorLayer({ source: rec.source, style: cellStyle(rec) });
  } else if (s.draw === "point" && s.cluster) {
    rec.source = new VectorSource({ features: built.features });
    rec.inner = new VectorSource({ features: built.features.filter((f) => showsFeature(rec, f)) });
    rec.ol = new VectorLayer({ source: new Cluster({ source: rec.inner, distance: 36, minDistance: 8 }), style: clusterStyle(rec) });
  } else {
    rec.source = new VectorSource({ features: built.features });
    rec.ol = new VectorLayer({ source: rec.source, style: featureStyle(rec), declutter: s.draw === "obs", renderBuffer: 40 });
  }
  rec.ol.setOpacity(s.opacity);
  rec.ol.setVisible(s.visible);
  return rec;
}

/** ラベルの層を（時間で絞った形で）作り直す。 */
function relabel(rec: Rec): void {
  if (rec.labels) {
    map!.removeLayer(rec.labels);
    rec.labels = undefined;
  }
  const s = rec.layer.spec;
  if (!s.label?.text.trim() || s.draw === "heat") return;
  const text = s.label.text;
  const { columns, rows } = rec.layer.data;
  // 件数でまとめているときは、まとまっていない 1 つだけの点に
  const cluster = rec.ol.getSource();
  let alone: Set<unknown> | null = null;
  let seen = -1;
  const single = (f: FeatureLike): boolean => {
    if (!(cluster instanceof Cluster)) return true;
    if (!alone || seen !== cluster.getRevision()) {
      seen = cluster.getRevision();
      alone = new Set(cluster.getFeatures().flatMap((c) => { const m = c.get("features") as Feature[]; return m.length === 1 ? m : []; }));
    }
    return alone.has(f);
  };
  const layer = labelLayer({
    spec: s.label, draw: s.draw,
    features: s.draw === "grid" ? rec.source!.getFeatures() : rec.built.features.filter((f) => showsFeature(rec, f)),
    text: (f) => (s.draw === "grid" ? cellText(text, f.get("value") as number) : labelText(text, columns, rows[f.get("row") as number])),
    look: (f) => {
      if (!single(f)) return null;
      const sel = selectedSet(rec);
      return { sel: Boolean(sel?.size) && rowsOf(f).some((i) => sel!.has(i)), dim: false };
    },
    radius: (f) => (s.draw === "obs" ? 8 : f.get("vertex") ? 2.5 : Math.max(radiusOf(f.get("s"), rec.built.sizeRange), s.icon || s.icons ? 8 : 0)),
    scale: () => 1,
  });
  if (!layer) return;
  layer.setVisible(s.visible);
  layer.setZIndex(LABELS_Z + (rec.ol.getZIndex() ?? 0));
  rec.labels = layer;
  map!.addLayer(layer);
}

/** 時間・選択での絞り込みが変わったとき: その層（of）を描き直す。 */
function renarrow(of: (rec: Rec) => boolean): void {
  for (const rec of recs.values()) {
    if (!of(rec)) continue;
    const s = rec.layer.spec;
    if (s.draw === "heat") (rec.ol.getSource() as { changed: () => void }).changed();
    else if (s.draw === "grid") {
      // 形の入れ物ごと替える（地図の中だけのこと。サーバーには何も送らない）
      rec.cells = gridCells(rec);
      rec.source = new VectorSource({ features: cellFeatures(rec.cells) });
      (rec.ol as VectorLayer).setSource(rec.source);
    } else if (rec.inner) {
      rec.inner = new VectorSource({ features: rec.built.features.filter((f) => showsFeature(rec, f)) });
      (rec.ol.getSource() as Cluster).setSource(rec.inner);
    } else rec.ol.changed();
    if (rec.labels || s.label) relabel(rec);
  }
}

/** 層の一覧が変わったとき: 変わった層だけ作り直し、重なりの順をそろえる。 */
function sync(): void {
  if (!map) return;
  const list = ms.layers.value;
  const areas = ms.areaShapes.value;
  const classNames = masters.classNames.value;
  for (const [id, rec] of recs) {
    const now = list.find((l) => l.id === id);
    const usesAreas = now && (now.spec.place.kind === "area" || now.spec.place2?.kind === "area");
    // 分類の呼び方が変わった: 観測記録の名札を作り直す
    const renamed = now?.spec.draw === "obs" && rec.names !== classNames;
    if (now && now.spec === rec.layer.spec && now.data === rec.layer.data && !renamed && !(usesAreas && (rec as { areas?: unknown }).areas !== areas)) {
      rec.layer = now;
      continue;
    }
    // 見えるか・不透明度だけの変更は作り直さない
    if (now && now.data === rec.layer.data && !usesAreas && !renamed && sameShape(now.spec, rec.layer.spec)) {
      const had = JSON.stringify(rec.layer.spec.label);
      rec.layer = now;
      rec.ol.setVisible(now.spec.visible);
      // ラベルの決め方だけの変更は、印の層はそのまま
      if (JSON.stringify(now.spec.label) !== had) {
        relabel(rec);
        // 観測記録の印は、ラベルを決めたら名札を出さない
        rec.ol.changed();
      } else rec.labels?.setVisible(now.spec.visible);
      rec.ol.setOpacity(now.spec.opacity);
      if (now.spec.draw === "heat") (rec.ol.getSource() as { changed: () => void }).changed();
      continue;
    }
    map.removeLayer(rec.ol);
    if (rec.labels) map.removeLayer(rec.labels);
    byOl.delete(rec.ol);
    recs.delete(id);
  }
  for (const l of list) {
    if (recs.has(l.id)) continue;
    const rec = makeRec(l);
    (rec as { areas?: unknown }).areas = areas;
    rec.names = classNames;
    recs.set(l.id, rec);
    byOl.set(rec.ol, rec);
    map.addLayer(rec.ol);
    relabel(rec);
  }
  list.forEach((l, i) => {
    const rec = recs.get(l.id);
    rec?.ol.setZIndex(10 + i);
    rec?.labels?.setZIndex(LABELS_Z + 10 + i);
  });
  updateStats();
  if (fitPending || outOfView()) fitAll(false);
}

/** 今の結果のレイヤーの行が替わって、寄せ直すほうがよいか。行が時間の帯の期間に 1 つも入らなければ、すべての時間に戻す。 */
function outOfView(): boolean {
  const rec = recs.get(ms.follow.peek() ?? -1);
  if (!rec || rec.layer.data.at === seenAt || isEmpty(rec.built.extent)) return false;
  seenAt = rec.layer.data.at;
  const w = ms.timeWindow.peek();
  const range = rec.timed ? rec.built.timeRange : null;
  if (w && range && (range[1] < w[0] || range[0] > w[1])) {
    ms.playing.value = false;
    ms.timeWindow.value = null;
  }
  // 自動で寄せたまま（人が動かしていない）か、新しい行が 1 つも見えないとき
  return autoFitted || !hasSize() || !intersects(map!.getView().calculateExtent(map!.getSize()), near(rec.built.extent));
}

/** ラベルの層の重なりの始まり（印の層より上）。 */
const LABELS_Z = 1000;
const SHAPE_KEYS = ["draw", "place", "place2", "time", "group", "color", "colorMode", "size", "weight", "cell", "cellShape", "agg", "cluster", "icon", "icons", "tag"] as const;
function sameShape(a: ms.MapLayer["spec"], b: ms.MapLayer["spec"]): boolean {
  return SHAPE_KEYS.every((k) => JSON.stringify(a[k]) === JSON.stringify(b[k])) && a.name === b.name;
}

function updateStats(): void {
  const times: number[] = [];
  let lo = Infinity;
  let hi = -Infinity;
  const legs: (typeof legends.value)[number][] = [];
  for (const l of ms.layers.value) {
    const rec = recs.get(l.id);
    if (!rec || !l.spec.visible) continue;
    if (rec.timed && rec.built.timeRange) {
      lo = Math.min(lo, rec.built.timeRange[0]);
      hi = Math.max(hi, rec.built.timeRange[1]);
      if (l.spec.draw === "heat" || l.spec.draw === "grid") for (const p of rec.built.points) { if (p[4] !== null) times.push(p[4]); }
      else for (const f of rec.built.features) { if (!f.get("seg") && f.get("t") !== null) times.push(f.get("t")); }
    }
    const s = l.spec;
    const shown = l.data.rows.length - rec.built.skipped;
    const parts = [`${shown.toLocaleString("ja-JP")} 行`];
    if (rec.built.skipped) parts.push(`位置なし ${rec.built.skipped.toLocaleString("ja-JP")} 行`);
    if (s.size && rec.built.sizeRange) parts.push(`大きさ: ${s.size}`);
    if (s.draw === "grid") parts.push(`${s.cellShape === "hex" ? "六角形" : "四角"} ${s.cell} km・${s.weight ? `${s.weight} の${AGG_LABEL[s.agg]}` : "件数"}`);
    if (s.draw === "heat") parts.push(s.weight ? `重み: ${s.weight}` : "件数");
    if (l.analysis) parts.push(l.onPick ? "分析の結果（格子をクリックで時系列）" : "分析の結果");
    else if (!ms.linked(l)) parts.push("前の結果");
    legs.push({
      id: l.id, name: s.name, draw: DRAW_LABEL[s.draw], note: parts.join("・"), heat: s.draw === "heat",
      items: s.draw === "heat" ? [] : s.draw === "grid" ? rec.gridScale?.legend ?? []
        : rec.built.scale.legend.map(([c, t], i): [string, string, IconSpec?] => {
          const icon = s.draw === "point" ? symbolOf(s, rec.built.scale.keys?.[i] ?? null) : undefined;
          return plainIcon(icon) ? [c, t] : [c, t, icon];
        }),
    });
  }
  timeStats.value = lo <= hi ? { range: [lo, hi], times } : null;
  legends.value = legs;
}

// ---- 地図 ----------------------------------------------------------------------------------------

/** 地図を作る（画面を出したとき 1 度）。 */
export function mount(target: HTMLElement, tipEl: HTMLDivElement): void {
  tip = tipEl;
  if (map) {
    map.setTarget(target);
    return;
  }
  // 読み込んだ画像の記号が描けるようになったら描き直す
  onImageReady(() => {
    styleCache.clear();
    for (const rec of recs.values()) rec.ol.changed();
    updateStats();
  });
  map = new OlMap({
    target,
    controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }).extend([new ScaleLine()]),
    view: new View({ center: fromLonLat([137.5, 37.5]), zoom: 5, maxZoom: 21 }),
  });
  for (const ev of ["pointerdown", "wheel", "keydown"]) map.getViewport()!.addEventListener(ev, () => { autoFitted = false; }, { passive: true });
  const box = new DragBox({ condition: platformModifierKeyOnly });
  box.on("boxend", () => selectInExtent(box.getGeometry().getExtent()));
  map.addInteraction(box);
  map.on("pointermove", (e) => {
    if (e.dragging) return;
    const hit = hitAt(e.pixel);
    showTip(hit, e.pixel);
    (map!.getTargetElement() as HTMLElement).style.cursor = hit ? "pointer" : "";
  });
  map.getViewport()!.addEventListener("mouseleave", () => showTip(null, [0, 0]));
  map.on("singleclick", (e) => {
    const hit = hitAt(e.pixel);
    const add = e.originalEvent instanceof MouseEvent && (e.originalEvent.shiftKey || e.originalEvent.ctrlKey || e.originalEvent.metaKey);
    if (!hit) {
      if (!add && sql.selected.value.size && [...recs.values()].some((r) => ms.linked(r.layer))) sql.clearSelected();
      return;
    }
    pick(hit.rec, hit.rows, add);
  });
  new ResizeObserver(() => updateSize()).observe(target);
  map.on("change:size", () => refitIfResized());
  effect(() => {
    void ms.layers.value;
    void ms.areaShapes.value;
    sync();
  });
  effect(() => {
    if (ms.layers.value.some((l) => l.spec.draw === "obs")) masters.needClassNames();
  });
  effect(() => {
    void ms.timeWindow.value;
    renarrow((rec) => rec.timed);
  });
  let narrowed = false;
  effect(() => {
    const only = sql.onlySelected.value;
    if (only) void sql.selected.value;
    if (only || narrowed) untracked(() => renarrow((rec) => ms.linked(rec.layer)));
    narrowed = only;
  });
  effect(() => {
    void sql.selected.value;
    void sql.result.value;
    for (const rec of recs.values()) {
      rec.ol.changed();
      rec.labels?.changed();
    }
    updateStats();
  });
  effect(() => {
    const id = ms.baseMap.value;
    void setBase(id);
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
    // MIKAGE から開いたときは地図のサーバーへ直接（届かない地図は MIKAGE を通す。どちらも画像にできる）
    const layer = await baseLayer(b, await baseWay(b));
    if (baseFor !== id) return;
    layer.setZIndex(0);
    base = layer;
    map.getLayers().insertAt(0, layer);
  } catch (e) {
    if (baseFor !== id) return;
    status(`背景地図「${b.label}」の取得に失敗: ${(e as Error).message}`, "bad");
    retryLater("地図", () => {
      if (baseFor !== id) return;
      baseFor = "\0";
      void setBase(id);
    });
  }
}

interface Hit { rec: Rec; f: FeatureLike; rows: number[] }

function rowsOf(f: FeatureLike): number[] {
  const members = f.get("features") as Feature[] | undefined;
  if (members) return members.map((m) => m.get("row") as number);
  const rows = f.get("rows") as number[] | undefined;
  return rows ?? [f.get("row") as number];
}

function hitAt(pixel: number[]): Hit | null {
  if (!map) return null;
  let out: Hit | null = null;
  map.forEachFeatureAtPixel(pixel, (f, layer) => {
    const rec = byOl.get(layer as Layer);
    if (!rec) return false;
    out = { rec, f, rows: rowsOf(f) };
    return true;
  }, { hitTolerance: 4 });
  return out;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
const short = (v: unknown) => {
  if (v === null || v === undefined) return "";
  const s = typeof v === "number" ? v.toLocaleString("ja-JP", { maximumFractionDigits: 6 }) : String(v);
  return s.length > 60 ? s.slice(0, 59) + "…" : s;
};
const WKT_LIKE = /^\s*(MULTI)?(POINT|LINESTRING|POLYGON)|^\s*GEOMETRYCOLLECTION/i;

function showTip(hit: Hit | null, pixel: number[]): void {
  if (!tip) return;
  if (!hit) {
    tip.classList.add("hidden");
    return;
  }
  const { rec, f, rows } = hit;
  const d = rec.layer.data;
  let html = `<div class="tt">${esc(rec.layer.spec.name)}</div>`;
  if (rec.layer.spec.draw === "grid") {
    const s = rec.layer.spec;
    html += `<div>${(f.get("count") as number).toLocaleString("ja-JP")} 行${s.weight && s.agg !== "count" ? `・${esc(s.weight)} の${AGG_LABEL[s.agg]} ${short(f.get("value"))}` : ""}</div>`;
  } else if (rows.length > 1) {
    html += `<div>${rows.length.toLocaleString("ja-JP")} 行（クリックで選択、ダブルクリックで移動）</div>`;
  } else {
    const r = d.rows[rows[0]] ?? [];
    const cells = d.columns.map((c, i) => [c, r[i]] as const).filter(([, v]) => !(typeof v === "string" && WKT_LIKE.test(v))).slice(0, 12);
    html += `<table>${cells.map(([c, v]) => `<tr><th>${esc(c)}</th><td>${esc(short(v))}</td></tr>`).join("")}</table>`;
    if (f.get("gap")) html += `<div class="note">前の点から間が空いている（点線）</div>`;
  }
  tip.innerHTML = html;
  tip.classList.remove("hidden");
  const host = tip.parentElement!.getBoundingClientRect();
  const x = Math.min(pixel[0] + 14, host.width - tip.offsetWidth - 4);
  const y = pixel[1] + 14 + tip.offsetHeight > host.height ? pixel[1] - tip.offsetHeight - 10 : pixel[1] + 14;
  tip.style.left = `${Math.max(4, x)}px`;
  tip.style.top = `${Math.max(4, y)}px`;
}

function pick(rec: Rec, rows: number[], add: boolean): void {
  if (rec.layer.onPick) {
    rec.layer.onPick(rows[0]);
    return;
  }
  if (!ms.linked(rec.layer)) {
    status(`「${rec.layer.spec.name}」は前の結果のレイヤー。行の選択は「現在の結果」のレイヤーで可能`, "warn");
    return;
  }
  const next = new Set(add ? sql.selected.value : []);
  if (add && rows.length === 1 && next.has(rows[0])) next.delete(rows[0]);
  else for (const i of rows) next.add(i);
  sql.selected.value = next;
}

function selectInExtent(ext: Extent): void {
  const next = new Set<number>();
  let any = false;
  // 日付変更線の先（くり返しの世界）で囲んでも選べるように
  const exts = extentCopies(ext);
  for (const rec of recs.values()) {
    if (!rec.layer.spec.visible || !ms.linked(rec.layer)) continue;
    any = true;
    for (const e of exts) {
      if (rec.layer.spec.draw === "heat" || rec.layer.spec.draw === "grid") {
        for (const p of rec.built.points) if (shows(rec, p[2], p[4]) && p[0] >= e[0] && p[0] <= e[2] && p[1] >= e[1] && p[1] <= e[3]) next.add(p[2]);
      } else {
        rec.source!.forEachFeatureIntersectingExtent(e, (f) => {
          if (showsFeature(rec, f as Feature)) next.add(f.get("row"));
        });
      }
    }
  }
  if (!any) {
    status("囲んで選択可能なのは、現在の結果のレイヤーのみ", "warn");
    return;
  }
  sql.selected.value = next;
  status(`囲んだ ${next.size.toLocaleString("ja-JP")} 行を選択`);
}

const hasSize = () => {
  const size = map?.getSize();
  return Boolean(size && size[0] > 0 && size[1] > 0);
};

/** 範囲を、今見ている世界へ（世界を何周も飛ばない）。 */
const near = (ext: Extent) => nearTo(ext, map!.getView().getCenter()?.[0] ?? 0);

/** 見えている層の全体に寄せる（地図が隠れていて大きさがなければ、出たときに寄せる）。 */
export function fitAll(animate = true): void {
  if (!map || !hasSize()) {
    fitPending = true;
    return;
  }
  const ext = createEmpty();
  for (const l of ms.layers.value) {
    const rec = recs.get(l.id);
    if (rec && l.spec.visible && !isEmpty(rec.built.extent)) extend(ext, rec.built.extent);
  }
  // 位置のある行がまだない（地域の形を読んでいる・0 行）: 予定は残し、出たときに寄せる
  if (isEmpty(ext)) return;
  fitPending = false;
  map.getView().fit(near(ext), { padding: [40, 40, 40, 40], maxZoom: 15, duration: animate ? 300 : 0 });
  autoFitted = !animate;
  fitSize = map.getSize()!.join(",");
}

/** 自分で寄せたあと（まだ動かしていない）に地図の大きさが変わったら（時間の帯が出たときなど）寄せ直す。 */
function refitIfResized(): void {
  if (map && autoFitted && !fitPending && hasSize() && map.getSize()!.join(",") !== fitSize) fitAll(false);
}

/** テスト用: 見えている層が全部、地図の中に入っているか。 @public */
export function allInView(): boolean {
  if (!map || !hasSize()) return false;
  const view = map.getView().calculateExtent(map.getSize());
  return ms.layers.value.every((l) => {
    const rec = recs.get(l.id);
    return !rec || !l.spec.visible || isEmpty(rec.built.extent) || containsExtent(view, rec.built.extent);
  });
}

/** 選んだ行に寄せる。寄せる行がなければ false。 */
export function fitSelected(): boolean {
  if (!map) return false;
  const sel = sql.selected.value;
  const ext = createEmpty();
  for (const rec of recs.values()) {
    if (!rec.layer.spec.visible || !ms.linked(rec.layer)) continue;
    for (const f of rec.built.features) if (sel.has(f.get("row"))) extend(ext, f.getGeometry()!.getExtent());
    for (const p of rec.built.points) if (sel.has(p[2])) extend(ext, [p[0], p[1], p[0], p[1]]);
  }
  if (isEmpty(ext)) return false;
  map.getView().fit(near(ext), { padding: [60, 60, 60, 60], maxZoom: 15, duration: 300 });
  return true;
}

/** 次に層ができたら全体に寄せる（ノートを開いたときなど）。 */
export const fitWhenReady = () => { fitPending = true; };

/** 地図の大きさを測り直す（画面を出したとき）。寄せる予定があれば寄せる。 */
export function updateSize(): void {
  if (!map) return;
  map.updateSize();
  // OpenLayers も自分で大きさを測り直すので、前の大きさではなく寄せたときの大きさと比べる
  refitIfResized();
  if (fitPending && hasSize()) fitAll(false);
}

// ---- 保存 ----------------------------------------------------------------------------------------

const textOf = (html: string) => {
  const d = document.createElement("div");
  d.innerHTML = html;
  return (d.textContent ?? "").replace(/\s+/g, " ").trim();
};

/** 地図の今の絵（凡例と背景地図の出典を左下・右下に描く）。背景地図が画像にできなければ null。 */
function mapCanvas(marks = true): Promise<HTMLCanvasElement | null> {
  return new Promise((res) => {
    if (!map) return res(null);
    map.once("rendercomplete", () => {
      const size = map!.getSize()!;
      const dpr = window.devicePixelRatio || 1;
      const out = document.createElement("canvas");
      out.width = Math.round(size[0] * dpr);
      out.height = Math.round(size[1] * dpr);
      const ctx = out.getContext("2d")!;
      ctx.fillStyle = surface();
      ctx.fillRect(0, 0, out.width, out.height);
      for (const canvas of map!.getViewport()!.querySelectorAll<HTMLCanvasElement>(".ol-layer canvas, canvas.ol-layer")) {
        if (!canvas.width) continue;
        const parent = canvas.parentNode as HTMLElement;
        const opacity = parent.style.opacity || canvas.style.opacity;
        ctx.globalAlpha = opacity === "" ? 1 : Number(opacity);
        const m = /^matrix\(([^(]*)\)$/.exec(canvas.style.transform);
        const matrix = m ? m[1].split(",").map(Number) : [parseFloat(canvas.style.width) / canvas.width, 0, 0, parseFloat(canvas.style.height) / canvas.height, 0, 0];
        ctx.setTransform(matrix[0] * dpr, matrix[1] * dpr, matrix[2] * dpr, matrix[3] * dpr, matrix[4] * dpr, matrix[5] * dpr);
        ctx.drawImage(canvas, 0, 0);
      }
      ctx.globalAlpha = 1;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawLegend(ctx, size);
      if (marks) drawCorners(ctx, levelOf(ms.usedOnMap()), size[0], size[1], creditText() ? 18 : 0);
      try {
        ctx.getImageData(0, 0, 1, 1);
        res(out);
      } catch {
        status(
          mikage.on
            ? "背景地図のタイルは画像化不可。背景地図を「なし」にして保存"
            : "背景地図のタイルは画像化不可（タイルのサーバーが CORS を許可していない）。MIKAGE から起動するか、背景地図を「なし」にして保存",
          "bad",
        );
        res(null);
      }
    });
    map.renderSync();
  });
}

/** 地図を PNG に（凡例と背景地図の出典つき）。 */
export async function exportPng(name = `地図_${fileStamp()}.png`): Promise<void> {
  const c = await mapCanvas();
  if (c) await saveCanvas(name, c, { what: "web-map", used: ms.usedOnMap() });
}

/** 地図を PowerPoint に（凡例つきの画像を 1 枚に。機密区分は PowerPoint の文字で）。 */
export async function exportPptx(): Promise<void> {
  const c = await mapCanvas(false);
  if (!c) return;
  const shown = ms.layers.value.filter((l) => l.spec.visible);
  const w = ms.timeWindow.value;
  const credit = creditText();
  const sub = [shown.map((l) => l.spec.name).join("・"), w ? `時間 ${timeText(w[0], true)} 〜 ${timeText(w[1], true)}` : ""].filter(Boolean).join("・");
  const { PPTX_TYPE, pictureDeck, pptxBytes } = await pptxMaker();
  const pptx = pictureDeck(c.toDataURL("image/png"), c.width, c.height, { title: "地図", subtitle: sub, note: sourceNote(S.fileName, credit ? `背景地図: ${credit}` : ""), level: levelOf(ms.usedOnMap()) });
  const bytes = await pptxBytes(pptx);
  saveBlob(`地図_${fileStamp()}.pptx`, new Blob([bytes as BlobPart], { type: PPTX_TYPE }), { what: "web-map", used: ms.usedOnMap() });
}

/** 背景地図の出典（右下に書く）。 */
const creditText = (): string => (base ? textOf(ms.baseMaps().find((b) => b.id === baseFor)?.attributions ?? "") : "");

function drawLegend(ctx: CanvasRenderingContext2D, size: number[]): void {
  const legs = legends.value;
  const credit = creditText();
  ctx.font = "12px system-ui, sans-serif";
  const lines: [string, string | null, boolean, IconSpec?][] = [];
  for (const l of legs) {
    lines.push([`${l.name}（${l.draw}）`, null, true]);
    for (const [c, t, icon] of l.items.slice(0, 8)) lines.push([t, c, false, icon]);
    if (l.heat) lines.push(["少ない → 多い", "#338ced", false]);
  }
  const w = Math.min(size[0] - 20, Math.max(120, ...lines.map(([t, c]) => ctx.measureText(t).width + (c ? 22 : 0))) + 16);
  const h = lines.length * 17 + 10;
  if (lines.length) {
    ctx.fillStyle = withAlpha(surface(), 0.88);
    ctx.fillRect(8, size[1] - h - 8, w, h);
    lines.forEach(([t, c, head, icon], i) => {
      const y = size[1] - h - 8 + 18 + i * 17;
      ctx.font = head ? "600 12px system-ui, sans-serif" : "12px system-ui, sans-serif";
      let x = 16;
      if (icon && c) {
        drawMark(ctx, icon, x + 6, y - 4, 6, { fill: c, edge: surface() });
        x += 20;
      } else if (c) {
        ctx.fillStyle = c;
        ctx.fillRect(x, y - 10, 12, 12);
        x += 20;
      }
      ctx.fillStyle = ink();
      ctx.fillText(t, x, y);
    });
  }
  if (credit) {
    ctx.font = "11px system-ui, sans-serif";
    const cw = ctx.measureText(credit).width + 10;
    ctx.fillStyle = withAlpha(surface(), 0.85);
    ctx.fillRect(size[0] - cw - 4, size[1] - 20, cw, 16);
    ctx.fillStyle = ink();
    ctx.fillText(credit, size[0] - cw + 1, size[1] - 8);
  }
}

/** 層を GeoJSON に（行の列を属性に。形状の WKT の列は入れない）。 */
export function geojsonOf(id: number): string | null {
  const rec = recs.get(id);
  if (!rec) return null;
  const { columns, rows } = rec.layer.data;
  const keep = columns.map((c, i) => [c, i] as const).filter(([, i]) => !rows.slice(0, 50).some((r) => typeof r[i] === "string" && WKT_LIKE.test(r[i] as string)));
  const attrs = (i: number) => Object.fromEntries(keep.map(([c, k]) => [c, rows[i][k]]));
  let features: Feature[];
  const s = rec.layer.spec;
  if (s.draw === "grid") features = cellFeatures(gridCells(rec, true)).map((f) => new Feature({ geometry: f.getGeometry(), count: f.get("count"), value: f.get("value") }));
  else if (s.draw === "heat") features = rec.built.points.map((p) => new Feature({ geometry: new Point([p[0], p[1]]), ...attrs(p[2]) }));
  else features = rec.built.features.filter((f) => !f.get("vertex")).map((f) => new Feature({ geometry: f.getGeometry(), ...attrs(f.get("row")), ...(f.get("seg") ? { GAP: Boolean(f.get("gap")) } : {}) }));
  return new GeoJSON().writeFeatures(features, { featureProjection: "EPSG:3857", dataProjection: "EPSG:4326", decimals: 7 });
}

/** テスト用: 今の層の描いた形の数。 @public */
export function counts(): Record<string, number> {
  return Object.fromEntries([...recs.values()].map((r) => [r.layer.spec.name, r.layer.spec.draw === "grid" ? r.cells?.length ?? 0 : r.layer.spec.draw === "heat" ? heatPoints(r).length : r.built.features.filter((f) => !r.timed || inWindow(f.get("t"), f.get("t0"))).length]));
}
/** テスト用: 今の縮尺でラベルを出す文字（重なりを間引く前）。 @public */
export function labelTexts(name: string): string[] {
  const rec = [...recs.values()].find((r) => r.layer.spec.name === name);
  const layer = rec?.labels as VectorLayer | undefined;
  const style = layer?.getStyleFunction();
  if (!layer || !style || !layer.getVisible()) return [];
  const resolution = map!.getView().getResolution()!;
  return layer.getSource()!.getFeatures().flatMap((f) => { const s = style(f, resolution) as Style | undefined; return s ? [String(s.getText()!.getText())] : []; });
}
