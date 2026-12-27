// 形状（WKT）が重なるか: SQL の ST_INTERSECTS(形状, 形状)（ダッシュボードの「位置でつなぐ」も使う）。
// 経度・緯度のまま平面として見る（地域・港などの範囲の中の点を選ぶ用途。数 km の誤差を問わない）。DOM なし。

export type Pt = [number, number];
/** 点・線（頂点の列）・面（外周と穴の輪）。 */
export interface Shape {
  points: Pt[];
  lines: Pt[][];
  polys: Pt[][][];
  box: [number, number, number, number];
}

const HEAD = /^\s*(POINT|MULTIPOINT|LINESTRING|MULTILINESTRING|POLYGON|MULTIPOLYGON)\s*(?:Z|M|ZM)?\s*/i;

/** 括弧の入れ子 → 数の列の入れ子（"(1 2, 3 4)" → [[1,2],[3,4]]）。 */
function nest(text: string): unknown {
  let i = 0;
  const read = (): unknown => {
    while (text[i] === " ") i++;
    if (text[i] === "(") {
      i++;
      const out: unknown[] = [];
      for (;;) {
        out.push(read());
        while (text[i] === " ") i++;
        if (text[i] === ",") { i++; continue; }
        if (text[i] === ")") { i++; return out; }
        throw new Error("WKT");
      }
    }
    const m = /^[-+\d.eE\s]+/.exec(text.slice(i));
    if (!m) throw new Error("WKT");
    i += m[0].length;
    return m[0].trim().split(/\s+/).map(Number);
  };
  return read();
}

const pt = (v: unknown): Pt | null => {
  const a = Array.isArray(v) && v.length === 1 && Array.isArray(v[0]) ? v[0] : v;
  return Array.isArray(a) && typeof a[0] === "number" && typeof a[1] === "number" && Number.isFinite(a[0]) && Number.isFinite(a[1]) ? [a[0], a[1]] : null;
};
const ring = (v: unknown): Pt[] => (Array.isArray(v) ? v.map(pt).filter((p): p is Pt => p !== null) : []);

/** WKT → 形（読めなければ null）。 */
export function parseShape(wkt: string): Shape | null {
  const h = HEAD.exec(wkt);
  if (!h) return null;
  const body = wkt.slice(h[0].length).trim();
  if (/^EMPTY$/i.test(body)) return null;
  let v: unknown;
  try {
    v = nest(body);
  } catch {
    return null;
  }
  const s: Shape = { points: [], lines: [], polys: [], box: [Infinity, Infinity, -Infinity, -Infinity] };
  const kind = h[1].toUpperCase();
  const arr = Array.isArray(v) ? v : [];
  if (kind === "POINT") { const p = pt(arr); if (p) s.points.push(p); }
  else if (kind === "MULTIPOINT") for (const x of arr) { const p = pt(x); if (p) s.points.push(p); }
  else if (kind === "LINESTRING") s.lines.push(ring(arr));
  else if (kind === "MULTILINESTRING") for (const x of arr) s.lines.push(ring(x));
  else if (kind === "POLYGON") s.polys.push(arr.map(ring));
  else for (const x of arr) s.polys.push(Array.isArray(x) ? x.map(ring) : []);
  for (const p of [...s.points, ...s.lines.flat(), ...s.polys.flat(2)]) {
    s.box[0] = Math.min(s.box[0], p[0]);
    s.box[1] = Math.min(s.box[1], p[1]);
    s.box[2] = Math.max(s.box[2], p[0]);
    s.box[3] = Math.max(s.box[3], p[1]);
  }
  return Number.isFinite(s.box[0]) ? s : null;
}

/** 点が輪の中か（偶奇）。 */
function inRing(p: Pt, r: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** 点が面の中か（外周の中で、穴の外。縁の上も中）。 */
const inPoly = (p: Pt, poly: Pt[][]) => poly.length > 0 && inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h));

const cross = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
/** 線分が交わるか（端で触れるのも）。 */
function segs(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const on = (p: Pt, q: Pt, r: Pt) => Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
  return (d1 === 0 && on(c, d, a)) || (d2 === 0 && on(c, d, b)) || (d3 === 0 && on(a, b, c)) || (d4 === 0 && on(a, b, d));
}

