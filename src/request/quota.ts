// 年間撮像上限（MIKAGE の mikage/core/request/quota.py のうち、読み込んだ表から日次の計算までのところを移したもの）。
// 上限は表（TBL_IMAGING_QUOTA）の行: センサー（とモード、空は全モード）・年の枚数（空は上限なし、数えるだけ）・年の始まりの月・
// 当初の消費枚数（数え始める日より前）。使った枚数はショット（TBL_REQUEST_SHOT）ごとに: 撮像済みはそのシーン数（数えない枚数を除く）、
// 出して決まっていないもの（見込み）は残りから引く、未撮像・不採用は数えない。ペース配分（低い優先度は先行しているモードを後回し）と
// チームの配分（各チームの配分、なければ上のチーム、なければ未配分から使う）も同じ。DOM なし。
import { type Day, addDays, dayOf, dayOfText, dayParts, daysBetween, jstDay, plain, pyRound, text } from "./py";
import type { SatelliteSpec } from "./plan";
import { type TeamShare, UNSHARED_WORD, shareIs, teamKey, whole } from "./shares";

/** 見送りの理由: 撮れるモードすべての年の枚数を使い切った。 */
export const QUOTA = "年間上限（残りの枚数なし）";
/** 見送りの理由: 撮れるモードすべてで、チームの配分（または未配分）を使い切った。 */
export const TEAM_QUOTA = "年間上限（チームの配分の残りなし）";
/** 手動で上限を超えて採用したときの注意の頭。 */
export const QUOTA_OVER = "年間上限を超える（";
export const USED = "撮像済み";
export const PENDING = "見込み";
export const MISSED = "未撮像";
export const REJECTED = "不採用";
export const NO_ROWS = "履歴なし";
/** 残りがこの割合を切ると「少ない」。 */
export const LOW_SHARE = 0.1;
/** ペース配分: 年の経った割合のこの倍より多く使っている上限はペースより先行。 */
export const PACE_AHEAD = 1.1;
/** 年の経った割合の下限（最初の月はペースを言わない）。 */
export const PACE_FLOOR = 1 / 12;
/** 出力優先度がこれより大きい（低・最低）依頼は、ペースどおりのモードを先に。 */
export const PACE_FROM = 600;

/** 出力履歴の行（日次の計算と年間上限が読むところ）。 */
export interface HistoryRow {
  day: string;
  requestId: string;
  result: string;
  captured: string;
  adoption: string;
  boostDone: number;
  shotId: string;
}

/** ショットの行（年間上限が読むところ）。 */
export interface ShotRow {
  shotId: string;
  /** JST の日 "2026-11-08"。 */
  day: string;
  satellite: string;
  passTime: number | null;
  scenes: number | null;
  requestId: string;
  sensor: string;
  mode: string;
  captured: string;
  uncounted: number | null;
  /** 数える先のチーム（"" はなし）。 */
  team: string;
}

// ---------------------------------------------------------------- 年

/** 上限の 1 年: first から end の前の日まで。 */
export interface Window {
  first: Day;
  end: Day;
}

/** 日（か「2026-11-12」の文字）がその年に入るか。 */
export function windowHas(w: Window, day: unknown): boolean {
  const t = text(day).slice(0, 10);
  return Boolean(t) && w.first <= t && t < w.end;
}

/** 「2026/9/1〜2027/8/31」。 */
export function windowText(w: Window): string {
  const [ay, am, ad] = dayParts(w.first);
  const [by, bm, bd] = dayParts(addDays(w.end, -1));
  return `${ay}/${am}/${ad}〜${by}/${bm}/${bd}`;
}

/** 日が入る上限の年（start_month の 1 日から）。 */
export function windowOf(day: Day, startMonth = 1): Window {
  const m = startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  const [y, mo] = dayParts(day);
  const year = mo >= m ? y : y - 1;
  return { first: dayOf(year, m, 1), end: dayOf(year + 1, m, 1) };
}

// ---------------------------------------------------------------- 上限

