// その日の仕事（日次出力。MIKAGE の mikage/core/request/daily.py を移したもの。決まりは同じ）:
// その日の依頼を集め（gather）、天気で重み付けし、未撮像・期限間近は繰り上げを勧め、撮れるシステムへ優先度の順に、
// システムの 1 日の上限（件数・枚数・区分）・衛星の 1 日の回数・年間撮像上限（チームの配分）・使用時間の中で割り当てる（allocate）。
// 1. 候補: その日に有効な依頼（期間・繰り返し）。未撮像で繰り返しの日でない日へ持ち越すもの（持ち越し）も
// 2. 天気（光学）: 範囲の雲量が「実施しない雲量」以上なら見送り（雲量）。期間内1回で残り 2 日以下（か残りの機会が少ない）なら注意つきで出す。
//    雲量の 10 の位が優先度の 1 の位
// 3. 繰り上げ: 未撮像・期限間近は 100 の繰り上げを勧める（勧めたものは数える）
// 4. 順: 出力優先度、期限の近いほう、古い依頼。同じ 100 の段の中では期限間近・残りの機会が少ないものが先、後に晴れるものが後
// 5. 割り当て: その順に、依頼の先に試すシステム、設定の順で、撮れる衛星と空きのある最初のシステムへ。名前のある衛星はその順、
//    なければ雲の少ない（10 % の段）、分解能の細かい衛星から。どこにも入らなければ見送り（枠超過・該当システムなし…）
// 軌道（パス）で割り当てる道（撮像機会・まとめ・分担・間隔）は、撮像計画の軌道の計算（src/orbit/）が入ったら足す。
// それまでは軌道を使わない衛星と同じ数え方（衛星の 1 日の回数、範囲に重ねたシーンの格子）。DOM なし。
import { GOAL, type Covered, type Shares, both, noShares, percent, shortDay } from "./covered";
import { type Chances, clearerText, scarceOf, scarceText, yields } from "./chances";
import {
  type ImagingRequest, clampPriority, daysLeft, nextBoost, occursOn, timesOf,
} from "./model";
import {
  ANY_KIND, OUTAGE, OUTAGE_WARNING, type Outage, type SatelliteSpec, SYSTEM_WARNING, kinds, outageReason, platformKey, stopped, systemLimits, warningOf,
} from "./plan";
import { type Day, type Key, dayBounds, pyRound, sortedBy, minBy, unique } from "./py";
import { PACE_FROM, QUOTA, QUOTA_OVER, QuotaBook, TEAM_QUOTA, quotaLabel } from "./quota";
import { fitting, scenesOf, systemOfSatellite, whyNot } from "./route";
import type { ExportSystem } from "./systems";
import { USE_DAY, USE_OVER, USE_PASS, UseBook } from "./use-time";
import { type Clouds, cloudStep, withCloud } from "./weather";

/** 期間内1回で、期限までこの日数以下なら天気によらず出す（繰り上げも勧める）。 */
export const DEADLINE_DAYS = 2;
/** 種別「任意」で実施しない雲量がないとき、光学のパスを使わない雲量（%）。 */
export const ANY_KIND_NO_GO = 50.0;

export const TAKEN = "採用";
export const HELD = "見送り";
export const NO_SYSTEM = "該当システムなし";
export const OVER = "枠超過";
export const NO_PASS = "撮像機会なし";
export const BUSY = "衛星の空きなし（撮像間隔・1 日の回数）";
export const CLOUDY = "雲量（空いている撮像機会は撮像時刻の予報で実施しない雲量以上）";
export const PART = "この日の撮像機会で範囲の約 ";
export const SHOT_CLOUD = "撮像時刻の雲量 ";
export const GAP = "撮像機会なし（ほかの回との間隔）";
export const OFF_CLOCK = "撮像機会なし（指定の時刻にパスなし）";
export const FEW = "回数が足りない（";
export const TAKEN_ALREADY = "撮像済み（範囲の約 ";
export const WAITING = "撮像待ち（";
/** 残りの機会が順に効く出力優先度の段の幅（100 の段）。 */
export const BAND = 100;

