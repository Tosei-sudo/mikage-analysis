// グラフの描き方（chart-option）の、どの形でも使う決まり: 色・選んだ行・軸・値の文字・基準線・網掛け。
import { type ChartOpts, type Model, SLOTS, fmtNum } from "./chart-model";
import type { AxisRange, Built, Looks, OptionInput, Palette } from "./chart-option";

/** 選んでいないものの濃さ・全体の濃さ。 */
export const DIM = 0.28;
export const GHOST = 0.22;

/** 形ごとに作る中身。 */
export interface ShapeParts {
  series: Record<string, unknown>[];
  xAxis?: unknown;
  yAxis?: unknown;
  visualMap?: unknown;
  legend: Built["legend"];
  rowsAt: Built["rowsAt"];
  tipAt: Built["tipAt"];
}

type AxisKey = "xAxis" | "yAxis";
type MarkStats = { avg: number | null; median: number | null };

export interface Pen {
  o: OptionInput;
  opts: ChartOpts;
  c: Palette;
  look?: Looks;
  /** 全体（絞り込む前。形が同じときだけ）。 */
  base: Model | null;
  sel: Set<number>;
  /** 選んだ行があるか・その印に選んだ行があるか（選んでいなければいつも true）。 */
  some: boolean;
  on: (rows: number[]) => boolean;
  color: (i: number, other?: boolean, name?: string) => string;
  showLegend: boolean;
  /** 凡例で隠した系列（凡例がなければ隠せない）。 */
  hidden: Set<string>;
  percent: boolean;
  stacked: boolean;
  /** 右の軸に出す系列。 */
  right: Set<string>;
  /** いつもと違うの印の色。 */
  bad: string;
  /** 横軸の列の名前（吹き出しの 1 行目）。 */
  x: string;
  axisLabel: Record<string, unknown>;
  catLabel: Record<string, unknown>;
  axisLine: object;
  valueAxis: (extra?: Record<string, unknown>) => Record<string, unknown>;
  /** 右の軸（左の軸の範囲は使わない）。 */
  rightAxis: (extra?: Record<string, unknown>) => Record<string, unknown>;
  /** 式で添える文字・値の文字。 */
  label: (text: string | undefined, position: string) => object | undefined;
  valueLabel: (position: string) => object | undefined;
  /** 基準線・平均と中央値の線（値の軸 dim の上に）。 */
  valueMarks: (dim: AxisKey, stats: MarkStats | null) => { data: Record<string, unknown>[]; [key: string]: unknown } | undefined;
  /** 網掛け（横軸・項目の範囲）。at: 範囲の端の値 → 軸の値。 */
  bandMarks: (dim: AxisKey, at: (v: string) => unknown) => Record<string, unknown> | undefined;
}

/** 値がすべて整数（件数など）の軸は、目盛りも整数に（0 と 1 の間に 0.2 や 0.5 を出さない）。割合（100% 積み上げ）の軸には使わない。 */
export const wholeTicks = (values: number[]): { minInterval?: 1 } => (values.length && values.every(Number.isInteger) ? { minInterval: 1 } : {});

/** 値の軸と、値の文字。 */
function valuesOf({ mini, axes = {} }: OptionInput, opts: ChartOpts, c: Palette, axisLabel: Record<string, unknown>) {
  const percent = opts.stack === "percent";
  const fmtValue = (v: number) => (percent ? `${fmtNum(Math.round(v * 10) / 10)}%` : fmtNum(v));
  const range: Partial<AxisRange> = percent ? { max: 100, min: 0 } : axes.y ?? {};
  const valueAxis: Pen["valueAxis"] = (extra = {}) => ({
    type: "value", axisLabel: { ...axisLabel, formatter: (v: number) => fmtValue(v) }, splitLine: { lineStyle: { color: c.grid } }, axisLine: { show: false }, ...(mini ? { splitNumber: 3 } : {}), ...range, ...extra,
  });
  const rightAxis: Pen["rightAxis"] = (extra = {}) => { const { min: _a, max: _b, interval: _c, ...rest } = valueAxis({ splitLine: { show: false }, ...extra }); return { ...rest, ...axes.right }; };
  const valueLabel: Pen["valueLabel"] = (position) => (opts.labels
    ? { show: true, position, formatter: (p: { value: unknown }) => { const v = Number(Array.isArray(p.value) ? p.value[1] : p.value); return v ? fmtValue(v) : ""; }, color: c.ink, fontSize: 11 } : undefined);
  return { percent, valueAxis, rightAxis, valueLabel };
}

