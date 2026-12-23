// 結果のグラフの題・凡例と、PowerPoint のグラフの中身（DOM を使わない。色は呼ぶ側で 16 進にする）。
import type { ChartDeck, ChartSeries } from "../../export/pptx";
import { SLOTS, barVertical, fmtNum, isMoreModel, type ChartSpec, type Model, type XyModel } from "./chart-model";
import { moreSeries, moreTitle } from "./chart-more";
import { isMidnight } from "../../core/zone";

/** 系列の色（画面と同じ: 決めた色、なければ決まった順の 8 色、「その他」は灰色）。 */
export const seriesColor = (i: number, other = false, name = "", colors: Record<string, string> = {}) => colors[name] ?? (other ? "var(--muted-foreground)" : `var(--s${(i % SLOTS) + 1})`);

/** 値の名前（件数か列の名前）。 */
export const valueName = (columns: string[], spec: ChartSpec) => (spec.ys[0] === undefined || spec.ys[0] < 0 ? "件数" : columns[spec.ys[0]]);

/** 題（例「件数（種類ごと）」「撮像日 の件数の推移」）。 */
export function chartTitle(model: Model, columns: string[], spec: ChartSpec): string {
  const x = columns[spec.x];
  if (isMoreModel(model)) return moreTitle(model);
  if (model.kind === "bar") return spec.color >= 0 && model.series.length > 1 ? `${valueName(columns, spec)}（${x}ごと・${columns[spec.color]}で色分け）` : `${model.series.join("・")}（${x}ごと）`;
  if (model.kind === "pie") return `${model.series[0] ?? "件数"}の内訳（${x}）`;
  if (model.kind === "hist") return `${x} の分布`;
  if (model.kind === "heat") return `${x} の${valueName(columns, spec)}（${model.rowNames.length ? "曜日・時刻など" : ""}）`.replace("（）", "");
  const y = spec.color >= 0 || model.groups.length === 1 ? valueName(columns, spec) : model.groups.map((g) => g.name).join("・");
  return model.kind === "line" ? `${x} ごとの${y}` : `${x} と ${y}`;
}

/** 凡例（決め方が自動なら系列が 2 つ以上のときだけ、表示ならいつも、非表示なら出さない）。 */
export function chartLegend(model: Model, spec?: Pick<ChartSpec, "colors" | "legend">): { label: string; color: string }[] {
  const colors = spec?.colors ?? {};
  // 足した形: 凡例はタイムラインの色分けとレーダーの名前だけ（ほかは図の中に名前）
  const items = isMoreModel(model) ? (model.kind === "timeline" && model.groups.length > 1) || model.kind === "radar" ? moreSeries(model).map((s, i) => ({ label: s.name, color: seriesColor(i, s.other, s.name, colors) })) : []
    : model.kind === "bar" ? model.series.map((name, i) => ({ label: name, color: seriesColor(i, i === model.otherAt, name, colors) }))
    : model.kind === "pie" ? model.bars.map((b, i) => ({ label: b.label, color: seriesColor(i, b.label === "その他", b.label, colors) }))
    : model.kind === "hist" ? [{ label: "件数", color: seriesColor(0, false, "件数", colors) }]
    : model.kind === "heat" ? []
    : model.groups.map((g, i) => ({ label: g.name, color: seriesColor(i, g.other, g.name, colors) }));
  const mode = spec?.legend ?? "auto";
  return mode === "show" || (mode === "auto" && items.length >= 2) ? items : [];
}

/** グラフの点の数（多すぎると PowerPoint が重い）。画像にする形（足した形・カレンダーヒート・項目が横軸の折れ線）は Infinity。 */
export const chartPoints = (m: Model) => (isMoreModel(m) ? Infinity : m.kind === "bar" || m.kind === "pie" ? m.bars.length * m.series.length : m.kind === "hist" ? m.bins.length : m.kind === "heat" || m.names ? Infinity : m.groups.reduce((n, g) => n + g.points.length, 0));
/** これを超えたら、PowerPoint にはグラフでなく画像を貼る。 */
export const CHART_POINT_LIMIT = 20_000;