/** 形の線分（線と面の輪）。 */
function* edges(s: Shape): Generator<[Pt, Pt]> {
  for (const l of [...s.lines, ...s.polys.flat()]) for (let i = 1; i < l.length; i++) yield [l[i - 1], l[i]];
}

/** 点 1 つの形か。 */
const lone = (s: Shape) => s.points.length === 1 && !s.lines.length && !s.polys.length;

/** 点が形に重なるか（縁・線の上も）。頂点の多い面を何万の点と比べるので、配列を作らずに。 */
function pointIn(p: Pt, s: Shape): boolean {
  for (const q of s.points) if (p[0] === q[0] && p[1] === q[1]) return true;
  for (const poly of s.polys) if (inPoly(p, poly)) return true;
  return s.lines.some((l) => onLine(p, l)) || s.polys.some((poly) => poly.some((l) => onLine(p, l)));
}
/** 点が線の上か。 */
function onLine(p: Pt, l: Pt[]): boolean {
  for (let i = 1; i < l.length; i++) {
    const [a, b] = [l[i - 1], l[i]];
    if ((a[1] < p[1] && b[1] < p[1]) || (a[1] > p[1] && b[1] > p[1])) continue;
    if (segs(a, b, p, p)) return true;
  }
  return false;
}

/** 2 つの形が重なるか（触れるのも）。 */
export function shapesIntersect(a: Shape, b: Shape): boolean {
  if (a.box[0] > b.box[2] || b.box[0] > a.box[2] || a.box[1] > b.box[3] || b.box[1] > a.box[3]) return false;
  if (lone(a)) return pointIn(a.points[0], b);
  if (lone(b)) return pointIn(b.points[0], a);
  const verts = (s: Shape) => [...s.points, ...s.lines.flat(), ...s.polys.map((p) => p[0] ?? []).flat()];
  // 片方の頂点がもう片方の面の中・同じ点
  if (verts(a).some((p) => b.polys.some((q) => inPoly(p, q)))) return true;
  if (verts(b).some((p) => a.polys.some((q) => inPoly(p, q)))) return true;
  if (a.points.some((p) => b.points.some((q) => p[0] === q[0] && p[1] === q[1]))) return true;
  // 点が線の上
  const onEdge = (p: Pt, s: Shape) => [...edges(s)].some(([u, v]) => segs(u, v, p, p));
  if (a.points.some((p) => onEdge(p, b)) || b.points.some((p) => onEdge(p, a))) return true;
  // 線分どうし
  const eb = [...edges(b)];
  for (const [u, v] of edges(a)) for (const [x, y] of eb) if (segs(u, v, x, y)) return true;
  return false;
}

/** 覚える形の 1 世代の上限: 数と、WKT の文字数（読んだ形は WKT の数倍のメモリを使う）。 */
export const SHAPES_MAX = 20_000;
export const SHAPES_CHARS = 4_000_000;
let young = new Map<string, Shape | null>();
let old = new Map<string, Shape | null>();
let chars = 0;
/**
 * 読んだ形を覚える（同じ WKT を何度も読まない）。上限まで覚えたら世代を替え、前の世代の間に使わなかった形を忘れる:
 * 動く衛星の位置・軌道は計算するたびに別の WKT になるので、忘れないと過去の形が溜まる。使い続ける画像・記録の形は残る。
 */
export function shapeOf(wkt: string): Shape | null {
  let s = young.get(wkt);
  if (s !== undefined) return s;
  s = old.get(wkt);
  if (s === undefined) s = parseShape(wkt);
  if (young.size && (young.size >= SHAPES_MAX || chars + wkt.length > SHAPES_CHARS)) {
    old = young;
    young = new Map();
    chars = 0;
  }
  young.set(wkt, s);
  chars += wkt.length;
  return s;
}
/** 覚えている形の数（テスト・計測）。 */
export const shapesHeld = (): number => young.size + old.size;

