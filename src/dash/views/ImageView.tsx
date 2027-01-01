// 表示の部品「画像を見る」（A13）: 地図のパネルに画像そのもの。画素は MIKAGE が GDAL で読み、MIKAGE の画像補正で
// 補正した PNG のタイル（mikage/view/image_view/tile）。2 時期のスワイプ・押した点（範囲）のスペクトルのグラフ・
// 影から高さ・「観測記録の作成」のための「クリック記録」（recording.ts）。絵はブラウザに残さない（Blob → object URL、読んだら revoke）。大画面では画像だけ（MIKAGE に頼る操作は隠す）。
// 計算は image-view.ts（単体テスト）。
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import OlMap from "ol/Map";
import View from "ol/View";
import TileLayer from "ol/layer/Tile";
import VectorLayer from "ol/layer/Vector";
import VectorSource from "ol/source/Vector";
import XYZ from "ol/source/XYZ";
import TileState from "ol/TileState";
import type ImageTile from "ol/ImageTile";
import type Tile from "ol/Tile";
import Feature from "ol/Feature";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import LineString from "ol/geom/LineString";
import DragBox from "ol/interaction/DragBox";
import DoubleClickZoom from "ol/interaction/DoubleClickZoom";
import { defaults as defaultControls } from "ol/control/defaults";
import ScaleLine from "ol/control/ScaleLine";
import { fromLonLat, toLonLat, transformExtent } from "ol/proj";
import { intersects } from "ol/extent";
import { getRenderPixel } from "ol/render";
import type RenderEvent from "ol/render/Event";
import type BaseLayer from "ol/layer/Base";
import { Circle as CircleStyle, Fill, Stroke, Style, Text } from "ol/style";
import {
  ClipboardPenIcon, CrosshairIcon, DownloadIcon, ExpandIcon, HandIcon, RotateCcwIcon, RulerIcon, SlidersHorizontalIcon, SquareDashedIcon, TagIcon, Trash2Icon, XIcon,
} from "lucide-react";
import { Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Slider } from "@/components/ui/slider";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Toggle } from "@/components/ui/toggle";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Input } from "@/components/ui/input";
import { baseLayer } from "../../map/basemap";
import { baseWay } from "../../map/base-way";
import * as ms from "../../ui/map/state";
import { returned } from "../../core/link";
import { MIKAGE_GONE } from "../../core/mikage";
import { timeText } from "../../core/zone";
import { copyText, fileStamp, safeName, saveCsv } from "../../export/save";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import type { Panel } from "../model";
import * as rec from "../recording";
import { boardFeatures, sketchFeatures } from "./record-marks";
import { panelSource } from "../used";
import { viewState } from "../views";
import {
  type ImageViewState, type OpenLayer, type Opened, type Op, type Preset, type ShadowLine, type SpectrumLine, type Sun, type BandStat,
  SLIDERS, addLine, axisRange, defaultBands, firstOps, formatMetres, formatValue, hasDra, imageOpts, maxZoomFor, measureShadow, openedText,
  optsOf, pointStats, setSlider, shadowAzimuth, sliderValue, snapToShadow, sourceOf, spectrumCsv, sunText, withDra, heightFromShadow,
  geodesicMetres,
} from "./image-view";

type Tool = "pan" | "record" | "point" | "box" | "shadow";
type Look = { key: string; black: number[]; white: number[]; dra: boolean; eight: boolean };
/** 開いた 1 枚（手前・比べる画像）。 */
interface Shown {
  key: string;
  opened: Opened;
  bands: number[];
  noData: number[];
}

const BOX_DELAY = 450;
/** 窓口が開いた画像を忘れたときの答え（ほかで多くの画像を開いた。image_view.py の _handle）。 */
const FORGOTTEN = "画像の再表示が必要";

/** 画像の窓口の答えの値（null・数でないものは null）。 */
const nums = (v: unknown): (number | null)[] => (Array.isArray(v) ? v.map((x) => (typeof x === "number" && Number.isFinite(x) ? x : null)) : []);

/** 窓口のタイルを読む XYZ（URL は「look|z|x|y」の名札。読み方は blob。外にはつながない）。 */
function tileSource(look: string, maxZoom: number, blob: ViewProps["blob"], failed: (why: string) => void): XYZ {
  return new XYZ({
    maxZoom,
    transition: 0,
    tileUrlFunction: (c) => `${look}|${c[0]}|${c[1]}|${c[2]}`,
    tileLoadFunction: (tile: Tile, src: string) => {
      const [, z, x, y] = src.split("|");
      const img = (tile as ImageTile).getImage() as HTMLImageElement;
      blob("tile", { look, z, x, y }).then((b) => {
        const url = URL.createObjectURL(b);
        img.onload = () => URL.revokeObjectURL(url);
        img.onerror = () => { URL.revokeObjectURL(url); tile.setState(TileState.ERROR); };
        img.src = url;
      }).catch((e: Error) => {
        tile.setState(TileState.ERROR);
        failed(e.message);
      });
    },
  });
}

const markStyle = (color: string, label: string) => new Style({
  image: new CircleStyle({ radius: 5, fill: new Fill({ color }), stroke: new Stroke({ color: "#fff", width: 1.5 }) }),
  stroke: new Stroke({ color, width: 2 }),
  fill: new Fill({ color: "rgba(255,255,255,0.08)" }),
  text: label ? new Text({ text: label, offsetY: -12, font: "600 12px sans-serif", fill: new Fill({ color }), stroke: new Stroke({ color: "#fff", width: 3 }) }) : undefined,
});
const SHADOW = "#f5a524";
const shadowStyle = (label: string) => [
  new Style({ stroke: new Stroke({ color: "rgba(0,0,0,0.55)", width: 4 }) }),
  new Style({
    stroke: new Stroke({ color: SHADOW, width: 2 }),
    text: label ? new Text({ text: label, placement: "line", overflow: true, font: "600 12px sans-serif", fill: new Fill({ color: "#fff" }), stroke: new Stroke({ color: "#000", width: 3 }), offsetY: -10 }) : undefined,
  }),
];
const footStyle = new Style({ image: new CircleStyle({ radius: 4, fill: new Fill({ color: SHADOW }), stroke: new Stroke({ color: "#000", width: 1 }) }) });
const outlineStyle = new Style({ stroke: new Stroke({ color: "rgba(62,123,250,0.9)", width: 1.5, lineDash: [6, 4] }) });

/** 画像の選び方の 1 つ（select の値は "image:<id>"・"layer:<id>"）。 */
interface Choice { key: string; label: string }