/** 上限の表の 1 行。 */
export interface Quota {
  sensor: string;
  /** モード。"" はセンサーの全モード。 */
  mode: string;
  /** 年の枚数。null は上限なし（数えるだけ）。 */
  limit: number | null;
  startMonth: number;
  initialUsed: number;
  countFrom: Day | null;
  note: string;
  objectId: number | null;
}

/** 「WV110（パンシャープン）」「WV110（全モード）」。 */
export const quotaLabel = (q: Quota): string => `${q.sensor}（${q.mode || "全モード"}）`;

/** センサーのモードの枚数がこの上限に数えられるか（センサーか衛星の名前、モード。英数字で比べる）。 */
export function quotaMatches(q: Quota, sensor: unknown, mode: unknown, ...names: unknown[]): boolean {
  const keys = new Set([sensor, ...names].map(plain));
  keys.delete("");
  if (!keys.has(plain(q.sensor))) return false;
  return !q.mode || plain(q.mode) === plain(mode);
}

export const quotaMatchesSatellite = (q: Quota, sat: SatelliteSpec): boolean => quotaMatches(q, sat.sensor, sat.mode, sat.name, sat.id);
export const quotaMatchesShot = (q: Quota, shot: ShotRow): boolean => quotaMatches(q, shot.sensor, shot.mode, shot.satellite);

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** 日付の値の日（ms の日時は JST の日、「2026-11-12」の文字）。読めなければ null。 */
export function dayOfValue(v: unknown): Day | null {
  if (isNumber(v)) return jstDay(v);
  return dayOfText(v);
}

/** 行の値（表の名前で）の上限。センサーがなければ null。 */
export function quotaOf(a: Record<string, unknown>, f: Record<string, string>, oid = "OBJECTID"): Quota | null {
  const sensor = text(a[f.sensor]).trim();
  if (!sensor) return null;
  const month = whole(a[f.startMonth]);
  return {
    sensor, mode: text(a[f.mode]).trim(), limit: whole(a[f.limit]),
    startMonth: month !== null && month >= 1 && month <= 12 ? month : 1,
    initialUsed: whole(a[f.initialUsed]) || 0, countFrom: dayOfValue(a[f.countFrom]), note: text(a[f.note]).trim(),
    objectId: isNumber(a[oid]) ? Math.trunc(a[oid] as number) : null,
  };
}

/** 表の行の上限（センサー、モードの順）。使えないところは problems に。 */
export function quotasOf(rows: Iterable<Record<string, unknown>>, f: Record<string, string>, problems: string[] = [], oid = "OBJECTID"): Quota[] {
  const out: Quota[] = [];
  const seen = new Set<string>();
  for (const a of rows) {
    const q = quotaOf(a, f, oid);
    if (q === null) continue;
    const month = a[f.startMonth];
    if (text(month).trim() && q.startMonth !== whole(month)) {
      problems.push(`年間撮像上限「${quotaLabel(q)}」の年の開始月は 1〜12 で指定（1 月として集計）`);
    }
    if (q.initialUsed && q.countFrom === null) {
      problems.push(`年間撮像上限「${quotaLabel(q)}」の当初の消費枚数には集計の開始日が必要（当初の消費枚数は集計対象外）`);
      q.initialUsed = 0;
    }
    const key = `${plain(q.sensor)}\n${plain(q.mode)}`;
    if (seen.has(key)) problems.push(`年間撮像上限「${quotaLabel(q)}」の行が 2 つ以上（両方の上限を適用）`);
    seen.add(key);
    out.push(q);
  }
  const k = (q: Quota) => [q.sensor.toLowerCase(), q.mode !== "" ? 1 : 0, q.mode.toLowerCase()] as const;
  return out.map((q, i) => ({ q, i })).sort((p, r) => {
    const a = k(p.q), b = k(r.q);
    return (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0) || a[1] - b[1] || (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0) || p.i - r.i;
  }).map((x) => x.q);
}

// ---------------------------------------------------------------- 年が使った枚数

