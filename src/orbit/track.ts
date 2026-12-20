// 衛星パス: ある時点・期間の地上軌跡と撮像可能な範囲（MIKAGE の mikage/core/plan/track.py の移植。tests/compare で同じ答えか比べる）。
// 衛星の真下の点と、見られる側ごとに最小〜最大のオフナディア角の帯。座標は経度・緯度。wrapLine・wrapPolygon は
// 日付変更線をまたぐものを ±180° の中の切れに分ける。DOM なし。
import { satrecOf } from "./access";
import { R, RAD, DEG, type Orbit, frameOf, jsRound, lonLatOf, norm, sunElevation } from "./earth";
import { type SatelliteSpec, satelliteLabel, sunLimit } from "./satellites";
import { groundStateAt } from "./scene";

type LonLat = [number, number];

/** 描く期間の最長（日）。 */
export const MAX_DAYS = 7;
/** 衛星の色（選んだ順）。 */
export const TRACK_COLORS = ["#e11d48", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5"];
/** 軌跡の時刻の印の数の上限。 */
export const MAX_TICKS = 48;
export const TICK_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440];

/** 範囲の帯 1 本: 内側と外側の縁（同じ数の点）。 */
export interface ReachBand {
  side: string;
  inner: LonLat[];
  outer: LonLat[];
}

export interface SatelliteTrack {
  sat: SatelliteSpec;
  start: number;
  end: number;
  /** 点の時刻（ms）と、そのときの衛星の真下。 */
  times: number[];
  track: LonLat[];
  /** 楕円体からの高さ（m）。 */
  heights: number[];
  ascending: boolean[];
  /** 点ごとに撮像できるか（日照条件を見るときの日中）。 */
  open: boolean[];
  /** 範囲の帯（撮像できないところで切る）。 */
  bands: ReachBand[];
  /** 帯の最小・最大のオフナディア角（度）。 */
  offNadir: [number, number];
  /** 時点の、前後に傾けられる衛星の撮像できるところ（帯ごとの閉じた輪）。ほかは []。 */
  squint: LonLat[][];
}

/** 期間の点の間隔（秒）: 約 3000 点、10〜60 秒。 */
export const stepFor = (ms: number): number => Math.min(60, Math.max(10, jsRound(ms / 1000 / 3000)));

/** 軌跡の時刻の印の間隔（分）。 */
export const tickMinutes = (minutes: number): number => TICK_STEPS.find((m) => minutes / m <= MAX_TICKS) ?? TICK_STEPS[TICK_STEPS.length - 1];

/** 帯を区切るオフナディア角（左が正）: [見る側, 内, 外]。最小がなく左右とも見られれば真下をまたぐ 1 本、ほかは見られる側ごとに 1 本。 */
export function reachAngles(sat: SatelliteSpec, maxOffNadir: number | null = null): [string, number, number][] {
  const limit = maxOffNadir === null ? sat.maxOffNadir : maxOffNadir;
  const hi = Math.max(0, Math.min(sat.maxOffNadir, limit));
  const lo = Math.min(hi, Math.max(0, sat.minOffNadir));
  if (sat.lookSide === "both" && lo === 0) return [["both", -hi, hi]];
  const sides = sat.lookSide === "both" ? ["left", "right"] : [sat.lookSide];
  return sides.map((s) => (s === "left" ? [s, lo, hi] : [s, -lo, -hi]));
}

/**
 * 前後に傾けられる衛星（maxSquint）がある時刻に撮像できるところ: 範囲の帯ごとに、視線を前後に maxSquint まで傾けたとき
 * 地面に当たるところ（真下から最大のオフナディア角まで、横は最小のオフナディア角から）。閉じた輪。傾けられなければ []。
 */
