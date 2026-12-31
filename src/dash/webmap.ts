// ArcGIS Web マップのレイヤーを重ねる（2026-12-20 tsudo: MIKAGE の読む窓口を「広げる（読むだけ・同じポータル）」、
// 「経由じゃなくて、直接」）: 設定ファイルのポータルの Web マップ（アイテムの JSON）を読み、中のフィーチャレイヤーを表にして、
// Web マップと同じ色で地図に重ねる。ここは文字と JSON だけ（DOM なし。単体テストが読む）。読むのは dash/webmaps.ts。
// MIKAGE の core/webmap.py（parse_item_input・plan_web_map）と同じ読み方。
import { sqlName } from "../sql/extra";
import { quoteName } from "../sql/text";
import type { LayerSpec } from "../map/spec";
import { overlaySpec } from "./overlays";

/** ダッシュボードが重ねる Web マップ（Layout.webMaps。開くたびに読み直して表にする）。 */
export interface WebMapRef {
  /** アイテムの URL（…/sharing/rest/content/items/<ID>。/data なし）。 */
  url: string;
  title: string;
}

const ITEM_ID = /^[0-9a-f]{32}$/i;
const LAYER_URL = /^https?:\/\/[^\s?#]+\/(?:FeatureServer|MapServer)\/\d+$/i;
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);
const clean = (url: string) => url.trim().split(/[?#]/)[0].replace(/\/+$/, "");

/** ポータルの URL（…/home…・/apps…・/sharing… を除き、末尾の / なし）。なければ null。 */
export function portalRoot(text: string): string | null {
  let u: URL;
  try {
    u = new URL(text.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const path = u.pathname.replace(/\/(?:home|apps|sharing)(?:\/.*)?$/i, "").replace(/\/+$/, "");
  return `${u.protocol}//${u.host.toLowerCase()}${path}`;
}

/**
 * 入力した Web マップ（アイテムのページ …/home/item.html?id=…、Map Viewer …/apps/mapviewer/index.html?webmap=…、
 * REST の …/sharing/rest/content/items/<ID>、ID だけなら portals の最初のポータル）→ アイテムの URL。読めなければ null。
 */
export function webMapItemUrl(text: string, portals: string[]): string | null {
  const t = text.trim();
  if (ITEM_ID.test(t)) {
    const root = portals.map(portalRoot).find(Boolean);
    return root ? `${root}/sharing/rest/content/items/${t.toLowerCase()}` : null;
  }
  let u: URL;
  try {
    u = new URL(t);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const rest = /^(.*?)\/sharing\/rest\/content\/items\/([0-9a-f]{32})(?:\/|$)/i.exec(u.pathname);
  const id = rest ? rest[2] : ["webmap", "id", "itemId"].map((k) => u.searchParams.get(k) ?? "").find((v) => ITEM_ID.test(v));
  if (!id) return null;
  const path = rest ? rest[1] : /^(.*?)\/(?:home|apps)\//i.exec(u.pathname)?.[1];
  if (path === undefined) return null;
  return `${u.protocol}//${u.host.toLowerCase()}${path.replace(/\/+$/, "")}/sharing/rest/content/items/${id.toLowerCase()}`;
}

/** 設定ファイルのポータル（arcgisPortals・signIn の portal）: ID だけの入力に使う。 */
export function configPortals(raw: unknown): string[] {
  if (!isObj(raw)) return [];
  const out: string[] = [];
  for (const [key, inner] of [["arcgisPortals", "url"], ["signIn", "portal"]] as const) {
    const v = raw[key];
    for (const p of Array.isArray(v) ? v : [v]) {
      const u = typeof p === "string" ? p : isObj(p) && typeof p[inner] === "string" ? p[inner] : "";
      const root = u ? portalRoot(u) : null;
      if (root && !out.includes(root)) out.push(root);
    }
  }
  return out;
}

/** 色の決め方（Web マップのレンダラーから）。column: 色分けの列（"" は 1 色: 列「種類」に題名）。 */
export interface WebMapLook {
  draw: "point" | "area";
  column: string;
  colors: Record<string, string>;
  opacity: number;
}

/** Web マップの 1 つのレイヤー。why が "" なら重ねられる（フィーチャのレイヤー）。 */
export interface WebMapLayer {
  title: string;
  url: string;
  /** Web マップのレイヤーの条件（definitionExpression。読むときにいつも足す）。 */
  where: string | null;
  /** Web マップで表示しているか（していないものは、はじめは選ばない）。 */
  visible: boolean;
  look: WebMapLook;
  why: string;
}

const hex = (rgba: unknown): string | null => {
  if (!Array.isArray(rgba) || rgba.length < 3 || rgba.slice(0, 3).some((x) => typeof x !== "number")) return null;
  return `#${rgba.slice(0, 3).map((x: number) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, "0")).join("")}`;
};
const alpha = (rgba: unknown): number => (Array.isArray(rgba) && typeof rgba[3] === "number" ? Math.max(0, Math.min(1, rgba[3] / 255)) : 1);
/** 塗りのない形（線だけ）の色は線の色。 */
function symbolColor(sym: unknown): { color: string | null; alpha: number; area: boolean } {
  if (!isObj(sym)) return { color: null, alpha: 1, area: false };
  const area = /SFS|PFS|Fill/i.test(String(sym.type ?? ""));
  const fill = hex(sym.color);
  if (fill && alpha(sym.color) > 0) return { color: fill, alpha: alpha(sym.color), area };
  const line = isObj(sym.outline) ? sym.outline.color : undefined;
  return { color: hex(line), alpha: alpha(line), area };
}

const DEFAULT_COLOR = "#4363d8";

/** レンダラー → 色の決め方（単一・個別値。等級は最初の区切りの色で 1 色。ほかは既定の色）。 */
export function lookOf(renderer: unknown, layerOpacity = 1, geometry = ""): WebMapLook {
  const geomArea = /polygon|polyline|line/i.test(geometry);
  const r = isObj(renderer) ? renderer : {};
  const kind = String(r.type ?? "");
  const finish = (column: string, colors: Record<string, string>, a: number, area: boolean): WebMapLook => {
    const draw = area || geomArea ? "area" : "point";
    return { draw, column, colors, opacity: Math.round(Math.max(0.05, Math.min(1, a * layerOpacity * (draw === "area" && a >= 1 ? 0.5 : 1))) * 100) / 100 };
  };
  if (kind === "uniqueValue" && typeof r.field1 === "string" && Array.isArray(r.uniqueValueInfos)) {
    const colors: Record<string, string> = {};
    let a = 1, area = false;
    for (const info of r.uniqueValueInfos) {
      if (!isObj(info)) continue;
      const s = symbolColor(info.symbol);
      if (s.color && info.value !== undefined && info.value !== null) colors[String(info.value)] = s.color;
      a = Math.min(a, s.alpha);
      area ||= s.area;
    }
    return finish(r.field1, colors, a, area);
  }
  const sym = kind === "simple" ? r.symbol : kind === "classBreaks" && Array.isArray(r.classBreakInfos) ? r.classBreakInfos[0]?.symbol : undefined;
  const s = symbolColor(sym);
  return finish("", { "": s.color ?? DEFAULT_COLOR }, s.color ? s.alpha : 1, s.area);
}

/** Web マップの JSON の重ねるレイヤー（グループの中も、テーブルは除く）。上から地図の上の順（JSON は下から）。 */
export function webMapLayers(data: unknown): WebMapLayer[] {
  const out: WebMapLayer[] = [];
  const walk = (items: unknown, parentVisible: boolean, parentOpacity: number, path: string) => {
    if (!Array.isArray(items)) return;
    for (const it of items) {
      if (!isObj(it)) continue;
      const title = String(it.title ?? it.id ?? "").trim() || "レイヤー";
      const visible = parentVisible && it.visibility !== false;
      const opacity = parentOpacity * (typeof it.opacity === "number" ? it.opacity : 1);
      const name = path ? `${path} / ${title}` : title;
      if (Array.isArray(it.layers) && (it.layerType === "GroupLayer" || !it.url)) {
        walk(it.layers, visible, opacity, name);
        continue;
      }
      const url = typeof it.url === "string" ? clean(it.url) : "";
      const def = isObj(it.layerDefinition) ? it.layerDefinition : {};
      const where = typeof def.definitionExpression === "string" && def.definitionExpression.trim() ? def.definitionExpression.trim() : null;
      const look = lookOf(isObj(def.drawingInfo) ? def.drawingInfo.renderer : undefined, opacity, String(def.geometryType ?? ""));
      const type = String(it.layerType ?? "");
      const why = it.featureCollection ? "Web マップの中に保存した地物（サービスなし）"
        : !url ? "URL なし"
        : !LAYER_URL.test(url) ? (/Tiled|VectorTile|WebTiled|Imagery|WMS|WMTS|KML|CSV|GeoJSON|OpenStreetMap/i.test(type) || !/FeatureServer|MapServer/i.test(url) ? `重ね合わせ不可の種類（${type || "不明"}）` : "サービス全体（レイヤーの番号なし）")
        : "";
      out.push({ title: name, url, where, visible, look, why });
    }
  };
  if (isObj(data)) walk(data.operationalLayers, true, 1, "");
  return out.reverse();
}

/** Web マップのレイヤーの SQL での名前の元（WM_ + レイヤーの題名）。重なれば読むときに _2 … */
export const webMapTableName = (title: string) => `WM_${sqlName(title.split(" / ").pop() ?? title)}`;

/** 重ねるレイヤーの問いと描き方（table: 表の SQL での名前）。1 色のものは列「種類」に題名を入れて、その色に。 */
export function webMapOverlay(l: WebMapLayer, table: string): { title: string; text: string; spec: LayerSpec } {
  const short = l.title.split(" / ").pop() ?? l.title;
  if (l.look.column) {
    return { title: short, text: `SELECT * FROM ${quoteName(table)}`, spec: overlaySpec(short, l.look.draw, l.look.column, l.look.colors, l.look.opacity) };
  }
  const t = quoteName(table);
  return {
    title: short,
    text: `SELECT ${t}.*, '${short.replace(/'/g, "''")}' AS "種類" FROM ${t}`,
    spec: overlaySpec(short, l.look.draw, "種類", { [short]: l.look.colors[""] ?? DEFAULT_COLOR }, l.look.opacity),
  };
}
