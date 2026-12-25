// 入手時間（MIKAGE の mikage/core/plan/delivery.py を移したもの。決まりは同じ）: 撮った画像が画像カタログに登録される時刻。
// 撮像のあと、使える地上局の上に最低仰角より高く、受信にかかる間とどまる最初の回（24 時間以内）で受信し、工程を順に通る。
// 稼働時間の外に着いた工程は次に開く時刻まで待ち、始めた工程は終わりまで続ける。地上局がいくつかあれば、標準の時間で
// いちばん早く登録される局。「長め」は同じ回から、工程を長めの分で。TLE のない衛星は、登録された撮像から受信までの分
// （なければ受信から先だけ。Delivery.waited が false）。
// 地上局ごとの見込みをすべて返し（deliverEach）、選ぶのは best: 画面で地上局を外しても、通過を探し直さない。
// DOM なし（単体テストと Worker が読む）。Worker から返すので、クラスではなくただの値。
import { timeText } from "../core/zone";
import type { Opportunity } from "./access";
import { Orbit, RAD, dot, ecefOf, norm, sub, upOf } from "./earth";
import type { SatelliteSpec } from "./satellites";
import { type DownlinkNetwork, type GroundStation, type ProcessStep, type StationLink, linksOf, stepsOf } from "./stations";

export const MINUTE = 60_000;
/** 日本時間の UTC との差（ms）。工程の稼働時間は日本時間。 */
const JST = 9 * 3600_000;
/** 撮像のあと受信を探す長さ（ms）。 */
const WINDOW = 86_400_000;
/** 探す間隔（ms）。これより短い通過は見落とすことがある。 */
const STEP = 20_000;
/** 離心率がこれより大きい衛星は、いつも STEP ごとに見る（近づく速さが簡単に押さえられない）。 */
const ROUND = 0.05;

// ---- 地上局の上の通過 --------------------------------------------------------------------------------

/** 1 機の、1 つの地上局の上の通過（聞かれた分だけ、時刻の順に探す）。 */
class Track {
  private readonly site: number[];
  private readonly up: number[];
  private readonly low: number;
  private passes: [number, number][] = [];
  private firstMs = Number.NaN;
  private lastMs = Number.NaN;

  /** rate: 地球の中心から見て衛星が地面の上を動く最も速い角度（rad/ms。0 は押さえられない）。 */
  constructor(private readonly orbit: Orbit, station: GroundStation, private readonly rate: number) {
    this.site = ecefOf([station.lon, station.lat]);
    this.up = upOf([station.lon, station.lat]);
    this.low = station.minElevation * RAD;
  }

  /** ある時刻に十分高いか、少なくともいつまで（ms）そのままか。 */
  private look(ms: number): [boolean, number] {
    const state = this.orbit.state(ms);
    if (!state) return [false, STEP];
    const d = sub(state.r, this.site);
    const inside = dot(d, this.up) / norm(d) >= Math.sin(this.low);
    if (!this.rate) return [inside, STEP];
    const r = norm(state.r);
    const site = norm(this.site);
    const apart = Math.acos(Math.max(-1, Math.min(1, dot(state.r, this.site) / (r * site))));
    const reach = Math.acos(Math.min(1, (site * Math.cos(this.low)) / r)) - this.low;
    // 0.5°: 鉛直は地球の中心を向かず、軌道も真円ではない
    return [inside, Math.max(STEP, (Math.abs(apart - reach) - 0.5 * RAD) / this.rate)];
  }

  /** a（inside でない）と b（inside）の間で変わる時刻（1 秒まで）。 */
  private edge(a: number, b: number, inside: boolean): number {
    while (b - a > 1000) {
      const m = (a + b) / 2;
      if (this.look(m)[0] === inside) b = m;
      else a = m;
    }
    return b;
  }

  /** limit までに始まる通過をもう 1 つ探す（なければ false）。 */
  private next(limit: number): boolean {
    let t = this.lastMs;
    let before = t;
    let [inside, dt] = this.look(t);
    while (!inside) {
      if (t > limit) {
        this.lastMs = t;
        return false;
      }
      before = t;
      t += dt;
      [inside, dt] = this.look(t);
    }
    const start = t === this.lastMs ? t : this.edge(before, t, true);
    // 地上局の上にとどまる衛星: 通過は 1 日で切る
    while (inside && t < start + WINDOW) {
      before = t;
      t += dt;
      [inside, dt] = this.look(t);
    }
    this.lastMs = inside ? t : this.edge(before, t, false);
    this.passes.push([start, this.lastMs]);
    return true;
  }

