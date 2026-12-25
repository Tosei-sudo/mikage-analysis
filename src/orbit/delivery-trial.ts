// 「入手時間の試算」の計算（MIKAGE の mikage/core/plan/delivery_trial.py を移したもの。決まりは同じ）: 衛星ごとの流れ
// （使える地上局・受信・工程・登録）と、期間の撮像 1 回ごとの時刻。地上局を外して試せる（表には書かない）。
// 時刻そのものは delivery.ts。DOM なし（単体テストが読む）。
import { clockText, dayText, partsOf, msAt, timeText } from "../core/zone";
import type { Opportunity, PlanTarget } from "./access";
import { type Delivery, MINUTE, type Route, best, deliverEach, routesOf, spanText } from "./delivery";
import { jsRound } from "./earth";
import { type SatelliteSpec, platformKey } from "./satellites";
import type { DownlinkNetwork, ProcessStep } from "./stations";

/** 1 機の 1 つの対象の機会がこれより近ければ同じ回（モードごとに見つかる）。 */
const SAME_PASS = 10 * MINUTE;

/** 1 機の流れ: 使える地上局と、そこから登録までの工程。 */
export interface Flow {
  /** ほかと見分けるもの（衛星と種別: 光学と IR を積む衛星は、種別で通る工程が違いうる）。 */
  key: string;
  name: string;
  kind: string;
  /** 発注のシステム（"" はなし）。 */
  system: string;
  /** TLE なし（通過を計算できない）。 */
  orbitless: boolean;
  routes: Route[];
}

const ownOf = (s: SatelliteSpec): string => s.satId || platformKey(s);
/** 衛星の流れの鍵（Flow.key）。 */
export const flowKey = (s: SatelliteSpec): string => `${ownOf(s)}\n${s.kindName}`;

/** 衛星（モードごと）→ 流れ（同じ種別のモードは 1 つに）と、衛星ごとの流れの番号。 */
export function flowsOf(sats: readonly SatelliteSpec[], systems: readonly string[], network: DownlinkNetwork): { flows: Flow[]; of: number[] } {
  const kinds = new Map<string, Set<string>>();
  for (const s of sats) kinds.set(ownOf(s), (kinds.get(ownOf(s)) ?? new Set()).add(s.kindName));
  const flows: Flow[] = [];
  const places = new Map<string, number>();
  const of = sats.map((s, i) => {
    const key = flowKey(s);
    if (!places.has(key)) {
      places.set(key, flows.length);
      const system = systems[i] ?? "";
      flows.push({
        key, name: kinds.get(ownOf(s))!.size > 1 ? `${s.name}（${s.kindName}）` : s.name, kind: s.kindName, system, orbitless: !s.tle1,
        routes: routesOf(network, s, system),
      });
    }
    return places.get(key)!;
  });
  return { flows, of };
}

/** 流れの地上局を、通る工程が同じものどうしに分ける（ふつうは 1 つ）。 */
export function linesOf(flow: Flow): { steps: ProcessStep[]; routes: Route[] }[] {
  const out = new Map<string, { steps: ProcessStep[]; routes: Route[] }>();
  for (const route of flow.routes) {
    const key = JSON.stringify(route.steps);
    if (!out.has(key)) out.set(key, { steps: route.steps, routes: [] });
    out.get(key)!.routes.push(route);
  }
  return [...out.values()];
}

/** 撮った 1 回と、登録までの見込み。 */
export interface Shot {
  /** 流れの番号。 */
  flow: number;
  imaged: number;
  /** 対象の名前（TLE のない衛星は ""）。 */
  target: string;
  /** 撮像の機会の番号（TLE のない衛星は null: 撮像の時刻は画面で決めた仮のもの）。 */
  op: number | null;
  /** 地上局ごとの見込み。 */
  each: Delivery[];
  /** 使う地上局のうち、いちばん早く登録される見込み（null は 24 時間以内に受信できる回なし）。 */
  delivery: Delivery | null;
}

