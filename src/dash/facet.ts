// 分けて並べる（グラフの決め方 facet）: 1 つの列の値ごとに、同じ形の小さなグラフを並べる。DOM なし（単体テストが読む）。
// 集計のグラフは項目と一緒に分ける列でも集計し（buildSql）、答えの行をその列の値で分ける。SQL で書いたグラフは結果の列で分ける。
// 項目の並び・ヒストグラムの区切り・系列の色・横軸は、分ける前の全体から作った中身（frame）にそろえる。縦軸をそろえるかは決め方で。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../sql/csv";
import { type ChartKind, type ChartSpec, type Model, autoSpec, build, isMoreModel, seriesOf, statsOf } from "../ui/sql/chart-model";
import type { AxisRange, ChartAxes } from "../ui/sql/chart-option";
import { chartFromNote } from "../notes/note";
import type { BuildSpec, Panel } from "./model";
import { SEP, pathOf } from "./trees";

/** 並び: 多い順（件数・合計。ほかの値は平均の大きい順）・前半と後半の平均の差が大きい順・名前の順。 */
export type FacetSort = "total" | "change" | "name";
export const FACET_SORTS: [FacetSort, string][] = [["total", "多い順"], ["change", "変化の大きい順"], ["name", "名前の順"]];
export interface FacetSpec {
  /** 分ける列。 */
  column: string;
  sort: FacetSort;
  /** 縦軸: そろえる・1 つずつ。 */
  axis: "same" | "own";
  /** 並べる数の上限。 */
  max: number;
}
export const FACET_COUNTS = [4, 6, 9, 12, 16, 20, 24, 30, 36];
const MAX_FACETS = 36;
/** 分けて並べられる形。 */
export const FACET_KINDS = new Set<ChartKind>(["bar", "line", "area", "scatter", "hist", "pie"]);
export const newFacet = (column: string): FacetSpec => ({ column, sort: "total", axis: "same", max: 12 });

/** 読み込んだ値 → 分け方（列がなければ null）。 */
export function facetOf(v: unknown): FacetSpec | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.column !== "string" || !o.column) return null;
  const d = newFacet(o.column.slice(0, 200));
  return {
    column: d.column, sort: FACET_SORTS.some(([k]) => k === o.sort) ? (o.sort as FacetSort) : d.sort, axis: o.axis === "own" ? "own" : "same",
    max: typeof o.max === "number" && Number.isFinite(o.max) ? Math.min(MAX_FACETS, Math.max(1, Math.round(o.max))) : d.max,
  };
}

/** 分ける列の、答えの中の番号（分けない・列がない・項目と同じ列なら −1）。 */
export function facetAt(f: FacetSpec | undefined, columns: string[], spec: ChartSpec): number {
  if (!f || !FACET_KINDS.has(spec.kind)) return -1;
  const at = columns.indexOf(f.column);
  return at === spec.x ? -1 : at;
}

export interface Facet {
  key: string;
  value: SqlValue;
  /** 見出し（分類の道筋はいちばん下。同じ名前が 2 つあれば道筋のまま）。 */
  name: string;
  /** 元の値（見出しと違うとき）。 */
  hint: string;
  /** 行（答えの行の番号）。 */
  view: number[];
  model: Model | null;
  /** ほかの選択で絞る前の中身（薄く重ねる）。 */
  base: Model | null;
  /** 件数・合計（足せない値は null）と、絞る前の値。 */
  total: number | null;
  whole: number | null;
}
export interface FacetView {
  list: Facet[];
  /** 値の数と、上限で出していない数。 */
  count: number;
  cut: number;
  axes: ChartAxes;
  /** 系列（どのグラフも同じ並び・同じ色）。 */
  series: { name: string; other: boolean }[];
  /** 合計が件数か（「140 件」）。 */
  counted: boolean;
  note: string;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "bigint" ? Number(v) : null);
const keyOf = (v: SqlValue) => (v === null || v === undefined || v === "" ? "" : `${typeof v === "string" ? "s" : "n"}${String(v)}`);

