// 建物の立体を数値から作る（MIKAGE の core/building_shape.py をそのまま移したもの。tools/osm_buildings.html の roofPlan・
// volumeFaces と同じ作り）: 建物台帳の外形と、屋根の形（ROOF_SHAPE）・棟の向き（ROOF_DIRECTION）・棟と軒の高さ
// （HEIGHT_M・EAVE_HEIGHT_M）から、屋根・壁・床の面を作る。屋根は外形のいちばん小さい箱（棟の向きがあればその向きの箱）に
// 作り、外形で切る。中庭（穴）のある外形は平らな屋根。
// メートルの局所座標（x 東・y 北・z 上）。外形の外の輪は反時計回り、穴は時計回り。DOM なし（単体テストが読む）。

export type P2 = [number, number];
export type P3 = [number, number, number];
export type FaceKind = "roof" | "wall" | "floor" | "opening";
/** 面（外の輪・穴の輪。壁の穴は開口部）。 */
export interface Face {
  kind: FaceKind;
  rings: P3[][];
  /** 開口部の板: 口の種類と開閉（窓・扉・開・閉 …）。 */
  what?: string;
  state?: string;
}

/** ROOF_SHAPE の値（台帳の書き方）と作る形。 */
export const ROOF_SHAPES: Record<string, string> = { 陸屋根: "flat", 切妻: "gabled", 寄棟: "hipped", 方形: "pyramidal", 片流れ: "skillion", かまぼこ: "round" };
const ROOF_NAMES = Object.fromEntries(Object.entries(ROOF_SHAPES).map(([k, v]) => [v, k]));
/** 棟に向きのある形（片流れは下がる向き）。 */
export const DIRECTED = ["gabled", "hipped", "skillion", "round"];
/** かまぼこ屋根の幅を割る平らな帯の数。 */
const ROUND_STRIPS = 8;
/** 開口部を壁の端・上から離す長さ（m）。 */
const WALL_END = 0.05;
const TOP_GAP = 0.1;

/** ROOF_SHAPE の値 → 作る形（日本語の名前か形の名前。空・不明は null）。 */
export function shapeKey(value: unknown): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  if (text in ROOF_SHAPES) return ROOF_SHAPES[text];
  const low = text.toLowerCase();
  return low in ROOF_NAMES ? low : null;
}

// ---- 局所座標 ---------------------------------------------------------------------------------------

/** 緯度 1 度と、赤道での経度 1 度のメートル（数百 m の中では十分）。 */
export const M_LAT = 110574.0;
export const M_LON = 111320.0;

/** 経度・緯度 → origin（経度・緯度）のまわりの x・y（m）。 */
export function localOf(origin: P2): (lon: number, lat: number) => P2 {
  const [lon0, lat0] = origin;
  const kx = M_LON * Math.cos((lat0 * Math.PI) / 180);
  return (lon, lat) => [(lon - lon0) * kx, (lat - lat0) * M_LAT];
}

// ---- 平面の計算 ----------------------------------------------------------------------------------------

/** 向きつきの面積（反時計回りが正）。 */
export function area2(ring: readonly (readonly number[])[]): number {
  let a = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export const cross = (o: readonly number[], a: readonly number[], b: readonly number[]): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const hyp = (x: number, y: number) => Math.hypot(x, y);

/** 重なった点と一直線の点（曲がりが 2° 未満）を除く。 */
export function clean<T extends readonly number[]>(ring: readonly T[]): T[] {
  const pts = ring.filter((p, i) => i === 0 || hyp(p[0] - ring[i - 1][0], p[1] - ring[i - 1][1]) > 0.01);
  if (pts.length > 1 && hyp(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) <= 0.01) pts.pop();
  let changed = true;
  while (changed && pts.length > 3) {
    changed = false;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i - 1 + pts.length) % pts.length];
      const b = pts[i];
      const c = pts[(i + 1) % pts.length];
      const l1 = hyp(b[0] - a[0], b[1] - a[1]);
      const l2 = hyp(c[0] - b[0], c[1] - b[1]);
      if (l1 < 0.01 || l2 < 0.01 || Math.abs(cross(a, b, c)) / (l1 * l2) < Math.sin((2 * Math.PI) / 180)) {
        pts.splice(i, 1);
        changed = true;
        break;
      }
    }
  }
  return pts;
}