  /** after から先、WINDOW のうちに、need ms の受信を始められる最初の時刻（なければ null）。 */
  first(after: number, need: number): number | null {
    if (!(this.firstMs <= after && after <= this.lastMs)) {
      this.passes = [];
      this.firstMs = this.lastMs = after;
    }
    const limit = after + WINDOW;
    let k = 0;
    for (;;) {
      for (; k < this.passes.length; k++) {
        const [start, end] = this.passes[k];
        const begin = Math.max(start, after);
        if (begin > limit) return null;
        if (end - begin >= Math.max(need, 1)) return begin;
      }
      if (this.lastMs > limit || !this.next(limit)) return null;
    }
  }
}

/** 1 機の、聞かれた地上局の上の通過。 */
export class Contacts {
  private readonly orbit: Orbit;
  private readonly rate: number;
  private readonly tracks = new Map<string, Track>();

  constructor(tle1: string, tle2: string) {
    this.orbit = new Orbit(tle1, tle2);
    const { ecco: e, no } = this.orbit.satrec;
    // 近地点での角速度に地球の自転を足し、摂動の分を 1 割
    this.rate = e < ROUND ? (((no * (1 + e) ** 2) / (1 - e * e) ** 1.5 + (2 * Math.PI) / 1436) * 1.1) / MINUTE : 0;
  }

  /** after から先、地上局で minutes 分の受信を始められる最初の時刻（24 時間のうちになければ null）。 */
  first(station: GroundStation, after: number, minutes: number): number | null {
    let track = this.tracks.get(station.id);
    if (!track) this.tracks.set(station.id, (track = new Track(this.orbit, station, this.rate)));
    return track.first(after, minutes * MINUTE);
  }
}

// ---- 工程 ------------------------------------------------------------------------------------------

/** ms から先で、工程の稼働時間に入る最初の時刻（稼働中・いつでも動く工程は ms のまま）。 */
export function nextOpen(ms: number, step: ProcessStep): number {
  if (!step.hours && !step.weekdays) return ms;
  const [first, last] = step.hours ?? [0, 1440];
  const day = Math.floor((ms + JST) / 86_400_000) * 86_400_000 - JST;
  // 前の日から: 日をまたぐ稼働時間は、始まる日のもの
  for (let k = -1; k < 9; k++) {
    const d = day + k * 86_400_000;
    const week = new Date(d + JST).getUTCDay();
    if (step.weekdays && (week === 0 || week === 6)) continue;
    const start = d + first * MINUTE;
    const end = d + (last > first ? last : last + 1440) * MINUTE;
    if (ms < end) return Math.max(ms, start);
  }
  return ms;
}

/** 画像の通る工程 1 つ: 着いた時刻、始め（稼働時間を待てば遅れる）、終わり。 */
export interface Leg {
  step: ProcessStep;
  ready: number;
  start: number;
  end: number;
}

/** ready から工程を順に（標準か長めの分で）。 */
export function runSteps(ready: number, steps: readonly ProcessStep[], long = false): Leg[] {
  let at = ready;
  return steps.map((step) => {
    const start = nextOpen(at, step);
    const leg = { step, ready: at, start, end: start + (long ? step.long : step.typical) * MINUTE };
    at = leg.end;
    return leg;
  });
}

// ---- 撮像から登録まで ---------------------------------------------------------------------------------

/** 撮像から登録まで（標準か長めの分で）。 */
export interface Way {
  /** 受信の始めと終わり。 */
  contact: number;
  received: number;
  legs: Leg[];
  registered: number;
}

/** ある時刻に撮った画像の、1 つの地上局を通る見込み。 */
export interface Delivery {
  imaged: number;
  station: GroundStation;
  usual: Way;
  long: Way;
  /** 撮像から受信までの時間が分かるか。false: 受信から先だけ（imaged は受信の始め）。 */
  waited: boolean;
}

/** 衛星が使える地上局と、そこからの工程。 */
export interface Route {
  station: GroundStation;
  link: StationLink;
  steps: ProcessStep[];
}

/** 衛星の使える地上局と工程（[] は下ろせる地上局なし）。 */
export const routesOf = (network: DownlinkNetwork, sat: Pick<SatelliteSpec, "satId" | "kindName">, system: string): Route[] =>
  linksOf(network, sat.satId ?? "", system).map(([station, link]) => ({ station, link, steps: stepsOf(network, sat.satId ?? "", system, station.id, sat.kindName) }));

function way(contact: number, route: Route, long: boolean): Way {
  const received = contact + route.link.receive * MINUTE;
  const legs = runSteps(received, route.steps, long);
  return { contact, received, legs, registered: legs.length ? legs[legs.length - 1].end : received };
}

