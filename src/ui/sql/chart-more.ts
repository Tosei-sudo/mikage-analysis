// グラフの形を足す（2026-12-20 汎用の見せ方 B6・A7）: サンキー（流れ）・ツリーマップ・サンバースト・箱ひげ・レーダー・タイムライン。
// どれも記録（1 行 1 件）からページの中で集計する（データの記録をそのまま渡せば、選んだ印 → 元の記録で連動する）。DOM なし（単体テストが読む）。
// 列の決め方（ChartSpec）:
//   サンキー・ツリーマップ・サンバースト: x = 1 段目の列、levels = 2 段目からの列、ys[0] = 値の列（-1 は件数）
//   箱ひげ: x = 値の列（数）、color = 分ける列（-1 は 1 つの箱）
//   レーダー: x = 名前の列（1 つの多角形）、ys = 軸の列（数、3 つ以上）。同じ名前の行は平均
//   タイムライン（ガントチャート）: x = 行の列（地点・衛星・依頼・作業…）、ys[0] = 始まりの日時、ys[1] = 終わりの日時（-1 は点）、color = 色分けの列、
//            ys[2] = 進捗の列（0〜1 か 0〜100）、levels[0] = 前の作業の列（行の名前。矢印で結ぶ）
//   ファネル: x = 1 段目の列、levels = 2 段目からの列（値のある行がその段に進んだ記録。前の段に進んだものだけ数える）、
//            color = 分ける列（チームなど。値ごとにファネルを並べる）
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { msOfText } from "../../core/zone";
import { leastOf, mostOf } from "../../many";

export type MoreKind = "timeline" | "sankey" | "treemap" | "sunburst" | "box" | "radar" | "funnel";
export const MORE_KINDS: [MoreKind, string][] = [
  ["timeline", "タイムライン（ガントチャート）"], ["sankey", "サンキー（流れ）"], ["treemap", "ツリーマップ"], ["sunburst", "サンバースト"], ["box", "箱ひげ"], ["radar", "レーダー"], ["funnel", "ファネル（段ごとの残り）"],
];
const MORE = new Set<string>(MORE_KINDS.map(([k]) => k));
export const isMoreKind = (v: unknown): v is MoreKind => typeof v === "string" && MORE.has(v);
/** 段（levels）を使う形。 */
export const LEVEL_KINDS = new Set<MoreKind>(["sankey", "treemap", "sunburst", "funnel"]);
/** 段の数の上限（1 段目を入れて）。 */
export const MAX_LEVELS = 6;

/** 列の決め方（chart-model の ChartSpec のうち、ここで使うところ）。 */
export interface MoreSpec {
  kind: MoreKind;
  x: number;
  ys: number[];
  color: number;
  levels?: number[];
  opts?: { sort?: "value" | "valueAsc" | "name" | "data"; orient?: "h" | "v" };
}

/** サンキーの節（段 stage の値 name）。 */
export interface FlowNode { name: string; stage: number; value: number; rows: number[] }
/** サンキーの流れ（節の番号から節の番号へ）。 */
export interface FlowLink { source: number; target: number; value: number; rows: number[] }
/** 木の節（ツリーマップ・サンバースト）。parent -1 はいちばん上。 */
export interface TreeNode { name: string; depth: number; value: number; rows: number[]; parent: number; children: number[] }
export interface BoxItem {
  name: string;
  /** ひげの下・箱の下（第 1 四分位）・中央値・箱の上（第 3 四分位）・ひげの上。 */
  lo: number; q1: number; median: number; q3: number; hi: number;
  min: number; max: number; mean: number; n: number;
  outliers: { value: number; row: number }[];
  rows: number[];
}
export interface RadarItem { name: string; values: (number | null)[]; rows: number[] }
export interface RadarAxis { name: string; min: number; max: number }
/** タイムラインの帯・点。done は進捗（0〜1、なしは null）。 */
export interface TimeItem { lane: number; start: number; end: number | null; group: number; done: number | null; rows: number[] }
/** 前後関係の線（前の作業の帯の番号 → 次の作業の帯の番号）。 */
export interface TimeLink { from: number; to: number }
/** ファネルの段（その段まで進んだ記録と、前の段から進まなかった記録）。 */
export interface FunnelCell { value: number; rows: number[]; drop: number[] }

interface Common { note: string; labelWidth: number; stats: { avg: number | null; median: number | null } }
interface TreeBody { levels: string[]; nodes: TreeNode[]; roots: number[]; value: string }
export type MoreModel =
  | ({ kind: "sankey"; stages: string[]; nodes: FlowNode[]; links: FlowLink[]; value: string } & Common)
  | ({ kind: "treemap" } & TreeBody & Common)
  | ({ kind: "sunburst" } & TreeBody & Common)
  | ({ kind: "box"; value: string; group: string; boxes: BoxItem[] } & Common)
  | ({ kind: "radar"; axes: RadarAxis[]; items: RadarItem[] } & Common)
  | ({ kind: "timeline"; lane: string; lanes: string[]; items: TimeItem[]; groups: string[]; otherAt: number; tlo: number; thi: number; time: boolean; ended: boolean;
    /** 進捗の列・前の作業の列の名前（"" はなし）と、進捗の 100% の値（1 か 100）。 */
    progress: string; before: string; full: number; links: TimeLink[] } & Common)
  | ({ kind: "funnel"; stages: string[]; group: string; groups: string[]; otherAt: number; cells: FunnelCell[][] } & Common);

