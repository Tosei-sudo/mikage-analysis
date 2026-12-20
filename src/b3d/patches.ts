// 建物の 3D の表（TBL_BUILDING_3D）のマルチパッチを面に（MIKAGE の core/plan/sight_data.py の multipatch_polygons・
// binary_patches と同じ読み方）: binaryPatches（Esri のシェイプのバイト列。base64、zlib で縮めたものも。ArcGIS は
// multipatchOption=stripMaterials の問いにこれで答える）、parts（三角形の帯・扇・三角形、外の輪と内の輪）、rings（前の輪と
// 同じ平面にあってその中の輪は穴）。三角形は三角形のまま返す（描くのは三角形で、線は面の角度で引く）。DOM なし。
import { newell, type P2, type P3 } from "./shape";

/** 多角形（外の輪・穴の輪。x・y は toXy を通したもの、z はそのまま）。 */
export type Polygon = P3[][];

const STRIP = 0, FAN = 1, TRIANGLES = 2, OUTER = 3, INNER = 4, FIRST = 5, RING = 6;
const PART_NAMES: [string, number][] = [["trianglestrip", STRIP], ["trianglefan", FAN], ["triangles", TRIANGLES], ["outerring", OUTER], ["innerring", INNER], ["firstring", FIRST], ["ring", RING]];
/** シェイプファイルのマルチパッチの部分の種類の番号（6 は Esri のシェイプの三角形）。 */
const PART_NUMBERS: Record<number, number> = { 0: STRIP, 1: FAN, 2: OUTER, 3: INNER, 4: FIRST, 5: RING, 6: TRIANGLES };
const SHAPE_MULTIPATCH = [31, 54];
const SHAPE_HAS_Z = 0x80000000;
const SHAPE_COMPRESSED = 0x00800000;
/** 1 つのマルチパッチから読む点の上限。 */
export const MOST_PATCH_POINTS = 2_000_000;
/** 輪の平面からこの距離（m）までの点は同じ平面。 */
const FLAT = 0.05;

export interface Part {
  type: number;
  points: P3[];
}

