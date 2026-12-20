// 上限シミュレーション（MIKAGE の mikage/core/request/simulate.py を移したもの。決まりは同じ）:
// 撮像計画ファイル出力のその日の仕事を、これからの日に台帳の写しで回す。システムの上限や使うシステムを変えて試す。何も書かない。
// 日ごとに本番の日と同じに割り当て（gather・allocate）、繰り上げ（未撮像・期限 2 日前）は勧めたとおり取る。日と日の間は、
// 出したものはすべて撮れたとして（繰り上げは戻し、期間内1回は完了）。期間内1回で最後の日まで出なければ期限切れ、それまでは持ち越し。
// 毎回でその日に出なければ欠測。年間撮像上限は日ごとに、前の日が出した分を残りから引く（出した = 撮れた）。
// 衛星の軌道（passes: runPasses で期間を 1 回）があれば日ごとにその日のパスへ。期間内1回で範囲の一部だけ出したものは、出した撮像の
// 外形を撮れたものとして残りを翌日以降へ（範囲の分担）。DOM なし。
import { type Candidate, BUSY, CLOUDY, GAP, NO_PASS, NO_SYSTEM, OFF_CLOCK, OVER, TAKEN, allocate, gather, systemsFor } from "./daily";
import { GOAL, type Covered, newCovered, subtracts } from "./covered";
import { type ImagingRequest, copyRequest, daysLeft, timesOf } from "./model";
import { type Passes, findPasses } from "./passes";
import { OUTAGE_REASONS, type SatelliteSpec, onDay } from "./plan";
import { type Day, addDays, dayBounds, jstDay } from "./py";
import { type HistoryRow, QUOTA, QuotaData, TEAM_QUOTA } from "./quota";
import { systemOfSatellite, whyNot } from "./route";
import type { ExportSystem } from "./systems";
import { type OtherUse, USE_DAY, USE_PASS, UseBook } from "./use-time";
import { type Clouds, noClouds } from "./weather";
import type { Chances } from "./chances";

/** 1 回で見る日数の最大。 */
export const MOST_DAYS = 60;

/** あるシステムで試すもの: 使うか、上限（null は上限なし）。 */
export interface SystemChange {
  enabled: boolean;
  count: number | null;
  scenes: number | null;
  /** 区分ごとの上限（{"定点": n, "臨時": n}。書かない区分は上限なし）。 */
  quota: Record<string, number | null>;
}

/** 設定のとおりの上限。 */
export const changeOf = (s: ExportSystem): SystemChange => ({
  enabled: true, count: s.limit.count ?? null, scenes: s.limit.scenes ?? null, quota: { ...s.quota },
});

/** 試すもの（システム名 → SystemChange）を入れたシステム。使わないものは除く。 */
export function changedSystems(systems: readonly ExportSystem[], changes: ReadonlyMap<string, SystemChange>): ExportSystem[] {
  const out: ExportSystem[] = [];
  for (const s of systems) {
    const ch = changes.get(s.system);
    if (ch === undefined) {
      out.push(s);
      continue;
    }
    if (!ch.enabled) continue;
    const limit: { count?: number; scenes?: number } = {};
    if (ch.count !== null) limit.count = Math.trunc(ch.count);
    if (ch.scenes !== null) limit.scenes = Math.trunc(ch.scenes);
    const quota: Record<string, number> = {};
    for (const [k, v] of Object.entries(ch.quota)) if (v !== null && v !== undefined) quota[k] = Math.trunc(v);
    out.push({ ...s, limit, quota });
  }
  return out;
}

/** 期間内1回で、最後の日まで一度も出なかった依頼。 */
export interface Expired {
  request: ImagingRequest;
  day: Day;
  /** 最後の日に見送った理由（枠超過・雲量…）。 */
  reason: string;
}

/** 1 日の結果。 */
export interface DayResult {
  day: Day;
  candidates: number;
  taken: number;
  over: number;
  spilled: number;
  cloud: number;
  noSystem: number;
  noPass: number;
  merged: number;
  raised: number;
  carried: number;
  lost: number;
  short: number;
  quota: number;
  useTime: number;
  outage: number;
  partial: number;
  expired: Expired[];
  /** システム名 → [件数, 枚数]。 */
  used: Map<string, [number, number]>;
  /** その日の候補（割り当てのあと。B3 撮れそうにない依頼が依頼ごとに読む）。 */
  cands: Candidate[];
}

export type Count = Exclude<keyof DayResult, "day" | "expired" | "used" | "cands">;

