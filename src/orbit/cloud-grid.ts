// 雲量マップ（MIKAGE の「雲量マップ」ドック: mikage/ui/cloud_dock.py と mikage/qgis_io/cloud_layer.py を移したもの。決まりは同じ）。
// 地図の表示範囲を最大 20 × 20 点の格子（予報の升 0.25° の倍数の間隔）にして予報を聞き、時刻ごとに色を塗る。
// 格子の決め方（mapGrid）は tests/compare で MIKAGE の core/cloud_cover.map_grid と同じ答えか比べる。DOM なし。
import { GRID } from "./weather";
import { type ZoneName, zoneName } from "../core/zone";
import { pyRound } from "../request/py";

/** 格子の 1 辺の点の数の上限（MIKAGE の map_grid の side）。 */
export const GRID_SIDE = 20;
/** 再生で次の時刻へ進む間隔（ms。MIKAGE の FRAME_MS）。 */
export const FRAME_MS = 700;

/** 予報を聞く格子: 間隔（度）・経度（西から東）・緯度（北から南）。 */
export interface CloudGridPlaces {
  step: number;
  lons: number[];
  lats: number[];
}

/** 範囲（度）の予報を聞く場所: 1 辺 side 点まで、GRID の倍数の間隔（MIKAGE の map_grid）。 */
export function mapGrid(west: number, south: number, east: number, north: number, side = GRID_SIDE): CloudGridPlaces {
  const s = Math.max(-90, Math.min(south, north));
  const n = Math.min(90, Math.max(south, north));
  let w = west;
  let e = east;
  if (e < w) [w, e] = [e, w];
  const span = Math.max(e - w, n - s, GRID);
  const step = Math.max(GRID, Math.ceil(span / side / GRID) * GRID);
  const axis = (lo: number, hi: number) => {
    const a = Math.floor(lo / step);
    const b = Math.ceil(hi / step);
    const out: number[] = [];
    for (let k = a; k <= b; k++) out.push(k * step);
    return out;
  };
  return { step, lons: axis(w, e), lats: axis(s, n).reverse().filter((v) => v >= -90 && v <= 90) };
}

/** 格子の場所（予報を聞く経度・緯度。北の行から、行の中は西から。日付変更線をまたぐ範囲でも、経度は -180〜180 の中で聞く）。 */
export const gridPlaces = (g: CloudGridPlaces): [number, number][] => {
  const inWorld = (lon: number) => (lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon);
  return g.lats.flatMap((lat) => g.lons.map((lon): [number, number] => [inWorld(lon), lat]));
};

// ---- 見た目（値・色・透明度 0〜255 の段を間でつなぐ。white・color は MIKAGE の STYLES と同じ） ---------------------------

/** mono は気象衛星の画像のような白黒（ダッシュボードだけ。既定）。 */
export type CloudStyle = "mono" | "white" | "color";
export const STYLES: Record<CloudStyle, [number, string, number][]> = {
  mono: [[0, "#000000", 140], [30, "#5c5c5c", 155], [60, "#a6a6a6", 175], [100, "#ffffff", 210]],
  white: [[0, "#ffffff", 0], [20, "#ffffff", 40], [60, "#f8f9fa", 150], [100, "#e9ecef", 235]],
  color: [[0, "#2b8a3e", 70], [30, "#94d82d", 160], [60, "#fab005", 175], [100, "#e03131", 195]],
};
export const STYLE_LABELS: Record<CloudStyle, string> = {
  mono: "モノクロ（黒＝晴れ・白＝雲）", white: "白（雲の濃さ）", color: "色分け（緑＝少・赤＝多）",
};

const hex = (c: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number];

/** 雲量（%）の色と透明度（[r, g, b, 0〜255]。段の間はつなぐ・外は端の段）。 */
export function styleColor(style: CloudStyle, pct: number): [number, number, number, number] {
  const stops = STYLES[style] ?? STYLES.white;
  const at = (i: number): [number, number, number, number] => [...hex(stops[i][1]), stops[i][2]];
  if (!(pct > stops[0][0])) return at(0);
  for (let i = 1; i < stops.length; i++) {
    if (pct <= stops[i][0]) {
      const f = (pct - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
      const a = at(i - 1);
      const b = at(i);
      return a.map((v, k) => Math.round(v + (b[k] - v) * f)) as [number, number, number, number];
    }
  }
  return at(stops.length - 1);
}

/** CSS の色（rgba）。 */
export function styleCss(style: CloudStyle, pct: number): string {
  const [r, g, b, a] = styleColor(style, pct);
  return `rgba(${r},${g},${b},${Math.round((a / 255) * 1000) / 1000})`;
}

// ---- 時刻 ---------------------------------------------------------------------------------------------

const p2 = (n: number) => String(n).padStart(2, "0");
const utcParts = (ms: number) => {
  const d = new Date(ms);
  return { day: `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`, md: `${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`, hm: `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` };
};

/** 「2026-11-08 06:00 UTC（日本時間 15:00）」（時刻の表示が UTC なら UTC だけ。日が違えば「11-09 03:00」。MIKAGE の time_text）。 */
export function cloudTimeText(ms: number, zone: ZoneName = zoneName.value): string {
  const u = utcParts(ms);
  const head = `${u.day} ${u.hm} UTC`;
  if (zone === "utc") return head;
  const j = utcParts(ms + 9 * 3600000);
  return `${head}（日本時間 ${j.day === u.day ? j.hm : `${j.md} ${j.hm}`}）`;
}

/** 予報を作った時刻からの差「予報 +6 h」「予報 −3 h」（時間は Python の round。作った時刻が分からなければ ""。MIKAGE の lead_text）。 */
export function leadText(ms: number, issued: number): string {
  if (!Number.isFinite(issued)) return "";
  const hours = pyRound((ms - issued) / 3600000);
  return `予報 ${hours >= 0 ? "+" : "−"}${Math.abs(hours)} h`;
}

/** 時刻の並び（昇順）で ms に最も近いものの番号（なければ 0。MIKAGE の CloudFile.nearest）。 */
export function nearestIndex(times: readonly number[], ms: number): number {
  let best = 0;
  for (let i = 1; i < times.length; i++) if (Math.abs(times[i] - ms) < Math.abs(times[best] - ms)) best = i;
  return best;
}
