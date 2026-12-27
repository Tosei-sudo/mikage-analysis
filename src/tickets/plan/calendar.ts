// カレンダーに出すもの: チケット（期限の日か、開始日から期限まで）と計画（スプリントの期間・リリースの公開の日）。DOM なし。
import type { Plan, Row } from "../api";
import { addDays, dayOf } from "../more/days";

export interface CalendarItem {
  id: string;
  title: string;
  from: number;
  to: number;
  plan: boolean;
  late: boolean;
  color: string;
  /** 文字の色（計画は薄い帯に）。 */
  text?: string;
}
/** 色: 期限超過は赤、完了は緑、ほかは青。計画は灰色（リリースは紫）。 */
const COLOR = { late: "var(--s8)", done: "var(--s6)", open: "var(--s1)" };
const thin = (c: string) => ({ color: `color-mix(in srgb, var(${c}) 22%, var(--background))`, text: "var(--foreground)" });

export function calendarItems(rows: readonly Row[], plans: readonly Plan[], o: { span: boolean; now: number }): CalendarItem[] {
  const out: CalendarItem[] = [];
  for (const p of plans) {
    const end = p.end ?? p.start;
    if (end === null) continue;
    const from = p.type === "RELEASE" ? dayOf(end) : dayOf(p.start ?? end);
    out.push({ id: `plan:${p.id}`, title: p.type === "RELEASE" ? `リリース: ${p.name}` : p.name, from, to: addDays(dayOf(end), 1), plan: true, late: false, ...thin(p.type === "RELEASE" ? "--s7" : "--muted-foreground") });
  }
  for (const r of rows) {
    if (r.due === null) continue;
    const late = r.stateClass !== "DONE" && r.due < o.now;
    const from = o.span && r.start !== null ? Math.min(dayOf(r.start), dayOf(r.due)) : dayOf(r.due);
    out.push({ id: r.id, title: r.title, from, to: addDays(dayOf(r.due), 1), plan: false, late, color: r.stateClass === "DONE" ? COLOR.done : late ? COLOR.late : COLOR.open });
  }
  return out;
}
