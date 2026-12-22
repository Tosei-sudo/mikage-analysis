// 背景地図のタイルの「ない」の扱い。地図のサーバーには、どの段にもタイルがあるとは限らない（地理院の淡色・写真は段 2 から、
// ベクトルは段 4 から。社内のサーバーは作った縮尺から）。ない段まで引くと背景地図が消えるので、タイルのある最初の段を
// 先に確かめ、それより引いたときはその段のタイルを縮めて描く（basemap.ts が読み先の minZoom に入れる）。DOM なし。
import type TileGrid from "ol/tilegrid/TileGrid";
import { transform } from "ol/proj";
import { toSize } from "ol/size";

/** タイル・スタイルの読み方（直接・MIKAGE 経由。src/map/base-way.ts）。 */
export type Load = (url: string) => Promise<Response>;

/** サーバーにそのタイルがないときの答え（データのない所・作っていない段）。 */
const MISSING = new Set([204, 400, 404, 410]);
/** 混んでいる・届かないだけのときの読み直し（ミリ秒）。OpenLayers は 1 度失敗したタイルを読み直さない。 */
const WAITS = [700, 3000];

/**
 * 1 つのサーバーに 1 度に求めるタイルの数。引いたときは画面のタイル 1 枚を何百枚ものタイルから作ることがあり、OpenLayers は
 * それを 1 度に求める（ブラウザが断る・MIKAGE へのほかの要求が待たされる）。
 */
const AT_ONCE = 16;
const lines = new Map<string, { busy: number; waiting: (() => void)[] }>();

/** サーバーごとに AT_ONCE 件ずつ。待っているものは新しい順に（今見ている所を先に）。 */
async function inLine<T>(url: string, ask: () => Promise<T>): Promise<T> {
  const origin = /^[a-z]+:\/\/[^/?#]+/i.exec(url)?.[0] ?? "";
  let line = lines.get(origin);
  if (!line) lines.set(origin, (line = { busy: 0, waiting: [] }));
  if (line.busy >= AT_ONCE) await new Promise<void>((go) => line.waiting.push(go));
  else line.busy++;
  try {
    return await ask();
  } finally {
    // 待っているものがあれば、席をそのまま渡す
    const next = line.waiting.pop();
    if (next) next();
    else line.busy--;
  }
}

/** ないと分かったタイル（URL → 分かった時刻）。引いた絵・3D マップの地面は同じタイルを何度も求めるので、しばらく聞き直さない。 */
const absent = new Map<string, number>();
const ABSENT_MS = 10 * 60_000;
const ABSENT_MAX = 50_000;

/** タイルを読む。ないタイルは null。混んでいる（5xx・429）・届かないときは少し待って読み直し、それでもだめなら投げる。 */
export async function readTile(load: Load, url: string, waits = WAITS): Promise<Response | null> {
  if (Date.now() - (absent.get(url) ?? -Infinity) < ABSENT_MS) return null;
  for (let tried = 0; ; tried++) {
    let why: unknown;
    try {
      const r = await inLine(url, () => load(url));
      if (MISSING.has(r.status)) {
        if (absent.size >= ABSENT_MAX) absent.clear();
        absent.set(url, Date.now());
        return null;
      }
      if (r.ok) return r;
      why = new Error(String(r.status));
      if (r.status < 500 && r.status !== 429) tried = waits.length;
    } catch (e) {
      why = e;
    }
    if (tried >= waits.length) throw why;
    await new Promise((ok) => setTimeout(ok, waits[tried]));
  }
}

/** タイルがあるか確かめる所（経度・緯度）。世界の地図にも日本だけの地図にもタイルがある、日本のおもな都市。 */
const PLACES = [[139.7, 35.7], [135.5, 34.7], [130.4, 33.6], [141.3, 43.1], [127.7, 26.2]];
/** 確かめる段の数と、待つ時間の上限（ミリ秒）。 */
const DEEP = 8;
const PATIENCE_MS = 10_000;

export interface Levels {
  grid: TileGrid;
  projection: string;
  url: (coord: number[]) => string | undefined;
}

/** 段 z で確かめるタイルの URL（日本のおもな所と、地図の範囲の真ん中。範囲の外は見ない）。 */
export function placesAt({ grid, projection, url }: Levels, z: number): string[] {
  const e = grid.getExtent();
  const spots = PLACES.map((p) => transform(p, "EPSG:4326", projection));
  if (e) spots.push([(e[0] + e[2]) / 2, (e[1] + e[3]) / 2]);
  const urls = spots.filter(([x, y]) => !e || (x >= e[0] && x <= e[2] && y >= e[1] && y <= e[3])).map((c) => url(grid.getTileCoordForCoordAndZ(c, z)));
  return [...new Set(urls)].filter((u): u is string => Boolean(u));
}

/** from から to の段のうち、タイル（中身のあるもの）のある最初の段。見つからなければ from。 */
export async function firstLevel(levels: Levels, from: number, to: number, load: Load): Promise<number> {
  for (let z = from; z <= Math.min(to, from + DEEP); z++) {
    for (const u of placesAt(levels, z)) {
      const r = await readTile(load, u, []);
      if (r && (await r.arrayBuffer()).byteLength) return z;
    }
  }
  return from;
}

/** 確かめた段（地図ごとに 1 度だけ。何枚ものパネルで使う）。 */
const known = new Map<string, Promise<number>>();

/** firstLevel を地図ごとに覚える。確かめられなければ（届かない・遅い）from のままで、次に使うときに確かめ直す。 */
export async function firstLevelOf(key: string, levels: Levels, from: number, to: number, load: Load): Promise<number> {
  let asked = known.get(key);
  if (!asked) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("時間切れ")), PATIENCE_MS); });
    asked = Promise.race([firstLevel(levels, from, to, load), late]).finally(() => clearTimeout(timer));
    known.set(key, asked);
    asked.catch(() => known.delete(key));
  }
  return asked.catch(() => from);
}

/** いちばん引いたときに読むタイルの数の上限（段 5 の世界全体 = 1,024 枚まで）。 */
const MANY = 1100;

/**
 * 段 first（解像度 resolution）のタイルを縮めて描く、いちばん引いた解像度。世界全体・地図の範囲全体でもタイルが多すぎなければ
 * どこまでも。細かい段からしかなく範囲も分からない地図は、3 段引いた所まで（その先は何万枚ものタイルをサーバーに求めてしまう）。
 */
export function farthest(grid: TileGrid, first: number, resolution: number): number {
  const all = grid.getFullTileRange(first);
  // 範囲の分からない地図は、世界全体とみなす（resolution は Web メルカトルの m / 画素）
  const count = all ? all.getWidth() * all.getHeight() : (40_075_017 / (resolution * toSize(grid.getTileSize(first))[0])) ** 2;
  return count <= MANY ? Infinity : resolution * 8;
}

type StyleLayer = { type?: string; source?: string; minzoom?: number; layout?: { visibility?: string } };
const SHAPES = new Set(["fill", "line", "fill-extrusion", "circle", "raster"]);

/** スタイルが何かを描き始める zoom（背景の色と文字だけの間は、地図が消えたように見える）。source: その読み先の層だけ。 */
export function firstZoom(style: { layers?: unknown }, source?: string): number {
  const layers = (Array.isArray(style.layers) ? style.layers : []) as StyleLayer[];
  const from = layers.filter((l) => SHAPES.has(l.type ?? "") && l.layout?.visibility !== "none" && (source === undefined || l.source === source)).map((l) => l.minzoom ?? 0);
  return from.length ? Math.max(0, Math.min(...from)) : 0;
}
