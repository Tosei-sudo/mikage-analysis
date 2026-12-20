// 衛星の障害情報（MIKAGE の mikage/core/plan/outages.py の計算に要るところを移したもの。決まりと言い方は同じ）。
// 障害は表 TBL_SATELLITE_OUTAGE の 1 行: 当たる衛星（衛星名・NORAD 番号・別名・シリーズ）か、システム（SYSTEM_NAME。
// その衛星すべて、撮像停止は受付停止）、理由・発生日時・復旧見込み・復旧日時と影響（撮像停止・使えない方向・オフナディア角
// の上限・1 日の回数・1 パスのシーン数・撮像間隔・夜間・その他、システムは 1 日の件数・枚数）。
// 始めから復旧日時まで（なければ復旧見込みまで、それもなければずっと。見込みを過ぎても復旧日時がなければ続く: 見込み超過）。
// パス（撮像機会）はその時刻で判定し（blocking）、1 日の値は障害が少しでも掛かる日すべてに（onDay）。
// 日は日本時間（"YYYY-MM-DD"）。DOM なし（単体テストと Worker が読む）。
import { plain } from "./names";
import { sunElevation } from "./earth";
import type { PlanResult } from "./access";
import type { SatelliteSpec } from "./satellites";

/** 表の役割 → 既定の属性名。 */
export const DEFAULT_OUTAGE_FIELDS: Record<string, string> = {
  id: "OUTAGE_ID", satellite: "SAT_NAME", sensor: "SENSOR", mode: "SENSOR_MODE", reason: "OUTAGE_REASON",
  start: "START_TIME", expected: "EXPECTED_END", recovered: "RECOVERED_AT",
  stop: "STOP_IMAGING", noAscRight: "NO_ASC_RIGHT", noAscLeft: "NO_ASC_LEFT", noDescRight: "NO_DESC_RIGHT",
  noDescLeft: "NO_DESC_LEFT", maxOffNadir: "LIMIT_OFF_NADIR", maxPerDay: "LIMIT_PER_DAY",
  scenesPerPass: "LIMIT_SCENES_PER_PASS", minInterval: "LIMIT_INTERVAL_MIN", noNight: "NO_NIGHT",
  other: "OTHER_IMPACT", note: "NOTE", system: "SYSTEM_NAME", ordersPerDay: "LIMIT_ORDERS_PER_DAY", scenesPerDay: "LIMIT_SCENES_PER_DAY",
};
/** 4 つの方向（軌道の向き × 見る側）: 役割・昇交か・側・言い方。 */
export const DIRECTIONS: readonly [string, boolean, "right" | "left", string][] = [
  ["noAscRight", true, "right", "昇交・右"],
  ["noAscLeft", true, "left", "昇交・左"],
  ["noDescRight", false, "right", "降交・右"],
  ["noDescLeft", false, "left", "降交・左"],
];
export const PLANNED = "予定";
export const ONGOING = "発生中";
export const OVERDUE = "見込み超過";
export const RECOVERED = "復旧済み";
/** 依頼を見送る理由: 撮れる衛星すべてがそのとき障害。 */
export const OUTAGE = "衛星の障害";
export const SYSTEM_STOP = "システムの受付停止";
export const SYSTEM_OUTAGE = "システムの障害";
export const OUTAGE_REASONS = [OUTAGE, SYSTEM_STOP, SYSTEM_OUTAGE] as const;
/** 障害のある衛星で撮る依頼の注意の始まり（システムのものだけのときは 2 つ目）。 */
export const OUTAGE_WARNING = "衛星の障害あり（";
export const SYSTEM_WARNING = "システムの障害あり（";

const DAY_MS = 86400000;
const JST_MS = 9 * 3600000;

