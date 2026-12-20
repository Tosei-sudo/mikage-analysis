// 衛星の使用時間（MIKAGE の mikage/core/request/use_time.py を移したもの。サービスに聞く read_other_uses は除く）。
// 衛星はパス（同じ軌道方向の半周: 同じ向きで周期の半分より近い）ごとに、最初の撮像の始め − システムの準備秒（useTime.setupSeconds）
// から最後の撮像の終わりまで使う（撮像の間の時間も数える）。撮像はそれぞれ自分の分（USE_START = 始め − 準備、USE_END = 終わり）を持つ。
// useTime.perPass（1 パス）・perDay（1 日、JST。パスは使い始めの日に数える）を超える割り当ては試さない（USE_PASS・USE_DAY）。
// 上限のある衛星は、同じ雲量の段の中でパスを伸ばさない置き場所を先にする。手動（と書き出し済み）は注意つきで超えてよい。
// 前後の日に出したショット（ほかの日、出して未撮像・不採用でないもの）は、その日と同じパスに数える。
// 軌道で割り当てない衛星（数え方）はパスがないので、1 行を 1 パスとして、準備秒とシーンの長さ ÷ GROUND_SPEED。DOM なし。
import { sgp4 } from "satellite.js";
import type { Orbit } from "../orbit/earth";
import type { Passes } from "./passes";
import { type SatelliteSpec, platformKey, plain } from "./plan";
import { type Day, jstClock, jstDay, pyRound } from "./py";
import { systemOfSatellite } from "./route";
import { Placement, Shot } from "./shots";
import { type ExportSystem, type UseTime, limited } from "./systems";

/** 見送りの理由: 撮れるパスすべてで、衛星の 1 パスの秒を超える。 */
export const USE_PASS = "使用時間の上限（1 パス）";
/** 見送りの理由: 撮れる衛星すべてで、1 日の秒を超える。 */
export const USE_DAY = "使用時間の上限（1 日）";
/** 手動で使用時間を超えて採用したときの注意の頭。 */
export const USE_OVER = "使用時間の上限を超える（";
/** 軌道で割り当てない衛星の下をシーンが過ぎる速さ（km/s）。 */
export const GROUND_SPEED = 7.0;
/** 上限のこの割合より残りが少なければ、残り少ないと言う。 */
export const LOW_SHARE = 0.1;
const EPS = 1e-6;

/** 「1,200」（秒の整数）。 */
export const secondsText = (s: number): string => pyRound(s).toLocaleString("en-US");

const pad = (n: number) => String(n).padStart(2, "0");

/** 時刻を JST の「10:02:11」で。 */
export function clockText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const c = jstClock(ms);
  return `${pad(c.hour)}:${pad(c.minute)}:${pad(Math.floor(c.second))}`;
}

// ---- 使用とパス ------------------------------------------------------------------------------

/** 撮像 1 回の衛星の使用（ms）: 始め − 準備から終わりまで。 */
export interface Use {
  start: number;
  end: number;
  ascending: boolean;
  /** パスに分ける時刻（撮像の真ん中）。 */
  time: number;
  /** 計画する日の撮像（ほかの日のものは null）。 */
  shot: Shot | null;
}

/** ほかの日に出したショット（TBL_REQUEST_SHOT）: 衛星の名前と使用。 */
export interface OtherUse {
  satellite: string;
  start: number;
  end: number;
  ascending: boolean;
  passId: string;
}

const useOfOther = (o: OtherUse): Use => ({ start: o.start, end: o.end, ascending: o.ascending, time: (o.start + o.end) / 2, shot: null });

/** 1 つの衛星の使用をパスに: 同じ向きで、パスの最初から half（ms、周期の半分）より近いもの。 */
export function passesOf(uses: readonly Use[], half: number): Use[][] {
  const out: Use[][] = [];
  for (const ascending of [true, false]) {
    let group: Use[] = [];
    const mine = uses.filter((u) => u.ascending === ascending).map((u, i) => ({ u, i }));
    mine.sort((a, b) => a.u.time - b.u.time || a.i - b.i);
    for (const { u } of mine) {
      if (group.length && u.time - group[0].time >= half) {
        out.push(group);
        group = [];
      }
      group.push(u);
    }
    if (group.length) out.push(group);
  }
  const first = (g: Use[]) => Math.min(...g.map((u) => u.start));
  return out.map((g, i) => ({ g, i })).sort((a, b) => first(a.g) - first(b.g) || a.i - b.i).map(({ g }) => g);
}

