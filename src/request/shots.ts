// 撮像（ショット。MIKAGE の mikage/core/request/shots.py を移したもの。決まりは同じ）: 衛星（モード）がパス 1 回で撮るもの。
// その日の割り当て（daily.allocate）の中でパス（passes.ts）から作り、衛星の時間を使う。
// 1 回の撮像は軌跡を横切る幅（swath）1 つと、軌跡に沿って続く scenesPerPass までのシーン（length ずつ）。
// パスの上の近い依頼は、みな収まるなら 1 回にまとめる（まとめ）: システムには 1 件として、シーンの外形の範囲で渡す。
// 依頼はそれぞれ自分の履歴の行を持つ。まとめた行は、依頼の範囲を囲む軌跡に沿った最も小さい箱で書き、その箱がシステムの
// mergeMargin（500 m）を撮像の中に残すときだけまとめる。
// 衛星（モードすべて）は撮像の間に minInterval 分を空け、1 日に maxPerDay 回まで、shotsPerPass があれば 1 パス（同じ軌道方向の
// 半周）にその回数まで。撮像済みの撮像にまとめて入れるのはどれも使わない。1 回より大きい範囲は、その日のパスを順に使い、
// 95% を撮るかパスが尽きるまで（まとめない）。撮った点（start: 撮像済み・撮像待ち・ほかの衛星の分担）は除き、1 回ごとに
// まだのところの MIN_GAIN 以上を足す。その撮像は自分の行（partRing: シーンの中の、軌跡に沿った範囲の箱）で渡す。
// 前後に傾けられる衛星（maxSquint）は、間隔が空かない新しい撮像を、少し前か後に、間隔が空くだけ傾けて撮る（Book.slide）。
// その撮像と、依頼の角度のために傾けて見つけたパスの撮像は、ほかの依頼を入れない。
// 軌跡の角はその撮像の時刻の軌道の向きでの rad: 横（左が正）と前後（前が正）。DOM なし。
import { type Look, type Opportunity, bestScene, framed, leastSquint, lookAt, reachOf } from "../orbit/access";
import { type Frame, R, type Vec, ecefOf, frameOf, lonLatOf, norm, pointAt, trackAngles, trackRate, unit } from "../orbit/earth";
import { GOAL, type Outline, cellsTaken, maskOf } from "./covered";
import type { ImagingRequest } from "./model";
import type { Passes } from "./passes";
import { type SatelliteSpec, platformKey } from "./plan";
import { sortedBy } from "./py";

/** もう 1 回の撮像が足すべき範囲の割合の最小。 */
export const MIN_GAIN = 0.02;
const EPS = 1e-9;
/** 間隔を空けるために傾けて撮るとき、試す時刻の間（秒）。 */
const SLIDE_STEP = 1.0;

/** 撮像に入る候補（daily.Candidate）。 */
export interface Member {
  readonly key: string;
  readonly request: ImagingRequest;
}

/** 横・前後の箱 (x0, x1, y0, y1)。 */
export type Box = [number, number, number, number];

/** 視線の角度（度）。 */
export interface LookAngles {
  offNadir: number;
  incidence: number;
}

export interface ShotInit {
  members?: Member[];
  extents?: Box[];
  window?: [number, number];
  along?: [number, number];
  frames?: number;
  gain?: number | null;
  shift?: number;
  squint?: number;
  squinted?: LookAngles | null;
}

/** 衛星のパス 1 回の撮像と、入れた依頼。 */
export class Shot {
  /** 入れた候補（最初のものの行が撮像を持つ）。 */
  members: Member[];
  /** 候補ごとの届くところ (x0, x1, y0, y1)。 */
  extents: Box[];
  window: [number, number];
  along: [number, number];
  frames: number;
  /** 1 回より大きい範囲の撮像: 撮る範囲の割合。依頼を丸ごと撮る撮像は null。 */
  gain: number | null;
  /** 前後に傾ける: 衛星がシーンの上に来る時刻から前（負）か後に何 ms で撮るか、何度傾けるか（前が正）、そのときの視線の角度。 */
  shift: number;
  squint: number;
  squinted: LookAngles | null;
  private ringCache: [string, number[][]] | null = null;
  private areaCache: [string, number[][]] | null = null;

