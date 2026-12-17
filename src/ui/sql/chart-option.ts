// グラフの中身（chart-model）→ ECharts の option。DOM なし（色は呼ぶ側で解いて渡す。単体テストが読む）。
// 系列の id: 値 v<番号>、選んだ点 p<番号>（折れ線・散布図）、全体（絞り込む前）g<番号>。全体は薄く後ろに重ね、押せない。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { type ChartSpec, type Model, type Point, SLOTS, clip, fmtNum, fmtTime } from "./chart-model";

export interface Palette {
  /** 系列の 8 色（--s1〜--s8）。 */
  series: string[];
  /** 「その他」の色。 */
  other: string;
  ink: string;
  muted: string;
  grid: string;
  surface: string;
  font: string;
}

/** 印ごとの色と添える文字（ダッシュボードの式。鍵は markKeys と同じ）。 */
export type Looks = Record<string, { color?: string; label?: string }>;

export interface OptionInput {
  model: Model;
  /** 全体（絞り込む前。同じ決め方で、model はこれに合わせて作る）。 */
  base?: Model | null;
  columns: string[];
  rows: SqlValue[][];
  spec: ChartSpec;
  selected?: Set<number>;
  look?: Looks;
  palette: Palette;
  /** 小さな枠（ダッシュボードのパネル）。 */
  small?: boolean;
  /** 凡例を出す（PNG では題の下に自分で描くので出さない）。 */
  legend?: boolean;
  animation?: boolean;
  /** 凡例で隠した系列（名前）。 */
  hidden?: Set<string>;
}

export interface Built {
  option: Record<string, unknown>;
  /** 印（系列の id と番号）→ 元の行。 */
  rowsAt: (series: string, index: number) => number[];
  /** 吹き出しの行（[名前, 値]）。 */
  tipAt: (series: string, index: number) => [string, string][];
  legend: { label: string; color: string }[];
}