/** ショットがどうなったか（その SHOT_ID の出力履歴の行、なければショットの CAPTURED）。 */
export function shotState(shot: ShotRow, rows: readonly HistoryRow[] = [], looked = true): string {
  const taken = rows.filter((r) => r.result === "採用");
  if (!taken.length) {
    const settled = shot.captured === "撮像済み" ? USED : shot.captured === "未撮像" ? MISSED : null;
    return settled || (looked && !rows.length ? NO_ROWS : rows.length ? REJECTED : PENDING);
  }
  if (taken.some((r) => r.captured === "撮像済み")) return USED;
  if (taken.every((r) => r.captured === "未撮像" || r.adoption === "不採用")) return taken.some((r) => r.captured === "未撮像") ? MISSED : REJECTED;
  return PENDING;
}

/** 上限の年のショット 1 つと、それが数えるもの。 */
export interface ShotUse {
  shot: ShotRow;
  state: string;
  rows: HistoryRow[];
  replanned: boolean;
  team: string;
  pool: string;
}

const shotScenes = (u: ShotUse) => Math.max(0, u.shot.scenes || 0);
const shotUncounted = (u: ShotUse) => Math.min(shotScenes(u), u.shot.uncounted || 0);
const shotCounted = (u: ShotUse) => shotScenes(u) - shotUncounted(u);

/** チームの枚数が数えられる先: 配分のあるそのチーム、なければ配分のある近い上のチーム、なければ ""（未配分）。 */
export function poolTeam(team: string, shared: Map<string, string>, parents: Record<string, string>): string {
  let key = teamKey(team);
  const seen = new Set<string>();
  while (key && !seen.has(key)) {
    if (shared.has(key)) return shared.get(key)!;
    seen.add(key);
    key = teamKey(parents[key] ?? "");
  }
  return "";
}

/** あるチームの配分（または未配分、team ""）の使った枚数と残り。 */
export class TeamUse {
  used = 0;
  pending = 0;
  uncounted = 0;
  shots: ShotUse[] = [];
  readonly reason = TEAM_QUOTA;
  constructor(readonly team: string, readonly share: number, readonly quotaLabel = "") {}
  /** 「第1班の配分」「未配分」。 */
  get word(): string {
    return this.team ? `${this.team}の配分` : UNSHARED_WORD;
  }
  get remaining(): number {
    return this.share - this.used - this.pending;
  }
}

/** ある上限の年の使った枚数と残り。 */
export class Usage {
  initial = 0;
  used = 0;
  uncounted = 0;
  shots: ShotUse[] = [];
  /** チームの配分（チーム → 枚数）。{} は配分なし。 */
  shares = new Map<string, number>();
  teams: TeamUse[] = [];
  parents: Record<string, string> = {};
  readonly reason = QUOTA;
  constructor(readonly quota: Quota, readonly window: Window, public pending = 0) {}

