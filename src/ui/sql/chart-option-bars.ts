// グラフの描き方（chart-option）のうち、棒・円・ヒストグラム・カレンダーヒート。
import { type Bar, type Model, barVertical, clip, fmtNum } from "./chart-model";
import { DIM, GHOST, type Pen, type ShapeParts, oddTip, rowsTip, statMarks, wholeTicks } from "./chart-option-pen";
import { unusualText } from "./chart-unusual";

type Of<K extends Model["kind"]> = Extract<Model, { kind: K }>;

/** 網掛け（markArea）に、ふだんの幅の帯を足す。 */
function withBands(area: Record<string, unknown> | undefined, more: unknown[][]): Record<string, unknown> | undefined {
  if (!more.length) return area;
  if (!area) return { silent: true, animation: false, label: { show: false }, data: more };
  return { ...area, data: [...(area.data as unknown[]), ...more] };
}

const absTotal = (values: number[] | undefined) => values?.reduce((a, v) => a + Math.abs(v), 0) || 1;

/** 棒の軸（項目の軸と値の軸。縦棒・横棒で入れ替わる）。 */
function barAxes(pen: Pen, model: Of<"bar">, vertical: boolean, useRight: boolean) {
  const { o, c, axisLabel, catLabel, axisLine, base } = pen;
  const labels = model.bars.map((b) => b.label);
  const width = Math.min(o.small ? 140 : 220, Math.max(60, model.labelWidth));
  const cat = vertical
    ? { type: "category", data: labels, axisTick: { show: false }, axisLine, axisLabel: { ...catLabel, color: c.ink, formatter: (v: string) => clip(String(v), 120) } }
    : { type: "category", data: labels, inverse: true, axisTick: { show: false }, axisLine, axisLabel: { ...axisLabel, color: c.ink, formatter: (v: string) => clip(String(v), width - 8), hideOverlap: false } };
  const cats = base ? [cat, { ...cat, show: false }] : [cat];
  // 整数かは、絞り込んだ値で決める（後ろの全体の薄い棒は見ない）
  const ticks = (right: boolean) => (pen.percent ? {} : wholeTicks(model.bars.flatMap((b) => b.values.filter((_v, k) => !useRight || pen.right.has(model.series[k]) === right))));
  const vals = useRight ? [pen.valueAxis(ticks(false)), pen.rightAxis(ticks(true))] : [pen.valueAxis(ticks(false))];
  return vertical ? { xAxis: cats, yAxis: vals } : { yAxis: cats, xAxis: vals };
}

/** 棒の角の丸め（積み上げは棒ごとにいちばん外（0 でない最後）の系列だけ）。i がなければ、最後の系列だけ。 */
function barRadius({ stacked }: Pen, model: Of<"bar">, vertical: boolean) {
  const outer = model.bars.map((b) => b.values.reduce((at, v, k) => (v ? k : at), -1));
  return (v: number, s: number, i = -1) => {
    if (stacked && s !== (i < 0 ? model.series.length - 1 : outer[i])) return 0;
    return vertical ? (v >= 0 ? [4, 4, 0, 0] : [0, 0, 4, 4]) : v >= 0 ? [0, 4, 4, 0] : [4, 0, 0, 4];
  };
}

/** ふだんの幅の帯（全体の平均から: 幅は棒によらず同じなので、値の軸の帯に）。 */
function usualBand({ color }: Pen, model: Of<"bar">, valueKey: "xAxis" | "yAxis"): unknown[][] {
  const u = model.unusual?.[0];
  return u && u.by === "all" && u.lo[0] !== null && u.hi[0] !== null
    ? [[{ [valueKey]: u.lo[0], name: "ふだん", itemStyle: { color: color(0, false, model.series[0]), opacity: 0.1 } }, { [valueKey]: u.hi[0] }]] : [];
}

/** 100% 積み上げは割合（合計 total の中の %）、ほかは値のまま。 */
const shareOf = ({ percent }: Pen) => (v: number, total: () => number) => (percent ? (Math.abs(v) / total()) * 100 : v);

