// その日の撮像機会（パス。MIKAGE の mikage/core/request/passes.py を移したもの。決まりは同じ）:
// 衛星（モード）がいつ依頼を撮れるかを、撮像計画と同じに衛星の軌道（TLE）から求める（src/orbit/access.ts の planAccess）。
// 割り当て（daily.allocate）はこれで、どのパスが依頼を撮るか・近い依頼を 1 回の撮像にまとめるか（shots.ts）・
// 衛星の撮像の間隔（minInterval）と 1 日の回数（maxPerDay）を知る。TLE の読めない衛星はここにない（数え方で割り当てる）。
// 依頼の条件（オフナディア角・入射角・観測方向・軌道方向・時間帯・その日の窓）でパスを絞る。時刻（時間帯）だけで外れたパスは
// offClock に残し、依頼に理由を言う。衛星の leadTime（発注の締め切り）より近いパスは外す。
// 衛星の障害情報（src/orbit/outages.ts）が当たるパスは外し、blocked に残す（障害のための見送りと言う）。DOM なし。
import { type Opportunity, type PlanOptions, type PlanTarget, planAccess, satrecOf } from "../orbit/access";
import { type Orbit, type Vec, ecefOf, unit } from "../orbit/earth";
import { MAX_POINTS, spreadOut } from "../orbit/targets";
import { type ImagingRequest, bboxOf, centerOf, inRings, inWindow } from "./model";
import { type Outage, type SatelliteSpec, blocking } from "./plan";
import { type Day, dayBounds, radians } from "./py";
import { whyNot } from "./route";

/** 1 回の撮像より大きい範囲に散らす点の数（およそ）。どの衛星の 1 回にも収まる範囲は真ん中（と外形）で計画する。 */
export const AREA_CELLS = 60;
/** 昼に要る太陽の高さ（度）: 「昼」の依頼と、自分の値（minSunElevation）がない日照のときだけ撮る衛星の。 */
export const DAYLIGHT_SUN = 10;
export const ORBIT_DIRS: Readonly<Record<string, "ascending" | "descending">> = { 昇交: "ascending", 降交: "descending" };
export const LOOK_SIDES: Readonly<Record<string, "right" | "left">> = { 右: "right", 左: "left" };

/** 止めた（cancelled）。そこまでに見つけたものを返す。 */
class Stopped extends Error {}

/** 依頼ごとのパスと、衛星の軌道について分かったこと。 */
export class Passes {
  /** 依頼 → 撮像機会（satellite は渡した衛星の番号）、時刻の順。 */
  ops = new Map<string, Opportunity[]>();
  /** 軌道の分かる衛星（TLE が読める）の番号。 */
  known = new Set<number>();
  /** 衛星の番号 → 軌道。 */
  orbits = new Map<number, Orbit>();
  /** 依頼 → 計画した対象（場所・外形・升）。 */
  targets = new Map<string, PlanTarget>();
  /** 依頼 → どこまで届くかを表す点の単位ベクトル（地点、または外形の頂点）。 */
  points = new Map<string, Vec[]>();
  /** TLE の読めなかった衛星。 */
  problems: string[] = [];
  /** 障害情報で外したパス: 依頼 → (衛星の番号, 時刻, 障害)、時刻の順。 */
  blocked = new Map<string, [number, number, Outage][]>();
  /** 時刻（時間帯）の外のほかは合うパス: 依頼 → (衛星の番号, 時刻)。 */
  offClock = new Map<string, [number, number][]>();

  /** now: 求めた時刻（ms。発注の締め切りに）。null は見ない。 */
  constructor(readonly now: number | null = null) {}

  /** 依頼のその日の撮像機会（その日の依頼の窓の中。sat があればその衛星の）。 */
  of(req: ImagingRequest, day: Day, sat: number | null = null): Opportunity[] {
    const [first, last] = windowOf(req, day);
    return (this.ops.get(req.id) ?? []).filter((o) => first <= o.time && o.time <= last && (sat === null || o.satellite === sat));
  }

  /** その日に依頼のパスを外した障害（sat があればその衛星の）。同じものは 1 つ。 */
  blockedOn(req: ImagingRequest, day: Day, sat: number | null = null): Outage[] {
    const [first, last] = windowOf(req, day);
    const found = (this.blocked.get(req.id) ?? []).filter(([i, t]) => first <= t && t <= last && (sat === null || i === sat)).map(([, , o]) => o);
    return [...new Set(found)];
  }

  /** 時刻（時間帯）だけで外れた、依頼のその日のパスの時刻。 */
  offClockOn(req: ImagingRequest, day: Day, sat: number | null = null): number[] {
    const [first, last] = windowOf(req, day);
    return (this.offClock.get(req.id) ?? []).filter(([i, t]) => first <= t && t <= last && (sat === null || i === sat)).map(([, t]) => t);
  }
}

