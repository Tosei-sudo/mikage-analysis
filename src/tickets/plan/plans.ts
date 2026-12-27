// 計画（スプリント・リリース）の決まり: 並べ方・合計・順番の値・日付の案。DOM なし（単体テストが読む）。
import type { Plan, Row } from "../api";
import { DAY, addDays, dayOf, endOfDay, weekday } from "../more/days";

export type PlanType = Plan["type"];
export const PLAN_WORD: Record<PlanType, string> = { SPRINT: "スプリント", RELEASE: "リリース" };
export const STATUS_WORD: Record<Plan["status"], string> = { PLANNED: "予定", ACTIVE: "進行中", DONE: "終了" };
/** チケットの項目の名前（save・bulk の set）。 */
export const planField = (type: PlanType): "sprint" | "release" => (type === "SPRINT" ? "sprint" : "release");
export const planOf = (row: Row, type: PlanType): string => row[planField(type)];

const STATUS_ORDER: Record<Plan["status"], number> = { ACTIVE: 0, PLANNED: 1, DONE: 2 };
/** プロジェクトの計画: 進行中 → 予定（始まりの早い順）→ 終了（新しい順）。 */
export function plansOf(plans: readonly Plan[], project: string, type: PlanType, withDone = true): Plan[] {
  const at = (p: Plan) => p.start ?? p.end ?? Infinity;
  return plans.filter((p) => (!project || p.project === project) && p.type === type && (withDone || p.status !== "DONE"))
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]
      || (a.status === "DONE" ? (b.end ?? 0) - (a.end ?? 0) : at(a) - at(b) || 0) || a.order - b.order || a.name.localeCompare(b.name, "ja"));
}

/** 順番（rank の小さい順。同じなら番号順）。 */
export const inOrder = (rows: readonly Row[]): Row[] => [...rows].sort((a, b) => a.rank - b.rank || a.no.localeCompare(b.no));

/** 計画に入ったチケット（plan が "" は、まだ計画に入っていない未完了）。 */
export function rowsIn(rows: readonly Row[], project: string, type: PlanType, plan: string): Row[] {
  return inOrder(rows.filter((r) => (!project || r.project === project) && planOf(r, type) === plan && (plan !== "" || r.stateClass !== "DONE")));
}

export interface Total {
  count: number;
  todo: number;
  doing: number;
  done: number;
  /** 見積もり（時間）の合計と、そのうち完了した分。 */
  hours: number;
  doneHours: number;
  spent: number;
  /** 見積もりのない件数。 */
  unsized: number;
}
export function totalOf(rows: readonly Row[]): Total {
  const t: Total = { count: rows.length, todo: 0, doing: 0, done: 0, hours: 0, doneHours: 0, spent: 0, unsized: 0 };
  for (const r of rows) {
    if (r.stateClass === "DONE") t.done++;
    else if (r.stateClass === "DOING") t.doing++;
    else t.todo++;
    if (r.estimate === null) t.unsized++;
    t.hours += r.estimate ?? 0;
    if (r.stateClass === "DONE") t.doneHours += r.estimate ?? 0;
    t.spent += r.spent ?? 0;
  }
  return t;
}

/** 順番の値の間隔（端に足すとき）。 */
const STEP = 1000;
/**
 * list（順番どおり。動かすチケットは除いてある）の index 番目に入れるときの順番の値。前後の値が同じ・近すぎて間に入らないときは、
 * 後ろのチケットの値もずらす（others）。
 */
export function rankAt(list: readonly Row[], index: number): { rank: number; others: { id: string; rank: number }[] } {
  const at = Math.max(0, Math.min(index, list.length));
  const before = list[at - 1]?.rank;
  const after = list[at]?.rank;
  if (before === undefined && after === undefined) return { rank: 0, others: [] };
  if (before === undefined) return { rank: after! - STEP, others: [] };
  if (after === undefined) return { rank: before + STEP, others: [] };
  const middle = (before + after) / 2;
  if (middle > before && middle < after) return { rank: middle, others: [] };
  const others: { id: string; rank: number }[] = [];
  const rank = before + STEP;
  let last = rank;
  for (const r of list.slice(at)) {
    if (r.rank > last) break;
    last += STEP;
    others.push({ id: r.id, rank: last });
  }
  return { rank, others };
}

/** 新しい計画の案: 前の計画の次の番号と、続く日付（スプリントは前と同じ長さ、なければ次の月曜から 2 週間）。 */
export function nextPlan(plans: readonly Plan[], type: PlanType, now: number): { name: string; start: number | null; end: number | null } {
  const own = plans.filter((p) => p.type === type);
  const last = [...own].sort((a, b) => (b.end ?? b.start ?? 0) - (a.end ?? a.start ?? 0) || b.order - a.order)[0];
  const name = last ? nextName(last.name) : type === "SPRINT" ? "スプリント 1" : "";
  if (type === "RELEASE") return { name, start: null, end: null };
  if (last?.start != null && last.end !== null) {
    const days = Math.max(1, Math.round((dayOf(last.end) - dayOf(last.start)) / DAY));
    const start = Math.max(addDays(dayOf(last.end), 1), dayOf(now));
    return { name, start, end: endOfDay(addDays(start, days)) };
  }
  const today = dayOf(now);
  const monday = addDays(today, (8 - weekday(today)) % 7);
  return { name, start: monday, end: endOfDay(addDays(monday, 13)) };
}
/** 名前の最後の数を 1 つ進める（「1 月前半」の次は「1 月後半」、その次は「2 月前半」。数がなければ ""）。 */
export function nextName(name: string): string {
  if (name.includes("前半")) return name.replace("前半", "後半");
  const half = /^(.*?)(\d+)( ?月 ?)後半(.*)$/.exec(name);
  if (half) return `${half[1]}${(Number(half[2]) % 12) + 1}${half[3]}前半${half[4]}`;
  const m = /^(.*?)(\d+)(\D*)$/.exec(name);
  return m ? `${m[1]}${String(Number(m[2]) + 1).padStart(m[2].length, "0")}${m[3]}` : "";
}

/** スプリントに残っている日数（今日を含む。過ぎていれば負）。 */
export const daysLeft = (p: Plan, now: number): number | null => (p.end === null ? null : Math.round((dayOf(p.end) - dayOf(now)) / DAY) + 1);
