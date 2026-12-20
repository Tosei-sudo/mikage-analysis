// 撮像依頼（MIKAGE の mikage/core/request/model.py を移したもの。決まりは同じ）。
// 依頼は定点（繰り返しの日に何度も）か臨時（期間の 1 回か毎日）。達成条件は毎回か期間内1回。1 日の回数（n 回以上・m 回以下）、
// 時間帯（任意・昼・夜・時刻）。優先度は 1（最優先）〜1000、200 ずつの 5 段。日は JST の日。
// DOM なし（単体テストと比べるテストが読む）。
import { type Day, dayBounds, daysBetween, jstClock, jstDay, pyMod, pyRound, weekday } from "./py";

/** 1 日に何回も撮る依頼の、回の間（時間）の既定（同じパスにならないよう。衛星は約 1.5 時間で次のパスへ来る）。 */
export const DEFAULT_TIMES_GAP = 1.0;
/** 時間帯「時刻」: time_from 〜 time_to（JST）。 */
export const BY_CLOCK = "時刻";
/** 優先度の段（名前・下限・上限・名前で選んだときの値）。 */
export const PRIORITY_LEVELS: readonly (readonly [string, number, number, number])[] = [
  ["最優先", 1, 200, 100],
  ["高", 201, 400, 300],
  ["中", 401, 600, 500],
  ["低", 601, 800, 700],
  ["最低", 801, 1000, 900],
];
export const PRIORITY_MIN = 1;
export const PRIORITY_MAX = 1000;
/** 繰り上げ 1 回で上がる幅と、止まる段。 */
export const BOOST_STEP = 100;
export const BOOST_STOP = 200;

/** 依頼 1 件。時刻は ms、角度は度、分解能は m、雲量は %。 */
export interface ImagingRequest {
  id: string;
  name: string;
  managementNo: string;
  identificationNo: string;
  /** チーム（依頼グループ）。"" はなし。 */
  group: string;
  category: string;
  achieve: string;
  start: number;
  end: number;
  repeat: string;
  status: string;
  priority: number;
  boost: number;
  kind: string;
  series: string[];
  satellites: string[];
  modes: string[];
  offNadirMin: number | null;
  offNadirMax: number | null;
  incidenceMin: number | null;
  incidenceMax: number | null;
  lookSide: string;
  orbitDir: string;
  resolution: number | null;
  timeOfDay: string;
  timeFrom: string;
  timeTo: string;
  /** 「この雲量以上なら実施しない」（光学）。null は上限なし。 */
  cloudNoGo: number | null;
  timesMin: number;
  timesMax: number | null;
  timesGap: number | null;
  /** 先に試すシステム（順に）。 */
  systems: string[];
  shapeKind: string;
  namedAreaId: string;
  requester: string;
  note: string;
  created: number | null;
  updated: number | null;
  /** 経度・緯度のリング（WGS 84）。 */
  rings: number[][][];
  objectId: number | null;
}

/** 既定の値の依頼（Python の ImagingRequest(id) と同じ）。 */
export function newRequest(id: string, over: Partial<ImagingRequest> = {}): ImagingRequest {
  return {
    id, name: "", managementNo: "", identificationNo: "", group: "", category: "臨時", achieve: "期間内1回",
    start: NaN, end: NaN, repeat: "毎日", status: "有効", priority: 500, boost: 0, kind: "任意",
    series: [], satellites: [], modes: [], offNadirMin: null, offNadirMax: null, incidenceMin: null, incidenceMax: null,
    lookSide: "任意", orbitDir: "任意", resolution: null, timeOfDay: "任意", timeFrom: "", timeTo: "", cloudNoGo: null,
    timesMin: 1, timesMax: null, timesGap: null, systems: [], shapeKind: "範囲", namedAreaId: "", requester: "", note: "",
    created: null, updated: null, rings: [], objectId: null, ...over,
  };
}

/** 依頼の写し（Python の dataclasses.replace(r)）。 */
export const copyRequest = (r: ImagingRequest): ImagingRequest => ({ ...r });

/** 1〜1000 の整数の優先度。 */
export function clampPriority(p: number): number {
  if (!Number.isFinite(p)) return 500;
  return Math.trunc(Math.min(PRIORITY_MAX, Math.max(PRIORITY_MIN, pyRound(p))));
}

/** 優先度の段の名前（最優先〜最低）。 */
export function levelOf(p: number): string {
  const q = clampPriority(p);
  return PRIORITY_LEVELS.find(([, low, high]) => low <= q && q <= high)![0];
}

/** 「高（342）」。 */
export const priorityText = (p: number): string => `${levelOf(p)}（${clampPriority(p)}）`;

/** 繰り上げ後の優先度。 */
export const effective = (r: ImagingRequest): number => clampPriority(r.priority - r.boost);

/** (n, m): その日が数えられる回数と、空きがあれば撮る最多の回数。 */
export function timesOf(r: ImagingRequest): [number, number] {
  const n = Math.max(1, Math.trunc(r.timesMin || 1));
  return [n, r.timesMax ? Math.max(n, Math.trunc(r.timesMax)) : n];
}