const NO_STATS = { avg: null, median: null };
/** サンキーで 1 つの段に出す節の上限（ほかは「その他」）。 */
export const MAX_NODES = 15;
/** ツリーマップ・サンバーストで 1 つの節の下に出す上限（ほかは「その他」）。 */
export const MAX_CHILDREN = 30;
export const MAX_BOXES = 30;
export const MAX_RADAR = 8;
export const MAX_RADAR_AXES = 12;
/** タイムラインの行の上限。 */
export const MAX_LANES = 60;
/** タイムラインの色分けの上限（ほかは「その他」）。 */
const GROUP_SLOTS = 8;
/** ファネルを分けて並べる上限（ほかは「その他」）。 */
export const MAX_FUNNELS = 6;
export const OTHER = "その他";
const EMPTY = "（空）";

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const num = (v: unknown) => (isNum(v) ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/;
/** 日時の文字 → ミリ秒（時刻の表示の時刻で）。数ならそのまま。 */
const timeOf = (v: unknown) => (typeof v === "string" && DATE.test(v) ? msOfText(v.slice(0, 19).replace("T", " ")) ?? NaN : num(v));
const label = (v: SqlValue | undefined) => cellText(v) || EMPTY;
const byName = (a: string, b: string) => {
  const [x, y] = [Number(a), Number(b)];
  return a.trim() !== "" && b.trim() !== "" && Number.isFinite(x) && Number.isFinite(y) ? x - y : a.localeCompare(b, "ja");
};
const valid = (i: number, columns: string[]) => i >= 0 && i < columns.length;
/** 文字の幅の見込み（chart-model の textWidth と同じ）。 */
const textWidth = (text: string) => [...text].reduce((s, ch) => s + (ch.charCodeAt(0) < 0x2e80 ? 6.5 : 11), 0);

/** 段の列（1 段目と levels。重なり・ない列は除く）。 */
export function stagesOf(spec: Pick<MoreSpec, "x" | "levels">, columns: string[]): number[] {
  const out: number[] = [];
  for (const i of [spec.x, ...(spec.levels ?? [])]) if (valid(i, columns) && !out.includes(i)) out.push(i);
  return out.slice(0, MAX_LEVELS);
}

/** グラフの中身（形に合わない列なら null）。 */
export function buildMore(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec, frame: MoreModel | null = null): MoreModel | null {
  if (frame && frame.kind !== spec.kind) frame = null;
  if (spec.kind === "sankey") return sankeyOf(columns, rows, view, spec);
  if (spec.kind === "treemap" || spec.kind === "sunburst") return treeOf(columns, rows, view, spec);
  if (spec.kind === "box") return boxOf(columns, rows, view, spec, frame?.kind === "box" ? frame : null);
  if (spec.kind === "radar") return radarOf(columns, rows, view, spec, frame?.kind === "radar" ? frame : null);
  if (spec.kind === "funnel") return funnelOf(columns, rows, view, spec, frame?.kind === "funnel" ? frame : null);
  return timelineOf(columns, rows, view, spec, frame?.kind === "timeline" ? frame : null);
}

const valueOf = (rows: SqlValue[][], r: number, y: number) => (y < 0 ? 1 : num(rows[r][y]));

// ---- サンキー ---------------------------------------------------------------------------------------

function sankeyOf(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec): MoreModel | null {
  const stages = stagesOf(spec, columns);
  if (stages.length < 2) return null;
  const y = valid(spec.ys[0] ?? -1, columns) ? spec.ys[0] : -1;
  // 段ごとの値の大きさ（多い順の MAX_NODES、ほかは「その他」）
  const totals = stages.map(() => new Map<string, number>());
  let skipped = 0;
  const used: number[] = [];
  for (const r of view) {
    const v = valueOf(rows, r, y);
    if (!Number.isFinite(v) || v <= 0) { skipped++; continue; }
    used.push(r);
    stages.forEach((c, k) => { const n = label(rows[r][c]); totals[k].set(n, (totals[k].get(n) ?? 0) + v); });
  }
  if (!used.length) return null;
  const keep = totals.map((m) => new Set([...m].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).slice(0, MAX_NODES).map(([n]) => n)));
  const nodes: FlowNode[] = [];
  const nodeAt = new Map<string, number>();
  const node = (k: number, name: string) => {
    const key = `${k}\u0001${name}`;
    let i = nodeAt.get(key);
    if (i === undefined) { i = nodes.push({ name, stage: k, value: 0, rows: [] }) - 1; nodeAt.set(key, i); }
    return i;
  };
  const links: FlowLink[] = [];
  const linkAt = new Map<string, number>();
  let folded = false;
  for (const r of used) {
    const v = valueOf(rows, r, y);
    const at = stages.map((c, k) => {
      const n = label(rows[r][c]);
      if (keep[k].has(n)) return node(k, n);
      folded = true;
      return node(k, OTHER);
    });
    at.forEach((i) => { nodes[i].value += v; nodes[i].rows.push(r); });
    for (let k = 0; k + 1 < at.length; k++) {
      const key = `${at[k]}>${at[k + 1]}`;
      let i = linkAt.get(key);
      if (i === undefined) { i = links.push({ source: at[k], target: at[k + 1], value: 0, rows: [] }) - 1; linkAt.set(key, i); }
      links[i].value += v;
      links[i].rows.push(r);
    }
  }
  // 段の中は値の大きい順（「その他」は最後）
  const order = nodes.map((_n, i) => i).sort((a, b) => nodes[a].stage - nodes[b].stage || Number(nodes[a].name === OTHER) - Number(nodes[b].name === OTHER) || nodes[b].value - nodes[a].value || byName(nodes[a].name, nodes[b].name));
  const re = new Map(order.map((i, k) => [i, k]));
  const sorted = order.map((i) => nodes[i]);
  const relinked = links.map((l) => ({ ...l, source: re.get(l.source)!, target: re.get(l.target)! }));
  const notes = [skipped ? `値のない ${skipped} 行は表示なし` : "", folded ? `段ごとの上位 ${MAX_NODES} 件以外は「${OTHER}」に集約` : ""].filter(Boolean);
  return {
    kind: "sankey", stages: stages.map((c) => columns[c]), nodes: sorted, links: relinked, value: y < 0 ? "件数" : columns[y],
    note: notes.join("。"), labelWidth: 0, stats: NO_STATS,
  };
}

