// パスの地上の形（MIKAGE の mikage/core/plan/scene.py の passShapes・subSatellitePoint・groundStateAt を移したもの）。
// 撮像の機会の地上軌跡・届く範囲の縁・撮るシーン、ある時刻の衛星の真下と横の点。座標は経度・緯度（WGS84 の度）。
// DOM なし（単体テストと Worker が読む）。
import { type Opportunity, type PlanTarget, framed, satrecOf } from "./access";
import { DEG, type Orbit, R, type State, eciToGeodetic, frameOf, groundRange, lonLatOf, norm, pointAt, trackRate } from "./earth";
import type { SatelliteSpec } from "./satellites";

export type LonLat = [number, number];

export interface PassShapes {
  /** 機会の前後の地上軌跡。 */
  track: LonLat[];
  /** 衛星が届く範囲（最大オフナディア角）の縁。見る側ごとに 1 本。 */
  reach: LonLat[][];
  /** 撮るシーン（閉じた輪）。 */
  scenes: LonLat[][];
  /** その時刻の衛星の真下。 */
  position: LonLat;
  /** 前後に傾けられる衛星: 対象からその時刻の衛星の真下までの視線（ほかは null）。 */
  sight: LonLat[] | null;
}

const subPoint = (st: State): LonLat => {
  const [lon, lat] = eciToGeodetic(st.eci, st.gmst);
  return [lon * DEG, lat * DEG];
};

const orbitOf = (sat: SatelliteSpec): Orbit | null => {
  const o = satrecOf(sat);
  return typeof o === "string" ? null : o;
};

/** 撮像の機会の地上軌跡・届く範囲・シーン（前後 minutes 分）。TLE が読めなければ null。 */
export function passShapes(sat: SatelliteSpec, target: PlanTarget, op: Opportunity, minutes = 5, orbit: Orbit | null = orbitOf(sat)): PassShapes | null {
  if (!orbit) return null;
  const track: LonLat[] = [];
  const sides = sat.lookSide === "both" ? ["left", "right"] : [sat.lookSide];
  const reach: LonLat[][] = sides.map(() => []);
  for (let s = -minutes * 60; s <= minutes * 60; s += 10) {
    const st = orbit.state(op.time + s * 1000);
    if (!st) continue;
    track.push(subPoint(st));
    const f = frameOf(st.r, st.v);
    const lam = groundRange(sat.maxOffNadir, norm(st.r)) / R;
    sides.forEach((side, i) => reach[i].push(lonLatOf(pointAt(f, side === "left" ? lam : -lam, 0))));
  }
  const st = orbit.state(op.time);
  if (!st) return null;
  const frame = frameOf(st.r, st.v);
  const sceneLength = sat.length / R;
  const [a, b] = op.window;
  const [from0, to0] = op.along;
  const frames = Math.max(1, Math.floor((to0 - from0) / sceneLength + 0.5));
  const scenes: LonLat[][] = [];
  for (let k = 0; k < frames; k++) {
    const start = from0 + k * sceneLength;
    const end = start + sceneLength;
    const ring: LonLat[] = [];
    for (const [x, y0, y1] of [[a, start, end], [b, end, start]]) {
      // 辺を何本かに分けて、軌跡の曲がりに沿わせる
      for (let i = 0; i < 5; i++) ring.push(lonLatOf(pointAt(frame, x, y0 + ((y1 - y0) * i) / 4)));
    }
    ring.push(ring[0]);
    scenes.push(ring);
  }
  const sight: LonLat[] | null = sat.maxSquint > 0 ? [[target.center[0], target.center[1]], subPoint(st)] : null;
  return { track, reach, scenes, position: subPoint(st), sight };
}

/** 共有のシーン（cover）の前後の位置: なければ機会のまま。 */
export function alongOf(op: Opportunity & { scene?: [number, number] | null }, sat: SatelliteSpec): [number, number] {
  if (!op.scene) return op.along;
  const rate = trackRate(op.orbitRadius);
  return framed(((op.scene[0] - op.time) / 1000) * rate, ((op.scene[1] - op.time) / 1000) * rate, sat.length / R, sat.scenesPerPass);
}

/** ある時刻の衛星の真下（経度・緯度。計算できなければ null）。 */
export function subSatellitePoint(sat: SatelliteSpec, ms: number, orbit: Orbit | null = orbitOf(sat)): LonLat | null {
  const st = orbit?.state(ms);
  return st ? subPoint(st) : null;
}

export interface GroundState {
  lonLat: LonLat;
  /** 楕円体からの高さ（km）。 */
  height: number;
  ascending: boolean;
  /** 軌跡から offNadirs 度だけ横（左が正）の点。 */
  across: LonLat[];
}

/** ms の衛星と、軌跡から offNadirs 度だけ横の点（SGP4 が失敗すれば null）。 */
export function groundStateAt(orbit: Orbit, ms: number, offNadirs: readonly number[]): GroundState | null {
  const st = orbit.state(ms);
  if (!st) return null;
  const [lon, lat, height] = eciToGeodetic(st.eci, st.gmst);
  const f = frameOf(st.r, st.v);
  const distance = norm(st.r);
  const across = offNadirs.map((x) => lonLatOf(pointAt(f, x ? (Math.sign(x) * groundRange(Math.abs(x), distance)) / R : 0, 0)));
  return { lonLat: [lon * DEG, lat * DEG], height, ascending: st.north, across };
}