// 0 時ちょうど（時刻の表示の時刻で）なら日付だけの軸。
const localMidnight = (ms: number) => isMidnight(ms);

/** PowerPoint のグラフの中身。color は CSS の色（var(--s1) など）を #rrggbb にする。 */
export function chartDeckOf(model: Model, columns: string[], spec: ChartSpec, color: (css: string) => string): ChartDeck {
  const x = columns[spec.x];
  const own = spec.colors ?? {};
  const legend = chartLegend(model, spec).length > 0;
  const opts = spec.opts ?? {};
  if (model.kind === "bar") {
    return {
      kind: "bar", horizontal: !barVertical(model, opts), categories: model.bars.map((b) => b.label), stack: opts.stack,
      series: model.series.map((name, s): ChartSeries => ({ name, values: model.bars.map((b) => b.values[s]), color: color(seriesColor(s, s === model.otherAt, name, own)) })),
      xTitle: x, yTitle: model.series.length === 1 ? model.series[0] : "", legend,
    };
  }
  if (model.kind === "pie") {
    return {
      kind: "pie", categories: model.bars.map((b) => b.label), donut: opts.donut ?? 0,
      series: [{ name: model.series[0] ?? "件数", values: model.bars.map((b) => b.values[0]), color: "" }],
      colors: model.bars.map((b, i) => color(seriesColor(i, b.label === "その他", b.label, own))), xTitle: x, yTitle: "", legend: true,
    };
  }
  if (model.kind === "heat") throw new Error("カレンダーヒートは画像で保存");
  if (isMoreModel(model)) throw new Error("この形は画像で保存");
  if (model.kind === "hist") {
    return {
      kind: "bar", horizontal: false, hist: true, categories: model.bins.map((b) => `${fmtNum(b.lo)}〜${fmtNum(b.hi)}`),
      series: [{ name: "行の数", values: model.bins.map((b) => b.rows.length), color: color(seriesColor(0, false, "件数", own)) }],
      xTitle: x, yTitle: "行の数", legend,
    };
  }
  if (model.names) throw new Error("項目が横軸の折れ線は画像で保存");
  const yTitle = spec.color >= 0 || model.groups.length === 1 ? valueName(columns, spec) : "";
  const series = (xs: number[], pick: (g: XyModel, gi: number, i: number) => number | null): ChartSeries[] =>
    model.groups.map((g, gi) => ({ name: g.name, color: color(seriesColor(gi, g.other, g.name, own)), values: xs.map((_x, i) => pick(model, gi, i)) }));
  if (model.kind === "scatter") {
    // 散布図: 全部の点の横軸を 1 列に並べ、組ごとに自分の点だけ値を入れる
    const owner: [number, number][] = model.groups.flatMap((g, gi) => g.points.map((_p, pi) => [gi, pi] as [number, number]));
    const xs = owner.map(([gi, pi]) => model.groups[gi].points[pi].x);
    return { kind: "xy", xs, xTitle: x, yTitle, lines: false, legend, series: series(xs, (m, gi, i) => (owner[i][0] === gi ? m.groups[gi].points[owner[i][1]].y : null)) };
  }
  const xs = [...new Set(model.groups.flatMap((g) => g.points.map((p) => p.x)))].sort((a, b) => a - b);
  const at = model.groups.map((g) => new Map(g.points.map((p) => [p.x, p.y])));
  const pick = (_m: unknown, gi: number, i: number) => at[gi].get(xs[i]) ?? null;
  if (model.time) {
    return {
      kind: "time", times: xs, xTitle: x, yTitle, legend, withTime: !xs.every(localMidnight),
      markers: model.kind === "line" && model.groups.every((g) => g.points.length <= 80), series: series(xs, pick),
      area: model.kind === "area", stack: opts.stack,
    };
  }
  return { kind: "xy", xs, xTitle: x, yTitle, lines: true, legend, series: series(xs, pick) };
}