/** これからの日の 1 回のシミュレーション。 */
export class Simulation {
  days: DayResult[] = [];
  constructor(readonly start: Day, readonly systems: ExportSystem[]) {}
  /** ある数の日の合計（expired は依頼の数）。 */
  total(name: Count | "expired"): number {
    if (name === "expired") return this.days.reduce((a, d) => a + d.expired.length, 0);
    return this.days.reduce((a, d) => a + d[name], 0);
  }
  get expired(): Expired[] {
    return this.days.flatMap((d) => d.expired);
  }
  /** 最後の日のあとも出ていない期間内1回の依頼。 */
  get carriedAtEnd(): number {
    return this.days.length ? this.days[this.days.length - 1].carried : 0;
  }
}

function firstSystem(req: ImagingRequest, systems: readonly ExportSystem[], members: Map<string, SatelliteSpec[]>): string | null {
  for (const s of systemsFor(req, systems)) {
    if ((members.get(s.system) ?? []).some((sat) => whyNot(req, sat) === null)) return s.system;
  }
  return null;
}

/** 出力履歴から、未撮像でまだ繰り上げていない依頼。 */
export const missedIds = (rows: readonly HistoryRow[]): Set<string> =>
  new Set(rows.filter((r) => r.captured === "未撮像" && !r.boostDone).map((r) => r.requestId));

/** 1 回の日。 */
export const horizonDays = (start: Day, days: number): Day[] =>
  Array.from({ length: Math.max(1, Math.min(MOST_DAYS, days)) }, (_, i) => addDays(start, i));

/** 期間の日の衛星のパス（設定の上限と試す上限で 1 回だけ求める）。 */
export function runPasses(requests: readonly ImagingRequest[], start: Day, days: number, sats: readonly SatelliteSpec[],
  now: number | null = null, cancelled: (() => boolean) | null = null): Passes {
  const run = horizonDays(start, days);
  return findPasses(requests, dayBounds(start)[0], dayBounds(run[run.length - 1])[1], sats, now, cancelled);
}

export interface SimulateOptions {
  /** 日の雲量（依頼 → %、予報のないところは null）。 */
  clouds?: ((day: Day) => Clouds) | null;
  /** どの依頼が未撮像か（初日に繰り上げを勧める）。 */
  history?: readonly HistoryRow[];
  cancelled?: (() => boolean) | null;
  /** 期間の衛星のパス（runPasses）。null は数え方だけ。 */
  passes?: Passes | null;
  /** 年間撮像上限と、その年のショット。 */
  quotas?: QuotaData | null;
  /** 期間内1回の依頼の残りの機会（台帳・日・その日の雲量）。 */
  chances?: ((ledger: readonly ImagingRequest[], day: Day, clouds: Clouds) => Map<string, Chances>) | null;
  /** 障害の判定の時刻（ms）。既定は今。 */
  now?: number;
}