export function barParts(pen: Pen, model: Of<"bar">): ShapeParts {
  const { opts, look, base, percent, stacked, right, color, on, label } = pen;
  const vertical = barVertical(model, opts);
  const useRight = vertical && !percent && model.series.some((n) => right.has(n));
  const axes = barAxes(pen, model, vertical, useRight);
  const [catKey, valKey] = vertical ? ["xAxisIndex", "yAxisIndex"] : ["yAxisIndex", "xAxisIndex"];
  const [catAxis, valueKey] = vertical ? ["xAxis", "yAxis"] as const : ["yAxis", "xAxis"] as const;
  const labels = model.bars.map((b) => b.label);
  const share = shareOf(pen);
  const totals = model.bars.map((b) => absTotal(b.values));
  const shown = (v: number, i: number) => share(v, () => totals[i]);
  const common = { type: "bar", barMaxWidth: stacked ? 28 : 22, barGap: "12%", barCategoryGap: "24%" };
  const radius = barRadius(pen, model, vertical);
  const fromBase = base?.kind === "bar" ? new Map(base.bars.map((b) => [b.label, b])) : null;
  const u = model.unusual?.[0];
  const usual = usualBand(pen, model, valueKey);
  const baseTotals = fromBase ? model.bars.map((b) => absTotal(fromBase.get(b.label)?.values)) : [];
  const colorOf = (s: number) => color(s, s === model.otherAt, model.series[s]);
  const outside = vertical ? "top" : "right";

  const barItem = (b: Bar, i: number, s: number) => {
    const v = shown(b.values[s], i);
    const lk = look?.[`b${i}.${s}`];
    const odd = u?.flag[i] ? { borderColor: pen.bad, borderWidth: 2 } : {};
    return { value: v, itemStyle: { color: lk?.color ?? colorOf(s), opacity: on(b.rows) ? 1 : DIM, borderRadius: radius(v, s, i), ...odd }, label: label(lk?.label, outside) };
  };
  const series: Record<string, unknown>[] = [];
  model.series.forEach((name, s) => {
    const axis = useRight && right.has(name) ? 1 : 0;
    series.push({
      ...common, id: `v${s}`, name, [catKey]: 0, [valKey]: axis, z: 2, ...(stacked ? { stack: "v" } : {}),
      // 凡例の印の色（棒ごとの色とは別に系列の色を持たせる）
      itemStyle: { color: colorOf(s) },
      label: pen.valueLabel(stacked ? "inside" : outside),
      data: model.bars.map((b, i) => barItem(b, i, s)),
      ...(s === 0 ? { markLine: pen.valueMarks(valueKey, model.series.length === 1 ? model.stats : null), markArea: withBands(pen.bandMarks(catAxis, (v) => (labels.includes(v) ? v : null)), usual) } : {}),
    });
    if (fromBase) series.push({
      ...common, id: `g${s}`, name: `${name}（全体）`, [catKey]: 1, [valKey]: axis, z: 1, silent: true, tooltip: { show: false }, ...(stacked ? { stack: "g" } : {}),
      itemStyle: { color: colorOf(s), opacity: GHOST, borderRadius: radius(1, s) },
      data: pen.hidden.has(name) ? [] : model.bars.map((b, i) => share(fromBase.get(b.label)?.values[s] ?? 0, () => baseTotals[i])),
    });
  });
  return {
    ...axes, series,
    legend: model.series.map((name, s) => ({ label: name, color: colorOf(s) })),
    rowsAt: (id, i) => (id.startsWith("v") ? model.bars[i]?.rows ?? [] : []),
    tipAt: (id, i) => {
      const b = model.bars[i];
      if (!b || !id.startsWith("v")) return [];
      const all = fromBase?.get(b.label);
      const pct = (k: number) => (percent ? `（${fmtNum(Math.round(shown(b.values[k], i) * 10) / 10)}%）` : "");
      return [[pen.x, b.label], ...model.series.map((n, k) => [n, fmtNum(b.values[k]) + pct(k) + (all ? `（全体 ${fmtNum(all.values[k])}）` : "")] as [string, string]), ...rowsTip(b.rows),
        ...oddTip(u ? unusualText(u, i, fmtNum) : "")];
    },
  };
}