  /** time: 枠の時刻（最初の依頼の最も近い時刻）。 */
  constructor(readonly sat: number, readonly time: number, readonly frame: Frame, readonly radius: number, readonly ascending: boolean,
    o: ShotInit = {}) {
    this.members = o.members ?? [];
    this.extents = o.extents ?? [];
    this.window = o.window ?? [0, 0];
    this.along = o.along ?? [0, 0];
    this.frames = o.frames ?? 1;
    this.gain = o.gain ?? null;
    this.shift = o.shift ?? 0;
    this.squint = o.squint ?? 0;
    this.squinted = o.squinted ?? null;
  }

  get rate(): number {
    return trackRate(this.radius);
  }

  /** 軌跡に沿って y のところを撮る時刻（ms）: 衛星がその上に来るときから shift。 */
  moment(y: number): number {
    return this.time + (y / this.rate) * 1000 + this.shift;
  }

  get start(): number {
    return this.moment(this.along[0]);
  }

  get end(): number {
    return this.moment(this.along[1]);
  }

  /** シーンの真ん中の時刻。 */
  get middle(): number {
    return this.moment((this.along[0] + this.along[1]) / 2);
  }

  /** 候補を撮る時刻（届くところの真ん中の上）。 */
  memberTime(c: Member): number {
    for (let i = 0; i < this.members.length; i++) {
      if (this.members[i].key === c.key) {
        const [, , y0, y1] = this.extents[i];
        return this.moment((y0 + y1) / 2);
      }
    }
    return this.middle;
  }

  /** 幅の真ん中のオフナディア角・入射角（度。前後に傾けるならその視線の）。 */
  get look(): LookAngles {
    if (this.squinted !== null) return { ...this.squinted };
    const l = lookAt((this.window[0] + this.window[1]) / 2, this.radius);
    return { offNadir: l.offNadir, incidence: l.incidence };
  }

  get side(): string {
    return (this.window[0] + this.window[1]) / 2 > 0 ? "左" : "右";
  }

  get merged(): boolean {
    return this.members.length > 1;
  }

  /** 横と前後の箱のリング（[経度, 緯度] …、閉じる）。長い辺は軌跡に沿うよう分ける。 */
  ringOf(window: readonly [number, number], along: readonly [number, number]): number[][] {
    const [a, b] = window;
    const [y0, y1] = along;
    const pieces = Math.max(4, 4 * this.frames);
    const ring: number[][] = [];
    for (const [x, p, q] of [[a, y0, y1], [b, y1, y0]]) {
      for (let i = 0; i <= pieces; i++) ring.push(lonLatOf(pointAt(this.frame, x, p + ((q - p) * i) / pieces)));
    }
    ring.push([...ring[0]]);
    return ring;
  }

  /** シーンの外形（[経度, 緯度] …、閉じる）。 */
  ring(): number[][] {
    const key = JSON.stringify([this.window, this.along, this.frames]);
    if (this.ringCache === null || this.ringCache[0] !== key) this.ringCache = [key, this.ringOf(this.window, this.along)];
    return this.ringCache[1].map((p) => [...p]);
  }

  /** 入れた依頼の範囲（と計画した点）の横と前後の箱。 */
  box(): Box {
    return union([...this.members.map((m) => areaBox(m.request, this.frame)), ...this.extents]);
  }

  /** 行を書く範囲: まとめたら依頼の範囲を囲む軌跡に沿った最も小さい箱、でなければシーンの外形。 */
  areaRing(): number[][] {
    if (!this.merged) return this.ring();
    const key = JSON.stringify([this.window, this.along, this.frames, this.members.length]);
    if (this.areaCache === null || this.areaCache[0] !== key) {
      const [x0, x1, y0, y1] = this.box();
      this.areaCache = [key, this.ringOf([x0, x1], [y0, y1])];
    }
    return this.areaCache[1].map((p) => [...p]);
  }

