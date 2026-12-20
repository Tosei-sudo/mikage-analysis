// 建物の立体の色と三角形（Three.js と Canvas の両方が使う）。色は MIKAGE の「立体」タブ（ui/building_view.py の COLORS）と同じ:
// 屋根・壁・床、開口部の板（開いた口は暗く、閉じた・不明の窓はガラス、扉は茶）。周りの建物は地の色に寄せて淡く。DOM なし。
import type { Face, P3 } from "./shape";
import { triangulate3d } from "./shape";
import type { Shown } from "./scene";

export interface Palette {
  bg: string;
  grid: string;
  roof: string;
  wall: string;
  floor: string;
  hole: string;
  glass: string;
  door: string;
  north: string;
  edge: string;
  text: string;
}
export const PALETTES: Record<"light" | "dark", Palette> = {
  light: { bg: "#dfe6ed", grid: "rgba(55,78,102,0.2)", roof: "#b5563f", wall: "#e6e1d6", floor: "#a9a59c", hole: "#23262a", glass: "#7fa9cc", door: "#7a5a3e", north: "#c62828", edge: "rgba(29,39,51,0.45)", text: "#1d2733" },
  dark: { bg: "#1a1f25", grid: "rgba(205,218,232,0.14)", roof: "#a8533f", wall: "#cdc7ba", floor: "#8d897f", hole: "#08090a", glass: "#6d97ba", door: "#6e5139", north: "#ef6b6b", edge: "rgba(0,0,0,0.55)", text: "#e3e8ee" },
};
/** 光の向き（MIKAGE の LIGHT。x 東・y 北・z 上）。 */
export const LIGHT: P3 = [0.4, -0.5, 0.77];
/** 周りの建物を地の色に寄せる割合。 */
export const AROUND_FADE = 0.45;

export const paletteOf = (dark: boolean): Palette => PALETTES[dark ? "dark" : "light"];

/** 面の色（開口部は開閉と種類で）。 */
export function faceColor(f: Face, p: Palette): string {
  if (f.kind === "opening") {
    if (f.state === "開") return p.hole;
    return f.what === "扉" ? p.door : p.glass;
  }
  return f.kind === "roof" ? p.roof : f.kind === "floor" ? p.floor : p.wall;
}

/** "#rrggbb" か "rgba(…)" → [r, g, b]（0〜1）。 */
export function rgbOf(color: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(color);
  if (m) {
    const n = parseInt(m[1], 16);
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }
  const r = /rgba?\(([^)]+)\)/.exec(color);
  if (r) {
    const [a, b, c] = r[1].split(",").map((x) => Number(x.trim()) / 255);
    return [a, b, c];
  }
  return [0.5, 0.5, 0.5];
}

export const mix = (a: [number, number, number], b: [number, number, number], t: number): [number, number, number] => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const cssOf = (c: [number, number, number]) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

/** 建物の三角形（位置 9 つずつ・色 9 つずつ）。周りの建物は淡く。 */
export function trianglesOf(s: Shown, p: Palette, around: boolean): { positions: number[]; colors: number[] } {
  const positions: number[] = [];
  const colors: number[] = [];
  const bg = rgbOf(p.bg);
  for (const f of s.faces) {
    const rings = f.rings.filter((r) => r.length >= 3);
    if (!rings.length) continue;
    let tris: [number, number, number][];
    try {
      tris = triangulate3d(rings);
    } catch {
      continue;
    }
    const pts = rings.flat();
    let c = rgbOf(faceColor(f, p));
    if (around) c = mix(c, bg, AROUND_FADE);
    for (const t of tris) {
      for (const i of t) {
        const q = pts[i];
        positions.push(q[0], q[1], q[2]);
        colors.push(c[0], c[1], c[2]);
      }
    }
  }
  return { positions, colors };
}

/** 場面の広さ: 外形と面の点の範囲（x・y の最小・最大、z の最大）。 */
export function extentOf(list: Shown[]): { x0: number; y0: number; x1: number; y1: number; top: number } {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, top = 0;
  for (const s of list) {
    for (const q of s.outline) {
      x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
    }
    for (const f of s.faces) for (const r of f.rings) for (const q of r) {
      x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); top = Math.max(top, q[2]);
    }
  }
  if (!Number.isFinite(x0)) return { x0: -10, y0: -10, x1: 10, y1: 10, top: 10 };
  return { x0, y0, x1, y1, top };
}
