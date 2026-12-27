// 形のまわりを囲む四角の並び。位置の結合キー（ST_INTERSECTS・ST_NEAR・ST_DISTANCE_KM(…) <= km）で、先に読んだ形の km 以内にある行だけを
// ArcGIS から読むのに使う（plan.ts が印 MIKAGE_NEAR('西 南 東 北, …') にし、aoi.ts の located が query の geometry に）。DOM なし。
// 決まり: 四角は多めに囲んでよいが、足りないことはない（geo.ts の測り方で km 以内にある形は、必ずどれかの四角に触れる）。
// 1. 大きな形（地域の面・軌跡の線）は、余る所の多いものから半分に切って囲み直す
// 2. 形が多ければ、広がりの増えが少ない組からまとめる
import { KM_LAT, KM_LON, type Pt, type Shape } from "./geo";

export type Box = [west: number, south: number, east: number, north: number];

/** 1 回の問いの四角の数（これより多ければまとめる）。 */
export const COVER_MAX = 150;
/** 四角の余白（度。サーバーの座標系との行き来・丸めの分。約 300 m）。 */
export const MARGIN = 0.003;
/** まとめる前に、近いものを升目でひとまとめにする数。 */
const MANY = 1200;

/** 囲むもの 1 つ: 点・線・輪と、まわりの広さ（度）。 */
interface Piece { pts: Pt[]; closed: boolean; dx: number; dy: number; box: Box }

const area = (b: Box) => (b[2] - b[0]) * (b[3] - b[1]);
const joined = (a: Box, b: Box): Box => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];

function boxOf(pts: Pt[]): Box {
  const b: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    if (x < b[0]) b[0] = x;
    if (y < b[1]) b[1] = y;
    if (x > b[2]) b[2] = x;
    if (y > b[3]) b[3] = y;
  }
  return b;
}

/**
 * 形 s の km 以内の形が、s からどれだけ離れうるか（度）。geo.ts は 2 つの形の箱の中ほどの緯度で経度の 1 度を測るので、相手が高緯度まで
 * 広がる形なら、同じ km でも経度は離れる。points: 相手が点だけ（中ほどの緯度の幅が決まる）。
 */
export function reachOf(s: Shape, km: number, points: boolean): [dx: number, dy: number] {
  if (!(km > 0)) return [0, 0];
  const dy = km / KM_LAT;
  const far = points ? Math.max(Math.abs(s.box[1]), Math.abs(s.box[3])) + dy : 90;
  const lat = (Math.abs((s.box[1] + s.box[3]) / 2) + far) / 2;
  return [lat > 89.5 ? 360 : Math.min(360, km / (KM_LON * Math.cos((lat * Math.PI) / 180))), dy];
}

