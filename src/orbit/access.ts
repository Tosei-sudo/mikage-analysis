// 衛星が対象をいつ撮れるか（撮像の機会。MIKAGE の mikage/core/plan/access.py を移したもの。決まりと数は同じ）。
// 軌道を step 秒ごとに見て、近くの対象のまとまりは衛星が地平線の上に来うるところだけを調べ、パスごとに最も近い時刻
// （オフナディア角が最も小さい時刻）をサンプルの間のエルミート曲線の上で 50 ms まで求め、角度・左右・入射角・日照が合えば撮像の機会。
// 前後の傾き（SAR のスクイント角, maxSquint）のある衛星は、最も近い時刻が計画の条件に合わないとき、合う中で傾きの最も小さい時刻を探す。
// Python との違いは数の最後の桁だけ（SGP4 は satellite.js）。同じ入力で答えが同じことは tests/unit/plan-compare.test.ts が MIKAGE と比べる。
// DOM なし（単体テストと Worker が読む）。
import {
  DEG, POLAR_RADIUS, R, RAD, type Frame, Orbit, type Vec, azimuthOf, cross, dot, ecefOf, frameOf, groundRange, jsRound, lonLatOf, mod360, norm,
  offNadirFor, sub, sunElevation, trackAngles, unit, upOf,
} from "./earth";
import { type GroundStation, type SatelliteSpec, sideFor, sunLimit } from "./satellites";

/** 対象のまとまりの地平線の試しのゆとり（rad）。 */
const HORIZON_MARGIN = 0.5 * (Math.PI / 180);
/** 地平線の試しで対象をまとめる升の大きさ（度）。 */
const GROUP_CELL = 4;
/** 撮像のあと地上局を探す長さ（ms）と、その間隔（秒）。 */
const DOWNLINK_WINDOW = 86400000;
const DOWNLINK_STEP = 30;
/** 前後に傾けるときに試す時刻の間（秒）。 */
export const SQUINT_STEP = 1.0;

export type LonLat = [number, number];

/** 計画する地点・地域（経度・緯度、WGS 84）。 */
export interface PlanTarget {
  label: string;
  /** 狙う所（地点、地域の中ほど）。 */
  center: LonLat;
  /** 地域の外形の点（幅に）。地点は空。 */
  points: LonLat[];
  /** 地域の中に均等に散らした点。地点は null か空。 */
  cells?: LonLat[] | null;
  priority?: number | null;
  priorityText?: string | null;
  uncertainty?: number | null;
  guessed?: number | null;
  rings?: LonLat[][];
}

/** 計画の期間（ms）と条件。 */
export interface PlanOptions {
  start: number;
  end: number;
  /** 衛星より厳しいオフナディア角の上限（null はなし）。 */
  maxOffNadir?: number | null;
  /** optical: 日照のあるときだけ撮る種別の衛星は日照の中だけ。none: 昼夜とも。 */
  daylight?: "optical" | "none";
  /** その衛星で自分の値がないものの太陽高度の下限（度）。 */
  minSunElevation?: number;
  /** 軌道のサンプルの間（秒）。 */
  step?: number;
  /** 計画を作る時刻（ms。発注の締め切り）。null は見ない。 */
  now?: number | null;
  minIncidence?: number | null;
  maxIncidence?: number | null;
  /** ascending（北行）か descending。null は両方。 */
  pass?: "ascending" | "descending" | null;
  /** left か right。null は両方。 */
  side?: "left" | "right" | null;
  stations?: GroundStation[];
  /** 視線の方位（対象から見た衛星の、北から時計回りの度。from > to は北をまたぐ）。null はどれでも。 */
  azimuth?: [number, number] | null;
  /** 呼ぶ側の視線の条件（対象の番号・時刻・方位・仰角 → 合うか）。 */
  look?: ((target: number, ms: number, azimuth: number, elevation: number) => boolean) | null;
  /** 前後に傾けられる衛星の機会に、撮れる時刻の幅を付ける。 */
  squintSpans?: boolean;
}

/** 撮像の機会 1 つ。 */
export interface Opportunity {
  satellite: number;
  target: number;
  /** 撮る時刻（ms）: 最も近い時刻、前後に傾けたときはそこから shift。 */
  time: number;
  offNadir: number;
  incidence: number;
  elevation: number;
  side: "left" | "right";
  ascending: boolean;
  sunElevation: number;
  range: number;
  width: number;
  strips: number;
  length: number;
  frames: number;
  coverage: number;
  /** シーンの横（rad、左が正）と前後（rad、前が正）の位置。 */
  window: [number, number];
  along: [number, number];
  tleAge: number;
  azimuth: number;
  satEcef: Vec;
  orbitRadius: number;
  /** 地域: 升ごとの横の角（見えない升は NaN）と前後の角（float32）。 */
  cells?: Float32Array | null;
  cellsAlong?: Float32Array | null;
  downlink?: [number, number] | null;
  cloud?: number | null;
  /** 前後の傾き（度、前が正）。真横は 0。 */
  squint: number;
  /** 最も近い時刻から撮る時刻まで（ms。前に傾けるときは負）。 */
  shift: number;
  /** 前後に傾けられる衛星: 撮れる最初と最後の時刻（ms）と、そのときの視線の方位。 */
  squintSpan?: [number, number, number, number] | null;
}

