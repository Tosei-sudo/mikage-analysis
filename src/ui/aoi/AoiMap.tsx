// 「地図で描く」: 小さな地図に AOI の形（多角形・四角・点）を描くか、見えている範囲を取る。結果は WKT（IN_AOI の並びの 1 つずつ）。
// 選んである AOI は薄く重ねる。背景地図は地図の画面と同じ選び方。
import { useEffect, useRef, useState } from "react";
import { Undo2Icon } from "lucide-react";
import OlMap from "ol/Map";
import View from "ol/View";
import Feature from "ol/Feature";
import WKT from "ol/format/WKT";
import MultiPolygon from "ol/geom/MultiPolygon";
import type Geometry from "ol/geom/Geometry";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import Draw, { createBox } from "ol/interaction/Draw";
import VectorLayer from "ol/layer/Vector";
import type BaseLayer from "ol/layer/Base";
import VectorSource from "ol/source/Vector";
import { defaults as defaultControls } from "ol/control/defaults";
import ScaleLine from "ol/control/ScaleLine";
import { isEmpty } from "ol/extent";
import { fromLonLat, toLonLat } from "ol/proj";
import { Circle as CircleStyle, Fill, Stroke, Style } from "ol/style";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { InlineField, Note, Notice } from "@/components/app";
import { splitBox } from "../../dash/aoi";
import { baseLayer } from "../../map/basemap";
import { baseWay } from "../../map/base-way";
import { lonLatBox, lonLatRings } from "../../map/world";
import * as ms from "../map/state";

type Tool = "polygon" | "box" | "point";
const TOOLS: [Tool, string, string][] = [
  ["polygon", "多角形", "地図のクリックで頂点を追加、ダブルクリックで終了"],
  ["box", "四角", "対角の 2 点をクリック"],
  ["point", "点", "地図をクリックした位置に点を追加（「周り n km」と組み合わせて使用）"],
];

const format = new WKT();
const read = (wkt: string): Geometry | null => {
  try {
    return format.readGeometry(wkt, { dataProjection: "EPSG:4326", featureProjection: "EPSG:3857" });
  } catch {
    return null;
  }
};
const num = (v: number) => String(Number(v.toFixed(5)));
const ringText = (r: [number, number][]) => `(${[...r, r[0]].map(([x, y]) => `${num(x)} ${num(y)}`).join(", ")})`;
const polygonsText = (rings: [number, number][][]) => (rings.length === 1 ? `POLYGON(${ringText(rings[0])})` : `MULTIPOLYGON(${rings.map((r) => `(${ringText(r)})`).join(", ")})`);

/** 描いた形 → WKT（経度・緯度。日付変更線をまたげば 2 つに切る）。 */
function wktOf(g: Geometry): string {
  if (g instanceof Point) {
    const [x, y] = toLonLat(g.getCoordinates());
    return `POINT(${num(x)} ${num(y)})`;
  }
  const outer = g instanceof MultiPolygon ? g.getCoordinates().map((p) => p[0]) : [(g as Polygon).getCoordinates()[0] ?? []];
  const rings = outer.flatMap((r) => lonLatRings(r)).filter((r) => r.length >= 3);
  return rings.length ? polygonsText(rings) : "";
}

const COLOR = "#f97316";
const drawn = new Style({
  stroke: new Stroke({ color: COLOR, width: 2 }), fill: new Fill({ color: "rgba(249,115,22,0.15)" }),
  image: new CircleStyle({ radius: 6, stroke: new Stroke({ color: COLOR, width: 2 }), fill: new Fill({ color: "rgba(249,115,22,0.4)" }) }),
});
const others = new Style({
  stroke: new Stroke({ color: "#2563eb", width: 1.5, lineDash: [6, 4] }), fill: new Fill({ color: "rgba(37,99,235,0.08)" }),
  image: new CircleStyle({ radius: 5, stroke: new Stroke({ color: "#2563eb", width: 1.5 }), fill: new Fill({ color: "rgba(37,99,235,0.2)" }) }),
});

/** 前に見ていた所（次に開いたときも）。 */
let seen: { center: number[]; zoom: number } | null = null;

interface Props {
  /** はじめから描いてある形（直すとき）。 */
  shapes: string[];
  /** ほかに選んである AOI の形。 */
  context: string[];
  /** 使う形（WKT）。 */
  onDone: (wkts: string[]) => void;
}

export function AoiMap({ onClose, ...props }: Props & { onClose: () => void }) {
  const cancel = useRef<() => boolean>(() => false);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      {/* 描いている途中の Esc は、描くのをやめるだけ */}
      <DialogContent className="aoiMap sm:max-w-4xl" onEscapeKeyDown={(e) => { if (cancel.current()) e.preventDefault(); }}>
        <Body {...props} cancel={cancel} />
      </DialogContent>
    </Dialog>
  );
}