/** 時刻の表示（MIKAGE の時刻の表示: 日本時間か UTC）。 */
let utcDisplay = false;
export function setOutageDisplay(utc: boolean): void {
  utcDisplay = utc;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** 「11/20 18:00」（今年でなければ年も。UTC のときは「 UTC」）。 */
export function whenText(ms: number | null | undefined, empty = "未定"): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return empty;
  const off = utcDisplay ? 0 : JST_MS;
  const d = new Date(ms + off);
  if (Number.isNaN(d.getTime())) return empty;
  const text = `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}${utcDisplay ? " UTC" : ""}`;
  return d.getUTCFullYear() === new Date(Date.now() + off).getUTCFullYear() ? text : `${d.getUTCFullYear()}/${text}`;
}

/** 20 → "20"、2.5 → "2.5"（Python の :g）。 */
function num(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(6)));
}

/** 障害 1 つ（表の 1 行）。時刻は ms。 */
export class Outage {
  readonly id: string;
  readonly satellite: string;
  readonly start: number;
  readonly sensor: string;
  readonly mode: string;
  readonly reason: string;
  readonly expected: number | null;
  readonly recovered: number | null;
  readonly stop: boolean;
  /** 使えない方向: "昇交か,側"（"true,right" など）。 */
  readonly closed: ReadonlySet<string>;
  readonly maxOffNadir: number | null;
  readonly maxPerDay: number | null;
  readonly scenesPerPass: number | null;
  /** 分。 */
  readonly minInterval: number | null;
  readonly noNight: boolean;
  readonly other: string;
  readonly note: string;
  readonly system: string;
  readonly ordersPerDay: number | null;
  readonly scenesPerDay: number | null;

  constructor(v: {
    id: string; satellite: string; start: number; sensor?: string; mode?: string; reason?: string; expected?: number | null; recovered?: number | null;
    stop?: boolean; closed?: Iterable<string>; maxOffNadir?: number | null; maxPerDay?: number | null; scenesPerPass?: number | null; minInterval?: number | null;
    noNight?: boolean; other?: string; note?: string; system?: string; ordersPerDay?: number | null; scenesPerDay?: number | null;
  }) {
    this.id = v.id;
    this.satellite = v.satellite;
    this.start = v.start;
    this.sensor = v.sensor ?? "";
    this.mode = v.mode ?? "";
    this.reason = v.reason ?? "";
    this.expected = v.expected ?? null;
    this.recovered = v.recovered ?? null;
    this.stop = v.stop ?? false;
    this.closed = new Set(v.closed ?? []);
    this.maxOffNadir = v.maxOffNadir ?? null;
    this.maxPerDay = v.maxPerDay ?? null;
    this.scenesPerPass = v.scenesPerPass ?? null;
    this.minInterval = v.minInterval ?? null;
    this.noNight = v.noNight ?? false;
    this.other = v.other ?? "";
    this.note = v.note ?? "";
    this.system = v.system ?? "";
    this.ordersPerDay = v.ordersPerDay ?? null;
    this.scenesPerDay = v.scenesPerDay ?? null;
  }

  /** システムの障害か（なら衛星のものではない）。 */
  get forSystem(): boolean {
    return Boolean(this.system) && !this.satellite;
  }

  /** 「ICEYE-X27」「WV110（パンクロ）」「システム SYS-A」。 */
  get target(): string {
    if (this.forSystem) return `システム ${this.system}`;
    const part = [this.sensor, this.mode].filter(Boolean).join(" ");
    return part ? `${this.satellite}（${part}）` : this.satellite;
  }

  /** 効かなくなる時刻: 復旧日時、なければこれからの復旧見込み、なければずっと（見込み超過も）。 */
  end(now: number): number {
    if (this.recovered !== null) return this.recovered;
    if (this.expected !== null && this.expected > now) return this.expected;
    return Infinity;
  }

  status(now: number): string {
    if (this.recovered !== null && this.recovered <= now) return RECOVERED;
    if (this.start > now) return PLANNED;
    if (this.recovered === null && this.expected !== null && this.expected <= now) return OVERDUE;
    return ONGOING;
  }

  open(now: number): boolean {
    return this.status(now) !== RECOVERED;
  }

  /** ある時刻に効いているか。 */
  at(ms: number, now: number): boolean {
    return this.start <= ms && ms < this.end(now);
  }

  /** [first, last] のどこかで効いているか。 */
  during(first: number, last: number, now: number): boolean {
    return this.start <= last && this.end(now) > first;
  }

