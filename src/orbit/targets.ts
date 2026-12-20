// 地物から撮像計画の対象（MIKAGE の mikage/core/plan/targets.py を移したもの。決まりは同じ）。
// 形は WGS84 の経度・緯度。地域は外形の点（幅に。256 点まで）と、中に均等に散らした約 600 の升の点（覆う割合に）。
// DOM なし（単体テストと Worker が読む）。
import type { LonLat, PlanTarget } from "./access";

/** 1 つずつ計画する地物の上限。 */
export const MAX_TARGETS = 2000;
/** 地域の幅に使う外形の点の上限。 */
export const MAX_POINTS = 256;
/** 地域に散らす升の点の数（およそ）。 */
export const CELLS = 600;

type Ring = readonly (readonly number[])[];

/** 地物の形（WGS84 の度）: 頂点すべて、多角形（外周と穴の輪）、1 つの多角形の中の点（狙う所。なければ null）。 */
export interface Shape {
  vertices: LonLat[];
  polygons: LonLat[][][];
  interior: LonLat | null;
}

const jsRound = (x: number) => Math.floor(x + 0.5);

/** items から most 個まで、均等に。 */
export function spreadOut<T>(items: T[], most: number): T[] {
  if (items.length <= most) return items;
  return Array.from({ length: most }, (_, i) => items[Math.floor((i * items.length) / most)]);
}

function inRing(ring: Ring, x: number, y: number): boolean {
  let inside = false;
  const n = ring.length;
  let j = n - 1;
  for (let i = 0; i < n; i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    j = i;
  }
  return inside;
}

/** 点が多角形の外周の中で、穴の外か。 */
export const inPolygon = (rings: readonly Ring[], x: number, y: number): boolean =>
  rings.length > 0 && inRing(rings[0], x, y) && !rings.slice(1).some((h) => inRing(h, x, y));

function extent(points: Iterable<readonly number[]>): [number, number, number, number] | null {
  const e: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of points) {
    e[0] = Math.min(e[0], p[0]);
    e[1] = Math.min(e[1], p[1]);
    e[2] = Math.max(e[2], p[0]);
    e[3] = Math.max(e[3], p[1]);
  }
  return e[0] <= e[2] ? e : null;
}

/** 多角形の中に均等に散らした約 CELLS 個の点（地上で正方の格子。中に入る点が少なければ半分ずつ細かく）。 */
export function cellsOf(polygons: readonly (readonly Ring[])[]): LonLat[] {
  if (!polygons.length) return [];
  const ext = extent(polygons.flatMap((rings) => rings[0] ?? []));
  if (ext === null) return [];
  const [w, s, e, n] = ext;
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const width = Math.max((e - w) * k, 1e-9);
  const height = Math.max(n - s, 1e-9);
  let step = Math.sqrt((width * height) / CELLS);
  let cells: LonLat[] = [];
  for (let round = 0; round < 4; round++) {
    cells = [];
    const nx = Math.max(1, jsRound(width / step));
    const ny = Math.max(1, jsRound(height / step));
    for (let i = 0; i < nx; i++) {
      const x = w + ((e - w) * (i + 0.5)) / nx;
      for (let j = 0; j < ny; j++) {
        const y = s + ((n - s) * (j + 0.5)) / ny;
        if (polygons.some((rings) => inPolygon(rings, x, y))) cells.push([x, y]);
      }
    }
    if (cells.length >= CELLS / 4) break;
    step /= 2;
  }
  return spreadOut(cells, CELLS * 4);
}

/** 地物（1 つか、まとめて 1 つの地域）の対象（形がなければ null）。 */
export function targetOf(shapes: readonly Shape[], label: string): PlanTarget | null {
  const points: LonLat[] = [];
  const polygons: LonLat[][][] = [];
  let center: LonLat | null = null;
  for (const shape of shapes) {
    points.push(...shape.vertices);
    polygons.push(...shape.polygons);
    // 1 つの多角形: その中を狙う（曲がった形の中ほどは外に出うる）
    if (shapes.length === 1 && shape.polygons.length === 1 && shape.interior) center = shape.interior;
  }
  const ext = extent(points);
  if (ext === null) return null;
  if (center === null) center = [(ext[0] + ext[2]) / 2, (ext[1] + ext[3]) / 2];
  const unique = points.length === 1 ? [] : spreadOut(points, MAX_POINTS);
  const cells = cellsOf(polygons);
  const outlines = polygons.filter((rings) => rings.length).map((rings) => rings[0].map((p) => [p[0], p[1]] as LonLat));
  return { label, center: [center[0], center[1]], points: unique.map((p) => [p[0], p[1]] as LonLat), cells: cells.length ? cells : null, rings: outlines };
}

/** 値の優先度の数（数でなければ null）。 */
export function priorityOf(value: unknown): number | null {
  if (typeof value === "boolean") return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : null;
}