export function squintReach(sat: SatelliteSpec, orbit: Orbit, ms: number, maxOffNadir: number | null = null, steps = 24): LonLat[][] {
  if (sat.maxSquint <= 0) return [];
  const st = orbit.state(ms);
  if (!st) return [];
  const f = frameOf(st.r, st.v);
  const r = st.r;
  const rr = norm(r) ** 2;
  const angles = reachAngles(sat, maxOffNadir);
  const hi = Math.abs(angles[0][2]);
  const cosHi = Math.cos(hi * RAD);
  const ground = (across: number, squint: number): LonLat | null => {
    const x = across * RAD;
    const y = squint * RAD;
    const u = [0, 1, 2].map((i) => Math.cos(y) * (-Math.cos(x) * f.w[i] + Math.sin(x) * f.n[i]) + Math.sin(y) * f.a[i]);
    const b = r[0] * u[0] + r[1] * u[1] + r[2] * u[2];
    const h = b * b - (rr - R * R);
    if (h < 0) return null;
    const t = -b - Math.sqrt(h);
    return lonLatOf([r[0] + t * u[0], r[1] + t * u[1], r[2] + t * u[2]]);
  };
  const widest = (squint: number): number | null => {
    const c = cosHi / Math.cos(squint * RAD);
    return c > 1 ? null : Math.acos(c) * DEG;
  };
  const rings: LonLat[][] = [];
  const s = sat.maxSquint;
  const squints = Array.from({ length: steps + 1 }, (_, i) => -s + (2 * s * i) / steps);
  for (const [, inner, outer] of angles) {
    const sign = outer > 0 ? 1 : -1;
    const both = inner === -outer;
    const lo = both ? 0 : Math.abs(inner);
    const far: LonLat[] = [];
    const near: LonLat[] = [];
    for (const q of squints) {
      const w = widest(q);
      if (w === null || w < lo) continue;
      const a = ground(sign * w, q);
      const b = ground(both ? -sign * w : sign * lo, q);
      if (a && b) {
        far.push(a);
        near.push(b);
      }
    }
    if (far.length > 1) {
      const ring = [...far, ...near.reverse()];
      rings.push([...ring, ring[0]]);
    }
  }
  return rings;
}

/**
 * start〜end（ms）の地上軌跡と撮像可能な範囲。TLE を読めなければ null。minSun: 日中だけ撮る衛星は太陽高度がこれ以上
 * （衛星の minSunElevation があればそれ）のところだけ撮る。null は日照を見ない。at: 時点の時刻（前後に振って撮れる範囲を出す）。
 */
export function satelliteTrack(sat: SatelliteSpec, start: number, end: number, opts: {
  step?: number | null; maxOffNadir?: number | null; minSun?: number | null; at?: number | null;
} = {}): SatelliteTrack | null {
  const orbit = satrecOf(sat);
  if (typeof orbit === "string") return null;
  const low = opts.minSun === null || opts.minSun === undefined || !sat.daylight ? null : sunLimit(sat, opts.minSun);
  const stepMs = (opts.step ?? stepFor(end - start)) * 1000;
  const angles = reachAngles(sat, opts.maxOffNadir ?? null);
  const offNadirs = angles.flatMap(([, inner, outer]) => [inner, outer]);
  // 真下をまたぐ帯は 0° から
  const smallest = Math.min(...angles.map(([side, inner]) => (side === "both" ? 0 : Math.abs(inner))));
  const result: SatelliteTrack = {
    sat, start, end, times: [], track: [], heights: [], ascending: [], open: [], bands: [],
    offNadir: [smallest, Math.max(...angles.map((a) => Math.abs(a[2])))], squint: [],
  };
  const edges = angles.map(() => [[] as LonLat[], [] as LonLat[]] as const);
  const n = Math.max(1, Math.ceil((end - start) / stepMs));
  for (let i = 0; i <= n; i++) {
    const t = Math.min(end, start + i * stepMs);
    const g = groundStateAt(orbit, t, offNadirs);
    if (!g) continue;
    result.times.push(t);
    result.track.push(g.lonLat);
    result.heights.push(g.height * 1000);
    result.ascending.push(g.ascending);
    result.open.push(low === null || sunElevation(g.lonLat, t) >= low);
    edges.forEach(([inner, outer], k) => {
      inner.push(g.across[2 * k]);
      outer.push(g.across[2 * k + 1]);
    });
  }
  // 帯は撮像できる点の続くところごとに
  angles.forEach(([side], k) => {
    let begin = -1;
    for (let i = 0; i <= result.open.length; i++) {
      if (i < result.open.length && result.open[i]) {
        if (begin < 0) begin = i;
        continue;
      }
      if (begin >= 0 && i - begin > 1) result.bands.push({ side, inner: edges[k][0].slice(begin, i), outer: edges[k][1].slice(begin, i) });
      begin = -1;
    }
  });
  if (opts.at !== null && opts.at !== undefined && result.track.length) {
    // 帯と同じ: 日中だけ撮る衛星は真下が暗ければなし
    if (low === null || sunElevation(result.track[sampleAt(result, opts.at)], opts.at) >= low) result.squint = squintReach(sat, orbit, opts.at, opts.maxOffNadir ?? null);
  }
  return result;
}

