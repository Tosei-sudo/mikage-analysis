// 目標・上限と見通し（2026-12-19 第 4 弾）: 期間（今月・今四半期・今年・今年度）の累計が、今のペースのままだと期末にどこまでいくか。
// 直線（今までの平均の速さのまま）か、季節（去年の同じ期間の伸び方: 去年の今日までの累計に対する期末の累計の比）。DOM なし（単体テストが読む）。
// 日時は時刻の表示（日本時間・UTC、core/zone.ts）の暦で区切る。
import { dayText, msAt, partsOf } from "../core/zone";
import { fmtNum, timeOf } from "../ui/sql/chart-model";
import { numOf } from "./values";

export type GoalKind = "goal" | "limit";
export const GOAL_KINDS: [GoalKind, string][] = [["goal", "目標（届かせたい値）"], ["limit", "上限（超えたくない値）"]];
export type GoalSpan = "month" | "quarter" | "year" | "fiscal";
export const GOAL_SPANS: [GoalSpan, string][] = [["month", "今月"], ["quarter", "今の四半期"], ["year", "今年（1〜12 月）"], ["fiscal", "今年度（4〜3 月）"]];
export type GoalMethod = "linear" | "season";
export const GOAL_METHODS: [GoalMethod, string][] = [["linear", "今のペースのまま（直線）"], ["season", "去年の同じ期間の伸び方（季節）"]];
const SPAN_END: Record<GoalSpan, string> = { month: "月末", quarter: "四半期末", year: "年末", fiscal: "年度末" };

/** 目標・見通しのパネルの決め方。問いは日時の列と値の列の行（記録 1 件が 1 行でも、日ごとの集計でもよい）。 */
export interface GoalSpec {
  kind: GoalKind;
  /** 日時の列（"" は最初の日時の列）。 */
  time: string;
  /** 足す値の列（"" は行の数＝件数）。 */
  value: string;
  target: number;
  /** 目標・上限の列（1 行目の値。"" は target の数）。 */
  targetColumn: string;
  span: GoalSpan;
  method: GoalMethod;
  unit: string;
  digits: number | null;
}
export const newGoal = (): GoalSpec => ({ kind: "goal", time: "", value: "", target: 100, targetColumn: "", span: "year", method: "linear", unit: "", digits: null });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

/** 読み込んだ値 → 決め方（読めないところは既定）。 */
export function goalSpecOf(v: unknown): GoalSpec {
  const g = newGoal();
  if (!isObj(v)) return g;
  return {
    kind: v.kind === "limit" ? "limit" : "goal",
    time: str(v.time), value: str(v.value),
    target: typeof v.target === "number" && Number.isFinite(v.target) ? v.target : g.target,
    targetColumn: str(v.targetColumn),
    span: GOAL_SPANS.some(([k]) => k === v.span) ? (v.span as GoalSpan) : g.span,
    method: v.method === "season" ? "season" : "linear",
    unit: str(v.unit, 40),
    digits: typeof v.digits === "number" && Number.isInteger(v.digits) && v.digits >= 0 && v.digits <= 6 ? v.digits : null,
  };
}

/** now を含む期間 [始め, 終わり)（years 年前にずらせる）。 */
export function spanOf(span: GoalSpan, now: number, years = 0): [number, number] {
  const p = partsOf(now);
  const y = p.year - years;
  switch (span) {
    case "month": return [msAt(y, p.month, 1), msAt(y, p.month + 1, 1)];
    case "quarter": { const m = Math.floor((p.month - 1) / 3) * 3 + 1; return [msAt(y, m, 1), msAt(y, m + 3, 1)]; }
    case "year": return [msAt(y, 1, 1), msAt(y + 1, 1, 1)];
    case "fiscal": { const fy = p.month >= 4 ? y : y - 1; return [msAt(fy, 4, 1), msAt(fy + 1, 4, 1)]; }
  }
}

/** 1 年前の同じ暦の時点（2 月 29 日は 2 月 28 日に）。 */
export function yearBefore(ms: number): number {
  const p = partsOf(ms);
  const day = p.month === 2 && p.day === 29 ? 28 : p.day;
  return msAt(p.year - 1, p.month, day, p.hour, p.minute, p.second, p.ms);
}
/** 1 年後の同じ暦の時点。 */
export function yearAfter(ms: number): number {
  const p = partsOf(ms);
  const day = p.month === 2 && p.day === 29 ? 28 : p.day;
  return msAt(p.year + 1, p.month, day, p.hour, p.minute, p.second, p.ms);
}

