// ダッシュボードのデータの「計算する列」（DOM なし。単体テストが読む）。
// データを読んだあと、ページの中の表に入れる前に列を足す。足した列は普通の数の列として、項目・値・条件・色のルールで使える。
//   2 つの日時の差: 終わり − 始め（例: 撮像から登録までの日数）
//   前の記録からの間隔: 〇〇ごとに日時の順に並べ、1 つ前の記録との差（例: 同じ地名の撮像の間隔。最初の記録は空）
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { msOfText } from "../core/zone";
import { fold } from "../sql/text";

export type CalcKind = "diff" | "gap";
export const CALC_KINDS: [CalcKind, string][] = [["diff", "2 つの日時の差"], ["gap", "前の記録からの間隔"]];
export type CalcUnit = "day" | "hour" | "minute";
export const CALC_UNITS: [CalcUnit, string, number][] = [["day", "日", 86_400_000], ["hour", "時間", 3_600_000], ["minute", "分", 60_000]];
/** 計算する列の数の上限（データごと）。 */
export const MAX_CALC = 8;

export interface CalcColumn {
  /** 足す列の名前。 */
  name: string;
  kind: CalcKind;
  /** 差: 始めの日時の列。間隔: 日時の列。 */
  from: string;
  /** 差: 終わりの日時の列（間隔では使わない）。 */
  to: string;
  /** 間隔: 〇〇ごと（"" はすべてで 1 つの並び）。 */
  by: string;
  unit: CalcUnit;
}

const unitMs = (u: CalcUnit) => CALC_UNITS.find(([k]) => k === u)![2];
const unitWord = (u: CalcUnit) => (u === "day" ? "日数" : u === "hour" ? "時間" : "分");

/** 名前の見当（「ACQ_TIMEからREG_TIMEまでの日数」「SITEごとの間隔（日数）」）。 */
export function calcName(c: Omit<CalcColumn, "name">): string {
  if (c.kind === "diff") return c.from && c.to ? `${c.from}から${c.to}までの${unitWord(c.unit)}` : unitWord(c.unit);
  return `${c.by ? `${c.by}ごとの` : "前の記録からの"}間隔（${unitWord(c.unit)}）`;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");

/** 読み込んだ値 → 計算する列（読めないものは落とす）。 */
export function calcOf(v: unknown): CalcColumn[] {
  if (!Array.isArray(v)) return [];
  const out: CalcColumn[] = [];
  for (const x of v) {
    if (!isObj(x)) continue;
    const kind = CALC_KINDS.some(([k]) => k === x.kind) ? (x.kind as CalcKind) : null;
    const unit = CALC_UNITS.some(([k]) => k === x.unit) ? (x.unit as CalcUnit) : "day";
    const name = str(x.name).trim();
    if (!kind || !name || !str(x.from) || (kind === "diff" && !str(x.to))) continue;
    if (out.some((c) => fold(c.name) === fold(name))) continue;
    out.push({ name, kind, from: str(x.from), to: kind === "diff" ? str(x.to) : "", by: kind === "gap" ? str(x.by) : "", unit });
    if (out.length >= MAX_CALC) break;
  }
  return out;
}

const timeOf = (v: SqlValue | undefined) => (typeof v === "string" ? msOfText(v) : null);
const round = (v: number) => Number(v.toPrecision(12));

/** 1 つの計算する列の値（行の順）。列がなければ null。 */
export function calcValues(columns: string[], rows: SqlValue[][], c: CalcColumn): (number | null)[] | null {
  const at = (n: string) => columns.findIndex((x) => fold(x) === fold(n));
  const unit = unitMs(c.unit);
  const a = at(c.from);
  if (a < 0) return null;
  if (c.kind === "diff") {
    const b = at(c.to);
    if (b < 0) return null;
    return rows.map((r) => {
      const [x, y] = [timeOf(r[a]), timeOf(r[b])];
      return x === null || y === null ? null : round((y - x) / unit);
    });
  }
  const g = c.by ? at(c.by) : -1;
  if (c.by && g < 0) return null;
  const out: (number | null)[] = rows.map(() => null);
  const groups = new Map<string, [number, number][]>();
  rows.forEach((r, i) => {
    const t = timeOf(r[a]);
    if (t === null) return;
    const k = g < 0 ? "" : JSON.stringify(r[g] ?? null, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    let list = groups.get(k);
    if (!list) groups.set(k, (list = []));
    list.push([t, i]);
  });
  for (const list of groups.values()) {
    list.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    for (let j = 1; j < list.length; j++) out[list[j][1]] = round((list[j][0] - list[j - 1][0]) / unit);
  }
  return out;
}

/** 表に計算する列を足したもの（同じ名前の列がある・元の列がないものは足さず problems に）。 */
export function withCalc<T extends { columns: string[]; rows: SqlValue[][] }>(t: T, calc: CalcColumn[] | undefined, problems: string[] = []): T {
  if (!calc?.length) return t;
  const columns = [...t.columns];
  const added: (number | null)[][] = [];
  for (const c of calc) {
    if (columns.some((x) => fold(x) === fold(c.name))) {
      problems.push(`計算する列「${c.name}」: 同じ名前の列あり`);
      continue;
    }
    const v = calcValues(t.columns, t.rows, c);
    if (!v) {
      problems.push(`計算する列「${c.name}」: 元の列（${[c.from, c.kind === "diff" ? c.to : c.by].filter(Boolean).join("・")}）なし`);
      continue;
    }
    columns.push(c.name);
    added.push(v);
  }
  if (!added.length) return t;
  return { ...t, columns, rows: t.rows.map((r, i) => [...r, ...added.map((v) => v[i])]) };
}
