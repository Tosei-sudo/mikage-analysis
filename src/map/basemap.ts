// 背景地図（MIKAGE の設定ファイルの baseMaps・defaultBaseMap と同じ決まり。mikage/core/basemaps.py）。
// 地図のタイルは設定ファイルの URL から読む（ページの部品ではなく、表の URL と同じ「読み先」）。何も選ばなければ読まない。
// MIKAGE から開いたときは、地図のサーバーへ直接読み、読めない地図は MIKAGE を通す（読み方は src/map/base-way.ts の Way）。
import LayerGroup from "ol/layer/Group";
import TileLayer from "ol/layer/Tile";
import VectorTileLayer from "ol/layer/VectorTile";
import XYZ from "ol/source/XYZ";
import VectorTileSource from "ol/source/VectorTile";
import MVT from "ol/format/MVT";
import TileGrid from "ol/tilegrid/TileGrid";
import TileState from "ol/TileState";
import type ImageTile from "ol/ImageTile";
import type VectorTile from "ol/VectorTile";
import type { LoadFunction } from "ol/Tile";
import type { FeatureLike } from "ol/Feature";
import { Fill, Stroke, Style } from "ol/style";
import type BaseLayer from "ol/layer/Base";
import { type Load, farthest, firstLevelOf, firstZoom, readTile } from "./levels";
import { type EsriService, tileScheme } from "./tile-scheme";

export type BaseMapType = "xyz" | "mvt" | "style" | "esri";
export const TYPES: BaseMapType[] = ["xyz", "mvt", "style", "esri"];

export interface BaseMap {
  id: string;
  label: string;
  type: BaseMapType;
  url: string;
  attributions: string;
  maxZoom: number;
  /** esri: サーバーのほかのスタイル。 */
  style: string;
}

const GSI = '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>';
const OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