/** JST の日のうち依頼の時間（期間の始めか終わりがその日の中なら、そこまで）。 */
export function windowOf(req: ImagingRequest, day: Day): [number, number] {
  const [first, last] = dayBounds(day);
  const start = Number.isFinite(req.start) ? Math.max(first, req.start) : first;
  const end = Number.isFinite(req.end) ? Math.min(last, req.end) : last;
  return [start, end];
}

/** リング（偶奇）の中に均等に散らした約 most 個の点（地上で正方の格子。中に入る点が少なければ細かく）。 */
export function gridCells(rings: readonly (readonly (readonly number[])[])[], most: number): [number, number][] {
  const box = bboxOf(rings);
  if (box === null) return [];
  const [w, s, e, n] = box;
  const k = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const width = Math.max((e - w) * k, 1e-9);
  const height = Math.max(n - s, 1e-9);
  let step = Math.sqrt((width * height) / most);
  let cells: [number, number][] = [];
  for (let round = 0; round < 4; round++) {
    const nx = Math.max(1, Math.floor(width / step + 0.5));
    const ny = Math.max(1, Math.floor(height / step + 0.5));
    cells = [];
    for (let i = 0; i < nx; i++) {
      for (let j = 0; j < ny; j++) {
        const c: [number, number] = [w + ((e - w) * (i + 0.5)) / nx, s + ((n - s) * (j + 0.5)) / ny];
        if (inRings(rings, c[0], c[1])) cells.push(c);
      }
    }
    if (cells.length >= most / 4) break;
    step /= 2;
  }
  return spreadOut(cells, most * 4);
}

/** 依頼の箱の対角（km）。 */
export function sizeKm(req: ImagingRequest): number {
  const box = bboxOf(req.rings);
  if (box === null) return 0;
  const [w, s, e, n] = box;
  const k = Math.cos(radians((s + n) / 2));
  return Math.hypot((e - w) * 111.32 * k, (n - s) * 110.574);
}

/**
 * 依頼を何として計画するか: 地点（真ん中）、shotKm 以下の範囲（真ん中と外形）、それより大きい範囲（外形と升）。形がなければ null。
 */
export function targetOf(req: ImagingRequest, shotKm = Infinity): PlanTarget | null {
  const mid = centerOf(req.rings);
  if (mid === null) return null;
  if (req.shapeKind === "点") return { label: req.id, center: [mid[0], mid[1]], points: [] };
  const outline = spreadOut(req.rings.flatMap((r) => r.map((p) => [p[0], p[1]] as [number, number])), MAX_POINTS);
  const rings = req.rings.map((r) => r.map((p) => [p[0], p[1]] as [number, number]));
  if (sizeKm(req) <= shotKm) return { label: req.id, center: [mid[0], mid[1]], points: outline, cells: null, rings };
  let cells = gridCells(req.rings, AREA_CELLS);
  if (!cells.length) cells = [[mid[0], mid[1]]];
  const center: [number, number] = inRings(req.rings, mid[0], mid[1]) ? [mid[0], mid[1]] : cells[Math.floor(cells.length / 2)];
  return { label: req.id, center, points: outline, cells, rings };
}

/** 対象がどこまで届くかを表す単位ベクトル: 地点、または外形の頂点。 */
export const reachPoints = (target: PlanTarget): Vec[] => (target.points.length ? target.points : [target.center]).map((p) => unit(ecefOf(p)));

/** 軌道の探し方そのものが見る依頼の条件（同じものはまとめて探す）。 */
export function optionsKey(req: ImagingRequest): [number | null, number | null, number | null, string | null, string | null] {
  return [req.offNadirMax, req.incidenceMin, req.incidenceMax, ORBIT_DIRS[req.orbitDir] ?? null, LOOK_SIDES[req.lookSide] ?? null];
}

/** 探すときに見ない依頼の条件にパスが合うか: オフナディア角の下限・時間帯（昼・夜）・発注の締め切り。 */
function keeps(req: ImagingRequest, sat: SatelliteSpec, op: Opportunity, now: number | null): boolean {
  if (req.offNadirMin !== null && op.offNadir < req.offNadirMin - 1e-9) return false;
  if (req.timeOfDay === "昼" && op.sunElevation < DAYLIGHT_SUN) return false;
  if (req.timeOfDay === "夜" && op.sunElevation >= 0) return false;
  if (sat.leadTime > 0 && now !== null && op.time - sat.leadTime * 3600000 < now) return false;
  return true;
}

/**
 * start〜end（ms）の、依頼の上を通る衛星のパス: 依頼ごとに、撮れる衛星（route.whyNot）の、期間と依頼の条件の中のもの。
 * cancelled が true を返したら止め、そこまでの分を返す。
 */