// ---- ツリーマップ・サンバースト --------------------------------------------------------------------

function treeOf(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec): MoreModel | null {
  const levels = stagesOf(spec, columns);
  if (!levels.length) return null;
  const y = valid(spec.ys[0] ?? -1, columns) ? spec.ys[0] : -1;
  type Raw = { name: string; value: number; rows: number[]; kids: Map<string, Raw> };
  const root: Raw = { name: "", value: 0, rows: [], kids: new Map() };
  let skipped = 0;
  for (const r of view) {
    const v = valueOf(rows, r, y);
    if (!Number.isFinite(v) || v <= 0) { skipped++; continue; }
    let at = root;
    at.value += v;
    for (const c of levels) {
      const n = label(rows[r][c]);
      let k = at.kids.get(n);
      if (!k) at.kids.set(n, (k = { name: n, value: 0, rows: [], kids: new Map() }));
      k.value += v;
      k.rows.push(r);
      at = k;
    }
  }
  if (!root.kids.size) return null;
  const nodes: TreeNode[] = [];
  let folded = false;
  const add = (raw: Raw[], depth: number, parent: number): number[] => {
    const sorted = [...raw].sort((a, b) => b.value - a.value || byName(a.name, b.name));
    let keep = sorted;
    if (sorted.length > MAX_CHILDREN) {
      folded = true;
      const rest = sorted.slice(MAX_CHILDREN - 1);
      keep = [...sorted.slice(0, MAX_CHILDREN - 1), { name: OTHER, value: rest.reduce((a, x) => a + x.value, 0), rows: rest.flatMap((x) => x.rows), kids: new Map() }];
    }
    return keep.map((x) => {
      const i = nodes.push({ name: x.name, depth, value: x.value, rows: x.rows, parent, children: [] }) - 1;
      nodes[i].children = add([...x.kids.values()], depth + 1, i);
      return i;
    });
  };
  const roots = add([...root.kids.values()], 0, -1);
  const notes = [skipped ? `値のない ${skipped} 行は表示なし` : "", folded ? `1 つの項目の下の上位 ${MAX_CHILDREN - 1} 件以外は「${OTHER}」に集約` : ""].filter(Boolean);
  const body = { levels: levels.map((c) => columns[c]), nodes, roots, value: y < 0 ? "件数" : columns[y], note: notes.join("。"), labelWidth: 0, stats: NO_STATS };
  return spec.kind === "sunburst" ? { kind: "sunburst", ...body } : { kind: "treemap", ...body };
}

/** 木の節の道（いちばん上から）。 */
export function treePath(nodes: TreeNode[], i: number): string[] {
  const out: string[] = [];
  for (let at = i; at >= 0; at = nodes[at].parent) out.unshift(nodes[at].name);
  return out;
}

// ---- 箱ひげ -----------------------------------------------------------------------------------------

