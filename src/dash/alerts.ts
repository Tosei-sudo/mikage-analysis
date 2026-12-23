// しきい値で知らせ（2026-12-19 第 4 弾）: 開くたび・更新のたび（自動更新を含む）に、パネルの値を決まりで見て、
// 当てはまれば画面の上に知らせを出し、そのパネルの縁を色付きに。DOM なし（単体テストが読む）。
//
// 見る値: パネルの値（数値・ゲージはその値、ほかは 1 行目の列）・行の数・いつもと違う点の数（グラフ）・見通しの目標（上限）に対する割合（目標・見通し）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { chartFromNote } from "../notes/note";
import { facetAt, facetView } from "./facet";
import { autoSpec, build } from "../ui/sql/chart-model";
import { type Goal, type GoalSpec, forecast, timedValues } from "./forecast";
import type { Panel, RuleOp } from "./model";
import { fill, fmtDigits, numOf } from "./values";
import { unusualCount } from "./obs-unusual";

export type AlertOn = "value" | "rows" | "unusual" | "projected";
export const ALERT_ON: [AlertOn, string][] = [
  ["value", "値"], ["rows", "行の数"], ["unusual", "いつもと違う点の数（グラフ・いつもと違う動き）"], ["projected", "見通しの目標・上限に対する割合 %（目標・見通し）"],
];
export type AlertLevel = "warn" | "bad";
export const ALERT_LEVELS: [AlertLevel, string][] = [["warn", "注意（黄）"], ["bad", "警告（赤）"]];
const OPS: RuleOp[] = [">", ">=", "<", "<=", "=", "!="];

export interface AlertRule {
  id: string;
  /** 見るパネル。 */
  panel: string;
  on: AlertOn;
  /** 値の列（"" はパネルの値: 数値・ゲージの値、ほかは 1 行目の最初の数の列）。 */
  column: string;
  op: RuleOp;
  value: number;
  level: AlertLevel;
  /** 知らせの文（{値}・{パネル}・{しきい値} を差し込む。"" は「パネル名: 値 が しきい値 を超えた」など）。 */
  text: string;
}
export const MAX_ALERTS = 20;

export const newAlert = (id: string, panel = ""): AlertRule => ({ id, panel, on: "value", column: "", op: ">", value: 0, level: "warn", text: "" });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** 読み込んだ値 → 知らせの決まり（見るパネルがないものは落とす）。 */
export function alertsOf(v: unknown, panels: Pick<Panel, "id">[], problems: string[] = []): AlertRule[] {
  const ids = new Set(panels.map((p) => p.id));
  const out: AlertRule[] = [];
  for (const a of Array.isArray(v) ? v : []) {
    if (!isObj(a) || typeof a.value !== "number" || !Number.isFinite(a.value) || !OPS.includes(a.op as RuleOp)) continue;
    const panel = str(a.panel, 64);
    if (!ids.has(panel)) {
      problems.push(`知らせ「${str(a.text, 40) || panel}」の見るパネルなし`);
      continue;
    }
    const id = str(a.id, 64) || `a${out.length + 1}`;
    out.push({
      id: out.some((x) => x.id === id) ? `${id}_${out.length + 1}` : id, panel,
      on: ALERT_ON.some(([k]) => k === a.on) ? (a.on as AlertOn) : "value", column: str(a.column, 200), op: a.op as RuleOp, value: a.value,
      level: a.level === "bad" ? "bad" : "warn", text: str(a.text, 400),
    });
    if (out.length >= MAX_ALERTS) break;
  }
  return out;
}

export interface Answer { columns: string[]; rows: SqlValue[][] }

/** 目標・見通しのパネルの見通し（目標は決めた数か 1 行目の列）。 */
export function goalFor(spec: GoalSpec, a: Answer, now: number): { goal: Goal | null; problem: string } {
  const { values, problem } = timedValues(a.columns, a.rows, spec);
  if (problem) return { goal: null, problem };
  const ti = spec.targetColumn ? a.columns.indexOf(spec.targetColumn) : -1;
  if (spec.targetColumn && ti < 0) return { goal: null, problem: `目標の列「${spec.targetColumn}」なし` };
  const target = ti >= 0 ? numOf(a.rows[0]?.[ti]) : spec.target;
  return { goal: forecast(values, spec, target, now), problem: "" };
}