export function convex(ring: readonly P2[]): boolean {
  let sign = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const c = cross(ring[i], ring[(i + 1) % n], ring[(i + 2) % n]);
    if (Math.abs(c) < 1e-9) continue;
    const s = c > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

export function hull(points: readonly P2[]): P2[] {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const lower: P2[] = [];
  const upper: P2[] = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  for (const q of [...p].reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** 屋根の枠: 真ん中、棟に沿う単位ベクトル（a）とその左（n）、それぞれの半分の長さ。 */
export interface Frame {
  c: P2;
  a: P2;
  hu: number;
  hv: number;
}
const normalOf = (f: Frame): P2 => [-f.a[1], f.a[0]];

/** 点を囲むいちばん小さい箱（真ん中・長い辺の向き・半分の長さ）。 */
export function box(points: readonly P2[]): Frame | null {
  const h = hull(points);
  let best: [number, number, number, number, number, number, number] | null = null;
  for (let i = 0; i < h.length; i++) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    const length = hyp(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-9) continue;
    const ux = (b[0] - a[0]) / length;
    const uy = (b[1] - a[1]) / length;
    let u0 = Infinity, v0 = Infinity, u1 = -Infinity, v1 = -Infinity;
    for (const p of h) {
      const u = p[0] * ux + p[1] * uy;
      const v = -p[0] * uy + p[1] * ux;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const area = (u1 - u0) * (v1 - v0);
    if (best === null || area < best[0] - 1e-9) best = [area, ux, uy, u0, u1, v0, v1];
  }
  if (best === null) return null;
  let [, ux, uy, u0, u1, v0, v1] = best;
  if (v1 - v0 > u1 - u0) {
    // 長い辺を先に
    [ux, uy] = [-uy, ux];
    [u0, u1, v0, v1] = [v0, v1, -u1, -u0];
  }
  const cu = (u0 + u1) / 2;
  const cv = (v0 + v1) / 2;
  return { c: [cu * ux - cv * uy, cu * uy + cv * ux], a: [ux, uy], hu: (u1 - u0) / 2, hv: (v1 - v0) / 2 };
}

/** 屋根の枠: direction（北からの度）があればその向き、なければ外形のいちばん小さい箱。 */
export function frameOf(outer: readonly P2[], direction: number | null = null): Frame | null {
  if (direction === null) return box(outer);
  if (!outer.length) return null;
  const r = (direction * Math.PI) / 180;
  const a: P2 = [Math.sin(r), Math.cos(r)];
  const n: P2 = [-a[1], a[0]];
  const us = outer.map((p) => p[0] * a[0] + p[1] * a[1]);
  const vs = outer.map((p) => p[0] * n[0] + p[1] * n[1]);
  const cu = (Math.min(...us) + Math.max(...us)) / 2;
  const cv = (Math.min(...vs) + Math.max(...vs)) / 2;
  return { c: [a[0] * cu + n[0] * cv, a[1] * cu + n[1] * cv], a, hu: (Math.max(...us) - Math.min(...us)) / 2, hv: (Math.max(...vs) - Math.min(...vs)) / 2 };
}

/** 凸の多角形（反時計回り）で切る（Sutherland–Hodgman）。 */
export function clip(subject: readonly P2[], region: readonly P2[]): P2[] {
  let out: P2[] = [...subject];
  for (let i = 0; i < region.length; i++) {
    if (!out.length) break;
    const a = region[i];
    const b = region[(i + 1) % region.length];
    const inside = (p: P2) => cross(a, b, p) >= -1e-9;
    const cut = (p: P2, q: P2): P2 => {
      const dp = cross(a, b, p);
      const dq = cross(a, b, q);
      const t = dp / (dp - dq);
      return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
    };
    const given = out;
    out = [];
    for (let j = 0; j < given.length; j++) {
      const p = given[j];
      const q = given[(j + 1) % given.length];
      if (inside(q)) {
        if (!inside(p)) out.push(cut(p, q));
        out.push(q);
      } else if (inside(p)) out.push(cut(p, q));
    }
  }
  return out;
}

/** 線分 p→q のうち凸の多角形の中の部分（t は 0〜1）。なければ null（Cyrus–Beck）。 */
export function segmentIn(p: P2, q: P2, region: readonly P2[]): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  for (let i = 0; i < region.length; i++) {
    const a = region[i];
    const b = region[(i + 1) % region.length];
    const dp = cross(a, b, p);
    const dq = cross(a, b, q);
    if (dp < -1e-9 && dq < -1e-9) return null;
    if (dp >= -1e-9 && dq >= -1e-9) continue;
    const t = dp / (dp - dq);
    if (dp < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1 + 1e-12) return null;
  }
  return [t0, t1];
}

/** 三角形の中か辺の上（辺の上の点も耳を止める。L 字の屋根がくぼみにはみ出さないように）。 */
const insideTri = (a: readonly number[], b: readonly number[], c: readonly number[], p: readonly number[]) =>
  cross(a, b, p) >= -1e-9 && cross(b, c, p) >= -1e-9 && cross(c, a, p) >= -1e-9;

/** 線分 a–b と c–d が交わるか（触れるだけは交わらない）。 */
export function segmentsCross(a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 1e-12 && d2 < -1e-12) || (d1 < -1e-12 && d2 > 1e-12)) && ((d3 > 1e-12 && d4 < -1e-12) || (d3 < -1e-12 && d4 > 1e-12));
}