/** 四分位（並べた値の、線形に補う位置。表計算ソフトの QUARTILE.INC と同じ）。 */
export function quantile(sorted: number[], p: number): number {
  if (!sorted.length) return NaN;
  const at = (sorted.length - 1) * p;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** 1 つの箱（ひげは箱から四分位範囲の 1.5 倍まで。外は外れ値）。 */
export function boxStats(name: string, pts: { value: number; row: number }[]): BoxItem {
  const s = [...pts].sort((a, b) => a.value - b.value);
  const v = s.map((p) => p.value);
  const q1 = quantile(v, 0.25), median = quantile(v, 0.5), q3 = quantile(v, 0.75);
  const iqr = q3 - q1;
  const [fl, fh] = [q1 - 1.5 * iqr, q3 + 1.5 * iqr];
  const inner = v.filter((x) => x >= fl && x <= fh);
  return {
    // ひげは箱より内に入れない（補った四分位が端の値の外になるとき）
    name, q1, median, q3, lo: Math.min(q1, inner.length ? inner[0] : q1), hi: Math.max(q3, inner.length ? inner[inner.length - 1] : q3),
    min: v[0], max: v[v.length - 1], mean: v.reduce((a, b) => a + b, 0) / v.length, n: v.length,
    outliers: s.filter((p) => p.value < fl || p.value > fh), rows: s.map((p) => p.row),
  };
}

function boxOf(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec, frame: (MoreModel & { kind: "box" }) | null): MoreModel | null {
  if (!valid(spec.x, columns)) return null;
  const split = valid(spec.color, columns) && spec.color !== spec.x;
  const groups = new Map<string, { value: number; row: number }[]>();
  let skipped = 0;
  for (const r of view) {
    const v = num(rows[r][spec.x]);
    if (!Number.isFinite(v)) { skipped++; continue; }
    const g = split ? label(rows[r][spec.color]) : columns[spec.x];
    let list = groups.get(g);
    if (!list) groups.set(g, (list = []));
    list.push({ value: v, row: r });
  }
  if (!groups.size && !frame) return null;
  let boxes = [...groups].map(([n, pts]) => boxStats(n, pts));
  const sort = spec.opts?.sort;
  if (frame) {
    const known = new Map(frame.boxes.map((b, i) => [b.name, i]));
    boxes = frame.boxes.map((f) => boxes.find((b) => b.name === f.name) ?? { ...f, n: 0, outliers: [], rows: [] }).concat(boxes.filter((b) => !known.has(b.name)));
  } else {
    boxes.sort(sort === "value" ? (a, b) => b.median - a.median : sort === "valueAsc" ? (a, b) => a.median - b.median : sort === "name" || split ? (a, b) => byName(a.name, b.name) : () => 0);
  }
  const more = boxes.length - MAX_BOXES;
  const notes = [skipped ? `値のない ${skipped} 行は表示なし` : "", more > 0 ? `先頭の ${MAX_BOXES} 件（他 ${more} 件は表で確認）` : ""].filter(Boolean);
  const shown = boxes.slice(0, MAX_BOXES);
  return {
    kind: "box", value: columns[spec.x], group: split ? columns[spec.color] : "", boxes: shown,
    note: notes.join("。"), labelWidth: Math.max(0, ...shown.map((b) => textWidth(b.name))) + 12, stats: NO_STATS,
  };
}

// ---- レーダー ---------------------------------------------------------------------------------------

/** きりのよい上の端（1・2・2.5・5 × 10 の n 乗）。 */
export function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return ([1, 1.2, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((s) => s >= v - 1e-9) ?? v);
}

function radarOf(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec, frame: (MoreModel & { kind: "radar" }) | null): MoreModel | null {
  if (!valid(spec.x, columns)) return null;
  const axes = spec.ys.filter((y, k) => valid(y, columns) && y !== spec.x && spec.ys.indexOf(y) === k).slice(0, MAX_RADAR_AXES);
  if (axes.length < 3) return null;
  const by = new Map<string, { sums: number[]; counts: number[]; rows: number[] }>();
  for (const r of view) {
    const n = label(rows[r][spec.x]);
    let g = by.get(n);
    if (!g) by.set(n, (g = { sums: axes.map(() => 0), counts: axes.map(() => 0), rows: [] }));
    axes.forEach((y, k) => { const v = num(rows[r][y]); if (Number.isFinite(v)) { g!.sums[k] += v; g!.counts[k]++; } });
    g.rows.push(r);
  }
  if (!by.size && !frame) return null;
  let items: RadarItem[] = [...by].map(([name, g]) => ({ name, values: g.sums.map((s, k) => (g.counts[k] ? s / g.counts[k] : null)), rows: g.rows }));
  if (frame) {
    const known = new Set(frame.items.map((i) => i.name));
    items = [...frame.items.map((f) => items.find((i) => i.name === f.name) ?? { name: f.name, values: axes.map(() => null), rows: [] }), ...items.filter((i) => !known.has(i.name))];
  }
  const more = items.length - MAX_RADAR;
  items = items.slice(0, MAX_RADAR);
  const all = [...items, ...(frame?.items ?? [])];
  const range = axes.map((y, k) => {
    const vs = all.flatMap((i) => (i.values[k] === null ? [] : [i.values[k] as number]));
    const lo = Math.min(0, ...vs);
    return { name: columns[y], min: lo < 0 ? -niceCeil(-lo) : 0, max: niceCeil(Math.max(...vs, frame?.axes[k]?.max ?? 0, 0)) };
  });
  return { kind: "radar", axes: range, items, note: more > 0 ? `先頭の ${MAX_RADAR} 件（他 ${more} 件は表で確認）` : "", labelWidth: 0, stats: NO_STATS };
}

// ---- タイムライン -----------------------------------------------------------------------------------

const PERCENT = /^\s*(\d+(?:\.\d+)?)\s*[%％]\s*$/;
/** 進捗の 100% の値: 1 を超える数があれば 100、なければ 1。 */
const fullOf = (rows: SqlValue[][], c: number) => (rows.some((r) => num(r[c]) > 1) ? 100 : 1);
/** 進捗の値 → 0〜1（「75%」の文字も。読めなければ null）。 */
export function progressOf(v: unknown, full: number): number | null {
  const p = typeof v === "string" ? PERCENT.exec(v) : null;
  const n = p ? Number(p[1]) / 100 : num(v) / full;
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : null;
}
/** 進捗の文字（済んでいないものを 100%、始めたものを 0% と書かない）。 */
export const progressText = (done: number): string => `${done >= 1 ? 100 : done <= 0 ? 0 : Math.min(99, Math.max(1, Math.round(done * 100)))}%`;

/** 前の作業の名前（そのままの名前が行にあれば 1 つ、なければ「、」などで区切る）。 */
function namesBefore(v: unknown, known: Set<string>): string[] {
  const text = typeof v === "string" || typeof v === "number" || typeof v === "bigint" ? cellText(v as SqlValue).trim() : "";
  if (!text) return [];
  return known.has(text) ? [text] : [...new Set(text.split(/[、,;\n]/).map((x) => x.trim()).filter(Boolean))];
}

/** 前の行の帯のうち結ぶもの: 始まりまでに終わったいちばん後のもの、なければ先に始まったいちばん後のもの、なければはじめの帯。 */
function linkFrom(items: TimeItem[], at: number[], to: TimeItem): number | undefined {
  const end = (i: number) => items[i].end ?? items[i].start;
  const last = (list: number[], key: (i: number) => number) => list.reduce((a, b) => (a < 0 || key(b) > key(a) ? b : a), -1);
  const ended = last(at.filter((i) => end(i) <= to.start), end);
  if (ended >= 0) return ended;
  const begun = last(at.filter((i) => items[i].start <= to.start), (i) => items[i].start);
  return begun >= 0 ? begun : at[0];
}

/** タイムラインの列の番号（なければ -1）: 始まり・終わり・色分け・進捗・前の作業。 */
interface TimeColumns { start: number; end: number; group: number; progress: number; before: number }
/** 絞り込む前の全体。 */
type TimeFrame = (MoreModel & { kind: "timeline" }) | null;
/** 始まりのある 1 行。 */
interface TimeRow { lane: string; start: number; end: number | null; group: string; row: number }

function timeColumns(columns: string[], spec: MoreSpec): TimeColumns | null {
  const start = spec.ys[0] ?? -1;
  if (!valid(spec.x, columns) || !valid(start, columns)) return null;
  const at = (i: number | undefined) => (valid(i ?? -1, columns) ? i! : -1);
  return { start, end: spec.ys[1] === start ? -1 : at(spec.ys[1]), group: valid(spec.color, columns) ? spec.color : -1, progress: at(spec.ys[2]), before: at(spec.levels?.[0]) };
}

/** 始まりのある行（終わりが読めない・始まりより前なら、終わりなし）。 */
function timeRows(rows: SqlValue[][], view: number[], x: number, c: TimeColumns, time: boolean): TimeRow[] {
  const at = (v: unknown) => (time ? timeOf(v) : num(v));
  const out: TimeRow[] = [];
  for (const r of view) {
    const start = at(rows[r][c.start]);
    if (!Number.isFinite(start)) continue;
    const end = c.end >= 0 ? at(rows[r][c.end]) : NaN;
    out.push({ lane: label(rows[r][x]), start, end: Number.isFinite(end) && end >= start ? end : null, group: c.group >= 0 ? label(rows[r][c.group]) : "", row: r });
  }
  return out;
}

/** 行: 全体の並び（絞り込みでは同じ並び）、なければ始まりの早い順（名前の順・データの順も選べる）。 */
function lanesOf(raw: TimeRow[], sort: string | undefined, frame: TimeFrame): string[] {
  if (frame) return [...frame.lanes, ...[...new Set(raw.map((x) => x.lane))].filter((l) => !frame.lanes.includes(l))];
  const firstAt = new Map<string, number>();
  for (const x of raw) firstAt.set(x.lane, Math.min(firstAt.get(x.lane) ?? Infinity, x.start));
  const lanes = [...firstAt.keys()];
  if (sort !== "data") lanes.sort(sort === "name" ? byName : (a, b) => firstAt.get(a)! - firstAt.get(b)! || byName(a, b));
  return lanes;
}

/** 色分け: 多い順の 8 つ（全体があればその組）、ほかは「その他」。at は組の名前 → 番号。 */
function timeGroups(raw: TimeRow[], split: boolean, frame: TimeFrame): { groups: string[]; otherAt: number; at: (group: string) => number } {
  if (!split) return { groups: ["期間"], otherAt: -1, at: () => 0 };
  let keep: string[];
  if (frame) keep = frame.groups.filter((_g, i) => i !== frame.otherAt);
  else {
    const counts = new Map<string, number>();
    for (const x of raw) counts.set(x.group, (counts.get(x.group) ?? 0) + 1);
    keep = [...counts].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).slice(0, GROUP_SLOTS).map(([g]) => g);
  }
  const at = new Map(keep.map((g, i) => [g, i]));
  const hasOther = raw.some((x) => !at.has(x.group)) || Boolean(frame && frame.otherAt >= 0);
  const otherAt = hasOther ? keep.length : -1;
  return { groups: hasOther ? [...keep, OTHER] : keep, otherAt, at: (g) => at.get(g) ?? otherAt };
}