export function findPasses(requests: readonly ImagingRequest[], start: number, end: number, sats: readonly SatelliteSpec[],
  now: number | null = null, cancelled: (() => boolean) | null = null): Passes {
  const out = new Passes(now);
  const tles = new Map<string, Orbit | string>();
  sats.forEach((sat, i) => {
    if (!(sat.tle1 || "").trim() || !(sat.tle2 || "").trim()) return;
    const key = `${sat.tle1}\n${sat.tle2}`;
    if (!tles.has(key)) {
      const orbit = satrecOf(sat);
      tles.set(key, orbit);
      if (typeof orbit === "string" && !out.problems.includes(orbit)) out.problems.push(orbit);
    }
    const orbit = tles.get(key)!;
    if (typeof orbit !== "string") {
      out.known.add(i);
      out.orbits.set(i, orbit);
    }
  });
  const known = [...out.known].sort((a, b) => a - b);
  const groups = new Map<string, { key: ReturnType<typeof optionsKey>; members: [ImagingRequest, number[]][] }>();
  for (const req of requests) {
    if (req.status !== "有効" || !Number.isFinite(req.start) || !Number.isFinite(req.end) || req.end < start || req.start > end) continue;
    const able = known.filter((i) => whyNot(req, sats[i]) === null);
    let shot = Infinity;
    for (const i of able) shot = Math.min(shot, Math.min(sats[i].swath, sats[i].length * Math.max(1, sats[i].scenesPerPass)));
    const target = targetOf(req, shot);
    if (target === null) continue;
    out.ops.set(req.id, []);
    if (!able.length) continue;
    out.targets.set(req.id, target);
    out.points.set(req.id, reachPoints(target));
    const key = optionsKey(req);
    const k = JSON.stringify(key);
    if (!groups.has(k)) groups.set(k, { key, members: [] });
    groups.get(k)!.members.push([req, able]);
  }
  const progress = () => {
    if (cancelled && cancelled()) throw new Stopped();
  };
  try {
    for (const { key, members } of groups.values()) search(out, key, members, start, end, sats, now, progress);
  } catch (error) {
    if (!(error instanceof Stopped)) throw error;
  }
  for (const ops of out.ops.values()) ops.sort((a, b) => a.time - b.time);
  return out;
}

/** 条件の同じ依頼（members: (依頼, 撮れる衛星)）のパスを out へ。 */
function search(out: Passes, key: ReturnType<typeof optionsKey>, members: [ImagingRequest, number[]][], start: number, end: number,
  sats: readonly SatelliteSpec[], now: number | null, progress: () => void): void {
  const [maxOff, incMin, incMax, pass, side] = key;
  progress();
  const reqs = members.map(([r]) => r);
  const used = [...new Set(members.flatMap(([, able]) => able))].sort((a, b) => a - b);
  const local = used.map((i) => sats[i]);
  const first = Math.max(start, Math.min(...reqs.map((r) => r.start)));
  const last = Math.min(end, Math.max(...reqs.map((r) => r.end)));
  const options: PlanOptions = {
    start: first, end: last, maxOffNadir: maxOff, daylight: "optical", minSunElevation: DAYLIGHT_SUN, minIncidence: incMin, maxIncidence: incMax,
    pass: pass as PlanOptions["pass"], side: side as PlanOptions["side"],
  };
  const result = planAccess(local, reqs.map((r) => out.targets.get(r.id)!), options, progress);
  const ables = members.map(([, able]) => new Set(able));
  const clock = now !== null ? now : Date.now();
  for (const op of result.opportunities) {
    const req = reqs[op.target];
    const index = used[op.satellite];
    if (!ables[op.target].has(index) || !(req.start <= op.time && op.time <= req.end) || !keeps(req, sats[index], op, now)) continue;
    if (!inWindow(req, op.time)) {
      // 時刻の外: 中にないとき理由を言えるよう、別にしておく
      if (!out.offClock.has(req.id)) out.offClock.set(req.id, []);
      out.offClock.get(req.id)!.push([index, op.time]);
      continue;
    }
    const hit = blocking(sats[index], op.time, op.ascending, op.side, op.offNadir, op.sunElevation, clock);
    if (hit !== null) {
      if (!out.blocked.has(req.id)) out.blocked.set(req.id, []);
      out.blocked.get(req.id)!.push([index, op.time, hit[0]]);
      continue;
    }
    op.satellite = index;
    out.ops.get(req.id)!.push(op);
  }
}

/** JST の 1 日のパス。 */
export function dayPasses(requests: readonly ImagingRequest[], day: Day, sats: readonly SatelliteSpec[], now: number | null = null,
  cancelled: (() => boolean) | null = null): Passes {
  const [first, last] = dayBounds(day);
  return findPasses(requests, first, last, sats, now, cancelled);
}
