// ロードマップ（ガントチャート）の計算: 行の並べ方、帯の期間と進み、前後関係の線、目盛り。DOM なし（単体テストが読む）。
import type { Plan, Row } from "../api";
import { DAY, addDays, dayOf, endOfDay, weekday } from "../more/days";
import { msAt, partsOf } from "../../core/zone";
import { inOrder } from "./plans";

export type Scale = "week" | "month" | "quarter";
/** 1 日の幅（px）。 */
export const DAY_PX: Record<Scale, number> = { week: 36, month: 14, quarter: 5 };
export const SCALE_WORD: Record<Scale, string> = { week: "週", month: "月", quarter: "四半期" };

export type GroupBy = "parent" | "release" | "sprint" | "assignee" | "project" | "kind";
export const GROUP_WORD: Record<GroupBy, string> = { parent: "親子", release: "リリース", sprint: "スプリント", assignee: "担当", project: "プロジェクト", kind: "種類" };

/** 帯の期間（日の 0 時で始まり、終わりの日の次の 0 時まで）。日付のどちらもなければ null。 */
export interface Span {
  from: number;
  to: number;
  /** 開始日・期限が決まっていない（帯の端をぼかす）。 */
  openStart: boolean;
  openEnd: boolean;
}
export function spanOf(row: Pick<Row, "start" | "due" | "stateClass" | "closedAt">, now: number): Span | null {
  const { start, due } = row;
  if (start === null && due === null) return null;
  if (start === null) return { from: dayOf(due!), to: addDays(dayOf(due!), 1), openStart: true, openEnd: false };
  if (due === null) {
    // 期限のないものは、終わった日か今日まで（まだ始まっていなければ 1 日分）
    const end = Math.max(dayOf(start), dayOf(row.closedAt ?? now));
    return { from: dayOf(start), to: addDays(end, 1), openStart: false, openEnd: row.closedAt === null };
  }
  return { from: Math.min(dayOf(start), dayOf(due)), to: addDays(Math.max(dayOf(start), dayOf(due)), 1), openStart: false, openEnd: false };
}

/** 進み（0〜1）: 完了は 1。サブチケットがあれば完了の割合、なければ作業時間 ÷ 見積もり（完了までは 0.95 まで）。決められなければ null。 */
export function progressOf(row: Row, children: readonly Row[]): number | null {
  if (row.stateClass === "DONE") return 1;
  if (children.length) return children.filter((c) => c.stateClass === "DONE").length / children.length;
  if (row.estimate && row.spent !== null) return Math.min(0.95, row.spent / row.estimate);
  return null;
}

export interface Line {
  row: Row;
  depth: number;
  span: Span | null;
  progress: number | null;
}
export interface Group {
  key: string;
  name: string;
  lines: Line[];
}
export interface Names {
  person: (user: string) => string;
  project: (id: string) => string;
  plan: (id: string) => string;
  kind: (id: string) => string;
}

/** 行をまとまりに分ける。親子は、親の下にサブチケットを字下げして 1 つのまとまりに。まとまりの順は、始まりの早い順（「なし」は最後）。 */
export function groupsOf(rows: readonly Row[], all: readonly Row[], by: GroupBy, names: Names, now: number): Group[] {
  const kids = new Map<string, Row[]>();
  for (const r of all) if (r.parent) kids.set(r.parent, [...(kids.get(r.parent) ?? []), r]);
  const line = (row: Row, depth = 0): Line => ({ row, depth, span: spanOf(row, now), progress: progressOf(row, kids.get(row.id) ?? []) });
  const early = (l: Line) => l.span?.from ?? Infinity;
  const sort = (lines: Line[]) => lines.map((l, i) => [l, i] as const).sort(([a, i], [b, j]) => (early(a) === early(b) ? 0 : early(a) - early(b)) || i - j).map(([l]) => l);
  if (by === "parent") {
    const shown = new Set(rows.map((r) => r.id));
    const top = sort(inOrder(rows.filter((r) => !r.parent || !shown.has(r.parent))).map((r) => line(r)));
    const out: Line[] = [];
    const seen = new Set<string>();
    const add = (l: Line) => {
      if (seen.has(l.row.id)) return;
      seen.add(l.row.id);
      out.push(l);
      for (const c of sort(inOrder((kids.get(l.row.id) ?? []).filter((k) => shown.has(k.id))).map((r) => line(r, l.depth + 1)))) add(c);
    };
    top.forEach(add);
    // 親子が輪になっているもの（上のどれからもたどれない）も落とさない
    for (const r of rows) if (!seen.has(r.id)) add(line(r));
    return out.length ? [{ key: "", name: "", lines: out }] : [];
  }
  const keyOf: Record<Exclude<GroupBy, "parent">, (r: Row) => string> = { release: (r) => r.release, sprint: (r) => r.sprint, assignee: (r) => r.assignee, project: (r) => r.project, kind: (r) => r.kind };
  const nameOf: Record<Exclude<GroupBy, "parent">, (k: string) => string> = {
    release: (k) => (k ? names.plan(k) : "リリースなし"), sprint: (k) => (k ? names.plan(k) : "スプリントなし"), assignee: (k) => (k ? names.person(k) : "担当なし"), project: names.project, kind: (k) => (k ? names.kind(k) : "種類なし"),
  };
  const map = new Map<string, Row[]>();
  for (const r of inOrder(rows)) map.set(keyOf[by](r), [...(map.get(keyOf[by](r)) ?? []), r]);
  return [...map].map(([key, list]) => ({ key, name: nameOf[by](key), lines: sort(list.map((r) => line(r))) }))
    .sort((a, b) => Number(!a.key) - Number(!b.key) || Math.min(...a.lines.map(early)) - Math.min(...b.lines.map(early)) || a.name.localeCompare(b.name, "ja"));
}

