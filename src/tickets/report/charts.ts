// レポートのグラフの中身（ECharts の設定）と計算。DOM なし（単体テストが読む）。
// 色: 進行中 = 青、未着手 = 灰、完了 = 緑（どのグラフでも同じ）。2 つの系列の比べ（報告・完了）も同じ色で。
import type { Report } from "../api";
import type { Palette } from "../../ui/sql/chart-option";
import { DAY, addDays, dayOf, hoursNumber, shortDay, weekday } from "../more/days";
import type { Sheet } from "./TicketChart";

export type Unit = "day" | "week";
/** 点の多い期間は、週ごとにまとめる。 */
export const unitOf = (from: number, to: number): Unit => ((to - from) / DAY > 62 ? "week" : "day");

export interface Bin { at: number; created: number; closed: number; todo: number; doing: number; done: number }
/** 日ごとの行 → 日・週（月曜から）。報告・完了は足し、残りの件数は最後の日の値。 */
export function binsOf(days: Report["days"], unit: Unit): Bin[] {
  if (unit === "day") return days;
  const out: Bin[] = [];
  for (const d of days) {
    const at = addDays(dayOf(d.at), -((weekday(d.at) + 6) % 7));
    const last = out.at(-1);
    if (last?.at === at) Object.assign(last, { created: last.created + d.created, closed: last.closed + d.closed, todo: d.todo, doing: d.doing, done: d.done });
    else out.push({ ...d, at });
  }
  return out;
}

const whole = { minInterval: 1 };
const base = (p: Palette) => ({
  animation: false, textStyle: { fontFamily: p.font, color: p.ink },
  grid: { left: 4, right: 12, top: 30, bottom: 4, containLabel: true },
  legend: { top: 0, left: 0, itemWidth: 10, itemHeight: 10, itemGap: 14, icon: "roundRect", textStyle: { color: p.muted, fontSize: 11 } },
  tooltip: { trigger: "axis", backgroundColor: p.surface, borderColor: p.grid, textStyle: { color: p.ink, fontSize: 12 }, axisPointer: { type: "line", lineStyle: { color: p.muted, width: 1 } }, confine: true },
});
const cat = (p: Palette, data: string[], more: object = {}) => ({ type: "category", data, axisLine: { lineStyle: { color: p.grid } }, axisTick: { show: false }, axisLabel: { color: p.muted, fontSize: 11, hideOverlap: true }, ...more });
const val = (p: Palette, more: object = {}) => ({ type: "value", splitLine: { lineStyle: { color: p.grid, width: 1 } }, axisLabel: { color: p.muted, fontSize: 11 }, ...more });
const bar = (color: string, end: "top" | "right" = "top") => ({ type: "bar", barMaxWidth: 20, itemStyle: { color, borderRadius: end === "top" ? [3, 3, 0, 0] : [0, 3, 3, 0] } });
export const colorsOf = (p: Palette) => ({ doing: p.series[0], todo: p.muted, done: p.series[5], late: p.series[7] });

/** 残りの推移: 未完了の件数（進行中の上に未着手を積む）。 */
export const openOption = (days: Report["days"]) => (p: Palette): object => {
  const c = colorsOf(p);
  const area = (name: string, color: string, data: number[]) => ({ name, type: "line", stack: "open", showSymbol: false, symbolSize: 8, lineStyle: { width: 2, color }, itemStyle: { color }, areaStyle: { color, opacity: 0.18 }, data });
  return { ...base(p), xAxis: cat(p, days.map((d) => shortDay(d.at)), { boundaryGap: false }), yAxis: val(p, whole), series: [area("進行中", c.doing, days.map((d) => d.doing)), area("未着手", c.todo, days.map((d) => d.todo))] };
};

/** 報告と完了の件数（日か週ごとの棒）。 */
export const flowOption = (bins: Bin[], unit: Unit) => (p: Palette): object => ({
  ...base(p), xAxis: cat(p, bins.map((b) => (unit === "week" ? `${shortDay(b.at)}〜` : shortDay(b.at)))), yAxis: val(p, whole),
  series: [{ ...bar(p.series[1]), name: "報告", barGap: "15%", data: bins.map((b) => b.created) }, { ...bar(colorsOf(p).done), name: "完了", data: bins.map((b) => b.closed) }],
});