/** 設定ファイルに baseMaps がないときの一覧（MIKAGE と同じ）。 */
export const DEFAULT_BASE_MAPS: BaseMap[] = [
  { id: "gsi-std", label: "地理院 標準", type: "xyz", url: "https://cyberjapandata.gsi.go.jp/xyz/std/{z}/{x}/{y}.png", attributions: GSI, maxZoom: 18, style: "" },
  { id: "gsi-pale", label: "地理院 淡色", type: "xyz", url: "https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png", attributions: GSI, maxZoom: 18, style: "" },
  { id: "gsi-photo", label: "地理院 写真", type: "xyz", url: "https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/{z}/{x}/{y}.jpg", attributions: GSI, maxZoom: 18, style: "" },
  { id: "gsi-vector", label: "地理院 ベクトル", type: "style", url: "https://gsi-cyberjapan.github.io/optimal_bvmap/style/std.json", attributions: GSI, maxZoom: 16, style: "" },
  { id: "osm", label: "OpenStreetMap", type: "xyz", url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", attributions: OSM, maxZoom: 19, style: "" },
  { id: "esri-osm", label: "OpenStreetMap（Esri ベクトル）", type: "esri", url: "https://basemaps.arcgis.com/arcgis/rest/services/OpenStreetMap_v2/VectorTileServer", attributions: `Esri, ${OSM}`, maxZoom: 22, style: "" },
];

const URL_RE = /^(https?:)?\/\/|^\.{0,2}\//;

/** URL の指す背景地図の種類。 */
export function baseMapType(url: string): BaseMapType {
  const path = url.split(/[?#]/, 1)[0];
  if (/\/VectorTileServer\/?$/i.test(path)) return "esri";
  if (path.includes("{z}")) return /\.(pbf|mvt)$/i.test(path) ? "mvt" : "xyz";
  return "style";
}

/** baseMaps の 1 つ（読めなければ null と problems に理由）。 */
export function baseMapOf(v: unknown, problems: string[], i: number): BaseMap | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    problems.push(`baseMaps[${i}] はオブジェクトで指定`);
    return null;
  }
  const o = v as Record<string, unknown>;
  const { id, label, type, url, style, maxZoom, attributions } = o;
  if (typeof id !== "string" || !id || typeof url !== "string" || !URL_RE.test(url)) {
    problems.push(`baseMaps[${i}] に id か url（http(s) か相対パス）なし`);
    return null;
  }
  if (type !== undefined && type !== null && !TYPES.includes(type as BaseMapType)) {
    problems.push(`baseMaps[${i}] の type「${String(type)}」は xyz・mvt・style・esri のいずれかで指定`);
    return null;
  }
  const kind = (type as BaseMapType) || baseMapType(url);
  if (style !== undefined && !(typeof style === "string" && URL_RE.test(style))) problems.push(`baseMaps[${i}] の style は http(s) か相対パスの URL で指定`);
  const goodZoom = typeof maxZoom === "number" && Number.isInteger(maxZoom) && maxZoom >= 0 && maxZoom <= 30;
  return {
    id, label: typeof label === "string" && label ? label : id, type: kind, url,
    attributions: typeof attributions === "string" ? attributions : "",
    maxZoom: goodZoom ? (maxZoom as number) : kind === "mvt" ? 14 : 18,
    style: kind === "esri" && typeof style === "string" && URL_RE.test(style) ? style : "",
  };
}

/** 設定ファイルの baseMaps（なければ決まった一覧）と defaultBaseMap。 */
export function baseMapsOf(raw: Record<string, unknown> | null | undefined, problems: string[] = []): { list: BaseMap[]; initial: string } {
  const value = raw?.baseMaps;
  let list: BaseMap[];
  if (value === undefined) list = DEFAULT_BASE_MAPS;
  else if (!Array.isArray(value)) {
    problems.push("baseMaps は配列で指定");
    list = DEFAULT_BASE_MAPS;
  } else {
    list = [];
    value.forEach((v, i) => {
      const b = baseMapOf(v, problems, i);
      if (!b) return;
      if (list.some((x) => x.id === b.id)) problems.push(`baseMaps の id「${b.id}」が重複`);
      else list.push(b);
    });
  }
  const d = raw?.defaultBaseMap;
  let initial = "";
  if (typeof d === "string" && d) {
    if (list.some((b) => b.id === d)) initial = d;
    else problems.push(`defaultBaseMap「${d}」は baseMaps になし`);
  }
  return { list, initial };
}

/** URL の {z} などを、URL の書き直しで %7B…%7D にされたものから戻す。 */
const unbrace = (url: string) => url.replace(/%7B/gi, "{").replace(/%7D/gi, "}");

/** 相対 URL を開ける形に（ページが http(s) で開かれていればその場所から。ファイルとして開いたなら解けない）。 */
export function resolveUrl(url: string, base = typeof document !== "undefined" ? document.baseURI : ""): string | null {
  if (url.startsWith("//")) return "https:" + url;
  if (/^https?:\/\//i.test(url)) return url;
  if (/^https?:\/\//i.test(base)) return unbrace(new URL(url, base).href);
  return null;
}

const PMTILES = /^pmtiles:\/\/(.+?\.pmtiles)(?:\/\{z\}\/\{x\}\/\{y\}.*)?$/i;
/** PMTiles のファイルを {z}/{x}/{y} のタイルでも配っているもの（地理院 最適化ベクトルタイル）。 */
export const PMTILES_AS_XYZ: Record<string, string> = {
  "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles": "https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/{z}/{x}/{y}.pbf",
};

type GlStyle = { sources?: Record<string, Record<string, unknown>>; glyphs?: string; layers?: unknown; [k: string]: unknown };

/** スタイルの pmtiles:// の読み先を {z}/{x}/{y} に（OpenLayers は PMTiles を読めない）。読めない PMTiles があれば名前を返す。 */
export function rewritePmtiles(style: GlStyle): string[] {
  const missing: string[] = [];
  for (const src of Object.values(style.sources ?? {})) {
    const urls = [src.url, ...(Array.isArray(src.tiles) ? src.tiles : [])].filter((u): u is string => typeof u === "string");
    for (const u of urls) {
      const m = PMTILES.exec(u);
      if (!m) continue;
      const xyz = PMTILES_AS_XYZ[m[1]];
      if (xyz) {
        delete src.url;
        src.tiles = [xyz];
      } else missing.push(m[1]);
      break;
    }
  }
  return missing;
}

/**
 * ArcGIS の VectorTileServer のスタイル（resources/styles/root.json）の読み先を、サーバーの情報（?f=json の tiles）の
 * タイルの URL に直す（スタイルの "url": "../../" は TileJSON ではないため）。
 */
export function esriStyle(style: GlStyle, service: { tiles?: string[]; maxzoom?: number; tileInfo?: { lods?: unknown[] } }, serverUrl: string): GlStyle {
  const base = serverUrl.replace(/\/+$/, "") + "/";
  const tiles = (service.tiles?.length ? service.tiles : ["tile/{z}/{y}/{x}.pbf"]).map((t) => unbrace(new URL(t, base).href));
  const maxzoom = service.maxzoom ?? (service.tileInfo?.lods ? service.tileInfo.lods.length - 1 : 15);
  for (const src of Object.values(style.sources ?? {})) {
    if (src.type !== "vector") continue;
    delete src.url;
    src.tiles = tiles;
    src.maxzoom = maxzoom;
  }
  return style;
}

/** スタイルの中の相対 URL（sprite・glyphs）を、スタイルの URL からの絶対 URL に。 */
function absolutize(style: GlStyle, styleUrl: string): GlStyle {
  for (const key of ["sprite", "glyphs"] as const) {
    const v = style[key];
    if (typeof v === "string" && !/^[a-z]+:\/\//i.test(v)) style[key] = unbrace(new URL(v, styleUrl).href);
  }
  return style;
}

/** MIKAGE を通す読み先（{z}・{x}・{y} はそのまま残す。地図の部品が埋める）。 */
export function viaMikageUrl(url: string): string {
  return "mikage/base?u=" + encodeURIComponent(url).replace(/%7B(-?[a-z]+)%7D/gi, "{$1}");
}

/**
 * 背景地図の読み方（MIKAGE から開いたとき、src/map/base-way.ts）。via: 読み先の書き換え（MIKAGE を通す）。
 * load: 直接の読み込み（トークンを付け、地図のサーバーに届かなければ MIKAGE を通す）。どちらもなければ URL のまま。
 */
export interface Way {
  via?: (url: string) => string;
  load?: (url: string) => Promise<Response>;
}

async function getJson(url: string, way?: Way): Promise<GlStyle> {
  const res = way?.load ? await way.load(url) : await fetch(way?.via ? way.via(url) : url, { credentials: "omit" });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}（${url}）`);
  return (await res.json()) as GlStyle;
}

/** 読めなかった背景地図・タイル（目印 → 読み直し方）。 */
const broken = new Map<unknown, () => void>();

/** 読めなかった背景地図・タイルを、MIKAGE につなぎ直したら読み直す（同じ目印は 1 度だけ）。 */
export function retryLater(key: unknown, again: () => void): void {
  broken.set(key, again);
}

/** 読めなかった背景地図・タイルを読み直す（MIKAGE につなぎ直したとき）。 */
export function retryBases(): void {
  const list = [...broken.values()];
  broken.clear();
  for (const again of list) again();
}
const refreshLater = (s: { refresh: () => void }) => retryLater(s, () => s.refresh());

/** 画像のタイルを load で読む（ページの中の blob にするので、地図を画像にできる）。source: このタイルの読み元。 */
function imageLoader(load: Load, source: () => { refresh: () => void }): LoadFunction {
  return (tile, src) => {
    const img = (tile as ImageTile).getImage() as HTMLImageElement;
    readTile(load, src)
      .catch((e: unknown) => { refreshLater(source()); throw e; })
      .then(async (r) => {
        if (!r) throw new Error("タイルなし");
        const u = URL.createObjectURL(await r.blob());
        const done = () => URL.revokeObjectURL(u);
        img.addEventListener("load", done, { once: true });
        img.addEventListener("error", done, { once: true });
        img.src = u;
      })
      .catch(() => tile.setState(TileState.ERROR));
  };
}

/**
 * ベクトルタイルを load で読む。サーバーにないタイル（データのない所）は空のタイルにする: 画面のタイル 1 枚は何枚ものタイルから
 * 作ることがあり（緯度経度の区切り・引いたとき）、OpenLayers は 1 枚でも失敗だとその画面のタイルを丸ごと描かない。
 */
function vectorLoader(load: Load, source: () => { refresh: () => void }): LoadFunction {
  return (tile, src) => {
    const t = tile as VectorTile<FeatureLike>;
    t.setLoader((extent, _resolution, projection) => {
      readTile(load, src)
        .then(async (r) => {
          t.setFeatures(r ? (t.getFormat().readFeatures(await r.arrayBuffer(), { extent, featureProjection: projection }) as FeatureLike[]) : []);
        })
        .catch(() => {
          refreshLater(source());
          t.setState(TileState.ERROR);
        });
    });
  };
}

/**
 * 解像度 top（タイルのある最初の段・スタイルが描き始める zoom）より引いても、そこの見た目で描く。スタイルの層には
 * minzoom: 0 が書いてあることが多く、そのままでは引いたとき（横に長いパネル・緯度経度のタイル）に zoom が負になって、
 * 背景地図が消える。
 */
function keepAtTop(layer: BaseLayer, top: number): void {
  // （ちょうど境目の zoom は、割り算の端数でその手前とみなされることがあるので、ほんの少し寄せる）
  const from = top * (1 - 1e-9);
  // 背景の色も（zoom で変わるスタイルでは、引くと海の色が消えて、白い陸と見分けが付かなくなる）
  const background = layer.getBackground();
  if (typeof background === "function") layer.setBackground((resolution) => background(Math.min(resolution, from)));
  if (!(layer instanceof VectorTileLayer)) return;
  const style = layer.getStyleFunction();
  if (style) layer.setStyle((f, resolution) => style(f, Math.min(resolution, from)));
}
/** スタイルの zoom 0 の解像度（512 画素のタイル 1 枚に世界全体）。 */
const STYLE_TOP = (2 * 20037508.342789244) / 512;

/** 線と面を灰色で描く（スタイルのない {z}/{x}/{y}.pbf のタイル）。 */
const plainVector = new Style({ stroke: new Stroke({ color: "rgba(110,118,132,0.7)", width: 0.8 }), fill: new Fill({ color: "rgba(160,168,180,0.18)" }) });

/**
 * 背景地図の層（いちばん下に置く）。スタイルの読み込みに失敗したら投げる。way は読み方（MIKAGE から開いたとき）。
 * still: タイルを徐々に濃くしない（3D マップ: 描き終えた 1 枚の絵だけを使う）。
 */
export async function baseLayer(b: BaseMap, way?: Way, still = false): Promise<BaseLayer> {
  const url = resolveUrl(b.url);
  if (!url) throw new Error(`相対パスの URL（${b.url}）は、ページを http で開いたときのみ取得可能`);
  const attributions = b.attributions || undefined;
  const via = way?.via;
  const load: Load = way?.load ?? ((u) => (via ? fetch(via(u), { credentials: "same-origin" }) : fetch(u, { credentials: "omit" })));
  if (b.type === "xyz") {
    const source = (minZoom: number) => {
      const s: XYZ = new XYZ({ url, minZoom, maxZoom: b.maxZoom, crossOrigin: "anonymous", attributions, ...(still ? { transition: 0 } : {}), tileLoadFunction: imageLoader(load, () => s) });
      return s;
    };
    const first = source(await levelOf(url, source(0), 0, b.maxZoom, load));
    return new TileLayer({ source: first, maxResolution: farthestOf(first) });
  }
  if (b.type === "mvt") {
    const source = (minZoom: number) => {
      const s: VectorTileSource = new VectorTileSource({ url, format: new MVT(), minZoom, maxZoom: b.maxZoom, attributions, tileLoadFunction: vectorLoader(load, () => s) });
      return s;
    };
    const first = source(await levelOf(url, source(0), 0, b.maxZoom, load));
    return new VectorTileLayer({ source: first, style: plainVector, declutter: true, maxResolution: farthestOf(first) });
  }
  // webfonts: false … 文字の形をネットから読まない（字はブラウザの字体で描く）
  const transformRequest = way?.load ? (u: string) => load(u) : via ? (u: string) => via(u) : null;
  const options = (styleUrl: string) => ({ styleUrl, webfonts: false as const, ...(transformRequest ? { transformRequest } : {}) });
  if (b.type === "esri") {
    const server = url.split("?", 1)[0].replace(/\/+$/, "");
    const styleUrl = b.style ? resolveUrl(b.style) ?? `${server}/resources/styles/root.json` : `${server}/resources/styles/root.json`;
    const [s, service] = await Promise.all([getJson(styleUrl, way), getJson(`${server}?f=json`, way)]);
    return esriLayer(absolutize(esriStyle(s, service as never, server), styleUrl), service as EsriService, options(styleUrl), load, attributions);
  }
  const { apply } = await import("ol-mapbox-style");
  const group = new LayerGroup();
  const style = await getJson(url, way);
  const missing = rewritePmtiles(style);
  if (missing.length) throw new Error(`PMTiles（${missing.join("、")}）は読み込み不可。{z}/{x}/{y} のタイルの URL のスタイルに変更`);
  absolutize(style, url);
  await Promise.all(Object.values(style.sources ?? {}).map(async (src) => {
    const tiles = Array.isArray(src.tiles) ? (src.tiles as string[]) : [];
    if (!tiles.length || src.scheme === "tms" || (src.type !== "vector" && src.type !== "raster")) return;
    const from = Number(src.minzoom) || 0;
    const to = Number(src.maxzoom ?? 22);
    src.minzoom = await levelOf(tiles[0], new XYZ({ urls: tiles, maxZoom: to, tileSize: src.type === "raster" ? Number(src.tileSize ?? 512) : 512 }), from, to, load);
  }));
  await apply(group, style as never, options(url));
  const tops: number[] = [];
  group.getLayers().forEach((l) => {
    if (!(l instanceof VectorTileLayer)) return;
    const source = l.getSource() as VectorTileSource;
    source.setTileLoadFunction(vectorLoader(load, () => source));
    const id = Object.keys(style.sources ?? {}).find((k) => style.sources![k] === source.get("mapbox-source"));
    const top = STYLE_TOP / 2 ** Math.max(source.getTileGrid()!.getMinZoom(), firstZoom(style, id));
    tops.push(top);
    keepAtTop(l, top);
  });
  // （背景の色だけの層。画像のタイルだけのスタイルは、もとのまま）
  if (tops.length) group.getLayers().forEach((l) => { if (!(l instanceof VectorTileLayer)) keepAtTop(l, Math.max(...tops)); });
  // ol-mapbox-style は、タイルのある段・スタイルの minzoom より引くと層を隠す。いちばん引いた所から見える層は、その先でも出す
  const maps = group.getLayers().getArray().filter((l) => l instanceof TileLayer || l instanceof VectorTileLayer);
  const far = Math.max(0, ...maps.map((l) => l.getMaxResolution()));
  for (const l of maps) if (l.getMaxResolution() === far) l.setMaxResolution(farthestOf(l.getSource() as XYZ | VectorTileSource));
  if (attributions) group.getLayers().forEach((l) => (l as TileLayer).getSource?.()?.setAttributions?.(attributions));
  return group;
}

/** 読み先 source のタイルのある最初の段（from: 書いてある最初の段）。 */
const levelOf = (key: string, source: XYZ | VectorTileSource, from: number, to: number, load: Load): Promise<number> =>
  firstLevelOf(key, { grid: source.getTileGrid()!, projection: source.getProjection()?.getCode() ?? "EPSG:3857", url: (c) => source.getTileUrlFunction()(c as [number, number, number], 1, source.getProjection()!) }, from, to, load);

/** Web メルカトルの読み先を、どこまで引いて描くか（levels.ts の farthest）。 */
const farthestOf = (source: XYZ | VectorTileSource): number => {
  const grid = source.getTileGrid()!;
  return farthest(grid, grid.getMinZoom(), grid.getResolution(grid.getMinZoom()));
};

/**
 * ArcGIS の VectorTileServer の層。タイルはサーバーの区切り方（tileInfo）のまま読む（Web メルカトルでなければ、地図の上で座標を変えて描く）。
 * ol-mapbox-style にタイルの読み方を任せると、Web メルカトルの標準の区切りと決めつけるため。
 */
async function esriLayer(style: GlStyle, service: EsriService, options: Record<string, unknown>, load: Load, attributions: string | undefined): Promise<BaseLayer> {
  const scheme = tileScheme(service);
  const src = Object.values(style.sources ?? {}).find((s) => s.type === "vector");
  const tiles = Array.isArray(src?.tiles) ? (src.tiles as string[]) : [];
  if (!tiles.length) throw new Error("背景地図のスタイルに、ベクトルタイルの読み先がない");
  const make = (minZoom: number) => {
    const s: VectorTileSource = new VectorTileSource({
      projection: scheme.projection,
      tileGrid: new TileGrid({ origin: scheme.origin, resolutions: scheme.resolutions, tileSize: scheme.tileSize, minZoom, extent: scheme.extent }),
      urls: tiles,
      tileLoadFunction: vectorLoader(load, () => s),
      // ol-mapbox-style のスタイルは、タイルの中の層の名前を mvt:layer で見る
      format: new MVT({ layerName: "mvt:layer" }),
      attributions,
      // 東西に続ける（タイルの座標系が何でも、くり返すのは地図の Web メルカトルの幅）
      wrapX: true,
    });
    return s;
  };
  const first = await levelOf(tiles[0], make(scheme.minZoom), scheme.minZoom, scheme.resolutions.length - 1, load);
  const source = make(first);
  source.set("mapbox-source", src);
  const layer = new VectorTileLayer({ source, declutter: true, maxResolution: farthest(source.getTileGrid()!, first, scheme.styleResolutions[first]) });
  const { applyStyle, applyBackground } = await import("ol-mapbox-style");
  const opts = { ...options, resolutions: scheme.styleResolutions, updateSource: false };
  await applyStyle(layer, style as never, opts);
  await applyBackground(layer, style as never, opts);
  // タイルのある最初の段より引いても、その段の見た目で
  keepAtTop(layer, scheme.styleResolutions[Math.max(first, Math.min(scheme.styleResolutions.length - 1, Math.ceil(firstZoom(style))))]);
  return new LayerGroup({ layers: [layer] });
}

/**
 * 層の描いたタイルを捨てる。OpenLayers は層を捨てても描いたタイルを捨てないので、読み元を使い回していると、
 * ほかの地図が使っている間、捨てた地図の読んだタイル（形）が読み元に残り続ける。
 */
function forgetTiles(layer: VectorTileLayer): void {
  if (layer.hasRenderer()) layer.getRenderer()?.getTileCache().clear();
}

/** 使い回している背景地図（見本の層と、使っている地図の数）。 */
const shared = new Map<string, { sample: Promise<BaseLayer>; users: number }>();

/**
 * 何枚もの地図（ダッシュボードのパネル）で使う背景地図の層。同じベクトルタイルは 1 度だけ読んで、読んだタイル（形）を使い回す。
 * 画像のタイルはブラウザが使い回すので、地図ごとに作る。使い終わったら drop を呼ぶ（だれも使わなくなれば忘れる）。
 */
export async function sharedBase(b: BaseMap, way?: Way, still = false): Promise<{ layer: BaseLayer; drop: () => void }> {
  if (b.type !== "esri" && b.type !== "mvt") {
    const layer = await baseLayer(b, way, still);
    return { layer, drop: () => layer.dispose() };
  }
  const key = [b.id, b.type, b.url, b.style, way?.load ? "load" : way?.via ? "via" : ""].join("\n");
  const kept = shared.get(key) ?? { sample: baseLayer(b, way), users: 0 };
  shared.set(key, kept);
  kept.users++;
  const leave = () => {
    if (--kept.users === 0 && shared.get(key) === kept) shared.delete(key);
  };
  try {
    const sample = await kept.sample;
    const from = (sample instanceof LayerGroup ? sample.getLayers().item(0) : sample) as VectorTileLayer;
    const layer = new VectorTileLayer({ source: from.getSource()!, style: from.getStyle(), background: from.getBackground() || undefined, declutter: true });
    // 地図記号の絵はあとから読めて、見本の層だけが知らされる
    const changed = () => layer.changed();
    from.on("change", changed);
    return { layer, drop: () => { from.un("change", changed); forgetTiles(layer); layer.dispose(); leave(); } };
  } catch (e) {
    // 読めなかった: 次に使うときに読み直す
    if (shared.get(key) === kept) shared.delete(key);
    throw e;
  }
}