/** 選んでいないものの濃さ・全体の濃さ。 */
export const DIM = 0.28;
export const GHOST = 0.22;
/** これを超える点の散布図は、軽い描き方（large）にする。 */
const LARGE = 4000;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function chartOption(o: OptionInput): Built {
  const { model, columns, rows, spec, palette: c } = o;
  const base = o.base && o.base.kind === model.kind ? o.base : null;
  const sel = o.selected ?? new Set<number>();
  const some = sel.size > 0;
  const on = (rs: number[]) => !some || rs.some((r) => sel.has(r));
  const own = spec.colors ?? {};
  const color = (i: number, other = false, name = "") => own[name] ?? (other ? c.other : c.series[i % SLOTS] ?? c.series[0]);
  const mode = spec.legend ?? "auto";
  const count = model.kind === "bar" ? model.series.length : model.kind === "hist" ? 1 : model.groups.length;
  const showLegend = o.legend !== false && count > 0 && (mode === "show" || (mode === "auto" && count >= 2));
  // 凡例がなければ隠せない（凡例で隠した系列は凡例を消すと戻る）
  const hidden = showLegend ? o.hidden ?? new Set<string>() : new Set<string>();
  const look = o.look;
  const axisLabel = { color: c.muted, fontSize: 11, fontFamily: c.font, hideOverlap: true };
  const axisLine = { lineStyle: { color: c.muted } };
  const splitLine = { lineStyle: { color: c.grid } };
  const valueAxis = (extra: Record<string, unknown> = {}) => ({ type: "value", axisLabel: { ...axisLabel, formatter: (v: number) => fmtNum(v) }, splitLine, axisLine: { show: false }, ...extra });
  const label = (text: string | undefined, position: string) => (text ? { show: true, position, formatter: text.replace(/\{/g, "(").replace(/\}/g, ")"), color: c.muted, fontSize: 11 } : undefined);
  const series: Record<string, unknown>[] = [];
  let xAxis: unknown, yAxis: unknown;
  let legend: { label: string; color: string }[] = [];
  let rowsAt: Built["rowsAt"] = () => [];
  let tipAt: Built["tipAt"] = () => [];
  const x = columns[spec.x] ?? "";

  if (model.kind === "bar") {
    const labels = model.bars.map((b) => b.label);
    const width = Math.min(o.small ? 140 : 220, Math.max(60, model.labelWidth));
    const cat = { type: "category", data: labels, inverse: true, axisTick: { show: false }, axisLine, axisLabel: { ...axisLabel, color: c.ink, formatter: (v: string) => clip(String(v), width - 8), hideOverlap: false } };
    yAxis = base ? [cat, { ...cat, show: false }] : [cat];
    xAxis = valueAxis();
    const common = { type: "bar", barMaxWidth: 22, barGap: "12%", barCategoryGap: "24%" };
    const fromBase = base?.kind === "bar" ? new Map(base.bars.map((b) => [b.label, b])) : null;
    model.series.forEach((name, s) => {
      series.push({
        ...common, id: `v${s}`, name, yAxisIndex: 0, z: 2,
        data: model.bars.map((b, i) => {
          const v = b.values[s];
          const lk = look?.[`b${i}.${s}`];
          return { value: v, itemStyle: { color: lk?.color ?? color(s, false, name), opacity: on(b.rows) ? 1 : DIM, borderRadius: v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4] }, label: label(lk?.label, "right") };
        }),
      });
      if (fromBase) series.push({
        ...common, id: `g${s}`, name: `${name}（全体）`, yAxisIndex: 1, z: 1, silent: true, tooltip: { show: false },
        itemStyle: { color: color(s, false, name), opacity: GHOST, borderRadius: [0, 4, 4, 0] },
        data: hidden.has(name) ? [] : model.bars.map((b) => fromBase.get(b.label)?.values[s] ?? 0),
      });
    });
    legend = model.series.map((name, s) => ({ label: name, color: color(s, false, name) }));
    rowsAt = (id, i) => (id.startsWith("v") ? model.bars[i]?.rows ?? [] : []);
    tipAt = (id, i) => {
      const b = model.bars[i];
      if (!b || !id.startsWith("v")) return [];
      const all = fromBase?.get(b.label);
      return [[x, b.label], ...model.series.map((n, k) => [n, fmtNum(b.values[k]) + (all ? `（全体 ${fmtNum(all.values[k])}）` : "")] as [string, string]), ...(b.rows.length > 1 ? [["行", `${b.rows.length}`] as [string, string]] : [])];
    };
  } else if (model.kind === "hist") {
    const cat = { type: "category", data: model.bins.map((b) => fmtNum(b.lo)), axisTick: { show: false }, axisLine, axisLabel };
    xAxis = base ? [cat, { ...cat, show: false }] : [cat];
    yAxis = valueAxis({ minInterval: 1 });
    const common = { type: "bar", barCategoryGap: "6%" };
    series.push({
      ...common, id: "v0", name: "件数", xAxisIndex: 0, z: 2,
      data: model.bins.map((b, i) => {
        const lk = look?.[`h${i}`];
        return { value: b.rows.length, itemStyle: { color: lk?.color ?? color(0, false, "件数"), opacity: on(b.rows) ? 1 : DIM, borderRadius: [2, 2, 0, 0] }, label: label(lk?.label, "top") };
      }),
    });
    if (base?.kind === "hist") series.push({ ...common, id: "g0", name: "件数（全体）", xAxisIndex: 1, z: 1, silent: true, tooltip: { show: false }, itemStyle: { color: color(0, false, "件数"), opacity: GHOST, borderRadius: [2, 2, 0, 0] }, data: base.bins.map((b) => b.rows.length) });
    legend = [{ label: "件数", color: color(0, false, "件数") }];
    rowsAt = (id, i) => (id === "v0" ? model.bins[i]?.rows ?? [] : []);
    tipAt = (id, i) => {
      const b = model.bins[i];
      if (!b || id !== "v0") return [];
      const all = base?.kind === "hist" ? base.bins[i]?.rows.length : undefined;
      return [[x, `${fmtNum(b.lo)} 〜 ${fmtNum(b.hi)}`], ["行", `${b.rows.length}${all !== undefined ? `（全体 ${all}）` : ""}`]];
    };
  } else {
    const m = model;
    const span = m.xhi - m.xlo;
    xAxis = m.time
      ? { type: "time", axisLine, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { ...axisLabel, formatter: (v: number) => fmtTime(v, span) } }
      : valueAxis({ scale: true, splitLine: { show: false }, axisLine });
    yAxis = valueAxis({ scale: m.kind === "scatter" });
    const line = m.kind === "line";
    const picked: Point[][] = m.groups.map((g) => (some ? g.points.filter((p) => p.rows.some((r) => sel.has(r))) : []));
    m.groups.forEach((g, s) => {
      const col = color(s, g.other, g.name);
      const dots = !line || g.points.length <= 80 || Boolean(look);
      const styled = Boolean(look);
      const data = g.points.map((p, i) => {
        const lk = look?.[`c${s}.${i}`];
        return styled ? { value: [p.x, p.y], itemStyle: lk?.color ? { color: lk.color } : undefined, label: label(lk?.label, "top") } : [p.x, p.y];
      });
      if (line) {
        series.push({
          id: `v${s}`, type: "line", name: g.name, z: 2, data, showSymbol: dots, symbol: "circle", symbolSize: 7, connectNulls: true,
          lineStyle: { width: 2, color: col, opacity: some ? 0.55 : 1 }, itemStyle: { color: col, borderColor: c.surface, borderWidth: 1.5, opacity: some ? DIM : 1 },
          emphasis: { focus: "none", scale: 1.4 },
        });
      } else {
        const large = g.points.length > LARGE && !styled;
        series.push({
          id: `v${s}`, type: "scatter", name: g.name, z: 2, data, symbolSize: 8, large, largeThreshold: LARGE,
          itemStyle: { color: col, borderColor: c.surface, borderWidth: large ? 0 : 1, opacity: some ? DIM : 0.9 }, emphasis: { focus: "none", scale: 1.3 },
        });
      }
      if (picked[s].length && !hidden.has(g.name)) series.push({
        id: `p${s}`, type: "scatter", name: `${g.name}（選択）`, z: 3, symbolSize: line ? 8 : 9,
        itemStyle: { color: col, borderColor: c.ink, borderWidth: 1.2, opacity: 1 }, data: picked[s].map((p) => [p.x, p.y]),
      });
    });
    if (base?.kind === "line" || base?.kind === "scatter") {
      const b = base;
      b.groups.forEach((g, s) => {
        const at = m.groups.findIndex((h) => h.name === g.name);
        const col = color(at >= 0 ? at : s, g.other, g.name);
        if (hidden.has(g.name)) return;
        series.push(line
          ? { id: `g${s}`, type: "line", name: `${g.name}（全体）`, z: 1, silent: true, tooltip: { show: false }, showSymbol: false, data: g.points.map((p) => [p.x, p.y]), lineStyle: { width: 2, color: col, opacity: GHOST }, itemStyle: { color: col } }
          : { id: `g${s}`, type: "scatter", name: `${g.name}（全体）`, z: 1, silent: true, tooltip: { show: false }, symbolSize: 7, large: g.points.length > LARGE, data: g.points.map((p) => [p.x, p.y]), itemStyle: { color: col, opacity: GHOST } });
      });
    }
    legend = m.groups.map((g, s) => ({ label: g.name, color: color(s, g.other, g.name) }));
    const pointAt = (id: string, i: number): [Point | undefined, string] => {
      const s = Number(id.slice(1));
      if (id.startsWith("v")) return [m.groups[s]?.points[i], m.groups[s]?.name ?? ""];
      if (id.startsWith("p")) return [picked[s]?.[i], m.groups[s]?.name ?? ""];
      return [undefined, ""];
    };
    rowsAt = (id, i) => pointAt(id, i)[0]?.rows ?? [];
    tipAt = (id, i) => {
      const [p, name] = pointAt(id, i);
      if (!p) return [];
      const xs = m.time ? cellText(rows[p.rows[0]]?.[spec.x]) : fmtNum(p.x);
      return [[x, xs], [name, fmtNum(p.y)], ...(p.rows.length > 1 ? [["行", `${p.rows.length}`] as [string, string]] : [])];
    };
  }

  legend = mode === "hide" || (mode === "auto" && count < 2) ? [] : legend;
  const option: Record<string, unknown> = {
    animation: o.animation !== false,
    animationDuration: 250,
    animationDurationUpdate: 250,
    textStyle: { fontFamily: c.font },
    grid: { left: 6, right: o.small ? 12 : 18, top: showLegend ? 30 : 10, bottom: 4, outerBoundsMode: "same", outerBoundsContain: "axisLabel" },
    legend: showLegend
      ? {
        show: true, type: "scroll", top: 2, left: 2, right: 2, data: legend.map((l) => l.label), selectedMode: true, icon: "roundRect", itemWidth: 10, itemHeight: 10, itemGap: 12,
        textStyle: { color: c.ink, fontSize: 12 }, inactiveColor: c.grid, itemStyle: { opacity: 1, borderWidth: 0 }, lineStyle: { opacity: 1 }, selected: Object.fromEntries(legend.map((l) => [l.label, !hidden.has(l.label)])),
        pageIconColor: c.muted, pageTextStyle: { color: c.muted },
      }
      : { show: false },
    tooltip: {
      trigger: "item", confine: true, transitionDuration: 0, backgroundColor: c.surface, borderColor: c.grid, padding: [4, 8],
      textStyle: { color: c.ink, fontSize: 12, fontFamily: c.font },
      formatter: (p: { seriesId?: string; dataIndex: number }) => tipAt(p.seriesId ?? "", p.dataIndex).map(([k, v]) => `<div><span style="color:${c.muted}">${esc(k)}</span> ${esc(v)}</div>`).join(""),
    },
    xAxis,
    yAxis,
    series,
  };
  return { option, rowsAt, tipAt, legend };
}