/**
 * 反時計回りの輪と時計回りの穴を三角形に（耳を切る。穴はいちばん右の点から輪へ切れ目を入れてつなぐ）:
 * 点の番号（輪の、続けて穴の順）の 3 つ組。
 */
export function triangulate(outer: readonly (readonly number[])[], holes: readonly (readonly (readonly number[])[])[] = []): [number, number, number][] {
  const pts = [...outer, ...holes.flat()];
  let poly = outer.map((_, i) => i);
  const holeIdx: number[][] = [];
  let offset = outer.length;
  for (const h of holes) {
    holeIdx.push(h.map((_, k) => offset + k));
    offset += h.length;
  }
  // 穴はいちばん右の点の右から
  holeIdx.sort((x, y) => -Math.max(...x.map((i) => pts[i][0])) + Math.max(...y.map((i) => pts[i][0])));
  const edges = (idx: number[]): [number, number][] => idx.map((i, k) => [i, idx[(k + 1) % idx.length]]);
  for (const h of holeIdx) {
    let mk = 0;
    for (let k = 1; k < h.length; k++) if (pts[h[k]][0] > pts[h[mk]][0]) mk = k;
    const m = h[mk];
    const others = [...edges(poly), ...holeIdx.filter((x) => x !== h).flatMap(edges), ...edges(h)];
    let bestK = -1;
    let bestD = Infinity;
    poly.forEach((v, k) => {
      const d = hyp(pts[v][0] - pts[m][0], pts[v][1] - pts[m][1]);
      if (d >= bestD) return;
      const blocked = others.some(([e0, e1]) => e0 !== v && e1 !== v && e0 !== m && e1 !== m && segmentsCross(pts[m], pts[v], pts[e0], pts[e1]));
      if (!blocked) { bestD = d; bestK = k; }
    });
    if (bestK < 0) continue;
    const ring = [...h.slice(mk), ...h.slice(0, mk)];
    poly = [...poly.slice(0, bestK + 1), ...ring, m, poly[bestK], ...poly.slice(bestK + 1)];
  }
  const tris: [number, number, number][] = [];
  let guard = 0;
  const same = (p: readonly number[], q: readonly number[]) => p[0] === q[0] && p[1] === q[1];
  while (poly.length > 3 && guard < 100000) {
    guard++;
    let cut = false;
    for (let k = 0; k < poly.length; k++) {
      const i0 = poly[(k - 1 + poly.length) % poly.length];
      const i1 = poly[k];
      const i2 = poly[(k + 1) % poly.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      if (cross(a, b, c) <= 1e-12) continue;
      let ear = true;
      for (const j of poly) {
        if (j === i0 || j === i1 || j === i2) continue;
        const p = pts[j];
        if (same(p, a) || same(p, b) || same(p, c)) continue;
        if (insideTri(a, b, c, p)) { ear = false; break; }
      }
      if (!ear) continue;
      tris.push([i0, i1, i2]);
      poly.splice(k, 1);
      cut = true;
      break;
    }
    if (!cut) {
      // 耳がない（一直線の点）: いちばん平らな点を落とす
      let k = 0;
      let flat = Infinity;
      for (let j = 0; j < poly.length; j++) {
        const c = Math.abs(cross(pts[poly[(j - 1 + poly.length) % poly.length]], pts[poly[j]], pts[poly[(j + 1) % poly.length]]));
        if (c < flat) { flat = c; k = j; }
      }
      poly.splice(k, 1);
    }
  }
  if (poly.length === 3 && cross(pts[poly[0]], pts[poly[1]], pts[poly[2]]) > 1e-12) tris.push([poly[0], poly[1], poly[2]]);
  return tris;
}

/** 面の法線（Newell。長さ 1）。 */
export function newell(ring: readonly (readonly number[])[]): P3 {
  let x = 0, y = 0, z = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    x += (p[1] - q[1]) * (p[2] + q[2]);
    y += (p[2] - q[2]) * (p[0] + q[0]);
    z += (p[0] - q[0]) * (p[1] + q[1]);
  }
  const length = Math.sqrt(x * x + y * y + z * z) || 1;
  return [x / length, y / length, z / length];
}