/** 時刻にいちばん近い点の番号（点がなければ -1）。 */
export function sampleAt(track: Pick<SatelliteTrack, "times">, ms: number): number {
  let best = -1;
  let gap = Infinity;
  track.times.forEach((t, i) => {
    if (Math.abs(t - ms) < gap) {
      best = i;
      gap = Math.abs(t - ms);
    }
  });
  return best;
}

/** 経度を連続に（180° を超えて飛ばない）。 */
function unwrapped(coords: readonly (readonly number[])[]): LonLat[] {
  const out: LonLat[] = [];
  for (const [lon, lat] of coords) out.push([out.length ? lon + jsRound((out[out.length - 1][0] - lon) / 360) * 360 : lon, lat]);
  return out;
}

/** 経度が届く世界の写し（…, −1, 0, 1, …: 360° ずつ）。 */
function worlds(coords: readonly LonLat[]): number[] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const c of coords) {
    lo = Math.min(lo, c[0]);
    hi = Math.max(hi, c[0]);
  }
  if (!Number.isFinite(lo)) return [];
  const out: number[] = [];
  for (let k = jsRound(lo / 360); k * 360 - 180 < hi; k++) if (k * 360 + 180 > lo) out.push(k);
  return out;
}

const cut = (a: LonLat, b: LonLat, x: number): LonLat => [x, a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0])];

/** 線（経度・緯度）を ±180° の中の切れに（日付変更線で切る）。 */
export function wrapLine(coords: readonly (readonly number[])[]): LonLat[][] {
  const line = unwrapped(coords);
  const pieces: LonLat[][] = [];
  for (const k of worlds(line)) {
    const w = k * 360 - 180;
    const e = k * 360 + 180;
    const inside = (p: LonLat) => w <= p[0] && p[0] <= e;
    const shift = (piece: LonLat[]) => piece.map(([lon, lat]) => [lon - k * 360, lat] as LonLat);
    let piece: LonLat[] = [];
    line.forEach((p, i) => {
      const q = i ? line[i - 1] : null;
      if (inside(p)) {
        if (q && !inside(q)) piece.push(cut(q, p, q[0] < w ? w : e));
        piece.push(p);
      } else if (q && inside(q)) {
        piece.push(cut(q, p, p[0] < w ? w : e));
        if (piece.length > 1) pieces.push(shift(piece));
        piece = [];
      }
    });
    if (piece.length > 1) pieces.push(shift(piece));
  }
  return pieces;
}