export interface TimedValue { t: number; v: number }

/** 答えの行 → 日時と値（日時の列・値の列が見つからない行は落とす）。 */
export function timedValues(columns: string[], rows: readonly (readonly unknown[])[], spec: Pick<GoalSpec, "time" | "value">): { values: TimedValue[]; problem: string } {
  let ti = spec.time ? columns.indexOf(spec.time) : -1;
  if (spec.time && ti < 0) return { values: [], problem: `日時の列「${spec.time}」なし` };
  // 0 行（期間の始め・絞り込みで空）は、日時の列を見分けられないだけなので 0 として
  if (ti < 0 && !rows.length) return { values: [], problem: "" };
  if (ti < 0) ti = columns.findIndex((_c, i) => rows.slice(0, 50).some((r) => Number.isFinite(timeOf(r[i]))) && rows.slice(0, 50).every((r) => r[i] === null || typeof r[i] === "string"));
  if (ti < 0) return { values: [], problem: "日時の列なし（日時の列を SELECT に追加）" };
  const vi = spec.value ? columns.indexOf(spec.value) : -1;
  if (spec.value && vi < 0) return { values: [], problem: `値の列「${spec.value}」なし` };
  const values: TimedValue[] = [];
  for (const r of rows) {
    const t = timeOf(r[ti]);
    const v = vi < 0 ? 1 : numOf(r[vi]);
    if (Number.isFinite(t) && v !== null) values.push({ t, v });
  }
  return { values: values.sort((a, b) => a.t - b.t), problem: "" };
}

export interface Goal {
  start: number;
  end: number;
  now: number;
  /** 期間の始めから今までの累計。 */
  actual: number;
  target: number | null;
  /** 期末の見通し（決められなければ null）。 */
  projected: number | null;
  /** 使った見通しの出し方（季節は去年の記録がなければ直線に）。 */
  method: GoalMethod;
  /** 目標・上限に届く（越える）見込みの時点（届いていればその時点。届かない見込みは null）。 */
  cross: number | null;
  /** 累計の線 [日の始め, その日までの累計]（期間の始めから今日まで）。 */
  path: [number, number][];
  /** 見通しの線（今から期末まで）。 */
  ahead: [number, number][];
  /** 去年の同じ期間の累計（1 年ずらして重ねる。季節のときだけ）。 */
  lastYear: [number, number][];
  /** 期末の呼び名（「年度末」など）。 */
  endName: string;
}

/** 日ごとの累計 [日の始め, その日までの累計]（[from, to) の値）。 */
function daily(values: TimedValue[], from: number, to: number): [number, number][] {
  const by = new Map<string, [number, number]>();
  for (const x of values) {
    if (x.t < from || x.t >= to) continue;
    const key = dayText(x.t);
    const p = partsOf(x.t);
    const e = by.get(key) ?? [msAt(p.year, p.month, p.day), 0];
    e[1] += x.v;
    by.set(key, e);
  }
  let sum = 0;
  return [...by.values()].sort((a, b) => a[0] - b[0]).map(([t, v]) => [t, (sum += v)]);
}

const sumIn = (values: TimedValue[], from: number, to: number) => values.reduce((a, x) => (x.t >= from && x.t < to ? a + x.v : a), 0);