/** 3D の平らな面（外の輪・穴）を三角形に（法線のいちばん大きい軸を落とした平面で）: 輪の順の点の番号。 */
export function triangulate3d(rings: readonly (readonly P3[])[]): [number, number, number][] {
  const n = newell(rings[0]);
  const ax = n.map(Math.abs);
  const drop = ax[2] >= ax[0] && ax[2] >= ax[1] ? 2 : ax[0] >= ax[1] ? 0 : 1;
  const flip = n[drop] < 0;
  const to2 = (p: P3): P2 => {
    const q: P2 = drop === 2 ? [p[0], p[1]] : drop === 0 ? [p[1], p[2]] : [p[2], p[0]];
    return flip ? [q[1], q[0]] : q;
  };
  const flat = rings.map((r) => r.map(to2));
  let outer = flat[0];
  let order = outer.map((_, i) => i);
  if (area2(outer) < 0) {
    outer = [...outer].reverse();
    order = [...order].reverse();
  }
  let offset = outer.length;
  const fixed: P2[][] = [];
  for (let h of flat.slice(1)) {
    let idx = h.map((_, k) => offset + k);
    if (area2(h) > 0) {
      h = [...h].reverse();
      idx = [...idx].reverse();
    }
    fixed.push(h);
    order.push(...idx);
    offset += h.length;
  }
  return triangulate(outer, fixed).map((t) => [order[t[0]], order[t[1]], order[t[2]]]);
}

/** JavaScript の Math.round（MIKAGE の _js_round と同じ）。 */
const key2 = (p: P2) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;

/** 凸の小片（反時計回り）をつないで輪に（1 回だけ使う辺をたどる）。つながらなければ null。 */
export function merge(pieces: readonly P2[][]): P2[][] | null {
  const used = new Map<string, [string, string]>();
  const point = new Map<string, P2>();
  for (const piece of pieces) {
    for (let i = 0; i < piece.length; i++) {
      const a = key2(piece[i]);
      const b = key2(piece[(i + 1) % piece.length]);
      if (a === b) continue;
      point.set(a, piece[i]);
      const back = `${b}>${a}`;
      if (used.has(back)) used.delete(back);
      else used.set(`${a}>${b}`, [a, b]);
    }
  }
  const nxt = new Map<string, string>();
  for (const [a, b] of used.values()) {
    if (nxt.has(a)) return null;
    nxt.set(a, b);
  }
  const rings: P2[][] = [];
  const seen = new Set<string>();
  for (const start of nxt.keys()) {
    if (seen.has(start)) continue;
    const ring: P2[] = [];
    let k: string | undefined = start;
    let guard = 0;
    while (k !== undefined && !seen.has(k) && guard < 100000) {
      guard++;
      seen.add(k);
      ring.push(point.get(k) as P2);
      k = nxt.get(k);
      if (k === undefined) return null;
    }
    if (k !== start) return null;
    const c = clean(ring);
    if (c.length >= 3 && area2(c) > 1e-6) rings.push(c);
  }
  return rings;
}

// ---- 屋根 -------------------------------------------------------------------------------------------

/** 屋根の枠の (u, v) での高さと、平らな部分（凸・反時計回り）。 */
export interface RoofPlan {
  z: (u: number, v: number) => number;
  regions: P2[][];
}