/** 軸ごとの件数（横の棒。期間内の完了と、今の未完了）。多いときは上から MOST 個と「ほか」。 */
export const MOST = 12;
export type By = Report["by"][string];
export function topOf(list: By): By {
  const sorted = [...list].filter((x) => x.open || x.closed).sort((a, b) => b.open + b.closed - (a.open + a.closed));
  if (sorted.length <= MOST) return sorted;
  const rest = sorted.slice(MOST - 1);
  return [...sorted.slice(0, MOST - 1), { key: "", name: `ほか ${rest.length}`, open: rest.reduce((n, x) => n + x.open, 0), closed: rest.reduce((n, x) => n + x.closed, 0) }];
}
export const byOption = (list: By) => (p: Palette): object => {
  const c = colorsOf(p);
  const clip = (s: string) => ([...s].length > 14 ? `${[...s].slice(0, 13).join("")}…` : s);
  const piece = (name: string, color: string, data: number[]) => ({ ...bar(color, "right"), name, stack: "n", itemStyle: { color, borderColor: p.surface, borderWidth: 1, borderRadius: 3 }, data });
  return {
    ...base(p), tooltip: { ...base(p).tooltip, axisPointer: { type: "shadow", shadowStyle: { color: p.grid, opacity: 0.35 } } },
    xAxis: val(p, whole), yAxis: cat(p, list.map((x) => x.name), { inverse: true, axisLabel: { color: p.ink, fontSize: 11, formatter: clip } }),
    series: [piece("未完了", c.doing, list.map((x) => x.open)), piece("期間内に完了", c.done, list.map((x) => x.closed))],
  };
};

/** スプリントごとに終わらせた量（件数か見積もりの時間）と、その平均。 */
export const velocityOption = (list: Report["velocity"], hours: boolean) => (p: Palette): object => {
  const data = list.map((v) => (hours ? v.hours : v.done));
  const mean = data.length ? data.reduce((a, b) => a + b, 0) / data.length : 0;
  return {
    ...base(p), legend: { show: false }, grid: { ...base(p).grid, top: 14, right: 60 }, xAxis: cat(p, list.map((v) => v.name)), yAxis: val(p, hours ? {} : whole),
    series: [{ ...bar(p.series[0]), name: hours ? "時間" : "件", data, label: { show: list.length <= 12, position: "top", color: p.ink, fontSize: 11 },
      markLine: { silent: true, symbol: "none", animation: false, lineStyle: { color: p.muted, width: 1.5, type: [6, 4] }, label: { color: p.muted, fontSize: 11, formatter: `平均 ${hoursNumber(mean)}` }, data: [{ yAxis: mean }] } }],
  };
};

/** 人ごとの作業時間。 */
export const hoursOption = (list: { name: string; hours: number }[]) => (p: Palette): object => ({
  ...base(p), legend: { show: false }, grid: { ...base(p).grid, top: 4, right: 44 }, tooltip: { ...base(p).tooltip, axisPointer: { type: "shadow", shadowStyle: { color: p.grid, opacity: 0.35 } } },
  xAxis: val(p), yAxis: cat(p, list.map((x) => x.name), { inverse: true, axisLabel: { color: p.ink, fontSize: 11 } }),
  series: [{ ...bar(p.series[0], "right"), name: "時間", data: list.map((x) => Math.round(x.hours * 10) / 10), label: { show: true, position: "right", color: p.ink, fontSize: 11 } }],
});

export interface Burn { days: { at: number; open: number | null; ideal: number; hours: number | null }[]; total: number; done: number }
/** 計画の残りの推移と、終わりの日にちょうど終わる線（目安）。これからの日の残りは引かない。 */
export const burnOption = (b: Burn, hours: boolean, now: number) => (p: Palette): object => {
  const past = (d: Burn["days"][number]) => dayOf(d.at) <= dayOf(now);
  const left = b.days.map((d) => (past(d) ? (hours ? d.hours : d.open) : null));
  const top = hours ? left.find((v) => v !== null) ?? 0 : null;
  // 時間の目安は、はじめの残りから 0 まで
  const guide = b.days.map((d, i) => (top === null ? d.ideal : Math.round(top * (1 - i / Math.max(1, b.days.length - 1)) * 10) / 10));
  return {
    ...base(p), xAxis: cat(p, b.days.map((d) => shortDay(d.at)), { boundaryGap: false }), yAxis: val(p, hours ? {} : whole),
    series: [
      { name: "目安", type: "line", showSymbol: false, lineStyle: { width: 1.5, type: [6, 4], color: p.muted }, itemStyle: { color: p.muted }, data: guide },
      { name: hours ? "残りの時間" : "残りの件数", type: "line", showSymbol: false, symbolSize: 8, lineStyle: { width: 2, color: p.series[0] }, itemStyle: { color: p.series[0] }, areaStyle: { color: p.series[0], opacity: 0.1 }, data: left },
    ],
  };
};
export const burnSheet = (b: Burn): Sheet => ({ columns: ["日", "残りの件数", "目安", "残りの時間"], rows: b.days.map((d) => [shortDay(d.at), d.open, Math.round(d.ideal * 10) / 10, d.hours]) });

/** 達成率（%）。数えるものがなければ null。 */
export const rateOf = (x: { met: number; missed: number }): number | null => (x.met + x.missed ? Math.round((x.met / (x.met + x.missed)) * 100) : null);
