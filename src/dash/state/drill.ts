// ドリルダウン・ドリルスルー・知らせ・時刻の帯・重ねる Web マップ・指標。
import { batch, computed } from "@preact/signals-react";
import { status } from "../../core/esri";
import { quoteName } from "../../sql/text";
import { type Layout, type Panel, builtPanel, MAX_WEB_MAPS } from "../model";
import { type Metric, renameMetric } from "../metrics";
import { canDrill, drillBuild, levelAt, stepLabel } from "../drill";
import { type Fired, checkAlerts, panelLevels } from "../alerts";
import type { WebMapRef } from "../webmap";
import { item, layout, editing, values, results, lastRun, dataResults, selections, period, drills, backStack, PERIOD_KEY } from "./core";
import { change, together } from "./history";
import { store, full, timeColumnOf } from "./answers";
import { relink } from "./load";
import { schedule } from "./run";
import { open } from "./open";

/** 次の段へ下りられるか（データから作ったパネルで、段を決めたとき）。 */
export const drillable = (p: Panel) => canDrill(p.build, p.drill, drills.value[p.id]?.length ?? 0);

/** 押した行の今の段の値（項目の列の値。空は null）。 */
export function drillValue(p: Panel, a: { columns: string[]; rows: unknown[][] }, row: number): string | null {
  if (!p.build || !p.drill) return null;
  const b = drillBuild(p.build, p.drill, drills.peek()[p.id] ?? []);
  const i = a.columns.indexOf(b.group);
  const v = i >= 0 ? a.rows[row]?.[i] : null;
  return v === null || v === undefined || v === "" ? null : String(v);
}

/** 押した値の中を次の段で見る（このパネルの選択は外す）。 */
export function drillDown(p: Panel, value: string | null): void {
  if (!p.build || !p.drill) return;
  const path = drills.peek()[p.id] ?? [];
  if (!canDrill(p.build, p.drill, path.length)) return;
  const lv = levelAt(p.build, p.drill, path.length)!;
  batch(() => {
    drills.value = { ...drills.peek(), [p.id]: [...path, { value, label: stepLabel(lv, value) }] };
    if (selections.peek().some((x) => x.panel === p.id)) selections.value = selections.peek().filter((x) => x.panel !== p.id);
  });
  relink();
}

/** パンくずで段 depth に戻る（0 は全体）。 */
export function drillTo(p: Panel, depth: number): void {
  const path = drills.peek()[p.id] ?? [];
  if (depth >= path.length) return;
  const next = { ...drills.peek() };
  if (depth) next[p.id] = path.slice(0, depth);
  else delete next[p.id];
  batch(() => {
    drills.value = next;
    if (selections.peek().some((x) => x.panel === p.id)) selections.value = selections.peek().filter((x) => x.panel !== p.id);
  });
  relink();
}

/** ドリルスルー: 押した値を共通の条件にして別のダッシュボードを開く（「戻る」で今のものに）。 */
export async function openThrough(p: Panel, value: string): Promise<void> {
  if (p.through) await openOther(p.through.dashboard, { [p.through.param]: value });
}

/** 今のダッシュボードから別のものを開く（「戻る」で今のものに）。 */
export async function openOther(id: string, given: Record<string, string> = {}): Promise<void> {
  const it = item.peek();
  if (!it) return;
  if (editing.peek()) {
    status("編集中は別のダッシュボードを開けない（保存か編集の中止が必要）", "warn");
    return;
  }
  const back = it.id ? [...backStack.peek(), { id: it.id, title: it.title, given: { ...values.peek(), ...(period.peek() ? { [PERIOD_KEY]: period.peek() } : {}) } }] : backStack.peek();
  await open(id, given);
  if (item.peek()?.id === id) backStack.value = back.slice(-10);
}

/** ドリルスルーで開く前のダッシュボードに戻る。 */
export async function goBack(): Promise<void> {
  const s = backStack.peek();
  const last = s[s.length - 1];
  if (!last) return;
  await open(last.id, last.given);
  if (item.peek()?.id === last.id) backStack.value = s.slice(0, -1);
}