/** 依頼のその日の 1 回: 依頼の ID、2 回目から「R1#2」、分担の 2 つ目から「R1/2」「R1#2/3」。 */
export function occurrenceKey(requestId: string, occurrence = 1, part = 0): string {
  const key = occurrence <= 1 ? requestId : `${requestId}#${occurrence}`;
  return part <= 1 ? key : `${key}/${part}`;
}

/** その日の依頼 1 回と、その行方。 */
export class Candidate {
  cloud: number | null = null;
  weather = false;
  mixed = false;
  opticalCloud: number | null = null;
  cloudyKinds: string[] = [];
  timed = false;
  near = false;
  chances: Chances | null = null;
  scarce = false;
  later = false;
  /** 定点の依頼の前の画像の撮り方（geometry.LastLook）。null は分からない。 */
  lastLook: { satellite: string; mode: string } | null = null;
  paced: [string, SatelliteSpec] | null = null;
  boostOffer: number | null = null;
  boostReason = "";
  boostTaken = true;
  carried = false;
  held = "";
  /** 人の指定: null・採用（上限を超えても入れる）・見送り（外す）。 */
  manual: string | null = null;
  rank: number | null = null;
  // --- 割り当てが決める ---
  result = HELD;
  reason = "";
  system: ExportSystem | null = null;
  satellite: SatelliteSpec | null = null;
  scenes = 1;
  warnings: string[] = [];
  /** システム名 → 撮れる衛星（モード）。試す順。 */
  able = new Map<string, SatelliteSpec[]>();
  /** (システム名, 衛星名): 今日ほかのシステムのファイルに書き出し済み。 */
  pinned: [string, string] | null = null;
  /** 軌道の撮像（数え方なら空）。 */
  shots: never[] = [];
  coverage: number | null = null;
  shotCloud: number | null = null;
  occurrence = 1;
  first: Candidate | null = null;
  covered: Covered | null = null;
  shares: Shares = noShares();
  part = 0;
  parts = 0;
  gain: number | null = null;
  main: Candidate | null = null;
  useText = "";
  passId = "";

  constructor(readonly request: ImagingRequest, init: Partial<Candidate> = {}) {
    Object.assign(this, init);
  }

  get key(): string {
    return occurrenceKey(this.request.id, this.occurrence, this.part);
  }
  /** 日に要る n 回より後の回（残りの空きにだけ）。 */
  get extra(): boolean {
    return this.occurrence > timesOf(this.request)[0];
  }
  /** 書き出す雲量: 軌道で割り当てたらそのパスの、なければその日の。 */
  get forecast(): number | null {
    if (this.mixed && this.satellite !== null && this.satellite.sar) return null;
    return this.shotCloud !== null ? this.shotCloud : this.cloud;
  }
  /** パスが曇りすぎになる雲量: 実施しない雲量（光学）、任意なら ANY_KIND_NO_GO。 */
  get noGo(): number | null {
    if (this.weather) return this.request.cloudNoGo;
    if (this.mixed) return opticalNoGo(this.request);
    return null;
  }
  /** まとめたとき、ファイルの行を持つ候補（数え方では null）。 */
  get lead(): Candidate | null {
    return null;
  }
  get merged(): boolean {
    return this.lead !== null;
  }
  /** ほかの依頼の行に乗る（まとめ。自分の行はない）。 */
  get member(): boolean {
    const lead = this.lead;
    return lead !== null && lead.key !== this.key;
  }
  /** 今効いている繰り上げ（2 回目からは 1 回目の、分担の 2 つ目からは最初の撮像の）。 */
  get boost(): number {
    if (this.main !== null) return this.main.boost;
    if (this.first !== null) return this.first.boost;
    if (this.boostOffer !== null && this.boostTaken) return this.boostOffer;
    return this.request.boost;
  }
  /** 繰り上げ後、天気の前の優先度。 */
  get base(): number {
    return clampPriority(this.request.priority - this.boost);
  }
  /** 出力優先度（1〜1000）: 繰り上げ、1 の位に雲量の段。 */
  get priority(): number {
    return this.weather ? withCloud(this.base, this.cloud) : this.base;
  }
  get weatherFlag(): string {
    if (!this.weather && !(this.mixed && this.forecast !== null)) return "";
    const cloud = this.forecast;
    if (cloud === null) return "予報なし";
    const noGo = this.noGo;
    return noGo !== null && cloud >= noGo ? "雲多" : "OK";
  }
}