/** start から days 日、requests の写しでその日の仕事を回す。 */
export function simulate(requests: readonly ImagingRequest[], start: Day, days: number, systems0: readonly ExportSystem[],
  sats0: readonly SatelliteSpec[], o: SimulateOptions = {}): Simulation {
  const ledger = requests.map(copyRequest);
  const systems = [...systems0];
  const members = new Map<string, SatelliteSpec[]>(systems.map((s) => [s.system, []]));
  for (const sat of sats0) {
    const own = systemOfSatellite(sat, systems);
    if (own !== null) members.get(own.system)!.push(sat);
  }
  const missed = missedIds(o.history ?? []);
  const out = new Simulation(start, systems);
  const runDays = horizonDays(start, days);
  const replanned: [string, string] = [runDays[0], runDays[runDays.length - 1]];
  const handed = new Map<string, number>();
  // 依頼 → 期間の前の日に出した範囲（撮れたものとする）
  const covered = new Map<string, Covered>();
  let before: OtherUse[] = [];
  const passes = o.passes ?? null;
  const clock = passes !== null && passes.now !== null ? passes.now : o.now ?? Date.now();
  for (let i = 0; i < runDays.length; i++) {
    if (o.cancelled && o.cancelled()) break;
    const day = runDays[i];
    const sats = onDay([...sats0], day, clock);
    const dayClouds = o.clouds ? o.clouds(day) : noClouds();
    const left = o.chances ? o.chances(ledger, day, dayClouds) : null;
    let cands = gather(ledger, day, sats, dayClouds, i === 0 ? missed : new Set(), covered, left);
    const book = o.quotas && o.quotas.quotas.length ? o.quotas.book(day, replanned, handed) : null;
    const uses = new UseBook(before);
    cands = allocate(cands, systems, sats, { passes, day, quotas: book, uses, now: clock });
    before = uses.own();
    if (book !== null) book.handOut(handed);
    const result: DayResult = {
      day, candidates: cands.filter((c) => !c.extra && c.main === null).length, taken: 0, over: 0, spilled: 0, cloud: 0, noSystem: 0,
      noPass: 0, merged: 0, raised: 0, carried: 0, lost: 0, short: 0, quota: 0, useTime: 0, outage: 0, partial: 0, expired: [],
      used: new Map(), cands,
    };
    const times = new Map<string, Candidate[]>();
    for (const c of cands) {
      if (!times.has(c.request.id)) times.set(c.request.id, []);
      times.get(c.request.id)!.push(c);
      const req = c.request;
      if (c.boostOffer !== null) result.raised += 1;
      if (c.result === TAKEN) {
        result.taken += c.main !== null ? 0 : 1;
        const name = c.system!.system;
        const [n, scenes] = result.used.get(name) ?? [0, 0];
        result.used.set(name, [n + (c.member ? 0 : 1), scenes + c.scenes]);
        if (c.member) result.merged += 1;
        const first = firstSystem(req, systems, members);
        if (first !== null && first !== name) result.spilled += 1;
        continue;
      }
      if (c.extra) continue;
      if (c.reason === QUOTA || c.reason === TEAM_QUOTA) result.quota += 1;
      else if (c.reason === USE_PASS || c.reason === USE_DAY) result.useTime += 1;
      else if (c.reason === OVER || c.reason === BUSY) result.over += 1;
      else if (c.reason === NO_SYSTEM) result.noSystem += 1;
      else if (c.reason === NO_PASS || c.reason === GAP || c.reason === OFF_CLOCK) result.noPass += 1;
      else if (OUTAGE_REASONS.some((r) => c.reason.startsWith(r))) result.outage += 1;
      else if ((c.held && c.reason === c.held) || c.reason === CLOUDY) result.cloud += 1;
    }
    for (const same of times.values()) {
      const req = same[0].request;
      if (same[0].boostOffer !== null) req.boost = same[0].boostOffer;
      const got = new Set(same.filter((c) => c.result === TAKEN).map((c) => c.occurrence)).size;
      if (got >= timesOf(req)[0]) {
        // 出した = 撮れた: 繰り上げを戻し、期間内1回は完了
        req.boost = 0;
        const share = same.find((c) => c.result === TAKEN && c.main === null && c.coverage !== null)?.coverage ?? null;
        if (req.achieve === "期間内1回" && subtracts(req) && share !== null && share < GOAL) {
          // 範囲の一部だけ: 出した分は撮れたものとし、残りは続ける
          if (!covered.has(req.id)) covered.set(req.id, newCovered());
          for (const c of same) if (c.result === TAKEN) for (const s of c.shots) covered.get(req.id)!.taken.push([s.ring()]);
          result.partial += 1;
          continue;
        }
        if (req.achieve === "期間内1回") req.status = "完了";
        continue;
      }
      if (got) result.short += 1;
      if (req.achieve === "期間内1回") {
        if (daysLeft(req, day) <= 0) {
          const first = same.find((c) => c.result !== TAKEN && !c.extra) ?? same[0];
          result.expired.push({ request: req, day, reason: first.reason || `回数不足（${got}/${timesOf(req)[0]} 回）` });
        } else result.carried += 1;
      } else result.lost += 1;
    }
    out.days.push(result);
  }
  return out;
}

/** 依頼の最後の日（JST）。 */
export function deadlineText(req: ImagingRequest): string {
  return Number.isFinite(req.end) ? jstDay(req.end) : "";
}

/** まとめの行: (言い方, 1 回の数え方)。 */
export const SUMMARY: readonly (readonly [string, (s: Simulation) => number])[] = [
  ["採用", (s) => s.total("taken")],
  ["枠超過で見送り", (s) => s.total("over")],
  ["年間上限で見送り", (s) => s.total("quota")],
  ["使用時間の上限で見送り", (s) => s.total("useTime")],
  ["衛星の障害で見送り", (s) => s.total("outage")],
  ["次のシステムへ回送", (s) => s.total("spilled")],
  ["雲量で見送り", (s) => s.total("cloud")],
  ["該当システムなし", (s) => s.total("noSystem")],
  ["撮像機会なし", (s) => s.total("noPass")],
  ["まとめて採用（ほかの依頼の撮像に同乗）", (s) => s.total("merged")],
  ["繰り上げ", (s) => s.total("raised")],
  ["回数不足（1 日の回数に未達）", (s) => s.total("short")],
  ["範囲の一部だけ（残りを翌日以降へ）", (s) => s.total("partial")],
  ["欠測（毎回）", (s) => s.total("lost")],
  ["期限切れ（期間内1回）", (s) => s.total("expired")],
  ["最終日の持ち越し", (s) => s.carriedAtEnd],
];