/** SQL の ST_INTERSECTS（どちらかが形でなければ NULL）。 */
export function stIntersects(a: unknown, b: unknown): number | null {
  if (typeof a !== "string" || typeof b !== "string") return null;
  const x = shapeOf(a);
  const y = shapeOf(b);
  if (!x || !y) return null;
  return shapesIntersect(x, y) ? 1 : 0;
}

// ---- 距離（km）: 「近くの記録」。2 つの形の中ほどの緯度で、経度・緯度を km の平面にして測る（数十 km までの用途） ----

export const KM_LAT = 110.574;
export const KM_LON = 111.32;

/** 点と線分の距離（km の平面）。 */
function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** 点と形の距離（km の平面。kx: 経度 1 度の km）。何万の点と比べるので、配列を作らずに（答えは下の測り方と同じ）。 */
function pointKm(point: Pt, s: Shape, kx: number): number {
  const [px, py] = [point[0] * kx, point[1] * KM_LAT];
  let best = Infinity;
  for (const q of s.points) best = Math.min(best, Math.hypot(px - q[0] * kx, py - q[1] * KM_LAT));
  const line = (l: Pt[]) => {
    for (let i = 0; i < l.length; i++) {
      const [x, y] = [l[i][0] * kx, l[i][1] * KM_LAT];
      best = Math.min(best, Math.hypot(px - x, py - y));
      if (!i) continue;
      const [ax, ay] = [l[i - 1][0] * kx, l[i - 1][1] * KM_LAT];
      const [dx, dy] = [x - ax, y - ay];
      const len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
      best = Math.min(best, Math.hypot(px - (ax + t * dx), py - (ay + t * dy)));
    }
  };
  s.lines.forEach(line);
  for (const poly of s.polys) poly.forEach(line);
  return best;
}

/** 2 つの形のいちばん近いところの距離（km。重なれば 0）。at: km の平面にする緯度（なければ 2 つの形の中ほど）。 */
export function shapesDistanceKm(a: Shape, b: Shape, at?: number): number {
  if (shapesIntersect(a, b)) return 0;
  const lat = at ?? ((a.box[1] + a.box[3]) / 2 + (b.box[1] + b.box[3]) / 2) / 2;
  const kx = KM_LON * Math.cos((lat * Math.PI) / 180);
  if (lone(a)) return pointKm(a.points[0], b, kx);
  if (lone(b)) return pointKm(b.points[0], a, kx);
  const km = (p: Pt): Pt => [p[0] * kx, p[1] * KM_LAT];
  const verts = (s: Shape) => [...s.points, ...s.lines.flat(), ...s.polys.flat(2)].map(km);
  const segsOf = (s: Shape) => [...edges(s)].map(([u, v]) => [km(u), km(v)] as [Pt, Pt]);
  const va = verts(a);
  const vb = verts(b);
  const ea = segsOf(a);
  const eb = segsOf(b);
  let best = Infinity;
  for (const p of va) {
    for (const q of vb) best = Math.min(best, Math.hypot(p[0] - q[0], p[1] - q[1]));
    for (const [u, v] of eb) best = Math.min(best, segDist(p, u, v));
  }
  for (const p of vb) for (const [u, v] of ea) best = Math.min(best, segDist(p, u, v));
  return best;
}

/** 形の箱どうしの距離（km。大まかに、遠いものを早く外す）。 */
function boxKm(a: Shape, b: Shape): number {
  const lat = (Math.max(Math.abs(a.box[1]), Math.abs(a.box[3]), Math.abs(b.box[1]), Math.abs(b.box[3])));
  const kx = KM_LON * Math.cos((Math.min(lat, 89) * Math.PI) / 180);
  const gx = Math.max(0, a.box[0] - b.box[2], b.box[0] - a.box[2]) * kx;
  const gy = Math.max(0, a.box[1] - b.box[3], b.box[1] - a.box[3]) * KM_LAT;
  return Math.hypot(gx, gy);
}