  /**
   * 1 回より大きい範囲の撮像 1 回の行を書く範囲（分担）: シーンの中の、軌跡に沿った範囲の箱。margin（rad、システムの mergeMargin）を
   * シーンの中に残す。何も残らなければシーンの外形。
   */
  partRing(margin = 0): number[][] {
    const box = this.members.length ? areaBox(this.members[0].request, this.frame) : null;
    let x0 = this.window[0] + margin, x1 = this.window[1] - margin;
    let y0 = this.along[0] + margin, y1 = this.along[1] - margin;
    if (box !== null) {
      x0 = Math.max(x0, box[0]);
      x1 = Math.min(x1, box[1]);
      y0 = Math.max(y0, box[2]);
      y1 = Math.min(y1, box[3]);
    }
    if (x1 - x0 <= EPS || y1 - y0 <= EPS) return this.ring();
    return this.ringOf([x0, x1], [y0, y1]);
  }
}

/** 依頼を 1 つの衛星でどこに置けるか: 撮像済みの撮像に入れるか、新しい撮像か。 */
export class Placement {
  /** 入る撮像（新しい撮像なら null）。 */
  into: Shot | null = null;
  /** 依頼のために作る撮像（新しい）。 */
  shots: Shot[] = [];
  /** 入る撮像での届くところと、入れたあとの撮像の幅・前後・シーン数。 */
  extent: Box | null = null;
  window: [number, number] | null = null;
  along: [number, number] | null = null;
  frames = 0;
  /** システムのその日に足すシーン。 */
  scenes = 0;
  /** 範囲: 撮る割合（前に撮った分 start を含む）。null は丸ごと。 */
  coverage: number | null = null;
  /** 範囲: 自分の撮像が足す割合。 */
  gain: number | null = null;
  /** 範囲: 入れたあとに撮った点（前の分も）。分担する次の衛星へ。 */
  cells: Uint8Array | null = null;
  /** 衛星の間隔か 1 日を超える（手動のときだけ）。 */
  busy = false;

  constructor(o: Partial<Placement> = {}) {
    Object.assign(this, o);
  }

  get isNew(): boolean {
    return this.into === null;
  }
}

/** 依頼の範囲（リングの頂点）の、撮像の向きでの横と前後の箱。範囲がなければ null。 */
export function areaBox(req: ImagingRequest, frame: Frame): Box | null {
  const angles: [number, number][] = [];
  for (const r of req.rings) for (const p of r) angles.push(trackAngles(unit(ecefOf([p[0], p[1]])), frame));
  if (!angles.length) return null;
  const xs = angles.map((a) => a[0]);
  const ys = angles.map((a) => a[1]);
  return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
}

/** 箱（null は除く）を囲む箱。 */
export function union(boxes: readonly (Box | null)[]): Box {
  const bs = boxes.filter((b): b is Box => b !== null);
  return [Math.min(...bs.map((b) => b[0])), Math.max(...bs.map((b) => b[1])), Math.min(...bs.map((b) => b[2])), Math.max(...bs.map((b) => b[3]))];
}

const sideOk = (side: string | null | undefined, mid: number): boolean => side === "both" || side === "" || side == null || (side === "left") === (mid > 0);

/** 横の mid を見ることが、依頼の角度・観測方向・軌道方向に合うか。 */
function conditionsOk(req: ImagingRequest, look: LookAngles, mid: number, ascending: boolean): boolean {
  if (req.offNadirMin !== null && look.offNadir < req.offNadirMin - 1e-6) return false;
  if (req.offNadirMax !== null && look.offNadir > req.offNadirMax + 1e-6) return false;
  if (req.incidenceMin !== null && look.incidence < req.incidenceMin - 1e-6) return false;
  if (req.incidenceMax !== null && look.incidence > req.incidenceMax + 1e-6) return false;
  if ((req.lookSide === "右" && mid > 0) || (req.lookSide === "左" && mid < 0)) return false;
  if ((req.orbitDir === "昇交" && !ascending) || (req.orbitDir === "降交" && ascending)) return false;
  return true;
}