/** 中身（地図は、ダイアログが画面に出てから作る）。cancel: 描いている途中なら、やめて true。 */
function Body({ shapes, context, onDone, cancel }: Props & { cancel: { current: () => boolean } }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<OlMap | null>(null);
  const source = useRef(new VectorSource<Feature<Geometry>>());
  const [tool, setTool] = useState<Tool>("polygon");
  const [count, setCount] = useState(shapes.length);
  const [problem, setProblem] = useState("");
  const base = ms.baseMap.value;
  useEffect(() => {
    const src = source.current;
    src.clear();
    for (const s of shapes) {
      const g = read(s);
      if (g) src.addFeature(new Feature(g));
    }
    const around = new VectorSource({ features: context.map(read).filter((g): g is Geometry => g !== null).map((g) => new Feature(g)) });
    const m = new OlMap({
      target: box.current!,
      controls: defaultControls({ rotate: false, attributionOptions: { collapsible: true } }).extend([new ScaleLine()]),
      view: new View({ center: seen?.center ?? fromLonLat([137.5, 37.5]), zoom: seen?.zoom ?? 5, maxZoom: 21, showFullExtent: true }),
      layers: [new VectorLayer({ source: around, style: others, zIndex: 2 }), new VectorLayer({ source: src, style: drawn, zIndex: 3 })],
    });
    map.current = m;
    m.updateSize();
    const ext = src.isEmpty() ? around.getExtent() : src.getExtent();
    if (ext && !isEmpty(ext)) m.getView().fit(ext, { padding: [40, 40, 40, 40], maxZoom: 13 });
    const tell = () => setCount(src.getFeatures().length);
    src.on(["addfeature", "removefeature", "clear"], tell);
    tell();
    const ro = new ResizeObserver(() => m.updateSize());
    ro.observe(box.current!);
    return () => {
      const v = m.getView();
      seen = { center: v.getCenter() ?? fromLonLat([137.5, 37.5]), zoom: v.getZoom() ?? 5 };
      ro.disconnect();
      m.setTarget(undefined);
      m.dispose();
      map.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // 背景地図
  useEffect(() => {
    let layer: BaseLayer | null = null;
    let gone = false;
    const b = ms.baseMaps().find((x) => x.id === base);
    setProblem("");
    if (b) {
      void (async () => {
        try {
          const l = await baseLayer(b, await baseWay(b));
          if (gone || !map.current) return;
          layer = l;
          l.setZIndex(0);
          map.current.getLayers().insertAt(0, l);
        } catch (e) {
          if (!gone) setProblem(`背景地図「${b.label}」の取得に失敗: ${(e as Error).message}`);
        }
      })();
    }
    return () => {
      gone = true;
      if (layer) map.current?.removeLayer(layer);
    };
  }, [base]);
  // 描く道具
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const d = new Draw({
      type: tool === "point" ? "Point" : tool === "box" ? "Circle" : "Polygon", source: source.current, stopClick: true, style: drawn,
      ...(tool === "box" ? { geometryFunction: createBox() } : {}),
    });
    m.addInteraction(d);
    let busy = false;
    d.on("drawstart", () => { busy = true; });
    d.on("drawend", () => { busy = false; });
    d.on("drawabort", () => { busy = false; });
    cancel.current = () => {
      if (!busy) return false;
      d.abortDrawing();
      return true;
    };
    return () => {
      cancel.current = () => false;
      m.removeInteraction(d);
    };
  }, [tool, cancel]);
  const now = () => source.current.getFeatures().map((f) => wktOf(f.getGeometry()!)).filter(Boolean);
  const view = (): string => {
    const m = map.current!;
    const boxes = splitBox(lonLatBox(m.getView().calculateExtent(m.getSize())));
    return polygonsText(boxes.map(([w, s, e, n]) => [[w, s], [e, s], [e, n], [w, n]]));
  };
  const undo = () => {
    const list = source.current.getFeatures();
    // 描いた順は番号（ol_uid）の順
    const last = [...list].sort((a, b) => Number((a as unknown as { ol_uid?: string }).ol_uid ?? 0) - Number((b as unknown as { ol_uid?: string }).ol_uid ?? 0)).at(-1);
    if (last) source.current.removeFeature(last);
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>地図で AOI を描く</DialogTitle>
        <DialogDescription>{TOOLS.find(([k]) => k === tool)![2]}。複数の形も可能（いずれかに重なる記録が対象）</DialogDescription>
      </DialogHeader>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup type="single" variant="outline" size="sm" value={tool} aria-label="描く形" onValueChange={(v) => { if (v) setTool(v as Tool); }}>
          {TOOLS.map(([k, label, tip]) => <ToggleGroupItem key={k} value={k} title={tip} className="px-3 text-xs">{label}</ToggleGroupItem>)}
        </ToggleGroup>
        <Button variant="outline" size="xs" disabled={!count} onClick={undo}><Undo2Icon />1 つ取り消し</Button>
        <Button variant="outline" size="xs" disabled={!count} onClick={() => source.current.clear()}>すべて消去</Button>
        <InlineField label="背景地図" className="ml-auto">
          <NativeSelect size="sm" value={base} onChange={(e) => ms.chooseBaseMap(e.target.value)}>
            <NativeSelectOption value="">なし</NativeSelectOption>
            {ms.baseMaps().map((b) => <NativeSelectOption key={b.id} value={b.id}>{b.label}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
      </div>
      {problem ? <Notice tone="warn">{problem}</Notice> : null}
      <div ref={box} className="aoiMapBox h-[55vh] min-h-64 w-full cursor-crosshair overflow-hidden rounded-md border bg-muted" />
      <DialogFooter className="items-center">
        {context.length ? <Note className="mr-auto">青い破線は選択中の他の AOI</Note> : null}
        <Button variant="outline" size="sm" onClick={() => onDone([...now(), view()])}>表示中の範囲を使用</Button>
        <Button size="sm" disabled={!count && !shapes.length} onClick={() => onDone(now())}>{count || !shapes.length ? "描いた形を使用" : "形を消去"}</Button>
      </DialogFooter>
    </>
  );
}
