// その日の仕事（日次出力。MIKAGE の mikage/core/request/daily.py を移したもの。決まりは同じ）:
// その日の依頼を集め（gather）、天気で重み付けし、未撮像・期限間近は繰り上げを勧め、撮れるシステムへ優先度の順に、
// システムの 1 日の上限（件数・枚数・区分）・衛星の 1 日の回数・年間撮像上限（チームの配分）・使用時間の中で割り当てる（allocate）。
// 1. 候補: その日に有効な依頼（期間・繰り返し）。未撮像で繰り返しの日でない日へ持ち越すもの（持ち越し）も
// 2. 天気（光学）: 範囲の雲量が「実施しない雲量」以上なら見送り（雲量）。期間内1回で残り 2 日以下（か残りの機会が少ない）なら注意つきで出す。
//    雲量の 10 の位が優先度の 1 の位
// 3. 繰り上げ: 未撮像・期限間近は 100 の繰り上げを勧める（勧めたものは数える）
// 4. 順: 出力優先度、期限の近いほう、古い依頼。同じ 100 の段（天気の前の優先度）の中では期限間近・残りの機会が少ないものが先、後に晴れるものが後
// 5. 割り当て: その順に、依頼の先に試すシステム、設定の順で、撮れる衛星と空きのある最初のシステムへ。名前のある衛星はその順、
//    なければ雲の少ない（10 % の段）、分解能の細かい衛星から。どこにも入らなければ見送り（枠超過・該当システムなし…）
// 軌道（passes.Passes）があれば、依頼はその日の衛星のパスへ（なければ 撮像機会なし）: 収まる撮像済みの撮像があればそこへ
// （まとめ。ファイルの行を足さず、衛星の間隔も 1 日の回数も使わない）、なければ衛星に時間のある新しい撮像へ（minInterval・
// maxPerDay。なければ 衛星の空きなし）。光学はパスの時刻の雲量が実施しない雲量以上のパスを使わず（期限間近・手動を除く）、
// 雲の少ないパスから（10 % の段）。1 回より大きい範囲はパスを順に、システムのほかの衛星とも分担して 95% まで（分担）。
// 定点は前の画像と同じ撮り方を先に（geometry.ts）、使用時間の上限のある衛星はパスを伸ばさない置き場所を先に（use-time.ts）。
// TLE の読めない衛星・orbit: false のシステムは数え方（衛星の 1 日の回数、範囲に重ねたシーンの格子）。DOM なし。
import type { Opportunity } from "../orbit/access";
import { GOAL, type Covered, type Outline, type Shares, both, noShares, percent, sharesOf, shortDay, subtracts } from "./covered";
import { type Chances, clearerText, scarceOf, scarceText, yields } from "./chances";
import { type LastLook, lookOf, mismatch, passLook, satelliteRank } from "./geometry";
import {
  type ImagingRequest, clampPriority, daysLeft, gapMs, nextBoost, occursOn, timesOf,
} from "./model";
import type { Passes } from "./passes";
import {
  ANY_KIND, OUTAGE, OUTAGE_WARNING, type Outage, type SatelliteSpec, SYSTEM_WARNING, kinds, outageReason, platformKey, satelliteLabel,
  stopped, systemLimits, warningOf,
} from "./plan";
import { type Day, type Key, dayBounds, jstClock, pyRound, sortedBy, minBy, unique } from "./py";
import { PACE_FROM, QUOTA, QUOTA_OVER, QuotaBook, TEAM_QUOTA, quotaLabel } from "./quota";
import { fitting, scenesOf, systemOfSatellite, whyNot } from "./route";
import { Book, type Fits, type Placement, type Shot } from "./shots";
import { type ExportSystem, limited } from "./systems";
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
export const GAP = "撮像機会なし（他の回との間隔）";
export const OFF_CLOCK = "撮像機会なし（指定の時刻にパスなし）";
export const FEW = "回数が不足（";
export const TAKEN_ALREADY = "撮像済み（範囲の約 ";
export const WAITING = "撮像待ち（";
/** 残りの機会が順に効く優先度の段の幅（100 の段）。天気の前の優先度（base）で数える: 代表値の 100・300 … は段の端で、雲量の 1 の位（100 → 102）が入ると次の段に移るため。 */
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
  lastLook: LastLook | null = null;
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
  /** 軌道の撮像（shots.Shot。数え方なら空）。 */
  shots: Shot[] = [];
  coverage: number | null = null;
  shotCloud: number | null = null;
  occurrence = 1;
  first: Candidate | null = null;
  covered: Covered | null = null;
  shares: Shares = noShares();
  /** 1 回より大きい範囲の分担: 何番目の撮像か（1…。0 は範囲全体）、いくつの撮像で出すか、自分の撮像が足す割合。 */
  part = 0;
  parts = 0;
  gain: number | null = null;
  /** 分担の 2 つ目から: 最初の撮像の候補（その回を持つ）。 */
  main: Candidate | null = null;
  /** 分担の撮像: 「衛星\n パスの秒」（手で外したものが外れたままになるよう）。 */
  passKey: string | null = null;
  /** 最初の撮像: 手で外したパス（分担の passKey）。 */
  skip = new Set<string>();
  /** 撮像を入れたあとに撮った範囲の点（分担する衛星へ）。 */
  cells: Uint8Array | null = null;
  /** 使用時間の上限のある衛星: 撮像が衛星を使う時刻とパスの計（UseBook.shotText）。 */
  useText = "";
  /** 撮像のパスの番号「45123昇」。数え方なら ""。 */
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
  /** まとめたとき、ファイルの行を持つ候補（その行なら自分）。 */
  get lead(): Candidate | null {
    if (this.shots.length === 1 && this.shots[0].merged) return this.shots[0].members[0] as Candidate;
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
  /** まとめた撮像の候補（行を持つものが先）。まとめていなければ []。 */
  get together(): Candidate[] {
    return this.merged ? (this.shots[0].members as Candidate[]).slice() : [];
  }
  /** 衛星が撮る時刻（ms、軌道から）。数え方なら null。 */
  get planned(): number | null {
    return this.shots.length ? this.shots[0].memberTime(this) : null;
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

/** 依頼の雲量予報を求めるか: 光学（wantsWeather）、または任意で光学の衛星もある。 */
export const asksWeather = (req: ImagingRequest, sats: readonly SatelliteSpec[]): boolean => wantsWeather(req, sats) || mixedKinds(req, sats);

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
    if (got !== null && subtracts(req)) {
      c.covered = got;
      c.shares = sharesOf(req, got);
      const hold = coverHold(c);
      if (hold) c.held = hold;
      else if (both(c.shares) >= GOAL && c.shares.taken < GOAL) c.warnings.push(`${waitingText(c)}・期限間近のため出力`);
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

/** 候補の撮像が除くところ: 撮像済みと撮像待ち。期限間近・手動は撮像済みだけ（手動で丸ごと撮像済みなら何も除かない）。 */
export function outlinesFor(c: Candidate): Outline[] {
  const got = c.covered;
  if (got === null) return [];
  const taken = c.shares.taken < GOAL ? [...got.taken] : [];
  if (c.manual === TAKEN || c.near) return taken;
  return [...taken, ...got.waiting];
}

/** 候補が範囲から除くもの: 「撮像済み 約 40%・撮像待ち 約 20% を除く」（なければ ""）。 */
export function coverText(c: Candidate): string {
  if (c.covered === null || c.result !== TAKEN || c.main !== null) return "";
  const sh = c.shares;
  const parts: string[] = [];
  if (sh.taken > 0 && sh.taken < GOAL) parts.push(`撮像済み 約 ${percent(sh.taken)}%`);
  if (sh.waiting > 0 && !(c.manual === TAKEN || c.near)) parts.push(`撮像待ち 約 ${percent(sh.waiting)}%`);
  if (!parts.length) return "";
  return parts.join("・") + (c.gain !== null ? " を除く" : "（範囲全体を出力）");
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
  return [Math.floor((c.base - 1) / BAND), urgency, c.priority, end, created, c.request.name];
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

/** 置き場所がシステムのファイルに足す行: 撮像に入るなら 0、1 回より大きい範囲は撮像ごとに 1、ほかは 1。 */
export function placementRows(p: Placement): number {
  if (!p.isNew) return 0;
  return p.coverage !== null ? p.shots.length : 1;
}

/** 年間上限のチームの配分で数えるチーム: 依頼のチーム、入る撮像（まとめ）があればその撮像の最初の依頼のチーム（なしは ""）。 */
export function teamOf(c: Candidate, p: Placement | null = null): string {
  if (p !== null && p.into !== null && p.into.members.length) return p.into.members[0].request.group || "";
  return c.request.group || "";
}

/** 割り当てがつける注意（割り当てのたびに作り直す）。 */
function manualWarning(w: string): boolean {
  return w.startsWith(OVER) || w.endsWith("（手動で採用）") || w.startsWith(PART) || w.startsWith(SHOT_CLOUD) || w.startsWith(FEW)
    || w.startsWith(QUOTA_OVER) || w.startsWith(USE_OVER) || w.startsWith(OUTAGE_WARNING) || w.startsWith(SYSTEM_WARNING);
}

/** 候補を撮る時刻（ms。大きい範囲は撮像ごと。軌道から）。数え方なら []。 */
export const timesOfCandidate = (c: Candidate): number[] => c.shots.map((s) => s.memberTime(c));

function roomFits(system: ExportSystem, room: Room, category: string, rows: number, scenes: number): boolean {
  const limit = room.limit !== null ? room.limit : system.limit;
  return (limit.count === undefined || room.count + rows <= limit.count)
    && (limit.scenes === undefined || room.scenes + scenes <= limit.scenes)
    && (!rows || !(category in system.quota) || (room.byCategory.get(category) ?? 0) + rows <= system.quota[category]);
}

/** ある時刻にいちばん近いパスの雲量（依頼の範囲の）。付いていなければ null。 */
function cloudNear(ops: readonly Opportunity[], ms: number): number | null {
  const known = ops.filter((o) => o.cloud != null);
  if (!known.length) return null;
  return minBy(known, (o) => Math.abs(o.time - ms))!.cloud ?? null;
}

/** 置き場所のパスの時刻の、依頼の範囲の雲量（大きい範囲は撮像の平均）。 */
function placementCloud(p: Placement, ops: readonly Opportunity[]): number | null {
  const times = p.into !== null ? [p.into.time] : p.shots.map((s) => s.time);
  const values = times.map((t) => cloudNear(ops, t)).filter((v): v is number => v !== null);
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** 雲量の段で比べる（予報なしはどの段より後）。 */
const tenth = (cloud: number | null): number => (cloud === null ? 10 : cloudStep(cloud));

/** 分担の撮像の鍵（衛星とパスの秒）。 */
const passKeyOf = (sat: SatelliteSpec, ms: number): string => `${platformKey(sat)}\n${pyRound(ms / 1000)}`;

export interface AllocateOptions {
  /** 衛星のパス（軌道）。null は数え方だけ。 */
  passes?: Passes | null;
  day?: Day | null;
  quotas?: QuotaBook | null;
  uses?: UseBook | null;
  /** 障害の判定の時刻（ms）。既定はパスを求めた時刻、なければ今。 */
  now?: number;
}

/** 採用しなかった理由がいくつもあるときに言うもの（前のものから）。 */
const WHY_ORDER = [QUOTA, TEAM_QUOTA, USE_DAY, USE_PASS, OVER, BUSY, CLOUDY, GAP, OUTAGE, OFF_CLOCK, NO_PASS];

/** 割り当てをやり直す前に、前の結果を消す（手で決めたことの注意も言い直す）。 */
function clearResult(c: Candidate): void {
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
}

/**
 * 候補をシステムの上限に割り当てる（その場で）。候補を順に返す。passes（衛星の軌道）と day があればその日のパスへ、収まれば 1 回に
 * まとめる。quotas があれば年間上限の残りの中で（渡した分は QuotaBook.spent に）。uses はその日の撮像に結び、使用時間の上限に。
 */
export function allocate(cands: readonly Candidate[], systems: readonly ExportSystem[], sats: readonly SatelliteSpec[],
  o: AllocateOptions = {}): Candidate[] {
  const passes = o.passes ?? null;
  const day = o.day ?? null;
  const bookQuota = o.quotas ?? new QuotaBook();
  bookQuota.reset();
  const clock = passes !== null && passes.now !== null ? passes.now : o.now ?? Date.now();
  const rooms = new Map<string, Room>(systems.map((s) => [s.system, { count: 0, scenes: 0, byCategory: new Map(), limit: dayLimit(s, sats, day, clock) }]));
  const perSat = new Map<string, number>();
  const members = new Map<string, SatelliteSpec[]>(systems.map((s) => [s.system, []]));
  for (const sat of sats) {
    const sys = systemOfSatellite(sat, systems);
    if (sys !== null) members.get(sys.system)!.push(sat);
  }
  const index = new Map<SatelliteSpec, number>(sats.map((s, i) => [s, i]));
  const book = passes !== null && day !== null ? new Book(sats, passes) : null;
  const useBook = o.uses ?? new UseBook();
  useBook.bind(book, sats, systems, passes, day);
  // 分担の撮像は作り直す。手で外したものは外れたまま（見せる）
  const heldParts = cands.filter((c) => c.main !== null && c.manual === HELD);
  const out = ordered(cands.filter((c) => c.main === null));
  const byName = new Map(systems.map((s) => [s.system, s]));
  const times = new Map<string, Candidate[]>();
  const partsOf = new Map<Candidate, Candidate[]>();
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
    c.cells = null;
    c.skip = new Set(heldParts.filter((p) => p.main === c && p.passKey).map((p) => p.passKey!));
  }
  const addHits = (c: Candidate, found: readonly Outage[]) => {
    if (!hits.has(c)) hits.set(c, []);
    hits.get(c)!.push(...found);
  };

  /** 軌道（パス）で割り当てる衛星か。 */
  const orbits = (system: ExportSystem, sat: SatelliteSpec): boolean => book !== null && system.orbit && book.known(index.get(sat) ?? -1);

  /** 衛星がその日にあと何回撮れるか（撮像、数え方なら依頼）。 */
  const left = (system: ExportSystem, sat: SatelliteSpec): number => {
    const most = sat.maxPerDay || 10 ** 6;
    if (orbits(system, sat)) return most - book!.ofPlatform(index.get(sat)!).length;
    return most - (perSat.get(platformKey(sat)) ?? 0);
  };

  /** 年の上限かチームの配分を超えて採用（手動・書き出し済み）したときの注意。 */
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

  /** 置き場所の行（大きい範囲は撮像ごと）・シーン・年の上限をシステムのその日から引く。 */
  const spend = (c: Candidate, system: ExportSystem, sat: SatelliteSpec, p: Placement): void => {
    const room = rooms.get(system.system)!;
    const rows = placementRows(p);
    if (rows) {
      room.count += rows;
      room.byCategory.set(c.request.category, (room.byCategory.get(c.request.category) ?? 0) + rows);
    }
    room.scenes += p.scenes;
    const team = teamOf(c, p);
    quotaCheck(c, sat, p.scenes, team);
    bookQuota.take(sat, p.scenes, team);
  };

  const placed = (c: Candidate, system: ExportSystem, sat: SatelliteSpec, p: Placement, cloud: number | null): void => {
    c.result = TAKEN;
    c.system = system;
    c.satellite = sat;
    c.shots = book!.take(c, p);
    c.coverage = p.coverage;
    c.shotCloud = cloud;
    const noGo = c.noGo;
    if (cloud !== null && noGo !== null && cloud >= noGo && (c.cloud === null || c.cloud < noGo || c.mixed)) {
      // 曇りすぎのパスにしか空きがなく、それでも出す（その日の雲量のことは gather が言う）
      const why = c.near ? "期限間近" : c.manual === TAKEN ? "手動で採用" : "書き出し済み";
      c.warnings.push(`${SHOT_CLOUD}${pyRound(cloud)}%（実施しない雲量 ${pyRound(noGo)}% 以上・${why}のため出力）`);
    }
    c.gain = p.gain;
    c.cells = p.cells;
    spend(c, system, sat, p);
  };

  /** 天気が衛星のパスに効くか: 光学、または任意の光学の衛星。 */
  const weighed = (c: Candidate, sat: SatelliteSpec): boolean => c.weather || (c.mixed && !sat.sar);

  /** 衛星のいちばん雲の少ないパスの雲量の段（数え方ならその日の）。 */
  const sky = (c: Candidate, system: ExportSystem, sat: SatelliteSpec): number => {
    if (!c.weather) return 0;
    if (!orbits(system, sat)) return tenth(c.cloud);
    const told = passes!.of(c.request, day!, index.get(sat)!).filter((x) => x.cloud != null).map((x) => x.cloud!);
    return told.length ? tenth(Math.min(...told)) : 10;
  };

  /** 光学の衛星のいちばん雲の少ないパスの雲量（数え方ならその日の）。分からなければ null。 */
  const clearest = (c: Candidate, system: ExportSystem, sat: SatelliteSpec): number | null => {
    if (!orbits(system, sat)) return c.cloud;
    const told = passes!.of(c.request, day!, index.get(sat)!).filter((x) => x.cloud != null).map((x) => x.cloud!);
    return told.length ? Math.min(...told) : null;
  };

  /** 任意: 光学の衛星のパスがみな曇りすぎ（いちばん雲の少ないパスで実施しない雲量以上）。SAR・予報なしは false。 */
  const overcast = (c: Candidate, system: ExportSystem, sat: SatelliteSpec): boolean => {
    if (!c.mixed || sat.sar) return false;
    const cloud = clearest(c, system, sat);
    return cloud !== null && cloud >= opticalNoGo(c.request);
  };

  /** 前の撮り方のある定点: 衛星のいちばん近いパスがどれだけ前の撮り方に近いか（なければ (0, 0)）。 */
  const alike = (c: Candidate, system: ExportSystem, sat: SatelliteSpec): [number, number] => {
    if (c.lastLook === null || !orbits(system, sat)) return [0, 0];
    const ops = passes!.of(c.request, day!, index.get(sat)!);
    return minBy(ops.map((x) => mismatch(c.lastLook, passLook(x))), (k) => k) ?? [9, 0];
  };

  /** 候補が使えるその衛星のパス（回の間・天気・手で外したもの）。なければ null（why に理由）。 */
  const optionsOf = (c: Candidate, system: ExportSystem, sat: SatelliteSpec, why: Set<string>, forced: boolean): Opportunity[] | null => {
    const i = index.get(sat)!;
    let ops = passes!.of(c.request, day!, i);
    if (c.skip.size) ops = ops.filter((x) => !c.skip.has(passKeyOf(sat, x.time)));
    if (!ops.length) {
      // 障害が外したパスのほかにない（衛星の障害）
      const blocked = passes!.blockedOn(c.request, day!, i);
      if (blocked.length) addHits(c, blocked);
      why.add(blocked.length ? OUTAGE : passes!.offClockOn(c.request, day!, i).length ? OFF_CLOCK : NO_PASS);
      return null;
    }
    // その日の依頼のほかの回: 別のパスで、timesGap 時間以上離す
    const taken = (times.get(c.request.id) ?? []).filter((x) => x.occurrence !== c.occurrence && x.result === TAKEN).flatMap(timesOfCandidate);
    if (taken.length) {
      // 少なくとも 1 分: それより近い同じ衛星の撮像は同じパス
      const gap = Math.max(gapMs(c.request), 60000.0);
      ops = ops.filter((x) => taken.every((t) => Math.abs(x.time - t) >= gap));
      if (!ops.length) {
        why.add(GAP);
        return null;
      }
    }
    const noGo = c.noGo;
    if (weighed(c, sat) && noGo !== null && !(forced || c.near || c.manual === TAKEN)) {
      // パスの時刻に曇りすぎるパスは使わない（予報の届かないものは使う）
      const clear = ops.filter((x) => x.cloud == null || x.cloud < noGo);
      if (!clear.length) {
        if (c.mixed) {
          const told = ops.filter((x) => x.cloud != null).map((x) => x.cloud!);
          c.opticalCloud = told.length ? Math.min(...told) : null;
          c.cloudyKinds = unique([...c.cloudyKinds, sat.kindName]);
        }
        why.add(CLOUDY);
        return null;
      }
      ops = clear;
    }
    return ops;
  };

  /** 範囲の撮像（数・シーン・撮像）がまだシステムのその日・衛星の年の上限・使用時間に収まるか。 */
  const fitsOf = (c: Candidate, system: ExportSystem, sat: SatelliteSpec): Fits => {
    const room = rooms.get(system.system)!;
    return (shots, scenes, made) => roomFits(system, room, c.request.category, shots, scenes)
      && bookQuota.over(sat, scenes, teamOf(c)) === null && useBook.checkShots(system, sat, made) === null;
  };

  /** 候補を衛星のパスに置く。置けたか（why に何が止めたか）。start: 1 回より大きい範囲の撮った点（撮像済み・撮像待ち）。 */
  const byOrbit = (c: Candidate, system: ExportSystem, sat: SatelliteSpec, why: Set<string>, forced = false, start: Uint8Array | null = null): boolean => {
    const i = index.get(sat)!;
    const ops = optionsOf(c, system, sat, why, forced);
    if (ops === null) return false;
    const told = passes!.of(c.request, day!, i);
    const joins = start === null ? book!.joins(c, i, ops, system.merge, system.mergeMargin) : [];
    let options = [...joins, ...book!.newShots(c, i, ops, forced, start, fitsOf(c, system, sat))];
    const clouds = new Map<Placement, number | null>();
    if (weighed(c, sat)) for (const p of options) clouds.set(p, placementCloud(p, told));
    const last = c.lastLook;
    const limit = limited(system.useTime);
    if (weighed(c, sat) || last !== null || limit) {
      // 雲の少ないほうから（10 % の段）。段の中では、使用時間の上限のある衛星はパスを伸ばさないほう（秒の整数）、定点は前の画像と
      // 同じ撮り方のパス（同じ方向・観測方向、次に入射角の近さ）。そのあとは前のとおり（撮像済みの撮像へ、次に角度の小さいほう）
      const looks = new Map<Placement, [number, number]>();
      if (last !== null) for (const p of options) looks.set(p, mismatch(last, lookOf(p)));
      const grows = new Map<Placement, number>();
      if (limit) for (const p of options) grows.set(p, pyRound(useBook.growth(system, sat, p)));
      options = sortedBy(options, (p) => [p.busy, clouds.size ? tenth(clouds.get(p) ?? null) : 0, grows.get(p) ?? 0, looks.get(p) ?? [0, 0]]);
    }
    const room = rooms.get(system.system)!;
    for (const p of options) {
      if (p.busy && !forced) {
        why.add(BUSY);
        continue;
      }
      const fits = roomFits(system, room, c.request.category, placementRows(p), p.scenes);
      if (!fits && !forced) {
        why.add(OVER);
        continue;
      }
      const held = bookQuota.over(sat, p.scenes, teamOf(c, p));
      if (!forced && held !== null) {
        why.add(held.reason);
        continue;
      }
      const over = useBook.check(system, sat, p);
      if (over !== null && !forced) {
        why.add(over[0]);
        continue;
      }
      placed(c, system, sat, p, clouds.get(p) ?? null);
      if (over !== null) c.warnings.push(UseBook.warning(sat, over));
      if (p.busy) c.warnings.push(`${BUSY}（手動で採用）`);
      else if (!fits) c.warnings.push("枠超過（手動で採用）");
      return true;
    }
    // 入るパスがない（届くところ・角度）か、衛星に時間のあるパスがない
    if (!options.length) why.add(book!.sawBusy ? BUSY : NO_PASS);
    return false;
  };

  const sortedAble = (c: Candidate, system: ExportSystem, able0: readonly SatelliteSpec[]): SatelliteSpec[] => {
    let able = [...able0];
    if (c.request.satellites.length) {
      // Python の {n: i}（同じ名前は後のほうの番号）
      const order = new Map<string, number>();
      c.request.satellites.forEach((n, i) => order.set(n, i));
      // 任意: 曇りの光学の衛星はほかの後（次に名前のある SAR が撮る）
      able = sortedBy(able, (s) => [overcast(c, system, s), Math.min(order.get(s.name) ?? 99, order.get(s.id) ?? 99)]);
    } else {
      // 光学: 雲の少ないパスのある衛星から（段）、次に分解能の細かいもの。任意: 曇りの光学は SAR の後。定点: 前の画像の衛星（モード）を
      // 先に、次に同じ撮り方のパスのあるもの（雲の後）。低い優先度: 年間上限のペースより先行のモードは後（雲の後）
      const key = (s: SatelliteSpec, paced = false): Key => [
        sky(c, system, s), overcast(c, system, s), paced && bookQuota.ahead(s) !== null, satelliteRank(c.lastLook, s), alike(c, system, s),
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

  /** 1 回より大きい範囲の撮像が除く点（撮像済み・撮像待ち）。なければ null。 */
  const startOf = (c: Candidate): Uint8Array | null => {
    if (book === null) return null;
    const outlines = outlinesFor(c);
    if (!outlines.length) return null;
    const cells = book.cellsOf(c.request, outlines);
    return cells !== null && cells.some((v) => v) ? cells : null;
  };

  /** 書き出し済み・手で選んだシステム（と衛星）へ。 */
  const fitPinned = (c: Candidate, pinned: readonly string[], start: Uint8Array | null): void => {
    const req = c.request;
    const system = byName.get(pinned[0])!;
    const choices = c.able.get(system.system)?.length ? c.able.get(system.system)! : members.get(system.system)!;
    const sat = choices.find((s) => pinned[1] === s.name || pinned[1] === s.id) ?? (choices.length ? choices[0] : null);
    if (sat !== null && orbits(system, sat) && byOrbit(c, system, sat, new Set(), true, start)) {
      c.warnings = c.warnings.filter((w) => !manualWarning(w));
      return;
    }
    const [across, along] = sat !== null && (req.modes.length || req.satellites.length) ? [sat.swath, sat.length] : system.sceneKm;
    counted(c, system, sat, scenesOf(req, across, along));
  };

  /** 軌道を使わない衛星（数え方）に割り当てる。割り当てたか（だめなら why に理由）。 */
  const byCount = (c: Candidate, system: ExportSystem, sat: SatelliteSpec, why: Set<string>): boolean => {
    const req = c.request;
    const stop = daySpan !== null ? stopped(sat, daySpan[0], daySpan[1], clock) : null;
    if (stop !== null) {
      // 数え方: その日のどこかで障害が撮像を止める衛星は使わない
      addHits(c, [stop]);
      why.add(OUTAGE);
      return false;
    }
    if (overcast(c, system, sat) && !(c.near || c.manual === TAKEN)) {
      // 任意・数え方: 曇りの日の光学の衛星は SAR に譲る
      c.opticalCloud = c.cloud;
      c.cloudyKinds = unique([...c.cloudyKinds, sat.kindName]);
      why.add(CLOUDY);
      return false;
    }
    const [across, along] = req.modes.length || req.satellites.length ? [sat.swath, sat.length] : system.sceneKm;
    const scenes = scenesOf(req, across, along);
    const used = perSat.get(platformKey(sat)) ?? 0;
    if (!((!sat.maxPerDay || used + 1 <= sat.maxPerDay) && roomFits(system, rooms.get(system.system)!, req.category, 1, scenes))) {
      why.add(OVER);
      return false;
    }
    const stoppedBy = bookQuota.over(sat, scenes, teamOf(c))?.reason ?? useBook.checkCounted(system, sat, scenes)?.[0];
    if (stoppedBy !== undefined) {
      why.add(stoppedBy);
      return false;
    }
    counted(c, system, sat, scenes);
    return true;
  };

  /** 手動で採用: 空きがなくても最初の衛星へ。 */
  const force = (c: Candidate, system: ExportSystem, sat: SatelliteSpec, start: Uint8Array | null): void => {
    if (orbits(system, sat) && byOrbit(c, system, sat, new Set(), true, start)) return;
    counted(c, system, sat, scenesOf(c.request, system.sceneKm[0], system.sceneKm[1]));
    c.warnings.push(orbits(system, sat) ? `${NO_PASS}（手動で採用）` : "枠超過（手動で採用）");
  };

  /** 任意で SAR へ: 雲のために見送った光学の衛星（kindText）。 */
  const noteCloudy = (c: Candidate, system: ExportSystem, able: readonly SatelliteSpec[]): void => {
    const over = able.filter((s) => overcast(c, system, s));
    const told = over.map((s) => clearest(c, system, s)).filter((t): t is number => t !== null);
    c.opticalCloud = told.length ? Math.min(...told) : c.opticalCloud;
    c.cloudyKinds = unique([...c.cloudyKinds, ...over.map((s) => s.kindName)]);
  };

  /** 1 つのシステムの衛星を試す順に。採用したか。 */
  const fitSystem = (c: Candidate, system: ExportSystem, why: Set<string>, start: Uint8Array | null): boolean => {
    const able = sortedAble(c, system, c.able.get(system.system)!);
    for (const sat of able) if (orbits(system, sat) ? byOrbit(c, system, sat, why, false, start) : byCount(c, system, sat, why)) break;
    if (c.result !== TAKEN && c.manual === TAKEN) force(c, system, able[0], start);
    if (c.result !== TAKEN) return false;
    if (c.held) c.warnings.push(`${c.held}（手動で採用）`);
    if (c.mixed && c.satellite?.sar) noteCloudy(c, system, able);
    return true;
  };

  const fitOne = (c: Candidate): void => {
    clearResult(c);
    const req = c.request;
    c.able = new Map();
    for (const system of systemsFor(req, systems)) {
      const able = members.get(system.system)!.filter((s) => whyNot(req, s) === null);
      if (able.length) c.able.set(system.system, able);
    }
    const start = startOf(c);
    if (c.pinned && byName.has(c.pinned[0])) {
      fitPinned(c, c.pinned, start);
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
    const why = new Set<string>();
    const tried = systemsFor(req, systems).filter((s) => c.able.has(s.system));
    if (!tried.some((system) => fitSystem(c, system, why, start))) c.reason = tried.length ? WHY_ORDER.find((x) => why.has(x)) ?? OVER : NO_SYSTEM;
  };

  const fit = (c: Candidate): void => {
    hits.delete(c);
    fitOne(c);
    if (c.reason === OUTAGE) c.reason = outageReason(hits.get(c) ?? [], clock);
    if (c.result === TAKEN && c.satellite !== null && daySpan !== null) {
      // その日に障害のある衛星（パスの外、計算が使わないもの）: 言う
      const warning = warningOf(c.satellite, daySpan[0], daySpan[1], clock);
      if (warning) c.warnings.push(warning);
    }
  };

  /**
   * 衛星が一部しか撮らない 1 回より大きい範囲: システムのほかの衛星（機体ごとに 1 モード、候補の試す順）がパスを足し、まだのところを
   * GOAL まで（分担）。どれも自分の間隔と日、システムはその日、年の上限はその年を守る。
   */
  const share = (c: Candidate): void => {
    const system = c.system;
    if (book === null || system === null || !system.share || c.cells === null || c.coverage === null || c.coverage >= GOAL || c.satellite === null) return;
    const used = new Set([platformKey(c.satellite)]);
    for (const sat of sortedAble(c, system, c.able.get(system.system) ?? [])) {
      if (c.coverage! >= GOAL) break;
      const key = platformKey(sat);
      if (used.has(key) || !orbits(system, sat)) continue;
      const ops = optionsOf(c, system, sat, new Set(), false);
      if (!ops || !ops.length) continue;
      const got: Placement[] = book.newShots(c, index.get(sat)!, ops, false, c.cells, fitsOf(c, system, sat)).filter((x) => !x.busy);
      if (!got.length || !got[0].shots.length) continue;
      const p: Placement = got[0];
      used.add(key);
      c.shots.push(...book.take(c, p));
      c.cells = p.cells;
      c.coverage = p.coverage;
      spend(c, system, sat, p);
    }
  };

  /**
   * 1 回より大きい範囲の撮像を、それぞれ自分の行に: 自分の衛星の最初の撮像は候補に（分担 1）、ほかは時刻の順に分担 2…
   * （それぞれその衛星とパスで）。
   */
  const explode = (c: Candidate): void => {
    if (c.result !== TAKEN || c.gain === null || !c.shots.length) return;
    const mine = c.satellite !== null ? index.get(c.satellite) ?? -1 : -1;
    const own = c.shots.filter((s) => s.sat === mine);
    const head = minBy(own.length ? own : c.shots, (s) => s.time)!;
    const rest = sortedBy(c.shots.filter((s) => s !== head), (s) => s.time);
    c.part = 1;
    c.parts = 1 + rest.length;
    c.shots = [head];
    c.gain = head.gain;
    if (weighed(c, c.satellite!)) c.shotCloud = cloudNear(passes!.of(c.request, day!, head.sat), head.time);
    const parts: Candidate[] = [];
    rest.forEach((shot, k) => {
      const sat = sats[shot.sat];
      const p = new Candidate(c.request, {
        cloud: c.cloud, weather: c.weather, mixed: c.mixed, timed: c.timed, near: c.near, carried: c.carried, occurrence: c.occurrence,
        first: c.first, main: c, covered: c.covered, shares: c.shares,
      });
      p.result = TAKEN;
      p.system = c.system;
      p.satellite = sat;
      p.able = c.able;
      p.shots = [shot];
      p.part = k + 2;
      p.parts = c.parts;
      p.gain = shot.gain;
      p.coverage = c.coverage;
      p.passKey = passKeyOf(sat, shot.time);
      p.warnings = c.warnings.filter((w) => !manualWarning(w));
      if (weighed(c, sat)) p.shotCloud = cloudNear(passes!.of(c.request, day!, shot.sat), shot.time);
      shot.members = [p];
      parts.push(p);
    });
    partsOf.set(c, parts);
    times.get(c.request.id)!.push(...parts);
    if (c.coverage !== null && c.coverage < GOAL) {
      // 空きのあった衛星すべてでも目標に届かない（前に撮った分を含む）
      const before = outlinesFor(c).length ? "（撮像済み・撮像待ちを含む）" : "";
      for (const x of [c, ...parts]) x.warnings.push(`${PART}${percent(c.coverage)}%${before}`);
    }
  };

  // ほかのシステムに書き出し済みのものを先に: 前に何が来ても、そこの空きを持つ
  const isPinned = (c: Candidate) => c.pinned !== null && byName.has(c.pinned[0]);
  for (const c of [...out.filter(isPinned), ...out.filter((c) => !isPinned(c))]) {
    fit(c);
    if (c.result === TAKEN) {
      share(c);
      explode(c);
    }
  }
  for (const c of out) {
    if (c.result === TAKEN && c.shots.length) c.scenes = c.member ? 0 : c.shots.reduce((a, s) => a + s.frames, 0);
  }
  for (const same of times.values()) {
    const need = timesOf(same[0].request)[0];
    const got = same.filter((c) => c.result === TAKEN);
    const n = new Set(got.map((c) => c.occurrence)).size;
    // 日に要る回数より少ない: 入る分は出す（取れる分だけ出す）
    if (got.length && n < need) for (const c of got) c.warnings.push(`${FEW}${n}/${need} 回）`);
  }
  const result: Candidate[] = [];
  for (const c of out) {
    result.push(c);
    for (const p of partsOf.get(c) ?? []) {
      p.scenes = p.shots.reduce((a, s) => a + s.frames, 0);
      result.push(p);
    }
    if (c.result === TAKEN) {
      // 手で外した撮像: もう一度入れられるよう見せる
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
    // 衛星を使う時刻（その日の撮像がみな入ったあとのパスの計）と、パスの番号
    c.useText = c.result === TAKEN && c.system !== null && limited(c.system.useTime) ? useBook.shotText(c.shots) : "";
    c.passId = c.result === TAKEN && c.shots.length ? useBook.passOf(c.shots[0]) : "";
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

export const satelliteName = (c: Candidate): string => (c.satellite ? satelliteLabel(c.satellite) : "");

/** まとめた依頼の見せ方: 「まとめ 3 件（…）」か「まとめ（「…」の撮像に同乗）」。 */
export function mergeText(c: Candidate): string {
  if (!c.merged) return "";
  const lead = c.lead!;
  if (c.member) return `まとめ（「${lead.request.name || lead.request.id}」の撮像に同乗）`;
  const together = c.together;
  const others = together.filter((m) => m.key !== c.key).map((m) => m.request.name || m.request.id);
  return `まとめ ${together.length} 件（${others.join("・")} と 1 回の撮像）`;
}

/** 画面の時刻「14:05」（日本時間）。 */
export function timeText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const { hour, minute } = jstClock(ms);
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/** 候補の雲量がどこから来たか（計算の吹き出し）。 */
export function cloudTip(c: Candidate): string {
  if (c.mixed) {
    const noGo = pyRound(opticalNoGo(c.request));
    const cloudy = cloudyNames(c);
    const head = `種別「任意」: 雲量は${cloudy}のパスのみに適用し、${noGo}% 以上の${cloudy}のパスは使用しない（${clearNames(c)} には適用しない）`;
    if (c.forecast === null) return c.satellite !== null && c.satellite.sar ? head : head + "。雲量予報なし";
    return head + "。" + (c.shotCloud !== null ? "撮像時刻の予報" : c.timed ? `最も雲の少ない${cloudy}のパスの予報` : "日中（地方時 9〜15 時）の平均");
  }
  if (!c.weather) return "";
  if (c.forecast === null) return "雲量予報なし";
  const how = "前後の予報を時刻の近さで按分、範囲の格子点の平均";
  if (c.shotCloud !== null && c.planned !== null) {
    let text = `撮像時刻 ${timeText(c.planned)} の予報（${how}）`;
    if (c.timed && c.cloud !== null && pyRound(c.cloud) !== pyRound(c.shotCloud)) {
      text += `。この日最も雲の少ないパスは ${pyRound(c.cloud)}%（優先度の 1 の位はこちら）`;
    }
    return text;
  }
  if (c.timed) return `この日最も雲の少ないパスの撮像時刻の予報（${how}）`;
  return "日中（地方時 9〜15 時）の平均（軌道による割り当ての対象外の衛星）";
}

/** 依頼を撮るパス（計算の吹き出し）: 時刻・角度・方向・シーン。 */
export function passText(c: Candidate): string {
  if (!c.shots.length) return "";
  const shot = c.shots[0];
  const look = shot.look;
  const parts = [`${timeText(c.planned)}（日本時間）`, `オフナディア角 ${look.offNadir.toFixed(1)}°`, `入射角 ${look.incidence.toFixed(1)}°`,
    shot.ascending ? "昇交" : "降交", `${shot.side}観測`, `連続 ${shot.frames} シーン`];
  if (c.shots.length > 1) parts.push(`他に ${c.shots.length - 1} 回の撮像`);
  if (c.coverage !== null) parts.push(`範囲の約 ${pyRound(c.coverage * 100)}%`);
  if (c.useText) parts.push(c.useText);
  return parts.join("・");
}