function base64Bytes(text: string): Uint8Array | null {
  try {
    const bin = atob(text.replace(/\s+/g, ""));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

async function inflate(body: Uint8Array, format: CompressionFormat): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([body as BlobPart]).stream().pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch {
    return null;
  }
}

/** シェイプのバイト列の部分（{type, points}）。読めなければ []。 */
export async function shapeParts(data: Uint8Array): Promise<Part[]> {
  if (data.length < 4) return [];
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const kind = view.getUint32(0, true);
  if (kind & SHAPE_COMPRESSED) {
    if (data.length < 12) return [];
    const packed = view.getUint32(8, true);
    for (const body of [data.subarray(12, 12 + packed), data.subarray(12)]) {
      for (const format of ["deflate", "deflate-raw"] as CompressionFormat[]) {
        const inner = await inflate(body, format);
        if (!inner || !inner.length) continue;
        const same = inner.length >= 4 && inner[0] === data[0] && inner[1] === data[1] && inner[2] === data[2] && inner[3] === data[3];
        return same ? [] : shapeParts(inner);
      }
    }
    return [];
  }
  if (!SHAPE_MULTIPATCH.includes(kind & 0xff)) return [];
  try {
    const parts = view.getUint32(36, true);
    const points = view.getUint32(40, true);
    if (parts <= 0 || points <= 0 || points > MOST_PATCH_POINTS || parts > points) return [];
    let at = 44;
    const starts: number[] = [];
    for (let i = 0; i < parts; i++, at += 4) starts.push(view.getUint32(at, true));
    const kinds: number[] = [];
    for (let i = 0; i < parts; i++, at += 4) kinds.push(view.getUint32(at, true));
    const xy = at;
    at += 16 * points;
    const hasZ = (kind & 0xff) === 31 || Boolean(kind & SHAPE_HAS_Z);
    const zAt = at + 16;
    if (zAt + (hasZ ? 8 * points : 0) > data.length || xy + 16 * points > data.length) return [];
    const pts: P3[] = [];
    for (let i = 0; i < points; i++) pts.push([view.getFloat64(xy + 16 * i, true), view.getFloat64(xy + 16 * i + 8, true), hasZ ? view.getFloat64(zAt + 8 * i, true) : 0]);
    const ends = [...starts.slice(1), points];
    const out: Part[] = [];
    for (let i = 0; i < parts; i++) if (starts[i] >= 0 && starts[i] < ends[i] && ends[i] <= points) out.push({ type: kinds[i] & 0xf, points: pts.slice(starts[i], ends[i]) });
    return out;
  } catch {
    return [];
  }
}

/** binaryPatches の部分（base64 のシェイプ。並びなら全部）。 */
export async function binaryPatches(raw: unknown): Promise<Part[]> {
  if (Array.isArray(raw)) return (await Promise.all(raw.map(binaryPatches))).flat();
  if (typeof raw !== "string" || !raw) return [];
  const bytes = base64Bytes(raw);
  return bytes ? shapeParts(bytes) : [];
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 位置の並び → 点（z がなければ 0。輪の終わりの重なりは落とす）。 */
function pointsOf(raw: unknown, toXy?: (x: number, y: number) => P2): P3[] {
  const out: P3[] = [];
  for (const p of Array.isArray(raw) ? raw : []) {
    if (!Array.isArray(p) || p.length < 2 || !isNum(p[0]) || !isNum(p[1])) continue;
    const [x, y] = toXy ? toXy(p[0], p[1]) : [p[0], p[1]];
    out.push([x, y, p.length >= 3 && isNum(p[2]) ? p[2] : 0]);
  }
  if (out.length > 1) {
    const a = out[0], b = out[out.length - 1];
    if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) out.pop();
  }
  return out;
}

function partType(part: Record<string, unknown>): number | null {
  const raw = ["type", "partType", "patchType", "part_type"].map((k) => part[k]).find((v) => v !== undefined && v !== null);
  if (isNum(raw)) return PART_NUMBERS[Math.trunc(raw)] ?? null;
  if (typeof raw === "string") {
    const name = raw.toLowerCase().replace(/_/g, "").replace("esripatchtype", "").replace("esri", "");
    return PART_NAMES.find(([k]) => name.endsWith(k))?.[1] ?? null;
  }
  return null;
}

const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 法線のいちばん大きい軸を落とした 2 つの軸。 */
function axes(n: P3): [number, number] {
  const a = n.map(Math.abs);
  const drop = a[0] >= a[1] && a[0] >= a[2] ? 0 : a[1] >= a[2] ? 1 : 2;
  return [0, 1, 2].filter((i) => i !== drop) as [number, number];
}

function insideRing(x: number, y: number, ring: readonly P2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[i];
    const [bx, by] = ring[j];
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

/**
 * マルチパッチの JSON の平らな多角形（外の輪・穴）。x・y は toXy（経度・緯度 → 局所の m）を通す。binaryPatches・parts・
 * rings（curveRings）の順に読む。三角形は 1 つずつの多角形。
 */
export async function multipatchPolygons(geometry: unknown, toXy?: (x: number, y: number) => P2): Promise<Polygon[]> {
  if (!geometry || typeof geometry !== "object") return [];
  const g = geometry as Record<string, unknown>;
  const polygons: Polygon[] = [];
  let parts: unknown = g.parts;
  if ((!Array.isArray(parts) || !parts.length) && g.binaryPatches) parts = await binaryPatches(g.binaryPatches);
  if (Array.isArray(parts) && parts.length) {
    let current: Polygon | null = null;
    for (const part of parts) {
      if (!part || typeof part !== "object") continue;
      const p = part as Record<string, unknown>;
      const kind = partType(p);
      const pts = pointsOf(["coords", "points", "coordinates", "ring"].map((k) => p[k]).find((v) => v !== undefined && v !== null), toXy);
      if (kind === STRIP || kind === FAN || kind === TRIANGLES) {
        current = null;
        const tris: P3[][] = [];
        if (kind === TRIANGLES) for (let i = 0; i + 2 < pts.length; i += 3) tris.push(pts.slice(i, i + 3));
        else if (kind === STRIP) for (let i = 0; i + 2 < pts.length; i++) tris.push(pts.slice(i, i + 3));
        else for (let i = 1; i + 1 < pts.length; i++) tris.push([pts[0], pts[i], pts[i + 1]]);
        for (const t of tris) if (new Set(t.map((q) => q.join(","))).size === 3) polygons.push([t]);
      } else if (kind === OUTER || kind === FIRST || (kind === null && pts.length >= 3)) {
        current = pts.length >= 3 ? [pts] : null;
        if (current) polygons.push(current);
      } else if ((kind === INNER || kind === RING) && pts.length >= 3) {
        if (current) current.push(pts);
        else {
          current = [pts];
          polygons.push(current);
        }
      }
    }
    return polygons;
  }
  const rings = (Array.isArray(g.rings) && g.rings.length ? g.rings : Array.isArray(g.curveRings) ? g.curveRings : []) as unknown[];
  let current: Polygon | null = null;
  let plane: [P3, number] | null = null;
  for (const raw of rings) {
    const pts = pointsOf(raw, toXy);
    if (pts.length < 3) continue;
    if (current && plane) {
      const normal: P3 = plane[0];
      const offset: number = plane[1];
      const flat = pts.every((p) => Math.abs(dot(normal, p) - offset) <= FLAT);
      if (flat) {
        const [i, j]: [number, number] = axes(normal);
        const outer: P2[] = current[0].map((p): P2 => [p[i], p[j]]);
        if (pts.every((p) => insideRing(p[i], p[j], outer))) {
          current.push(pts);
          continue;
        }
      }
    }
    current = [pts];
    const n2: P3 = newell(pts);
    plane = [n2, dot(n2, pts[0])];
    polygons.push(current);
  }
  return polygons;
}