/** 範囲の撮像がシステムのその日に収まるか（撮像の数, シーン, 撮像）。 */
export type Fits = (shots: number, scenes: number, made: Shot[]) => boolean;

/** その日の撮像（衛星ごと。割り当てながら増える）。 */
export class Book {
  readonly sats: SatelliteSpec[];
  shots: Shot[] = [];
  private frames = new Map<string, [Frame, number, boolean] | null>();
  /** 直前の newShots が、衛星に時間のないパスを外したか。 */
  sawBusy = false;

  constructor(sats: readonly SatelliteSpec[], readonly passes: Passes) {
    this.sats = [...sats];
  }

  known(sat: number): boolean {
    return this.passes.known.has(sat);
  }

  private frame(sat: number, ms: number): [Frame, number, boolean] | null {
    const key = `${sat} ${ms}`;
    if (!this.frames.has(key)) {
      const st = this.passes.orbits.get(sat)!.state(ms);
      this.frames.set(key, st === null ? null : [frameOf(st.r, st.v), norm(st.r), st.north]);
    }
    return this.frames.get(key)!;
  }

  private extent(req: ImagingRequest, frame: Frame): Box | null {
    const points = this.passes.points.get(req.id);
    if (!points || !points.length) return null;
    const angles = points.map((p: Vec) => trackAngles(p, frame));
    const xs = angles.map((a) => a[0]);
    const ys = angles.map((a) => a[1]);
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  }

  // ---- 衛星の時間 ----------------------------------------------------------------------------

  ofPlatform(sat: number): Shot[] {
    const key = platformKey(this.sats[sat]);
    return this.shots.filter((s) => platformKey(this.sats[s.sat]) === key);
  }

  /** start〜end の撮像が衛星の間隔か 1 日を超えるか（leave: その撮像自身）。 */
  busy(sat: number, start: number, end: number, leave: Shot | null = null): boolean {
    return this.clashes(sat, start, end, leave) || (leave === null && this.dayFull(sat));
  }

  /** start〜end の撮像がほかの撮像と衛星の間隔（minInterval）の中に来るか。 */
  clashes(sat: number, start: number, end: number, leave: Shot | null = null): boolean {
    const gap = this.sats[sat].minInterval * 60000;
    return gap > 0 && this.ofPlatform(sat).some((s) => s !== leave && s.start - gap < end && start < s.end + gap);
  }

  /** 衛星がその日の回数（maxPerDay）をもう撮ったか。 */
  dayFull(sat: number): boolean {
    const spec = this.sats[sat];
    return Boolean(spec.maxPerDay) && this.ofPlatform(sat).length + 1 > spec.maxPerDay;
  }

  /** 新しい撮像が衛星の shotsPerPass（1 パスの撮像回数）を超えるか: 同じパス（同じ向き、周期の半分より近い）の撮像（more も）。 */
  passFull(sat: number, shot: Shot, more: readonly Shot[] = []): boolean {
    const most = this.sats[sat].shotsPerPass;
    if (!most) return false;
    const half = (Math.PI / shot.rate) * 1000;
    const on = [...this.ofPlatform(sat), ...more].filter((s) => s.ascending === shot.ascending && Math.abs(s.time - shot.time) < half);
    return on.length + 1 > most;
  }

  // ---- 依頼の置き場所 --------------------------------------------------------------------------