/** 輪（経度・緯度。閉じていてもいなくても）を ±180° の中の切れに（日付変更線で切り取る）。 */
export function wrapPolygon(ring: readonly (readonly number[])[]): LonLat[][] {
  const r = ring.map((p) => [p[0], p[1]] as LonLat);
  const opened = r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1] ? r.slice(0, -1) : r;
  const every = unwrapped(opened);
  const out: LonLat[][] = [];
  for (const k of worlds(every)) {
    let poly = every;
    // この世界の 2 つの縁で切り取る（Sutherland–Hodgman）
    const edges: [number, (p: LonLat) => boolean][] = [[k * 360 - 180, (p) => p[0] >= k * 360 - 180], [k * 360 + 180, (p) => p[0] <= k * 360 + 180]];
    for (const [x, keep] of edges) {
      const next: LonLat[] = [];
      poly.forEach((p, i) => {
        const q = poly[(i - 1 + poly.length) % poly.length];
        if (keep(p)) {
          if (!keep(q)) next.push(cut(q, p, x));
          next.push(p);
        } else if (keep(q)) next.push(cut(q, p, x));
      });
      poly = next;
    }
    if (poly.length < 3) continue;
    const shifted = poly.map(([lon, lat]) => [lon - k * 360, lat] as LonLat);
    shifted.push(shifted[0]);
    out.push(shifted);
  }
  return out;
}

/** 帯を、沿って chunk 点ずつの輪に（隣とつなぐ）。描くため。 */
export function bandRings(band: ReachBand, chunk = 30): LonLat[][] {
  const rings: LonLat[][] = [];
  const n = band.inner.length;
  for (let i = 0; i < n - 1; i += chunk) {
    const j = Math.min(n - 1, i + chunk);
    const inner = unwrapped(band.inner.slice(i, j + 1));
    const outer = unwrapped(band.outer.slice(i, j + 1));
    // 外側の縁を内側と同じ世界に
    const shift = jsRound((inner[0][0] - outer[0][0]) / 360) * 360;
    rings.push([...inner, ...[...outer].reverse().map(([lon, lat]) => [lon + shift, lat] as LonLat), inner[0]]);
  }
  return rings;
}

/** 数を Python の r（小数 digits 桁、末尾の 0 を落とす）と同じ文字に。 */
function r(v: number, digits = 1): string {
  const p = 10 ** digits;
  const x = Math.floor(v * p + 0.5) / p;
  if (!digits) return String(Math.trunc(x));
  return x.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
}

/** 1 衛星 1 行: 衛星・位置（時点、なければ開始の）・高度・軌道・撮像可能な範囲。 */
export function trackRows(tracks: readonly SatelliteTrack[], at: number | null): string[][] {
  return tracks.map((track) => {
    const i = at === null ? 0 : sampleAt(track, at);
    const [lon, lat] = track.track[i];
    const [lo, hi] = track.offNadir;
    const reach = lo > 0 ? `${r(lo)}〜${r(hi)}°` : `${r(hi)}° 以下`;
    const side = track.sat.lookSide === "both" ? "左右" : track.sat.lookSide === "right" ? "右" : "左";
    return [satelliteLabel(track.sat), `${r(lat, 3)}, ${r(lon, 3)}`, `${r(track.heights[i] / 1000, 0)} km`, track.ascending[i] ? "北行" : "南行", `${reach}・${side}`];
  });
}

/** 軌跡の時刻の印: [点の番号, ms]。時点の時刻に近いものは飛ばす。 */
export function trackTicks(track: SatelliteTrack, at: number | null): [number, number][] {
  const every = tickMinutes((track.end - track.start) / 60000) * 60000;
  let next = Math.ceil(track.start / every) * every;
  const out: [number, number][] = [];
  track.times.forEach((t, i) => {
    if (t < next) return;
    next += every;
    if (at !== null && Math.abs(t - at) < every / 2) return;
    out.push([i, t]);
  });
  return out;
}

/** 地上軌跡の線と、範囲の輪（日付変更線で切る）。 */
export function trackShapes(track: SatelliteTrack): { lines: LonLat[][]; rings: LonLat[][] } {
  return { lines: wrapLine(track.track), rings: track.bands.flatMap((band) => bandRings(band).flatMap((ring) => wrapPolygon(ring))) };
}
