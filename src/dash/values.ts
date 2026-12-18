// 数値・ゲージ・リスト・文字のパネルの値（単位の換算・桁・{列名} の差し込み・色の決まり）。DOM なし（単体テストが読む）。
import { cellText } from "../sql/csv";
import { fmtNum } from "../ui/sql/chart-model";
import type { ColorRule, GaugeSpec } from "./model";

/** 数として読める値（数の文字も。ほかは null）。 */
export function numOf(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** 数の文字（digits: 小数の桁、null は自動）。 */
export function fmtDigits(n: number, digits: number | null | undefined): string {
  if (digits === null || digits === undefined) return fmtNum(n);
  return n.toLocaleString("ja-JP", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** 値の文字（数なら factor を掛けて桁をそろえる。数の文字はそのまま、ほかは表の文字）。 */
export function valueText(v: unknown, factor = 1, digits: number | null = null): string {
  const n = numOf(v);
  if (n === null || typeof v === "string") return cellText(v);
  return fmtDigits(n * factor, digits);
}

/**
 * {名前} を差し込む: vars を先に、なければ 1 行目の同じ名前の列（数は桁をそろえる）。どちらもなければそのまま残す。
 * {{ と }} は { と } の文字。
 */
export function fill(template: string, vars: Record<string, string>, columns: string[] = [], row?: readonly unknown[], digits: number | null = null): string {
  return template.replace(/\{\{|\}\}|\{([^{}]+)\}/g, (all, name: string | undefined) => {
    if (all === "{{") return "{";
    if (all === "}}") return "}";
    const key = name!.trim();
    if (key in vars) return vars[key];
    const i = columns.indexOf(key);
    if (i >= 0 && row) return valueText(row[i], 1, digits);
    return all;
  });
}

/** 色の決まりで比べる。 */
function test(op: ColorRule["op"], a: number, b: number): boolean {
  switch (op) {
    case ">": return a > b;
    case ">=": return a >= b;
    case "<": return a < b;
    case "<=": return a <= b;
    case "=": return a === b;
    case "!=": return a !== b;
  }
}

/** 合う色の決まり（上から順に最初のもの。なければ null）。value・diff は換算したあとの数。 */
export function ruleFor(rules: ColorRule[] | undefined, value: number | null, diff: number | null): ColorRule | null {
  for (const r of rules ?? []) {
    const x = r.on === "diff" ? diff : value;
    if (x !== null && test(r.op, x, r.value)) return r;
  }
  return null;
}

export interface NumberVars {
  /** 換算したあとの値（数でなければ null）。 */
  value: number | null;
  reference: number | null;
  diff: number | null;
  vars: Record<string, string>;
}

/** 数値のパネルの差し込む値（{値}・{比べる値}・{差}・{比}・{行数}・{単位}）。 */
export function numberVars(value: unknown, reference: unknown, rows: number, unit: string, factor = 1, digits: number | null = null): NumberVars {
  const n = numOf(value);
  const r = numOf(reference);
  const v = n === null ? null : n * factor;
  const ref = r === null ? null : r * factor;
  const diff = v !== null && ref !== null ? v - ref : null;
  const ratio = v !== null && ref ? (v / ref) * 100 : null;
  return {
    value: v, reference: ref, diff,
    vars: {
      値: n === null ? cellText(value) : fmtDigits(v!, digits),
      比べる値: ref === null ? cellText(reference) : fmtDigits(ref, digits),
      差: diff === null ? "" : `${diff >= 0 ? "+" : ""}${fmtDigits(diff, digits)}`,
      比: ratio === null ? "" : `${fmtDigits(ratio, 1)}%`,
      行数: rows.toLocaleString("ja-JP"),
      単位: unit,
    },
  };
}

/** ゲージの最大（列があれば 1 行目の値、なければ決めた数）。 */
export function gaugeMax(g: GaugeSpec, columns: string[], row?: readonly unknown[]): number {
  const i = g.maxColumn ? columns.indexOf(g.maxColumn) : -1;
  const n = i >= 0 && row ? numOf(row[i]) : null;
  return n !== null ? n * g.factor : g.max;
}

/** ゲージの値の色（帯の上限を超えない最初の帯。帯がなければ null）。 */
export function bandColor(g: GaugeSpec, value: number): string | null {
  for (const b of g.bands) if (value <= b.to) return b.color;
  return g.bands.length ? g.bands[g.bands.length - 1].color : null;
}

/** 長さ・面積の文字（m・km、m²・ha・km²）。 */
export function measureText(kind: "length" | "area", v: number): string {
  const f = (x: number, d: number) => x.toLocaleString("ja-JP", { maximumFractionDigits: d });
  if (kind === "length") return v >= 1000 ? `${f(v / 1000, 2)} km` : `${f(v, 0)} m`;
  if (v >= 1e6) return `${f(v / 1e6, 2)} km²`;
  if (v >= 1e4) return `${f(v / 1e4, 2)} ha`;
  return `${f(v, 0)} m²`;
}