/** データの日時の範囲（期間で絞れるデータすべての、最初と最後の日）。なければ null。 */
export function timeExtent(): [string, string] | null {
  let lo = "";
  let hi = "";
  for (const d of layout.peek().data) {
    if (dataResults.peek()[d.name]?.state !== "done") continue;
    const c = timeColumnOf(d.name);
    if (!c) continue;
    try {
      const q = quoteName(c);
      const t = store.run(`SELECT MIN(substr(${q}, 1, 10)), MAX(substr(${q}, 1, 10)) FROM ${quoteName(d.name)} WHERE ${q} IS NOT NULL AND ${q} <> ''`, {});
      const [a, b] = (t.rows[0] ?? []) as unknown[];
      if (typeof a === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a) && (!lo || a < lo)) lo = a;
      if (typeof b === "string" && /^\d{4}-\d{2}-\d{2}$/.test(b) && (!hi || b > hi)) hi = b;
    } catch {
      /* 読めないデータは飛ばす */
    }
  }
  return lo && hi ? [lo, hi] : null;
}

/** 指標・知らせ・時刻の帯を変える（指標を変えたらパネルを問い直す）。 */
/** 重ねる Web マップを覚える（ダッシュボードを開くたびに読んで表にする）。 */
export function keepWebMap(ref: WebMapRef): void {
  const l = layout.peek();
  if ((l.webMaps ?? []).some((x) => x.url.toLowerCase() === ref.url.toLowerCase())) return;
  change({ ...l, webMaps: [...(l.webMaps ?? []), ref].slice(0, MAX_WEB_MAPS) });
}

export function setAdvanced(patch: Partial<Pick<Layout, "metrics" | "alerts" | "timebar">>): void {
  const before = layout.peek();
  const next: Layout = { ...before, ...patch };
  for (const k of ["metrics", "alerts", "timebar"] as const) {
    const v = next[k];
    if (v === undefined || (Array.isArray(v) && !v.length)) delete next[k];
  }
  change(next);
  if (patch.metrics !== undefined && JSON.stringify(patch.metrics) !== JSON.stringify(before.metrics ?? [])) {
    full.clear();
    relink();
    schedule(next.panels.filter((p) => !p.data && p.text.includes("指標")).map((p) => p.id));
  }
}

/** しきい値で知らせ: 今の答えで当たったもの（更新のたびに見直す）。 */
export const fired = computed<Fired[]>(() => {
  const rules = layout.value.alerts ?? [];
  if (!rules.length) return [];
  const r = results.value;
  const answers = Object.fromEntries(Object.entries(r).map(([id, x]) => [id, x.state === "done" ? x.answer : undefined]));
  return checkAlerts(rules, layout.value.panels, answers, lastRun.value ?? Date.now());
});
/** 知らせの当たったパネルの縁の色。 */
export const alertLevels = computed(() => panelLevels(fired.value));

/** 指標を変える（renames: 名前を変えた指標 前 → 後。使っているパネルの SQL・集計も付け替える）。 */
export function setMetrics(metrics: Metric[], renames: Record<string, string> = {}): void {
  const l = layout.peek();
  const moved = Object.entries(renames).filter(([a, b]) => a && b && a !== b);
  const panels = moved.length ? l.panels.map((p) => {
    let text = p.text;
    for (const [a, b] of moved) text = renameMetric(text, a, b);
    const m = p.build?.metric ? moved.find(([a]) => a === p.build!.metric)?.[1] : undefined;
    const cross = p.cross?.values.some((v) => moved.some(([a]) => a === v.metric))
      ? { ...p.cross, values: p.cross.values.map((v) => { const to = moved.find(([a]) => a === v.metric)?.[1]; return to ? { ...v, metric: to } : v; }) } : null;
    if (cross) return builtPanel({ ...p, cross });
    // データから作ったパネルは、新しい名前で作り直す（値の列の名前・グラフの値も）
    if (m && p.build && p.data) return builtPanel({ ...p, build: { ...p.build, metric: m } });
    return text === p.text ? p : { ...p, text };
  }) : l.panels;
  if (panels !== l.panels) {
    together(() => {
      change({ ...layout.peek(), panels });
      setAdvanced({ metrics });
    });
  } else setAdvanced({ metrics });
}