/** 見通し。target は目標・上限（なければ null）。 */
export function forecast(values: TimedValue[], spec: Pick<GoalSpec, "span" | "method">, target: number | null, now: number): Goal {
  const [start, end] = spanOf(spec.span, now);
  const upTo = Math.min(Math.max(now, start), end);
  const actual = sumIn(values, start, upTo);
  const path: [number, number][] = [[start, 0], ...daily(values, start, upTo)];
  let method: GoalMethod = spec.method;
  let projected: number | null = null;
  let ahead: [number, number][] = [];
  let lastYear: [number, number][] = [];
  if (method === "season") {
    const [ls, le] = spanOf(spec.span, now, 1);
    const lnow = yearBefore(upTo);
    const part = sumIn(values, ls, lnow);
    const total = sumIn(values, ls, le);
    if (part > 0 && total > 0) {
      const k = actual / part;
      projected = actual + (total - part) * k;
      lastYear = [[start, 0], ...daily(values, ls, le).map(([t, v]): [number, number] => [yearAfter(t), v])];
      // 今からの線は、去年の今日からの伸び方を今の比で
      ahead = [[upTo, actual], ...daily(values, ls, le).filter(([t]) => t >= lnow).map(([t, v]): [number, number] => [yearAfter(t), actual + (v - part) * k])];
      if (ahead[ahead.length - 1][0] < end) ahead.push([end, projected]);
    } else method = "linear";
  }
  if (method === "linear") {
    const elapsed = upTo - start;
    if (elapsed > 0 && upTo < end) {
      projected = actual + (actual / elapsed) * (end - upTo);
      ahead = [[upTo, actual], [end, projected]];
    } else if (upTo >= end) projected = actual;
  }
  // 目標・上限に届く時点: 届いていれば累計の線から、まだなら見通しの線から
  let cross: number | null = null;
  if (target !== null) {
    const line = actual >= target ? path : ahead;
    for (let i = 1; i < line.length && cross === null; i++) {
      const [[t0, v0], [t1, v1]] = [line[i - 1], line[i]];
      if (v1 >= target && v0 < target) cross = v1 === v0 ? t1 : t0 + ((target - v0) / (v1 - v0)) * (t1 - t0);
    }
    if (cross === null && actual >= target && path.length) cross = path.find(([, v]) => v >= target)?.[0] ?? null;
  }
  return { start, end, now: upTo, actual, target, projected, method, cross, path, ahead, lastYear, endName: SPAN_END[spec.span] };
}

/** 数の桁（決めていなければ、件数を数えるときは整数、値の列は自動）。見通しの「482.914 件」を出さない。 */
export const goalDigits = (spec: Pick<GoalSpec, "value" | "digits">): number | null => spec.digits ?? (spec.value ? null : 0);

export type GoalTone = "good" | "warn" | "bad";

/** 見通しの文と色（目標: 届く見込みは good・届かない見込みは warn、上限: 超える見込みは bad・9 割を超える見込みは warn）。 */
export function goalWords(g: Goal, spec: Pick<GoalSpec, "kind" | "value" | "unit" | "digits">): { text: string; tone: GoalTone } {
  const f = (v: number) => fmtDigits(v, goalDigits(spec)) + (spec.unit ? ` ${spec.unit}` : "");
  const when = (ms: number) => { const p = partsOf(ms); return `${p.month} 月 ${p.day} 日`; };
  if (g.projected === null) return { text: "見通しなし（期間の始めのため）", tone: "warn" };
  const via = g.method === "season" ? "去年と同じ伸び方なら、" : "このペースだと、";
  if (g.target === null || !(g.target > 0)) return { text: `${via}${g.endName}に ${f(g.projected)}`, tone: "good" };
  const pct = `${fmtDigits((g.projected / g.target) * 100, 0)}%`;
  if (spec.kind === "goal") {
    if (g.actual >= g.target) return { text: `目標に到達${g.cross !== null ? `（${when(g.cross)}）` : ""}。${g.endName}に ${f(g.projected)} の見込み`, tone: "good" };
    if (g.projected >= g.target) return { text: `${via}${g.cross !== null ? `${when(g.cross)}ごろに目標に届き、` : ""}${g.endName}に ${f(g.projected)}（目標の ${pct}）`, tone: "good" };
    return { text: `${via}${g.endName}に ${f(g.projected)}（目標の ${pct}。あと ${f(g.target - g.projected)} 不足）`, tone: "warn" };
  }
  if (g.actual > g.target) return { text: `上限を超過（${g.cross !== null ? `${when(g.cross)}から。` : ""}今 ${f(g.actual)}）`, tone: "bad" };
  if (g.projected > g.target) return { text: `${via}${g.cross !== null ? `${when(g.cross)}ごろに` : ""}上限を超える見込み（${g.endName}に ${f(g.projected)}、上限の ${pct}）`, tone: "bad" };
  return { text: `${via}${g.endName}に ${f(g.projected)}（上限の ${pct}）`, tone: g.projected > g.target * 0.9 ? "warn" : "good" };
}

function fmtDigits(n: number, digits: number | null): string {
  if (digits === null) return fmtNum(Math.round(n * 1000) / 1000);
  return n.toLocaleString("ja-JP", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