  /** 届くところすべてを撮る 1 回の撮像の幅・前後・シーン数（margin rad を中に残す）。収まらなければ null。look は傾けたときの視線。 */
  private fit(sat: number, reqs: readonly ImagingRequest[], extents: readonly (Box | null)[], radius: number, ascending: boolean,
    margin = 0, look: LookAngles | null = null): [[number, number], [number, number], number] | null {
    const spec = this.sats[sat];
    const sw = spec.swath / R;
    const sl = spec.length / R;
    const most = Math.max(1, spec.scenesPerPass);
    const [x0, x1, y00, y10] = union(extents);
    const y0 = y00 - margin;
    const y1 = y10 + margin;
    if (x1 - x0 + 2 * margin > sw + EPS || y1 - y0 > most * sl + EPS) return null;
    const mid = (x0 + x1) / 2;
    const [near, far] = reachOf(spec, spec.maxOffNadir, radius, null, null);
    if (!(near - EPS <= Math.abs(mid) && Math.abs(mid) <= far + EPS) || !sideOk(spec.lookSide, mid)) return null;
    let angles: LookAngles;
    if (look) angles = look;
    else {
      const l = lookAt(mid, radius);
      angles = { offNadir: l.offNadir, incidence: l.incidence };
    }
    if (reqs.some((r) => !conditionsOk(r, angles, mid, ascending))) return null;
    const along = framed(y0, y1, sl, most);
    const frames = Math.max(1, Math.floor((along[1] - along[0]) / sl + 0.5));
    return [[mid - sw / 2, mid + sw / 2], along, frames];
  }

  /** その衛星（モード）の撮像済みの撮像で、候補が入るもの（足すシーンの少ない順）。依頼の範囲と marginM m を撮像の中に残す。 */
  joins(c: Member, sat: number, ops: readonly Opportunity[], merge: boolean, marginM = 0): Placement[] {
    if (!merge) return [];
    const spec = this.sats[sat];
    const span = (Math.max(1, spec.scenesPerPass) * spec.length) / R;
    const margin = Math.max(0, marginM) / 1000 / R;
    const out: Placement[] = [];
    for (const shot of this.shots) {
      if (shot.sat !== sat || shot.gain !== null || !ops.some((o) => Math.abs(o.time - shot.time) <= (span / shot.rate) * 1000 + 60000)) continue;
      // 前後に傾ける: ひとりで
      if (shot.shift || ops.some((o) => o.shift && Math.abs(o.time - o.shift - shot.time) < 1000)) continue;
      // 同じ依頼のほかの回（1 日の回数）: 別のパスで
      if (shot.members.some((m) => m.request.id === c.request.id)) continue;
      const extent = this.extent(c.request, shot.frame);
      if (extent === null) continue;
      const reqs = [...shot.members.map((m) => m.request), c.request];
      const areas = reqs.map((r) => areaBox(r, shot.frame)).filter((a): a is Box => a !== null);
      const fit = this.fit(sat, reqs, [...shot.extents, extent, ...areas], shot.radius, shot.ascending, margin);
      if (fit === null) continue;
      const [window, along, frames] = fit;
      const moved = new Shot(sat, shot.time, shot.frame, shot.radius, shot.ascending, { window, along });
      out.push(new Placement({
        into: shot, extent, window, along, frames, scenes: frames - shot.frames, busy: this.busy(sat, moved.start, moved.end, shot),
      }));
    }
    return sortedBy(out, (p) => [p.busy, p.scenes, p.into!.time]);
  }