  /** 計算を変えるか（その他の影響だけでない）。 */
  get limits(): boolean {
    return this.stop || this.closed.size > 0 || this.noNight || this.maxOffNadir !== null || this.maxPerDay !== null || this.scenesPerPass !== null
      || this.minInterval !== null || this.ordersPerDay !== null || this.scenesPerDay !== null;
  }

  /** 撮像停止の言い方（システムは受付停止）。 */
  get stopText(): string {
    return this.forSystem ? "受付停止" : "撮像停止";
  }

  /** パスごとに判定するか（方向・角度・夜間）。 */
  get needsPass(): boolean {
    return this.closed.size > 0 || this.noNight || this.maxOffNadir !== null;
  }

  /** 「撮像停止」「使用不可の方向: 昇交右」「オフナディア角 20° まで」…（表の順）。 */
  impacts(): string[] {
    const out: string[] = [];
    if (this.stop) out.push(this.stopText);
    if (this.ordersPerDay !== null) out.push(`1 日 ${this.ordersPerDay} 件まで`);
    if (this.scenesPerDay !== null) out.push(`1 日 ${this.scenesPerDay} 枚まで`);
    if (this.closed.size) out.push("使用不可の方向: " + DIRECTIONS.filter(([, a, s]) => this.closed.has(`${a},${s}`)).map(([, , , label]) => label.replace("・", "")).join("・"));
    if (this.maxOffNadir !== null) out.push(`オフナディア角 ${num(this.maxOffNadir)}° まで`);
    if (this.maxPerDay !== null) out.push(`1 日 ${this.maxPerDay} 回まで`);
    if (this.scenesPerPass !== null) out.push(`1 パス ${this.scenesPerPass} シーンまで`);
    if (this.minInterval !== null) out.push(`撮像間隔 ${num(this.minInterval)} 分以上`);
    if (this.noNight) out.push("夜間は撮像不可");
    if (this.other) out.push(this.other);
    return out;
  }

  impactText(): string {
    return this.impacts().join("、") || "影響の指定なし";
  }

  /** 「ICEYE-X27: 姿勢制御の不具合、撮像停止、復旧見込み 11/20 18:00」。bare: システムはその名前だけ。 */
  shortText(now: number, bare = false): string {
    const parts = [this.reason, this.impactText()].filter(Boolean);
    const status = this.status(now);
    if (status === RECOVERED) parts.push(`${whenText(this.recovered)} 復旧`);
    else if (status === OVERDUE) parts.push(`復旧見込み ${whenText(this.expected)} を超過`);
    else {
      if (status === PLANNED) parts.push(`${whenText(this.start)} から`);
      parts.push(`復旧見込み ${whenText(this.expected)}`);
    }
    return `${bare && this.forSystem ? this.system : this.target}: ` + parts.join("、");
  }

  /** パスを使えなくするもの（撮像停止・方向 …）。使えれば null。 */
  blocks(ascending: boolean, side: string, offNadir: number | null, sun: number | null): string | null {
    if (this.stop) return this.stopText;
    if (this.closed.has(`${Boolean(ascending)},${side}`)) return "使用不可の方向";
    if (this.maxOffNadir !== null && offNadir !== null && offNadir > this.maxOffNadir + 1e-9) return "オフナディア角の上限";
    if (this.noNight && sun !== null && sun < 0) return "夜間は撮像不可";
    return null;
  }
}

/** 障害が衛星（others: ID・別名・シリーズ）の画像に当たるか（名前は plain で比べる）。 */
export function matchesNames(o: Outage, satellite: unknown, sensor: unknown = "", mode: unknown = "", ...others: unknown[]): boolean {
  const names = new Set([satellite, ...others].map(plain).filter(Boolean));
  if (!names.has(plain(o.satellite))) return false;
  if (o.sensor && !new Set([plain(sensor), plain(satellite)].filter(Boolean)).has(plain(o.sensor))) return false;
  return !o.mode || plain(o.mode) === plain(mode);
}