/** 未撮像の依頼が、繰り返しの日でない日へ持ち越すか: 有効で、その日が期間の中。 */
export function carriesOver(req: ImagingRequest, day: Day): boolean {
  if (req.status !== "有効") return false;
  const [first, last] = dayBounds(day);
  return Number.isFinite(req.start) && Number.isFinite(req.end) && req.start <= last && req.end >= first;
}

/** 天気が効くか: 雲で止まる種別（光学・IR）、または任意で撮れる衛星がみなそれ（SAR なし）。 */
export function wantsWeather(req: ImagingRequest, sats: readonly SatelliteSpec[]): boolean {
  if (req.kind && req.kind !== ANY_KIND) {
    const own = kinds().named(req.kind);
    return own !== null && own.clouds;
  }
  const able = fitting(req, sats);
  return able.length > 0 && able.every((s) => !s.sar);
}

/** 任意で光学と SAR の両方が撮れる（天気が光学のパスだけに効く）。 */
export function mixedKinds(req: ImagingRequest, sats: readonly SatelliteSpec[]): boolean {
  if (req.kind && req.kind !== ANY_KIND) return false;
  const able = fitting(req, sats);
  return able.some((s) => s.sar) && able.some((s) => !s.sar);
}

/** 任意の依頼で光学のパスを使わない雲量: 依頼の、なければ ANY_KIND_NO_GO。 */
export const opticalNoGo = (req: ImagingRequest): number => (req.cloudNoGo !== null ? req.cloudNoGo : ANY_KIND_NO_GO);

/**
 * その日の候補: その日に出す依頼と、雲量（clouds）・天気の見送り・繰り上げの勧め（missed: 未撮像でまだ繰り上げていない依頼）。
 * covered（依頼 → 撮像済み・撮像待ち）、chances（依頼 → 残りの機会）。
 */
export function gather(requests: readonly ImagingRequest[], day: Day, sats: readonly SatelliteSpec[], clouds: Clouds,
  missed: ReadonlySet<string>, covered: ReadonlyMap<string, Covered> | null = null,
  chances: ReadonlyMap<string, Chances> | null = null): Candidate[] {
  const out: Candidate[] = [];
  for (const req of requests) {
    const on = occursOn(req, day);
    const carried = !on && missed.has(req.id) && carriesOver(req, day);
    if (!on && !carried) continue;
    const c = new Candidate(req, { carried });
    if (carried) c.warnings.push("未撮像の持ち越し");
    const left = daysLeft(req, day);
    let near = req.achieve === "期間内1回" && left <= DEADLINE_DAYS;
    const ch = chances?.get(req.id) ?? null;
    c.chances = ch;
    if (!near && req.achieve === "期間内1回" && ch !== null && scarceOf(ch)) {
      near = c.scarce = true;
    }
    c.near = near;
    if (wantsWeather(req, sats)) {
      c.weather = true;
      c.cloud = clouds.values.get(req.id) ?? null;
      c.timed = c.cloud !== null && clouds.timed.has(req.id);
      const every = c.timed ? "撮像時刻の予報でどのパスも " : "";
      if (c.cloud === null) c.warnings.push("予報なし");
      else if (req.cloudNoGo !== null && c.cloud >= req.cloudNoGo) {
        if (near) c.warnings.push(`雲量 ${pyRound(c.cloud)}%（${every}実施しない雲量 ${pyRound(req.cloudNoGo)}% 以上・期限間近のため出力）`);
        else c.held = `雲量 ${pyRound(c.cloud)}%（${every}${pyRound(req.cloudNoGo)}% 以上）`;
      }
    } else if (mixedKinds(req, sats)) {
      c.mixed = true;
      c.cloud = clouds.values.get(req.id) ?? null;
      c.timed = c.cloud !== null && clouds.timed.has(req.id);
    }
    if (c.weather && !near && ch !== null && yields(ch, c.cloud)) c.later = true;
    const got = covered?.get(req.id) ?? null;
    if (got !== null) {
      // 撮像済み・撮像待ちの割合（範囲に散らした点）は軌道での割り当てを移すときに足す
      throw new Error("撮像済み・撮像待ちの範囲は未対応（軌道での割り当てを移すときに足す）");
    }
    const reasons: string[] = [];
    if (missed.has(req.id)) reasons.push("未撮像");
    if (near) reasons.push(c.scarce ? scarceText(ch!) : `期限まで ${Math.max(0, left)} 日`);
    const offer = nextBoost(req);
    if (reasons.length && offer !== null) {
      c.boostOffer = offer;
      c.boostReason = reasons.join("・");
    }
    out.push(c);
    for (let k = 2; k <= timesOf(req)[1]; k++) {
      out.push(new Candidate(req, {
        cloud: c.cloud, weather: c.weather, mixed: c.mixed, timed: c.timed, near: c.near, carried, held: c.held,
        warnings: [...c.warnings], occurrence: k, first: c, chances: ch, scarce: c.scarce, later: c.later,
      }));
    }
  }
  return out;
}

