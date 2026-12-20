// 活動の推移（平常との差）: 値・地名・格子ごとに、直近の区間の記録の数を、その前の 8 区間の平均（平常）と比べ、急増を先に。
// MIKAGE の QGIS のダッシュボード（core/dashboard.py の trends・trend_step・grid_size・grid_key・grid_label）と同じ計算。
// 急増: (直近 − 平常) ÷ ばらつき（前の 8 区間の標準偏差。平常の平方根・1 より小さくはしない）が 2 以上で、直近が 3 件以上・平常より多い。
// 可動部の状態の推移（obs-parts.ts）も使う。DOM なし（単体テストが読む）。
import { msAt, partsOf } from "../core/zone";
import { type ObsRow, bucketStart, stateWord, topClass } from "./obs";
import type { TrendBy } from "./obs-more";

export const BASELINE = 8;
export const SURGE_SCORE = 2;
export const SURGE_MIN = 3;
export type StepUnit = "day" | "week" | "month";
export const STEP_WORD: Record<StepUnit, string> = { day: "日", week: "週", month: "月" };
const DAY = 86_400_000;

/** ますの始まり t から n こま先のますの始まり（地方時の暦で。月は 1 日）。 */
export function addStep(t: number, unit: StepUnit, n: number): number {
  const p = partsOf(t);
  if (unit === "month") return msAt(p.year, p.month + n, 1);
  return msAt(p.year, p.month, p.day + n * (unit === "week" ? 7 : 1));
}