/** パネルの値（決まりで見る数。読めなければ null）。 */
export function panelValue(p: Panel, a: Answer, rule: Pick<AlertRule, "on" | "column">, now = Date.now()): number | null {
  if (rule.on === "rows") return a.rows.length;
  if (rule.on === "unusual") {
    if (p.kind === "obsUnusual") return unusualCount(p.obs, a, now);
    if (p.kind !== "chart" || !p.chart?.opts?.unusual) return null;
    const spec = chartFromNote(p.chart, a.columns) ?? autoSpec(a.columns, a.rows);
    // 分けて並べたグラフは、並べたグラフの印を合わせて
    const at = facetAt(p.facet, a.columns, spec);
    const models = at < 0 ? [build(a.columns, a.rows, a.rows.map((_r, i) => i), spec)] : facetView(p.facet!, at, a.columns, a.rows, null, spec, p.build).list.map((x) => x.model);
    return models.reduce((n, m) => n + ((m && "unusual" in m ? m.unusual : undefined)?.reduce((k, x) => k + x.count, 0) ?? 0), 0);
  }
  if (rule.on === "projected") {
    if (p.kind !== "goal" || !p.goal) return null;
    const { goal } = goalFor(p.goal, a, now);
    return goal?.projected !== null && goal?.projected !== undefined && goal.target ? (goal.projected / goal.target) * 100 : null;
  }
  const at = (c: string) => a.columns.indexOf(c);
  if (rule.column) return at(rule.column) >= 0 ? numOf(a.rows[0]?.[at(rule.column)]) : null;
  if (p.kind === "number" && p.number) {
    const n = p.number.value ? numOf(a.rows[0]?.[at(p.number.value)]) : a.rows.length;
    return n === null ? null : n * (p.number.factor ?? 1);
  }
  if (p.kind === "gauge" && p.gauge) {
    const n = p.gauge.value ? numOf(a.rows[0]?.[at(p.gauge.value)]) : a.rows.length;
    return n === null ? null : n * p.gauge.factor;
  }
  if (p.kind === "goal" && p.goal) return goalFor(p.goal, a, now).goal?.actual ?? null;
  const row = a.rows[0];
  if (!row) return null;
  for (const v of row) { const n = typeof v === "string" ? null : numOf(v); if (n !== null) return n; }
  return null;
}

function test(op: RuleOp, a: number, b: number): boolean {
  switch (op) {
    case ">": return a > b;
    case ">=": return a >= b;
    case "<": return a < b;
    case "<=": return a <= b;
    case "=": return a === b;
    case "!=": return a !== b;
  }
}

const OP_WORDS: Record<RuleOp, string> = { ">": "を超えた", ">=": "以上", "<": "を下回った", "<=": "以下", "=": "と同じ", "!=": "と違う" };
const ON_WORDS: Record<AlertOn, string> = { value: "", rows: "行の数", unusual: "いつもと違う点", projected: "見通し" };

export interface Fired {
  rule: AlertRule;
  value: number;
  /** 知らせの文。 */
  text: string;
}

/** 当てはまった知らせ（見るパネルの答えがないもの・値が読めないものは見ない）。 */
export function checkAlerts(rules: AlertRule[], panels: Panel[], answers: Record<string, Answer | undefined>, now = Date.now()): Fired[] {
  const out: Fired[] = [];
  for (const r of rules) {
    const p = panels.find((x) => x.id === r.panel);
    const a = answers[r.panel];
    if (!p || !a) continue;
    const v = panelValue(p, a, r, now);
    if (v === null || !test(r.op, v, r.value)) continue;
    const digits = p.kind === "number" ? p.number?.digits ?? null : p.kind === "gauge" ? p.gauge?.digits ?? null : null;
    const shown = r.on === "projected" ? `${fmtDigits(v, 0)}%` : fmtDigits(v, digits);
    const limit = r.on === "projected" ? `${fmtDigits(r.value, 0)}%` : fmtDigits(r.value, digits);
    const title = p.title || "パネル";
    const text = r.text.trim()
      ? fill(r.text, { 値: shown, パネル: title, しきい値: limit })
      : `${title}: ${ON_WORDS[r.on] ? `${ON_WORDS[r.on]} ` : ""}${shown}（${limit} ${OP_WORDS[r.op]}）`;
    out.push({ rule: r, value: v, text });
  }
  return out;
}

/** パネルごとの一番重い知らせ（縁の色）。 */
export function panelLevels(fired: Fired[]): Record<string, AlertLevel> {
  const out: Record<string, AlertLevel> = {};
  for (const f of fired) if (out[f.rule.panel] !== "bad") out[f.rule.panel] = f.rule.level;
  return out;
}