/** パスが衛星を使う長さ（秒）: いちばん早い始めから、いちばん遅い終わりまで。 */
export function seconds(uses: readonly Use[]): number {
  if (!uses.length) return 0;
  return (Math.max(...uses.map((u) => u.end)) - Math.min(...uses.map((u) => u.start))) / 1000;
}

/** TLE の平均運動（rad/分、Python の sgp4 の no_kozai）と元期の周回番号（revnum）。読めなければ null。 */
function kozaiOf(tle2: string | null | undefined): { motion: number; revnum: number } | null {
  const line = tle2 ?? "";
  const mm = line.slice(52, 63).trim();
  const rev = line.slice(63, 68).trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(mm) || !/^[+-]?\d+$/.test(rev)) return null;
  return { motion: Number(mm) / (1440.0 / (2.0 * Math.PI)), revnum: Number(rev) };
}

/** 元期から minutes 分の、昇交点からの緯度引数（rad、0〜2π）。 */
function latitudeArgument(orbit: Orbit, minutes: number): number | null {
  let pv;
  try {
    pv = sgp4(orbit.satrec, minutes);
  } catch {
    return null;
  }
  if (!pv || typeof pv.position !== "object" || typeof pv.velocity !== "object" || !pv.position || !pv.velocity) return null;
  const p = [pv.position.x, pv.position.y, pv.position.z];
  const v = [pv.velocity.x, pv.velocity.y, pv.velocity.z];
  if (![...p, ...v].every(Number.isFinite)) return null;
  const h = [p[1] * v[2] - p[2] * v[1], p[2] * v[0] - p[0] * v[2], p[0] * v[1] - p[1] * v[0]];
  const hn = Math.sqrt(h[0] ** 2 + h[1] ** 2 + h[2] ** 2);
  // 昇交点: z × h
  const node = [-h[1], h[0], 0.0];
  const nn = Math.hypot(node[0], node[1]);
  if (hn <= 0 || nn <= 1e-9) return null;
  const cosU = (node[0] * p[0] + node[1] * p[1]) / nn;
  const c = [node[1] * p[2] - node[2] * p[1], node[2] * p[0] - node[0] * p[2], node[0] * p[1] - node[1] * p[0]];
  const sinU = (c[0] * h[0] + c[1] * h[1] + c[2] * h[2]) / (nn * hn);
  const u = Math.atan2(sinU, cosU);
  const two = 2 * Math.PI;
  return u - two * Math.floor(u / two);
}

/**
 * 「45123昇」: パスの周回番号（TLE の、元期から昇交点ごとに数える。昇交のパスは真ん中の昇交点で、降交は降交点で）と向き。
 * 軌道が言わなければ ""。
 */
export function passId(orbit: Orbit | null | undefined, sat: SatelliteSpec | null | undefined, ms: number, ascending: boolean): string {
  if (!orbit || !sat || !ms || !Number.isFinite(ms)) return "";
  const k = kozaiOf(sat.tle2);
  if (k === null) return "";
  const epoch = orbit.epoch;
  const now = latitudeArgument(orbit, (ms - epoch) / 60000);
  const then = latitudeArgument(orbit, 0.0);
  if (now === null || then === null || !(k.motion > 0)) return "";
  let rev = k.revnum + pyRound((then + (k.motion * (ms - epoch)) / 60000 - now) / (2 * Math.PI));
  // 昇交点の前: 次の周回のパス
  if (ascending && now >= Math.PI) rev += 1;
  return `${rev}${ascending ? "昇" : "降"}`;
}

// ---- その日の帳面 -----------------------------------------------------------------------------

/** その日の割り当ての衛星の使用時間と、同じパスのほかの日のショットの使用（Python の UseBook）。 */
export class UseBook {
  others: OtherUse[];
  /** その日の撮像（軌道で割り当てるとき。数え方だけなら null）。 */
  book: { shots: Shot[]; ofPlatform(sat: number): Shot[] } | null = null;
  sats: SatelliteSpec[] = [];
  passes: Passes | null = null;
  day: Day | null = null;
  index = new Map<SatelliteSpec, number>();
  /** 衛星（機体）→ そのシステムの使用時間の決まり（モードの最初のシステム）。 */
  rules = new Map<string, UseTime>();
  /** 衛星（機体）→ 数え方の行ごとの秒。 */
  counted = new Map<string, number[]>();
  private otherUses = new Map<string, Use[]>();