  poolName(team: string): string {
    return poolTeam(team, new Map([...this.shares.keys()].map((t) => [teamKey(t), t])), this.parents);
  }
  /** チームの枚数が数えられる先（配分がなければ null）。 */
  poolOf(team: string | null): TeamUse | null {
    if (!this.teams.length || team === null) return null;
    const key = teamKey(this.poolName(team));
    return this.teams.find((p) => teamKey(p.team) === key) ?? this.teams[this.teams.length - 1];
  }
  get consumed(): number {
    return this.initial + this.used;
  }
  /** 残り（見込みを引く）。上限なしは null。超えると 0 未満。 */
  get remaining(): number | null {
    if (this.quota.limit === null) return null;
    return this.quota.limit - this.consumed - this.pending;
  }
  /** day の終わりまでに経った年の割合（0〜1）。 */
  elapsed(day: Day): number {
    const days = daysBetween(this.window.end, this.window.first);
    const gone = daysBetween(day, this.window.first) + 1;
    return days > 0 ? Math.min(1, Math.max(0, gone / days)) : 1;
  }
  /** ペース: 使った割合 ÷ 年の経った割合（少なくとも PACE_FLOOR）。上限なしは null。 */
  pace(day: Day, spent = 0): number | null {
    if (!this.quota.limit) return null;
    const used = (this.consumed + this.pending + spent) / this.quota.limit;
    return used / Math.max(this.elapsed(day), PACE_FLOOR);
  }
  ahead(day: Day, spent = 0): boolean {
    const p = this.pace(day, spent);
    return p !== null && p > PACE_AHEAD;
  }
  /** このペースで上限に届く日（年の中でなければ null）。 */
  runsOut(day: Day, spent = 0): Day | null {
    if (!this.quota.limit) return null;
    const used = this.consumed + this.pending + spent;
    const gone = Math.max(1, daysBetween(day, this.window.first) + 1);
    if (used <= 0) return null;
    const at = addDays(this.window.first, Math.ceil(this.quota.limit / (used / gone)) - 1);
    return at < this.window.end ? at : null;
  }
  /** 「年の 40% が過ぎて上限の 52% を使用（見込み込み）・このままだと 2027/6/12 ごろ上限」。 */
  paceText(day: Day, spent = 0): string {
    if (!this.quota.limit) return "";
    const used = (this.consumed + this.pending + spent) / this.quota.limit;
    let t = `年の ${pyRound(this.elapsed(day) * 100)}% が過ぎて上限の ${pyRound(used * 100)}% を使用（見込み込み）`;
    const out = this.runsOut(day, spent);
    if (out !== null && used < 1) {
      const [y, m, d] = dayParts(out);
      t += `・現在のペースでは ${y}/${m}/${d} 頃に上限へ到達`;
    }
    return t;
  }
  low(spent = 0): boolean {
    const left = this.remaining;
    return left !== null && left - spent <= this.quota.limit! * LOW_SHARE;
  }
  /** 「WV110（パン）: 年間 500 枚のうち 消費 380（当初 300）・見込み 20・今回 15・残り 85（2026/9/1〜2027/8/31）」。 */
  text(spent = 0): string {
    const parts = [`消費 ${this.consumed}` + (this.initial ? `（当初 ${this.initial}）` : "")];
    if (this.pending) parts.push(`見込み ${this.pending}`);
    if (spent) parts.push(`今回 ${spent}`);
    if (this.uncounted) parts.push(`除外 ${this.uncounted}`);
    if (this.quota.limit === null) return `${quotaLabel(this.quota)}: 上限なし・${parts.join("・")}（${windowText(this.window)}）`;
    const left = this.remaining! - spent;
    parts.push(left >= 0 ? `残り ${left}` : `${-left} 枚超過`);
    return `${quotaLabel(this.quota)}: 年間 ${this.quota.limit} 枚のうち ${parts.join("・")}（${windowText(this.window)}）`;
  }
}

export interface UsageOptions {
  rows?: Map<string, HistoryRow[]>;
  replanned?: [string, string] | null;
  extra?: number;
  looked?: boolean;
  shares?: Map<string, number> | null;
  parents?: Record<string, string>;
  order?: Record<string, number>;
  teamsOf?: Record<string, string>;
  teamExtra?: Record<string, number>;
}