export interface PlanResult {
  opportunities: Opportunity[];
  problems: string[];
  /** 発注に間に合わない機会の数。 */
  tooSoon: number;
  /** 衛星の障害情報で除いた機会の数。 */
  outaged: number;
}

/** 衛星の軌道（TLE が読めなければ理由の文字）。 */
export function satrecOf(sat: SatelliteSpec): Orbit | string {
  let orbit: Orbit;
  try {
    orbit = new Orbit(sat.tle1, sat.tle2);
  } catch {
    return `${sat.name}: TLE は読み込み不可`;
  }
  return orbit.ok ? orbit : `${sat.name}: TLE は読み込み不可`;
}

/** 衛星の TLE の元期（ms。読めなければ NaN）。 */
export function tleEpoch(sat: SatelliteSpec): number {
  const o = satrecOf(sat);
  return typeof o === "string" ? Number.NaN : o.epoch;
}

/** 計算の前に整えた対象。 */
export interface Prepared {
  r: Vec;
  up: Vec;
  points: Vec[];
  cells: Vec[];
  radius: number;
}

export function prepare(t: PlanTarget): Prepared {
  const r = ecefOf(t.center);
  const middle = unit(r);
  const points = t.points.map((p) => unit(ecefOf(p)));
  const cells = (t.cells ?? []).map((p) => unit(ecefOf(p)));
  let radius = 0;
  for (const p of [...points, ...cells]) radius = Math.max(radius, Math.acos(Math.min(1, dot(p, middle))));
  return { r, up: upOf(t.center), points, cells, radius };
}

const prepared = (target: PlanTarget | LonLat | Prepared): Prepared =>
  "up" in target ? target : prepare(Array.isArray(target) ? { label: "", center: target, points: [] } : target);

function groupTargets(list: Prepared[]): { groups: { direction: Vec; radius: number }[]; groupOf: number[] } {
  const keys = new Map<string, number[]>();
  list.forEach((t, i) => {
    const [lon, lat] = lonLatOf(t.r);
    const key = `${Math.floor(lat / GROUP_CELL)},${Math.floor(lon / GROUP_CELL)}`;
    const members = keys.get(key);
    if (members) members.push(i);
    else keys.set(key, [i]);
  });
  const groupOf = new Array<number>(list.length).fill(0);
  const groups = [...keys.values()].map((members, g) => {
    const total: Vec = [0, 0, 0];
    for (const i of members) {
      const u = unit(list[i].r);
      for (let j = 0; j < 3; j++) total[j] += u[j];
      groupOf[i] = g;
    }
    const direction = norm(total) > 0 ? unit(total) : unit(list[members[0]].r);
    let radius = 0;
    for (const i of members) radius = Math.max(radius, Math.acos(Math.max(-1, Math.min(1, dot(unit(list[i].r), direction)))) + list[i].radius);
    return { direction, radius };
  });
  return { groups, groupOf };
}

function lookFrom(r: readonly number[], t: Prepared): { cosOff: number; elevation: number; range: number; d: Vec } {
  const d = sub(t.r, r);
  const range = norm(d);
  const nadir = unit([-r[0], -r[1], -r[2]]);
  const cosOff = dot(nadir, d) / range;
  const elevation = Math.asin(-dot(d, t.up) / range) * DEG;
  return { cosOff, elevation, range, d };
}

// ---- 前後の傾き --------------------------------------------------------------------------------------

/** ある時刻に衛星が点をどう見るか（角度は度。方位・仰角は点から見た衛星）。 */
export interface Look {
  time: number;
  squint: number;
  offNadir: number;
  /** 横のオフナディア角（視線を飛ぶ向きに直角へ戻したもの）。 */
  across: number;
  incidence: number;
  elevation: number;
  azimuth: number;
  range: number;
  left: boolean;
  ascending: boolean;
  valid: boolean;
}

const clip = (x: number) => Math.max(-1, Math.min(1, x));

/** 横のオフナディア角（度）: 天底から offNadir、前後に squint の視線。 */
export const acrossOf = (offNadir: number, squint: number): number => Math.acos(clip(Math.cos(offNadir * RAD) / Math.cos(squint * RAD))) * DEG;