/** 前後関係: 前の作業（行の名前）の帯 → この帯。lost は行にない前の作業の数。 */
function timeLinks(items: TimeItem[], before: (item: TimeItem) => unknown, lanes: string[], every: Set<string>): { links: TimeLink[]; lost: number } {
  const laneAt = new Map(lanes.map((l, i) => [l, i]));
  const links: TimeLink[] = [];
  let lost = 0;
  const inLane = lanes.map((): number[] => []);
  items.forEach((it, i) => inLane[it.lane].push(i));
  items.forEach((it, to) => {
    for (const name of namesBefore(before(it), every)) {
      const lane = laneAt.get(name);
      if (lane !== undefined && inLane[lane].length) {
        const from = linkFrom(items, inLane[lane].filter((i) => i !== to), it);
        if (from !== undefined) links.push({ from, to });
      } else if (!every.has(name)) lost++;
    }
  });
  return { links, lost };
}

/** 時間の軸の範囲（全体があれば、その範囲も入れる）。 */
function timeRange(items: TimeItem[], time: boolean, frame: TimeFrame): { tlo: number; thi: number } {
  const ends = items.flatMap((i) => [i.start, i.end ?? i.start]);
  let tlo = Math.min(leastOf(ends, (t) => t), frame?.tlo ?? Infinity), thi = Math.max(mostOf(ends, (t) => t), frame?.thi ?? -Infinity);
  if (!Number.isFinite(tlo)) [tlo, thi] = [0, 1];
  if (tlo === thi) { tlo -= time ? 43_200_000 : 0.5; thi += time ? 43_200_000 : 0.5; }
  return { tlo, thi };
}