export function ImageView({ p, state, targets, opts: rawOpts, wall, call, blob }: ViewProps) {
  const st = state as unknown as ImageViewState | null;
  const presets = useMemo<Preset[]>(() => (Array.isArray(st?.presets) ? st.presets : []), [st]);
  const opts = useMemo(() => imageOpts(rawOpts), [rawOpts]);
  const target = targets[0]?.id ?? "";

  // ---- 画像の選び方 ----
  const [layers, setLayers] = useState<OpenLayer[]>([]);
  const [layersWhy, setLayersWhy] = useState("");
  const [recent, setRecent] = useState<Choice[]>([]);
  const [mainKey, setMainKey] = useState(target ? `image:${target}` : "");
  const [file, setFile] = useState(0);
  const [compareKey, setCompareKey] = useState("");
  useEffect(() => { if (target) { setMainKey(`image:${target}`); setFile(0); } }, [target]);
  const loadLayers = () => {
    call<{ layers: OpenLayer[]; why: string }>("layers").then((a) => { setLayers(a.layers); setLayersWhy(a.why); }).catch((e: Error) => setLayersWhy(e.message));
  };
  // QGIS で開いている画像: 開いたときと、QGIS からこの画面に戻ったとき
  useEffect(() => {
    if (wall) return;
    loadLayers();
    window.addEventListener("focus", loadLayers);
    return () => window.removeEventListener("focus", loadLayers);
  }, [wall]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- 開いた画像・補正 ----
  const [main, setMain] = useState<Shown | null>(null);
  const [compare, setCompare] = useState<Shown | null>(null);
  const [ops, setOps] = useState<Op[]>([]);
  const [firstLook, setFirstLook] = useState<{ ops: Op[]; preset: string }>({ ops: [], preset: "" });
  const [preset, setPreset] = useState("");
  const [busy, setBusy] = useState(0);
  const [problem, setProblem] = useState("");
  const [compareProblem, setCompareProblem] = useState("");
  const [lookProblem, setLookProblem] = useState("");
  const [tileProblem, setTileProblem] = useState("");
  const [viewBox, setViewBox] = useState("");
  const [mainLook, setMainLook] = useState<Look | null>(null);
  const [compareLook, setCompareLook] = useState<Look | null>(null);
  const [relook, setRelook] = useState(0);
  // 読めなかった画像を、もう一度開く
  const [reopen, setReopen] = useState(0);
  const [reopenCompare, setReopenCompare] = useState(0);

  async function open(key: string, index: number): Promise<Shown | null> {
    const src = sourceOf(key);
    if (!src) return null;
    const body = src.kind === "image" ? { image: src.id, file: index } : { layer: src.id };
    const opened = await call<Opened>("open", body);
    return { key, opened, bands: opened.look.bands.length ? opened.look.bands : defaultBands(opened.bands.length), noData: opened.look.noData };
  }

  /** 開いた画像について窓口に聞く。窓口が忘れていたら、同じ画像を開き直して（補正・バンドはそのまま）もう一度聞く。 */
  async function askOpened<T>(s: Shown, ask: (handle: string) => Promise<T>): Promise<T> {
    try {
      return await ask(s.opened.handle);
    } catch (e) {
      if (!(e as Error).message.includes(FORGOTTEN)) throw e;
      const again = await open(s.key, s.opened.file);
      if (!again) throw e;
      const handle = again.opened.handle;
      const put = (x: Shown | null) => (x && x.opened.handle === s.opened.handle ? { ...x, opened: { ...x.opened, handle } } : x);
      setMain(put);
      setCompare(put);
      return ask(handle);
    }
  }

  const remember = (key: string, o: Opened) => {
    const label = sourceOf(key)?.kind === "layer" ? `QGIS: ${o.name}` : `${o.image || o.name}${o.time !== null ? `（${timeText(o.time)}）` : ""}`;
    setRecent((r) => [{ key, label }, ...r.filter((x) => x.key !== key)].slice(0, 8));
  };

  useEffect(() => {
    let live = true;
    if (!mainKey) { setMain(null); setMainLook(null); return; }
    setBusy((n) => n + 1);
    setProblem("");
    open(mainKey, file).then((s) => {
      if (!live || !s) return;
      const first = firstOps(s.opened, presets, opts);
      setFirstLook(first);
      setOps(first.ops);
      setPreset(first.preset);
      setMain(s);
      remember(mainKey, s.opened);
      setSpectrum((lines) => (lines.length && sameBands(lines, s.opened.bands) ? lines : []));
    }).catch((e: Error) => { if (live) { setProblem(e.message); setMain(null); setMainLook(null); } })
      .finally(() => setBusy((n) => n - 1));
    return () => { live = false; };
  }, [mainKey, file, reopen]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let live = true;
    setCompareProblem("");
    if (!compareKey || compareKey === mainKey) { setCompare(null); setCompareLook(null); return; }
    setBusy((n) => n + 1);
    open(compareKey, 0).then((s) => { if (live && s) { setCompare(s); remember(compareKey, s.opened); } })
      .catch((e: Error) => { if (live) { setCompareProblem(`比較する画像: ${e.message}`); setCompare(null); setCompareLook(null); } })
      .finally(() => setBusy((n) => n - 1));
    return () => { live = false; };
  }, [compareKey, mainKey, reopenCompare]); // eslint-disable-line react-hooks/exhaustive-deps

  // 「編集…」ではじめの補正を変えた: 補正をいじっていなければ、見ている画像にもすぐ使う
  const firstKey = `${opts.preset}\n${opts.dra}`;
  const usedFirst = useRef(firstKey);
  useEffect(() => {
    if (usedFirst.current === firstKey) return;
    usedFirst.current = firstKey;
    if (!main) return;
    const first = firstOps(main.opened, presets, opts);
    if (JSON.stringify(ops) === JSON.stringify(firstLook.ops)) {
      setOps(first.ops);
      setPreset(first.preset);
    }
    setFirstLook(first);
  }, [firstKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // 補正を窓口に渡す（DRA は表示範囲の統計なので、地図を動かしたら頼み直す）
  const dra = hasDra(ops);
  const opsKey = JSON.stringify(ops);
  const lookFor = (s: Shown | null, set: (l: Look | null) => void) => {
    let live = true;
    if (!s) { set(null); return () => { live = false; }; }
    const t = window.setTimeout(() => {
      askOpened(s, (handle) => call<{ look: string; black: number[]; white: number[]; dra: boolean; eight: boolean }>("look", {
        handle, bands: s.bands, ops, noData: s.noData, ...(dra && viewBox ? { view: viewBox } : {}),
      })).then((a) => { if (live) { set({ key: a.look, black: a.black, white: a.white, dra: a.dra, eight: a.eight }); setTileProblem(""); setLookProblem(""); } })
        .catch((e: Error) => { if (live) setLookProblem(e.message); });
    }, 120);
    return () => { live = false; window.clearTimeout(t); };
  };
  const viewDep = dra ? viewBox : "";
  useEffect(() => lookFor(main, setMainLook), [main, opsKey, viewDep, relook]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => lookFor(compare, setCompareLook), [compare, opsKey, viewDep, relook]); // eslint-disable-line react-hooks/exhaustive-deps

  // MIKAGE につなぎ直した: 届かなかったものだけを聞き直す（選んだ画像・補正・見ている場所はそのまま）
  const back = returned.value;
  useEffect(() => {
    const gone = (why: string) => why.includes(MIKAGE_GONE);
    if (gone(layersWhy)) loadLayers();
    if (gone(problem)) {
      setProblem("");
      if (!main) setReopen((n) => n + 1);
    }
    if (gone(compareProblem)) setReopenCompare((n) => n + 1);
    if (gone(lookProblem) || gone(tileProblem)) setRelook((n) => n + 1);
  }, [back]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- 地図 ----
  const host = useRef<HTMLDivElement>(null);
  const mapRef = useRef<OlMap | null>(null);
  const layersRef = useRef<{ base: BaseLayer | null; main: TileLayer<XYZ>; compare: TileLayer<XYZ>; outline: VectorSource; marks: VectorSource; sketch: VectorSource; records: VectorLayer<VectorSource> } | null>(null);
  const [swipe, setSwipe] = useState(50);
  const [vertical, setVertical] = useState(true);
  const swipeRef = useRef({ at: 50, vertical: true });
  swipeRef.current = { at: swipe, vertical };

  useEffect(() => {
    if (!host.current) return;
    const outline = new VectorSource();
    const marks = new VectorSource();
    const sketch = new VectorSource();
    // 観測記録の印（名札は重なれば間引く）
    const records = new VectorLayer({ source: new VectorSource(), zIndex: 6, declutter: true });
    const mainLayer = new TileLayer<XYZ>({ zIndex: 1 });
    const compareLayer = new TileLayer<XYZ>({ zIndex: 2, className: "imageCompare" });
    const clip = (e: RenderEvent) => {
      const ctx = e.context as CanvasRenderingContext2D | undefined;
      const map = mapRef.current;
      if (!ctx || !map) return;
      const [w, h] = map.getSize() ?? [0, 0];
      const { at, vertical: v } = swipeRef.current;
      const a = getRenderPixel(e, [0, 0]);
      const b = getRenderPixel(e, v ? [(w * at) / 100, 0] : [0, (h * at) / 100]);
      const c = getRenderPixel(e, v ? [(w * at) / 100, h] : [w, (h * at) / 100]);
      const d = getRenderPixel(e, v ? [0, h] : [w, 0]);
      ctx.save();
      ctx.beginPath();
      if (v) { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(d[0], d[1]); } else { ctx.moveTo(a[0], a[1]); ctx.lineTo(d[0], d[1]); ctx.lineTo(c[0], c[1]); ctx.lineTo(b[0], b[1]); }
      ctx.closePath();
      ctx.clip();
    };
    compareLayer.on("prerender", clip);
    compareLayer.on("postrender", (e) => (e.context as CanvasRenderingContext2D | undefined)?.restore());
    const map = new OlMap({
      target: host.current,
      layers: [mainLayer, compareLayer, new VectorLayer({ source: outline, style: outlineStyle, zIndex: 3 }),
        new VectorLayer({ source: marks, zIndex: 4 }), new VectorLayer({ source: sketch, zIndex: 7 }), records],
      view: new View({ center: fromLonLat([139.7, 35.7]), zoom: 5, maxZoom: 24 }),
      controls: defaultControls({ attribution: true, rotate: false }).extend([new ScaleLine()]),
    });
    mapRef.current = map;
    layersRef.current = { base: null, main: mainLayer, compare: compareLayer, outline, marks, sketch, records };
    let t = 0;
    map.on("moveend", () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => {
        const size = map.getSize();
        if (!size) return;
        const e = transformExtent(map.getView().calculateExtent(size), "EPSG:3857", "EPSG:4326");
        setViewBox(e.map((v) => v.toFixed(6)).join(","));
      }, BOX_DELAY);
    });
    const ro = new ResizeObserver(() => map.updateSize());
    ro.observe(host.current);
    return () => {
      window.clearTimeout(t);
      ro.disconnect();
      map.setTarget(undefined);
      mapRef.current = null;
      layersRef.current = null;
    };
  }, []);

  // 背景地図（パネルの見え方。"" は地図の画面と同じ、"-" はなし）
  const baseId = opts.base === "-" ? "" : opts.base || ms.baseMap.value;
  const [baseProblem, setBaseProblem] = useState("");
  useEffect(() => {
    const map = mapRef.current;
    const L = layersRef.current;
    if (!map || !L) return;
    let live = true;
    if (L.base) map.removeLayer(L.base);
    L.base = null;
    const b = ms.baseMaps().find((x) => x.id === baseId);
    setBaseProblem("");
    if (!b) return;
    (async () => {
      try {
        const layer = await baseLayer(b, await baseWay(b));
        if (!live || !layersRef.current) return;
        layer.setZIndex(0);
        layersRef.current.base = layer;
        map.getLayers().insertAt(0, layer);
      } catch (e) {
        if (live) setBaseProblem(`背景地図「${b.label}」の取得に失敗: ${(e as Error).message}`);
      }
    })();
    return () => { live = false; };
  }, [baseId]);

  // タイルの層
  const tileFailed = (why: string) => {
    if (why.includes("表示の設定が古い")) setRelook((n) => n + 1);
    else setTileProblem(why);
  };
  useEffect(() => {
    const L = layersRef.current;
    if (!L) return;
    const put = (layer: TileLayer<XYZ>, s: Shown | null, look: Look | null) => {
      if (!s || !look) { layer.setSource(null); return; }
      const ext = transformExtent(s.opened.box, "EPSG:4326", "EPSG:3857");
      layer.setExtent(ext);
      layer.setSource(tileSource(look.key, maxZoomFor(s.opened.resolution, (s.opened.box[1] + s.opened.box[3]) / 2), blob, tileFailed));
    };
    put(L.main, main, mainLook);
    put(L.compare, compare, compareLook);
  }, [main, mainLook, compare, compareLook]); // eslint-disable-line react-hooks/exhaustive-deps

  // 画像の外形
  useEffect(() => {
    const L = layersRef.current;
    if (!L) return;
    L.outline.clear();
    for (const s of [main, compare]) {
      if (!s?.opened.footprint?.length) continue;
      L.outline.addFeature(new Feature(new Polygon([s.opened.footprint.map((p) => fromLonLat(p))])));
    }
  }, [main, compare]);

  // はじめの画像は全体を表示。次からは、見ている範囲が画像にかかっていればそのまま（2 時期を同じ場所で見比べる）
  const shownKey = main ? `${main.key}|${main.opened.file}` : ""; // 開き直し（窓口が忘れた）では変わらない
  const fitted = useRef(false);
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !main) return;
    const ext = transformExtent(main.opened.box, "EPSG:4326", "EPSG:3857");
    const size = map.getSize();
    const now = size ? map.getView().calculateExtent(size) : null;
    if (!fitted.current || !now || !intersects(now, ext)) map.getView().fit(ext, { padding: [16, 16, 16, 16], maxZoom: 20 });
    fitted.current = true;
  }, [shownKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const fit = () => {
    const map = mapRef.current;
    if (map && main) map.getView().fit(transformExtent(main.opened.box, "EPSG:4326", "EPSG:3857"), { padding: [16, 16, 16, 16], maxZoom: 20, duration: 200 });
  };

  // ---- 道具: スペクトル・影から高さ ----
  const [tool, setTool] = useState<Tool>("pan");
  const [spectrum, setSpectrum] = useState<SpectrumLine[]>([]);
  const [shadows, setShadows] = useState<ShadowLine[]>([]);
  const [foot, setFoot] = useState<[number, number] | null>(null);
  const [live, setLive] = useState<{ shadow: number; height: number | null } | null>(null);
  const [sun, setSun] = useState<{ sun: Sun | null; time: number | null; why: string } | null>(null);
  const [manual, setManual] = useState("");
  const [snap, setSnap] = useState(true);
  const scene = useMemo<rec.Scene | null>(() => {
    const id = main ? main.opened.record || main.opened.image : "";
    return main && id ? { id, name: main.opened.image || main.opened.name, catalog: main.opened.catalog, time: main.opened.time, handle: main.opened.handle } : null;
  }, [main]);
  const toolRef = useRef({ tool, main, foot, sun, manual, snap, scene });
  toolRef.current = { tool, main, foot, sun, manual, snap, scene };
  const effectiveSun = (): Sun | null => {
    const m = Number(toolRef.current.manual);
    if (toolRef.current.manual.trim() && Number.isFinite(m) && m > 0 && m < 90) return { elevation: m, azimuth: toolRef.current.sun?.sun?.azimuth ?? null, origin: "manual" };
    return toolRef.current.sun?.sun ?? null;
  };

  // 画像が変われば太陽も変わる
  useEffect(() => { setSun(null); setFoot(null); setLive(null); layersRef.current?.sketch.clear(); }, [shownKey]);
  useEffect(() => { if (tool !== "shadow") { setFoot(null); setLive(null); layersRef.current?.sketch.clear(); } }, [tool]);

  // ---- 道具: クリック記録（部品「観測記録の作成」のあるダッシュボードで） ----
  const taker = !wall && rec.takers.value.length > 0;
  const recordOn = rec.clicking.value;
  const board = rec.board.value;
  const placed = rec.placed.value;
  const count = rec.count.value;
  const [showMarks, setShowMarks] = useState(true);
  const boardHere = rec.isFor(board, scene) ? board : null;
  const placedHere = placed && placed.scene.id === scene?.id ? placed : null;
  /** 入力が別の画像のまま（入力中の記録がある）。 */
  const elsewhere = tool === "record" && scene && board && !boardHere;
  // 道具と「クリック記録」の入・切をそろえる（部品の「画像で測る」からも入る。どのパネルで切っても切れる）
  const chooseTool = (t: Tool) => {
    setTool(t);
    if (t === "record") rec.clicking.value = true;
    else if (tool === "record") rec.stop();
  };
  useEffect(() => { if (taker) setTool((t) => (recordOn ? "record" : t === "record" ? "pan" : t)); }, [recordOn, taker]);
  useEffect(() => { if (!taker) setTool((t) => (t === "record" ? "pan" : t)); }, [taker]);
  useEffect(() => { if (tool === "record" && scene) rec.asked.value = scene; }, [tool, scene]);
  useEffect(() => () => { if (toolRef.current.tool === "record") rec.stop(); }, []);
  useEffect(() => {
    const layer = layersRef.current?.records;
    const source = layer?.getSource();
    if (!source) return;
    source.clear();
    if (boardHere) for (const f of boardFeatures(boardHere, showMarks)) source.addFeature(f);
  }, [boardHere, showMarks]);
  useEffect(() => {
    if (tool !== "record") return;
    const map = mapRef.current;
    const sk = layersRef.current?.sketch;
    if (!map || !sk) return;
    const draw = (at: rec.Place | null) => {
      sk.clear();
      if (placedHere && !(placedHere.done && boardHere?.form)) for (const f of sketchFeatures(placedHere, count, at)) sk.addFeature(f);
    };
    draw(null);
    const move = map.on("pointermove", (ev) => { if (placedHere && !placedHere.done && !ev.dragging) draw(toLonLat(ev.coordinate) as rec.Place); });
    return () => { map.un("pointermove", move.listener); sk.clear(); };
  }, [tool, placedHere, count, boardHere?.form]);
  useEffect(() => {
    // 続けて押すと寄る（ダブルクリック）のをやめ、押すたびに点を置く
    const map = mapRef.current;
    if (!map || tool !== "record") return;
    const zooms = map.getInteractions().getArray().filter((x) => x instanceof DoubleClickZoom);
    zooms.forEach((x) => x.setActive(false));
    const click = map.on("click", (ev) => {
      const at = toolRef.current.scene;
      if (!at) return;
      const now = rec.board.peek();
      const going = rec.placed.peek();
      if (now && !rec.isFor(now, at)) return;
      if (now && !(going && !going.done)) {
        const hit = map.forEachFeatureAtPixel(ev.pixel, (f) => f.get("mark") as { id: string; carried: boolean } | undefined,
          { layerFilter: (l) => l === layersRef.current?.records, hitTolerance: 3 });
        if (hit && hit.id !== now.open) { rec.press(hit.id, hit.carried); return; }
      }
      rec.put(at, toLonLat(ev.coordinate) as rec.Place);
    });
    return () => {
      zooms.forEach((x) => x.setActive(true));
      map.un("click", click.listener);
    };
  }, [tool]);
  // 「画像で見る」（部品の一覧・点検の指摘から）
  const go = rec.goTo.value;
  const gone = useRef(go?.n ?? 0);
  useEffect(() => {
    const map = mapRef.current;
    if (!go || go.n === gone.current || !map || !boardHere) return;
    gone.current = go.n;
    const c = fromLonLat([go.lon, go.lat]);
    const half = Math.max(80, (go.length ?? 0) * 1.5) / Math.cos((go.lat * Math.PI) / 180);
    map.getView().fit([c[0] - half, c[1] - half, c[0] + half, c[1] + half], { maxZoom: 21, duration: 250 });
  }, [go, boardHere]);

  const addSpectrum = (line: Omit<SpectrumLine, "n" | "color">) => {
    setProblem("");
    setSpectrum((lines) => addLine(lines, line));
  };

  useEffect(() => {
    const map = mapRef.current;
    if (!map || wall) return;
    const box = new DragBox({ className: "imageDragBox" });
    box.setActive(tool === "box");
    map.addInteraction(box);
    box.on("boxend", () => {
      const s = toolRef.current.main;
      if (!s) return;
      const [w, so, e, n] = transformExtent(box.getGeometry().getExtent(), "EPSG:3857", "EPSG:4326");
      askOpened(s, (handle) => call<{ labels: string[]; stats: BandStat[]; pixels: number; thinned: boolean }>("value", undefined, {
        handle, box: [w, so, e, n].map((v) => v.toFixed(7)).join(","), noData: s.noData.join(","),
      })).then((a) => addSpectrum({
        label: `範囲 ${a.pixels.toLocaleString("en-US")} 画素${a.thinned ? "（間引き）" : ""}`, where: [w, so, e, n],
        bands: a.stats.map((x) => ({ mean: x.mean, min: x.min, max: x.max, std: x.std, count: x.count })), pixels: Math.max(2, a.pixels),
      })).catch((err: Error) => setProblem(err.message));
    });
    const click = map.on("singleclick", (ev) => {
      const { tool: t, main: s } = toolRef.current;
      if (!s) return;
      const [lon, lat] = toLonLat(ev.coordinate);
      if (t === "point") {
        askOpened(s, (handle) => call<{ labels: string[]; pixel: [number, number]; values: unknown[] }>("value", undefined, {
          handle, lon: lon.toFixed(7), lat: lat.toFixed(7), noData: s.noData.join(","),
        })).then((a) => addSpectrum({ label: `点 ${lat.toFixed(5)}, ${lon.toFixed(5)}（画素 ${a.pixel[0]}, ${a.pixel[1]}）`, where: [lon, lat], bands: pointStats(nums(a.values)), pixels: 1 }))
          .catch((err: Error) => setProblem(err.message));
      } else if (t === "shadow") {
        const f = toolRef.current.foot;
        if (!f) {
          setFoot([lon, lat]);
          setLive(null);
          const sk = layersRef.current?.sketch;
          sk?.clear();
          sk?.addFeature(Object.assign(new Feature(new Point(ev.coordinate)), {}));
          sk?.getFeatures()[0]?.setStyle(footStyle);
          const known = toolRef.current.sun;
          if (!known || known.sun?.origin !== "metadata") {
            askOpened(s, (handle) => call<{ sun: Sun | null; time: number | null; why: string }>("sun", undefined, { handle, lon: lon.toFixed(6), lat: lat.toFixed(6) }))
              .then(setSun).catch((err: Error) => setSun({ sun: null, time: null, why: err.message }));
          }
          return;
        }
        const sunNow = effectiveSun();
        if (!sunNow) { setProblem("太陽高度が不明。太陽高度（°）を入力してから計測"); return; }
        const tip = shadowTip(f, ev.coordinate, sunNow);
        setProblem("");
        setShadows((xs) => [...xs, measureShadow((xs.at(-1)?.n ?? 0) + 1, f, tip, sunNow)]);
        setFoot(null);
        setLive(null);
        layersRef.current?.sketch.clear();
      }
    });
    const move = map.on("pointermove", (ev) => {
      const f = toolRef.current.foot;
      if (toolRef.current.tool !== "shadow" || !f || ev.dragging) return;
      const sunNow = effectiveSun();
      const tip = shadowTip(f, ev.coordinate, sunNow);
      const sk = layersRef.current?.sketch;
      if (!sk) return;
      const shadow = geodesicMetres(f, tip);
      const height = sunNow ? heightFromShadow(shadow, sunNow.elevation) : null;
      sk.clear();
      const line = new Feature(new LineString([fromLonLat(f), fromLonLat(tip)]));
      line.setStyle(shadowStyle(height !== null ? `高さ ${formatMetres(height)}` : formatMetres(shadow)));
      const dot = new Feature(new Point(fromLonLat(f)));
      dot.setStyle(footStyle);
      sk.addFeature(line);
      sk.addFeature(dot);
      setLive({ shadow, height });
    });
    return () => {
      map.removeInteraction(box);
      map.un("singleclick", click.listener);
      map.un("pointermove", move.listener);
    };
  }, [tool, wall]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 2 点目（影の先）: 方位が分かり「影の向きに合わせる」なら、根元からの影の向きに吸着。 */
  function shadowTip(f: [number, number], at: number[], s: Sun | null): [number, number] {
    if (s?.azimuth === null || s?.azimuth === undefined || !toolRef.current.snap) return toLonLat(at) as [number, number];
    const snapped = snapToShadow(fromLonLat(f) as [number, number], shadowAzimuth(s.azimuth), [at[0], at[1]]);
    return toLonLat(snapped) as [number, number];
  }

  // 地図の印（スペクトルの点・範囲、測った影）
  useEffect(() => {
    const L = layersRef.current;
    if (!L) return;
    L.marks.clear();
    for (const l of spectrum) {
      const f = l.where.length === 2
        ? new Feature(new Point(fromLonLat(l.where as [number, number])))
        : new Feature(new Polygon([[[l.where[0], l.where[1]], [l.where[2], l.where[1]], [l.where[2], l.where[3]], [l.where[0], l.where[3]], [l.where[0], l.where[1]]].map((p) => fromLonLat(p))]));
      f.setStyle(markStyle(l.color, String(l.n)));
      L.marks.addFeature(f);
    }
    for (const s of shadows) {
      const f = new Feature(new LineString([fromLonLat(s.foot), fromLonLat(s.tip)]));
      f.setStyle(shadowStyle(`${s.n}: ${formatMetres(s.height)}`));
      L.marks.addFeature(f);
    }
  }, [spectrum, shadows]);

  useEffect(() => {
    if (tool !== "shadow") return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") { setFoot(null); setLive(null); layersRef.current?.sketch.clear(); } };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [tool]);

  // ---- 選び方の一覧 ----
  const choices = useMemo(() => {
    const fromTargets: Choice[] = targets.map((t) => ({ key: `image:${t.id}`, label: t.id }));
    const fromLayers: Choice[] = layers.map((l) => ({ key: `layer:${l.layer}`, label: `${l.name}${l.time !== null ? `（${timeText(l.time)}）` : ""}` }));
    const known = new Set([...fromTargets, ...fromLayers].map((x) => x.key));
    return { fromTargets, fromLayers, fromRecent: recent.filter((x) => !known.has(x.key)) };
  }, [targets, layers, recent]);

  const choose = (value: string, label: string, set: (v: string) => void, aria: string, none: string, skip = "") => (
    <NativeSelect size="sm" className="min-w-0 flex-1" value={value} aria-label={aria} onChange={(e) => set(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {value && ![...choices.fromTargets, ...choices.fromLayers, ...choices.fromRecent].some((x) => x.key === value) ? <NativeSelectOption value={value}>{label}</NativeSelectOption> : null}
      {choices.fromTargets.filter((x) => x.key !== skip).length ? (
        <NativeSelectOptGroup label="選択した画像">{choices.fromTargets.filter((x) => x.key !== skip).map((x) => <NativeSelectOption key={x.key} value={x.key}>{x.label}</NativeSelectOption>)}</NativeSelectOptGroup>
      ) : null}
      {choices.fromRecent.filter((x) => x.key !== skip).length ? (
        <NativeSelectOptGroup label="このパネルで開いた画像">{choices.fromRecent.filter((x) => x.key !== skip).map((x) => <NativeSelectOption key={x.key} value={x.key}>{x.label}</NativeSelectOption>)}</NativeSelectOptGroup>
      ) : null}
      {choices.fromLayers.filter((x) => x.key !== skip).length ? (
        <NativeSelectOptGroup label="QGIS で開いている画像">{choices.fromLayers.filter((x) => x.key !== skip).map((x) => <NativeSelectOption key={x.key} value={x.key}>{x.label}</NativeSelectOption>)}</NativeSelectOptGroup>
      ) : null}
    </NativeSelect>
  );

  const labels = main?.opened.bands ?? [];
  const sunShown = (() => {
    const s = effectiveSun();
    if (s) return sunText(s, sun?.time ?? main?.opened.time ?? null, (ms) => timeText(ms));
    return sun?.why || "根元を押すと、撮像時の太陽の位置を MIKAGE に問い合わせ";
  })();

  return (
    <div className="imageView flex h-full min-h-0 flex-col gap-1.5">
      {!wall ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5 text-sm">
            <span className="shrink-0 text-xs text-muted-foreground">画像</span>
            {choose(mainKey, main ? main.opened.name : mainKey, (v) => { setMainKey(v); setFile(0); }, "表示する画像", "（画像を選択）")}
            {main && main.opened.files.length > 1 ? (
              <NativeSelect size="sm" className="max-w-[12rem]" value={String(file)} aria-label="画像のファイル" onChange={(e) => setFile(Number(e.target.value))}>
                {main.opened.files.map((f, i) => <NativeSelectOption key={i} value={String(i)}>{f}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
            <span className="shrink-0 text-xs text-muted-foreground">比較</span>
            {choose(compareKey, compare ? compare.opened.name : compareKey, setCompareKey, "比較する画像", "なし", mainKey)}
            {compare ? (
              <ToggleGroup type="single" variant="outline" size="sm" value={vertical ? "v" : "h"} aria-label="スワイプの向き" onValueChange={(v) => { if (v) setVertical(v === "v"); }}>
                <ToggleGroupItem value="v" className="px-2">左右</ToggleGroupItem>
                <ToggleGroupItem value="h" className="px-2">上下</ToggleGroupItem>
              </ToggleGroup>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <ToggleGroup type="single" variant="outline" size="sm" value={tool} aria-label="ツール" onValueChange={(v) => { if (v) chooseTool(v as Tool); }}>
              <ToggleGroupItem value="pan" className="px-2" title="地図を動かす"><HandIcon />移動</ToggleGroupItem>
              {taker ? (
                <ToggleGroupItem value="record" className="px-2" title="画像の上を押して対象物を測り、「観測記録の作成」に渡す（後端 → 前端 → 側面）。白抜きの印を押すと継続、この画像の記録を押すと編集">
                  <ClipboardPenIcon />クリック記録
                </ToggleGroupItem>
              ) : null}
              <ToggleGroupItem value="point" className="px-2" title="押した点のバンドごとの値"><CrosshairIcon />点のスペクトル</ToggleGroupItem>
              <ToggleGroupItem value="box" className="px-2" title="ドラッグした範囲のバンドごとの平均・最小・最大"><SquareDashedIcon />範囲のスペクトル</ToggleGroupItem>
              <ToggleGroupItem value="shadow" className="px-2" title="根元と影の先を押して、影の長さと太陽高度から高さ"><RulerIcon />影から高さ</ToggleGroupItem>
            </ToggleGroup>
            {taker && tool === "record" ? (
              <NativeSelect size="sm" value={String(count)} aria-label="1 つの対象物の点数" onChange={(e) => rec.setCount(Number(e.target.value))}>
                {rec.COUNTS.map(([n, label]) => <NativeSelectOption key={n} value={String(n)}>{label}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
            {boardHere ? (
              <Toggle size="sm" variant="outline" className="px-2" pressed={showMarks} onPressedChange={setShowMarks} title="この画像の記録（実線）と前後の画像の対象物（白抜き）の印"><TagIcon />記録の印</Toggle>
            ) : null}
            <Correction main={main} presets={presets} ops={ops} preset={preset} firstLook={firstLook} look={mainLook}
              setOps={setOps} setPreset={setPreset} setBands={(bands) => setMain((m) => (m ? { ...m, bands } : m))} />
            <Button variant="outline" size="sm" disabled={!main} onClick={fit} title="画像の全体を表示"><ExpandIcon />全体</Button>
            {busy > 0 ? <Spinner /> : null}
          </div>
        </>
      ) : null}
      {problem ? <Notice tone="bad">{problem}</Notice> : null}
      {compareProblem ? <Notice tone="bad">{compareProblem}</Notice> : null}
      {lookProblem && main ? <Notice tone="bad">{lookProblem}</Notice> : null}
      {tileProblem ? <Notice tone="bad">画像のタイル: {tileProblem}</Notice> : null}
      {!wall && layersWhy && !main && !mainKey ? <Note>QGIS で開いている画像: {layersWhy}</Note> : null}
      <div className="relative min-h-[8rem] flex-1 overflow-hidden rounded-md border">
        <div ref={host} className={`imageMap absolute inset-0 ${tool === "pan" || wall ? "" : "cursor-crosshair"}`} />
        {compare && !wall ? (
          <SwipeHandle at={swipe} vertical={vertical} set={(v) => { setSwipe(v); mapRef.current?.render(); }}
            before={shortName(compare.opened)} after={main ? shortName(main.opened) : ""} />
        ) : null}
        {!wall && tool === "record" && main ? (
          <div className="recordHint pointer-events-none absolute top-1 left-10 z-10 max-w-[80%] rounded bg-background/90 px-1.5 py-0.5 text-xs font-medium">
            {!scene ? "画像 ID のないレイヤーには記録不可（画像カタログの画像を選択）"
              : elsewhere ? "「観測記録の作成」は別の画像の記録を入力中（保存か取消で、この画像に切り替え）"
                : board ? rec.hintOf(placedHere, count) : "「観測記録の作成」がこの画像の記録を読み込み中"}
          </div>
        ) : null}
        {!mainKey && !busy ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <Note className="rounded bg-background/85 px-2 py-1">他のパネル（表・画像のカード・地図）か、上の欄で画像を選択（QGIS で開いている画像も選択可能）</Note>
          </div>
        ) : null}
        {main ? (
          <div className="imageInfo pointer-events-none absolute right-8 bottom-1 max-w-[70%] overflow-hidden text-ellipsis whitespace-nowrap rounded bg-background/85 px-1.5 py-0.5 text-xs">
            {openedText(main.opened, (ms) => timeText(ms))}{compare ? ` ／ 比較: ${compare.opened.name}` : ""}
          </div>
        ) : null}
      </div>
      {baseProblem ? <Note>{baseProblem}</Note> : null}
      {main?.opened.look.note ? <Note>{main.opened.look.note}</Note> : null}
      {main?.opened.note ? <Note className="imagePlaced">{main.opened.note}</Note> : null}
      {!wall && tool === "shadow" ? (
        <ShadowPanel p={p} sunShown={sunShown} needManual={!sun?.sun} manual={manual} setManual={setManual} snap={snap} setSnap={setSnap}
          canSnap={effectiveSun()?.azimuth !== null && effectiveSun() !== null} foot={Boolean(foot)} live={live} shadows={shadows}
          remove={(n) => setShadows((xs) => xs.filter((x) => x.n !== n))} clear={() => setShadows([])} />
      ) : null}
      {!wall && (tool === "point" || tool === "box" || spectrum.length) && tool !== "shadow" && tool !== "record" ? (
        <SpectrumPanel p={p} lines={spectrum} labels={labels} name={main?.opened.name ?? ""} tool={tool}
          remove={(n) => setSpectrum((xs) => xs.filter((x) => x.n !== n))} clear={() => setSpectrum([])} />
      ) : null}
    </div>
  );
}

const sameBands = (lines: SpectrumLine[], labels: string[]) => lines.every((l) => l.bands.length === labels.length);

/** スワイプの両側の名札（撮像日時、なければ名前）。 */
const shortName = (o: Opened) => (o.time !== null ? timeText(o.time) : o.name);

/** スワイプの境目（ドラッグで動かす）。 */
function SwipeHandle({ at, vertical, set, before, after }: { at: number; vertical: boolean; set: (v: number) => void; before: string; after: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.PointerEvent) => {
    const box = ref.current?.parentElement?.getBoundingClientRect();
    if (!box || !(e.buttons & 1)) return;
    const v = vertical ? ((e.clientX - box.left) / box.width) * 100 : ((e.clientY - box.top) / box.height) * 100;
    set(Math.max(0, Math.min(100, v)));
  };
  return (
    <div ref={ref} role="slider" aria-label="スワイプの位置" aria-valuenow={Math.round(at)} aria-valuemin={0} aria-valuemax={100} tabIndex={0}
      className={`imageSwipe absolute z-10 bg-white/90 shadow ${vertical ? "top-0 bottom-0 w-1 -translate-x-1/2 cursor-ew-resize" : "left-0 right-0 h-1 -translate-y-1/2 cursor-ns-resize"}`}
      style={vertical ? { left: `${at}%` } : { top: `${at}%` }}
      onPointerDown={(e) => { (e.target as HTMLElement).setPointerCapture(e.pointerId); e.stopPropagation(); }}
      onPointerMove={move}
      onKeyDown={(e) => {
        const d = e.key === "ArrowLeft" || e.key === "ArrowUp" ? -2 : e.key === "ArrowRight" || e.key === "ArrowDown" ? 2 : 0;
        if (d) { e.preventDefault(); set(Math.max(0, Math.min(100, at + d))); }
      }}>
      <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border bg-background px-1 text-[10px] leading-4 text-muted-foreground">
        {vertical ? "◀▶" : "▲▼"}
      </span>
      <span className={`swipeBefore pointer-events-none absolute rounded bg-background/85 px-1 text-[11px] whitespace-nowrap ${vertical ? "top-1 right-2" : "bottom-2 left-12"}`}>{before}</span>
      <span className={`swipeAfter pointer-events-none absolute rounded bg-background/85 px-1 text-[11px] whitespace-nowrap ${vertical ? "top-1 left-2" : "top-2 left-12"}`}>{after}</span>
    </div>
  );
}

/** 補正（MIKAGE の画像補正と同じ: プリセット・DRA・バンド・スライダー）。 */
function Correction({ main, presets, ops, preset, firstLook, look, setOps, setPreset, setBands }: {
  main: Shown | null; presets: Preset[]; ops: Op[]; preset: string; firstLook: { ops: Op[]; preset: string }; look: Look | null;
  setOps: (ops: Op[]) => void; setPreset: (p: string) => void; setBands: (b: number[]) => void;
}) {
  const [draft, setDraft] = useState<Record<string, number>>({});
  useEffect(() => setDraft({}), [ops]);
  const labels = main?.opened.bands ?? [];
  const bands = main?.bands ?? [];
  const dra = hasDra(ops);
  const choosePreset = (id: string) => {
    setPreset(id);
    if (id === "~layer" || id === "~rule") setOps(firstLook.ops);
    else setOps(withDra(presets.find((x) => x.id === id)?.ops ?? [], dra));
  };
  const from = main?.opened.look.from;
  const bandSelect = (i: number, label: string) => (
    <NativeSelect key={i} size="sm" value={String(bands[i] ?? 0)} aria-label={`${label}のバンド`} onChange={(e) => setBands(bands.map((b, k) => (k === i ? Number(e.target.value) : b)))}>
      {labels.map((l, k) => <NativeSelectOption key={k} value={String(k)}>{l}</NativeSelectOption>)}
    </NativeSelect>
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" disabled={!main}><SlidersHorizontalIcon />補正</Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="imageCorrection w-[22rem] space-y-2 text-sm">
        <div className="flex items-center gap-2">
          <span className="w-[4.5rem] shrink-0 text-xs text-muted-foreground">プリセット</span>
          <NativeSelect size="sm" className="flex-1" value={preset} aria-label="補正のプリセット" onChange={(e) => choosePreset(e.target.value)}>
            {from === "layer" ? <NativeSelectOption value="~layer">QGIS のレイヤーの補正</NativeSelectOption> : null}
            {from === "rule" ? <NativeSelectOption value="~rule">画像ルール「{main?.opened.look.rule ?? ""}」</NativeSelectOption> : null}
            <NativeSelectOption value="">補正なし</NativeSelectOption>
            {presets.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.label}</NativeSelectOption>)}
          </NativeSelect>
        </div>
        <label className="flex items-center gap-2">
          <span className="w-[4.5rem] shrink-0 text-xs text-muted-foreground">DRA</span>
          <Switch checked={dra} aria-label="DRA（表示範囲で自動レンジ）" onCheckedChange={(v) => setOps(withDra(ops, v))} />
          <span className="text-xs text-muted-foreground">表示範囲の統計で引き伸ばし</span>
        </label>
        <div className="flex items-center gap-1.5">
          <span className="w-[4.5rem] shrink-0 text-xs text-muted-foreground">バンド</span>
          <ToggleGroup type="single" variant="outline" size="sm" value={bands.length === 1 ? "1" : "3"} aria-label="カラー・白黒"
            onValueChange={(v) => { if (v) setBands(v === "1" ? [bands[0] ?? 0] : labels.length >= 3 ? defaultBands(labels.length) : [0, 0, 0]); }}>
            <ToggleGroupItem value="3" className="px-2">カラー</ToggleGroupItem>
            <ToggleGroupItem value="1" className="px-2">白黒</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <div className="flex flex-wrap items-center gap-1 pl-[5rem]">
          {bands.length === 1 ? bandSelect(0, "白黒") : ["赤", "緑", "青"].map((l, i) => bandSelect(i, l))}
        </div>
        {SLIDERS.map((s) => {
          const v = draft[s.op] ?? sliderValue(ops, s.op);
          return (
            <div key={s.op} className="flex items-center gap-2">
              <span className="w-[4.5rem] shrink-0 text-xs text-muted-foreground">{s.label}</span>
              <Slider className="flex-1" min={s.min} max={s.max} step={s.step} value={[v]} aria-label={s.label}
                onValueChange={([x]) => setDraft((d) => ({ ...d, [s.op]: x }))} onValueCommit={([x]) => setOps(setSlider(ops, s.op, x))} />
              <span className="w-10 text-right text-xs tabular-nums">{v.toFixed(2)}</span>
            </div>
          );
        })}
        <div className="flex items-center gap-2 pt-1">
          <Button variant="ghost" size="xs" onClick={() => { setPreset(firstLook.preset); setOps(firstLook.ops); }}><RotateCcwIcon />初期状態に戻す</Button>
          {look && !look.eight ? <Note className="ml-auto overflow-hidden text-ellipsis whitespace-nowrap">引き伸ばし {look.black.map((b, i) => `${formatValue(b)}–${formatValue(look.white[i])}`).join("・")}</Note> : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 影から高さの欄: 太陽・測った影の一覧。 */
function ShadowPanel({ p, sunShown, needManual, manual, setManual, snap, setSnap, canSnap, foot, live, shadows, remove, clear }: {
  p: Panel; sunShown: string; needManual: boolean; manual: string; setManual: (v: string) => void; snap: boolean; setSnap: (v: boolean) => void; canSnap: boolean;
  foot: boolean; live: { shadow: number; height: number | null } | null; shadows: ShadowLine[]; remove: (n: number) => void; clear: () => void;
}) {
  const copy = () => {
    const text = ["番号\t影の長さ (m)\t高さ (m)\t太陽高度 (°)", ...shadows.map((s) => `${s.n}\t${s.shadow.toFixed(2)}\t${s.height.toFixed(2)}\t${s.elevation.toFixed(2)}`)].join("\n");
    void copyText(text, panelSource(p, shadows.length));
  };
  return (
    <div className="imageShadow max-h-[40%] shrink-0 space-y-1 overflow-auto rounded-md border p-1.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Note className="min-w-0 flex-1">{sunShown}</Note>
        <label className="flex items-center gap-1 text-xs">
          {needManual ? "太陽高度（°）" : "太陽高度を変更（°）"}
          <Input className="h-6 w-16 text-xs" inputMode="decimal" value={manual} aria-label="太陽高度（入力）" onChange={(e) => setManual(e.target.value)} />
        </label>
        <label className="flex items-center gap-1 text-xs" title="影の先を、太陽と反対の向き（影の向き）の線の上に合わせる">
          <Switch checked={snap && canSnap} disabled={!canSnap} aria-label="影の向きに合わせる" onCheckedChange={setSnap} />影の向きに合わせる
        </label>
      </div>
      <Note>{foot ? (live ? `影 ${formatMetres(live.shadow)}${live.height !== null ? `・高さ ${formatMetres(live.height)}` : ""}（影の先を押す。Esc で取消）` : "影の先を押す（Esc で取消）") : "対象の根元を押し、次に影の先を押す"}</Note>
      {shadows.length ? (
        <table className="w-full max-w-md text-xs tabular-nums">
          <thead><tr className="text-muted-foreground"><th className="text-left font-normal">番号</th><th className="text-right font-normal">影の長さ</th><th className="text-right font-normal">高さ</th><th className="text-right font-normal">太陽高度</th><th /></tr></thead>
          <tbody>
            {shadows.map((s) => (
              <tr key={s.n} className="shadowRow">
                <td>{s.n}</td><td className="text-right">{formatMetres(s.shadow)}</td><td className="text-right font-semibold">{formatMetres(s.height)}</td>
                <td className="text-right">{s.elevation.toFixed(1)}°</td>
                <td className="w-6 text-right"><Button variant="ghost" size="icon-xs" aria-label={`${s.n} を消去`} onClick={() => remove(s.n)}><XIcon /></Button></td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {shadows.length ? (
        <div className="flex gap-1.5">
          <Button variant="outline" size="xs" onClick={copy}>表をコピー</Button>
          <Button variant="ghost" size="xs" onClick={clear}><Trash2Icon />すべて消去</Button>
        </div>
      ) : null}
    </div>
  );
}

/** スペクトルの欄: グラフ（バンドごとの値。範囲は最小〜最大の帯）と線の一覧。 */
function SpectrumPanel({ p, lines, labels, name, tool, remove, clear }: {
  p: Panel; lines: SpectrumLine[]; labels: string[]; name: string; tool: Tool; remove: (n: number) => void; clear: () => void;
}) {
  const save = () => saveCsv(`${safeName(`スペクトル_${name || "画像"}`)}_${fileStamp()}.csv`, spectrumCsv(lines, labels), { ...panelSource(p), what: "web-spectrum" });
  return (
    <div className="imageSpectrum flex h-[38%] min-h-[9rem] shrink-0 gap-2 overflow-hidden rounded-md border p-1.5 text-sm">
      {lines.length ? (
        <>
          <SpectrumChart lines={lines} labels={labels} />
          <div className="flex w-56 shrink-0 flex-col gap-1 overflow-auto">
            {lines.map((l) => (
              <div key={l.n} className="spectrumLine flex items-center gap-1 text-xs">
                <span className="inline-block size-2.5 shrink-0 rounded-full" style={{ background: l.color }} />
                <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap" title={l.label}>{l.n} {l.label}</span>
                <Button variant="ghost" size="icon-xs" aria-label={`${l.n} を消去`} onClick={() => remove(l.n)}><XIcon /></Button>
              </div>
            ))}
            <div className="mt-auto flex gap-1">
              <Button variant="outline" size="xs" onClick={save}><DownloadIcon />CSV で保存</Button>
              <Button variant="ghost" size="xs" onClick={clear}><Trash2Icon />消去</Button>
            </div>
          </div>
        </>
      ) : (
        <Note className="m-auto">{tool === "box" ? "画像の上をドラッグして範囲を囲む（バンドごとの平均・最小・最大）" : "画像の上を押す（その点のバンドごとの値）"}。8 本まで重ねて比較可能</Note>
      )}
    </div>
  );
}

/** 大きさを測る（グラフを伸ばさずに描くため）。 */
function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, number, number] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize([el.clientWidth, el.clientHeight]));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size[0], size[1]];
}

function SpectrumChart({ lines, labels }: { lines: SpectrumLine[]; labels: string[] }) {
  const [ref, w, h] = useSize<HTMLDivElement>();
  return (
    <div ref={ref} className="min-h-0 min-w-0 flex-1">
      {w > 60 && h > 40 ? <SpectrumSvg lines={lines} labels={labels} W={w} H={h} /> : null}
    </div>
  );
}

function SpectrumSvg({ lines, labels, W, H }: { lines: SpectrumLine[]; labels: string[]; W: number; H: number }) {
  const axis = axisRange(lines);
  const L = 52, R = 10, T = 8, B = 30;
  if (!axis || !labels.length) return <Note className="m-auto">値なし（どのバンドも値がない点）</Note>;
  const [lo, hi, step] = axis;
  const x = (i: number) => L + (labels.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (labels.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - (v - lo) / (hi - lo || 1));
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(v);
  const every = Math.max(1, Math.ceil((labels.length * 64) / Math.max(64, W - L - R)));
  const path = (vals: (number | null)[]) => {
    let d = "";
    let pen = false;
    vals.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) { pen = false; return; }
      d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const band = (l: SpectrumLine) => {
    const pts = l.bands.map((s, i) => (s.min !== null && s.max !== null ? [i, s.min, s.max] : null)).filter((p): p is number[] => p !== null);
    if (pts.length < 2) return "";
    return `M${pts.map(([i, , mx]) => `${x(i).toFixed(1)},${y(mx).toFixed(1)}`).join("L")}L${[...pts].reverse().map(([i, mn]) => `${x(i).toFixed(1)},${y(mn).toFixed(1)}`).join("L")}Z`;
  };
  return (
    <svg className="spectrumChart block" width={W} height={H} role="img" aria-label="スペクトルのグラフ">
      {ticks.map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="currentColor" strokeOpacity={0.12} />
          <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize={11} fill="currentColor" fillOpacity={0.6}>{formatValue(v)}</text>
        </g>
      ))}
      {labels.map((lab, i) => (i % every === 0 ? (
        <text key={i} x={x(i)} y={H - B + 12} textAnchor="middle" fontSize={11} fill="currentColor" fillOpacity={0.7}>{lab.length > 10 ? `${lab.slice(0, 9)}…` : lab}</text>
      ) : null))}
      {lines.map((l) => (l.pixels > 1 ? <path key={`b${l.n}`} d={band(l)} fill={l.color} fillOpacity={0.12} stroke="none" /> : null))}
      {lines.map((l) => (
        <g key={l.n}>
          <path d={path(l.bands.map((s) => s.mean))} fill="none" stroke={l.color} strokeWidth={1.8} />
          {l.bands.map((s, i) => (s.mean !== null && labels.length <= 40 ? <circle key={i} cx={x(i)} cy={y(s.mean)} r={2.2} fill={l.color}><title>{`${l.n} ${labels[i]}: ${formatValue(s.mean)}`}</title></circle> : null))}
        </g>
      ))}
      <text x={L} y={H - 4} fontSize={11} fill="currentColor" fillOpacity={0.6}>バンド</text>
    </svg>
  );
}

// ---- パネルの見え方（「編集…」） --------------------------------------------------------------------

export function ImageViewFields({ opts: raw, setOpts }: ViewFieldsProps) {
  const o = imageOpts(raw);
  const presets = (viewState.value?.parts.image_view as unknown as ImageViewState | undefined)?.presets ?? [];
  const set = (patch: Partial<typeof o>) => setOpts(optsOf({ ...o, ...patch }));
  const row = (label: string, el: ReactNode) => (
    <div className="flex items-center gap-2 py-1 text-sm"><span className="w-[5.5rem] shrink-0 text-muted-foreground">{label}</span>{el}</div>
  );
  return (
    <>
      {row("初期の補正", (
        <NativeSelect size="sm" value={o.preset} aria-label="初期の補正" onChange={(e) => set({ preset: e.target.value })}>
          <NativeSelectOption value="">補正なし</NativeSelectOption>
          {presets.length ? presets.map((p) => <NativeSelectOption key={p.id} value={p.id}>{p.label}</NativeSelectOption>) : <NativeSelectOption value={o.preset}>{o.preset || "自動"}</NativeSelectOption>}
        </NativeSelect>
      ))}
      {row("DRA", <Switch checked={o.dra} aria-label="初期の DRA" onCheckedChange={(v) => set({ dra: v })} />)}
      {row("背景地図", (
        <NativeSelect size="sm" value={o.base} aria-label="背景地図" onChange={(e) => set({ base: e.target.value })}>
          <NativeSelectOption value="">「SQL・地図」と同じ</NativeSelectOption>
          <NativeSelectOption value="-">なし</NativeSelectOption>
          {ms.baseMaps().map((b) => <NativeSelectOption key={b.id} value={b.id}>{b.label}</NativeSelectOption>)}
        </NativeSelect>
      ))}
      <Note>QGIS のレイヤーの補正・画像ルールがある画像は、その補正を初期状態に適用</Note>
    </>
  );
}