/** 衛星が点を times（ms）にどう見るか（SGP4 が失敗した時刻は valid が false）。 */
export function looks(orbit: Orbit, target: PlanTarget | LonLat | Prepared, times: ArrayLike<number>): Look[] {
  const t = prepared(target);
  const [lon, lat] = lonLatOf(t.r);
  const lo = lon * RAD;
  const la = lat * RAD;
  const east: Vec = [-Math.sin(lo), Math.cos(lo), 0];
  const north: Vec = [-Math.sin(la) * Math.cos(lo), -Math.sin(la) * Math.sin(lo), Math.cos(la)];
  const out: Look[] = [];
  for (let i = 0; i < times.length; i++) {
    const time = times[i];
    const st = orbit.state(time);
    if (!st) {
      out.push({ time, squint: NaN, offNadir: NaN, across: NaN, incidence: NaN, elevation: NaN, azimuth: NaN, range: NaN, left: false, ascending: false, valid: false });
      continue;
    }
    const { r, v } = st;
    const d = sub(t.r, r);
    const rng = norm(d);
    const rn = norm(r);
    const vn = norm(v);
    const cosOff = -dot(r, d) / (rn * rng);
    const off = Math.acos(clip(cosOff)) * DEG;
    const elevation = Math.asin(clip(-dot(d, t.up) / rng)) * DEG;
    const squint = Math.asin(clip(dot(d, v) / (rng * vn))) * DEG;
    const left = dot(d, cross(r, v)) > 0;
    const azimuth = mod360(Math.atan2(-dot(d, east), -dot(d, north)) * DEG + 360);
    out.push({
      time, squint, offNadir: off, across: acrossOf(off, squint), incidence: 90 - elevation, elevation, azimuth, range: rng, left, ascending: v[2] > 0, valid: true,
    });
  }
  return out;
}

/** 衛星が点を 1 つの時刻にどう見るか（SGP4 が失敗すれば null）。 */
export function lookOnce(orbit: Orbit, target: PlanTarget | LonLat | Prepared, ms: number): Look | null {
  const one = looks(orbit, target, [ms])[0];
  return one.valid ? one : null;
}

/** 方位（度）が from〜to（時計回り）の中か。範囲がなければ true。 */
export function inAzimuths(azimuth: number, span: [number, number] | null | undefined): boolean {
  if (!span) return true;
  const a = mod360(span[0]);
  const b = mod360(span[1]);
  if (a <= b) return azimuth >= a - 1e-9 && azimuth <= b + 1e-9;
  return azimuth >= a - 1e-9 || azimuth <= b + 1e-9;
}

/** パスの最も近い時刻 t0 のまわりで、前後に maxSquint まで傾けて撮れうる時刻（step 秒ごと）。 */
export function squintMoments(orbit: Orbit, target: PlanTarget | LonLat | Prepared, t0: number, maxSquint: number, step = SQUINT_STEP): number[] {
  const st = orbit.state(t0);
  if (st === null || maxSquint <= 0) return [t0];
  const t = prepared(target);
  const reach = norm(sub(t.r, st.r)) * Math.tan(Math.min(maxSquint, 89.0) * RAD);
  const k = Math.ceil((1.25 * reach) / Math.max(norm(st.v), 1e-6) / step) + 2;
  const out: number[] = [];
  for (let i = -k; i <= k; i++) out.push(t0 + i * step * 1000);
  return out;
}

/**
 * パス（最も近い時刻 t0）の中で、fits と accept が許す、傾きの最も小さい時刻（maxSquint まで。50 ms まで）。
 * なければ null。前にも後にもあれば、真横に近いほう。
 */
export function leastSquint(orbit: Orbit, target: PlanTarget | LonLat | Prepared, t0: number, maxSquint: number,
  fits: ((l: Look) => boolean) | null = null, accept: ((l: Look) => boolean) | null = null, step = SQUINT_STEP): Look | null {
  const times = squintMoments(orbit, target, t0, maxSquint, step);
  const many = looks(orbit, target, times);
  const allowed = (l: Look) => l.valid && l.elevation > 0 && Math.abs(l.squint) <= maxSquint + 1e-9 && (fits === null || fits(l));
  const suits = (l: Look | null) => l !== null && allowed(l) && (accept === null || accept(l));
  const ok = many.map((l, i) => (allowed(l) ? i : -1)).filter((i) => i >= 0);
  ok.sort((i, j) => Math.abs(many[i].squint) - Math.abs(many[j].squint) || Math.abs(times[i] - t0) - Math.abs(times[j] - t0));
  for (const i of ok) {
    const one = many[i];
    if (accept !== null && !accept(one)) continue;
    const j = times[i] < t0 ? i + 1 : i - 1;
    if (times[i] === t0 || !(j >= 0 && j < times.length)) return one;
    // 合わなかった最後の時刻（最も近い時刻の側）とこの時刻の間を 50 ms まで
    let a = times[j];
    let b = times[i];
    let best = one;
    while (Math.abs(b - a) > 50) {
      const m = jsRound((a + b) / 2);
      const got = lookOnce(orbit, target, m);
      if (suits(got)) {
        b = m;
        best = got!;
      } else a = m;
    }
    return best;
  }
  return null;
}