/** 自動のますの幅: 日時の幅が 9 日までは日、9 週までは週、ほかは月（MIKAGE の trend_step）。 */
export function trendStep(times: number[], baseline = BASELINE): StepUnit {
  if (!times.length) return "day";
  let lo = Infinity;
  let hi = -Infinity;
  for (const t of times) {
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  const span = (hi - lo) / DAY;
  return span <= baseline + 1 ? "day" : span <= 7 * (baseline + 1) ? "week" : "month";
}

/** 1 件（記録の行 i が、鍵 key で日時 t）。 */
export interface TrendItem {
  key: string;
  label: string;
  t: number;
  i: number;
}

export interface TrendRow {
  key: string;
  label: string;
  /** ますごとの数（古い順。最後が直近）。 */
  counts: number[];
  /** ますごとの記録の行。 */
  rows: number[][];
  /** 平常（直近の前のますの平均）とばらつき。 */
  normal: number;
  spread: number;
  /** (直近 − 平常) ÷ ばらつき。 */
  score: number;
  surge: boolean;
  latest: number;
  /** 直近 − 平常。 */
  change: number;
}

export interface TrendBoard {
  unit: StepUnit;
  /** ますの始まり（古い順。BASELINE + 1 こま）。 */
  starts: number[];
  list: TrendRow[];
}

/**
 * 鍵ごとの、end を含むます（なければ最後の記録のます）と、その前の baseline こまの数。急増を先に、平常より多いものほど先に。
 * 窓の中に記録のない鍵は出さない（MIKAGE の trends と同じ）。
 */
export function trendsOf(items: TrendItem[], unit: StepUnit, end?: number | null, baseline = BASELINE): TrendBoard {
  const list = items.filter((x) => Number.isFinite(x.t));
  if (!list.length) return { unit, starts: [], list: [] };
  let newest = -Infinity;
  for (const x of list) if (x.t > newest) newest = x.t;
  const last = bucketStart(end ?? newest, unit);
  const starts: number[] = [];
  for (let k = baseline; k >= 0; k--) starts.push(bucketStart(addStep(last, unit, -k), unit));
  const after = addStep(last, unit, 1);
  const by = new Map<string, { label: string; counts: number[]; rows: number[][] }>();
  for (const x of list) {
    if (x.t < starts[0] || x.t >= after) continue;
    let i = starts.length - 1;
    while (starts[i] > x.t) i--;
    const had = by.get(x.key) ?? { label: x.label, counts: starts.map(() => 0), rows: starts.map(() => []) };
    had.counts[i]++;
    had.rows[i].push(x.i);
    by.set(x.key, had);
  }
  const out: TrendRow[] = [];
  for (const [key, { label, counts, rows }] of by) {
    const before = counts.slice(0, -1);
    const normal = before.length ? before.reduce((a, b) => a + b, 0) / before.length : 0;
    const v = before.length > 1 ? before.reduce((a, b) => a + (b - normal) ** 2, 0) / (before.length - 1) : 0;
    const spread = Math.sqrt(Math.max(v, normal, 1));
    const latest = counts[counts.length - 1];
    const score = (latest - normal) / spread;
    out.push({ key, label, counts, rows, normal, spread, score, surge: score >= SURGE_SCORE && latest >= SURGE_MIN && latest > normal, latest, change: latest - normal });
  }
  out.sort((a, b) => Number(b.surge) - Number(a.surge) || b.score - a.score || b.latest - a.latest || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { unit, starts, list: out };
}

/** 見え方の言葉: 急増・多い（平常 + ばらつきより多い）・少ない（平常 − ばらつきより少ない）・平常。 */
export type TrendTone = "急増" | "多い" | "平常" | "少ない";
export const TONE_COLORS: Record<TrendTone, string> = { 急増: "#dc2626", 多い: "#f59e0b", 平常: "#a1a1aa", 少ない: "#2563eb" };
export function toneOf(t: Pick<TrendRow, "surge" | "latest" | "normal" | "spread">): TrendTone {
  if (t.surge) return "急増";
  if (t.latest > t.normal + t.spread) return "多い";
  if (t.latest < t.normal - t.spread) return "少ない";
  return "平常";
}

// ---- 格子（MIKAGE の grid_size・grid_key・grid_cell・grid_label） --------------------------------------

/** 長い辺に約 cells こまが並ぶ、きりのよい大きさ（1・2・5 × 10 の n 乗）。 */
export function gridSize(width: number, height: number, cells = 8): number {
  const side = Math.max(width, height);
  if (!Number.isFinite(side) || side <= 0) return 1;
  const raw = side / cells;
  const power = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * power).find((v) => v >= raw) ?? 10 * power;
}
/** 点のあるこま（こまの縁の点は、そこから始まるこまに）。 */
export const gridKey = (x: number, y: number, size: number) => `${Math.floor(x / size + 1e-9)},${Math.floor(y / size + 1e-9)}`;
/** こま（xmin, ymin, xmax, ymax）。 */
export function gridCell(key: string, size: number): [number, number, number, number] {
  const [i, j] = key.split(",").map(Number);
  return [i * size, j * size, (i + 1) * size, (j + 1) * size];
}
/** こまの中心の言葉（35.65N 139.75E）。 */
export function gridLabel(key: string, size: number): string {
  const [x0, y0, x1, y1] = gridCell(key, size);
  const x = (x0 + x1) / 2;
  const y = (y0 + y1) / 2;
  const digits = size < 2 ? Math.max(0, -Math.floor(Math.log10(size / 2))) : 0;
  return `${Math.abs(y).toFixed(digits)}${y >= 0 ? "N" : "S"} ${Math.abs(x).toFixed(digits)}${x >= 0 ? "E" : "W"}`;
}
/** こまの形（WKT）。 */
export function gridWkt(key: string, size: number): string {
  const [x0, y0, x1, y1] = gridCell(key, size);
  const f = (v: number) => String(Math.round(v * 1e9) / 1e9);
  return `POLYGON ((${f(x0)} ${f(y0)}, ${f(x1)} ${f(y0)}, ${f(x1)} ${f(y1)}, ${f(x0)} ${f(y1)}, ${f(x0)} ${f(y0)}))`;
}

// ---- 観測記録 → 数える件 --------------------------------------------------------------------------------

const POINT = /^\s*POINT\s*(?:Z|M|ZM)?\s*\(\s*(-?[\d.eE+-]+)\s+(-?[\d.eE+-]+)/i;
/** 点の形（WKT）→ [経度, 緯度]。 */
export function pointOf(v: unknown): [number, number] | null {
  const m = POINT.exec(String(v ?? ""));
  if (!m) return null;
  const x = Number(m[1]);
  const y = Number(m[2]);
  return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null;
}

export interface TrendInput {
  /** 記録の行 i の地名（なしは ""）と位置。 */
  placeOf: (i: number) => string;
  where: (i: number) => [number, number] | null;
}

/**
 * 観測記録 → 数える件（all なしは在の記録だけ）。格子は記録の位置の広がりから大きさを決める（size に返す）。
 */
export function trendItems(list: ObsRow[], by: TrendBy, all: boolean, input: TrendInput): { items: TrendItem[]; size: number } {
  const counted = list.filter((o) => o.t !== null && (all || o.state === "在"));
  let size = 0;
  if (by === "grid") {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const o of counted) {
      const p = input.where(o.i);
      if (!p) continue;
      [x0, y0, x1, y1] = [Math.min(x0, p[0]), Math.min(y0, p[1]), Math.max(x1, p[0]), Math.max(y1, p[1])];
    }
    size = x0 <= x1 ? gridSize(x1 - x0, y1 - y0) : 1;
  }
  const items: TrendItem[] = [];
  for (const o of counted) {
    let key = "";
    let label = "";
    switch (by) {
      case "activity": key = label = (all ? stateWord(o) : o.activity) || "（活動なし）"; break;
      case "top": key = label = topClass(o.kind) || "（分類なし）"; break;
      case "kind": key = label = o.kind || "（分類なし）"; break;
      case "member": key = o.who; label = o.name; break;
      case "place": key = label = input.placeOf(o.i) || "（地名なし）"; break;
      case "grid": {
        const p = input.where(o.i);
        if (!p) continue;
        key = gridKey(p[0], p[1], size);
        label = gridLabel(key, size);
        break;
      }
    }
    items.push({ key, label, t: o.t!, i: o.i });
  }
  return { items, size };
}