/** 「撮像待ち（11/10・11/11 の出力で範囲の約 98%）」。 */
export function waitingText(c: Candidate): string {
  const days = c.covered ? [...c.covered.waitingDays].sort().map(shortDay).join("・") : "";
  return `${WAITING}${days ? days + " の" : ""}出力で範囲の約 ${percent(both(c.shares))}%）`;
}

/** 撮像済み・撮像待ちのために見送る理由（出すなら ""）。 */
export function coverHold(c: Candidate): string {
  if (c.covered === null) return "";
  if (c.shares.taken >= GOAL) return `${TAKEN_ALREADY}${percent(c.shares.taken)}%）`;
  if (both(c.shares) >= GOAL && !c.near) return waitingText(c);
  return "";
}

/** 残りの機会が何をしたか: 先頭にしたもの「残りの撮像機会 1 回（11/14 まで）」、空きがなく後回しで外れたもの「11/14 のほうが晴れる見込み（雲 10%）」。 */
export function chanceText(c: Candidate): string {
  if (c.scarce && c.chances !== null && c.main === null) return scarceText(c.chances);
  if (c.later && c.result === HELD && (c.reason === OVER || c.reason === BUSY) && c.chances !== null && c.chances.clearer) return clearerText(c.chances);
  return "";
}

function namesOf(c: Candidate | null, clouds: boolean): string {
  const own = new Set<string>();
  if (c !== null) for (const sats of c.able.values()) for (const s of sats) if (s.sar !== clouds) own.add(s.kindName);
  const names = kinds().items.filter((k) => k.clouds === clouds && (!own.size || own.has(k.name))).map((k) => k.name);
  return names.join("・") || (clouds ? "光学" : "SAR");
}

/** 雲で止まる種別の言い方: 「光学」「光学・IR」。 */
export const cloudyNames = (c: Candidate | null = null): string => namesOf(c, true);
/** 雲で止まらない種別: 「SAR」。 */
export const clearNames = (c: Candidate | null = null): string => namesOf(c, false);

/** 任意で、光学が曇りのため SAR で採用: 「光学は雲量 80% のため SAR」。 */
export function kindText(c: Candidate): string {
  if (!c.mixed || c.result !== TAKEN || c.satellite === null || !c.satellite.sar || c.opticalCloud === null) return "";
  return `${c.cloudyKinds.join("・") || cloudyNames(c)}は雲量 ${pyRound(c.opticalCloud)}% のため ${c.satellite.kindName}`;
}

/** 低い優先度で、最初の候補のモードがペースより先行のため別のモードで採用: 「WV110（パン）は年間上限のペースより先行のため後回し」。 */
export function paceText(c: Candidate): string {
  if (c.paced === null || c.result !== TAKEN || c.satellite === null || c.satellite === c.paced[1]) return "";
  return `${c.paced[0]}は年間上限のペースより先行のため後回し`;
}