// ---- 撮像の機会 --------------------------------------------------------------------------------------

/** 対象のまとまりが地平線の上に来うるサンプルの範囲（from, to, …。前後に 1 つずつ足す）。 */
function runs(near: boolean[], count: number): number[] {
  const out: number[] = [];
  let k = 0;
  while (k < count) {
    if (!near[k]) {
      k++;
      continue;
    }
    const start = Math.max(0, k - 1);
    let to = k + 1;
    while (to < count && near[to]) to++;
    const last = Math.min(count - 1, to);
    if (out.length && out[out.length - 1] >= start - 1) out[out.length - 1] = last;
    else out.push(start, last);
    k = to + 1;
  }
  return out;
}

/** a〜b で対象へのオフナディア角が最も小さい時刻（黄金分割で 50 ms まで）。 */
function refine(position: (ms: number) => Vec | null, t: Prepared, a: number, b: number): number | null {
  const g = (Math.sqrt(5) - 1) / 2;
  const f = (ms: number) => {
    const r = position(ms);
    return r ? lookFrom(r, t).cosOff : -2;
  };
  let x1 = b - g * (b - a);
  let x2 = a + g * (b - a);
  let f1 = f(x1);
  let f2 = f(x2);
  while (b - a > 50) {
    if (f1 > f2) {
      b = x2;
      x2 = x1;
      f2 = f1;
      x1 = b - g * (b - a);
      f1 = f(x1);
    } else {
      a = x1;
      x1 = x2;
      f1 = f2;
      x2 = a + g * (b - a);
      f2 = f(x2);
    }
  }
  const best = jsRound((a + b) / 2);
  return f(best) > -2 ? best : null;
}

/**
 * 衛星が対象を options.start〜options.end に撮れる機会すべて（時刻の順）。onProgress には衛星ごとに済んだ割合（0〜1）。
 */