/** 障害が衛星（そのモード）に当たるか。システムの障害は、衛星がそのシステムのとき（system、なければカタログの system）。 */
export function matches(o: Outage, sat: SatelliteSpec, system: string | null = null): boolean {
  if (o.forSystem) {
    const own = system !== null ? system : sat.system || "";
    return Boolean(own) && plain(own) === plain(o.system);
  }
  return matchesNames(o, sat.name, sat.sensor || "", sat.mode || "", sat.id, sat.series, ...(sat.aliases ?? []));
}

/** 衛星それぞれに当たる障害を付ける（同じなら同じもの）。systemOf: 衛星を発注するシステム（なければカタログの system）。 */
export function attach(sats: SatelliteSpec[], outages: Outage[], systemOf?: (sat: SatelliteSpec) => string | null | undefined): SatelliteSpec[] {
  return sats.map((sat) => {
    const system = systemOf ? systemOf(sat) || "" : null;
    const own = outages.filter((o) => matches(o, sat, system));
    const had = sat.outages ?? [];
    return own.length === had.length && own.every((o, i) => o === had[i]) ? sat : { ...sat, outages: own };
  });
}

/** 時刻 ms のパスを使えなくする衛星の障害とその理由（なければ null）。 */
export function blocking(sat: SatelliteSpec, ms: number, ascending: boolean, side: string, offNadir: number | null, sun: number | null, now: number): [Outage, string] | null {
  for (const o of sat.outages ?? []) {
    if (!o.at(ms, now)) continue;
    const why = o.blocks(ascending, side, offNadir, sun);
    if (why) return [o, why];
  }
  return null;
}

/** 計画の結果から、衛星の障害が当たるパスを除く（その数を outaged に足す）。 */
export function leaveOut(result: PlanResult, sats: SatelliteSpec[], now: number): void {
  const kept = result.opportunities.filter((op) => blocking(sats[op.satellite], op.time, op.ascending, op.side, op.offNadir, op.sunElevation, now) === null);
  result.outaged += result.opportunities.length - kept.length;
  result.opportunities = kept;
}

/** 出した撮像予定に当たる障害とその理由（向き・角度・場所が分からなければ撮像停止だけが確か）。 */
export function handedHit(outages: Outage[], satellite: string, sensor: string, mode: string, others: string[], at: number | null,
  orbitDir = "", lookSide = "", offNadir: number | null = null, center: [number, number] | null = null, now: number | null = null, system = ""): [Outage, string] | null {
  if (at === null || !Number.isFinite(at)) return null;
  const t = now ?? Date.now();
  for (const o of outages) {
    if (!o.at(at, t)) continue;
    if (o.forSystem) {
      if (!system || plain(system) !== plain(o.system)) continue;
    } else if (!matchesNames(o, satellite, sensor, mode, ...others)) continue;
    if (!(orbitDir === "昇交" || orbitDir === "降交") || !(lookSide === "右" || lookSide === "左")) {
      if (o.stop) return [o, o.stopText];
      if (o.needsPass) return [o, "障害中（撮り方が分からず確認不可）"];
      continue;
    }
    const sun = o.noNight && center !== null ? sunElevation(center, at) : null;
    const why = o.blocks(orbitDir === "昇交", lookSide === "右" ? "right" : "left", offNadir, sun);
    if (why) return [o, why];
  }
  return null;
}

/** 日本時間の日（"YYYY-MM-DD"）の最初と最後の時刻（ms）。 */
export function dayRange(day: string): [number, number] {
  const [y, m, d] = day.split("-").map(Number);
  const start = Date.UTC(y, m - 1, d) - JST_MS;
  return [start, start + DAY_MS - 1];
}

/** first〜last のどこかで効いている衛星の障害。 */
export const touching = (sat: SatelliteSpec, first: number, last: number, now: number): Outage[] => (sat.outages ?? []).filter((o) => o.during(first, last, now));

