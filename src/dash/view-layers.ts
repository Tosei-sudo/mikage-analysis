// 表示の部品が地図に重ねるもの（撮像の機会のシーン・次に撮れる日の地域の色・衛星パス・雲量の格子 …）。部品はページで
// 計算した形を、行（WKT の列と値）と地図の層の決め方（LayerSpec）にして置き、ダッシュボードの地図のパネルが既存の
// 描き方（色分け・凡例・押すと値）で重ねる。部品ごとに 1 つ（owner はパネルの id）。パネルを消すと部品が外す。DOM なし。
import { signal } from "@preact/signals-react";
import type { LayerSpec } from "../map/spec";
import type { Raster } from "../map/raster";
import type { LonLatBox } from "../map/world";
import type { MapInput } from "./panel-map";
import type { Look } from "./script";

export const viewLayers = signal<Record<string, MapInput>>({});

/**
 * ダッシュボードの地図の表示範囲（経度・緯度の [西, 南, 東, 北]。最後に動いた地図のもの。地図がなければ null）。西は -180〜180 で、
 * 日付変更線をまたぐと東が 180 を超える（-180〜180 の中の範囲に分けるには aoi.ts の splitBox）。
 */
export const mapExtent = signal<LonLatBox | null>(null);

const NONE = new Set<number>();

/** 地図の層（1 色・色分けの列・面の透明度）。WKT は SHAPE の列。 */
export function viewSpec(name: string, patch: Partial<LayerSpec> = {}): LayerSpec {
  return {
    name, draw: "area", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category", size: "", weight: "",
    radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.8, visible: true, ...patch,
  };
}

/** owner の重ねるものを置く（null で外す）。形（specs・columns・rows）か、格子の画像（raster）。 */
export function setViewLayer(owner: string, layer: {
  title: string; specs?: LayerSpec[]; columns?: string[]; rows?: unknown[][]; selected?: Set<number>;
  /** 格子の画像（雲量）。 */
  raster?: Raster;
  /** 行ごとの見た目（色・太さ・透明度・文字・面の塗り）。 */
  looks?: (Look | null)[];
  /** false: 地図をこの重ねるものに寄せない（地図の表示範囲から作ったもの: 雲量の格子）。 */
  fit?: boolean;
  /** 凡例の項目（色・文字）。なければ層の色分けから。 */
  legend?: [string, string][];
} | null): void {
  const all = { ...viewLayers.peek() };
  if (!layer) {
    if (!(owner in all)) return;
    delete all[owner];
  } else {
    all[owner] = {
      key: `view:${owner}`, specs: layer.specs ?? [], data: { columns: layer.columns ?? [], rows: layer.rows ?? [], at: Date.now(), text: "" }, looks: layer.looks ?? null,
      selected: layer.selected ?? NONE, areas: null, title: layer.title, ...(layer.fit === false ? { fit: false } : {}), ...(layer.legend ? { legend: layer.legend } : {}),
      ...(layer.raster ? { raster: layer.raster } : {}),
    };
  }
  viewLayers.value = all;
}

/** 地図のパネルが重ねるもの。 */
export const viewMapInputs = (all: Record<string, MapInput>): MapInput[] => Object.values(all);

// ---- WKT ----------------------------------------------------------------------------------------------

const f = (x: number) => (Math.round(x * 1e6) / 1e6).toString();
const pt = ([x, y]: readonly number[]) => `${f(x)} ${f(y)}`;

/** 経度・緯度の線（日付変更線をまたぐところで切り、どちらも ±180° まで届かせる）→ LINESTRING か MULTILINESTRING。2 点に満たなければ null。 */
export function lineWkt(points: readonly (readonly number[])[]): string | null {
  const parts: (readonly number[])[][] = [[]];
  for (let i = 0; i < points.length; i++) {
    if (i > 0 && Math.abs(points[i][0] - points[i - 1][0]) > 180) {
      const [[x0, y0], [x1, y1]] = [points[i - 1], points[i]];
      const edge = x1 < x0 ? 180 : -180;
      const run = x1 + 2 * edge - x0;
      const y = run ? y0 + ((y1 - y0) * (edge - x0)) / run : y0;
      parts[parts.length - 1].push([edge, y]);
      parts.push([[-edge, y]]);
    }
    parts[parts.length - 1].push(points[i]);
  }
  const ok = parts.filter((p) => p.length >= 2);
  if (!ok.length) return null;
  return ok.length === 1 ? `LINESTRING (${ok[0].map(pt).join(", ")})` : `MULTILINESTRING (${ok.map((p) => `(${p.map(pt).join(", ")})`).join(", ")})`;
}

/** 輪（閉じていなくてよい）→ POLYGON。日付変更線をまたぐ輪は西側に寄せる（経度を連続に）。3 点に満たなければ null。 */
export function polygonWkt(rings: readonly (readonly (readonly number[])[])[]): string | null {
  const out: string[] = [];
  for (const ring of rings) {
    if (ring.length < 3) continue;
    const xs: number[][] = [];
    let prev = ring[0][0];
    for (const [x, y] of ring) {
      let lon = x;
      while (lon - prev > 180) lon -= 360;
      while (prev - lon > 180) lon += 360;
      xs.push([lon, y]);
      prev = lon;
    }
    const first = xs[0];
    const last = xs[xs.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) xs.push(first);
    out.push(`(${xs.map(pt).join(", ")})`);
  }
  return out.length ? `POLYGON (${out.join(", ")})` : null;
}

export const pointWkt = (p: readonly number[]): string => `POINT (${pt(p)})`;
