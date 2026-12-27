// グラフの中身（chart-model）→ ECharts の option。DOM なし（色は呼ぶ側で解いて渡す。単体テストが読む）。
// 系列の id: 値 v<番号>、選んだ点 p<番号>（折れ線・面・散布図）、全体（絞り込む前）g<番号>。全体は薄く後ろに重ね、押せない。
// 細かな決め方（spec.opts）: 縦棒・積み上げ・100% 積み上げ・滑らかな線・値の表示・凡例の位置・斜めの文字・右の軸・基準線・網掛け・平均と中央値の線。
// いつもと違う（model.unusual）: 折れ線・面はふだんの幅を帯（w<番号>: 下の線と幅を積み上げ）、外れた点に輪（u<番号>）。棒は外れた棒の縁を赤に。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { type ChartSpec, type Model, type Point, type XyModel, SLOTS, barVertical, clip, fmtNum, fmtTime, isMoreModel, textWidth, timeOf } from "./chart-model";
import { dayText } from "../../core/zone";
import { unusualText } from "./chart-unusual";
import { type MarkExtra, moreParts } from "./chart-more-option";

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
  /** いつもと違うの印の色（なければ赤）。 */
  bad?: string;
}

/** 軸の範囲（分けて並べるグラフで、軸をそろえる）。 */
export interface AxisRange { min: number; max: number; interval?: number }
/** y: 値の軸（right は右の軸）、x: 時・数の横軸。 */
export interface ChartAxes { y?: AxisRange; right?: AxisRange; x?: AxisRange }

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
  /** とても小さな枠（分けて並べるグラフの 1 つ）: 目盛りを減らし、線の終わりに値を添える。 */
  mini?: boolean;
  axes?: ChartAxes;
  /** 凡例を出す（PNG では題の下に自分で描くので出さない）。 */
  legend?: boolean;
  animation?: boolean;
  /** 凡例で隠した系列（名前）。 */
  hidden?: Set<string>;
}

export interface Built {
  option: Record<string, unknown>;
  /** 印（系列の id と番号。サンキー・木の形は付け足しの data.rk）→ 元の行。 */
  rowsAt: (series: string, index: number, extra?: MarkExtra) => number[];
  /** 吹き出しの行（[名前, 値]）。 */
  tipAt: (series: string, index: number, extra?: MarkExtra) => [string, string][];
  legend: { label: string; color: string }[];
}

/** 選んでいないものの濃さ・全体の濃さ。 */
export const DIM = 0.28;
export const GHOST = 0.22;
/** これを超える点の散布図は、軽い描き方（large）にする。 */
const LARGE = 4000;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** 線の終わりに添える値（およそ 3 桁）。 */
const endText = (v: number) => fmtNum(Number(v.toFixed(Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2)));