/** その日の衛星（障害が掛かる衛星はその日すべて厳しい値に）。並びは同じ。 */
export function onDay(sats: SatelliteSpec[], day: string, now: number): SatelliteSpec[] {
  const [first, last] = dayRange(day);
  return sats.map((sat) => {
    const values: Partial<SatelliteSpec> = {};
    for (const o of touching(sat, first, last, now)) {
      if (o.maxOffNadir !== null && o.maxOffNadir < (values.maxOffNadir ?? sat.maxOffNadir)) values.maxOffNadir = o.maxOffNadir;
      if (o.maxPerDay !== null) {
        const most = values.maxPerDay ?? sat.maxPerDay;
        if (!most || o.maxPerDay < most) values.maxPerDay = o.maxPerDay;
      }
      if (o.scenesPerPass !== null && o.scenesPerPass < (values.scenesPerPass ?? sat.scenesPerPass)) values.scenesPerPass = Math.max(1, o.scenesPerPass);
      if (o.minInterval !== null && o.minInterval > (values.minInterval ?? sat.minInterval)) values.minInterval = o.minInterval;
    }
    return Object.keys(values).length ? { ...sat, ...values } : sat;
  });
}

/** システムのその日の厳しい 1 日の上限（件数 count・枚数 scenes。言う障害があるものだけ。最も小さい値）。 */
export function systemLimits(sats: Iterable<SatelliteSpec>, system: string, day: string, now: number): { count?: number; scenes?: number } {
  const [first, last] = dayRange(day);
  const out: { count?: number; scenes?: number } = {};
  const seen = new Set<string>();
  for (const sat of sats) {
    for (const o of touching(sat, first, last, now)) {
      if (!o.forSystem || seen.has(o.id) || plain(o.system) !== plain(system)) continue;
      seen.add(o.id);
      for (const [key, value] of [["count", o.ordersPerDay], ["scenes", o.scenesPerDay]] as const) {
        if (value !== null && (out[key] === undefined || value < out[key]!)) out[key] = value;
      }
    }
  }
  return out;
}

/** first〜last のどこかで衛星の撮像を止める障害（なければ null）。 */
export const stopped = (sat: SatelliteSpec, first: number, last: number, now: number): Outage | null => touching(sat, first, last, now).find((o) => o.stop) ?? null;

/** その日に障害のある衛星で撮る依頼の注意（なければ ""）。 */
export function warningOf(sat: SatelliteSpec, first: number, last: number, now: number): string {
  const found = touching(sat, first, last, now);
  if (!found.length) return "";
  const systems = found.every((o) => o.forSystem);
  return (systems ? SYSTEM_WARNING : OUTAGE_WARNING) + found.map((o) => o.shortText(now, systems)).join("；") + "）";
}

/** 「障害中の衛星: ICEYE-X27（撮像停止）、… ほか 1」（なければ ""）。 */
export function summaryText(sats: Iterable<SatelliteSpec>, first: number, last: number, now: number, most = 3): string {
  const seen = new Map<string, Outage>();
  for (const sat of sats) for (const o of touching(sat, first, last, now)) if (!seen.has(o.id)) seen.set(o.id, o);
  if (!seen.size) return "";
  const items = [...seen.values()].sort((a, b) => a.start - b.start || (a.target < b.target ? -1 : a.target > b.target ? 1 : 0));
  const shown = items.slice(0, most).map((o) => `${o.target}（${o.impactText()}）`);
  const more = items.length > most ? ` ほか ${items.length - most}` : "";
  const head = items.some((o) => o.forSystem) ? "障害中の衛星・システム: " : "障害中の衛星: ";
  return head + shown.join("、") + more;
}

/** 「SYS-A: 年末年始、1/4 0:00 まで」（システムの受付停止を見送りの理由に）。 */
export function stopText(o: Outage, now: number): string {
  const parts = o.reason ? [o.reason] : [];
  if (o.status(now) === OVERDUE) parts.push(`${whenText(o.expected)} までの見込みを超過`);
  else if (o.recovered !== null || o.expected !== null) parts.push(`${whenText(o.recovered !== null ? o.recovered : o.expected)} まで`);
  else parts.push("終わり未定");
  const rest = o.impacts().filter((i) => i !== o.stopText);
  return `${o.system}: ` + [...parts, ...rest].join("、");
}