/** 半分の長さ hu（棟に沿う）・hv の枠の屋根（軒 e から rh 上がる）。平らと片流れは null。 */
export function roofPlan(shape: string, hu: number, hv: number, e: number, rh: number): RoofPlan | null {
  if (shape === "gabled") {
    return {
      z: (_u, v) => e + rh * Math.max(0, 1 - Math.abs(v) / hv),
      regions: [[[-hu, 0], [hu, 0], [hu, hv], [-hu, hv]], [[-hu, -hv], [hu, -hv], [hu, 0], [-hu, 0]]],
    };
  }
  if (shape === "hipped") {
    const h = Math.min(hu, hv);
    const ru = hu - h;
    const rv = hv - h;
    const dedupe = (r: P2[]) => r.filter((p, i) => hyp(p[0] - r[(i + 1) % r.length][0], p[1] - r[(i + 1) % r.length][1]) > 1e-9);
    const regions = [
      dedupe([[-ru, rv], [ru, rv], [hu, hv], [-hu, hv]]), dedupe([[-hu, -hv], [hu, -hv], [ru, -rv], [-ru, -rv]]),
      dedupe([[ru, -rv], [hu, -hv], [hu, hv], [ru, rv]]), dedupe([[-hu, -hv], [-ru, -rv], [-ru, rv], [-hu, hv]]),
    ].filter((r) => r.length >= 3 && Math.abs(area2(r)) > 1e-9).map((r) => (area2(r) >= 0 ? r : [...r].reverse()));
    return { z: (u, v) => e + rh * Math.max(0, Math.min(hu - Math.abs(u), hv - Math.abs(v)) / h), regions };
  }
  if (shape === "pyramidal") {
    return {
      z: (u, v) => e + rh * Math.max(0, Math.min((hu - Math.abs(u)) / hu, (hv - Math.abs(v)) / hv)),
      regions: [[[0, 0], [hu, -hv], [hu, hv]], [[0, 0], [hu, hv], [-hu, hv]], [[0, 0], [-hu, hv], [-hu, -hv]], [[0, 0], [-hu, -hv], [hu, -hv]]],
    };
  }
  if (shape === "round") {
    // かまぼこ: 棟と直角に半分の楕円を、平らな帯で
    const n = ROUND_STRIPS;
    const vs = Array.from({ length: n + 1 }, (_, k) => -hv + (2 * hv * k) / n);
    const zs = vs.map((v) => e + rh * Math.sqrt(Math.max(0, 1 - (v / hv) ** 2)));
    const z = (_u: number, v: number) => {
      const k = Math.min(n - 1, Math.max(0, Math.floor(((v + hv) / (2 * hv)) * n)));
      const t = (v - vs[k]) / (vs[k + 1] - vs[k]);
      return zs[k] + (zs[k + 1] - zs[k]) * t;
    };
    return { z, regions: Array.from({ length: n }, (_, k): P2[] => [[-hu, vs[k]], [hu, vs[k]], [hu, vs[k + 1]], [-hu, vs[k + 1]]]) };
  }
  return null;
}

// ---- 建物 -------------------------------------------------------------------------------------------

/** 外形の外の輪の上の扉・窓: その壁（点 edge から次の点まで）、壁の上の真ん中（0〜1）、幅・下端・上端（足元からの m）。 */
export interface Door {
  id: string;
  edge: number;
  t: number;
  width: number;
  top: number;
  bottom: number;
  what?: string;
  state?: string;
}

/** 数値から作った建物: 面と、作った屋根の形と、言うこと。 */
export interface Made {
  faces: Face[];
  shape: string;
  notes: string[];
  /** 壁に入った開口部の数。 */
  placed: number;
  /** 3 は開口部あり、2 は屋根の形あり、ほかは 1。 */
  lod: number;
}

/**
 * 外形（外の輪は反時計回り・穴は時計回り。局所の m）、足元・軒・棟（z）と屋根の形（ROOF_SHAPES の値）から建物の面:
 * 屋根、屋根まで上がる壁（屋根の部分の境で折れる。扉・窓は穴）、床。棟は direction（北からの度。片流れは下がる向き）、
 * なければ外形の長い辺に沿う。
 */