export function planAccess(sats: SatelliteSpec[], targets: PlanTarget[], options: PlanOptions, onProgress?: (done: number) => void): PlanResult {
  const problems: string[] = [];
  let tooSoon = 0;
  const opportunities: Opportunity[] = [];
  const step = (options.step || 60) * 1000;
  const count = Math.max(2, Math.ceil((options.end - options.start) / step) + 1);
  const list = targets.map(prepare);
  const { groups, groupOf } = groupTargets(list);
  const times = new Float64Array(count);
  for (let k = 0; k < count; k++) times[k] = options.start + k * step;
  const smooth = step <= 120000;
  const h = step / 1000;
  const progress = (s: number) => onProgress?.((s + 1) / sats.length);

  let sampled = "";
  let spans: number[][] | null = null;
  let xs = new Float64Array(0), ys = xs, zs = xs, rs = xs, vxs = xs, vys = xs, vzs = xs, nx = xs, ny = xs, nz = xs;

  const between = (ms: number): Vec | null => {
    const u = (ms - options.start) / step;
    const k = Math.min(count - 2, Math.max(0, Math.floor(u)));
    if (Number.isNaN(xs[k]) || Number.isNaN(xs[k + 1])) return null;
    const f = u - k;
    const h00 = (1 + 2 * f) * (1 - f) * (1 - f);
    const h10 = f * (1 - f) * (1 - f) * h;
    const h01 = f * f * (3 - 2 * f);
    const h11 = f * f * (f - 1) * h;
    return [
      h00 * xs[k] + h10 * vxs[k] + h01 * xs[k + 1] + h11 * vxs[k + 1],
      h00 * ys[k] + h10 * vys[k] + h01 * ys[k + 1] + h11 * vys[k + 1],
      h00 * zs[k] + h10 * vzs[k] + h01 * zs[k + 1] + h11 * vzs[k + 1],
    ];
  };

  sats.forEach((sat, s) => {
    const orbit = satrecOf(sat);
    if (typeof orbit === "string") {
      problems.push(orbit);
      progress(s);
      return;
    }
    const limit = Math.min(sat.maxOffNadir, options.maxOffNadir ?? Infinity);
    if (limit < sat.minOffNadir || !sideFor(sat, options.side)) {
      progress(s);
      return;
    }
    const epoch = orbit.epoch;
    const key = `${sat.tle1}\n${sat.tle2}`;
    if (key !== sampled) {
      sampled = key;
      const { r, v } = orbit.states(times);
      xs = new Float64Array(count); ys = new Float64Array(count); zs = new Float64Array(count); rs = new Float64Array(count);
      vxs = new Float64Array(count); vys = new Float64Array(count); vzs = new Float64Array(count);
      nx = new Float64Array(count); ny = new Float64Array(count); nz = new Float64Array(count);
      let valid = false;
      for (let k = 0; k < count; k++) {
        const x = r[k * 3], y = r[k * 3 + 1], z = r[k * 3 + 2];
        const vx = v[k * 3], vy = v[k * 3 + 1], vz = v[k * 3 + 2];
        xs[k] = x; ys[k] = y; zs[k] = z; vxs[k] = vx; vys[k] = vy; vzs[k] = vz;
        rs[k] = Math.sqrt(x * x + y * y + z * z);
        const cx = y * vz - z * vy;
        const cy = z * vx - x * vz;
        const cz = x * vy - y * vx;
        const cn = Math.sqrt(cx * cx + cy * cy + cz * cz);
        nx[k] = cx / cn; ny[k] = cy / cn; nz[k] = cz / cn;
        if (!Number.isNaN(x)) valid = true;
      }
      if (!valid) {
        problems.push(`${sat.name}: 軌道は計算不可（TLE が古すぎるか、落下済みの可能性あり）［E610］`);
        spans = null;
      } else {
        let reach = 0;
        for (let k = 0; k < count; k++) if (rs[k] > POLAR_RADIUS) reach = Math.max(reach, Math.acos(POLAR_RADIUS / rs[k]));
        spans = groups.map(({ direction, radius }) => {
          const cosine = Math.cos(Math.min(Math.PI, reach + radius + HORIZON_MARGIN));
          const [gx, gy, gz] = direction;
          const near: boolean[] = new Array(count);
          for (let k = 0; k < count; k++) near[k] = xs[k] * gx + ys[k] * gy + zs[k] * gz > cosine * rs[k];
          return runs(near, count);
        });
      }
    }
    if (spans === null) {
      progress(s);
      return;
    }

    list.forEach((t, ti) => {
      const [tx, ty, tz] = t.r;
      const [ux, uy, uz] = t.up;
      const level = tx * ux + ty * uy + tz * uz;
      const c = (k: number): number => {
        if (k < 0 || k >= count) return -2;
        const x = xs[k], y = ys[k], z = zs[k];
        if (!(x * ux + y * uy + z * uz > level)) return -2;
        const dx = tx - x, dy = ty - y, dz = tz - z;
        const v = -(x * dx + y * dy + z * dz) / (rs[k] * Math.sqrt(dx * dx + dy * dy + dz * dz));
        return Number.isNaN(v) ? NaN : v;
      };
      const span = spans![groupOf[ti]];
      for (let i = 0; i < span.length; i += 2) {
        const a0 = span[i], b0 = span[i + 1];
        for (let k = a0; k <= b0; k++) {
          const here = c(k);
          // numpy の比較と同じ: NaN はどれも偽
          if (!(here > -2 && here >= c(k - 1) && here > c(k + 1))) continue;
          const rk: Vec = [xs[k], ys[k], zs[k]];
          const n: Vec = [nx[k], ny[k], nz[k]];
          const across = Math.abs(Math.asin(clip(dot(unit(t.r), n))));
          if (offNadirFor(Math.max(0, across - t.radius), norm(rk)) > limit + 1) continue;
          const a = options.start + (k - 1) * step;
          const b = options.start + (k + 1) * step;
          const position = smooth && k > 0 && k < count - 1 && !Number.isNaN(xs[k - 1]) && !Number.isNaN(xs[k + 1])
            ? between : (ms: number) => orbit.state(ms)?.r ?? null;
          const found = refine(position, t, a, b);
          if (found === null) continue;
          const op = judge(sat, orbit, s, ti, t, found, limit, options, epoch);
          if (op && sat.leadTime > 0 && options.now !== null && options.now !== undefined && op.time - sat.leadTime * 3600000 < options.now) tooSoon++;
          else if (op) opportunities.push(op);
        }
      }
    });
    if (options.stations?.length) {
      const mine = opportunities.filter((op) => op.satellite === s);
      if (mine.length) addDownlinks(orbit, mine, options.stations);
    }
    progress(s);
  });
  opportunities.sort((a, b) => a.time - b.time);
  return { opportunities, problems, tooSoon, outaged: 0 };
}

