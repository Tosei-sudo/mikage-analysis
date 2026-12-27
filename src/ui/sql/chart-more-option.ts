// 足した形（chart-more.ts）→ ECharts の部品。DOM なし（色は呼ぶ側で解いて渡す。単体テストが読む）。
// 系列の id: 値 v<番号>（タイムラインは色分けごと）、箱ひげの外れ値 o0。サンキー・ツリーマップ・サンバーストの印は
// data の rk（モデルの節・流れの番号）で元の行へ戻す（rowsAt・tipAt の extra）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { type MoreModel, OTHER, progressText, treePath } from "./chart-more";
import { SLOTS, clip, fmtNum, fmtTime, textWidth } from "./chart-model";
import type { Looks, Palette } from "./chart-option";
import { inkOver } from "../../map/colors";

/** 印の付け足し（ECharts の click・吹き出しの params のうち使うところ）。 */
export interface MarkExtra { dataType?: string; data?: unknown }

/** 名前を 2 行まで（「 > 」の後か、幅 px で折り返す。はみ出す分は …）。 */
export function twoLines(text: string, px: number): string {
  if (textWidth(text) <= px) return text;
  const at = text.lastIndexOf(" > ");
  if (at > 0) return `${clip(text.slice(0, at), px)}\n${clip(text.slice(at + 3), px)}`;
  let first = "";
  for (const ch of text) {
    if (textWidth(first + ch) > px) break;
    first += ch;
  }
  return `${first}\n${clip(text.slice(first.length), px)}`;
}

export interface MoreInput {
  model: MoreModel;
  columns: string[];
  rows: SqlValue[][];
  spec: { x: number; ys: number[]; color: number; colors?: Record<string, string>; opts?: { orient?: "h" | "v"; labels?: boolean; guides?: { value: number; label: string; color?: string }[] } };
  selected: Set<number>;
  look?: Looks;
  palette: Palette;
  small?: boolean;
  /** 凡例で隠した系列（タイムラインの前後関係の線も、隠した帯の分は出さない）。 */
  hidden?: Set<string>;
  /** 凡例を出すか（上の位置なら上を空ける）。 */
  legendTop: boolean;
  dim: number;
}

export interface MoreParts {
  series: Record<string, unknown>[];
  /** 軸（なしは軸のない形）。 */
  xAxis?: unknown;
  yAxis?: unknown;
  /** option に足すもの（レーダーの radar・拡大の dataZoom・段の題の graphic）。 */
  extra: Record<string, unknown>;
  legend: { label: string; color: string }[];
  rowsAt: (series: string, index: number, extra?: MarkExtra) => number[];
  tipAt: (series: string, index: number, extra?: MarkExtra) => [string, string][];
  /** 格子の下に空けるもの（px）。 */
  bottom?: number;
}

