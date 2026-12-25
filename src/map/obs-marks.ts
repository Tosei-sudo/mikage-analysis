// 地図の観測記録の印（MIKAGE の観測記録ドックの地図の印と同じ形: ui/obs_overlay.py）。
// 在: 大分類の色の丸（白い縁）、長さと向きがあれば後端 → 前端の線と前端の矢印、幅もあれば外形。
// 消失・不在: 大分類の色の白抜きのひし形。不可: 灰色の点線の丸に「?」。名札は分類名(名前)と活動（消失・不在・不可は括弧で。層の tag が "name" なら名前と活動）。
// 名札だけ重なりを間引く（層を declutter にして、印は declutterMode "none"）。
import type { FeatureLike } from "ol/Feature";
import LineString from "ol/geom/LineString";
import Point from "ol/geom/Point";
import Polygon from "ol/geom/Polygon";
import { Circle as CircleStyle, Fill, RegularShape, Stroke, Style, Text } from "ol/style";
import type { ObsState } from "../dash/obs";

/** 1 件の印（build.ts が地図の座標で作る）。 */
export interface ObsMark {
  state: ObsState;
  label: string;
  /** 前端と後端（地図の座標）。 */
  ends: [number[], number[]] | null;
  /** 外形の四隅（地図の座標）。 */
  outline: number[][] | null;
}

/** 不可の色（MIKAGE の UNSEEN_COLOR）。 */
export const UNSEEN_COLOR = "#6b7280";
/** 名札を出す縮尺（1 画素の m。これより寄ったときだけ。離れていると名札で埋まる）。 */
export const LABEL_RESOLUTION = 40;

/** 丸の下に隠れる長さ（画面の画素）: これより短い記録は、丸だけ・丸と矢印だけを描く（隠れて見えない形を描かない）。 */
const HIDDEN_ALL = 3;
const HIDDEN_LINE = 12;
const dots = new Map<string, Style>();
/** 在の丸（同じ見た目を使い回す）。 */
function dot(color: string, edge: string, sel: boolean, zIndex: number): Style {
  return kept(dots, `${color}|${edge}|${sel}`, () => new Style({ image: new CircleStyle({ declutterMode: "none", radius: sel ? 9 : 7, fill: new Fill({ color }), stroke: new Stroke({ color: edge, width: 2 }) }), zIndex }));
}
/** 同じ見た目のものを使い回す（500 種類まで）。 */
function kept<T>(all: Map<string, T>, key: string, make: () => T): T {
  let s = all.get(key);
  if (!s) {
    if (all.size > 500) all.clear();
    all.set(key, (s = make()));
  }
  return s;
}

/**
 * 白抜きのひし形（消失・不在）。記録ごとに作ってはいけない: 塗りが透明な形は、OpenLayers が 1 つごとに当たり判定用の canvas を作り、
 * canvas は 1 枚で 50 KB ほど使う（消失・不在の記録 1 万件で 1 GB を超え、ページがメモリ不足で落ちた。2026-12-25）。
 */
const diamonds = new Map<string, RegularShape>();
const diamond = (color: string, width: number, sel: boolean): RegularShape => kept(diamonds, `${color}|${width}|${sel}`, () =>
  new RegularShape({ declutterMode: "none", points: 4, radius: sel ? 10 : 8, angle: 0, stroke: new Stroke({ color, width }), fill: new Fill({ color: "rgba(0,0,0,0)" }) }));

