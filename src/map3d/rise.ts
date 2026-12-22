// 3D マップで、1 つの形をどの高さに立てるか（レイヤーの高さの設定 HeightSpec と、記録の値・形の Z から）。DOM なし。
import type { Feature } from "ol";
import type SimpleGeometry from "ol/geom/SimpleGeometry";
import type { LayerData } from "../map/build";
import type { HeightSpec, LayerSpec } from "../map/spec";

export type Kind3d = "point" | "line" | "area";
export type Drop = "none" | "wall" | "posts";

/** 幕・立体の濃さの既定。 */
export const FADE = 0.4;
const FOOT = 0.3048;

export interface Rise {
  base: "sea" | "ground";
  /** 形の座標の順（平らに並べた順）の高さ（m）。 */
  z: number[];
  /** 面の厚み（m。上の面は z + thick。なしは厚みのない面）。 */
  thick: number | null;
  drop: Drop;
  fade: number;
}

export const kindOf = (type: string): Kind3d => (/Point$/.test(type) ? "point" : /LineString$/.test(type) ? "line" : "area");

/** 「地面まで下ろす」の既定と、その形で選べるもの。 */
export const dropOf = (kind: Kind3d, drop: HeightSpec["drop"]): Drop => {
  if (kind === "line") return drop ?? "wall";
  if (kind === "point") return drop === "none" ? "none" : "posts";
  return drop && drop !== "none" ? "wall" : "none";
};

const numberOf = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** 形の座標の高さ（Z がない・全部 0 なら null）。 */
export function shapeZ(g: SimpleGeometry): number[] | null {
  const stride = g.getStride();
  if (stride < 3) return null;
  const flat = g.getFlatCoordinates();
  const out: number[] = [];
  let any = false;
  for (let i = 2; i < flat.length; i += stride) {
    const z = Number.isFinite(flat[i]) ? flat[i] : 0;
    if (z) any = true;
    out.push(z);
  }
  return any ? out : null;
}

/** 層の高さの決め方（列の番号を引いておく）。 */
export function riser(spec: LayerSpec, data: LayerData): (f: Feature) => Rise | null {
  const h: HeightSpec = spec.height ?? { from: "z", base: "sea" };
  if (h.from === "none") return () => null;
  const at = (c: string | undefined): number => (c ? data.columns.indexOf(c) : -1);
  const [ci, ti] = [h.from === "column" ? at(h.col) : -1, at(h.top)];
  const unit = h.unit === "ft" ? FOOT : 1;
  const add = h.add ?? 0;
  const value = (row: number, i: number): number | null => {
    const v = i < 0 ? null : numberOf(data.rows[row]?.[i]);
    return v === null ? null : v * unit;
  };
  return (f) => {
    const g = f.getGeometry() as SimpleGeometry;
    const kind = kindOf(g.getType());
    const row = f.get("row") as number;
    const rest = { base: h.base, drop: dropOf(kind, h.drop), fade: h.fade ?? FADE };
    if (h.from === "z") {
      const z = shapeZ(g);
      if (!z) return null;
      const thick = kind === "area" ? value(row, ti) : null;
      return { ...rest, z: z.map((v) => v * unit + add), thick: thick && thick > 0 ? thick : null };
    }
    const n = g.getFlatCoordinates().length / g.getStride();
    const low = value(row, ci);
    const top = kind === "area" ? value(row, ti) : null;
    if (low === null && top === null) return null;
    if (kind === "line" && typeof f.get("from") === "number") {
      // 線（動き）: 始まりは前の位置の高さ、終わりはこの位置の高さ
      const a = value(f.get("from") as number, ci) ?? low!;
      return { ...rest, z: Array.from({ length: n }, (_x, i) => a + ((low! - a) * i) / Math.max(1, n - 1) + add), thick: null };
    }
    // 下限の列がない・値がない面は、基準（0 m）から上限まで
    const [lo, hi] = [low ?? 0, top];
    const from = hi === null ? lo : Math.min(lo, hi);
    return { ...rest, z: new Array<number>(n).fill(from + add), thick: hi === null || hi === lo ? null : Math.abs(hi - lo) };
  };
}

/** その層で高さを付けられる形（なければ地面に貼る層）。 */
export function risesOf(spec: LayerSpec, columns: string[], rows: unknown[][]): Kind3d[] {
  if (spec.draw === "point" || spec.draw === "obs") return ["point"];
  if (spec.draw === "track" || spec.draw === "pair") return ["line"];
  if (spec.draw !== "area") return [];
  if (spec.place.kind !== "wkt") return ["area"];
  const i = columns.indexOf(spec.place.col);
  const found = new Set<Kind3d>();
  for (const r of rows.slice(0, 500)) {
    const t = String(r[i] ?? "").trim().slice(0, 16).toUpperCase();
    if (/^(MULTI)?LINESTRING/.test(t)) found.add("line");
    else if (/^(MULTI)?POLYGON/.test(t)) found.add("area");
    else if (/^(MULTI)?POINT/.test(t)) found.add("point");
  }
  return found.size ? [...found] : ["area"];
}