  constructor(others: readonly OtherUse[] = []) {
    this.others = [...others];
  }

  /** 割り当ての始め: その日の撮像（数え方だけなら null）・衛星・システム・パス・日。 */
  bind(book: UseBook["book"], sats: readonly SatelliteSpec[], systems: readonly ExportSystem[], passes: Passes | null = null,
    day: Day | null = null): void {
    this.book = book;
    this.sats = [...sats];
    this.passes = passes;
    this.day = day;
    this.index = new Map(this.sats.map((s, i) => [s, i]));
    this.counted = new Map();
    this.rules = new Map();
    const names = new Map<string, string>();
    for (const s of this.sats) {
      const key = platformKey(s);
      const system = systemOfSatellite(s, systems);
      if (system !== null && !this.rules.has(key)) this.rules.set(key, system.useTime);
      for (const n of [s.name, s.id, ...(s.aliases ?? [])]) if (plain(n) && !names.has(plain(n))) names.set(plain(n), key);
    }
    this.otherUses = new Map();
    for (const o of this.others) {
      const key = names.get(plain(o.satellite));
      if (key === undefined) continue;
      if (!this.otherUses.has(key)) this.otherUses.set(key, []);
      this.otherUses.get(key)!.push(useOfOther(o));
    }
  }

  // ---- 使用 ----------------------------------------------------------------------------------

  private setupMs(i: number): number {
    const rule = this.rules.get(platformKey(this.sats[i]));
    return rule !== undefined ? rule.setup * 1000 : 0;
  }

  useOf(shot: Shot): Use {
    return { start: shot.start - this.setupMs(shot.sat), end: shot.end, ascending: shot.ascending, time: shot.middle, shot };
  }

  /** 衛星の周期の半分（ms）: 軌道の、なければ撮像の。 */
  half(i: number, shot: Shot | null = null): number {
    const orbit = this.passes?.orbits.get(i);
    const k = orbit ? kozaiOf(this.sats[i]?.tle2) : null;
    if (k !== null && k.motion > 0) return (Math.PI / k.motion) * 60000;
    if (shot !== null) return (Math.PI / shot.rate) * 1000;
    return 45 * 60000.0;
  }

  /** 衛星（モードすべて）の使用: その日の撮像（leave を除く）、add、ほかの日の。 */
  uses(i: number, leave: Shot | null = null, add: readonly Use[] = []): Use[] {
    const mine = this.book !== null ? this.book.ofPlatform(i).filter((s) => s !== leave).map((s) => this.useOf(s)) : [];
    return [...mine, ...add, ...(this.otherUses.get(platformKey(this.sats[i])) ?? [])];
  }

  /** 使い始めがその日のパスの秒。 */
  private daySeconds(uses: readonly Use[], half: number): number {
    return passesOf(uses, half)
      .filter((g) => this.day === null || jstDay(Math.min(...g.map((u) => u.start))) === this.day)
      .reduce((a, g) => a + seconds(g), 0);
  }

  private newUses(p: Placement): Use[] {
    if (p.into !== null) {
      const s = p.into;
      const moved = new Shot(s.sat, s.time, s.frame, s.radius, s.ascending, { window: p.window!, along: p.along! });
      return [this.useOf(moved)];
    }
    return p.shots.map((s) => this.useOf(s));
  }

  // ---- 割り当て ---------------------------------------------------------------------------------