export function volumeFaces(outerIn: readonly (readonly number[])[], innersIn: readonly (readonly (readonly number[])[])[] = [], base = 0, eave = 0, top = 0,
  shapeIn = "flat", direction: number | null = null, doors: readonly Door[] = []): Made {
  const outer: P2[] = outerIn.map((p) => [p[0], p[1]]);
  const inners: P2[][] = innersIn.map((r) => r.map((p): P2 => [p[0], p[1]]));
  const made: Made = { faces: [], shape: "flat", notes: [], placed: 0, lod: 1 };
  let plan: RoofPlan | null = null;
  let world: ((x: number, y: number) => number) | null = null;
  let frame: Frame | null = null;
  let shape = shapeIn || "flat";
  if (shape !== "flat" && top - eave > 0.05) {
    if (inners.length) {
      made.notes.push("中庭のある屋根は平らな形状で表示");
      shape = "flat";
    } else {
      frame = frameOf(outer, shape === "skillion" ? null : direction);
      if (frame === null || frame.hv < 0.5) {
        shape = "flat";
        frame = null;
      } else if (shape === "skillion") {
        let up = normalOf(frame);
        if (direction !== null) {
          const r = (direction * Math.PI) / 180;
          up = [-Math.sin(r), -Math.cos(r)];
        }
        const s = outer.map((p) => p[0] * up[0] + p[1] * up[1]);
        const s0 = Math.min(...s);
        const s1 = Math.max(...s);
        world = (x, y) => eave + ((top - eave) * (x * up[0] + y * up[1] - s0)) / Math.max(s1 - s0, 1e-9);
      } else {
        plan = roofPlan(shape, frame.hu, frame.hv, eave, top - eave);
        if (plan === null) {
          shape = "flat";
          frame = null;
        }
      }
    }
  } else shape = "flat";
  made.shape = shape;
  const f = frame;
  const toUv = (p: P2): P2 => {
    const fr = f as Frame;
    const dx = p[0] - fr.c[0];
    const dy = p[1] - fr.c[1];
    const n = normalOf(fr);
    return [dx * fr.a[0] + dy * fr.a[1], dx * n[0] + dy * n[1]];
  };
  const fromUv = (q: P2): P2 => {
    const fr = f as Frame;
    const n = normalOf(fr);
    return [fr.c[0] + q[0] * fr.a[0] + q[1] * n[0], fr.c[1] + q[0] * fr.a[1] + q[1] * n[1]];
  };
  const zAt = (p: P2): number => {
    if (world) return world(p[0], p[1]);
    if (!plan) return top;
    const [u, v] = toUv(p);
    return plan.z(u, v);
  };
  // 屋根
  if (!plan && !world) {
    made.faces.push({ kind: "roof", rings: [outer.map((p): P3 => [p[0], p[1], top]), ...inners.map((r) => r.map((p): P3 => [p[0], p[1], top]))] });
  } else if (world) {
    made.faces.push({ kind: "roof", rings: [outer.map((p): P3 => [p[0], p[1], zAt(p)])] });
  } else if (plan) {
    const uv = outer.map(toUv);
    const tris = convex(uv) ? null : triangulate(uv).map((t) => t.map((i) => uv[i]));
    for (const region of plan.regions) {
      let rings: P2[][];
      if (tris === null) {
        const r = clean(clip(uv, region));
        rings = r.length >= 3 && area2(r) > 1e-4 ? [r] : [];
      } else {
        const pieces = tris.map((t) => clean(clip(t, region))).filter((r) => r.length >= 3 && area2(r) > 1e-4);
        rings = merge(pieces) ?? pieces;
      }
      for (const r of rings) made.faces.push({ kind: "roof", rings: [r.map((q): P3 => [...fromUv(q), plan.z(q[0], q[1])])] });
    }
  }
  // 壁: 上の端は屋根に沿う（辺が屋根の部分をまたぐところで折れる）
  const all = [outer, ...inners];
  all.forEach((ring, ri) => {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i];
      const q = ring[(i + 1) % ring.length];
      const length = hyp(q[0] - p[0], q[1] - p[1]);
      if (length < 0.01) continue;
      let ts = [0, 1];
      if (plan) {
        const pu = toUv(p);
        const qu = toUv(q);
        for (const region of plan.regions) {
          const s = segmentIn(pu, qu, region);
          if (s) ts.push(s[0], s[1]);
        }
      }
      ts.sort((a, b) => a - b);
      ts = ts.filter((t, k) => k === 0 || t - ts[k - 1] > 1e-7);
      const at = (t: number): P2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      const tops = ts.map((t): P3 => [...at(t), zAt(at(t))]);
      const wall: P3[] = [[p[0], p[1], base], [q[0], q[1], base], ...[...tops].reverse()];
      const holes: P3[][] = [];
      const boards: Face[] = [];
      if (ri === 0) {
        for (const d of doors) {
          if (d.edge !== i) continue;
          const half = d.width / 2 / length;
          const t0 = Math.max(d.t - half, WALL_END / length);
          const t1 = Math.min(d.t + half, 1 - WALL_END / length);
          if ((t1 - t0) * length < 0.3) continue;
          let lowTop = Math.min(zAt(at(t0)), zAt(at(t1)));
          for (let k = 0; k < tops.length; k++) if (t0 < ts[k] && ts[k] < t1) lowTop = Math.min(lowTop, tops[k][2]);
          const bottom = base + Math.max(d.bottom, 0.1);
          const topZ = Math.min(base + d.top, lowTop - TOP_GAP);
          if (topZ - bottom < 0.3) continue;
          const a = at(t0);
          const b = at(t1);
          holes.push([[a[0], a[1], bottom], [a[0], a[1], topZ], [b[0], b[1], topZ], [b[0], b[1], bottom]]);
          boards.push({ kind: "opening", rings: [[[a[0], a[1], bottom], [b[0], b[1], bottom], [b[0], b[1], topZ], [a[0], a[1], topZ]]], what: d.what, state: d.state });
          made.placed++;
        }
      }
      made.faces.push({ kind: "wall", rings: [wall, ...holes] }, ...boards);
    }
  });
  // 床
  made.faces.push({ kind: "floor", rings: [[...outer].reverse().map((p): P3 => [p[0], p[1], base]), ...inners.map((r) => [...r].reverse().map((p): P3 => [p[0], p[1], base]))] });
  made.lod = made.placed ? 3 : shape !== "flat" ? 2 : 1;
  return made;
}