/** 平均・中央値の線（at は値 → 軸の値）。avgInk は平均の線と文字の色、width は中央値の線の太さ。 */
export function statMarks({ opts, c }: Pick<Pen, "opts" | "c">, dim: AxisKey, stats: MarkStats, at: (v: number) => unknown, avgInk: string, width: number): Record<string, unknown>[] {
  const data: Record<string, unknown>[] = [];
  if (opts.marks?.includes("avg") && stats.avg !== null) data.push({ [dim]: at(stats.avg), name: "平均", lineStyle: { color: avgInk, type: "dotted", width: 1.5 }, label: { formatter: `平均 ${fmtNum(stats.avg)}`, color: avgInk } });
  if (opts.marks?.includes("median") && stats.median !== null) data.push({ [dim]: at(stats.median), name: "中央値", lineStyle: { color: c.muted, type: "dashed", width }, label: { formatter: `中央値 ${fmtNum(stats.median)}`, color: c.muted } });
  return data;
}

/** 基準線・平均と中央値の線・網掛け。 */
function marksOf(opts: ChartOpts, c: Palette, percent: boolean): Pick<Pen, "valueMarks" | "bandMarks"> {
  return {
    valueMarks: (dim, stats) => {
      const data: Record<string, unknown>[] = (opts.guides ?? []).map((g) => {
        const color = g.color ?? c.ink;
        return { [dim]: g.value, name: g.label, lineStyle: { color, type: "dashed", width: 1.5 }, label: { formatter: `${g.label ? `${g.label} ` : ""}${fmtNum(g.value)}`, color } };
      });
      if (stats && !percent) data.push(...statMarks({ opts, c }, dim, stats, (v) => v, c.muted, 1));
      return data.length ? { silent: true, symbol: "none", animation: false, label: { position: "insideEndTop", fontSize: 11, fontFamily: c.font }, data } : undefined;
    },
    bandMarks: (dim, at) => {
      const data = (opts.bands ?? []).flatMap((b) => {
        const [a, z] = [at(b.from), at(b.to)];
        return a === null || z === null ? [] : [[{ [dim]: a, name: b.label, itemStyle: { color: b.color ?? c.grid, opacity: 0.35 } }, { [dim]: z }]];
      });
      return data.length ? { silent: true, animation: false, label: { color: c.muted, fontSize: 11, position: "insideTop" }, data } : undefined;
    },
  };
}

/** count は凡例に出る系列の数（凡例を出すかを決める）。 */
export function penOf(o: OptionInput, count: number): Pen {
  const { model, spec, palette: c } = o;
  const opts = spec.opts ?? {};
  const sel = o.selected ?? new Set<number>();
  const some = sel.size > 0;
  const own = spec.colors ?? {};
  const mode = spec.legend ?? "auto";
  const showLegend = o.legend !== false && count > 0 && (mode === "show" || (mode === "auto" && count >= 2));
  const axisLabel = { color: c.muted, fontSize: o.mini ? 10 : 11, fontFamily: c.font, hideOverlap: true };
  const values = valuesOf(o, opts, c, axisLabel);
  return {
    o, opts, c, look: o.look, base: o.base && o.base.kind === model.kind ? o.base : null, sel, some,
    on: (rows) => !some || rows.some((r) => sel.has(r)),
    color: (i, other = false, name = "") => own[name] ?? (other ? c.other : c.series[i % SLOTS] ?? c.series[0]),
    // 凡例がなければ隠せない（凡例で隠した系列は凡例を消すと戻る）
    showLegend, hidden: showLegend ? o.hidden ?? new Set<string>() : new Set<string>(),
    stacked: Boolean(opts.stack), right: new Set(opts.right ?? []), bad: c.bad || "#d92d20", x: o.columns[spec.x] ?? "",
    axisLabel, catLabel: opts.rotate ? { ...axisLabel, rotate: 40, hideOverlap: false } : axisLabel, axisLine: { lineStyle: { color: c.muted } },
    ...values, ...marksOf(opts, c, values.percent),
    label: (text, position) => (text ? { show: true, position, formatter: text.replace(/\{/g, "(").replace(/\}/g, ")"), color: c.muted, fontSize: 11 } : undefined),
  };
}

/** 吹き出しの「行」（2 行以上のときだけ）・「いつもと違う」（あれば）。 */
export const rowsTip = (rows: number[]): [string, string][] => (rows.length > 1 ? [["行", `${rows.length}`]] : []);
export const oddTip = (text: string): [string, string][] => (text ? [["いつもと違う", text]] : []);