/** 小さなグラフの時刻の軸の文字（1 年ほどまでは「9/28」、長ければ「2026-09」）。 */
function shortTime(ms: number, span: number): string {
  if (span < 2 * 86_400_000) return fmtTime(ms, span);
  const day = dayText(ms);
  return span > 400 * 86_400_000 ? day.slice(0, 7) : `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
}

/** 網掛け（markArea）に、ふだんの幅の帯を足す。 */
function withBands(area: Record<string, unknown> | undefined, more: unknown[][]): Record<string, unknown> | undefined {
  if (!more.length) return area;
  if (!area) return { silent: true, animation: false, label: { show: false }, data: more };
  return { ...area, data: [...(area.data as unknown[]), ...more] };
}

export function chartOption(o: OptionInput): Built {
  const { model, columns, rows, spec, palette: c } = o;
  const opts = spec.opts ?? {};
  const base = o.base && o.base.kind === model.kind ? o.base : null;
  const sel = o.selected ?? new Set<number>();
  const some = sel.size > 0;
  const on = (rs: number[]) => !some || rs.some((r) => sel.has(r));
  const own = spec.colors ?? {};
  const color = (i: number, other = false, name = "") => own[name] ?? (other ? c.other : c.series[i % SLOTS] ?? c.series[0]);
  const mode = spec.legend ?? "auto";
  // 足した形（サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー・タイムライン）は chart-more-option.ts で
  const more = isMoreModel(model)
    ? moreParts({ model, columns, rows, spec, selected: sel, look: o.look, palette: c, small: o.small, hidden: mode === "hide" ? undefined : o.hidden, legendTop: o.legend !== false && (opts.legendAt ?? "top") === "top", dim: DIM })
    : null;
  const count = more ? more.legend.length : model.kind === "bar" ? model.series.length : model.kind === "pie" ? model.bars.length : model.kind === "hist" ? 1 : model.kind === "heat" ? 0 : (model as XyModel).groups.length;
  const showLegend = o.legend !== false && count > 0 && (mode === "show" || (mode === "auto" && count >= 2));
  // 凡例がなければ隠せない（凡例で隠した系列は凡例を消すと戻る）
  const hidden = showLegend ? o.hidden ?? new Set<string>() : new Set<string>();
  const look = o.look;
  const percent = opts.stack === "percent";
  const stacked = Boolean(opts.stack);
  const fmtValue = (v: number) => (percent ? `${fmtNum(Math.round(v * 10) / 10)}%` : fmtNum(v));
  const { mini, axes = {} } = o;
  const axisLabel = { color: c.muted, fontSize: mini ? 10 : 11, fontFamily: c.font, hideOverlap: true };
  const catLabel = opts.rotate ? { ...axisLabel, rotate: 40, hideOverlap: false } : axisLabel;
  const axisLine = { lineStyle: { color: c.muted } };
  const splitLine = { lineStyle: { color: c.grid } };
  const valueAxis = (extra: Record<string, unknown> = {}) => ({
    type: "value", axisLabel: { ...axisLabel, formatter: (v: number) => fmtValue(v) }, splitLine, axisLine: { show: false }, ...(mini ? { splitNumber: 3 } : {}), ...(percent ? { max: 100, min: 0 } : axes.y ?? {}), ...extra,
  });
  /** 右の軸（左の軸の範囲は使わない）。 */
  const rightAxis = () => { const { min: _a, max: _b, interval: _c, ...rest } = valueAxis({ splitLine: { show: false } }) as Record<string, unknown>; return { ...rest, ...axes.right }; };
  const label = (text: string | undefined, position: string) => (text ? { show: true, position, formatter: text.replace(/\{/g, "(").replace(/\}/g, ")"), color: c.muted, fontSize: 11 } : undefined);
  const valueLabel = (position: string) => (opts.labels ? { show: true, position, formatter: (p: { value: unknown }) => { const v = Number(Array.isArray(p.value) ? p.value[1] : p.value); return v ? fmtValue(v) : ""; }, color: c.ink, fontSize: 11 } : undefined);
  const series: Record<string, unknown>[] = [];
  let xAxis: unknown, yAxis: unknown;
  let legend: { label: string; color: string }[] = [];
  let rowsAt: Built["rowsAt"] = () => [];
  let tipAt: Built["tipAt"] = () => [];
  let visualMap: unknown;
  const x = columns[spec.x] ?? "";
  const right = new Set(opts.right ?? []);
  const bad = c.bad || "#d92d20";
  /** 基準線・平均と中央値の線（値の軸 dim の上に）。 */
  const valueMarks = (dim: "xAxis" | "yAxis", stats: { avg: number | null; median: number | null } | null) => {
    const data: Record<string, unknown>[] = [];
    for (const g of opts.guides ?? []) data.push({ [dim]: g.value, name: g.label, lineStyle: { color: g.color ?? c.ink, type: "dashed", width: 1.5 }, label: { formatter: `${g.label ? `${g.label} ` : ""}${fmtNum(g.value)}`, color: g.color ?? c.ink } });
    if (stats && !percent) {
      if (opts.marks?.includes("avg") && stats.avg !== null) data.push({ [dim]: stats.avg, name: "平均", lineStyle: { color: c.muted, type: "dotted", width: 1.5 }, label: { formatter: `平均 ${fmtNum(stats.avg)}`, color: c.muted } });
      if (opts.marks?.includes("median") && stats.median !== null) data.push({ [dim]: stats.median, name: "中央値", lineStyle: { color: c.muted, type: "dashed", width: 1 }, label: { formatter: `中央値 ${fmtNum(stats.median)}`, color: c.muted } });
    }
    return data.length ? { silent: true, symbol: "none", animation: false, label: { position: "insideEndTop", fontSize: 11, fontFamily: c.font }, data } : undefined;
  };
  /** 網掛け（横軸・項目の範囲）。at: 範囲の端の値 → 軸の値。 */
  const bandMarks = (dim: "xAxis" | "yAxis", at: (v: string) => unknown) => {
    const data = (opts.bands ?? []).flatMap((b) => {
      const [a, z] = [at(b.from), at(b.to)];
      return a === null || z === null ? [] : [[{ [dim]: a, name: b.label, itemStyle: { color: b.color ?? c.grid, opacity: 0.35 } }, { [dim]: z }]];
    });
    return data.length ? { silent: true, animation: false, label: { color: c.muted, fontSize: 11, position: "insideTop" }, data } : undefined;
  };

  if (more) {
    series.push(...more.series);
    ({ xAxis, yAxis, legend, rowsAt, tipAt } = more);
  } else if (model.kind === "bar") {
    const vertical = barVertical(model, opts);
    const labels = model.bars.map((b) => b.label);
    const width = Math.min(o.small ? 140 : 220, Math.max(60, model.labelWidth));
    const cat = vertical
      ? { type: "category", data: labels, axisTick: { show: false }, axisLine, axisLabel: { ...catLabel, color: c.ink, formatter: (v: string) => clip(String(v), 120) } }
      : { type: "category", data: labels, inverse: true, axisTick: { show: false }, axisLine, axisLabel: { ...axisLabel, color: c.ink, formatter: (v: string) => clip(String(v), width - 8), hideOverlap: false } };
    const cats = base ? [cat, { ...cat, show: false }] : [cat];
    const useRight = vertical && !percent && model.series.some((n) => right.has(n));
    const vals = useRight ? [valueAxis(), rightAxis()] : [valueAxis()];
    if (vertical) { xAxis = cats; yAxis = vals; } else { yAxis = cats; xAxis = vals; }
    const catKey = vertical ? "xAxisIndex" : "yAxisIndex";
    const valKey = vertical ? "yAxisIndex" : "xAxisIndex";
    const totals = model.bars.map((b) => b.values.reduce((a, v) => a + Math.abs(v), 0) || 1);
    const shown = (v: number, i: number) => (percent ? (Math.abs(v) / totals[i]) * 100 : v);
    const common = { type: "bar", barMaxWidth: stacked ? 28 : 22, barGap: "12%", barCategoryGap: "24%" };
    // 積み上げは棒ごとにいちばん外（0 でない最後）の系列だけ角を丸める
    const outer = model.bars.map((b) => b.values.reduce((at, v, k) => (v ? k : at), -1));
    const radius = (v: number, s: number, i = -1) => {
      if (stacked && s !== (i < 0 ? model.series.length - 1 : outer[i])) return 0;
      return vertical ? (v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4]) : v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4];
    };
    const fromBase = base?.kind === "bar" ? new Map(base.bars.map((b) => [b.label, b])) : null;
    const u = model.unusual?.[0];
    // 全体の平均から: 幅は棒によらず同じなので、値の軸の帯に
    const usual = u && u.by === "all" && u.lo[0] !== null && u.hi[0] !== null
      ? [[{ [vertical ? "yAxis" : "xAxis"]: u.lo[0], name: "ふだん", itemStyle: { color: color(0, false, model.series[0]), opacity: 0.1 } }, { [vertical ? "yAxis" : "xAxis"]: u.hi[0] }]] : [];
    const baseTotals = fromBase ? model.bars.map((b) => fromBase.get(b.label)?.values.reduce((a, v) => a + Math.abs(v), 0) || 1) : [];
    model.series.forEach((name, s) => {
      const axis = useRight && right.has(name) ? 1 : 0;
      series.push({
        ...common, id: `v${s}`, name, [catKey]: 0, [valKey]: axis, z: 2, ...(stacked ? { stack: "v" } : {}),
        // 凡例の印の色（棒ごとの色とは別に系列の色を持たせる）
        itemStyle: { color: color(s, s === model.otherAt, name) },
        label: valueLabel(stacked ? "inside" : vertical ? "top" : "right"),
        data: model.bars.map((b, i) => {
          const v = shown(b.values[s], i);
          const lk = look?.[`b${i}.${s}`];
          const odd = u?.flag[i] ? { borderColor: bad, borderWidth: 2 } : {};
          return { value: v, itemStyle: { color: lk?.color ?? color(s, s === model.otherAt, name), opacity: on(b.rows) ? 1 : DIM, borderRadius: radius(v, s, i), ...odd }, label: label(lk?.label, vertical ? "top" : "right") };
        }),
        ...(s === 0 ? { markLine: valueMarks(vertical ? "yAxis" : "xAxis", model.series.length === 1 ? model.stats : null), markArea: withBands(bandMarks(vertical ? "xAxis" : "yAxis", (v) => (labels.includes(v) ? v : null)), usual) } : {}),
      });
      if (fromBase) series.push({
        ...common, id: `g${s}`, name: `${name}（全体）`, [catKey]: 1, [valKey]: axis, z: 1, silent: true, tooltip: { show: false }, ...(stacked ? { stack: "g" } : {}),
        itemStyle: { color: color(s, s === model.otherAt, name), opacity: GHOST, borderRadius: radius(1, s) },
        data: hidden.has(name) ? [] : model.bars.map((b, i) => { const v = fromBase.get(b.label)?.values[s] ?? 0; return percent ? (Math.abs(v) / baseTotals[i]) * 100 : v; }),
      });
    });
    legend = model.series.map((name, s) => ({ label: name, color: color(s, s === model.otherAt, name) }));
    rowsAt = (id, i) => (id.startsWith("v") ? model.bars[i]?.rows ?? [] : []);
    tipAt = (id, i) => {
      const b = model.bars[i];
      if (!b || !id.startsWith("v")) return [];
      const all = fromBase?.get(b.label);
      const pct = (k: number) => (percent ? `（${fmtNum(Math.round(shown(b.values[k], i) * 10) / 10)}%）` : "");
      const odd = u ? unusualText(u, i, fmtNum) : "";
      return [[x, b.label], ...model.series.map((n, k) => [n, fmtNum(b.values[k]) + pct(k) + (all ? `（全体 ${fmtNum(all.values[k])}）` : "")] as [string, string]), ...(b.rows.length > 1 ? [["行", `${b.rows.length}`] as [string, string]] : []),
        ...(odd ? [["いつもと違う", odd] as [string, string]] : [])];
    };
  } else if (model.kind === "pie") {
    const sum = model.bars.reduce((a, b) => a + Math.abs(b.values[0]), 0) || 1;
    const outer = o.small ? "74%" : "70%";
    const inner = opts.donut ? `${Math.round(Number.parseInt(outer, 10) * opts.donut / 100)}%` : 0;
    const legendSide = showLegend && (opts.legendAt === "left" || opts.legendAt === "right");
    series.push({
      id: "v0", type: "pie", name: model.series[0] ?? "件数", radius: [inner, mini ? "92%" : outer], center: [legendSide ? (opts.legendAt === "left" ? "60%" : "40%") : "50%", "50%"],
      // 上・下の凡例の所は空けて、扇の文字を凡例に重ねない
      ...(showLegend && !legendSide ? (opts.legendAt === "bottom" ? { bottom: 28 } : { top: 28 }) : {}),
      // 細い扇が並んで文字が重なる所は、後の扇の文字を出さない（吹き出しと凡例で見える）
      avoidLabelOverlap: true, labelLayout: { hideOverlap: true }, minAngle: 2, padAngle: 0.6,
      itemStyle: { borderColor: c.surface, borderWidth: 1.5, borderRadius: 3 },
      // 小さなグラフは、大きな扇の中に割合だけ（名前は上の凡例と吹き出しで）
      label: mini ? { show: true, position: "inside", fontSize: 10, fontFamily: c.font, formatter: (p: { percent: number }) => (p.percent >= 8 ? `${Math.round(p.percent)}%` : "") }
        : { show: true, color: c.ink, fontSize: 11, fontFamily: c.font, formatter: (p: { name: string; percent: number; value: number }) => (opts.labels ? `${clip(p.name, 90)}\n${fmtNum(p.value)}（${Math.round(p.percent)}%）` : `${clip(p.name, 90)} ${Math.round(p.percent)}%`) },
      labelLine: { length: 6, length2: 6 },
      emphasis: { scale: true, scaleSize: 4 },
      data: model.bars.map((b, i) => {
        const lk = look?.[`b${i}.0`];
        // 0 は扇を描かない（絞り込みで 0 になった項目が細い扇と文字で残らないように。"-" は ECharts の空）
        return { name: b.label, value: b.values[0] === 0 ? "-" : b.values[0], itemStyle: { color: lk?.color ?? color(i, b.label === "その他", b.label), opacity: on(b.rows) ? 1 : DIM } };
      }),
    });
    legend = model.bars.map((b, i) => ({ label: b.label, color: color(i, b.label === "その他", b.label) }));
    rowsAt = (id, i) => (id === "v0" ? model.bars[i]?.rows ?? [] : []);
    tipAt = (id, i) => {
      const b = model.bars[i];
      if (!b || id !== "v0") return [];
      return [[x, b.label], [model.series[0] ?? "件数", `${fmtNum(b.values[0])}（${fmtNum(Math.round((Math.abs(b.values[0]) / sum) * 1000) / 10)}%）`], ...(b.rows.length > 1 ? [["行", `${b.rows.length}`] as [string, string]] : [])];
    };
  } else if (model.kind === "hist") {
    const names = model.bins.map((b) => fmtNum(b.lo));
    const cat = { type: "category", data: names, axisTick: { show: false }, axisLine, axisLabel: catLabel };
    xAxis = base ? [cat, { ...cat, show: false }] : [cat];
    yAxis = valueAxis({ minInterval: 1 });
    const common = { type: "bar", barCategoryGap: "6%" };
    // 平均・中央値の線は、その値が入るビンの上に（ラベルは値そのもの）
    const binOf = (v: number | null) => (v === null ? null : names[Math.min(model.bins.length - 1, Math.max(0, Math.floor((v - model.lo) / ((model.hi - model.lo) / model.bins.length))))]);
    const marks: Record<string, unknown>[] = [];
    if (opts.marks?.includes("avg") && model.stats.avg !== null) marks.push({ xAxis: binOf(model.stats.avg), name: "平均", lineStyle: { color: c.ink, type: "dotted", width: 1.5 }, label: { formatter: `平均 ${fmtNum(model.stats.avg)}`, color: c.ink } });
    if (opts.marks?.includes("median") && model.stats.median !== null) marks.push({ xAxis: binOf(model.stats.median), name: "中央値", lineStyle: { color: c.muted, type: "dashed", width: 1.5 }, label: { formatter: `中央値 ${fmtNum(model.stats.median)}`, color: c.muted } });
    const guides = valueMarks("yAxis", null);
    series.push({
      ...common, id: "v0", name: "件数", xAxisIndex: 0, z: 2, label: valueLabel("top"),
      data: model.bins.map((b, i) => {
        const lk = look?.[`h${i}`];
        return { value: b.rows.length, itemStyle: { color: lk?.color ?? color(0, false, "件数"), opacity: on(b.rows) ? 1 : DIM, borderRadius: [2, 2, 0, 0] }, label: label(lk?.label, "top") };
      }),
      ...(marks.length || guides ? { markLine: { silent: true, symbol: "none", animation: false, label: { position: "insideEndTop", fontSize: 11, fontFamily: c.font }, data: [...marks, ...((guides?.data as Record<string, unknown>[]) ?? [])] } } : {}),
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
  } else if (model.kind === "heat") {
    const m = model;
    const width = Math.min(90, Math.max(30, m.labelWidth));
    xAxis = { type: "category", data: m.colNames, splitArea: { show: false }, axisTick: { show: false }, axisLine: { show: false }, axisLabel: catLabel };
    yAxis = { type: "category", data: m.rowNames, inverse: true, axisTick: { show: false }, axisLine: { show: false }, axisLabel: { ...axisLabel, color: c.ink, hideOverlap: false, formatter: (v: string) => clip(String(v), width) } };
    visualMap = { show: true, type: "continuous", min: 0, max: Math.max(1, m.max), calculable: false, orient: "horizontal", left: "center", bottom: 0, itemWidth: 10, itemHeight: o.small ? 90 : 140,
      text: [fmtNum(Math.max(1, m.max)), "0"], textStyle: { color: c.muted, fontSize: 11 }, inRange: { color: [c.surface, c.series[0]] }, seriesIndex: 0 };
    series.push({
      id: "v0", type: "heatmap", name: columns[spec.ys[0] ?? -1] ?? "件数", z: 2,
      itemStyle: { borderColor: c.surface, borderWidth: 1, borderRadius: 2 },
      label: opts.labels ? { show: true, fontSize: 10, color: c.ink, formatter: (p: { value: number[] }) => (p.value[2] ? fmtNum(p.value[2]) : "") } : { show: false },
      emphasis: { itemStyle: { borderColor: c.ink, borderWidth: 1.5 } },
      data: m.cells.map((cell, i) => {
        const lk = look?.[`m${i}`];
        return { value: [cell.c, cell.r, cell.value], itemStyle: { ...(lk?.color ? { color: lk.color } : {}), opacity: on(cell.rows) ? 1 : DIM } };
      }),
    });
    legend = [];
    rowsAt = (id, i) => (id === "v0" ? m.cells[i]?.rows ?? [] : []);
    tipAt = (id, i) => {
      const cell = m.cells[i];
      if (!cell || id !== "v0") return [];
      return [[x, `${m.rowNames[cell.r]}・${m.colNames[cell.c]}`], [spec.ys[0] !== undefined && spec.ys[0] >= 0 ? columns[spec.ys[0]] : "件数", fmtNum(cell.value)], ["行", `${cell.rows.length}`]];
    };
  } else if (!isMoreModel(model)) {
    const m = model as XyModel;
    const span = m.xhi - m.xlo;
    const names = m.names;
    xAxis = names
      // 項目の横軸（年月・曜日…）: 番号の所にだけ名前（多ければ間を空けて）
      ? { type: "value", min: -0.5, max: names.length - 0.5, axisTick: { show: false }, splitLine: { show: false }, axisLine,
        axisLabel: { ...catLabel, customValues: names.map((_n, i) => i).filter((i) => i % Math.ceil(names.length / (mini ? 4 : 12)) === 0), formatter: (v: number) => names[v] ?? "" } }
      : m.time
      ? { type: "time", axisLine, axisTick: { show: false }, splitLine: { show: false }, ...(mini ? { splitNumber: 3 } : {}), ...axes.x, axisLabel: { ...catLabel, formatter: (v: number) => (mini ? shortTime(v, span) : fmtTime(v, span)) } }
      : { type: "value", scale: true, splitLine: { show: false }, axisLine, ...(mini ? { splitNumber: 3 } : {}), ...axes.x, axisLabel: { ...catLabel, formatter: (v: number) => fmtNum(v) } };
    const line = m.kind === "line" || m.kind === "area";
    const useRight = line && !percent && m.groups.some((g) => right.has(g.name));
    const left = valueAxis({ scale: m.kind === "scatter" });
    // 縦軸は端に（項目の横軸の 0 番目の所に出さない）
    const edge = (axis: object) => (names ? { ...axis, axisLine: { show: false, onZero: false } } : axis);
    yAxis = useRight ? [edge(left), edge(rightAxis())] : edge(left);
    // 積み上げ: 横軸の値をそろえる（ない点は 0）。100% は横軸ごとの合計で割る
    const stackXs = line && stacked ? [...new Set(m.groups.flatMap((g) => g.points.map((p) => p.x)))].sort((a, b) => a - b) : null;
    const totals = stackXs && percent ? stackXs.map((xv) => m.groups.reduce((a, g) => a + Math.abs(g.points.find((p) => p.x === xv)?.y ?? 0), 0) || 1) : null;
    const picked: Point[][] = m.groups.map((g) => (some ? g.points.filter((p) => p.rows.some((r) => sel.has(r))) : []));
    const at = (v: string) => { const t = names ? (names.includes(v) ? names.indexOf(v) : NaN) : m.time ? timeOf(v) : Number(v); return Number.isFinite(t) ? t : null; };
    /** いつもと違う点（系列ごとの点の番号。印の系列 u<番号> の並び）。 */
    const oddAt: number[][] = m.groups.map(() => []);
    const shownGroups = m.groups.filter((g) => !hidden.has(g.name)).length;
    const endValue = Boolean(mini) && line && m.groups.length === 1 && !opts.labels;
    m.groups.forEach((g, s) => {
      const col = color(s, g.other, g.name);
      const dots = !line || g.points.length <= 80 || Boolean(look);
      const dotSize = !mini ? 7 : g.points.length > 16 ? 4 : 6;
      const styled = Boolean(look);
      const axis = useRight && right.has(g.name) ? 1 : 0;
      const marks = s === 0 ? { markLine: valueMarks("yAxis", m.groups.length === 1 ? m.stats : null), markArea: bandMarks("xAxis", at) } : {};
      let data: unknown[];
      if (stackXs) {
        const byX = new Map(g.points.map((p, i) => [p.x, [p, i] as const]));
        data = stackXs.map((xv, k) => {
          const hit = byX.get(xv);
          const v = hit ? hit[0].y : 0;
          return [xv, totals ? (Math.abs(v) / totals[k]) * 100 : v];
        });
      } else {
        data = g.points.map((p, i) => {
          const lk = look?.[`c${s}.${i}`];
          return styled ? { value: [p.x, p.y], itemStyle: lk?.color ? { color: lk.color } : undefined, label: label(lk?.label, "top") } : [p.x, p.y];
        });
      }
      if (line) {
        series.push({
          id: `v${s}`, type: "line", name: g.name, z: 2, data, showSymbol: dots && !stackXs, symbol: "circle", symbolSize: dotSize, connectNulls: true, yAxisIndex: axis,
          smooth: opts.smooth ? 0.35 : false, ...(stackXs ? { stack: "v" } : {}), label: valueLabel("top"),
          // 小さなグラフは、線の終わりに今の値を
          ...(endValue ? { endLabel: { show: true, formatter: (q: { value: number[] }) => endText(q.value[1]), color: c.ink, fontSize: 11, fontWeight: "bold", distance: 6 } } : {}),
          ...(m.kind === "area" ? { areaStyle: { color: col, opacity: some ? 0.12 : stacked ? 0.55 : 0.28 } } : {}),
          lineStyle: { width: 2, color: col, opacity: some ? 0.55 : 1 }, itemStyle: { color: col, borderColor: c.surface, borderWidth: mini ? 0.5 : 1.5, opacity: some ? DIM : 1 },
          emphasis: { focus: "none", scale: 1.4 }, ...marks,
        });
      } else {
        const large = g.points.length > LARGE && !styled;
        series.push({
          id: `v${s}`, type: "scatter", name: g.name, z: 2, data, symbolSize: mini ? 6 : 8, large, largeThreshold: LARGE, label: valueLabel("top"),
          itemStyle: { color: col, borderColor: c.surface, borderWidth: large ? 0 : 1, opacity: some ? DIM : 0.9 }, emphasis: { focus: "none", scale: 1.3 }, ...marks,
        });
      }
      const u = m.unusual?.[s];
      if (u && line && !stackXs && !hidden.has(g.name)) {
        // ふだんの幅の帯（系列が 1 つ見えているときだけ。重なって読めなくならないように）: 下の線に幅を積み上げて塗る
        if (shownGroups === 1 && u.lo.some((v) => v !== null)) {
          const band = { type: "line", z: 1, silent: true, tooltip: { show: false }, showSymbol: false, symbol: "none", yAxisIndex: axis, stack: `w${s}`, lineStyle: { opacity: 0 }, itemStyle: { color: col }, connectNulls: false, animation: false };
          series.push({ ...band, id: `wl${s}`, name: `${g.name}（ふだんの下）`, data: g.points.map((p, i) => [p.x, u.lo[i]]) });
          series.push({ ...band, id: `wh${s}`, name: `${g.name}（ふだんの幅）`, areaStyle: { color: col, opacity: 0.13 },
            data: g.points.map((p, i) => [p.x, u.lo[i] === null || u.hi[i] === null ? null : u.hi[i]! - u.lo[i]!]) });
        }
        oddAt[s] = u.flag.flatMap((f, i) => (f ? [i] : []));
        if (oddAt[s].length) series.push({
          id: `u${s}`, type: "scatter", name: `${g.name}（いつもと違う）`, z: 4, yAxisIndex: axis, symbol: "circle", symbolSize: 14,
          itemStyle: { color: "rgba(0,0,0,0)", borderColor: bad, borderWidth: 2 }, emphasis: { scale: 1.15 },
          data: oddAt[s].map((i) => [g.points[i].x, g.points[i].y]),
        });
      }
      if (picked[s].length && !hidden.has(g.name) && !stackXs) series.push({
        id: `p${s}`, type: "scatter", name: `${g.name}（選択）`, z: 3, symbolSize: (line ? 8 : 9) - (mini ? 2 : 0), yAxisIndex: axis,
        itemStyle: { color: col, borderColor: c.ink, borderWidth: 1.2, opacity: 1 }, data: picked[s].map((p) => [p.x, p.y]),
      });
    });
    if ((base?.kind === "line" || base?.kind === "area" || base?.kind === "scatter") && !stackXs) {
      const b = base as XyModel;
      b.groups.forEach((g, s) => {
        const at2 = m.groups.findIndex((h) => h.name === g.name);
        const col = color(at2 >= 0 ? at2 : s, g.other, g.name);
        if (hidden.has(g.name)) return;
        const axis = useRight && right.has(g.name) ? 1 : 0;
        series.push(line
          ? { id: `g${s}`, type: "line", name: `${g.name}（全体）`, z: 1, silent: true, tooltip: { show: false }, showSymbol: false, yAxisIndex: axis, smooth: opts.smooth ? 0.35 : false, data: g.points.map((p) => [p.x, p.y]), lineStyle: { width: 2, color: col, opacity: GHOST }, itemStyle: { color: col } }
          : { id: `g${s}`, type: "scatter", name: `${g.name}（全体）`, z: 1, silent: true, tooltip: { show: false }, symbolSize: 7, large: g.points.length > LARGE, data: g.points.map((p) => [p.x, p.y]), itemStyle: { color: col, opacity: GHOST } });
      });
    }
    legend = m.groups.map((g, s) => ({ label: g.name, color: color(s, g.other, g.name) }));
    /** 印 → [点, 系列の名前, 系列の中の点の番号（分からなければ -1）]。 */
    const pointAt = (id: string, i: number): [Point | undefined, string, number] => {
      const s = Number(id.slice(1));
      const name = m.groups[s]?.name ?? "";
      if (id.startsWith("v")) {
        if (stackXs) { const xv = stackXs[i]; const k = m.groups[s]?.points.findIndex((p) => p.x === xv) ?? -1; return [m.groups[s]?.points[k], name, k]; }
        return [m.groups[s]?.points[i], name, i];
      }
      if (id.startsWith("u")) { const k = oddAt[s]?.[i] ?? -1; return [m.groups[s]?.points[k], name, k]; }
      if (id.startsWith("p")) { const p = picked[s]?.[i]; return [p, name, p ? m.groups[s].points.indexOf(p) : -1]; }
      return [undefined, "", -1];
    };
    rowsAt = (id, i) => pointAt(id, i)[0]?.rows ?? [];
    tipAt = (id, i) => {
      const [p, name, k] = pointAt(id, i);
      if (!p) return [];
      const xs = names ? names[p.x] : !m.time ? fmtNum(p.x) : p.rows.length ? cellText(rows[p.rows[0]]?.[spec.x]) : fmtTime(p.x, m.xhi - m.xlo);
      const pct = totals && stackXs ? `（${fmtNum(Math.round((Math.abs(p.y) / totals[stackXs.indexOf(p.x)]) * 1000) / 10)}%）` : "";
      const u = m.unusual?.[Number(id.slice(1))];
      const odd = u && k >= 0 ? unusualText(u, k, fmtNum) : "";
      return [[x, xs], [name, fmtNum(p.y) + pct], ...(p.rows.length > 1 ? [["行", `${p.rows.length}`] as [string, string]] : []), ...(odd ? [["いつもと違う", odd] as [string, string]] : [])];
    };
  }

  legend = mode === "hide" || (mode === "auto" && count < 2) ? [] : legend;
  const at = opts.legendAt ?? "top";
  const side = at === "left" || at === "right";
  const sideW = o.small ? 110 : 150;
  // 線の終わりの値の所（軸をそろえるグラフどうしで描く幅が変わらないように、軸の終わりの値の幅で）
  const endRoom = Math.max(24, 14 + textWidth(endText(axes.y?.max ?? ("yhi" in model ? model.yhi : 0))));
  const grid = {
    // 時間の軸は右端の日付が枠の外に出て切れるので、ラベルの半分だけ空ける
    left: 6 + (showLegend && at === "left" ? sideW : 0), right: ((xAxis as { type?: string } | undefined)?.type === "time" ? (mini ? endRoom : 32) : o.small ? 12 : 18) + (showLegend && at === "right" ? sideW : 0),
    top: showLegend && at === "top" ? 30 : 10, bottom: (showLegend && at === "bottom" ? 30 : 4) + (model.kind === "heat" ? 30 : 0),
    outerBoundsMode: "same", outerBoundsContain: "axisLabel",
  };
  const option: Record<string, unknown> = {
    animation: o.animation !== false,
    animationDuration: 250,
    animationDurationUpdate: 250,
    textStyle: { fontFamily: c.font },
    grid,
    legend: showLegend
      ? {
        show: true, type: "scroll", ...(side ? { orient: "vertical", top: 8, bottom: 8, [at]: 2, width: sideW - 10 } : { [at]: 2, left: 2, right: 2 }),
        data: legend.map((l) => l.label), selectedMode: true, icon: "roundRect", itemWidth: 10, itemHeight: 10, itemGap: side ? 6 : 12,
        ...(side ? { formatter: (n: string) => clip(n, sideW - 34) } : {}),
        textStyle: { color: c.ink, fontSize: 12 }, inactiveColor: c.grid, itemStyle: { opacity: 1, borderWidth: 0 }, lineStyle: { opacity: 1 },
        selected: Object.fromEntries(legend.map((l) => [l.label, !hidden.has(l.label)])),
        pageIconColor: c.muted, pageTextStyle: { color: c.muted },
      }
      : { show: false },
    tooltip: {
      trigger: "item", confine: true, transitionDuration: 0, backgroundColor: c.surface, borderColor: c.grid, padding: [4, 8],
      textStyle: { color: c.ink, fontSize: 12, fontFamily: c.font },
      formatter: (p: { seriesId?: string; dataIndex: number } & MarkExtra) => tipAt(p.seriesId ?? "", p.dataIndex, p).map(([k, v]) => `<div><span style="color:${c.muted}">${esc(k)}</span> ${esc(v)}</div>`).join(""),
    },
    ...(model.kind === "pie" || (more && !more.xAxis) ? {} : { xAxis, yAxis }),
    ...(visualMap ? { visualMap } : {}),
    ...(more?.extra ?? {}),
    series,
  };
  return { option, rowsAt, tipAt, legend };
}