  /**
   * その衛星（モード）のパスでの候補の新しい撮像: 1 回に収まる依頼はパスごとに 1 つ（オフナディア角の小さい順）、
   * 1 回より大きい範囲はパスを順に。衛星に時間のないパスは外す（forced なら busy の印で後ろに）。
   * start（範囲の撮った点）があれば後者だけで、まだのところを。fits は範囲の撮像がシステムのその日に収まるか。
   */
  newShots(c: Member, sat: number, ops: readonly Opportunity[], forced = false, start: Uint8Array | null = null, fits: Fits | null = null): Placement[] {
    const out: Placement[] = [];
    const big: Opportunity[] = [];
    this.sawBusy = false;
    if (start !== null) {
      const area = this.area(c, sat, ops, forced, start, fits);
      return area !== null ? [area] : [];
    }
    for (const op of sortedBy(ops, (o) => [o.offNadir, o.time])) {
      // 傾けて見つけたパスは最も近い時刻で枠を作り、そこから shift
      const at = op.time - op.shift;
      const got = this.frame(sat, at);
      if (got === null) continue;
      const [frame, radius, ascending] = got;
      const extent = this.extent(c.request, frame);
      const squinted: LookAngles | null = op.shift ? { offNadir: op.offNadir, incidence: op.incidence } : null;
      const fit = extent !== null ? this.fit(sat, [c.request], [extent], radius, ascending, 0, squinted) : null;
      if (fit === null) {
        if (!op.shift) big.push(op);
        continue;
      }
      const [window, along, frames] = fit;
      let shot = new Shot(sat, at, frame, radius, ascending, {
        members: [c], extents: [extent!], window, along, frames, shift: op.shift, squint: op.squint, squinted,
      });
      let busy = this.busy(sat, shot.start, shot.end) || this.passFull(sat, shot);
      if (busy && !op.shift && !this.dayFull(sat) && !this.passFull(sat, shot)) {
        const slid = this.slide(c, shot);
        if (slid !== null) {
          shot = slid;
          busy = false;
        }
      }
      if (busy && !forced) {
        this.sawBusy = true;
        continue;
      }
      out.push(new Placement({ shots: [shot], scenes: frames, busy }));
    }
    if (!out.length && big.length) {
      const area = this.area(c, sat, big, forced, null, fits);
      if (area !== null) out.push(area);
    }
    return sortedBy(out, (p) => p.busy);
  }

  /**
   * 少し前か後に、間隔が空くだけ傾けて（maxSquint まで）撮る撮像: オフナディア角の範囲と依頼の角度の中で。
   * 衛星が傾けられないか、合う時刻がなければ null。
   */
  slide(c: Member, shot: Shot): Shot | null {
    const spec = this.sats[shot.sat];
    const orbit = this.passes.orbits.get(shot.sat);
    if (spec.maxSquint <= 0 || orbit === undefined || spec.minInterval <= 0) return null;
    const x = (shot.window[0] + shot.window[1]) / 2;
    const y = (shot.along[0] + shot.along[1]) / 2;
    const aim = lonLatOf(pointAt(shot.frame, x, y));
    const over = shot.moment(y);
    const gap = spec.minInterval * 60000;
    const others = this.ofPlatform(shot.sat);
    const starts = others.map((s) => s.start - gap);
    const ends = others.map((s) => s.end + gap);
    const left = x > 0;
    const req = c.request;
    const fits = (l: Look): boolean => {
      const moved = l.time - over;
      for (let k = 0; k < starts.length; k++) if (starts[k] < shot.end + moved && shot.start + moved < ends[k]) return false;
      if (!(l.offNadir <= spec.maxOffNadir + 1e-9 && l.across >= spec.minOffNadir - 1e-9 && l.left === left)) return false;
      if (req.offNadirMin !== null && !(l.offNadir >= req.offNadirMin - 1e-6)) return false;
      if (req.offNadirMax !== null && !(l.offNadir <= req.offNadirMax + 1e-6)) return false;
      if (req.incidenceMin !== null && !(l.incidence >= req.incidenceMin - 1e-6)) return false;
      if (req.incidenceMax !== null && !(l.incidence <= req.incidenceMax + 1e-6)) return false;
      return true;
    };
    const found = leastSquint(orbit, aim, over, spec.maxSquint, fits, null, SLIDE_STEP);
    if (found === null) return null;
    const shift = found.time > over ? Math.ceil(found.time - over) : Math.floor(found.time - over);
    const slid = new Shot(shot.sat, shot.time, shot.frame, shot.radius, shot.ascending, {
      members: [...shot.members], extents: [...shot.extents], window: shot.window, along: shot.along, frames: shot.frames,
      shift, squint: found.squint, squinted: { offNadir: found.offNadir, incidence: found.incidence },
    });
    return this.clashes(shot.sat, slid.start, slid.end) ? null : slid;
  }