/** 衛星の機会それぞれに、次に地上局の上に十分高く来る時刻（1 秒まで）。 */
export function addDownlinks(orbit: Orbit, ops: Opportunity[], stations: readonly GroundStation[]): void {
  const sites = stations.map((g) => ({ r: ecefOf([g.lon, g.lat]), up: upOf([g.lon, g.lat]), sn: Math.sin(g.minElevation * RAD) }));
  const inView = (ms: number): number => {
    const st = orbit.state(ms);
    if (!st) return -1;
    for (let i = 0; i < sites.length; i++) {
      const d = sub(st.r, sites[i].r);
      if (dot(d, sites[i].up) / norm(d) >= sites[i].sn) return i;
    }
    return -1;
  };
  const step = DOWNLINK_STEP * 1000;
  const seen = new Map<number, number>();
  const sample = (ms: number) => {
    if (!seen.has(ms)) seen.set(ms, inView(ms));
    return seen.get(ms)!;
  };
  for (const op of [...ops].sort((a, b) => a.time - b.time)) {
    if (sample(op.time) >= 0) {
      op.downlink = [op.time, sample(op.time)];
      continue;
    }
    for (let t = Math.ceil(op.time / step) * step; t <= op.time + DOWNLINK_WINDOW; t += step) {
      const station = sample(t);
      if (station < 0) continue;
      let a = Math.max(op.time, t - step);
      let b = t;
      while (b - a > 1000) {
        const m = jsRound((a + b) / 2);
        if (inView(m) >= 0) b = m;
        else a = m;
      }
      const v = inView(b);
      op.downlink = [b, v >= 0 ? v : station];
      break;
    }
  }
}

// ---- シーン ------------------------------------------------------------------------------------------

/** start〜end を覆うシーンの長さの数（most まで。中ほどに）。 */
export function framed(start: number, end: number, length: number, most: number): [number, number] {
  const k = Math.min(most, Math.max(1, Math.ceil((end - start) / length - 1e-6)));
  const mid = (start + end) / 2;
  return [mid - (k * length) / 2, mid + (k * length) / 2];
}

export interface Scene {
  count: number;
  window: [number, number];
  along: [number, number];
  members: number[];
}

/** 1 つのパスのシーン（横に width、前後に length を most まで）を、升を最も多く撮るように置く。 */
export function bestScene(across: ArrayLike<number>, along: ArrayLike<number>, width: number, length: number, most: number,
  open?: (i: number) => boolean): Scene | null {
  const idx: number[] = [];
  for (let i = 0; i < across.length; i++) if (!Number.isNaN(across[i]) && (!open || open(i))) idx.push(i);
  if (!idx.length) return null;
  idx.sort((i, j) => across[i] - across[j]);
  const reach = length * most;
  let best: number[] = [];
  for (let j = 0; j < idx.length; j++) {
    if (j > 0 && across[idx[j]] === across[idx[j - 1]]) continue;
    const inside: number[] = [];
    for (let k = j; k < idx.length && across[idx[k]] - across[idx[j]] <= width; k++) inside.push(idx[k]);
    if (inside.length <= best.length) continue;
    inside.sort((a, b) => along[a] - along[b]);
    let p = 0;
    for (let q = 0; q < inside.length; q++) {
      while (along[inside[q]] - along[inside[p]] > reach) p++;
      if (q - p + 1 > best.length) best = inside.slice(p, q + 1);
    }
  }
  const xs = best.map((i) => across[i]);
  const ys = best.map((i) => along[i]);
  const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
  return { count: best.length, window: [mid - width / 2, mid + width / 2], along: framed(Math.min(...ys), Math.max(...ys), length, most), members: best };
}

/** 横に x rad を distance km から見る: オフナディア角・入射角・仰角（度）・距離（km）。 */
export function lookAt(x: number, distance: number): { offNadir: number; incidence: number; elevation: number; range: number } {
  const lam = Math.abs(x);
  const off = offNadirFor(lam, distance);
  const incidence = off + lam * DEG;
  return { offNadir: off, incidence, elevation: 90 - incidence, range: Math.hypot(R * Math.sin(lam), distance - R * Math.cos(lam)) };
}

export function centralAngleFor(incidence: number, distance: number): number {
  const off = Math.asin(Math.min(1, (R / distance) * Math.sin(incidence * RAD)));
  return Math.max(0, incidence * RAD - off);
}

/** 衛星が軌跡から横にどこまで見られるか（rad、両側）: [near, far]。 */
export function reachOf(sat: SatelliteSpec, limit: number, distance: number, minIncidence: number | null | undefined, maxIncidence: number | null | undefined): [number, number] {
  let near = sat.minOffNadir > 0 ? groundRange(sat.minOffNadir, distance) / R : 0;
  let far = groundRange(limit, distance) / R;
  if (minIncidence !== null && minIncidence !== undefined) near = Math.max(near, centralAngleFor(minIncidence, distance));
  if (maxIncidence !== null && maxIncidence !== undefined) far = Math.min(far, centralAngleFor(maxIncidence, distance));
  return [near, far];
}

export const framesFor = (length: number, sceneLength: number): number => (sceneLength > 0 ? Math.max(1, Math.ceil(length / sceneLength - 1e-6)) : 1);