  /** 置き場所が衛星をシステムの 1 パス・1 日の秒より長く使う（置かないときより長い）なら (USE_PASS か USE_DAY, 何が超えるか)。 */
  check(system: ExportSystem, sat: SatelliteSpec, p: Placement): [string, string] | null {
    const rule = system.useTime;
    const i = this.index.get(sat);
    if (!limited(rule) || i === undefined || this.book === null || !(p.shots.length || p.into !== null)) return null;
    const added = this.newUses(p);
    const after = this.uses(i, p.into, added);
    const half = this.half(i, added[0].shot);
    if (rule.perPass !== null) {
      for (const g of passesOf(after, half)) {
        if (!g.some((u) => added.includes(u))) continue;
        const rest = g.filter((u) => !added.includes(u));
        if (p.into !== null) rest.push(this.useOf(p.into));
        const now = seconds(g);
        const was = seconds(rest);
        if (now > rule.perPass + EPS && now > was + EPS) {
          return [USE_PASS, `1 パス ${secondsText(rule.perPass)} 秒まで・このパスで ${secondsText(now)} 秒`];
        }
      }
    }
    if (rule.perDay !== null) {
      const extra = (this.counted.get(platformKey(sat)) ?? []).reduce((a, b) => a + b, 0);
      const now = this.daySeconds(after, half) + extra;
      const was = this.daySeconds(this.uses(i), half) + extra;
      if (now > rule.perDay + EPS && now > was + EPS) {
        return [USE_DAY, `1 日 ${secondsText(rule.perDay)} 秒まで・この日 ${secondsText(now)} 秒`];
      }
    }
    return null;
  }

  /** まだ置いていない新しい撮像（1 回より大きい範囲の撮像を足していくとき）の check。 */
  checkShots(system: ExportSystem, sat: SatelliteSpec, shots: readonly Shot[]): [string, string] | null {
    if (!shots.length) return null;
    return this.check(system, sat, new Placement({ shots: [...shots] }));
  }

  /** 置き場所が衛星のパスに足す秒（パスの使用の中の撮像は 0）。上限がなければ 0。 */
  growth(system: ExportSystem, sat: SatelliteSpec, p: Placement): number {
    const i = this.index.get(sat);
    if (!limited(system.useTime) || i === undefined || this.book === null || !(p.shots.length || p.into !== null)) return 0;
    const added = this.newUses(p);
    const half = this.half(i, added[0].shot);
    const after = passesOf(this.uses(i, p.into, added), half).reduce((a, g) => a + seconds(g), 0);
    const before = passesOf(this.uses(i), half).reduce((a, g) => a + seconds(g), 0);
    return Math.max(0, after - before);
  }

  /** 数え方の 1 行の使用（秒）: 準備秒とシーンの長さ ÷ GROUND_SPEED。 */
  countedSeconds(system: ExportSystem, sat: SatelliteSpec, scenes: number): number {
    return system.useTime.setup + (Math.max(0, scenes) * Math.max(0, sat.length)) / GROUND_SPEED;
  }

  /** 数え方の 1 行（それだけで 1 パス）が上限を超えるか: (USE_PASS か USE_DAY, 何が超えるか)。 */
  checkCounted(system: ExportSystem, sat: SatelliteSpec | null, scenes: number): [string, string] | null {
    const rule = system.useTime;
    if (!limited(rule) || sat === null) return null;
    const now = this.countedSeconds(system, sat, scenes);
    if (rule.perPass !== null && now > rule.perPass + EPS) {
      return [USE_PASS, `1 パス ${secondsText(rule.perPass)} 秒まで・この行で ${secondsText(now)} 秒`];
    }
    if (rule.perDay !== null) {
      const i = this.index.get(sat);
      let day = (this.counted.get(platformKey(sat)) ?? []).reduce((a, b) => a + b, 0);
      if (this.book !== null && i !== undefined) day += this.daySeconds(this.uses(i), this.half(i));
      if (day + now > rule.perDay + EPS) {
        return [USE_DAY, `1 日 ${secondsText(rule.perDay)} 秒まで・この日 ${secondsText(day + now)} 秒`];
      }
    }
    return null;
  }

  takeCounted(system: ExportSystem, sat: SatelliteSpec | null, scenes: number): void {
    if (sat !== null && limited(system.useTime)) {
      const key = platformKey(sat);
      if (!this.counted.has(key)) this.counted.set(key, []);
      this.counted.get(key)!.push(this.countedSeconds(system, sat, scenes));
    }
  }

  /** その日の撮像の使用（シミュレーションの次の日へ）。数え方だけなら []。 */
  own(): OtherUse[] {
    if (this.book === null) return [];
    return this.book.shots.map((s) => {
      const u = this.useOf(s);
      return { satellite: this.sats[s.sat].name, start: u.start, end: u.end, ascending: s.ascending, passId: "" };
    });
  }