/** 値の足し方: 件数・合計は足せる（SQL で書いたグラフは列の名前で見当）。 */
function kindOfValue(spec: ChartSpec, columns: string[], b: BuildSpec | null): "count" | "sum" | "none" {
  if (spec.kind === "scatter" || spec.kind === "hist" || spec.ys[0] === undefined || spec.ys[0] < 0) return "count";
  // 前の期間と並べた値の列は 2 つめから（1 つめが今の値）
  if (b) return b.metric ? "none" : b.measure === "count" ? "count" : b.measure === "sum" ? "sum" : "none";
  if (spec.ys.length > 1) return "none";
  const name = columns[spec.ys[0]];
  return /件数$/.test(name) ? "count" : /合計$/.test(name) ? "sum" : "none";
}

/** 前半と後半の平均の差（並びのある項目・時の順に。並びがなければ null）。zero: ない所は 0 とみなす。 */
function changeOf(m: Model | null, frame: Model, zero: boolean): number | null {
  if (!m) return null;
  let values: (number | null)[];
  if (m.kind === "bar") {
    if (frame.kind !== "bar" || !frame.ordered) return null;
    values = m.bars.map((b) => (b.rows.length || zero ? b.values.reduce((a, v) => a + v, 0) : null));
  } else if ((m.kind === "line" || m.kind === "area") && (frame.kind === "line" || frame.kind === "area")) {
    const by = new Map<number, number>();
    for (const g of m.groups) for (const p of g.points) by.set(p.x, (by.get(p.x) ?? 0) + p.y);
    values = [...new Set(frame.groups.flatMap((g) => g.points.map((p) => p.x)))].sort((a, b) => a - b).map((x) => by.get(x) ?? (zero ? 0 : null));
  } else return null;
  const mean = (list: (number | null)[]) => { const v = list.filter((x): x is number => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const [a, b] = [mean(values.slice(0, Math.floor(values.length / 2))), mean(values.slice(Math.ceil(values.length / 2)))];
  return a === null || b === null ? null : Math.abs(b - a);
}

/** 件数・合計の折れ線・面: ほかのグラフにはある時に記録がなければ 0（前後をまっすぐ結ぶと、あったように見えるので）。 */
function zeroed(m: Model | null, frame: Model | null, spec: ChartSpec): Model | null {
  if (!m || !frame || isMoreModel(m) || isMoreModel(frame) || (m.kind !== "line" && m.kind !== "area") || (frame.kind !== "line" && frame.kind !== "area")) return m;
  if (spec.opts?.stack || spec.opts?.unusual) return m;
  const xs = [...new Set(frame.groups.flatMap((g) => g.points.map((p) => p.x)))].sort((a, b) => a - b);
  const groups = m.groups.map((g) => {
    const by = new Map(g.points.map((p) => [p.x, p]));
    return { ...g, points: xs.map((x) => by.get(x) ?? { x, y: 0, rows: [] }) };
  });
  return { ...m, groups, ...(groups.length === 1 ? { stats: statsOf(groups[0].points.map((p) => p.y)) } : {}) };
}

/** きりのよい目盛りの範囲（zero: 0 を入れる、whole: 整数の値）。 */
export function niceRange(lo: number, hi: number, zero: boolean, whole: boolean, n = 3): AxisRange {
  let [a, b] = zero ? [Math.min(0, lo), Math.max(0, hi)] : [lo, hi];
  if (!(b > a)) [a, b] = zero ? [Math.min(0, a), Math.max(1, b)] : [a - 1, b + 1];
  const raw = (b - a) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw * (1 - 1e-9)) ?? raw;
  if (whole) step = Math.max(1, step);
  const at = (v: number) => Number((v * step).toPrecision(12));
  return { min: at(Math.floor(a / step + 1e-9)), max: at(Math.ceil(b / step - 1e-9)), interval: Number(step.toPrecision(12)) };
}

/** 縦軸（値の軸）に出る値（積み上げは積んだ高さ）。right: 右の軸の系列だけ・左だけ。 */
function heights(m: Model, spec: ChartSpec, right: boolean): number[] {
  if (isMoreModel(m) || m.kind === "pie" || m.kind === "heat") return [];
  if (m.kind === "hist") return right ? [] : m.bins.map((b) => b.rows.length);
  const names = new Set(spec.opts?.right ?? []);
  const mine = (name: string) => names.has(name) === right;
  const stack = (list: number[]) => [list.reduce((a, v) => a + Math.max(0, v), 0), list.reduce((a, v) => a + Math.min(0, v), 0)];
  if (m.kind === "bar") {
    const at = m.series.flatMap((s, i) => (mine(s) ? [i] : []));
    return m.bars.flatMap((b) => { const v = at.map((i) => b.values[i]); return spec.opts?.stack ? stack(v) : v; });
  }
  const groups = m.groups.filter((g) => mine(g.name));
  if (!spec.opts?.stack || m.kind === "scatter") return groups.flatMap((g) => g.points.map((p) => p.y));
  const by = new Map<number, number[]>();
  for (const g of groups) for (const p of g.points) by.set(p.x, [...(by.get(p.x) ?? []), p.y]);
  return [...by.values()].flatMap(stack);
}
const span = (v: number[]): [number, number] => v.reduce(([a, b], x) => [Math.min(a, x), Math.max(b, x)] as [number, number], [Infinity, -Infinity]);

/** 見出し: 分類の道筋はいちばん下の名前（ほかと重なれば道筋のまま）。 */
function namesOf(values: SqlValue[]): string[] {
  const full = values.map((v) => (v === null || v === undefined || v === "" ? "（空）" : cellText(v)));
  const last = full.map((t) => (t.includes(SEP) ? pathOf(t).at(-1) ?? t : t));
  const times = new Map<string, number>();
  for (const t of last) times.set(t, (times.get(t) ?? 0) + 1);
  return last.map((t, i) => (times.get(t) === 1 ? t : full[i]));
}

/**
 * 答え → 並べるグラフ。whole: ほかの選択で絞る前の行（同じ列。並び・色・軸はこちらから決めるので、選んでも動かない）、
 * b: データから項目・値を選んだグラフの決め方（SQL で書いたグラフは null）。
 */
export function facetView(f: FacetSpec, at: number, columns: string[], rows: SqlValue[][], whole: SqlValue[][] | null, given: ChartSpec, b: BuildSpec | null): FacetView {
  const all = whole ?? rows;
  const every = all.map((_r, i) => i);
  const spec = given;
  let frame = build(columns, all, every, spec);
  // 並びのない項目は、分ける前の合計の多い順に（問いの並びは、分けたあとの 1 つずつの値の順なので）
  if (b && frame?.kind === "bar" && !frame.ordered && !spec.opts?.sort) frame = build(columns, all, every, { ...spec, opts: { ...spec.opts, sort: "value" } });
  const group = (list: SqlValue[][]) => {
    const by = new Map<string, { value: SqlValue; view: number[] }>();
    list.forEach((r, i) => {
      const k = keyOf(r[at]);
      const had = by.get(k);
      if (had) had.view.push(i);
      else by.set(k, { value: r[at] ?? null, view: [i] });
    });
    return by;
  };
  const main = group(all);
  const now = whole ? group(rows) : main;
  const kind = kindOfValue(spec, columns, b);
  const y = spec.ys[0] ?? -1;
  const sum = (list: SqlValue[][], view: number[]) => (spec.kind === "scatter" || spec.kind === "hist" || y < 0 ? view.length : view.reduce((a, r) => a + (num(list[r][y]) ?? 0), 0));
  const names = namesOf([...main.values()].map((x) => x.value));
  const items = [...main].map(([key, x], i) => {
    const made = frame ? build(columns, all, x.view, spec, frame) : null;
    const base = kind === "none" ? made : zeroed(made, frame, spec);
    const ys = spec.ys.filter((k) => k >= 0);
    const cells = x.view.flatMap((r) => ys.flatMap((k) => { const n = num(all[r][k]); return n === null ? [] : [n]; }));
    const size = kind !== "none" ? sum(all, x.view) : cells.length ? cells.reduce((a, v) => a + v, 0) / cells.length : -Infinity;
    return { key, value: x.value, name: names[i], base, size, change: f.sort === "change" && frame ? changeOf(base, frame, kind !== "none") : null };
  });
  const byName = (p: { name: string; value: SqlValue }, q: { name: string; value: SqlValue }) => (typeof p.value === "number" && typeof q.value === "number" ? p.value - q.value : cellText(p.value).localeCompare(cellText(q.value), "ja", { numeric: true }));
  // 「（空）」はいつも終わりに
  items.sort((p, q) => Number(p.key === "") - Number(q.key === "")
    || (f.sort === "name" ? 0 : f.sort === "change" ? (q.change ?? -1) - (p.change ?? -1) || q.size - p.size : q.size - p.size) || byName(p, q));
  const shown = items.slice(0, f.max);
  const list = shown.map((x): Facet => {
    const view = now.get(x.key)?.view ?? [];
    const made = whole ? (x.base ? build(columns, rows, view, spec, x.base) : null) : x.base;
    const model = kind === "none" ? made : zeroed(made, frame, spec);
    const text = x.key === "" ? "" : cellText(x.value);
    return {
      key: x.key, value: x.key === "" ? null : x.value, name: x.name, hint: text !== x.name ? text : "", view, model, base: whole ? x.base : null,
      total: kind === "none" ? null : sum(rows, view), whole: whole && kind !== "none" ? x.size : null,
    };
  });
  const seen = list.map((x) => x.base ?? x.model).filter((m): m is Model => m !== null);
  const axes: ChartAxes = {};
  const percent = spec.opts?.stack === "percent";
  if (f.axis === "same" && !percent) {
    for (const right of [false, true]) {
      const values = seen.flatMap((m) => heights(m, spec, right));
      const [lo, hi] = span(values);
      if (hi >= lo) axes[right ? "right" : "y"] = niceRange(lo, hi, spec.kind !== "scatter", values.every(Number.isInteger));
    }
  }
  // 横軸（時・数の軸）はいつもそろえる
  if (frame && (frame.kind === "line" || frame.kind === "area" || frame.kind === "scatter")) {
    axes.x = frame.time ? { min: frame.xlo, max: frame.xhi } : niceRange(frame.xlo, frame.xhi, false, false);
  }
  const note = [
    items.length > shown.length ? `ほか ${(items.length - shown.length).toLocaleString("ja-JP")}（${f.max} まで表示）` : "",
    frame?.kind === "bar" && frame.note.includes("先頭の") ? frame.note.split("。")[0] : "",
  ].filter(Boolean).join("・");
  return { list, count: items.length, cut: items.length - shown.length, axes, series: frame ? seriesOf(frame) : [], counted: kind === "count", note };
}

/** 横に並べる数と 1 つの高さ: 入りきるなら形がちょうどよい並べ方、入りきらなければ幅いっぱいに並べて縦にスクロール。 */
export function facetLayout(n: number, width: number, height: number, [minW, minH]: [number, number], gap = 10): { cols: number; height: number } {
  const most = Math.max(1, Math.min(n, Math.floor((width + gap) / (minW + gap))));
  // 入りきらないとき: 段の数が同じなら、横の数は少なく（1 つを広く、終わりの段の空きを少なく）
  let best = { cols: Math.ceil(n / Math.ceil(n / most)), height: minH };
  let score = Infinity;
  for (let cols = 1; cols <= most; cols++) {
    const rows = Math.ceil(n / cols);
    const h = Math.floor((height - gap * (rows - 1)) / rows);
    if (h < minH) continue;
    const w = (width - gap * (cols - 1)) / cols;
    // 横長（1.7 : 1）に近く、空きの少ない並べ方
    const s = Math.abs(Math.log(w / h / 1.7)) + ((cols * rows - n) / (cols * rows)) * 1.5;
    if (s < score) { score = s; best = { cols, height: h }; }
  }
  return best;
}

/** 分けて並べるパネルなら、その決め方と列の番号（分けないなら null）。 */
export function facetPart(p: Panel, a: { columns: string[]; rows: SqlValue[][] }): { f: FacetSpec; spec: ChartSpec; at: number } | null {
  if (p.kind !== "chart" || !p.facet) return null;
  const spec = (p.chart ? chartFromNote(p.chart, a.columns) : null) ?? autoSpec(a.columns, a.rows);
  const at = facetAt(p.facet, a.columns, spec);
  return at < 0 ? null : { f: p.facet, spec, at };
}