function timelineOf(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec, frame: TimeFrame): MoreModel | null {
  const c = timeColumns(columns, spec);
  if (!c) return null;
  const { progress: p, before: b } = c;
  const full = p < 0 ? 1 : frame && frame.progress === columns[p] ? frame.full : fullOf(rows, p);
  // 日時の列か（文字の日時）。数のときは数の軸
  const first = view.map((r) => rows[r][c.start]).find((v) => v !== null && v !== undefined);
  const time = frame ? frame.time : typeof first === "string";
  const raw = timeRows(rows, view, spec.x, c, time);
  if (!raw.length && !frame) return null;
  const all = lanesOf(raw, spec.opts?.sort, frame);
  const more = all.length - MAX_LANES;
  const lanes = all.slice(0, MAX_LANES);
  const laneAt = new Map(lanes.map((l, i) => [l, i]));
  const { groups, otherAt, at: groupAt } = timeGroups(raw, c.group >= 0, frame);
  const items: TimeItem[] = [];
  for (const x of raw) {
    const lane = laneAt.get(x.lane);
    if (lane === undefined) continue;
    items.push({ lane, start: x.start, end: x.end, group: groupAt(x.group), done: p < 0 ? null : progressOf(rows[x.row][p], full), rows: [x.row] });
  }
  const { links, lost } = b < 0 ? { links: [], lost: 0 } : timeLinks(items, (it) => rows[it.rows[0]][b], lanes, new Set(all));
  const skipped = view.length - raw.length;
  const notes = [skipped ? `開始のない ${skipped} 行は表示なし` : "", more > 0 ? `先頭の ${MAX_LANES} 行（他 ${more} 行は表で確認）` : "", lost && !frame ? `行にない前の作業 ${lost} 件は線なし` : ""].filter(Boolean);
  return {
    kind: "timeline", lane: columns[spec.x], lanes, items, groups, otherAt, ...timeRange(items, time, frame), time, ended: c.end >= 0,
    progress: p < 0 ? "" : columns[p], before: b < 0 ? "" : columns[b], full, links,
    note: notes.join("。"), labelWidth: Math.max(0, ...lanes.map((l) => textWidth(l))) + 12, stats: NO_STATS,
  };
}

// ---- ファネル ---------------------------------------------------------------------------------------

/** その段に進んだか（値がある: 空・0・"0"・false・「なし」でない）。 */
export const reached = (v: SqlValue | undefined): boolean =>
  v !== null && v !== undefined && v !== 0 && v !== "" && !(typeof v === "string" && /^(0|false|なし|未|いいえ)$/i.test(v.trim())) && !(typeof v === "bigint" && v === 0n);