/** 円の置き所: 左・右の凡例なら反対へ寄せ、上・下の凡例の所は空けて、扇の文字を凡例に重ねない。 */
function piePlace({ opts, showLegend }: Pen) {
  const at = opts.legendAt;
  if (showLegend && (at === "left" || at === "right")) return { center: [at === "left" ? "60%" : "40%", "50%"] };
  return { center: ["50%", "50%"], ...(showLegend ? (at === "bottom" ? { bottom: 28 } : { top: 28 }) : {}) };
}

export function pieParts(pen: Pen, model: Of<"pie">): ShapeParts {
  const { o, opts, c, look, color, on } = pen;
  const { mini } = o;
  const sum = model.bars.reduce((a, b) => a + Math.abs(b.values[0]), 0) || 1;
  const outer = o.small ? "74%" : "70%";
  const inner = opts.donut ? `${Math.round(Number.parseInt(outer, 10) * opts.donut / 100)}%` : 0;
  const colorOf = (b: Bar, i: number) => color(i, b.label === "その他", b.label);
  const name = model.series[0] ?? "件数";
  return {
    series: [{
      id: "v0", type: "pie", name, radius: [inner, mini ? "92%" : outer], ...piePlace(pen),
      // 細い扇が並んで文字が重なる所は、後の扇の文字を出さない（吹き出しと凡例で見える）
      avoidLabelOverlap: true, labelLayout: { hideOverlap: true }, minAngle: 2, padAngle: 0.6,
      itemStyle: { borderColor: c.surface, borderWidth: 1.5, borderRadius: 3 },
      // 小さなグラフは、大きな扇の中に割合だけ（名前は上の凡例と吹き出しで）
      label: mini ? { show: true, position: "inside", fontSize: 10, fontFamily: c.font, formatter: (p: { percent: number }) => (p.percent >= 8 ? `${Math.round(p.percent)}%` : "") }
        : { show: true, color: c.ink, fontSize: 11, fontFamily: c.font, formatter: (p: { name: string; percent: number; value: number }) => (opts.labels ? `${clip(p.name, 90)}\n${fmtNum(p.value)}（${Math.round(p.percent)}%）` : `${clip(p.name, 90)} ${Math.round(p.percent)}%`) },
      labelLine: { length: 6, length2: 6 },
      emphasis: { scale: true, scaleSize: 4 },
      // 0 は扇を描かない（絞り込みで 0 になった項目が細い扇と文字で残らないように。"-" は ECharts の空）
      data: model.bars.map((b, i) => ({ name: b.label, value: b.values[0] === 0 ? "-" : b.values[0], itemStyle: { color: look?.[`b${i}.0`]?.color ?? colorOf(b, i), opacity: on(b.rows) ? 1 : DIM } })),
    }],
    legend: model.bars.map((b, i) => ({ label: b.label, color: colorOf(b, i) })),
    rowsAt: (id, i) => (id === "v0" ? model.bars[i]?.rows ?? [] : []),
    tipAt: (id, i) => {
      const b = model.bars[i];
      if (!b || id !== "v0") return [];
      return [[pen.x, b.label], [name, `${fmtNum(b.values[0])}（${fmtNum(Math.round((Math.abs(b.values[0]) / sum) * 1000) / 10)}%）`], ...rowsTip(b.rows)];
    },
  };
}