/** 前後関係の線: 先に終わらせるチケット → 後のチケット。late: 先のチケットの期限が、後のチケットの開始より後。 */
export interface Arrow {
  from: string;
  to: string;
  late: boolean;
}
export function arrowsOf(lines: readonly Line[]): Arrow[] {
  const at = new Map(lines.filter((l) => l.span).map((l) => [l.row.id, l]));
  return lines.flatMap((l) => (l.span ? (l.row.blockedBy ?? []).flatMap((id): Arrow[] => {
    const a = at.get(id);
    return a && id !== l.row.id ? [{ from: id, to: l.row.id, late: a.row.stateClass !== "DONE" && a.span!.to > l.span!.from }] : [];
  }) : []));
}

/** 出す期間: 帯と計画と今日が入るように、前後に余白（週は 7 日、ほかは 14 日）。月曜にそろえる。 */
export function rangeOf(lines: readonly Line[], plans: readonly Plan[], now: number, scale: Scale, days = 0): { from: number; to: number } {
  const room = scale === "week" ? 7 : 14;
  const today = dayOf(now);
  const starts = [today, ...lines.flatMap((l) => (l.span ? [l.span.from] : [])), ...plans.flatMap((p) => [p.start, p.end].filter((x): x is number => x !== null).map(dayOf))];
  const ends = [addDays(today, 30), ...lines.flatMap((l) => (l.span ? [l.span.to] : [])), ...plans.flatMap((p) => (p.end !== null ? [addDays(dayOf(p.end), 1)] : []))];
  // 何年も前の 1 件のために、図が際限なく伸びないように（前 400 日・後 800 日まで）
  let from = Math.max(addDays(Math.min(...starts), -room), addDays(today, -400));
  from = addDays(from, -((weekday(from) + 6) % 7));
  const to = Math.max(Math.min(addDays(Math.max(...ends), room), addDays(today, 800)), addDays(from, days));
  return { from, to };
}

/** 上の目盛り（月）と下の目盛り（週は日ごと、月は月曜ごと、四半期は月ごと）。 */
export function ticksOf(r: { from: number; to: number }, scale: Scale): { months: { at: number; to: number; text: string }[]; marks: { at: number; text: string; weekend?: boolean }[] } {
  const months: { at: number; to: number; text: string }[] = [];
  let p = partsOf(r.from);
  for (let at = r.from; at < r.to;) {
    const next = msAt(p.year, p.month + 1, 1);
    months.push({ at, to: Math.min(next, r.to), text: p.month === 1 || !months.length ? `${p.year} 年 ${p.month} 月` : `${p.month} 月` });
    at = next;
    p = partsOf(at);
  }
  if (scale === "quarter") return { months, marks: [] };
  const marks: { at: number; text: string; weekend?: boolean }[] = [];
  const step = scale === "week" ? 1 : 7;
  for (let at = r.from; at < r.to; at += step * DAY) {
    const w = weekday(at);
    marks.push({ at, text: String(partsOf(at).day), ...(scale === "week" && (w === 0 || w === 6) ? { weekend: true } : {}) });
  }
  return { months, marks };
}

export type Grip = "move" | "start" | "end";
/**
 * 帯をドラッグしたときの新しい開始日・期限（日の単位。期限の時刻はそのまま。端だけ動かすとき、反対の端は越えない）。変わらなければ null。
 * shownEnd: 期限のない帯の、今出している終わりの日（右の端を動かすと、そこから期限が付く）。
 */
export function dragged(row: Pick<Row, "start" | "due">, grip: Grip, days: number, shownEnd: number | null = null): { start?: number | null; due?: number | null } | null {
  if (!days) return null;
  const { start, due } = row;
  if (grip === "move") return { ...(start !== null ? { start: addDays(start, days) } : {}), ...(due !== null ? { due: addDays(due, days) } : {}) };
  if (grip === "start") {
    // 開始日のない帯（期限だけ）を左へ伸ばすと、開始日が付く
    const base = start ?? dayOf(due!);
    const next = addDays(base, days);
    const top = due !== null ? dayOf(due) : Infinity;
    return { start: Math.min(next, top) };
  }
  const base = due ?? (shownEnd === null ? null : endOfDay(shownEnd));
  if (base === null) return null;
  const next = addDays(base, days);
  return { due: start !== null && dayOf(next) < dayOf(start) ? base + (dayOf(start) - dayOf(base)) : next };
}