function funnelOf(columns: string[], rows: SqlValue[][], view: number[], spec: MoreSpec, frame: (MoreModel & { kind: "funnel" }) | null): MoreModel | null {
  const stages = stagesOf(spec, columns);
  if (stages.length < 2) return null;
  const g = valid(spec.color, columns) && !stages.includes(spec.color) ? spec.color : -1;
  // 分け方: 全体の件数の多い順（絞り込んでも並びは全体の順のまま）
  let groups: string[];
  let otherAt = -1;
  if (frame && frame.group === (g >= 0 ? columns[g] : "")) {
    ({ groups, otherAt } = frame);
  } else if (g < 0) {
    groups = [""];
  } else {
    const n = new Map<string, number>();
    for (const r of rows.keys()) n.set(label(rows[r][g]), (n.get(label(rows[r][g])) ?? 0) + 1);
    const sorted = [...n].sort((a, b) => b[1] - a[1] || byName(a[0], b[0])).map(([k]) => k);
    groups = sorted.length > MAX_FUNNELS ? [...sorted.slice(0, MAX_FUNNELS - 1), OTHER] : sorted;
    if (sorted.length > MAX_FUNNELS) otherAt = groups.length - 1;
  }
  const at = new Map(groups.map((x, i) => [x, i]));
  const cells: FunnelCell[][] = groups.map(() => stages.map(() => ({ value: 0, rows: [], drop: [] })));
  for (const r of view) {
    const gi = g < 0 ? 0 : at.get(label(rows[r][g])) ?? (otherAt >= 0 ? otherAt : -1);
    if (gi < 0) continue;
    for (let s = 0; s < stages.length; s++) {
      if (!reached(rows[r][stages[s]])) {
        if (s > 0) cells[gi][s].drop.push(r);
        break;
      }
      cells[gi][s].rows.push(r);
    }
  }
  for (const line of cells) for (const c of line) c.value = c.rows.length;
  const first = cells.reduce((a, line) => a + line[0].value, 0);
  return {
    kind: "funnel", stages: stages.map((c) => columns[c]), group: g >= 0 ? columns[g] : "", groups, otherAt, cells,
    note: first ? "" : `${columns[stages[0]]} に値のある行なし`, labelWidth: 0, stats: NO_STATS,
  };
}

// ---- 凡例・印 --------------------------------------------------------------------------------------

/** 系列の名前（凡例・色の決め方の並び）。サンキーは 1 段目、ツリーマップ・サンバーストはいちばん上の節。 */
export function moreSeries(model: MoreModel): { name: string; other: boolean }[] {
  if (model.kind === "timeline") return model.groups.map((g, i) => ({ name: g, other: i === model.otherAt }));
  if (model.kind === "funnel") return model.stages.map((name) => ({ name, other: false }));
  if (model.kind === "radar") return model.items.map((i) => ({ name: i.name, other: false }));
  if (model.kind === "box") return model.group ? model.boxes.map((b) => ({ name: b.name, other: false })) : [{ name: model.value, other: false }];
  if (model.kind === "sankey") return model.nodes.filter((n) => n.stage === 0).map((n) => ({ name: n.name, other: n.name === OTHER }));
  return model.roots.map((i) => ({ name: model.nodes[i].name, other: model.nodes[i].name === OTHER }));
}

type MarkKey = [string, { x: unknown; y: number; series: string; row: number | null }];

/** 印ごとの [鍵, 中身]（ダッシュボードの式 style(x)・色のルール。鍵は k<番号>）。 */
export function moreMarkKeys(model: MoreModel): MarkKey[] {
  if (model.kind === "sankey") return model.nodes.map((n, i) => [`k${i}`, { x: n.name, y: n.value, series: model.stages[n.stage], row: n.rows[0] ?? null }]);
  if (model.kind === "treemap" || model.kind === "sunburst") return model.nodes.map((n, i) => [`k${i}`, { x: treePath(model.nodes, i).join(" ▸ "), y: n.value, series: model.levels[n.depth] ?? "", row: n.rows[0] ?? null }]);
  if (model.kind === "box") return model.boxes.map((b, i) => [`k${i}`, { x: b.name, y: b.median, series: model.value, row: b.rows[0] ?? null }]);
  if (model.kind === "funnel") return model.cells.flatMap((line, gi) => line.map((c, s): MarkKey => [`k${gi * model.stages.length + s}`, { x: model.stages[s], y: c.value, series: model.groups[gi], row: c.rows[0] ?? null }]));
  if (model.kind === "radar") return model.items.map((it, i) => [`k${i}`, { x: it.name, y: it.values.find((v) => v !== null) ?? 0, series: it.name, row: it.rows[0] ?? null }]);
  return model.items.map((it, i) => [`k${i}`, { x: model.lanes[it.lane], y: it.start, series: model.groups[it.group] ?? "", row: it.rows[0] ?? null }]);
}