  /** 「使用時間の上限を超える（ICEYE-X27 1 パス 300 秒まで・このパスで 320 秒・手動で採用）」。 */
  static warning(sat: SatelliteSpec, over: [string, string]): string {
    return `${USE_OVER}${sat.name} ${over[1]}・手動で採用）`;
  }

  // ---- その日の使用 ------------------------------------------------------------------------------

  /** その日のパスの番号（最初の撮像の passId）。 */
  passLabel(i: number, uses: readonly Use[]): string {
    let first = uses[0];
    for (const u of uses) if (u.time < first.time) first = u;
    return passId(this.passes?.orbits.get(i), this.sats[i], first.time, first.ascending);
  }

  /** 撮像のパスの番号（真ん中の passId）。 */
  passOf(shot: Shot): string {
    return passId(this.passes?.orbits.get(shot.sat), this.sats[shot.sat], shot.middle, shot.ascending);
  }

  /** 行の使用（計算のツールチップ）: 「使用 10:02:01〜10:02:34（33 秒・パス 45123昇 で計 120 秒）」。 */
  shotText(shots: readonly Shot[]): string {
    if (!shots.length || this.book === null) return "";
    const uses = shots.map((s) => this.useOf(s));
    const start = Math.min(...uses.map((u) => u.start));
    const end = Math.max(...uses.map((u) => u.end));
    let text = `使用 ${clockText(start)}〜${clockText(end)}（${secondsText((end - start) / 1000)} 秒`;
    const i = shots[0].sat;
    if (i >= 0 && i < this.sats.length) {
      for (const g of passesOf(this.uses(i), this.half(i, shots[0]))) {
        if (g.some((u) => u.shot === shots[0])) {
          const label = this.passLabel(i, g);
          text += label ? `・パス ${label} で計 ${secondsText(seconds(g))} 秒` : `・このパスで計 ${secondsText(seconds(g))} 秒`;
        }
      }
    }
    return text + "）";
  }

  /**
   * 使用時間の上限のある衛星ごとに: 「ICEYE-X27: 1 パス 300 秒まで（いちばん長いパス 45123昇 280 秒）・1 日 1,200 秒のうち 760 秒
   * （残り 440 秒）」と、残り少ないか（LOW_SHARE）。
   */
  texts(): [string, boolean][] {
    const out: [string, boolean][] = [];
    const seen = new Set<string>();
    this.sats.forEach((sat, i) => {
      const key = platformKey(sat);
      const rule = this.rules.get(key);
      if (seen.has(key) || rule === undefined || !limited(rule)) return;
      seen.add(key);
      const half = this.half(i);
      const groups = passesOf(this.uses(i), half).filter((g) => g.some((u) => u.shot !== null)
        && (this.day === null || jstDay(Math.min(...g.map((u) => u.start))) === this.day));
      const counted = this.counted.get(key) ?? [];
      if (!groups.length && !counted.length) return;
      const parts: string[] = [];
      let low = false;
      if (rule.perPass !== null) {
        let longest: Use[] | null = null;
        for (const g of groups) if (longest === null || seconds(g) > seconds(longest)) longest = g;
        const most = Math.max(0, ...groups.map(seconds), ...counted);
        const label = longest !== null && seconds(longest) >= Math.max(0, ...counted) ? this.passLabel(i, longest) : "";
        const where = label ? `いちばん長いパス ${label} ` : "いちばん長いパス ";
        parts.push(`1 パス ${secondsText(rule.perPass)} 秒まで（${where}${secondsText(most)} 秒）`);
        low = low || most >= rule.perPass * (1 - LOW_SHARE);
      }
      if (rule.perDay !== null) {
        const used = groups.reduce((a, g) => a + seconds(g), 0) + counted.reduce((a, b) => a + b, 0);
        const left = rule.perDay - used;
        const tail = left >= 0 ? `残り ${secondsText(left)} 秒` : `${secondsText(-left)} 秒超過`;
        parts.push(`1 日 ${secondsText(rule.perDay)} 秒のうち ${secondsText(used)} 秒（${tail}）`);
        low = low || left <= rule.perDay * LOW_SHARE;
      }
      out.push([`${sat.name}: ${parts.join("・")}`, low]);
    });
    return out;
  }
}