/** imaged に撮った画像の、受信できる地上局ごとの見込み。contacts: 衛星の通過（TLE のない衛星は null）。 */
export function deliverEach(imaged: number, routes: readonly Route[], contacts: Contacts | null): Delivery[] {
  const out: Delivery[] = [];
  const known = contacts !== null || routes.some((r) => r.link.wait !== null);
  for (const route of routes) {
    let begin = imaged;
    let late = imaged;
    if (contacts) {
      const at = contacts.first(route.station, imaged, route.link.receive);
      if (at === null) continue;
      begin = late = at;
    } else if (known) {
      if (route.link.wait === null) continue;
      begin = imaged + route.link.wait * MINUTE;
      late = imaged + (route.link.waitLong || route.link.wait) * MINUTE;
    }
    out.push({ imaged, station: route.station, usual: way(begin, route, false), long: way(late, route, true), waited: known });
  }
  return out;
}

/** 標準の時間でいちばん早く登録される見込み（使わない地上局は without の ID。なければ null）。 */
export function best(each: readonly Delivery[] | null | undefined, without?: ReadonlySet<string>): Delivery | null {
  let found: Delivery | null = null;
  const earlier = (a: Delivery, b: Delivery) => a.usual.registered - b.usual.registered || a.usual.contact - b.usual.contact || (a.station.id < b.station.id ? -1 : 1);
  for (const d of each ?? []) if (!without?.has(d.station.id) && (!found || earlier(d, found) < 0)) found = d;
  return found;
}

/**
 * 撮像の機会それぞれに、地上局ごとの見込みを付ける（Opportunity.deliveries）。下ろせる地上局のない衛星の機会には付けない
 * （[] は 24 時間以内に受信できる回なし）。systems: 衛星ごとの発注のシステム（sats と同じ並び）。
 */
export function addDeliveries(ops: readonly Opportunity[], sats: readonly SatelliteSpec[], systems: readonly string[], network: DownlinkNetwork,
  progress: (done: number) => void = () => {}): void {
  const routes = sats.map((s, i) => routesOf(network, s, systems[i] ?? ""));
  // 同じ衛星のモードは通過を分け合う
  const contacts = new Map<string, Contacts>();
  const ordered = [...ops].sort((a, b) => a.time - b.time);
  ordered.forEach((op, n) => {
    if (n % 50 === 0) progress(n / ordered.length);
    if (!routes[op.satellite].length) return;
    const { tle1, tle2 } = sats[op.satellite];
    const key = `${tle1}\n${tle2}`;
    if (!contacts.has(key)) contacts.set(key, new Contacts(tle1, tle2));
    op.deliveries = deliverEach(op.time, routes[op.satellite], contacts.get(key)!);
  });
}

// ---- 言葉 ------------------------------------------------------------------------------------------

/** 「45 分」「3 時間 20 分」「1 日 2 時間」。 */
export function spanText(ms: number): string {
  const minutes = Math.floor(ms / MINUTE + 0.5);
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  if (days) return hours ? `${days} 日 ${hours} 時間` : `${days} 日`;
  if (hours) return rest ? `${hours} 時間 ${rest} 分` : `${hours} 時間`;
  return `${rest} 分`;
}

/** 撮像から登録までの行（「受信: 北海道局 2026-12-26 10:23（6 分）」「検疫: …（40 分、稼働時間まで 9 時間待ち）」…「登録: …」）。 */
export function wayLines(d: Delivery, long = false): string[] {
  const w = long ? d.long : d.usual;
  const took = spanText(w.received - w.contact);
  const out = [d.waited ? `受信: ${d.station.name} ${timeText(w.contact)}（${took}）` : `受信: ${d.station.name}（${took}）`];
  for (const leg of w.legs) {
    const wait = leg.start - leg.ready;
    out.push(`${leg.step.name}:${d.waited ? ` ${timeText(leg.start)}` : ""}（${spanText(leg.end - leg.start)}${wait >= MINUTE ? `、稼働時間まで ${spanText(wait)}待ち` : ""}）`);
  }
  const total = spanText(w.registered - (d.waited ? d.imaged : w.contact));
  out.push(d.waited ? `登録: ${timeText(w.registered)}（撮像から ${total}）` : `登録: 受信から ${total}`);
  return out;
}

/** 見込みの説明（標準と長め。一覧にマウスを重ねたとき）。 */
export const wayTip = (d: Delivery): string => ["標準", ...wayLines(d), "", "長め", ...wayLines(d, true)].join("\n");