/** 「衛星の障害（…）」、システムの障害だけなら「システムの受付停止（…）」（すべて受付停止）か「システムの障害（…）」。 */
export function outageReason(found: Outage[], now: number): string {
  const seen = [...new Set(found)];
  const more = seen.length > 2 ? ` ほか ${seen.length - 2}` : "";
  if (seen.length && seen.every((o) => o.forSystem)) {
    if (seen.every((o) => o.stop)) return `${SYSTEM_STOP}（` + seen.slice(0, 2).map((o) => stopText(o, now)).join("；") + more + "）";
    return `${SYSTEM_OUTAGE}（` + seen.slice(0, 2).map((o) => o.shortText(now, true)).join("；") + more + "）";
  }
  return `${OUTAGE}（` + seen.slice(0, 2).map((o) => o.shortText(now)).join("；") + more + "）";
}

// ---- 表 ------------------------------------------------------------------------------------------

const textOf = (v: unknown): string => {
  if (v === null || v === undefined) return "";
  if (typeof v === "boolean") return v ? "true" : "false";
  return String(v).trim();
};

/** 表のチェック: 1（0 以外の数）、true、「はい」「あり」「1」など。 */
export function yes(v: unknown): boolean {
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return Number.isFinite(v) && v !== 0;
  return ["1", "true", "yes", "y", "はい", "あり", "○", "◯", "不可"].includes(textOf(v).toLowerCase());
}

/** 表の上限: 0 より大きい数（文字の数も）。空や数でなければ null。 */
export function positive(v: unknown): number | null {
  if (typeof v === "boolean" || v === null || v === undefined || v === "") return null;
  const n = typeof v === "string" ? (v.trim() ? Number(v.trim()) : NaN) : Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** 日時の値（ms・日時の文字）→ ms（読めなければ null）。 */
export function msOfValue(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : null;
  const t = Date.parse(String(v));
  return Number.isFinite(t) ? t : null;
}

/** Python の round（偶数へ丸める）。 */
function pyRound(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** 行の属性（役割 → 属性名 fields）→ 障害（ID・衛星かシステム・発生日時がなければ null）。 */
export function outageOf(attributes: Record<string, unknown>, fields: Record<string, string> = DEFAULT_OUTAGE_FIELDS): Outage | null {
  const get = (role: string) => (fields[role] ? attributes[fields[role]] : null);
  const start = msOfValue(get("start"));
  const id = textOf(get("id"));
  const satellite = textOf(get("satellite"));
  const system = textOf(get("system"));
  if (!id || !(satellite || system) || start === null) return null;
  // 衛星とシステムの両方があれば衛星のもの（システムと 1 日の上限は使わない）
  const satRow = Boolean(satellite);
  const perDay = positive(get("maxPerDay"));
  const scenes = positive(get("scenesPerPass"));
  const ordersDay = satRow ? null : positive(get("ordersPerDay"));
  const scenesDay = satRow ? null : positive(get("scenesPerDay"));
  return new Outage({
    id, satellite, start, sensor: satRow ? textOf(get("sensor")) : "", mode: satRow ? textOf(get("mode")) : "",
    reason: textOf(get("reason")), expected: msOfValue(get("expected")), recovered: msOfValue(get("recovered")), stop: yes(get("stop")),
    closed: DIRECTIONS.filter(([role]) => yes(get(role))).map(([, a, s]) => `${a},${s}`),
    maxOffNadir: positive(get("maxOffNadir")), maxPerDay: perDay !== null ? Math.max(1, pyRound(perDay)) : null,
    scenesPerPass: scenes !== null ? Math.max(1, pyRound(scenes)) : null, minInterval: positive(get("minInterval")), noNight: yes(get("noNight")),
    other: textOf(get("other")), note: textOf(get("note")), system: satRow ? "" : system,
    ordersPerDay: ordersDay !== null ? Math.max(1, pyRound(ordersDay)) : null, scenesPerDay: scenesDay !== null ? Math.max(1, pyRound(scenesDay)) : null,
  });
}