/** 直前に測った 2 つの形とその距離（WHERE の ST_NEAR のすぐあとに、ORDER BY の ST_DISTANCE_KM が同じ組を測る）。 */
let before: [Shape, Shape, number] | null = null;
/** 2 つの形の距離（km）。 */
export function shapesKm(a: Shape, b: Shape): number {
  if (before && before[0] === a && before[1] === b) return before[2];
  const km = shapesDistanceKm(a, b);
  before = [a, b, km];
  return km;
}

/** 2 つの形が km 以内か。遠いものは箱で早く外す。 */
export function nearShapes(a: Shape, b: Shape, km: number): boolean {
  // 南北に離れたものは、足し算だけで
  if (Math.max(a.box[1] - b.box[3], b.box[1] - a.box[3]) * KM_LAT > km) return false;
  return boxKm(a, b) <= km && shapesKm(a, b) <= km;
}

/** SQL の ST_DISTANCE_KM（形でなければ NULL）。 */
export function stDistanceKm(a: unknown, b: unknown): number | null {
  if (typeof a !== "string" || typeof b !== "string") return null;
  const x = shapeOf(a);
  const y = shapeOf(b);
  if (!x || !y) return null;
  return shapesKm(x, y);
}

/** SQL の ST_NEAR(形, 形, km): km 以内なら 1（形でなければ NULL）。 */
export function stNear(a: unknown, b: unknown, far: unknown): number | null {
  // 画面の値（:近さ）は文字で届く
  const km = typeof far === "string" && far.trim() ? Number(far) : far;
  if (typeof a !== "string" || typeof b !== "string" || typeof km !== "number" || !Number.isFinite(km)) return null;
  const x = shapeOf(a);
  const y = shapeOf(b);
  if (!x || !y) return null;
  return nearShapes(x, y, km) ? 1 : 0;
}

// ---- 名前を付けた形（MIKAGE の基礎情報の地域・イベントの範囲）: ダッシュボードの地域・イベントの条件が位置で絞る ----

/** まとまり（"area"・"event"）→ 鍵 → 形。ページの中だけ（基礎情報を読んだときに入れ替える）。 */
const named = new Map<string, Map<string, Shape>>();
/** 鍵の並びの文字 → 形の並び（同じ条件を何行にも使う）。 */
const lists = new Map<string, Shape[]>();

/** まとまりの形を入れ替える（WKT が読めないものは落とす）。 */
export function setNamedShapes(group: string, wkts: Map<string, string>): void {
  const m = new Map<string, Shape>();
  for (const [k, w] of wkts) {
    const s = w ? parseShape(w) : null;
    if (s) m.set(k, s);
  }
  named.set(group, m);
  lists.clear();
}

/** 鍵の並び（"area:NA-000101\narea:NA-000102"。"area:*" はそのまとまりのすべて）→ 形。 */
function namedList(keys: string): Shape[] {
  let out = lists.get(keys);
  if (out) return out;
  out = [];
  for (const k of keys.split("\n")) {
    const at = k.indexOf(":");
    if (at < 0) continue;
    const m = named.get(k.slice(0, at));
    const key = k.slice(at + 1);
    if (!m) continue;
    if (key === "*") out.push(...m.values());
    else {
      const s = m.get(key);
      if (s) out.push(s);
    }
  }
  if (lists.size > 200) lists.clear();
  lists.set(keys, out);
  return out;
}

/** SQL の MIKAGE_IN_SHAPES(形, '鍵\n鍵'): 名前を付けた形のどれかと重なれば 1（形でなければ NULL）。 */
export function inNamedShapes(a: unknown, keys: unknown): number | null {
  if (typeof a !== "string" || typeof keys !== "string") return null;
  const x = shapeOf(a);
  if (!x) return null;
  return namedList(keys).some((y) => shapesIntersect(x, y)) ? 1 : 0;
}

/** 形（WKT）が重なる名前を付けた形の鍵（group の中。読めない形は []）。 */
export function namedHits(group: string, wkt: string): string[] {
  const x = wkt ? shapeOf(wkt) : null;
  const m = named.get(group);
  if (!x || !m) return [];
  const out: string[] = [];
  for (const [k, y] of m) if (shapesIntersect(x, y)) out.push(k);
  return out;
}