/** 分担の何番目: 「分担 2/3」。 */
export const partText = (c: Candidate): string => (c.part <= 0 || c.parts <= 1 ? "" : `分担 ${c.part}/${c.parts}`);

/** 1 日に何回も撮る依頼の何回目: 「2/3 回目」、n より後は「4 回目・追加」。 */
export function occurrenceText(c: Candidate): string {
  const [n, m] = timesOf(c.request);
  if (m <= 1) return "";
  if (c.occurrence <= n) return `${c.occurrence}/${n} 回目`;
  return `${c.occurrence} 回目・追加`;
}

function orderKey(c: Candidate): Key {
  const end = Number.isFinite(c.request.end) ? c.request.end : Infinity;
  const created = c.request.created !== null ? c.request.created : Infinity;
  const urgency = c.near ? 0 : c.later ? 2 : 1;
  return [Math.floor((c.priority - 1) / BAND), urgency, c.priority, end, created, c.request.name];
}

/** 割り当てる順: 手で決めた順、なければ優先度・期限・古さ。n 回より後の回はすべての依頼の後に、回ごとに。 */
export function ordered(cands: readonly Candidate[]): Candidate[] {
  const byPriority = sortedBy(cands, (c) => (c.extra ? [c.occurrence - timesOf(c.request)[0], orderKey(c)] : [0, orderKey(c)]));
  const ranked = new Map(byPriority.map((c, i) => [c, c.rank !== null ? c.rank : i]));
  return sortedBy(byPriority, (c) => ranked.get(c)!);
}

/** 依頼がシステムを試す順: 依頼の先に試すシステム、次に設定の順。 */
export function systemsFor(req: ImagingRequest, systems: readonly ExportSystem[]): ExportSystem[] {
  const named: ExportSystem[] = [];
  for (const name of req.systems) for (const s of systems) if (s.system === name) named.push(s);
  return [...named, ...systems.filter((s) => !named.includes(s))];
}

/** システムがその日に使った分。 */
interface Room {
  count: number;
  scenes: number;
  byCategory: Map<string, number>;
  limit: { count?: number; scenes?: number } | null;
}

/** その日のシステムの上限: 自分の limit を、その日にかかるシステムの障害（件数・枚数）で厳しく（緩めない）。 */
export function dayLimit(system: ExportSystem, sats: readonly SatelliteSpec[], day: Day | null, now: number): { count?: number; scenes?: number } {
  const out: Record<string, number> = { ...system.limit };
  if (day === null) return out;
  for (const [key, value] of Object.entries(systemLimits(sats, system.system, day, now))) {
    if (!(key in out) || value < out[key]) out[key] = value;
  }
  return out;
}

/** 年間上限のチームの配分で数えるチーム: 依頼のチーム（まとめは撮像の最初の依頼のチーム。数え方ではない）。 */
export const teamOf = (c: Candidate): string => c.request.group || "";

/** 割り当てがつける注意（割り当てのたびに作り直す）。 */
function manualWarning(w: string): boolean {
  return w.startsWith(OVER) || w.endsWith("（手動で採用）") || w.startsWith(PART) || w.startsWith(SHOT_CLOUD) || w.startsWith(FEW)
    || w.startsWith(QUOTA_OVER) || w.startsWith(USE_OVER) || w.startsWith(OUTAGE_WARNING) || w.startsWith(SYSTEM_WARNING);
}

function roomFits(system: ExportSystem, room: Room, category: string, rows: number, scenes: number): boolean {
  const limit = room.limit !== null ? room.limit : system.limit;
  return (limit.count === undefined || room.count + rows <= limit.count)
    && (limit.scenes === undefined || room.scenes + scenes <= limit.scenes)
    && (!rows || !(category in system.quota) || (room.byCategory.get(category) ?? 0) + rows <= system.quota[category]);
}

/** 雲量の段で比べる（予報なしはどの段より後）。 */
const tenth = (cloud: number | null): number => (cloud === null ? 10 : cloudStep(cloud));

export interface AllocateOptions {
  day?: Day | null;
  quotas?: QuotaBook | null;
  uses?: UseBook | null;
  /** 障害の判定の時刻（ms）。既定は今。 */
  now?: number;
}