/** 輪が、もう 1 つの輪の中で始まるか（面の穴か）。 */
function inside([x, y]: Pt, ring: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [[xi, yi], [xj, yj]] = [ring[i], ring[j]];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function piecesOf(s: Shape, km: number, points: boolean): Piece[] {
  const [dx, dy] = reachOf(s, km, points);
  const out: Piece[] = [];
  const add = (pts: Pt[], closed: boolean) => {
    if (pts.length) out.push({ pts, closed, dx: dx + MARGIN, dy: dy + MARGIN, box: boxOf(pts) });
  };
  for (const p of s.points) add([p], false);
  for (const l of s.lines) add(l, false);
  // 穴は外周の中なので囲まない（外周の外にある輪は、それも 1 つの形として）
  for (const [outer = [], ...holes] of s.polys) {
    add(outer, true);
    for (const h of holes) if (h.length && !(outer.length && inside(h[0], outer))) add(h, true);
  }
  return out;
}

/** 囲んで余る広さ（輪は中の広さを引く）。 */
function waste(p: Piece): number {
  let twice = 0;
  if (p.closed) for (let i = 0, j = p.pts.length - 1; i < p.pts.length; j = i++) twice += p.pts[j][0] * p.pts[i][1] - p.pts[i][0] * p.pts[j][1];
  return Math.max(0, area(p.box) - Math.abs(twice) / 2);
}

/** 横（axis 0）か縦（1）の at より小さい側・大きい側だけの形。 */
function half(p: Piece, axis: 0 | 1, at: number, low: boolean): Piece | null {
  const keep = (q: Pt) => (low ? q[axis] <= at : q[axis] >= at);
  const out: Pt[] = [];
  const n = p.pts.length;
  for (let i = p.closed ? 0 : 1; i < n; i++) {
    const [a, b] = [p.pts[(i + n - 1) % n], p.pts[i]];
    if (!p.closed && i === 1 && keep(a)) out.push(a);
    if (keep(a) !== keep(b)) {
      const t = (at - a[axis]) / (b[axis] - a[axis]);
      const other = a[1 - axis] + t * (b[1 - axis] - a[1 - axis]);
      out.push(axis === 0 ? [at, other] : [other, at]);
    }
    if (keep(b)) out.push(b);
  }
  return out.length ? { ...p, pts: out, box: boxOf(out) } : null;
}

/** 余る所の多い形から半分に切る（max 個まで）。 */
function split(list: Piece[], max: number): Piece[] {
  const all = list.map((p) => ({ p, waste: waste(p) }));
  let spare = all.reduce((n, x) => n + x.waste, 0);
  const whole = all.reduce((n, x) => n + area(grown(x.p)), 0);
  while (all.length < max && spare > whole * 0.05) {
    const at = all.reduce((best, x, i) => (x.waste > all[best].waste ? i : best), 0);
    const { p, waste: gone } = all[at];
    const [w, h] = [p.box[2] - p.box[0], p.box[3] - p.box[1]];
    spare -= gone;
    // まわりの広さに比べて小さいものは、切っても変わらない
    if (!gone || Math.max(w / p.dx, h / p.dy) < 2) {
      all[at].waste = 0;
      if (!gone) break;
      continue;
    }
    const axis = w >= h ? 0 : 1;
    const middle = (p.box[axis] + p.box[axis + 2]) / 2;
    const parts = [half(p, axis, middle, true), half(p, axis, middle, false)].filter((x): x is Piece => x !== null).map((x) => ({ p: x, waste: waste(x) }));
    all.splice(at, 1, ...parts);
    for (const x of parts) spare += x.waste;
  }
  return all.map((x) => x.p);
}

/** まわりを足した四角。 */
const grown = ({ box: [w, s, e, n], dx, dy }: Piece): Box => [w - dx, s - dy, e + dx, n + dy];

/** 四角を max 個までに（広がりの増えが少ない組からまとめる）。 */
export function fewer(list: Box[], max = COVER_MAX): Box[] {
  let out = list;
  for (let cell = 0.01; out.length > Math.max(MANY, max); cell *= 2) {
    const cells = new Map<string, Box>();
    for (const b of out) {
      const k = `${Math.floor((b[0] + b[2]) / 2 / cell)},${Math.floor((b[1] + b[3]) / 2 / cell)}`;
      const had = cells.get(k);
      cells.set(k, had ? joined(had, b) : b);
    }
    out = [...cells.values()];
  }
  if (out.length <= max) return out;
  const boxes = [...out];
  /** まとめたときに増える広さ（重なりは 2 度数えない）。 */
  const cost = (a: Box, b: Box) =>
    area(joined(a, b)) - area(a) - area(b) + Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  const near = boxes.map(() => -1);
  const least = boxes.map(() => Infinity);
  const live = boxes.map((_b, i) => i);
  const look = (i: number) => {
    least[i] = Infinity;
    for (const j of live) {
      if (j === i) continue;
      const c = cost(boxes[i], boxes[j]);
      if (c < least[i]) [least[i], near[i]] = [c, j];
    }
  };
  for (const i of live) look(i);
  while (live.length > max) {
    const i = live.reduce((a, b) => (least[b] < least[a] ? b : a));
    const j = near[i];
    boxes[i] = joined(boxes[i], boxes[j]);
    live.splice(live.indexOf(j), 1);
    look(i);
    for (const k of live) {
      if (k === i) continue;
      if (near[k] === i || near[k] === j) look(k);
      else {
        const c = cost(boxes[k], boxes[i]);
        if (c < least[k]) [least[k], near[k]] = [c, i];
      }
    }
  }
  return live.map((i) => boxes[i]);
}

/**
 * どれかの形の km 以内にある形が、必ず触れる四角の並び（max 個まで。形がなければ空）。points: 相手が点だけのレイヤー。
 * 経度は -180〜180 に切る（日付変更線を越える形は、反対側にも）。
 */
export function cover(shapes: Shape[], km: number, points = false, max = COVER_MAX): Box[] {
  let pieces = shapes.flatMap((s) => piecesOf(s, km, points));
  if (pieces.length < max) pieces = split(pieces, max);
  const out: Box[] = [];
  for (const p of pieces) {
    const [w, s, e, n] = grown(p);
    const add = (west: number, east: number) => out.push([Math.max(west, -180), Math.max(s, -90), Math.min(east, 180), Math.min(n, 90)]);
    if (p.box[2] <= 180 && p.box[0] >= -180) add(w, e);
    else {
      // ±180 を越える経度の形: 越えた分は反対側に。180 度の線にまたがって置いた相手も触れるように、線の際まで
      if (p.box[2] > 180) add(Math.min(w, 180 - MARGIN), 180), add(-180, e - 360);
      if (p.box[0] < -180) add(-180, Math.max(e, MARGIN - 180)), add(w + 360, 180);
    }
  }
  return fewer(out.filter(([w, s, e, n]) => w < e && s < n), max);
}

// ---- 四角の並びの外形 --------------------------------------------------------------------------

/**
 * 四角の並びの外形の輪（重なり・接する四角は 1 つの形に。外側は時計回り、穴は反時計回り: Esri の面の決まり）。
 * 横の辺は 0.5 度ごとに点を足す（平面直角などの座標系では緯線が曲がる）。
 */
export function outline(boxes: Box[]): number[][][] {
  const xs = [...new Set(boxes.flatMap((b) => [b[0], b[2]]))].sort((a, b) => a - b);
  const ys = [...new Set(boxes.flatMap((b) => [b[1], b[3]]))].sort((a, b) => a - b);
  const [nx, ny] = [xs.length, ys.length];
  const [ix, iy] = [new Map(xs.map((x, i) => [x, i])), new Map(ys.map((y, i) => [y, i]))];
  const full = new Uint8Array(nx * ny);
  for (const b of boxes) for (let j = iy.get(b[1])!; j < iy.get(b[3])!; j++) full.fill(1, j * nx + ix.get(b[0])!, j * nx + ix.get(b[2])!);
  const at = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && full[j * nx + i] === 1;
  // 向き: 0 東・1 南・2 西・3 北。中はいつも右手
  const go = [[1, 0], [0, -1], [-1, 0], [0, 1]];
  const edges = new Map<number, number>();
  const put = (i: number, j: number, way: number) => edges.set(j * nx + i, (edges.get(j * nx + i) ?? 0) | (1 << way));
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!at(i, j)) continue;
      if (!at(i, j + 1)) put(i, j + 1, 0);
      if (!at(i + 1, j)) put(i + 1, j + 1, 1);
      if (!at(i, j - 1)) put(i + 1, j, 2);
      if (!at(i - 1, j)) put(i, j, 3);
    }
  }
  const rings: number[][][] = [];
  for (const [from] of edges) {
    while (edges.get(from)) {
      const corners: [number, number][] = [];
      let [i, j] = [from % nx, Math.floor(from / nx)];
      let way = [0, 1, 2, 3].find((w) => edges.get(from)! & (1 << w))!;
      let before = -1;
      const first = way;
      do {
        const k = j * nx + i;
        const open = edges.get(k)!;
        // 角だけで接する所では右へ（同じ四角の側をたどる）
        if (before >= 0) way = [(before + 1) % 4, before, (before + 3) % 4].find((w) => open & (1 << w))!;
        edges.set(k, open & ~(1 << way));
        if (way !== before) corners.push([i, j]);
        before = way;
        i += go[way][0];
        j += go[way][1];
      } while (j * nx + i !== from || !closes(edges.get(from)!, before, first));
      if (before === first) corners.shift();
      rings.push(ringOf(corners.map(([a, b]) => [xs[a], ys[b]])));
    }
  }
  return rings;
}

/** たどり始めた所に戻ったか（角だけで接する所を通るだけなら、まだ先がある）。 */
function closes(open: number, before: number, first: number): boolean {
  const next = [(before + 1) % 4, before, (before + 3) % 4].find((w) => open & (1 << w) || w === first);
  return next === first;
}

function ringOf(corners: number[][]): number[][] {
  const out: number[][] = [];
  corners.forEach(([x, y], k) => {
    const [to, y2] = corners[(k + 1) % corners.length];
    const steps = y === y2 ? Math.max(1, Math.ceil(Math.abs(to - x) / 0.5)) : 1;
    for (let i = 0; i < steps; i++) out.push([i ? Number((x + ((to - x) * i) / steps).toFixed(5)) : x, y]);
  });
  return [...out, corners[0]];
}