/** 色に濃さを付ける（#rrggbb・rgb()。ほかはそのまま）。 */
export function alpha(color: string, a: number): string {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = Number.parseInt(hex[1], 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(color);
  return rgb ? `rgba(${rgb[1]},${rgb[2]},${rgb[3]},${a})` : color;
}

/** 行の名前を幅 px に（「 ▸ 」の後の工程などは残し、前を縮める）。 */
export function clipLane(text: string, px: number): string {
  const at = text.lastIndexOf(LANE_SEP);
  if (at <= 0 || textWidth(text) <= px) return clip(text, px);
  const tail = text.slice(at);
  const room = px - textWidth(tail);
  return room >= 40 ? clip(text.slice(0, at), room) + tail : clip(text, px);
}
/** 行のまとまりの区切り（「千葉港 岸壁 ▸ 撮像」）。 */
const LANE_SEP = " ▸ ";
const laneHead = (text: string) => { const at = text.lastIndexOf(LANE_SEP); return at > 0 ? text.slice(0, at) : text; };

/** 帯の左右の端と真ん中の高さ（px）。 */
export interface BarEnds { x0: number; x1: number; y: number }

/**
 * 前後関係の線（前の帯 a → 次の帯 b、帯の高さ h、px）と矢じり。前が終わってから始まるなら、終わりから次の始まりへ折れ線。
 * 前が終わる前に始まるなら、始まりの位置へ縦の線。同じ行で重なるときは null。
 */
export function linkPath(a: BarEnds, b: BarEnds, h: number): { line: number[][]; head: number[][] } | null {
  const gap = b.x0 - a.x1;
  const size = 5;
  const right = [[b.x0, b.y], [b.x0 - size - 1, b.y - size * 0.7], [b.x0 - size - 1, b.y + size * 0.7]];
  if (a.y === b.y) return gap >= size * 2 ? { line: [[a.x1, a.y], [b.x0 - size, b.y]], head: right } : null;
  if (gap >= 14) {
    const mid = a.x1 + Math.min(8, gap / 2);
    return { line: [[a.x1, a.y], [mid, a.y], [mid, b.y], [b.x0 - size, b.y]], head: right };
  }
  const down = b.y > a.y ? 1 : -1;
  // 点・短い帯は真ん中へ
  const x = Math.min(b.x0 + 5, (b.x0 + b.x1) / 2);
  const tip = b.y - (down * h) / 2;
  const s = Math.max(2, Math.min(size, (Math.abs(b.y - a.y) - h) * 0.7));
  const start = x >= a.x0 && x <= a.x1 ? [[x, a.y + (down * h) / 2]] : [[x < a.x0 ? a.x0 : a.x1, a.y], [x, a.y]];
  return { line: [...start, [x, tip - down * s]], head: [[x, tip], [x - s * 0.7, tip - down * (s + 1)], [x + s * 0.7, tip - down * (s + 1)]] };
}

const rk = (extra?: MarkExtra) => {
  const v = (extra?.data as { rk?: unknown } | undefined)?.rk;
  return typeof v === "number" ? v : -1;
};

export function moreParts(o: MoreInput): MoreParts {
  const { model, columns, rows, spec, palette: c, look } = o;
  const sel = o.selected;
  const some = sel.size > 0;
  const on = (rs: number[]) => !some || rs.some((r) => sel.has(r));
  const own = spec.colors ?? {};
  const color = (i: number, other = false, name = "") => own[name] ?? (other ? c.other : c.series[i % SLOTS] ?? c.series[0]);
  const axisLabel = { color: c.muted, fontSize: 11, fontFamily: c.font, hideOverlap: true };
  const axisLine = { lineStyle: { color: c.muted } };
  const splitLine = { lineStyle: { color: c.grid } };
  const rowsCount = (rs: number[]) => (rs.length > 1 ? [["行", `${rs.length.toLocaleString("ja-JP")}`] as [string, string]] : []);
  const showValue = Boolean(spec.opts?.labels);

  if (model.kind === "sankey") {
    const m = model;
    // 1 段目の節の色を、流れに沿って先の節へ（いちばん多く流れ込む元の色）
    const nodeColor: string[] = [];
    const firstAt = new Map<number, number>();
    m.nodes.forEach((n, i) => { if (n.stage === 0) firstAt.set(i, firstAt.size); });
    m.nodes.forEach((n, i) => {
      if (n.stage === 0) { nodeColor[i] = look?.[`k${i}`]?.color ?? color(firstAt.get(i)!, n.name === OTHER, n.name); return; }
      const inn = m.links.filter((l) => l.target === i).sort((a, b) => b.value - a.value)[0];
      nodeColor[i] = look?.[`k${i}`]?.color ?? (inn ? nodeColor[inn.source] : c.other);
    });
    const last = m.stages.length - 1;
    const series = [{
      id: "v0", type: "sankey", left: 8, right: 8, top: 22, bottom: 8, nodeWidth: 12, nodeGap: o.small ? 6 : 8, nodeAlign: "justify", draggable: false,
      // 並びはモデルの順（段の中は多い順）のまま
      layoutIterations: 0,
      emphasis: { focus: "adjacency" },
      label: { show: true, color: c.ink, fontSize: 11, fontFamily: c.font },
      data: m.nodes.map((n, i) => ({
        name: `n${i}`, rk: i, value: n.value,
        itemStyle: { color: nodeColor[i], borderWidth: 0, opacity: on(n.rows) ? 1 : o.dim },
        label: {
          position: n.stage === last ? "left" : "right",
          formatter: () => `${clip(n.name, o.small ? 90 : 130)}${showValue || look?.[`k${i}`]?.label ? ` ${look?.[`k${i}`]?.label ?? fmtNum(n.value)}` : ""}`,
        },
      })),
      links: m.links.map((l, i) => ({ source: `n${l.source}`, target: `n${l.target}`, value: l.value, rk: i, lineStyle: { color: nodeColor[l.source], opacity: on(l.rows) ? 0.38 : 0.1, curveness: 0.5 } })),
    }];
    // 段の題（段の位置: 左端・右端と、その間を等しく）
    const graphic = m.stages.map((s, k) => ({
      type: "text", top: 2, ...(k === 0 ? { left: 8 } : k === last ? { right: 8 } : { left: `${(k / last) * 100}%` }), silent: true,
      style: { text: clip(s, 120), fill: c.muted, font: `11px ${c.font}`, align: k === 0 ? "left" : k === last ? "right" : "center" },
    }));
    return {
      series, extra: { graphic }, legend: [],
      rowsAt: (_id, _i, extra) => { const k = rk(extra); return extra?.dataType === "edge" ? m.links[k]?.rows ?? [] : m.nodes[k]?.rows ?? []; },
      tipAt: (_id, _i, extra) => {
        const k = rk(extra);
        if (extra?.dataType === "edge") {
          const l = m.links[k];
          if (!l) return [];
          const [a, b] = [m.nodes[l.source], m.nodes[l.target]];
          return [[`${m.stages[a.stage]} → ${m.stages[b.stage]}`, `${a.name} → ${b.name}`], [m.value, fmtNum(l.value)], ...rowsCount(l.rows)];
        }
        const n = m.nodes[k];
        return n ? [[m.stages[n.stage], n.name], [m.value, fmtNum(n.value)], ...rowsCount(n.rows)] : [];
      },
    };
  }

  if (model.kind === "treemap" || model.kind === "sunburst") {
    const m = model;
    const sun = m.kind === "sunburst";
    const rootOf = (i: number) => { let at = i; while (m.nodes[at].parent >= 0) at = m.nodes[at].parent; return at; };
    const rootColor = new Map(m.roots.map((r, k) => [r, look?.[`k${r}`]?.color ?? color(k, m.nodes[r].name === OTHER, m.nodes[r].name)]));
    const item = (i: number): Record<string, unknown> => {
      const n = m.nodes[i];
      const col = look?.[`k${i}`]?.color ?? rootColor.get(rootOf(i))!;
      const fade = sun ? Math.max(0.45, 1 - 0.16 * n.depth) : 1;
      return {
        name: n.name, value: n.value, rk: i,
        // ツリーマップの下の段のある節は、上の帯（枠の色）に名前
        itemStyle: sun ? { color: col, opacity: (on(n.rows) ? 1 : o.dim) * fade } : { color: col, colorAlpha: on(n.rows) ? 1 : 0.3, ...(n.children.length ? { borderColor: col } : {}) },
        ...(sun ? {} : { label: { color: inkOver(col) }, upperLabel: { color: inkOver(col) } }),
        ...(n.children.length ? { children: n.children.map(item) } : {}),
      };
    };
    const data = m.roots.map(item);
    const text = (p: { data?: { rk?: number }; name: string; value: number }) => {
      const k = p.data?.rk ?? -1;
      const lk = k >= 0 ? look?.[`k${k}`]?.label : undefined;
      return `${p.name}${lk ? ` ${lk}` : showValue ? ` ${fmtNum(p.value)}` : ""}`;
    };
    const series = sun
      ? [{
        id: "v0", type: "sunburst", nodeClick: false, sort: null, radius: [o.small ? "8%" : "10%", "94%"], center: ["50%", "50%"], data,
        itemStyle: { borderColor: c.surface, borderWidth: 1 }, emphasis: { focus: "ancestor" },
        label: { rotate: "radial", fontSize: 10, color: c.ink, fontFamily: c.font, minAngle: 8, formatter: (p: { data?: { rk?: number }; name: string; value: number }) => clip(text(p), 80) },
      }]
      : [{
        id: "v0", type: "treemap", roam: false, nodeClick: false, breadcrumb: { show: false }, left: 2, right: 2, top: 2, bottom: 2, sort: false, visibleMin: 0, data,
        label: { show: true, color: "#ffffff", fontSize: 11, fontFamily: c.font, overflow: "break", formatter: text },
        upperLabel: { show: false },
        itemStyle: { borderColor: c.surface, gapWidth: 1 },
        // levels[0] は見えない根（その子の間をあける）、levels[1] から 1 段目（下の段のある段は上の帯に名前）
        levels: [{ itemStyle: { borderWidth: 0, gapWidth: 2 } }, ...m.levels.map((_l, d) => (d < m.levels.length - 1
          ? { itemStyle: { borderWidth: 2, gapWidth: 1 }, upperLabel: { show: true, height: 18, color: "#ffffff", fontSize: 11, fontFamily: c.font, formatter: text } }
          : { itemStyle: { borderColor: c.surface, borderWidth: 0, gapWidth: 1 } }))],
      }];
    return {
      series, extra: {}, legend: [],
      rowsAt: (_id, _i, extra) => m.nodes[rk(extra)]?.rows ?? [],
      tipAt: (_id, _i, extra) => {
        const k = rk(extra);
        const n = m.nodes[k];
        if (!n) return [];
        const path = treePath(m.nodes, k);
        return [...path.map((name, d) => [m.levels[d] ?? "", name] as [string, string]), [m.value, fmtNum(n.value)], ...rowsCount(n.rows)];
      },
    };
  }

  if (model.kind === "box") {
    const m = model;
    const horizontal = spec.opts?.orient === "h";
    const names = m.boxes.map((b) => b.name);
    const width = Math.min(o.small ? 140 : 220, Math.max(60, m.labelWidth));
    const cat = { type: "category", data: names, axisTick: { show: false }, axisLine, ...(horizontal ? { inverse: true } : {}),
      // 縦の箱の名前は全部出す（「 > 」か幅で折り返し、2 行まで）
      axisLabel: { ...axisLabel, color: c.ink, hideOverlap: false, ...(horizontal ? {} : { interval: 0, lineHeight: 13 }),
        formatter: (v: string) => (horizontal ? clip(String(v), width - 8) : twoLines(String(v), 60)) } };
    const val = { type: "value", scale: true, splitLine, axisLine: { show: false }, axisLabel: { ...axisLabel, formatter: (v: number) => fmtNum(v) } };
    const boxColor = (i: number) => look?.[`k${i}`]?.color ?? color(m.group ? i : 0, false, m.group ? m.boxes[i].name : m.value);
    const outliers = m.boxes.flatMap((b, i) => b.outliers.map((p) => ({ box: i, ...p })));
    const guides = (spec.opts?.guides ?? []).map((g) => ({ [horizontal ? "xAxis" : "yAxis"]: g.value, name: g.label, lineStyle: { color: g.color ?? c.ink, type: "dashed", width: 1.5 }, label: { formatter: `${g.label ? `${g.label} ` : ""}${fmtNum(g.value)}`, color: g.color ?? c.ink } }));
    const series: Record<string, unknown>[] = [{
      id: "v0", type: "boxplot", name: m.value, layout: horizontal ? "horizontal" : "vertical", boxWidth: [8, 36],
      data: m.boxes.map((b, i) => ({
        value: b.n ? [b.lo, b.q1, b.median, b.q3, b.hi] : [],
        itemStyle: { color: alpha(boxColor(i), 0.22), borderColor: boxColor(i), borderWidth: 1.5, opacity: on(b.rows) ? 1 : o.dim },
      })),
      ...(guides.length ? { markLine: { silent: true, symbol: "none", animation: false, label: { position: "insideEndTop", fontSize: 11, fontFamily: c.font }, data: guides } } : {}),
    }];
    if (outliers.length) series.push({
      id: "o0", type: "scatter", name: `${m.value}（外れ値）`, symbolSize: 6,
      data: outliers.map((p) => ({ value: horizontal ? [p.value, p.box] : [p.box, p.value], itemStyle: { color: boxColor(p.box), opacity: on([p.row]) ? 0.9 : o.dim } })),
    });
    return {
      series, xAxis: horizontal ? val : cat, yAxis: horizontal ? cat : val, extra: {}, legend: [],
      rowsAt: (id, i) => (id === "v0" ? m.boxes[i]?.rows ?? [] : id === "o0" && outliers[i] ? [outliers[i].row] : []),
      tipAt: (id, i) => {
        if (id === "o0") {
          const p = outliers[i];
          return p ? [[m.group || m.value, m.boxes[p.box].name], [m.value, `${fmtNum(p.value)}（外れ値）`]] : [];
        }
        const b = m.boxes[i];
        if (!b || id !== "v0") return [];
        return [[m.group || "値", b.name], ["件数", fmtNum(b.n)], ["最大", fmtNum(b.max)], ["第 3 四分位", fmtNum(b.q3)], ["中央値", fmtNum(b.median)], ["第 1 四分位", fmtNum(b.q1)], ["最小", fmtNum(b.min)], ["平均", fmtNum(b.mean)],
          ...(b.outliers.length ? [["外れ値", `${b.outliers.length}`] as [string, string]] : [])];
      },
    };
  }

  if (model.kind === "radar") {
    const m = model;
    const itemColor = (i: number) => look?.[`k${i}`]?.color ?? color(i, false, m.items[i].name);
    const radar = {
      indicator: m.axes.map((a) => ({ name: a.name, max: a.max, min: a.min })), shape: "polygon", radius: o.small ? "60%" : "66%",
      center: ["50%", o.legendTop ? "56%" : "52%"], splitNumber: 4,
      axisName: { color: c.muted, fontSize: 11, fontFamily: c.font, formatter: (v: string) => clip(String(v), 90) },
      splitLine: { lineStyle: { color: c.grid } }, splitArea: { show: false }, axisLine: { lineStyle: { color: c.grid } },
    };
    const series = [{
      id: "v0", type: "radar",
      data: m.items.map((it, i) => ({
        name: it.name, value: it.values.map((v) => (v === null ? "-" : v)), symbol: "circle", symbolSize: 5,
        lineStyle: { width: 2, color: itemColor(i), opacity: on(it.rows) ? 1 : o.dim }, itemStyle: { color: itemColor(i), opacity: on(it.rows) ? 1 : o.dim },
        areaStyle: { color: itemColor(i), opacity: on(it.rows) ? 0.12 : 0.03 },
        ...(showValue ? { label: { show: true, fontSize: 10, color: c.ink, formatter: (p: { value: number }) => fmtNum(p.value) } } : {}),
      })),
    }];
    return {
      series, extra: { radar }, legend: m.items.map((it, i) => ({ label: it.name, color: itemColor(i) })),
      rowsAt: (id, i) => (id === "v0" ? m.items[i]?.rows ?? [] : []),
      tipAt: (id, i) => {
        const it = m.items[i];
        if (!it || id !== "v0") return [];
        return [[columns[spec.x] ?? "", it.name], ...m.axes.map((a, k) => [a.name, it.values[k] === null ? "—" : fmtNum(it.values[k]!)] as [string, string]), ...rowsCount(it.rows)];
      },
    };
  }

  if (model.kind === "funnel") {
    // ファネル: 分ける値ごとに左から並べる（1 つずつの格子）。段ごとの残りを真ん中にそろえた帯で、段の間を薄い台形でつなぐ。
    // 右に前の段から進まなかった数の帯（赤）。横は最初の段の件数を 1 とした割合（帯: −0.5〜0.5、進まなかった数: 0.58 から）
    const m = model;
    const n = m.groups.length;
    const per = 100 / n;
    const top = n > 1 ? 26 : 8;
    const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100)}%` : "—");
    const lost = c.bad || "#d92d20";
    const DROP0 = 0.56, DROP_W = 0.3;
    const font = (size: number, bold = false) => `${bold ? "600 " : ""}${size}px ${c.font}`;
    const small = o.small ? 10 : 12;
    type Api = { value(i: number): number; coord(v: number[]): number[]; size(v: number[]): number[] };
    type Params = { dataIndex: number; coordSys: { x: number; y: number; width: number; height: number } };
    const stageColor = (g: number, s: number) => look?.[`k${g * m.stages.length + s}`]?.color ?? own[m.stages[s]] ?? c.series[s % SLOTS] ?? c.series[0];
    const series: Record<string, unknown>[] = [];
    const grid: Record<string, unknown>[] = [];
    const xAxis: Record<string, unknown>[] = [];
    const yAxis: Record<string, unknown>[] = [];
    m.cells.forEach((line, g) => {
      const first = line[0].value || 1;
      grid.push({ left: `${g * per + 0.5}%`, width: `${per - 1}%`, top, bottom: 4, containLabel: false });
      xAxis.push({ type: "value", gridIndex: g, min: -0.52, max: DROP0 + DROP_W + 0.36, show: false });
      yAxis.push({ type: "category", gridIndex: g, data: m.stages, inverse: true, show: false });
      const main = (params: Params, api: Api) => {
        const s = api.value(0);
        const cell = line[s];
        const [l, y] = api.coord([api.value(1), s]);
        const [r] = api.coord([api.value(2), s]);
        const h = api.size([0, 1])[1] * 0.72;
        const w = Math.max(2, r - l);
        const children: Record<string, unknown>[] = [
          { type: "rect", shape: { x: l, y: y - h / 2, width: w, height: h, r: 3 }, style: { fill: stageColor(g, s), opacity: on(cell.rows) ? 1 : o.dim } },
        ];
        const next = line[s + 1];
        if (next) {
          // 次の段へのつなぎ（薄い台形）
          const [nl, ny] = api.coord([-(next.value / first) / 2, s + 1]);
          const [nr] = api.coord([(next.value / first) / 2, s + 1]);
          const nh = h;
          children.unshift({ type: "polygon", shape: { points: [[l, y + h / 2], [l + w, y + h / 2], [Math.max(nr, nl + 2), ny - nh / 2], [nl, ny - nh / 2]] }, style: { fill: stageColor(g, s), opacity: 0.14 }, silent: true });
        }
        const text = `${clip(m.stages[s], 140)}  ${fmtNum(cell.value)} 件${s ? `（${pct(cell.value, line[0].value)}）` : ""}`;
        children.push({ type: "text", silent: true, style: { text, x: (l + r) / 2, y, align: "center", verticalAlign: "middle", fill: c.ink, font: font(small, true), stroke: c.surface, lineWidth: 3 } });
        void params;
        return { type: "group", children };
      };
      const drop = (params: Params, api: Api) => {
        const s = api.value(0);
        const d = line[s]?.drop.length ?? 0;
        if (!s || !d) return null;
        const [l, y] = api.coord([api.value(1), s]);
        const [r] = api.coord([api.value(2), s]);
        const h = api.size([0, 1])[1] * 0.4;
        return {
          type: "group", children: [
            { type: "rect", shape: { x: l, y: y - h / 2, width: Math.max(2, r - l), height: h, r: 2 }, style: { fill: alpha(lost, 0.25), stroke: alpha(lost, 0.6), lineWidth: 1, opacity: on(line[s].drop) ? 1 : o.dim } },
            // 右に入らなければ帯の上に（右寄せ）
            ((text: string) => {
              const fits = Math.max(r, l + 2) + 4 + textWidth(text) <= params.coordSys.x + params.coordSys.width + 4;
              return { type: "text", silent: true, style: { text, x: fits ? Math.max(r, l + 2) + 4 : r - 4, y, align: fits ? "left" : "right", verticalAlign: "middle", fill: lost, font: font(o.small ? 10 : 11, !fits), ...(fits ? {} : { stroke: c.surface, lineWidth: 3 }) } };
            })(`−${fmtNum(d)}（${pct(d, line[s - 1].value)}）`),
          ],
        };
      };
      series.push({
        id: `v${g}`, type: "custom", name: m.groups[g] || "残り", xAxisIndex: g, yAxisIndex: g, renderItem: main, encode: { x: [1, 2], y: 0 }, clip: false,
        data: line.map((cell, s) => ({ value: [s, -(cell.value / first) / 2, (cell.value / first) / 2], rk: g * m.stages.length + s })),
      });
      series.push({
        id: `d${g}`, type: "custom", name: "進まなかった", xAxisIndex: g, yAxisIndex: g, renderItem: drop, encode: { x: [1, 2], y: 0 }, clip: false,
        data: line.map((cell, s) => ({ value: [s, DROP0, DROP0 + (cell.drop.length / first) * DROP_W] })),
      });
    });
    const titles = n > 1 ? m.groups.map((g, i) => ({
      type: "text", left: `${i * per + 1}%`, top: 4, style: { text: clip(g, 200), fill: c.ink, font: font(12, true) }, silent: true,
    })) : [];
    const cellOf = (id: string, i: number) => m.cells[Number(id.slice(1))]?.[i];
    return {
      series, xAxis, yAxis, extra: { grid, ...(titles.length ? { graphic: titles } : {}) }, legend: [],
      rowsAt: (id, i) => { const x = cellOf(id, i); return !x ? [] : id.startsWith("d") ? x.drop : x.rows; },
      tipAt: (id, i) => {
        const g = Number(id.slice(1));
        const line = m.cells[g];
        const x = line?.[i];
        if (!x) return [];
        const head: [string, string][] = m.group ? [[m.group, m.groups[g]]] : [];
        if (id.startsWith("d")) return [...head, ["進まなかった", `${m.stages[i - 1] ?? ""} → ${m.stages[i]}`], ["件数", fmtNum(x.drop.length)], ["前の段から", pct(x.drop.length, line[i - 1]?.value ?? 0)]];
        return [...head, ["段", m.stages[i]], ["件数", fmtNum(x.value)], ...(i ? [["最初から", pct(x.value, line[0].value)], ["前の段から", pct(x.value, line[i - 1].value)]] as [string, string][] : [])];
      },
    };
  }

  // タイムライン: 行 × 時間。期間は帯、終わりのない記録は点（ひし形）。色分けごとの系列（凡例で出す・隠す）。
  // 進捗は帯の濃いところと %、前後関係は矢印の系列 l0（押せない）
  const m = model;
  const span = m.thi - m.tlo;
  const pad = span * 0.03;
  // まとまりのある行（「千葉港 岸壁 ▸ 撮像」）は、名前の幅を広めに、横の線はまとまりの間だけに
  const heads = m.lanes.map(laneHead);
  const grouped = heads.some((x, i) => i > 0 && x === heads[i - 1]);
  const width = Math.min(o.small ? (grouped ? 180 : 140) : 220, Math.max(60, m.labelWidth));
  const xAxis = m.time
    ? { type: "time", min: m.tlo - pad, max: m.thi + pad, axisLine, axisTick: { show: false }, splitLine: { show: true, lineStyle: { color: c.grid, opacity: 0.6 } }, axisLabel: { ...axisLabel, formatter: (v: number) => fmtTime(v, span) } }
    : { type: "value", min: m.tlo - pad, max: m.thi + pad, axisLine, splitLine: { show: true, lineStyle: { color: c.grid, opacity: 0.6 } }, axisLabel: { ...axisLabel, formatter: (v: number) => fmtNum(v) } };
  const yAxis = { type: "category", data: m.lanes, inverse: true, axisTick: { show: false }, axisLine, splitLine: { show: !grouped, lineStyle: { color: c.grid, opacity: 0.4 } },
    axisLabel: { ...axisLabel, color: c.ink, hideOverlap: false, formatter: (v: string) => clipLane(String(v), width - 8) } };
  const byGroup = m.groups.map((_g, s) => m.items.map((it, i) => ({ it, i })).filter((x) => x.it.group === s));
  type Api = { value(i: number): number; coord(v: number[]): number[]; size(v: number[]): number[]; style(): Record<string, unknown> };
  type Params = { coordSys: { x: number; y: number; width: number; height: number } };
  const barHeight = (api: Api) => Math.max(4, Math.min(18, api.size([0, 1])[1] * 0.62));
  const renderItem = (params: Params, api: Api) => {
    const lane = api.value(0);
    const [x0, y] = api.coord([api.value(1), lane]);
    const [x1] = api.coord([api.value(2), lane]);
    const h = barHeight(api);
    const cs = params.coordSys;
    const style = api.style();
    if (api.value(3) === 1) {
      if (x0 < cs.x - h || x0 > cs.x + cs.width + h) return null;
      const r = h / 2 + 1;
      return { type: "polygon", shape: { points: [[x0, y - r], [x0 + r, y], [x0, y + r], [x0 - r, y]] }, style };
    }
    const a = Math.max(x0, cs.x), b = Math.min(x1, cs.x + cs.width);
    if (b < a) return null;
    const rect = (from: number, to: number, own: Record<string, unknown>) => ({ type: "rect", shape: { x: from, y: y - h / 2, width: Math.max(2, to - from), height: h, r: 2 }, style: own });
    const done = api.value(4);
    if (!Number.isFinite(done)) return rect(a, b, style);
    // 進捗: 済んだ分を濃く、残りを薄く。% は濃いところ、入らなければ薄いところ、どちらも狭ければ帯の右
    const fill = String(style.fill ?? c.series[0]);
    const edge = Math.min(b, x0 + (x1 - x0) * done);
    const children: Record<string, unknown>[] = [rect(a, b, { ...style, fill: alpha(fill, 0.28) })];
    if (done > 0 && edge > a) children.push(rect(a, edge, style));
    if (h >= 11) {
      const text = progressText(done);
      const w = textWidth(text);
      const from = Math.max(a, edge);
      const [x, ink] = edge - a >= w + 14 ? [a + 8, inkOver(fill)] : b - from >= w + 10 ? [from + 5, c.ink] : [b + 5, c.ink];
      children.push({ type: "text", silent: true, style: { text, x, y, align: "left", verticalAlign: "middle", fill: ink, opacity: style.opacity, font: `600 ${o.small ? 10 : 11}px ${c.font}`, ...(x > b ? { stroke: c.surface, lineWidth: 3 } : {}) } });
    }
    return { type: "group", children };
  };
  // 前後関係の線: 値は [前の行, 始まり, 終わり, 点か, 次の行, 始まり, 終わり, 点か]
  const renderLink = (_params: Params, api: Api) => {
    const h = barHeight(api);
    const ends = (k: number): BarEnds => {
      const [x0, y] = api.coord([api.value(k + 1), api.value(k)]);
      const [x1] = api.coord([api.value(k + 2), api.value(k)]);
      const r = api.value(k + 3) === 1 ? h / 2 + 1 : 0;
      return { x0: x0 - r, x1: x1 + r, y };
    };
    const path = linkPath(ends(0), ends(4), h);
    if (!path) return null;
    const { opacity } = api.style();
    return {
      type: "group", silent: true, children: [
        { type: "polyline", shape: { points: path.line }, style: { fill: null, stroke: c.muted, lineWidth: 1.3, opacity } },
        { type: "polygon", shape: { points: path.head }, style: { fill: c.muted, opacity } },
      ],
    };
  };
  const now = Date.now();
  const nowLine = m.time && now >= m.tlo - pad && now <= m.thi + pad
    ? { markLine: { silent: true, symbol: "none", animation: false, data: [{ xAxis: now }], lineStyle: { color: c.bad || "#d92d20", type: "dashed", width: 1.2 }, label: { formatter: "今", color: c.bad || "#d92d20", fontSize: 11, position: "start", rotate: 0, distance: 1 } } }
    : {};
  const series: Record<string, unknown>[] = m.groups.map((g, s) => ({
    id: `v${s}`, type: "custom", name: g, renderItem, encode: { x: [1, 2], y: 0 }, clip: true,
    itemStyle: { color: color(s, s === m.otherAt, g) },
    data: byGroup[s].map(({ it, i }) => ({
      value: [it.lane, it.start, it.end ?? it.start, it.end === null ? 1 : 0, ...(m.progress ? [it.done ?? Number.NaN] : [])],
      itemStyle: { color: look?.[`k${i}`]?.color ?? color(s, s === m.otherAt, g), opacity: on(it.rows) ? 0.92 : o.dim },
    })),
    ...(s === 0 ? nowLine : {}),
  }));
  const shown = (i: number) => !o.hidden?.has(m.groups[m.items[i].group]);
  const links = m.links.filter((l) => shown(l.from) && shown(l.to));
  if (links.length) {
    const ends = (i: number) => { const it = m.items[i]; return [it.lane, it.start, it.end ?? it.start, it.end === null ? 1 : 0]; };
    series.push({
      id: "l0", type: "custom", name: "前後関係", renderItem: renderLink, encode: { x: [1, 2], y: 0 }, clip: true, silent: true, z: 3, tooltip: { show: false },
      data: links.map((l) => ({ value: [...ends(l.from), ...ends(l.to)], itemStyle: { opacity: on([...m.items[l.from].rows, ...m.items[l.to].rows]) ? 0.9 : o.dim } })),
    });
  }
  if (grouped) {
    // まとまりの最後の行の下に線（軸の splitLine は、逆さの軸で間引くと位置がずれる）
    const renderGap = (params: Params, api: Api) => {
      const y = api.coord([m.tlo, api.value(0)])[1] + api.size([0, 1])[1] / 2;
      const cs = params.coordSys;
      return { type: "line", silent: true, shape: { x1: cs.x, y1: y, x2: cs.x + cs.width, y2: y }, style: { stroke: c.grid, lineWidth: 1 } };
    };
    const last = heads.map((_x, i) => i).filter((i) => i < heads.length - 1 && heads[i] !== heads[i + 1]);
    series.push({ id: "b0", type: "custom", name: "行のまとまり", renderItem: renderGap, encode: { y: 0 }, silent: true, z: 1, tooltip: { show: false }, data: last.map((i) => ({ value: [i] })) });
  }
  const startCol = spec.ys[0] ?? -1, endCol = spec.ys[1] ?? -1;
  const at = (id: string, i: number) => byGroup[Number(id.slice(1))]?.[i]?.it;
  return {
    series, xAxis, yAxis, legend: spec.color >= 0 ? m.groups.map((g, s) => ({ label: g, color: color(s, s === m.otherAt, g) })) : [],
    // 横の拡大・移動（Ctrl + ホイールで拡大、ドラッグで移動。ページのスクロールは止めない）
    extra: { dataZoom: [{ type: "inside", xAxisIndex: 0, filterMode: "none", zoomOnMouseWheel: "ctrl", moveOnMouseWheel: false, moveOnMouseMove: true, preventDefaultMouseMove: false }] },
    rowsAt: (id, i) => (id.startsWith("v") ? at(id, i)?.rows ?? [] : []),
    tipAt: (id, i) => {
      const it = at(id, i);
      if (!it) return [];
      const r = rows[it.rows[0]];
      const s = cellText(r?.[startCol]) || (m.time ? "" : fmtNum(it.start));
      const e = endCol >= 0 ? cellText(r?.[endCol]) : "";
      return [[m.lane, m.lanes[it.lane]], [it.end === null ? (columns[startCol] ?? "日時") : "期間", it.end === null ? s : `${s} 〜 ${e}`],
        ...(spec.color >= 0 ? [[columns[spec.color] ?? "", m.groups[it.group] ?? ""] as [string, string]] : []),
        ...(it.done !== null ? [[m.progress, progressText(it.done)] as [string, string]] : []),
        ...(m.before && r ? [cellText(r[columns.indexOf(m.before)])].filter(Boolean).map((v) => [m.before, v] as [string, string]) : [])];
    },
  };
}
