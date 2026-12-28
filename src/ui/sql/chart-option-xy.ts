// グラフの描き方（chart-option）のうち、折れ線・面・散布図。
import { cellText } from "../../sql/csv";
import { type Group, type Point, type XyModel, fmtNum, fmtTime, timeOf } from "./chart-model";
import { DIM, GHOST, type Pen, type ShapeParts, oddTip, rowsTip, wholeTicks } from "./chart-option-pen";
import { dayText } from "../../core/zone";
import { unusualText } from "./chart-unusual";

/** これを超える点の散布図は、軽い描き方（large）にする。 */
const LARGE = 4000;

/** 線の終わりに添える値（およそ 3 桁）。 */
export const endText = (v: number) => fmtNum(Number(v.toFixed(Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2)));

/** 小さなグラフの時刻の軸の文字（1 年ほどまでは「9/28」、長ければ「2026-09」）。 */
function shortTime(ms: number, span: number): string {
  if (span < 2 * 86_400_000) return fmtTime(ms, span);
  const day = dayText(ms);
  return span > 400 * 86_400_000 ? day.slice(0, 7) : `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
}

/** 系列を作るときに使うもの。 */
interface Xy {
  pen: Pen;
  m: XyModel;
  /** 折れ線・面（散布図でない）。 */
  line: boolean;
  /** 系列の軸（1 は右）。 */
  axisOf: (name: string) => number;
  /** 積み上げ: そろえた横軸の値（ない点は 0）。totals は 100% 積み上げの、横軸ごとの合計。 */
  stackXs: number[] | null;
  totals: number[] | null;
  /** 選んだ点（系列ごと）。 */
  picked: Point[][];
  /** いつもと違う点（系列ごとの点の番号。印の系列 u<番号> の並び）。 */
  oddAt: number[][];
}

function xAxisOf({ o, catLabel, axisLine }: Pen, m: XyModel) {
  const { mini, axes = {} } = o;
  const span = m.xhi - m.xlo;
  const names = m.names;
  // 項目の横軸（年月・曜日…）: 番号の所にだけ名前（多ければ間を空けて）
  if (names) return { type: "value", min: -0.5, max: names.length - 0.5, axisTick: { show: false }, splitLine: { show: false }, axisLine,
    axisLabel: { ...catLabel, customValues: names.map((_n, i) => i).filter((i) => i % Math.ceil(names.length / (mini ? 4 : 12)) === 0), formatter: (v: number) => names[v] ?? "" } };
  const few = mini ? { splitNumber: 3 } : {};
  return m.time
    ? { type: "time", axisLine, axisTick: { show: false }, splitLine: { show: false }, ...few, ...axes.x, axisLabel: { ...catLabel, formatter: (v: number) => (mini ? shortTime(v, span) : fmtTime(v, span)) } }
    : { type: "value", scale: true, splitLine: { show: false }, axisLine, ...few, ...wholeTicks(m.groups.flatMap((g) => g.points.map((p) => p.x))), ...axes.x, axisLabel: { ...catLabel, formatter: (v: number) => fmtNum(v) } };
}

function yAxisOf(pen: Pen, m: XyModel, useRight: boolean) {
  const ticks = (right: boolean) => (pen.percent ? {} : wholeTicks(m.groups.filter((g) => !useRight || pen.right.has(g.name) === right).flatMap((g) => g.points.map((p) => p.y))));
  const left = pen.valueAxis({ scale: m.kind === "scatter", ...ticks(false) });
  // 縦軸は端に（項目の横軸の 0 番目の所に出さない）
  const edge = (axis: object) => (m.names ? { ...axis, axisLine: { show: false, onZero: false } } : axis);
  return useRight ? [edge(left), edge(pen.rightAxis(ticks(true)))] : edge(left);
}

/** 点の値（積み上げは横軸の値をそろえ、100% は横軸ごとの合計で割る。式の色・文字があれば点ごとに持たせる）。 */
function dataOf({ pen, stackXs, totals }: Xy, g: Group, s: number): unknown[] {
  const { look } = pen;
  if (stackXs) {
    const byX = new Map(g.points.map((p) => [p.x, p]));
    return stackXs.map((xv, k) => {
      const hit = byX.get(xv);
      const v = hit ? hit.y : 0;
      return [xv, totals ? (Math.abs(v) / totals[k]) * 100 : v];
    });
  }
  if (!look) return g.points.map((p) => [p.x, p.y]);
  return g.points.map((p, i) => {
    const lk = look[`c${s}.${i}`];
    return { value: [p.x, p.y], itemStyle: lk?.color ? { color: lk.color } : undefined, label: pen.label(lk?.label, "top") };
  });
}

function lineSeries(xy: Xy, g: Group, s: number, col: string, marks: object) {
  const { pen, m, stackXs } = xy;
  const { o, opts, c, some } = pen;
  const { mini } = o;
  const dots = g.points.length <= 80 || Boolean(pen.look);
  const dotSize = !mini ? 7 : g.points.length > 16 ? 4 : 6;
  const endValue = Boolean(mini) && m.groups.length === 1 && !opts.labels;
  return {
    id: `v${s}`, type: "line", name: g.name, z: 2, data: dataOf(xy, g, s), showSymbol: dots && !stackXs, symbol: "circle", symbolSize: dotSize, connectNulls: true, yAxisIndex: xy.axisOf(g.name),
    smooth: opts.smooth ? 0.35 : false, ...(stackXs ? { stack: "v" } : {}), label: pen.valueLabel("top"),
    // 小さなグラフは、線の終わりに今の値を
    ...(endValue ? { endLabel: { show: true, formatter: (q: { value: number[] }) => endText(q.value[1]), color: c.ink, fontSize: 11, fontWeight: "bold", distance: 6 } } : {}),
    ...(m.kind === "area" ? { areaStyle: { color: col, opacity: some ? 0.12 : pen.stacked ? 0.55 : 0.28 } } : {}),
    lineStyle: { width: 2, color: col, opacity: some ? 0.55 : 1 }, itemStyle: { color: col, borderColor: c.surface, borderWidth: mini ? 0.5 : 1.5, opacity: some ? DIM : 1 },
    emphasis: { focus: "none", scale: 1.4 }, ...marks,
  };
}

function scatterSeries(xy: Xy, g: Group, s: number, col: string, marks: object) {
  const { o, c, some, look, valueLabel } = xy.pen;
  const large = g.points.length > LARGE && !look;
  return {
    id: `v${s}`, type: "scatter", name: g.name, z: 2, data: dataOf(xy, g, s), symbolSize: o.mini ? 6 : 8, large, largeThreshold: LARGE, label: valueLabel("top"),
    itemStyle: { color: col, borderColor: c.surface, borderWidth: large ? 0 : 1, opacity: some ? DIM : 0.9 }, emphasis: { focus: "none", scale: 1.3 }, ...marks,
  };
}

/** いつもと違う: ふだんの幅の帯（alone: 系列が 1 つ見えているときだけ。重なって読めなくならないように）と、外れた点の輪。 */
function unusualSeries({ pen, m, axisOf, oddAt }: Xy, g: Group, s: number, col: string, alone: boolean): Record<string, unknown>[] {
  const u = m.unusual![s];
  const out: Record<string, unknown>[] = [];
  const axis = axisOf(g.name);
  if (alone && u.lo.some((v) => v !== null)) {
    // 下の線に幅を積み上げて塗る
    const band = { type: "line", z: 1, silent: true, tooltip: { show: false }, showSymbol: false, symbol: "none", yAxisIndex: axis, stack: `w${s}`, lineStyle: { opacity: 0 }, itemStyle: { color: col }, connectNulls: false, animation: false };
    out.push({ ...band, id: `wl${s}`, name: `${g.name}（ふだんの下）`, data: g.points.map((p, i) => [p.x, u.lo[i]]) });
    out.push({ ...band, id: `wh${s}`, name: `${g.name}（ふだんの幅）`, areaStyle: { color: col, opacity: 0.13 },
      data: g.points.map((p, i) => [p.x, u.lo[i] === null || u.hi[i] === null ? null : u.hi[i]! - u.lo[i]!]) });
  }
  oddAt[s] = u.flag.flatMap((f, i) => (f ? [i] : []));
  if (oddAt[s].length) out.push({
    id: `u${s}`, type: "scatter", name: `${g.name}（いつもと違う）`, z: 4, yAxisIndex: axis, symbol: "circle", symbolSize: 14,
    itemStyle: { color: "rgba(0,0,0,0)", borderColor: pen.bad, borderWidth: 2 }, emphasis: { scale: 1.15 },
    data: oddAt[s].map((i) => [g.points[i].x, g.points[i].y]),
  });
  return out;
}

/** 系列 1 つ分: 値・いつもと違う・選んだ点。 */
function groupSeries(xy: Xy, g: Group, s: number, marks: object, alone: boolean): Record<string, unknown>[] {
  const { pen, m, line, stackXs, picked } = xy;
  const col = pen.color(s, g.other, g.name);
  const out: Record<string, unknown>[] = [line ? lineSeries(xy, g, s, col, marks) : scatterSeries(xy, g, s, col, marks)];
  if (stackXs || pen.hidden.has(g.name)) return out;
  if (m.unusual?.[s] && line) out.push(...unusualSeries(xy, g, s, col, alone));
  if (picked[s].length) out.push({
    id: `p${s}`, type: "scatter", name: `${g.name}（選択）`, z: 3, symbolSize: (line ? 8 : 9) - (pen.o.mini ? 2 : 0), yAxisIndex: xy.axisOf(g.name),
    itemStyle: { color: col, borderColor: pen.c.ink, borderWidth: 1.2, opacity: 1 }, data: picked[s].map((p) => [p.x, p.y]),
  });
  return out;
}

/** 全体（絞り込む前）を薄く後ろに。 */
function ghostSeries({ pen, m, line, axisOf }: Xy, base: XyModel): Record<string, unknown>[] {
  return base.groups.flatMap((g, s) => {
    if (pen.hidden.has(g.name)) return [];
    const at = m.groups.findIndex((h) => h.name === g.name);
    const col = pen.color(at >= 0 ? at : s, g.other, g.name);
    const common = { name: `${g.name}（全体）`, z: 1, silent: true, tooltip: { show: false } };
    const data = g.points.map((p) => [p.x, p.y]);
    return [line
      ? { id: `g${s}`, type: "line", ...common, showSymbol: false, yAxisIndex: axisOf(g.name), smooth: pen.opts.smooth ? 0.35 : false, data, lineStyle: { width: 2, color: col, opacity: GHOST }, itemStyle: { color: col } }
      : { id: `g${s}`, type: "scatter", ...common, symbolSize: 7, large: g.points.length > LARGE, data, itemStyle: { color: col, opacity: GHOST } }];
  });
}

/** 印 → [点, 系列の名前, 系列の中の点の番号（分からなければ -1）]。 */
function pointAt({ m, stackXs, oddAt, picked }: Xy, id: string, i: number): [Point | undefined, string, number] {
  const s = Number(id.slice(1));
  const g = m.groups[s];
  const name = g?.name ?? "";
  if (id.startsWith("v")) {
    const k = stackXs ? g?.points.findIndex((p) => p.x === stackXs[i]) ?? -1 : i;
    return [g?.points[k], name, k];
  }
  if (id.startsWith("u")) { const k = oddAt[s]?.[i] ?? -1; return [g?.points[k], name, k]; }
  if (id.startsWith("p")) { const p = picked[s]?.[i]; return [p, name, p ? g.points.indexOf(p) : -1]; }
  return [undefined, "", -1];
}

function tipOf(xy: Xy, id: string, i: number): [string, string][] {
  const { pen, m, stackXs, totals } = xy;
  const { rows, spec } = pen.o;
  const [p, name, k] = pointAt(xy, id, i);
  if (!p) return [];
  const xs = m.names ? m.names[p.x] : !m.time ? fmtNum(p.x) : p.rows.length ? cellText(rows[p.rows[0]]?.[spec.x]) : fmtTime(p.x, m.xhi - m.xlo);
  const pct = totals && stackXs ? `（${fmtNum(Math.round((Math.abs(p.y) / totals[stackXs.indexOf(p.x)]) * 1000) / 10)}%）` : "";
  const u = m.unusual?.[Number(id.slice(1))];
  return [[pen.x, xs], [name, fmtNum(p.y) + pct], ...rowsTip(p.rows), ...oddTip(u && k >= 0 ? unusualText(u, k, fmtNum) : "")];
}

/** 網掛けの端の値 → 横軸の数（読めなければ null）。 */
function bandAt(m: XyModel, v: string): number | null {
  const t = m.names ? (m.names.includes(v) ? m.names.indexOf(v) : NaN) : m.time ? timeOf(v) : Number(v);
  return Number.isFinite(t) ? t : null;
}

export function xyParts(pen: Pen, m: XyModel): ShapeParts {
  const { base, percent, right, sel, some, hidden, color } = pen;
  const line = m.kind === "line" || m.kind === "area";
  const useRight = line && !percent && m.groups.some((g) => right.has(g.name));
  const stackXs = line && pen.stacked ? [...new Set(m.groups.flatMap((g) => g.points.map((p) => p.x)))].sort((a, b) => a - b) : null;
  const xy: Xy = {
    pen, m, line, axisOf: (name) => (useRight && right.has(name) ? 1 : 0), stackXs,
    totals: stackXs && percent ? stackXs.map((xv) => m.groups.reduce((a, g) => a + Math.abs(g.points.find((p) => p.x === xv)?.y ?? 0), 0) || 1) : null,
    picked: m.groups.map((g) => (some ? g.points.filter((p) => p.rows.some((r) => sel.has(r))) : [])),
    oddAt: m.groups.map(() => []),
  };
  const alone = m.groups.filter((g) => !hidden.has(g.name)).length === 1;
  const series = m.groups.flatMap((g, s) => {
    const marks = s === 0 ? { markLine: pen.valueMarks("yAxis", m.groups.length === 1 ? m.stats : null), markArea: pen.bandMarks("xAxis", (v) => bandAt(m, v)) } : {};
    return groupSeries(xy, g, s, marks, alone);
  });
  if ((base?.kind === "line" || base?.kind === "area" || base?.kind === "scatter") && !stackXs) series.push(...ghostSeries(xy, base as XyModel));
  return {
    xAxis: xAxisOf(pen, m), yAxis: yAxisOf(pen, m, useRight), series,
    legend: m.groups.map((g, s) => ({ label: g.name, color: color(s, g.other, g.name) })),
    rowsAt: (id, i) => pointAt(xy, id, i)[0]?.rows ?? [],
    tipAt: (id, i) => tipOf(xy, id, i),
  };
}