  /**
   * 1 回より大きい範囲: パスを時刻の順に、まだのところ（start: 前に撮った点）を十分に足すあいだ、GOAL を撮るまで
   * （fits がシステムのその日に収まると言うあいだ）。
   */
  private area(c: Member, sat: number, ops: readonly Opportunity[], forced: boolean, start: Uint8Array | null = null, fits: Fits | null = null): Placement | null {
    const spec = this.sats[sat];
    const sw = spec.swath / R;
    const sl = spec.length / R;
    const most = Math.max(1, spec.scenesPerPass);
    let cells: Uint8Array | null = start !== null ? Uint8Array.from(start) : null;
    let before = cells !== null ? cellsTaken(cells) : 0;
    const taken: Shot[] = [];
    let busyAny = false;
    let share = 0;
    if (cells !== null && cells.length && before / cells.length >= GOAL) return null;
    for (const op of sortedBy(ops, (o) => o.time)) {
      if (!op.cells || !op.cellsAlong) continue;
      const across = op.cells;
      const along = op.cellsAlong;
      if (cells === null || cells.length !== across.length) {
        cells = new Uint8Array(across.length);
        before = 0;
      }
      const open = cells;
      const best = bestScene(across, along, sw, sl, most, (i) => !open[i]);
      if (best === null || best.count / across.length < MIN_GAIN) continue;
      const got = this.frame(sat, op.time);
      if (got === null) continue;
      const [frame, radius, ascending] = got;
      const mid = (best.window[0] + best.window[1]) / 2;
      const l = lookAt(mid, radius);
      if (!conditionsOk(c.request, { offNadir: l.offNadir, incidence: l.incidence }, mid, ascending)) continue;
      const shot = new Shot(sat, op.time, frame, radius, ascending, {
        members: [c], extents: [[best.window[0], best.window[1], best.along[0], best.along[1]]], window: best.window, along: best.along,
        frames: Math.max(1, Math.floor((best.along[1] - best.along[0]) / sl + 0.5)),
      });
      const gap = spec.minInterval * 60000;
      const busy = this.busy(sat, shot.start, shot.end) || this.passFull(sat, shot, taken)
        || taken.some((t) => t.start - gap < shot.end && shot.start < t.end + gap)
        || (Boolean(spec.maxPerDay) && this.ofPlatform(sat).length + taken.length + 1 > spec.maxPerDay);
      if (busy && !forced) {
        this.sawBusy = true;
        continue;
      }
      if (fits !== null && !forced && !fits(taken.length + 1, taken.reduce((a, s) => a + s.frames, 0) + shot.frames, [...taken, shot])) continue;
      busyAny = busyAny || busy;
      for (const k of best.members) cells[k] = 1;
      share = cellsTaken(cells) / cells.length;
      shot.gain = best.count / across.length;
      taken.push(shot);
      if (share >= GOAL) break;
    }
    if (!taken.length) return null;
    return new Placement({
      shots: taken, scenes: taken.reduce((a, s) => a + s.frames, 0), coverage: share, gain: (cellsTaken(cells!) - before) / cells!.length,
      cells, busy: busyAny,
    });
  }

  /** 1 回より大きい範囲の点（passes.targets の升）のうち外形の中のもの。丸ごと計画した依頼は null。 */
  cellsOf(req: ImagingRequest, outlines: readonly Outline[]): Uint8Array | null {
    const target = this.passes.targets.get(req.id);
    if (target === undefined || !target.cells || !target.cells.length) return null;
    return maskOf(target.cells, outlines);
  }

  // ---- 置く ----------------------------------------------------------------------------------

  /** 候補を置き場所のとおりに置く。入った撮像を返す。 */
  take(c: Member, p: Placement): Shot[] {
    if (p.into !== null) {
      const shot = p.into;
      shot.members.push(c);
      shot.extents.push(p.extent!);
      shot.window = p.window!;
      shot.along = p.along!;
      shot.frames = p.frames;
      return [shot];
    }
    this.shots.push(...p.shots);
    return [...p.shots];
  }
}
