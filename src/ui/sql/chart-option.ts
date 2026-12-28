// グラフの中身（chart-model）→ ECharts の option。DOM なし（色は呼ぶ側で解いて渡す。単体テストが読む）。
// 形ごとの中身は chart-option-bars.ts（棒・円・ヒストグラム・カレンダーヒート）・chart-option-xy.ts（折れ線・面・散布図）・
// chart-more-option.ts（サンキーなどの足した形）、どの形でも使う色・軸・文字の決まりは chart-option-pen.ts。
// 系列の id: 値 v<番号>、選んだ点 p<番号>（折れ線・面・散布図）、全体（絞り込む前）g<番号>。全体は薄く後ろに重ね、押せない。
// 細かな決め方（spec.opts）: 縦棒・積み上げ・100% 積み上げ・滑らかな線・値の表示・凡例の位置・斜めの文字・右の軸・基準線・網掛け・平均と中央値の線。
// いつもと違う（model.unusual）: 折れ線・面はふだんの幅を帯（w<番号>: 下の線と幅を積み上げ）、外れた点に輪（u<番号>）。棒は外れた棒の縁を赤に。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { type ChartSpec, type Model, clip, isMoreModel, seriesOf, textWidth } from "./chart-model";
import { type MarkExtra, type MoreParts, moreParts } from "./chart-more-option";
import { barParts, heatParts, histParts, pieParts } from "./chart-option-bars";
import { DIM, type Pen, type ShapeParts, penOf } from "./chart-option-pen";
import { endText, xyParts } from "./chart-option-xy";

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

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** 足した形（サンキー・ツリーマップ・サンバースト・箱ひげ・レーダー・タイムライン）の中身。ほかの形は null。 */
function moreOf({ model, columns, rows, spec, selected, look, palette, small, legend, hidden }: OptionInput): MoreParts | null {
  if (!isMoreModel(model)) return null;
  return moreParts({ model, columns, rows, spec, selected: selected ?? new Set<number>(), look, palette, small, hidden: spec.legend === "hide" ? undefined : hidden,
    legendTop: legend !== false && (spec.opts?.legendAt ?? "top") === "top", dim: DIM });
}

function shapeOf(pen: Pen, model: Model): ShapeParts {
  if (isMoreModel(model)) throw new Error("足した形は moreOf で");
  if (model.kind === "bar") return barParts(pen, model);
  if (model.kind === "pie") return pieParts(pen, model);
  if (model.kind === "hist") return histParts(pen, model);
  if (model.kind === "heat") return heatParts(pen, model);
  return xyParts(pen, model);
}

/** 描く所のまわりの空き（凡例・軸の文字の分）。 */
function gridOf({ o, opts, showLegend }: Pen, parts: ShapeParts) {
  const { model, small, mini, axes } = o;
  const at = opts.legendAt ?? "top";
  const legendAt = (side: string, px: number, none = 0) => (showLegend && at === side ? px : none);
  const sideW = small ? 110 : 150;
  // 線の終わりの値の所（軸をそろえるグラフどうしで描く幅が変わらないように、軸の終わりの値の幅で）
  const endRoom = Math.max(24, 14 + textWidth(endText(axes?.y?.max ?? ("yhi" in model ? model.yhi : 0))));
  const time = (parts.xAxis as { type?: string } | undefined)?.type === "time";
  return {
    // 時間の軸は右端の日付が枠の外に出て切れるので、ラベルの半分だけ空ける
    left: 6 + legendAt("left", sideW), right: (time ? (mini ? endRoom : 32) : small ? 12 : 18) + legendAt("right", sideW),
    top: legendAt("top", 30, 10), bottom: legendAt("bottom", 30, 4) + (model.kind === "heat" ? 30 : 0),
    outerBoundsMode: "same", outerBoundsContain: "axisLabel",
  };
}

function legendOf({ o, opts, c, showLegend, hidden }: Pen, legend: Built["legend"]) {
  if (!showLegend) return { show: false };
  const at = opts.legendAt ?? "top";
  const side = at === "left" || at === "right";
  const sideW = o.small ? 110 : 150;
  return {
    show: true, type: "scroll", ...(side ? { orient: "vertical", top: 8, bottom: 8, [at]: 2, width: sideW - 10 } : { [at]: 2, left: 2, right: 2 }),
    data: legend.map((l) => l.label), selectedMode: true, icon: "roundRect", itemWidth: 10, itemHeight: 10, itemGap: side ? 6 : 12,
    ...(side ? { formatter: (n: string) => clip(n, sideW - 34) } : {}),
    textStyle: { color: c.ink, fontSize: 12 }, inactiveColor: c.grid, itemStyle: { opacity: 1, borderWidth: 0 }, lineStyle: { opacity: 1 },
    selected: Object.fromEntries(legend.map((l) => [l.label, !hidden.has(l.label)])),
    pageIconColor: c.muted, pageTextStyle: { color: c.muted },
  };
}

function tooltipOf(c: Palette, tipAt: Built["tipAt"]) {
  return {
    trigger: "item", confine: true, transitionDuration: 0, backgroundColor: c.surface, borderColor: c.grid, padding: [4, 8],
    textStyle: { color: c.ink, fontSize: 12, fontFamily: c.font },
    formatter: (p: { seriesId?: string; dataIndex: number } & MarkExtra) => tipAt(p.seriesId ?? "", p.dataIndex, p).map(([k, v]) => `<div><span style="color:${c.muted}">${esc(k)}</span> ${esc(v)}</div>`).join(""),
  };
}

export function chartOption(o: OptionInput): Built {
  const { model, spec, palette: c } = o;
  const more = moreOf(o);
  // 凡例に出る系列の数（円は項目の数、カレンダーヒートは 0）
  const count = more ? more.legend.length : seriesOf(model).length;
  const pen = penOf(o, count);
  const parts: ShapeParts = more ?? shapeOf(pen, model);
  const mode = spec.legend ?? "auto";
  const legend = mode === "hide" || (mode === "auto" && count < 2) ? [] : parts.legend;
  const { series, xAxis, yAxis, visualMap, rowsAt, tipAt } = parts;
  const option: Record<string, unknown> = {
    animation: o.animation !== false,
    animationDuration: 250,
    animationDurationUpdate: 250,
    textStyle: { fontFamily: c.font },
    grid: gridOf(pen, parts),
    legend: legendOf(pen, legend),
    tooltip: tooltipOf(c, tipAt),
    ...(model.kind === "pie" || (more && !more.xAxis) ? {} : { xAxis, yAxis }),
    ...(visualMap ? { visualMap } : {}),
    ...(more?.extra ?? {}),
    series: [...series],
  };
  return { option, rowsAt, tipAt, legend };
}
