// 残りの撮像機会（MIKAGE の mikage/core/request/chances.py を移したもの。依頼フォームの言い方は除く。改修案 4）:
// 期間内1回の依頼が、計画する日のあとに何回撮れるか。これからの日（lookAheadDays、7）の衛星のパスと、その時刻の予報から。
// 機会は、依頼を撮れる衛星（モードすべてで 1 つ）のパス 1 回（期間と条件の中、軌道で割り当てる衛星の）。光学のパスで依頼の
// 「実施しない雲量」以上のものは機会でない（予報の先のパスは機会）。
// 残りわずか: その日にパスがあり、期限が見る日の中で、あとの機会が SCARCE 以下（「今日を逃すと残り 1 回」）。期限間近と同じに扱う。
// 後に晴れる: その日が曇り（いちばん雲の少ないパスで YIELD_FROM % 以上）で、見る日の中に YIELD_TENTHS 段以上晴れるパスがあり、
// 機会が YIELD_CHANCES 以上残る（か期限が見る日より後）光学の依頼。優先度の段の最後に回す。
// 衛星の軌道が分からない依頼（TLE なし、orbit: false）は機会を数えない（期限は日で数える）。DOM なし。
import type { Opportunity } from "../orbit/access";
import type { CloudSeries } from "../orbit/weather";
// daily.ts とは互いに読む（関数の中でだけ使う）
import { carriesOver, mixedKinds, opticalNoGo, wantsWeather } from "./daily";
import { type ImagingRequest, occursOn } from "./model";
import type { Passes } from "./passes";
import { type SatelliteSpec, platformKey } from "./plan";
import { type Day, addDays, dayBounds, dayParts, jstDay, pyRound } from "./py";
import { type Clouds, cloudStep, cloudWhen } from "./weather";

/** 先を見る日数（requestStores[].lookAheadDays）の既定と最大。 */
export const LOOK_AHEAD_DAYS = 7;
export const MOST_DAYS = 16;
/** 日のあとの機会がこれ以下（期限が見る日の中）なら、その日が機会。 */
export const SCARCE = 1;
/** 光学の依頼がもっと晴れる後のパスに譲る、その日の雲量（%）。 */
export const YIELD_FROM = 30;
/** 譲るには、後のパスが何段（10 % ずつ）晴れているか。 */
export const YIELD_TENTHS = 3;
/** 譲るのに残っている機会（期限が見る日より後でなければ）。 */
export const YIELD_CHANCES = 2;

/** 計画する日とそのあとの機会。 */
export interface Chances {
  today: number;
  left: number;
  until: string;
  whole: boolean;
  /** いちばん晴れる後のパスの (日, 雲量)。YIELD_TENTHS 段より晴れていなければ null。 */
  clearer: [string, number] | null;
}

export const scarceOf = (c: Chances): boolean => c.whole && c.today > 0 && c.left <= SCARCE;

/** その日が cloud の光学の依頼が、後の晴れるパスに譲るか。 */
export const yields = (c: Chances, cloud: number | null): boolean =>
  c.clearer !== null && cloud !== null && cloud >= YIELD_FROM && (c.left >= YIELD_CHANCES || !c.whole);

const short = (d: string) => {
  const [, m, day] = dayParts(d);
  return `${m}/${day}`;
};

/** 「残りの撮像機会 1 回（11/14 まで）」。 */
export const scarceText = (c: Chances): string => `残りの撮像機会 ${c.left} 回（${short(c.until)} まで）`;

/** 「11/14 のほうが晴れる見込み（雲 10%）」。 */
export const clearerText = (c: Chances): string => `${short(c.clearer![0])} のほうが晴れる見込み（雲 ${pyRound(c.clearer![1])}%）`;

/** requestStores[].lookAheadDays: 0〜MOST_DAYS（数でなければ LOOK_AHEAD_DAYS）。 */
export function lookAheadDays(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return LOOK_AHEAD_DAYS;
  return Math.trunc(Math.max(0, Math.min(MOST_DAYS, Math.floor(value + 0.5))));
}

