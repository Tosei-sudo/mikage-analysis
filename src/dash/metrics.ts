// 計算した指標を名前で共有（2026-12-19 第 4 弾）: 「判読率 = 判読済みの件数 ÷ 件数 × 100」のような式に名前を付けてダッシュボードに置き、
// どのパネルの SQL からも 指標(判読率) と書いて同じ定義で使う（データから作るパネルは集計の「指標」で選ぶ）。DOM なし（単体テストが読む）。
//
// 指標 = 名前・データ（"" はデータによらない）・式（SQL の式。データがあればそのデータの行の集計: SUM(CASE WHEN … END) * 100.0 / COUNT(*) など、
// データがなければ 1 つの値になる式: (SELECT COUNT(*) FROM 判読済み) * 100.0 / (SELECT COUNT(*) FROM 新着) など）・単位・小数の桁・説明。
// 指標(名前) は式を括弧でくるんで置き換える（文字列・コメントの中は置き換えない）。指標の式の中の 指標(…) も置き換える（循環は誤り）。
import { quoteName } from "../sql/text";
import { isDataName } from "./link";

/** 共通の指標・共通のデータ（shared.ts）の控えが、どの定義のどの版か。 */
export interface SharedRef {
  id: string;
  revision: number;
}

export interface Metric {
  name: string;
  /** データの名前（"" はデータによらない式）。 */
  data: string;
  /** SQL の式。 */
  expr: string;
  unit: string;
  /** 小数の桁（null は自動）。 */
  digits: number | null;
  /** 説明（定義の言葉）。 */
  note: string;
  /** 共通の指標の控え（なしは、このダッシュボードだけの指標）。 */
  shared?: SharedRef;
}

export const MAX_METRICS = 30;
export const MAX_EXPR = 4000;
export const newMetric = (): Metric => ({ name: "", data: "", expr: "", unit: "", digits: null, note: "" });

/** 指標の名前として使える文字か（文字で始まり、文字・数字・_。:名前 と同じ決まり）。 */
export const isMetricName = (n: string) => /^[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u.test(n) && n.length <= 64;

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** 読み込んだ値 → 共通の定義への参照（なければ undefined）。 */
export function sharedRefOf(v: unknown): SharedRef | undefined {
  if (!isObj(v) || typeof v.id !== "string" || !/^[\w-]{1,64}$/.test(v.id)) return undefined;
  return { id: v.id, revision: typeof v.revision === "number" && Number.isInteger(v.revision) && v.revision > 0 ? v.revision : 0 };
}

/** 読み込んだ値 → 指標の並び（読めないもの・同じ名前の 2 つ目は落とす）。 */
export function metricsOf(v: unknown, problems: string[] = []): Metric[] {
  const out: Metric[] = [];
  for (const m of Array.isArray(v) ? v : []) {
    if (!isObj(m) || typeof m.name !== "string" || !isMetricName(m.name) || typeof m.expr !== "string" || !m.expr.trim()) continue;
    if (out.some((x) => x.name === m.name)) {
      problems.push(`同じ名前の指標「${m.name}」が 2 つ`);
      continue;
    }
    const data = str(m.data, 64);
    const shared = sharedRefOf(m.shared);
    out.push({
      name: m.name, data: isDataName(data) ? data : "", expr: str(m.expr, MAX_EXPR), unit: str(m.unit, 40),
      digits: typeof m.digits === "number" && Number.isInteger(m.digits) && m.digits >= 0 && m.digits <= 6 ? m.digits : null,
      note: str(m.note, 400), ...(shared ? { shared } : {}),
    });
    if (out.length >= MAX_METRICS) break;
  }
  return out;
}

const STRING_OR_COMMENT = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
/** 指標(名前)・指標("名前")。 */
const CALL = /指標\s*\(\s*(?:"((?:[^"]|"")+)"|([\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*))\s*\)/gu;

/** SQL の中の 指標(名前)（出てくる順、1 回ずつ）。 */
export function metricRefs(sql: string): string[] {
  const out: string[] = [];
  for (const m of (sql || "").replace(STRING_OR_COMMENT, " ").matchAll(CALL)) {
    const name = m[1] !== undefined ? m[1].replace(/""/g, '"') : m[2];
    if (!out.includes(name)) out.push(name);
  }
  return out;
}

/** この SQL が使う指標（指標の式の中の指標も。metrics は使える指標）。 */
export function metricsIn(sql: string, metrics: Metric[]): Metric[] {
  const out: Metric[] = [];
  const add = (text: string) => {
    for (const n of metricRefs(text)) {
      const m = metrics.find((x) => x.name === n);
      if (!m || out.includes(m)) continue;
      out.push(m);
      add(m.expr);
    }
  };
  add(sql);
  return out;
}

export class MetricError extends Error {}

/** 文字列・コメントの外だけを置き換える。 */
export function outside(sql: string, f: (code: string) => string): string {
  let out = "";
  let at = 0;
  for (const m of sql.matchAll(STRING_OR_COMMENT)) {
    out += f(sql.slice(at, m.index)) + m[0];
    at = m.index! + m[0].length;
  }
  return out + f(sql.slice(at));
}

/**
 * 指標(名前) を式に置き換えた SQL（指標がなければそのまま）。ない名前・循環は MetricError。
 * 置き換えた式は括弧でくるむ（掛け算・割り算の中でも同じ意味に）。
 */
export function expandMetrics(sql: string, metrics: Metric[], seen: string[] = []): string {
  if (!sql.includes("指標")) return sql;
  const by = new Map(metrics.map((m) => [m.name, m]));
  return outside(sql, (code) => code.replace(CALL, (_all, quoted: string | undefined, bare: string | undefined) => {
    const name = quoted !== undefined ? quoted.replace(/""/g, '"') : bare!;
    const m = by.get(name);
    if (!m) throw new MetricError(`指標「${name}」なし（ダッシュボードの「指標…」で作成）`);
    if (seen.includes(name)) throw new MetricError(`指標「${[...seen, name].join(" → ")}」が循環`);
    return `(${expandMetrics(m.expr, metrics, [...seen, name])})`;
  }));
}

/** 指標の値だけを出す SQL（データがあればそのデータの全体で集計、なければ式そのもの）。 */
export function metricSql(m: Metric, metrics: Metric[]): string {
  const expr = expandMetrics(m.expr, metrics, [m.name]);
  return m.data ? `SELECT (${expr}) AS ${quoteName(m.name)} FROM ${quoteName(m.data)}` : `SELECT (${expr}) AS ${quoteName(m.name)}`;
}

/** 指標を使えるデータ（データによらない指標はどのデータでも）。 */
export const metricsFor = (metrics: Metric[], data: string) => metrics.filter((m) => !m.data || m.data === data);

/** 名前を変えたとき、SQL の 指標(古い名前) を新しい名前に。 */
export function renameMetric(sql: string, from: string, to: string): string {
  if (!sql.includes("指標")) return sql;
  const name = isMetricName(to) ? to : quoteName(to);
  return outside(sql, (code) => code.replace(CALL, (all, quoted: string | undefined, bare: string | undefined) => {
    const n = quoted !== undefined ? quoted.replace(/""/g, '"') : bare!;
    return n === from ? `指標(${name})` : all;
  }));
}