/** ある上限の年が使った枚数（Python の usage_of）。 */
export function usageOf(quota: Quota, window: Window, shots: readonly ShotRow[], o: UsageOptions = {}): Usage {
  const rows = o.rows ?? new Map<string, HistoryRow[]>();
  const looked = o.looked ?? true;
  const u = new Usage(quota, window, o.extra ?? 0);
  const start = quota.countFrom !== null && windowHas(window, quota.countFrom) ? quota.countFrom : null;
  if (start !== null) u.initial = quota.initialUsed;
  if (o.shares && o.shares.size && quota.limit !== null) {
    u.shares = new Map(o.shares);
    u.parents = { ...(o.parents ?? {}) };
    const places = o.order ?? {};
    const pools = [...o.shares].map(([t, n]) => new TeamUse(t, n, quotaLabel(quota)))
      .map((p, i) => ({ p, i }))
      .sort((a, b) => {
        const pa = places[teamKey(a.p.team)] ?? Infinity, pb = places[teamKey(b.p.team)] ?? Infinity;
        const fa = a.p.team.toLowerCase(), fb = b.p.team.toLowerCase();
        return (pa < pb ? -1 : pa > pb ? 1 : 0) || (fa < fb ? -1 : fa > fb ? 1 : 0) || a.i - b.i;
      }).map((x) => x.p);
    let total = 0;
    for (const n of o.shares.values()) total += n;
    u.teams = [...pools, new TeamUse("", quota.limit - u.initial - total, quotaLabel(quota))];
    for (const p of u.teams) p.pending = (o.teamExtra ?? {})[teamKey(p.team)] ?? 0;
  }
  for (const shot of shots) {
    if (!windowHas(window, shot.day) || !quotaMatchesShot(quota, shot)) continue;
    if (start !== null && shot.day.slice(0, 10) < start) continue;
    const mine = rows.get(shot.shotId) ?? [];
    const use: ShotUse = { shot, state: shotState(shot, mine, looked), rows: [...mine], replanned: false, team: "", pool: "" };
    use.team = shot.team || (o.teamsOf ?? {})[shot.requestId] || "";
    const pool = u.poolOf(use.team);
    use.pool = pool !== null ? pool.team : "";
    u.shots.push(use);
    if (pool !== null) pool.shots.push(use);
    if (use.state === USED) {
      u.used += shotCounted(use);
      u.uncounted += shotUncounted(use);
      if (pool !== null) {
        pool.used += shotCounted(use);
        pool.uncounted += shotUncounted(use);
      }
    } else if (use.state === PENDING) {
      const r = o.replanned;
      if (r && r[0] <= shot.day.slice(0, 10) && shot.day.slice(0, 10) <= r[1]) {
        use.replanned = true;
        continue;
      }
      u.pending += shotCounted(use);
      if (pool !== null) pool.pending += shotCounted(use);
    }
  }
  u.shots = u.shots.map((s, i) => ({ s, i })).sort((a, b) => {
    const x = a.s.shot, y = b.s.shot;
    return (x.day < y.day ? -1 : x.day > y.day ? 1 : 0) || (x.passTime || 0) - (y.passTime || 0)
      || (x.shotId < y.shotId ? -1 : x.shotId > y.shotId ? 1 : 0) || a.i - b.i;
  }).map((x) => x.s);
  return u;
}

/** handed（シミュレーションの前の日が出した枚数）の鍵: (上限の番号, 年の最初の日[, チーム])。 */
export const handedKey = (index: number, first: Day, team?: string): string =>
  team === undefined ? `${index}\n${first}` : `${index}\n${first}\n${team}`;

/** 表から 1 度に読んだ上限とその年のショット（Python の QuotaData）。 */
export class QuotaData {
  quotas: Quota[] = [];
  shots: ShotRow[] = [];
  /** SHOT_ID → 出力履歴の行（ショットの層で決まっていないもの）。 */
  rows = new Map<string, HistoryRow[]>();
  looked = true;
  problems: string[] = [];
  shares: TeamShare[] = [];
  parents: Record<string, string> = {};
  order: Record<string, number> = {};
  requestTeams: Record<string, string> = {};

  /** ある上限の年のチームの配分（チーム → 枚数、チームの順）。 */
  sharesOf(quota: Quota, window: Window): Map<string, number> {
    const found = this.shares.filter((s) => shareIs(s, quota.sensor, quota.mode, window.first))
      .map((s, i) => ({ s, i }))
      .sort((a, b) => {
        const pa = this.order[teamKey(a.s.team)] ?? Infinity, pb = this.order[teamKey(b.s.team)] ?? Infinity;
        const fa = a.s.team.toLowerCase(), fb = b.s.team.toLowerCase();
        return (pa < pb ? -1 : pa > pb ? 1 : 0) || (fa < fb ? -1 : fa > fb ? 1 : 0) || a.i - b.i;
      });
    const out = new Map<string, number>();
    for (const { s } of found) out.set(s.team, s.share);
    return out;
  }