function spread(r: Vec, v: Vec, t: Prepared): { f: Frame; x0: number; x1: number; y0: number; y1: number; width: number } {
  const f = frameOf(r, v);
  const angles = [unit(t.r), ...t.points, ...t.cells].map((p) => trackAngles(p, f));
  const across = angles.map((a) => a[0]);
  const along = angles.map((a) => a[1]);
  const x0 = Math.min(...across);
  const x1 = Math.max(...across);
  return { f, x0, x1, y0: Math.min(...along), y1: Math.max(...along), width: (x1 - x0) * R };
}

function judge(sat: SatelliteSpec, orbit: Orbit, s: number, ti: number, t: Prepared, time: number, limit: number, options: PlanOptions, epoch: number): Opportunity | null {
  if (t.cells.length) return areaOp(sat, orbit, s, ti, t, time, limit, options, epoch);
  let op = pointOp(sat, orbit, s, ti, t, time, limit, options, epoch);
  if (op === null && sat.maxSquint > 0) op = squinted(sat, orbit, s, ti, t, time, limit, options, epoch);
  if (op !== null && options.squintSpans && sat.maxSquint > 0) op.squintSpan = squintSpan(sat, orbit, t, time, limit);
  return op;
}

function sightOk(options: PlanOptions, ti: number, ms: number, azimuth: number, elevation: number): boolean {
  if (!inAzimuths(azimuth, options.azimuth)) return false;
  return !options.look || Boolean(options.look(ti, ms, azimuth, elevation));
}

const daylightOf = (options: PlanOptions) => options.daylight ?? "optical";
const minSunOf = (options: PlanOptions) => options.minSunElevation ?? 10;

function common(sat: SatelliteSpec, s: number, ti: number, t: Prepared, time: number, st: { r: Vec; v: Vec; north: boolean }, epoch: number, sun: number) {
  const distance = norm(st.r);
  const { y0, y1, width } = spread(st.r, st.v, t);
  const along = (y1 - y0) * R;
  const center = lonLatOf(t.r);
  return {
    c: {
      satellite: s, target: ti, time, ascending: st.north, sunElevation: sun, width,
      strips: width > 0 ? Math.max(1, Math.ceil(width / sat.swath - 1e-9)) : 1,
      length: along, frames: framesFor(along, sat.length), tleAge: (time - epoch) / 86400000,
      orbitRadius: distance, azimuth: azimuthOf(center, sub(st.r, t.r)), satEcef: [...st.r] as Vec,
    },
    y: [y0, y1] as [number, number],
  };
}

function pointOp(sat: SatelliteSpec, orbit: Orbit, s: number, ti: number, t: Prepared, time: number, limit: number, options: PlanOptions, epoch: number,
  squint = 0, shift = 0): Opportunity | null {
  const st = orbit.state(time);
  if (st === null || (options.pass && st.north !== (options.pass === "ascending"))) return null;
  const lookSide = sideFor(sat, options.side);
  if (!lookSide) return null;
  const sun = sunElevation(lonLatOf(t.r), time);
  if (daylightOf(options) === "optical" && sat.daylight && sun < sunLimit(sat, minSunOf(options))) return null;
  const { cosOff, elevation, range, d } = lookFrom(st.r, t);
  if (elevation <= 0) return null;
  const off = Math.acos(Math.min(1, cosOff)) * DEG;
  // 前後に傾けても、最も小さい角は横の角（SAR を天底から離さない）
  if (off > limit || (squint ? acrossOf(off, squint) : off) < sat.minOffNadir) return null;
  const incidence = 90 - elevation;
  if ((options.minIncidence != null && incidence < options.minIncidence) || (options.maxIncidence != null && incidence > options.maxIncidence)) return null;
  const f = frameOf(st.r, st.v);
  const side = dot(d, f.n) > 0 ? "left" : "right";
  if (lookSide !== "both" && lookSide !== side) return null;
  const { c, y } = common(sat, s, ti, t, time, st, epoch, sun);
  if (!sightOk(options, ti, time, c.azimuth, elevation)) return null;
  const sw = sat.swath / R;
  const sl = sat.length / R;
  const x = trackAngles(unit(t.r), f)[0];
  return {
    ...c, offNadir: off, incidence, elevation, side, range, coverage: 1, window: [x - sw / 2, x + sw / 2], along: framed(y[0], y[1], sl, sat.scenesPerPass),
    squint, shift,
  };
}