// ---- 台帳の外形と開口部 --------------------------------------------------------------------------------

/** 外形の輪（局所の x・y。はじめが外の輪）を整えて向きをそろえる: 外の輪は反時計回り・穴は時計回り。 */
export function outlineRings(rings: readonly (readonly (readonly number[])[])[]): [P2[], P2[][]] {
  const cleaned = rings.map((r) => clean(r.map((p): P2 => [p[0], p[1]]))).filter((r) => r.length >= 3);
  if (!cleaned.length) return [[], []];
  const outer = area2(cleaned[0]) > 0 ? cleaned[0] : [...cleaned[0]].reverse();
  const inners = cleaned.slice(1).map((r) => (area2(r) < 0 ? r : [...r].reverse()));
  return [outer, inners];
}

/**
 * 線（開口部の、局所の x・y）が乗る外の輪の壁: 辺・壁の上の真ん中（0〜1）・壁に沿う幅。両端が tolerance（m）以内の壁が
 * なければ null（近いものから）。
 */
export function onWall(outer: readonly P2[], a: P2, b: P2, tolerance = 1): [number, number, number] | null {
  let best: [number, number, number, number] | null = null;
  for (let i = 0; i < outer.length; i++) {
    const p = outer[i];
    const q = outer[(i + 1) % outer.length];
    const length = hyp(q[0] - p[0], q[1] - p[1]);
    if (length < 0.01) continue;
    const ex = (q[0] - p[0]) / length;
    const ey = (q[1] - p[1]) / length;
    const sa = (a[0] - p[0]) * ex + (a[1] - p[1]) * ey;
    const sb = (b[0] - p[0]) * ex + (b[1] - p[1]) * ey;
    const da = Math.abs((a[0] - p[0]) * ey - (a[1] - p[1]) * ex);
    const db = Math.abs((b[0] - p[0]) * ey - (b[1] - p[1]) * ex);
    let lo = Math.min(sa, sb);
    let hi = Math.max(sa, sb);
    if (Math.max(da, db) > tolerance || hi < -tolerance || lo > length + tolerance || hi - lo < 0.05) continue;
    lo = Math.max(lo, 0);
    hi = Math.min(hi, length);
    if (hi - lo < 0.05) continue;
    const score = Math.max(da, db);
    if (best === null || score < best[0]) best = [score, i, (lo + hi) / 2 / length, hi - lo];
  }
  return best === null ? null : [best[1], best[2], best[3]];
}