  /** day の各上限の年（limited なら上限のあるものだけ）。extra: handedKey → 枚数。 */
  usages(day: Day, replanned: [string, string] | null = null, extra: Map<string, number> = new Map(), limited = false): Usage[] {
    const out: Usage[] = [];
    this.quotas.forEach((q, i) => {
      if (limited && q.limit === null) return;
      const w = windowOf(day, q.startMonth);
      const prefix = handedKey(i, w.first) + "\n";
      const teams: Record<string, number> = {};
      for (const [k, v] of extra) if (k.startsWith(prefix)) teams[k.slice(prefix.length)] = v;
      out.push(usageOf(q, w, this.shots, {
        rows: this.rows, replanned, extra: extra.get(handedKey(i, w.first)) ?? 0, looked: this.looked,
        shares: this.sharesOf(q, w), parents: this.parents, order: this.order, teamsOf: this.requestTeams, teamExtra: teams,
      }));
    });
    return out;
  }

  /** day に上限のあるものの残り（日次の計算用。言われなければその日は計画し直し）。 */
  book(day: Day, replanned: [string, string] | null = null, extra: Map<string, number> = new Map()): QuotaBook {
    const days = replanned ?? [day, day];
    const indices: number[] = [];
    this.quotas.forEach((q, i) => {
      if (q.limit !== null) indices.push(i);
    });
    return new QuotaBook(this.usages(day, days, extra, true), indices, day);
  }
}

/** 計画する日に上限が残している枚数と、割り当てが渡したもの（Python の QuotaBook）。 */
export class QuotaBook {
  /** Usage・TeamUse → 割り当てが渡した枚数（割り当てのたびに空に）。 */
  spent = new Map<Usage | TeamUse, number>();
  constructor(readonly usages: Usage[] = [], readonly indices: number[] = [], readonly day: Day | null = null) {}

  reset(): void {
    this.spent = new Map();
  }
  /** 衛星（のモード）が数えられる、上限のある上限。 */
  of(sat: SatelliteSpec): Usage[] {
    return this.usages.filter((u) => u.quota.limit !== null && quotaMatchesSatellite(u.quota, sat));
  }
  left(u: Usage | TeamUse): number {
    return (u.remaining || 0) - (this.spent.get(u) ?? 0);
  }
  /** scenes 枚増やすと超える最初の上限（team の配分も。null はチームを見ない）。どれも空いていれば null。 */
  over(sat: SatelliteSpec | null, scenes: number, team: string | null = null): Usage | TeamUse | null {
    if (sat === null || scenes <= 0) return null;
    for (const u of this.of(sat)) {
      if (scenes > this.left(u)) return u;
      const pool = u.poolOf(team);
      if (pool !== null && scenes > this.left(pool)) return pool;
    }
    return null;
  }
  /** 衛星が数えられる上限で、ペースより先行している最初のもの。 */
  ahead(sat: SatelliteSpec | null): Usage | null {
    if (sat === null || this.day === null) return null;
    return this.of(sat).find((u) => u.ahead(this.day!, this.spent.get(u) ?? 0)) ?? null;
  }
  take(sat: SatelliteSpec | null, scenes: number, team: string | null = null): void {
    if (sat === null || scenes <= 0) return;
    for (const u of this.of(sat)) {
      this.spent.set(u, (this.spent.get(u) ?? 0) + scenes);
      const pool = u.poolOf(team);
      if (pool !== null) this.spent.set(pool, (this.spent.get(pool) ?? 0) + scenes);
    }
  }
  /** 「年間上限を超える（WV110（パン）残り 0 枚・手動で採用）」。 */
  overText(u: Usage | TeamUse): string {
    if (u instanceof TeamUse) return `${QUOTA_OVER}${u.quotaLabel} ${u.word} 残り ${Math.max(0, this.left(u))} 枚・手動で採用）`;
    return `${QUOTA_OVER}${quotaLabel(u.quota)} 残り ${Math.max(0, this.left(u))} 枚・手動で採用）`;
  }
  /** 割り当てが渡したものを handed に足す（シミュレーションの前の日）。 */
  handOut(handed: Map<string, number>): void {
    this.indices.forEach((index, n) => {
      const u = this.usages[n];
      const k = handedKey(index, u.window.first);
      handed.set(k, (handed.get(k) ?? 0) + (this.spent.get(u) ?? 0));
      for (const p of u.teams) {
        const kt = handedKey(index, u.window.first, teamKey(p.team));
        handed.set(kt, (handed.get(kt) ?? 0) + (this.spent.get(p) ?? 0));
      }
    });
  }
}