/** 前後に傾けて（maxSquint）計画に合わせる点の機会（最も近い時刻が合わないとき。合う時刻がなければ null）。 */
function squinted(sat: SatelliteSpec, orbit: Orbit, s: number, ti: number, t: Prepared, time: number, limit: number, options: PlanOptions, epoch: number): Opportunity | null {
  const st = orbit.state(time);
  if (st === null) return null;
  const { cosOff, elevation, d } = lookFrom(st.r, t);
  // 前後に傾けると視線は天底と鉛直から離れるだけ（同じパスの同じ側）: 最も近い時刻に遠すぎ・側違い・パス違いはそのまま
  const lookSide = sideFor(sat, options.side);
  const off = Math.acos(Math.min(1, cosOff)) * DEG;
  if (!lookSide || off > limit || off < sat.minOffNadir - 0.5 || elevation <= 0) return null;
  if (options.maxIncidence != null && 90 - elevation > options.maxIncidence) return null;
  if (options.pass && st.north !== (options.pass === "ascending")) return null;
  const side = dot(d, frameOf(st.r, st.v).n) > 0 ? "left" : "right";
  if (lookSide !== "both" && lookSide !== side) return null;
  const lo = options.minIncidence;
  const hi = options.maxIncidence;
  const fits = (l: Look) => l.offNadir <= limit + 1e-9 && l.across >= sat.minOffNadir - 1e-9 && l.left === (side === "left")
    && (lo == null || l.incidence >= lo) && (hi == null || l.incidence <= hi)
    && (!options.pass || l.ascending === (options.pass === "ascending")) && inAzimuths(l.azimuth, options.azimuth);
  const accept = (l: Look) => {
    if (daylightOf(options) === "optical" && sat.daylight && sunElevation(lonLatOf(t.r), l.time) < sunLimit(sat, minSunOf(options))) return false;
    return !options.look || Boolean(options.look(ti, l.time, l.azimuth, l.elevation));
  };
  const found = leastSquint(orbit, t, time, sat.maxSquint, fits, accept);
  if (found === null) return null;
  for (const nudge of [0, 100, 500]) {
    // 探したときの計算と機会の計算は、上限ちょうどでは最後の桁が違いうる
    const at = jsRound(found.time) + (found.time >= time ? nudge : -nudge);
    const op = pointOp(sat, orbit, s, ti, t, at, limit, options, epoch, found.squint, at - time);
    if (op !== null) return op;
  }
  return null;
}

/** 前後に傾けられる衛星が、最も近い時刻 time のパスで点を撮れる最初と最後の時刻と、そのときの方位（傾けられなければ null）。 */
export function squintSpan(sat: SatelliteSpec, orbit: Orbit, target: PlanTarget | LonLat | Prepared, time: number, limit?: number | null): [number, number, number, number] | null {
  if (sat.maxSquint <= 0) return null;
  const t = prepared(target);
  const top = limit ?? sat.maxOffNadir;
  const many = looks(orbit, t, squintMoments(orbit, t, time, sat.maxSquint));
  const ok = many.map((l, i) => (l.valid && l.elevation > 0 && Math.abs(l.squint) <= sat.maxSquint + 1e-9 && l.offNadir <= top + 1e-9
    && l.across >= sat.minOffNadir - 1e-9 ? i : -1)).filter((i) => i >= 0);
  if (!ok.length) return null;
  const a = many[ok[0]];
  const b = many[ok[ok.length - 1]];
  return [a.time, b.time, a.azimuth, b.azimuth];
}

/** 升で計画する地域の機会（横だけ）。 */
function areaOp(sat: SatelliteSpec, orbit: Orbit, s: number, ti: number, t: Prepared, time: number, limit: number, options: PlanOptions, epoch: number): Opportunity | null {
  const st = orbit.state(time);
  if (st === null || (options.pass && st.north !== (options.pass === "ascending"))) return null;
  const lookSide = sideFor(sat, options.side);
  if (!lookSide) return null;
  const sun = sunElevation(lonLatOf(t.r), time);
  if (daylightOf(options) === "optical" && sat.daylight && sun < sunLimit(sat, minSunOf(options))) return null;
  const f = frameOf(st.r, st.v);
  const distance = norm(st.r);
  const { c } = common(sat, s, ti, t, time, st, epoch, sun);
  if (!sightOk(options, ti, time, c.azimuth, lookFrom(st.r, t).elevation)) return null;
  const sw = sat.swath / R;
  const sl = sat.length / R;
  const [near, far] = reachOf(sat, limit, distance, options.minIncidence, options.maxIncidence);
  const across = new Float32Array(t.cells.length);
  const alongs = new Float32Array(t.cells.length);
  t.cells.forEach((p, i) => {
    const [x, y] = trackAngles(p, f);
    const ok = near <= Math.abs(x) && Math.abs(x) <= far && (lookSide === "both" || (x > 0) === (lookSide === "left"));
    across[i] = ok ? x : NaN;
    alongs[i] = y;
  });
  const best = bestScene(across, alongs, sw, sl, sat.scenesPerPass);
  if (!best) return null;
  const mid = (best.window[0] + best.window[1]) / 2;
  return {
    ...c, ...lookAt(mid, distance), side: mid > 0 ? "left" : "right", coverage: best.count / t.cells.length, window: best.window, along: best.along,
    cells: across, cellsAlong: alongs, squint: 0, shift: 0,
  };
}