/** 撮像の機会 → 1 回ずつ（同じ回のモード違いは 1 つに。早い順）。of: 衛星ごとの流れの番号。 */
export function shotsOf(ops: readonly Opportunity[], targets: readonly PlanTarget[], of: readonly number[]): Shot[] {
  const last = new Map<string, number>();
  const out: Shot[] = [];
  for (const [op, i] of ops.map((x, k) => [x, k] as const).sort((a, b) => a[0].time - b[0].time)) {
    const key = `${of[op.satellite]}\n${op.target}`;
    if (op.time - (last.get(key) ?? Number.NEGATIVE_INFINITY) < SAME_PASS) continue;
    last.set(key, op.time);
    out.push({ flow: of[op.satellite], imaged: op.time, target: targets[op.target]?.label ?? "", op: i, each: op.deliveries ?? [], delivery: null });
  }
  return out;
}

/** 地上局のある TLE のない衛星を、それぞれ imaged に撮ったもの。 */
export const assumedShots = (flows: readonly Flow[], imaged: number): Shot[] => flows.flatMap((f, i) => (f.orbitless && f.routes.length
  ? [{ flow: i, imaged, target: "", op: null, each: deliverEach(imaged, f.routes, null), delivery: null }] : []));

/** start から先で、選んだ時刻（画面の時刻）の hh:mm になる最初の時刻。 */
export function firstAt(start: number, minutes: number): number {
  const p = partsOf(start);
  const at = msAt(p.year, p.month, p.day, 0, minutes);
  return at >= start - MINUTE ? at : at + 86_400_000;
}

/** 外した地上局（Flow.key と地上局 ID の組）の印。 */
export const outKey = (flow: Flow, station: string): string => `${flow.key}\n${station}`;

/** 外した地上局を除いて、1 回ごとの見込みを決める。 */
export function deliverShots(shots: readonly Shot[], flows: readonly Flow[], without: ReadonlySet<string>): Shot[] {
  const outs = flows.map((f) => new Set(f.routes.map((r) => r.station.id).filter((id) => without.has(outKey(f, id)))));
  return shots.map((s) => ({ ...s, delivery: best(s.each, outs[s.flow]) }));
}

/** 撮像から（TLE がなく撮像からの時間も未登録なら受信の始めから）登録までの ms。 */
export const takenMs = (d: Delivery, long = false): number => (long ? d.long : d.usual).registered - d.imaged;

/** 衛星 1 機の期間の画像にかかる時間の言い方: ["撮像から登録まで（中央値）", "2 時間 36 分"]。 */
export function typicalText(shots: readonly Shot[], flow: number): [string, string] {
  const own = shots.filter((s) => s.flow === flow);
  const got = own.map((s) => s.delivery).filter((d): d is Delivery => d !== null);
  if (!got.length) return ["", own.length ? "24 時間以内に受信できる回なし" : "撮像機会なし"];
  const taken = got.map((d) => takenMs(d)).sort((a, b) => a - b);
  const k = taken.length >> 1;
  const middle = taken.length % 2 ? taken[k] : (taken[k - 1] + taken[k]) / 2;
  const head = got.every((d) => d.waited) ? "撮像から登録まで" : "受信から登録まで";
  return [got.length > 1 ? `${head}（中央値）` : head, spanText(middle)];
}

/** 帯の 1 区間の種類: 受信が始まるまで・受信・稼働時間を待つ・工程。 */
export type StretchKind = "wait" | "receive" | "off" | "step";
export interface Stretch { kind: StretchKind; step: string; start: number; end: number }

/** 標準の時間で、画像が順に通るもの（長さのないものは除く）。 */
export function stretchesOf(d: Delivery): Stretch[] {
  const w = d.usual;
  const out: Stretch[] = [{ kind: "wait", step: "", start: d.imaged, end: w.contact }, { kind: "receive", step: "", start: w.contact, end: w.received }];
  for (const leg of w.legs) out.push({ kind: "off", step: leg.step.name, start: leg.ready, end: leg.start }, { kind: "step", step: leg.step.name, start: leg.start, end: leg.end });
  return out.filter((s) => s.end > s.start);
}