/** 1 日の回の間の最短（ms）。 */
export function gapMs(r: ImagingRequest): number {
  const hours = r.timesGap !== null && r.timesGap >= 0 ? r.timesGap : DEFAULT_TIMES_GAP;
  return hours * 3600000;
}

export interface Repeat {
  kind: "毎日" | "曜日" | "間隔";
  weekdays: Set<number>;
  every: number;
}

const WEEKDAYS = "月火水木金土日";

/** `毎日` / `曜日:月水金` / `間隔:3`。ほかは毎日。 */
export function repeatOf(t0: string | null | undefined): Repeat {
  const t = (t0 || "").trim();
  let m = /^曜日\s*[:：]\s*([月火水木金土日、, ]+)$/u.exec(t);
  if (m) {
    const days = new Set(Array.from(m[1]).filter((c) => WEEKDAYS.includes(c)).map((c) => WEEKDAYS.indexOf(c)));
    if (days.size) return { kind: "曜日", weekdays: days, every: 1 };
  }
  m = /^間隔\s*[:：]\s*(\d+)$/u.exec(t);
  if (m && Number(m[1]) >= 1) return { kind: "間隔", weekdays: new Set(), every: Number(m[1]) };
  return { kind: "毎日", weekdays: new Set(), every: 1 };
}

const CLOCK = /^(\d{1,2})\s*[:：時]\s*(\d{1,2})?\s*分?$/u;

/** 「10:00」「9:30」「24:00」「10時」 → その日の分（0〜1440）。ほかは null。 */
export function clockMinutes(v: unknown): number | null {
  const t = String(v ?? "").normalize("NFKC").trim();
  const m = CLOCK.exec(t);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2] ?? 0);
  if (h > 24 || mi > 59 || h * 60 + mi > 1440) return null;
  return h * 60 + mi;
}

/** 依頼の時刻の窓 (from, to)（JST の分）。時刻でないときは null。 */
export function windowOfRequest(r: ImagingRequest): [number, number] | null {
  if (r.timeOfDay !== BY_CLOCK) return null;
  const first = clockMinutes(r.timeFrom);
  const last = clockMinutes(r.timeTo);
  return first !== null && last !== null ? [first, last] : null;
}

/** 時刻が依頼の時刻の窓に入るか（両端を含む。窓のない依頼はいつでも）。 */
export function inWindow(r: ImagingRequest, ms: number): boolean {
  const w = windowOfRequest(r);
  if (w === null) return true;
  const [first, last] = w;
  const c = jstClock(ms);
  const now = c.hour * 60 + c.minute + c.second / 60;
  if (first <= last) return first <= now && now <= last;
  return now >= first || now <= last;
}

/** その日に出す依頼か: 有効で、期間の中で、（定点は）繰り返しの日。 */
export function occursOn(r: ImagingRequest, day: Day): boolean {
  if (r.status !== "有効") return false;
  const [first, last] = dayBounds(day);
  if (!Number.isFinite(r.start) || !Number.isFinite(r.end) || r.start > last || r.end < first) return false;
  if (r.category !== "定点") return true;
  const rep = repeatOf(r.repeat);
  if (rep.kind === "曜日") return rep.weekdays.has(weekday(day));
  if (rep.kind === "間隔") return pyMod(daysBetween(day, jstDay(r.start)), rep.every) === 0;
  return true;
}

/** day から依頼の最後の日までの日数（最後の日に 0）。 */
export function daysLeft(r: ImagingRequest, day: Day): number {
  if (!Number.isFinite(r.end)) return 10 ** 6;
  return daysBetween(jstDay(r.end), day);
}

/** もう 1 段の繰り上げで付く boost。最上段なら null。 */
export function nextBoost(r: ImagingRequest): number | null {
  if (r.priority - r.boost <= BOOST_STOP) return null;
  return r.boost + BOOST_STEP;
}

/** リングの西・南・東・北。 */
export function bboxOf(rings: readonly (readonly (readonly number[])[])[]): [number, number, number, number] | null {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  let any = false;
  for (const r of rings) for (const p of r) {
    any = true;
    if (p[0] < w) w = p[0];
    if (p[0] > e) e = p[0];
    if (p[1] < s) s = p[1];
    if (p[1] > n) n = p[1];
  }
  return any ? [w, s, e, n] : null;
}

/** リングの箱の真ん中（経度・緯度）。 */
export function centerOf(rings: readonly (readonly (readonly number[])[])[]): [number, number] | null {
  const b = bboxOf(rings);
  return b === null ? null : [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
}

/** 点がリングの中か（偶奇。MIKAGE の shapes.in_rings）。 */
export function inRings(rings: readonly (readonly (readonly number[])[])[], x: number, y: number): boolean {
  let inside = false;
  for (const ring of rings) {
    let j = ring.length - 1;
    for (let i = 0; i < ring.length; i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi || 1e-300) + xi) inside = !inside;
      j = i;
    }
  }
  return inside;
}