/** 題（例「依頼の状態 → 採否 の流れ」）。 */
export function moreTitle(model: MoreModel): string {
  if (model.kind === "sankey") return `${model.stages.join(" → ")} の流れ（${model.value}）`;
  if (model.kind === "treemap" || model.kind === "sunburst") return `${model.levels.join(" ▸ ")} の${model.value}`;
  if (model.kind === "box") return `${model.value} のばらつき${model.group ? `（${model.group}ごと）` : ""}`;
  if (model.kind === "radar") return `${model.axes.map((a) => a.name).join("・")} の比較`;
  if (model.kind === "funnel") return `${model.stages.join(" → ")} の残り${model.group ? `（${model.group}ごと）` : ""}`;
  return `${model.lane}ごとのタイムライン`;
}

/**
 * 形に合う列の見当（形を切り替えたとき、今の列が合わなければ）。kinds は列の種類（number・date・text）。
 * 合う列がなければ null（今のままにする）。
 */
export function guessMore(kind: MoreKind, kinds: ("number" | "date" | "text")[], now: MoreSpec | null = null): MoreSpec | null {
  const nums = kinds.flatMap((k, i) => (k === "number" ? [i] : []));
  const dates = kinds.flatMap((k, i) => (k === "date" ? [i] : []));
  const texts = kinds.flatMap((k, i) => (k === "text" ? [i] : []));
  if (kind === "timeline") {
    if (!dates.length && nums.length < 1) return null;
    const lane = texts[0] ?? -1;
    if (lane < 0) return null;
    const start = dates[0] ?? nums[0];
    const end = dates[1] ?? -1;
    return { kind, x: lane, ys: end >= 0 ? [start, end] : [start], color: texts[1] ?? -1 };
  }
  if (kind === "sankey") {
    if (texts.length < 2) return null;
    return { kind, x: texts[0], ys: [nums[0] ?? -1], color: -1, levels: texts.slice(1, 3) };
  }
  if (kind === "treemap" || kind === "sunburst") {
    if (!texts.length) return null;
    return { kind, x: texts[0], ys: [nums[0] ?? -1], color: -1, levels: texts.slice(1, 2) };
  }
  if (kind === "funnel") {
    if (kinds.length < 2) return null;
    const x = now && now.x >= 0 && now.x < kinds.length ? now.x : 0;
    return { kind, x, ys: [], color: -1, levels: kinds.map((_k, i) => i).filter((i) => i !== x).slice(0, 4) };
  }
  if (kind === "box") {
    if (!nums.length) return null;
    return { kind, x: now && kinds[now.x] === "number" ? now.x : nums[0], ys: [], color: texts[0] ?? -1 };
  }
  if (nums.length < 3) return null;
  return { kind, x: texts[0] ?? (now?.x ?? 0), ys: nums.slice(0, 6), color: -1 };
}

/** 今の列がその形に合うか（足りない列がない）。 */
export function fitsMore(spec: MoreSpec, kinds: ("number" | "date" | "text")[]): boolean {
  const ok = (i: number | undefined) => i !== undefined && i >= 0 && i < kinds.length;
  if (spec.kind === "timeline") return ok(spec.x) && ok(spec.ys[0]) && kinds[spec.ys[0]] !== "text";
  if (spec.kind === "sankey") return ok(spec.x) && (spec.levels ?? []).some((i) => ok(i) && i !== spec.x);
  if (spec.kind === "treemap" || spec.kind === "sunburst") return ok(spec.x);
  if (spec.kind === "box") return ok(spec.x) && kinds[spec.x] === "number";
  if (spec.kind === "funnel") return ok(spec.x) && (spec.levels ?? []).some((i) => ok(i) && i !== spec.x);
  return ok(spec.x) && spec.ys.filter((i) => ok(i) && kinds[i] === "number").length >= 3;
}

/** タイムラインとほかの形を行き来するとき、進捗・前の作業の列（ys の 3 つ目・levels）を外す（ほかの形の値・段の列とは別のもの）。 */
export function dropGantt<T extends { kind: string; ys: unknown[]; levels?: unknown[] }>(spec: T, kind: string): T {
  if (spec.kind === kind || (spec.kind !== "timeline" && kind !== "timeline")) return spec;
  const { levels: _levels, ...rest } = spec;
  return { ...rest, ys: spec.ys.slice(0, 2) } as unknown as T;
}

/** 形を切り替える（足した形で今の列が合わなければ、合う列の見当に。ほかの形はそのまま）。 */
export function switchKind<T extends { kind: string; x: number; ys: number[]; color: number; levels?: number[] }>(spec: T, kind: T["kind"], kinds: ("number" | "date" | "text")[]): T {
  const next = { ...dropGantt(spec, kind), kind };
  if (!isMoreKind(kind)) return next;
  if (fitsMore(next as unknown as MoreSpec, kinds)) return next;
  const g = guessMore(kind, kinds, next as unknown as MoreSpec);
  return g ? { ...next, x: g.x, ys: g.ys, color: g.color, levels: g.levels ?? [] } : next;
}
