// ドリルダウン・ドリルスルー（2026-12-19 第 4 弾）。DOM なし（単体テストが読む）。
// ドリルダウン: データから作ったグラフ・表のパネルで、押した値の中を次の段で細かく見る（年 → 月 → 日 → 時、地域 → 地名 など）。
//   段 0 はパネルの集計（build の項目の列とまとめ方）、段 1 から決めた段。上のパンくずで戻る。
// ドリルスルー: 押した値を共通の条件 :名前 にして、別のダッシュボードを開く。
import { quoteName, sqlQuote } from "../sql/text";
import { type BuildSpec, type PanelKind, type TimeBin, binSql, buildSql, isTimeBin } from "./model";

export interface DrillLevel {
  column: string;
  /** 日時のまとめ方（"" はそのまま）。 */
  time: TimeBin;
}
export interface DrillSpec {
  /** 次の段（パネルの集計の次から、細かくなる順）。 */
  levels: DrillLevel[];
}
export interface ThroughSpec {
  /** 開くダッシュボードの ID。 */
  dashboard: string;
  /** 開いた先の共通の条件 :名前。 */
  param: string;
  /** 渡す値の列（"" は押した項目の値）。 */
  column: string;
  /** メニューに出す名前（"" は「別のダッシュボードで開く」）。 */
  label: string;
}
export const MAX_LEVELS = 5;

/** 押してたどった段（値は項目の文字。空の値は null）。 */
export interface DrillStep {
  value: string | null;
  /** パンくずの文字。 */
  label: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

export function drillOf(v: unknown): DrillSpec | null {
  if (!isObj(v) || !Array.isArray(v.levels)) return null;
  const levels = v.levels.flatMap((l) => (isObj(l) && typeof l.column === "string" && l.column ? [{ column: l.column.slice(0, 200), time: isTimeBin(l.time) ? l.time : "" as TimeBin }] : [])).slice(0, MAX_LEVELS);
  return levels.length ? { levels } : null;
}

export function throughOf(v: unknown): ThroughSpec | null {
  if (!isObj(v)) return null;
  const dashboard = str(v.dashboard, 64);
  const param = str(v.param, 64);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(dashboard) || !/^[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u.test(param)) return null;
  return { dashboard, param, column: str(v.column, 200), label: str(v.label, 80) };
}

/** 日時のまとめ方の次の段（年 → 月 → 日 → 時。週・四半期は日・月へ）。 */
const FINER: Partial<Record<TimeBin, TimeBin>> = { year: "month", quarter: "month", month: "day", week: "day", day: "hour", hour: "minute" };

/** 日時の列から自動で作る段（まとめ方が日時のとき。年ごと → 月・日・時）。 */
export function timeLadder(b: Pick<BuildSpec, "group" | "time">): DrillLevel[] {
  const out: DrillLevel[] = [];
  for (let t = FINER[b.time]; t && out.length < 3; t = FINER[t]) out.push({ column: b.group, time: t });
  return out;
}

/** 段 n の項目（0 はパネルの集計）。 */
export function levelAt(b: BuildSpec, d: DrillSpec, n: number): DrillLevel | null {
  if (n === 0) return { column: b.group, time: b.time };
  return d.levels[n - 1] ?? null;
}

/** 段 n の値の条件（SQL）。 */
export function stepCond(level: DrillLevel, value: string | null): string {
  const c = quoteName(level.column);
  const g = level.time ? binSql(c, level.time) : c;
  if (value === null) return `(${c} IS NULL OR ${c} = '')`;
  return `${g} = ${sqlQuote(value)}`;
}

/** 下りられるか（次の段がある）。 */
export const canDrill = (b: BuildSpec | null, d: DrillSpec | undefined, depth: number): boolean => Boolean(b?.group && d && depth < d.levels.length);

/** たどった段の集計の決め方（項目の列とまとめ方を、その段のものに。色分けは外す）。 */
export function drillBuild(b: BuildSpec, d: DrillSpec, path: DrillStep[]): BuildSpec {
  const lv = levelAt(b, d, path.length) ?? levelAt(b, d, 0)!;
  return { ...b, group: lv.column, time: lv.time, split: path.length ? "" : b.split };
}

/** たどった段の SQL（データを、たどった値で絞ってから集計）。 */
export function drillSql(kind: PanelKind, data: string, b: BuildSpec, d: DrillSpec, path: DrillStep[]): string {
  const sql = buildSql(kind, data, drillBuild(b, d, path));
  if (!path.length) return sql;
  const conds = path.map((s, i) => stepCond(levelAt(b, d, i)!, s.value));
  const t = quoteName(data);
  const from = `FROM ${t}`;
  const at = sql.indexOf(from);
  if (at < 0) return sql;
  return `${sql.slice(0, at)}FROM (SELECT * FROM ${t} WHERE ${conds.join(" AND ")}) AS ${t}${sql.slice(at + from.length)}`;
}

/** パンくずの文字（「2026 年」「11 月」「地域: 関東」など）。 */
export function stepLabel(level: DrillLevel, value: string | null): string {
  if (value === null) return "（空）";
  if (level.time === "year") return `${value} 年`;
  if (level.time === "month") { const m = /^(\d{4})-(\d{2})$/.exec(value); return m ? `${Number(m[2])} 月` : value; }
  if (level.time === "day") { const m = /^\d{4}-(\d{2})-(\d{2})$/.exec(value); return m ? `${Number(m[1])} 月 ${Number(m[2])} 日` : value; }
  if (level.time === "quarter") return value.replace(/^(\d{4})-Q(\d)$/, "$1 年 第 $2 四半期");
  if (level.time === "week") return `${value} の週`;
  return value;
}

/** ドリルスルーの値（押した行の列。列が "" なら押した項目の値）。 */
export function throughValue(t: ThroughSpec, columns: string[], row: readonly unknown[] | undefined, label: string): string {
  if (!t.column) return label;
  const i = columns.indexOf(t.column);
  const v = i >= 0 ? row?.[i] : undefined;
  return v === null || v === undefined ? "" : String(v);
}