/** 機会を見る依頼: 期間内1回・有効・その日（か持ち越し: missed は未撮像の依頼）・その日より後に終わる。 */
export function wanted(requests: readonly ImagingRequest[], day: Day, missed: Iterable<string> = []): ImagingRequest[] {
  const [, last] = dayBounds(day);
  const miss = new Set(missed);
  return requests.filter((r) => r.achieve === "期間内1回" && r.status === "有効" && Number.isFinite(r.end) && r.end > last
    && (occursOn(r, day) || (miss.has(r.id) && carriesOver(r, day))));
}

/** 計画する日の終わりから、見る最後の日の終わりまで（ms）。 */
export const aheadSpan = (day: Day, days: number): [number, number] => [dayBounds(day)[1], dayBounds(addDays(day, Math.max(0, days)))[1]];

/** 衛星（モードすべて）と分ごとに 1 つと数えたパス。 */
export function distinct(ops: readonly Opportunity[], sats: readonly SatelliteSpec[]): number {
  return new Set(ops.map((o) => `${platformKey(sats[o.satellite])}\n${pyRound(o.time / 60000)}`)).size;
}

export interface ChancesOptions {
  /** 雲の予報（場所ごと）。 */
  forecasts?: ReadonlyMap<string, CloudSeries> | null;
  /** 軌道で割り当てる衛星（workflow.orbiting。null はすべて）。 */
  used?: ReadonlySet<number> | null;
  /** その日の依頼ごとの雲量（workflow.cloudsOf）。 */
  clouds?: Clouds | null;
  /** 見る日数。 */
  days?: number;
}

/**
 * 依頼 → Chances（requests のうち、衛星の軌道が分かるもの）。today はその日のパス、ahead はそのあとの（aheadSpan の findPasses。
 * 同じ Passes でよい）。
 */
export function chancesOf(requests: readonly ImagingRequest[], day: Day, today: Passes | null, ahead: Passes | null,
  sats: readonly SatelliteSpec[], o: ChancesOptions = {}): Map<string, Chances> {
  const out = new Map<string, Chances>();
  const days = o.days ?? LOOK_AHEAD_DAYS;
  if (today === null || ahead === null || days <= 0) return out;
  const [, dayEnd] = dayBounds(day);
  const lastDay = addDays(day, days);
  const [, horizon] = dayBounds(lastDay);
  const forecasts = o.forecasts ?? new Map<string, CloudSeries>();
  const used = o.used ?? null;
  for (const req of requests) {
    if (!today.targets.has(req.id) && !ahead.targets.has(req.id)) continue;
    const mine = today.of(req, day).filter((x) => used === null || used.has(x.satellite));
    const deadline = jstDay(req.end);
    const whole = deadline <= lastDay;
    const end = Math.min(req.end, horizon);
    const later = (ahead.ops.get(req.id) ?? []).filter((x) => dayEnd < x.time && x.time <= end && (used === null || used.has(x.satellite)));
    const weather = wantsWeather(req, sats);
    const mixed = mixedKinds(req, sats);
    const noGo = weather ? req.cloudNoGo : mixed ? opticalNoGo(req) : null;
    const good: Opportunity[] = [];
    let clearest: [string, number] | null = null;
    for (const x of later) {
      const optical = !sats[x.satellite].sar;
      const cloud = optical && (weather || mixed) && forecasts.size ? cloudWhen(req, forecasts, x.time) : null;
      if (cloud !== null && noGo !== null && cloud >= noGo) continue;
      good.push(x);
      if (weather && cloud !== null && (clearest === null || cloud < clearest[1])) clearest = [jstDay(x.time), cloud];
    }
    let clearer: [string, number] | null = null;
    const now = o.clouds?.values.get(req.id) ?? null;
    if (weather && clearest !== null && now !== null && cloudStep(now) - cloudStep(clearest[1]) >= YIELD_TENTHS) clearer = clearest;
    out.set(req.id, { today: distinct(mine, sats), left: distinct(good, sats), until: deadline < lastDay ? deadline : lastDay, whole, clearer });
  }
  return out;
}