/**
 * 候補をシステムの上限に割り当てる（その場で）。候補を順に返す。quotas があれば年間上限の残りの中で（渡した分は QuotaBook.spent に）。
 * uses はその日の使用時間の帳面。
 */
export function allocate(cands: readonly Candidate[], systems: readonly ExportSystem[], sats: readonly SatelliteSpec[],
  o: AllocateOptions = {}): Candidate[] {
  const day = o.day ?? null;
  const bookQuota = o.quotas ?? new QuotaBook();
  bookQuota.reset();
  const clock = o.now ?? Date.now();
  const rooms = new Map<string, Room>(systems.map((s) => [s.system, { count: 0, scenes: 0, byCategory: new Map(), limit: dayLimit(s, sats, day, clock) }]));
  const perSat = new Map<string, number>();
  const members = new Map<string, SatelliteSpec[]>(systems.map((s) => [s.system, []]));
  for (const sat of sats) {
    const sys = systemOfSatellite(sat, systems);
    if (sys !== null) members.get(sys.system)!.push(sat);
  }
  const useBook = o.uses ?? new UseBook();
  useBook.bind(null, sats, systems);
  const heldParts = cands.filter((c) => c.main !== null && c.manual === HELD);
  const out = ordered(cands.filter((c) => c.main === null));
  const byName = new Map(systems.map((s) => [s.system, s]));
  const times = new Map<string, Candidate[]>();
  const daySpan = day !== null ? dayBounds(day) : null;
  const hits = new Map<Candidate, Outage[]>();
  for (const c of out) {
    if (!times.has(c.request.id)) times.set(c.request.id, []);
    times.get(c.request.id)!.push(c);
    c.result = HELD;
    c.shots = [];
    c.part = 0;
    c.parts = 0;
    c.gain = null;
  }

  // 軌道で割り当てる衛星か（軌道での割り当てを移すまではない）
  const orbits = (_system: ExportSystem, _sat: SatelliteSpec): boolean => false;

  const left = (_system: ExportSystem, sat: SatelliteSpec): number => {
    const most = sat.maxPerDay || 10 ** 6;
    return most - (perSat.get(platformKey(sat)) ?? 0);
  };

  const quotaCheck = (c: Candidate, sat: SatelliteSpec | null, scenes: number, team: string): void => {
    const over = bookQuota.over(sat, scenes, team);
    if (over !== null) c.warnings.push(bookQuota.overText(over));
  };

  const counted = (c: Candidate, system: ExportSystem, sat: SatelliteSpec | null, scenes: number): void => {
    const room = rooms.get(system.system)!;
    c.result = TAKEN;
    c.system = system;
    c.satellite = sat;
    c.scenes = scenes;
    room.count += 1;
    room.scenes += scenes;
    room.byCategory.set(c.request.category, (room.byCategory.get(c.request.category) ?? 0) + 1);
    if (sat !== null) perSat.set(platformKey(sat), (perSat.get(platformKey(sat)) ?? 0) + 1);
    quotaCheck(c, sat, scenes, teamOf(c));
    bookQuota.take(sat, scenes, teamOf(c));
    const over = useBook.checkCounted(system, sat, scenes);
    if (over !== null) c.warnings.push(UseBook.warning(sat!, over));
    useBook.takeCounted(system, sat, scenes);
  };

  const sky = (c: Candidate, _system: ExportSystem, _sat: SatelliteSpec): number => (c.weather ? tenth(c.cloud) : 0);
  const clearest = (c: Candidate, _system: ExportSystem, _sat: SatelliteSpec): number | null => c.cloud;
  const overcast = (c: Candidate, system: ExportSystem, sat: SatelliteSpec): boolean => {
    if (!c.mixed || sat.sar) return false;
    const cloud = clearest(c, system, sat);
    return cloud !== null && cloud >= opticalNoGo(c.request);
  };
  const satelliteRank = (c: Candidate, sat: SatelliteSpec): number => {
    const last = c.lastLook;
    if (last === null || !last.satellite || sat.name !== last.satellite) return 2;
    return !last.mode || (sat.mode || "") === last.mode ? 0 : 1;
  };

  const sortedAble = (c: Candidate, system: ExportSystem, able0: readonly SatelliteSpec[]): SatelliteSpec[] => {
    let able = [...able0];
    if (c.request.satellites.length) {
      // Python の {n: i}（同じ名前は後のほうの番号）
      const order = new Map<string, number>();
      c.request.satellites.forEach((n, i) => order.set(n, i));
      able = sortedBy(able, (s) => [overcast(c, system, s), Math.min(order.get(s.name) ?? 99, order.get(s.id) ?? 99)]);
    } else {
      const key = (s: SatelliteSpec, paced = false): Key => [
        sky(c, system, s), overcast(c, system, s), paced && bookQuota.ahead(s) !== null, satelliteRank(c, s), [0, 0],
        s.resolution != null ? s.resolution : Infinity, -left(system, s),
      ];
      if (c.priority > PACE_FROM && bookQuota.day !== null) {
        const first = minBy(able, (s) => key(s)) ?? null;
        able = sortedBy(able, (s) => key(s, true));
        const ahead = first !== null && able[0] !== first ? bookQuota.ahead(first) : null;
        if (ahead !== null && c.paced === null) c.paced = [quotaLabel(ahead.quota), first!];
      } else {
        able = sortedBy(able, (s) => key(s));
      }
    }
    return able;
  };

  const fitOne = (c: Candidate): void => {
    c.result = HELD;
    c.reason = "";
    c.system = null;
    c.satellite = null;
    c.paced = null;
    c.shots = [];
    c.coverage = null;
    c.shotCloud = null;
    c.opticalCloud = null;
    c.cloudyKinds = [];
    c.warnings = c.warnings.filter((w) => !manualWarning(w));
    const req = c.request;
    c.able = new Map();
    for (const system of systemsFor(req, systems)) {
      const able = members.get(system.system)!.filter((s) => whyNot(req, s) === null);
      if (able.length) c.able.set(system.system, able);
    }
    if (c.pinned && byName.has(c.pinned[0])) {
      const system = byName.get(c.pinned[0])!;
      const choices = c.able.get(system.system)?.length ? c.able.get(system.system)! : members.get(system.system)!;
      const sat = choices.find((s) => c.pinned![1] === s.name || c.pinned![1] === s.id) ?? (choices.length ? choices[0] : null);
      const [across, along] = sat !== null && (req.modes.length || req.satellites.length) ? [sat.swath, sat.length] : system.sceneKm;
      counted(c, system, sat, scenesOf(req, across, along));
      return;
    }
    if (c.manual === HELD) {
      c.reason = "手動で見送り";
      return;
    }
    if (c.held && c.manual !== TAKEN) {
      c.reason = c.held;
      return;
    }
    const forced = c.manual === TAKEN;
    let triedAny = false;
    const why = new Set<string>();
    for (const system of systemsFor(req, systems)) {
      let able = [...(c.able.get(system.system) ?? [])];
      if (!able.length) continue;
      triedAny = true;
      able = sortedAble(c, system, able);
      const room = rooms.get(system.system)!;
      for (const sat of able) {
        if (orbits(system, sat)) continue;
        const stop = daySpan !== null ? stopped(sat, daySpan[0], daySpan[1], clock) : null;
        if (stop !== null) {
          if (!hits.has(c)) hits.set(c, []);
          hits.get(c)!.push(stop);
          why.add(OUTAGE);
          continue;
        }
        if (overcast(c, system, sat) && !(c.near || forced)) {
          c.opticalCloud = c.cloud;
          c.cloudyKinds = unique([...c.cloudyKinds, sat.kindName]);
          why.add(CLOUDY);
          continue;
        }
        const [across, along] = req.modes.length || req.satellites.length ? [sat.swath, sat.length] : system.sceneKm;
        const scenes = scenesOf(req, across, along);
        const used = perSat.get(platformKey(sat)) ?? 0;
        if ((!sat.maxPerDay || used + 1 <= sat.maxPerDay) && roomFits(system, room, req.category, 1, scenes)) {
          const held = bookQuota.over(sat, scenes, teamOf(c));
          if (held !== null) {
            why.add(held.reason);
            continue;
          }
          const over = useBook.checkCounted(system, sat, scenes);
          if (over !== null) {
            why.add(over[0]);
            continue;
          }
          counted(c, system, sat, scenes);
          break;
        }
        why.add(OVER);
      }
      if (c.result !== TAKEN && forced && able.length) {
        const sat = able[0];
        counted(c, system, sat, scenesOf(req, system.sceneKm[0], system.sceneKm[1]));
        c.warnings.push(orbits(system, sat) ? `${NO_PASS}（手動で採用）` : "枠超過（手動で採用）");
      }
      if (c.result !== TAKEN) continue;
      if (c.held) c.warnings.push(`${c.held}（手動で採用）`);
      const got = c.satellite as SatelliteSpec | null;
      if (c.mixed && got !== null && got.sar) {
        const over = able.filter((s) => overcast(c, system, s));
        const told = over.map((s) => clearest(c, system, s)).filter((t): t is number => t !== null);
        c.opticalCloud = told.length ? Math.min(...told) : c.opticalCloud;
        c.cloudyKinds = unique([...c.cloudyKinds, ...over.map((s) => s.kindName)]);
      }
      break;
    }
    if (c.result !== TAKEN) {
      c.reason = !triedAny ? NO_SYSTEM : why.has(QUOTA) ? QUOTA : why.has(TEAM_QUOTA) ? TEAM_QUOTA : why.has(USE_DAY) ? USE_DAY
        : why.has(USE_PASS) ? USE_PASS : why.has(OVER) ? OVER : why.has(BUSY) ? BUSY : why.has(CLOUDY) ? CLOUDY : why.has(GAP) ? GAP
        : why.has(OUTAGE) ? OUTAGE : why.has(OFF_CLOCK) ? OFF_CLOCK : why.has(NO_PASS) ? NO_PASS : OVER;
    }
  };

  const fit = (c: Candidate): void => {
    hits.delete(c);
    fitOne(c);
    if (c.reason === OUTAGE) c.reason = outageReason(hits.get(c) ?? [], clock);
    if (c.result === TAKEN && c.satellite !== null && daySpan !== null) {
      const warning = warningOf(c.satellite, daySpan[0], daySpan[1], clock);
      if (warning) c.warnings.push(warning);
    }
  };

  const isPinned = (c: Candidate) => c.pinned !== null && byName.has(c.pinned[0]);
  for (const c of [...out.filter(isPinned), ...out.filter((c) => !isPinned(c))]) fit(c);
  for (const same of times.values()) {
    const need = timesOf(same[0].request)[0];
    const got = same.filter((c) => c.result === TAKEN);
    const n = new Set(got.map((c) => c.occurrence)).size;
    if (got.length && n < need) for (const c of got) c.warnings.push(`${FEW}${n}/${need} 回）`);
  }
  const result: Candidate[] = [];
  for (const c of out) {
    result.push(c);
    if (c.result === TAKEN) {
      for (const p of heldParts) {
        if (p.main === c) {
          p.result = HELD;
          p.reason = "手動で見送り";
          p.shots = [];
          result.push(p);
        }
      }
    }
  }
  for (const c of result) {
    // 使用時間の言い方・パスの番号は軌道の撮像があるときだけ
    c.useText = "";
    c.passId = "";
  }
  return result;
}

/** 各システムの残り: 「12/20 件・30/50 枚」。 */
export function roomText(cands: readonly Candidate[], systems: readonly ExportSystem[], sats: readonly SatelliteSpec[] = [],
  day: Day | null = null, now: number = Date.now()): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of systems) {
    const taken = cands.filter((c) => c.result === TAKEN && c.system === s && !c.member);
    const limit = sats.length && day !== null ? dayLimit(s, sats, day, now) : s.limit;
    const parts = [
      `${taken.length}${limit.count !== undefined ? "/" + limit.count : ""} 件`,
      `${taken.reduce((a, c) => a + c.scenes, 0)}${limit.scenes !== undefined ? "/" + limit.scenes : ""} 枚`,
    ];
    out.set(s.system, parts.join("・"));
  }
  return out;
}