export function histParts(pen: Pen, model: Of<"hist">): ShapeParts {
  const { c, look, base, color, on, label } = pen;
  const names = model.bins.map((b) => fmtNum(b.lo));
  const cat = { type: "category", data: names, axisTick: { show: false }, axisLine: pen.axisLine, axisLabel: pen.catLabel };
  const common = { type: "bar", barCategoryGap: "6%" };
  // 平均・中央値の線は、その値が入るビンの上に（ラベルは値そのもの）
  const binOf = (v: number) => names[Math.min(model.bins.length - 1, Math.max(0, Math.floor((v - model.lo) / ((model.hi - model.lo) / model.bins.length))))];
  const marks = [...statMarks(pen, "xAxis", model.stats, binOf, c.ink, 1.5), ...(pen.valueMarks("yAxis", null)?.data ?? [])];
  const own = color(0, false, "件数");
  const whole = base?.kind === "hist" ? base : null;
  const series: Record<string, unknown>[] = [{
    ...common, id: "v0", name: "件数", xAxisIndex: 0, z: 2, label: pen.valueLabel("top"),
    data: model.bins.map((b, i) => {
      const lk = look?.[`h${i}`];
      return { value: b.rows.length, itemStyle: { color: lk?.color ?? own, opacity: on(b.rows) ? 1 : DIM, borderRadius: [2, 2, 0, 0] }, label: label(lk?.label, "top") };
    }),
    ...(marks.length ? { markLine: { silent: true, symbol: "none", animation: false, label: { position: "insideEndTop", fontSize: 11, fontFamily: c.font }, data: marks } } : {}),
  }];
  if (whole) series.push({ ...common, id: "g0", name: "件数（全体）", xAxisIndex: 1, z: 1, silent: true, tooltip: { show: false }, itemStyle: { color: own, opacity: GHOST, borderRadius: [2, 2, 0, 0] }, data: whole.bins.map((b) => b.rows.length) });
  return {
    xAxis: base ? [cat, { ...cat, show: false }] : [cat], yAxis: pen.valueAxis({ minInterval: 1 }), series,
    legend: [{ label: "件数", color: own }],
    rowsAt: (id, i) => (id === "v0" ? model.bins[i]?.rows ?? [] : []),
    tipAt: (id, i) => {
      const b = model.bins[i];
      if (!b || id !== "v0") return [];
      const all = whole?.bins[i]?.rows.length;
      return [[pen.x, `${fmtNum(b.lo)} 〜 ${fmtNum(b.hi)}`], ["行", `${b.rows.length}${all !== undefined ? `（全体 ${all}）` : ""}`]];
    },
  };
}

export function heatParts(pen: Pen, m: Of<"heat">): ShapeParts {
  const { o, opts, c, look, on, axisLabel } = pen;
  const { columns, spec } = o;
  const width = Math.min(90, Math.max(30, m.labelWidth));
  const max = Math.max(1, m.max);
  const bare = { axisTick: { show: false }, axisLine: { show: false } };
  return {
    xAxis: { type: "category", data: m.colNames, splitArea: { show: false }, ...bare, axisLabel: pen.catLabel },
    yAxis: { type: "category", data: m.rowNames, inverse: true, ...bare, axisLabel: { ...axisLabel, color: c.ink, hideOverlap: false, formatter: (v: string) => clip(String(v), width) } },
    visualMap: { show: true, type: "continuous", min: 0, max, calculable: false, orient: "horizontal", left: "center", bottom: 0, itemWidth: 10, itemHeight: o.small ? 90 : 140,
      text: [fmtNum(max), "0"], textStyle: { color: c.muted, fontSize: 11 }, inRange: { color: [c.surface, c.series[0]] }, seriesIndex: 0 },
    series: [{
      id: "v0", type: "heatmap", name: columns[spec.ys[0] ?? -1] ?? "件数", z: 2,
      itemStyle: { borderColor: c.surface, borderWidth: 1, borderRadius: 2 },
      label: opts.labels ? { show: true, fontSize: 10, color: c.ink, formatter: (p: { value: number[] }) => (p.value[2] ? fmtNum(p.value[2]) : "") } : { show: false },
      emphasis: { itemStyle: { borderColor: c.ink, borderWidth: 1.5 } },
      data: m.cells.map((cell, i) => {
        const lk = look?.[`m${i}`];
        return { value: [cell.c, cell.r, cell.value], itemStyle: { ...(lk?.color ? { color: lk.color } : {}), opacity: on(cell.rows) ? 1 : DIM } };
      }),
    }],
    legend: [],
    rowsAt: (id, i) => (id === "v0" ? m.cells[i]?.rows ?? [] : []),
    tipAt: (id, i) => {
      const cell = m.cells[i];
      if (!cell || id !== "v0") return [];
      return [[pen.x, `${m.rowNames[cell.r]}・${m.colNames[cell.c]}`], [spec.ys[0] !== undefined && spec.ys[0] >= 0 ? columns[spec.ys[0]] : "件数", fmtNum(cell.value)], ["行", `${cell.rows.length}`]];
    },
  };
}