function rgba(hex: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

/**
 * 観測記録の印の形（OpenLayers の Style の並び）。color: 大分類の色、sel: 選んでいる、alpha: 薄く（ほかを選んでいるとき 0.3）、
 * ink: 選んだ印の縁の色、resolution: 今の縮尺（寄っているときだけ名札）、names: 名札を出すか（ラベルを決めた層は labels.ts が出す）。
 */
export function obsMarkStyles(f: FeatureLike, color: string, sel: boolean, alpha: number, ink: string, resolution: number, names = true): Style[] {
  const m = f.get("obs") as ObsMark | undefined;
  const at = f.getGeometry() as Point;
  if (!m) return [new Style({ image: new CircleStyle({ declutterMode: "none", radius: 6, fill: new Fill({ color: rgba(color, alpha) }), stroke: new Stroke({ color: "#fff", width: 1.5 }) }) })];
  const c = rgba(color, alpha);
  const white = rgba("#ffffff", Math.min(1, alpha + 0.2));
  const z = sel ? 10 : 1;
  const out: Style[] = [];
  // 離れた縮尺では、在の丸に隠れる外形・線・矢印を描かない（白抜きの印は中が見えるのですべて描く）
  const px = m.ends && m.state === "在" && !sel ? Math.hypot(m.ends[0][0] - m.ends[1][0], m.ends[0][1] - m.ends[1][1]) / resolution : Infinity;
  if (m.outline && m.state === "在" && px > HIDDEN_LINE) {
    const ring = new Polygon([[...m.outline, m.outline[0]]]);
    if (sel) out.push(new Style({ geometry: ring, stroke: new Stroke({ color: ink, width: 8, lineJoin: "round" }), zIndex: z }));
    out.push(new Style({ geometry: ring, stroke: new Stroke({ color: white, width: 4 }), zIndex: z }));
    out.push(new Style({ geometry: ring, fill: new Fill({ color: rgba(color, (sel ? 0.35 : 0.18) * alpha) }), stroke: new Stroke({ color: c, width: sel ? 3 : 2 }), zIndex: z }));
  }
  if (m.ends && m.state !== "不可" && px > HIDDEN_ALL) {
    const [front, rear] = m.ends;
    if (px > HIDDEN_LINE) {
      const line = new LineString([rear, front]);
      if (sel) out.push(new Style({ geometry: line, stroke: new Stroke({ color: ink, width: 9, lineCap: "round" }), zIndex: z }));
      out.push(new Style({ geometry: line, stroke: new Stroke({ color: white, width: 6 }), zIndex: z }));
      out.push(new Style({ geometry: line, stroke: new Stroke({ color: c, width: 3 }), zIndex: z }));
    }
    // 前端の矢印（線の向き。地図を回しても線に沿う）
    out.push(new Style({
      geometry: new Point(front),
      image: new RegularShape({
        declutterMode: "none", points: 3, radius: 7, fill: new Fill({ color: c }), stroke: new Stroke({ color: white, width: 1.5 }),
        rotation: Math.PI / 2 - Math.atan2(front[1] - rear[1], front[0] - rear[0]), rotateWithView: true,
      }),
      zIndex: z,
    }));
  }
  if (sel) out.push(new Style({ geometry: at, image: new CircleStyle({ declutterMode: "none", radius: 13, stroke: new Stroke({ color: ink, width: 3 }) }), zIndex: z + 1 }));
  if (m.state === "在") {
    out.push(dot(c, white, sel, z + 1));
  } else if (m.state === "不可") {
    out.push(new Style({
      geometry: at,
      image: new CircleStyle({ declutterMode: "none", radius: sel ? 9 : 7, fill: new Fill({ color: rgba("#ffffff", 0.67 * alpha) }), stroke: new Stroke({ color: rgba(UNSEEN_COLOR, alpha), width: 2, lineDash: [2, 1.5] }) }),
      text: new Text({ declutterMode: "none", text: "?", font: "bold 11px system-ui, sans-serif", fill: new Fill({ color: rgba(UNSEEN_COLOR, alpha) }) }),
      zIndex: z + 1,
    }));
  } else {
    // 消失・不在: 白抜きのひし形（下に白い縁で、画像の上でも見える）
    out.push(new Style({ geometry: at, image: diamond(white, 5, sel), zIndex: z + 1 }));
    out.push(new Style({ geometry: at, image: diamond(c, 3, sel), zIndex: z + 1 }));
  }
  if (names && m.label && (sel || resolution <= LABEL_RESOLUTION)) {
    out.push(new Style({
      geometry: at,
      text: new Text({
        text: m.label, font: `${sel ? "bold " : ""}11px system-ui, sans-serif`, offsetY: sel ? -20 : -17,
        fill: new Fill({ color: rgba(m.state === "不可" ? "#4b5563" : "#111111", Math.max(alpha, 0.5)) }), stroke: new Stroke({ color: "#ffffff", width: 3 }),
      }),
      zIndex: z + 2,
    }));
  }
  return out;
}

/** 凡例に足す印（消失・不在・不可があるとき）。 */
export function obsLegendExtras(states: Set<ObsState>): [string, string][] {
  const out: [string, string][] = [];
  if (states.has("消失") || states.has("不在")) out.push(["#a1a1aa", "◇ 消失・不在"]);
  if (states.has("不可")) out.push([UNSEEN_COLOR, "? 不可"]);
  return out;
}
