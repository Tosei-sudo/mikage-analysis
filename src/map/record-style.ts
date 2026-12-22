// 地図の記録の見た目（OpenLayers の Style）: 点・記号・線・面・観測記録の印・クイックルック。ダッシュボードの地図（dash/panel-map.ts）と、
// 3D マップの地面に貼る形（map3d/drape.ts）が同じものを使う。
import type { FeatureLike } from "ol/Feature";
import { Circle as CircleStyle, Fill, Icon, Stroke, Style, Text } from "ol/style";
import type { Look } from "../dash/script";
import { markCanvas } from "../icons/icons";
import { symbolOf } from "../ui/map/ctl";
import { radiusOf } from "./build";
import { colorsFrom, cssColor, rgb } from "./colors";
import { obsMarkStyles } from "./obs-marks";
import { type Thumb, quicklookStyles } from "./quicklook";
import type { LayerSpec } from "./spec";

// 画面の色（1 回の描画の間は読み直さない。記録ごとに読むと重い）。パネルごとに色を変えられるので、描く地図の要素から読む
let theme: { surface: string; ink: string } | null = null;
function colors(): { surface: string; ink: string } {
  if (!theme) {
    theme = { surface: cssColor("--surface") || "#ffffff", ink: cssColor("--foreground") || "#1d2433" };
    queueMicrotask(() => { theme = null; });
  }
  return theme;
}
/** これから描く地図の色を読む。 */
export function colorsOf(el: Element): void {
  theme = null;
  colorsFrom(el, colors);
}
export const surface = () => colors().surface;
export const ink = () => colors().ink;

let probe: CanvasRenderingContext2D | null = null;
const rgbaKept = new Map<string, string>();
/** CSS の色 → rgba(…)（不透明度を掛ける）。 */
export function rgba(color: string, alpha: number): string {
  const key = `${color}|${alpha}`;
  let out = rgbaKept.get(key);
  if (out === undefined) {
    if (rgbaKept.size > 2000) rgbaKept.clear();
    rgbaKept.set(key, (out = rgbaOf(color, alpha)));
  }
  return out;
}
function rgbaOf(color: string, alpha: number): string {
  probe ??= document.createElement("canvas").getContext("2d");
  let c = color;
  if (probe) {
    probe.fillStyle = "#888888";
    probe.fillStyle = color;
    c = String(probe.fillStyle);
  }
  const m = /rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/.exec(c);
  const [r, g, b] = m ? [Number(m[1]), Number(m[2]), Number(m[3])] : rgb(c);
  const a = (m ? Number(m[4]) : 1) * alpha;
  return `rgba(${r},${g},${b},${Math.round(a * 1000) / 1000})`;
}

/** 使い回す見た目（形・記号・色・大きさ・印ごと）。 */
export class Styles {
  private all = new Map<string, Style>();
  /** 同じ見た目の Style を使い回す（id は見た目を決めるものすべて。画面の色も含める）。 */
  kept(id: string, make: () => Style): Style {
    const key = `${id}|${ink()}|${surface()}`;
    let s = this.all.get(key);
    if (!s) {
      if (this.all.size > 500) this.all.clear();
      this.all.set(key, (s = make()));
    }
    return s;
  }
}

/** 使い回す見た目に名札を付ける（名札は記録ごとに違うので別の Style に）。 */
const named = (style: Style, text: Text | undefined): Style | Style[] => (text ? [style, new Style({ text, zIndex: style.getZIndex() })] : style);

export interface RecordLook {
  f: FeatureLike;
  spec: LayerSpec;
  /** 式・色のルールの見た目。 */
  look: Look | null;
  sel: boolean;
  /** ほかの記録を選んでいる（薄く）。 */
  dim: boolean;
  /** 色の列の値 → 色。 */
  color: (v: unknown) => string;
  sizeRange: [number, number] | null;
  thumb: () => Thumb;
  resolution: number;
  styles: Styles;
}

/** 1 つの記録の見た目。 */
export function recordStyle({ f, spec, look, sel, dim, color, sizeRange, thumb, resolution, styles }: RecordLook): Style | Style[] {
  const c = look?.color ?? color(f.get("c"));
  // 印があるときは、印のないものを薄く
  const alpha = (look?.opacity ?? 1) * (dim ? 0.3 : 1);
  // 観測記録の印（MIKAGE と同じ形）
  if (spec.draw === "obs") return obsMarkStyles(f, c, sel, alpha, ink(), resolution, !spec.label);
  if (spec.draw === "quicklook") return quicklookStyles(f, thumb(), c, sel, alpha, ink(), resolution);
  const type = f.getGeometry()!.getType();
  const text = look?.label && !spec.label ? new Text({ text: look.label, font: "11px system-ui, sans-serif", offsetY: -14, fill: new Fill({ color: ink() }), stroke: new Stroke({ color: surface(), width: 3 }) }) : undefined;
  if (type === "Point" || type === "MultiPoint") {
    const r = f.get("vertex") ? 2.5 : look?.size ?? radiusOf(f.get("s"), sizeRange);
    // 点の記号（形・絵・画像。値ごとの記号があればそれ）
    const v = f.get("c");
    const icon = spec.draw === "point" && (spec.icon || spec.icons) ? symbolOf(spec, v === null || v === undefined || v === "" ? null : String(v)) : undefined;
    if (icon) {
      const size = Math.max(r, icon.glyph || icon.image ? 8 : r) + (sel ? 2 : 0);
      const fill = rgba(c, alpha);
      const mark = styles.kept(`icon|${JSON.stringify(icon)}|${fill}|${size}|${sel}`, () => new Style({
        image: new Icon({ declutterMode: "none", img: markCanvas(icon, size, { fill, edge: surface(), ring: sel ? ink() : undefined, ringWidth: 2.5 }, 2), scale: 0.5 }), zIndex: sel ? 10 : 1,
      }));
      return named(mark, text);
    }
    return named(styles.kept(`dot|${rgba(c, alpha)}|${r}|${sel}`, () => new Style({
      image: new CircleStyle({ declutterMode: "none", radius: sel ? r + 2 : r, fill: new Fill({ color: rgba(c, alpha) }), stroke: new Stroke({ color: sel ? ink() : surface(), width: sel ? 2.5 : 1.2 }) }),
      zIndex: sel ? 10 : 1,
    })), text);
  }
  if (type === "LineString" || type === "MultiLineString") {
    const width = sel ? 4 : look?.size ?? 2;
    const gap = Boolean(f.get("gap"));
    return named(styles.kept(`line|${rgba(c, alpha)}|${width}|${gap}|${sel}`, () => new Style({
      stroke: new Stroke({ color: sel ? ink() : rgba(c, alpha), width, lineDash: gap ? [4, 6] : undefined, lineCap: "round" }), zIndex: sel ? 10 : 1,
    })), text);
  }
  // 面の塗り（そのままの色・枠なし。雲量の格子）
  const fill = look?.fill;
  if (fill) return named(styles.kept(`fill|${fill}|${sel}`, () => new Style({ fill: new Fill({ color: fill }), stroke: sel ? new Stroke({ color: ink(), width: 3 }) : undefined, zIndex: sel ? 10 : 1 })), text);
  return named(styles.kept(`area|${rgba(c, alpha)}|${alpha}|${sel}`, () => new Style({
    fill: new Fill({ color: rgba(c, 0.42 * alpha) }), stroke: new Stroke({ color: sel ? ink() : rgba(c, alpha), width: sel ? 3 : 1.2 }), zIndex: sel ? 10 : 1,
  })), text);
}