/** 衛星の画像が通る工程の名前（1 つずつ、順番どおり）。 */
export function stepNames(flows: readonly Flow[]): string[] {
  const found = new Map<string, number>();
  for (const f of flows) for (const r of f.routes) for (const s of r.steps) found.set(s.name, Math.min(s.order, found.get(s.name) ?? s.order));
  return [...found.keys()].sort((a, b) => found.get(a)! - found.get(b)!);
}

/** 帯の目盛り（時間。0 から span ms まで、多くて 8 つほど）。 */
export function hourTicks(span: number, most = 8): number[] {
  const hours = span / 3600_000;
  const gap = [0.25, 0.5, 1, 2, 3, 6, 12, 24].find((g) => hours / g <= most) ?? 24 * (Math.floor(hours / 24 / most) + 1);
  return Array.from({ length: Math.floor(hours / gap) + 1 }, (_, i) => i * gap);
}

// ---- 言葉 ------------------------------------------------------------------------------------------

/** 分（小数は 1 桁まで）。 */
const tenth = (minutes: number): string => String(jsRound(minutes * 10) / 10);

/** 「40 分（長め 90 分）」。 */
export const minutesText = (step: ProcessStep): string => `${tenth(step.typical)} 分${step.long !== step.typical ? `（長め ${tenth(step.long)} 分）` : ""}`;

/** 受信にかかる分「5 分」（地上局で違えば「5〜6 分」）。 */
export function receiveText(routes: readonly Route[]): string {
  const all = routes.map((r) => r.link.receive);
  const [low, high] = [Math.min(...all), Math.max(...all)].map(tenth);
  return low === high ? `${low} 分` : `${low}〜${high} 分`;
}

/** TLE のない衛星の、撮像から受信までの分（未登録ならその旨）。 */
export function waitText({ link }: Route): string {
  if (link.wait === null) return "撮像から受信までの時間は未登録";
  return `撮像から ${tenth(link.wait)} 分${link.waitLong !== null && link.waitLong !== link.wait ? `（長め ${tenth(link.waitLong)} 分）` : ""}`;
}

/** 日時「12/29 20:18」（年は付けない）。 */
export const shortText = (ms: number): string => timeText(ms).slice(5).replace("-", "/");

/** base の日から見た時刻: その日は「17:21」、次の日は「翌 08:40」、それより先は「12/31 08:40」。 */
export function dayClock(ms: number, base: number): string {
  const days = Math.round((Date.parse(dayText(ms)) - Date.parse(dayText(base))) / 86_400_000);
  return days === 0 ? clockText(ms) : days === 1 ? `翌 ${clockText(ms)}` : shortText(ms);
}

/** 1 回の道のり（「12/29 20:18 SAR-Y1 撮像」「北海道局の上空 翌 05:03」…「登録 翌 08:40」）。 */
export function pathParts(shot: Shot, name: string): string[] {
  const d = shot.delivery;
  const first = `${shortText(shot.imaged)} ${name}`;
  if (!d) return [`${first} 撮像`, "24 時間以内に受信できる地上局なし"];
  const out = d.waited ? [`${first} 撮像`, `${d.station.name}${shot.op === null ? "" : "の上空"} ${dayClock(d.usual.contact, d.imaged)}`] : [`${first} ${d.station.name}で受信開始`];
  out.push(`受信の終わり ${dayClock(d.usual.received, d.imaged)}`);
  for (const leg of d.usual.legs) {
    if (leg.start - leg.ready >= MINUTE) out.push(`${leg.step.name}は稼働時間の ${dayClock(leg.start, d.imaged)} まで待つ`);
    out.push(`${leg.step.name} ${dayClock(leg.end, d.imaged)}`);
  }
  out.push(`登録 ${dayClock(d.usual.registered, d.imaged)}`);
  return out;
}
