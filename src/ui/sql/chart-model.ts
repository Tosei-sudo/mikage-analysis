// 結果のグラフの中身（棒・折れ線・散布図・ヒストグラム）。DOM なし（単体テストが読む）。描くのは Chart.tsx（ECharts）。
// 色は決まった順の 8 色（--s1〜--s8）。散布図の色分けは 3 つまで（ほかは「その他」）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../../sql/csv";
import { clockText, dayText, msOfText } from "../../core/zone";

export type ChartKind = "bar" | "line" | "scatter" | "hist";
/** 凡例: auto は系列が 2 つ以上のとき、show はいつも、hide は出さない。 */
export type LegendMode = "auto" | "show" | "hide";
export const LEGEND_MODES: [LegendMode, string][] = [["auto", "自動（系列が 2 つ以上）"], ["show", "表示"], ["hide", "非表示"]];
export interface ChartSpec {
  kind: ChartKind;
  x: number;
  /** 棒・折れ線の値の列（-1 は件数）。 */
  ys: number[];
  /** 色分けの列（-1 はなし）。 */
  color: number;
  /** 系列ごとの色（系列の名前 → #rrggbb。ないものは決まった順の色）。 */
  colors?: Record<string, string>;
  legend?: LegendMode;
}

/** 色として使える値（#rrggbb）。 */
export const isHex = (v: unknown): v is string => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
/** 系列の色の決め方を読む（#rrggbb だけ、40 まで）。 */
export function colorsOf(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const out = Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k, c]) => k.length <= 200 && isHex(c)).slice(0, 40)) as Record<string, string>;
  return Object.keys(out).length ? out : undefined;
}

export const SLOTS = 8;
const SCATTER_SLOTS = 3;
export const MAX_BARS = 40;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?/;

export function columnKinds(columns: string[], rows: SqlValue[][]): ("number" | "date" | "text")[] {
  return columns.map((_c, i) => {
    let n = 0, num = 0, date = 0;
    for (const r of rows.slice(0, 2000)) {
      const v = r[i];
      if (v === null) continue;
      n++;
      if (isNum(v) || typeof v === "bigint") num++;
      else if (typeof v === "string" && DATE.test(v)) date++;
    }
    if (!n) return "text";
    if (num === n) return "number";
    if (date >= n * 0.9) return "date";
    return "text";
  });
}

/** SPARQL の結果の、接頭辞つきの IRI（地域:NA-000001・種類:建物 など）。 */
const IRI = /^[^\s:]+:\S+$/;
/** 形状の WKT。 */
const WKT = /^\s*(?:MULTI)?(?:POINT|LINESTRING|POLYGON)\s*(?:Z\s*|M\s*|ZM\s*)?\(/i;

/** 結果に合うグラフ（文字の列と数の列 → 棒、日付 → 折れ線、数 2 つ → 散布図、数 1 つ → ヒストグラム）。 */
export function autoSpec(columns: string[], rows: SqlValue[][]): ChartSpec {
  const kinds = columnKinds(columns, rows);
  const nums = kinds.flatMap((k, i) => (k === "number" ? [i] : []));
  const date = kinds.indexOf("date");
  // 文字の列は、IRI（SPARQL の「組織:ORG-0001」など）でない列（名前）を先に使う。形状（SHAPE の WKT）は軸にしない。
  const wkt = (i: number) => /^SHAPE$/i.test(columns[i]) || rows.slice(0, 200).some((r) => typeof r[i] === "string" && WKT.test(r[i] as string));
  const texts = kinds.flatMap((k, i) => (k === "text" && !wkt(i) ? [i] : []));
  const iri = (i: number) => rows.slice(0, 200).every((r) => r[i] === null || (typeof r[i] === "string" && IRI.test(r[i] as string)));
  const text = texts.find((i) => !iri(i)) ?? texts[0] ?? -1;
  // 日付と文字の列があれば、文字の列で色分けした折れ線（日ごと・種別ごとの件数など）。
  if (date >= 0) return text >= 0 ? { kind: "line", x: date, ys: [nums.length ? nums[0] : -1], color: text } : { kind: "line", x: date, ys: nums.length ? nums.slice(0, SLOTS) : [-1], color: -1 };
  if (text >= 0) return { kind: "bar", x: text, ys: [nums.length ? nums[0] : -1], color: -1 };
  if (nums.length >= 2) return { kind: "scatter", x: nums[0], ys: [nums[1]], color: -1 };
  if (nums.length === 1) return { kind: "hist", x: nums[0], ys: [], color: -1 };
  return { kind: "bar", x: 0, ys: [-1], color: -1 };
}

/** きりのよい目盛り。 */
export function ticks(lo: number, hi: number, n = 5): number[] {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out;
}
export const fmtNum = (v: number) => (Math.abs(v) >= 1e6 || (Math.abs(v) < 1e-3 && v !== 0) ? v.toExponential(2) : v.toLocaleString("ja-JP", { maximumFractionDigits: 3 }));
// 表の日時の文字は時刻の表示（日本時間・UTC、core/zone.ts）の時刻。
export const timeOf = (v: unknown) => (typeof v === "string" && DATE.test(v) ? msOfText(v.slice(0, 19)) ?? NaN : isNum(v) ? v : NaN);
/** 時刻の軸の文字（2 日より短い幅なら時刻、ほかは日付）。 */
export const fmtTime = (ms: number, span: number) => (span < 2 * 86400000 ? clockText(ms) : dayText(ms));

/** 文字の幅の見込み（11px の文字: 半角 6.5px・全角 11px）。 */
export const textWidth = (text: string) => [...text].reduce((s, ch) => s + (ch.charCodeAt(0) < 0x2e80 ? 6.5 : 11), 0);
export function clip(text: string, px: number): string {
  if (textWidth(text) <= px) return text;
  let out = "";
  for (const ch of text) {
    if (textWidth(out + ch + "…") > px) break;
    out += ch;
  }
  return out + "…";
}

/** 点（折れ線では同じ横軸の行を足した 1 点）。 */
export interface Point { x: number; y: number; rows: number[] }
export interface Bar { label: string; values: number[]; rows: number[] }
export interface Bin { lo: number; hi: number; rows: number[] }
export interface Group { name: string; points: Point[]; other: boolean }
export type Model =
  | { kind: "bar"; bars: Bar[]; series: string[]; labelWidth: number; note: string }
  | { kind: "hist"; bins: Bin[]; lo: number; hi: number; note: string; labelWidth: number }
  | { kind: "line" | "scatter"; groups: Group[]; time: boolean; xlo: number; xhi: number; ylo: number; yhi: number; note: string; labelWidth: number };

const num = (v: unknown) => (isNum(v) ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : NaN);

/**
 * グラフの中身。frame（同じ決め方で全体から作った中身）を渡すと、それに合わせる: 棒の並び・ヒストグラムの区切り・
 * 色分けの組・軸の幅を同じにする（ダッシュボードで、絞り込んだ分を全体に重ねて出すため）。
 */
export function build(columns: string[], rows: SqlValue[][], view: number[], spec: ChartSpec, frame: Model | null = null): Model | null {
  if (spec.x < 0 || spec.x >= columns.length) return null;
  if (frame && frame.kind !== spec.kind) frame = null;
  if (!view.length && !frame) return null;
  if (spec.kind === "bar") {
    const ys = spec.ys.length ? spec.ys.slice(0, SLOTS) : [-1];
    const by = new Map<string, Bar>();
    for (const r of view) {
      const label = cellText(rows[r][spec.x]) || "（空）";
      let b = by.get(label);
      if (!b) by.set(label, (b = { label, values: ys.map(() => 0), rows: [] }));
      ys.forEach((y, k) => { b!.values[k] += y < 0 ? 1 : num(rows[r][y]) || 0; });
      b.rows.push(r);
    }
    let all = [...by.values()];
    if (frame?.kind === "bar") {
      const known = new Set(frame.bars.map((b) => b.label));
      all = [...frame.bars.map((f) => by.get(f.label) ?? { label: f.label, values: ys.map(() => 0), rows: [] }), ...all.filter((b) => !known.has(b.label))];
    }
    const bars = all.slice(0, MAX_BARS);
    return { kind: "bar", bars, series: ys.map((y) => (y < 0 ? "件数" : columns[y])), labelWidth: Math.max(0, ...bars.map((b) => textWidth(b.label))) + 12,
      note: all.length > MAX_BARS ? `先頭の ${MAX_BARS} 件（他 ${all.length - MAX_BARS} 件は表で確認）` : "" };
  }
  if (spec.kind === "hist") {
    const pts = view.map((r) => [num(rows[r][spec.x]), r] as const).filter(([v]) => Number.isFinite(v));
    let lo: number, hi: number, n: number;
    if (frame?.kind === "hist") {
      ({ lo, hi } = frame);
      n = frame.bins.length;
    } else {
      if (!pts.length) return null;
      lo = Math.min(...pts.map(([v]) => v));
      hi = Math.max(...pts.map(([v]) => v));
      if (lo === hi) { lo -= 0.5; hi += 0.5; }
      n = Math.min(30, Math.max(5, Math.round(Math.sqrt(pts.length))));
    }
    const width = (hi - lo) / n;
    const bins: Bin[] = Array.from({ length: n }, (_v, i) => ({ lo: lo + i * width, hi: lo + (i + 1) * width, rows: [] as number[] }));
    for (const [v, r] of pts) {
      const i = Math.floor((v - lo) / width);
      if (i >= 0 && i <= n) bins[Math.min(n - 1, i)].rows.push(r);
    }
    return { kind: "hist", bins, lo, hi, note: "", labelWidth: 0 };
  }
  const f = frame?.kind === "line" || frame?.kind === "scatter" ? frame : null;
  const time = spec.kind === "line" && (f ? f.time : typeof rows[view[0]]?.[spec.x] === "string");
  const xOf = (v: unknown) => (time ? timeOf(v) : num(v));
  const ys = spec.ys.length ? spec.ys : [-1];
  const groups: Group[] = [];
  if (spec.color >= 0 && spec.color < columns.length) {
    let keep: string[];
    if (f) keep = f.groups.filter((g) => !g.other).map((g) => g.name);
    else {
      const counts = new Map<string, number>();
      for (const r of view) { const k = cellText(rows[r][spec.color]) || "（空）"; counts.set(k, (counts.get(k) ?? 0) + 1); }
      const cap = spec.kind === "scatter" ? SCATTER_SLOTS : SLOTS;
      keep = [...counts].sort((a, b) => b[1] - a[1]).slice(0, cap).map(([k]) => k);
    }
    const named = new Map(keep.map((k) => [k, { name: k, points: [] as Point[], other: false }]));
    const other = { name: "その他", points: [] as Point[], other: true };
    for (const r of view) {
      const x = xOf(rows[r][spec.x]);
      const y = ys[0] < 0 ? 1 : num(rows[r][ys[0]]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      (named.get(cellText(rows[r][spec.color]) || "（空）") ?? other).points.push({ x, y, rows: [r] });
    }
    groups.push(...named.values());
    if (other.points.length || f?.groups.some((g) => g.other)) groups.push(other);
  } else {
    for (const y of ys.slice(0, spec.kind === "scatter" ? 1 : SLOTS)) {
      const points: Point[] = [];
      for (const r of view) {
        const x = xOf(rows[r][spec.x]);
        const v = y < 0 ? 1 : num(rows[r][y]);
        if (Number.isFinite(x) && Number.isFinite(v)) points.push({ x, y: v, rows: [r] });
      }
      groups.push({ name: y < 0 ? "件数" : columns[y], points, other: false });
    }
  }
  // 折れ線: 横軸の順に並べ、同じ横軸の値は足して 1 点にする（線が縦に行き来しないように）。
  let merged = false;
  if (spec.kind === "line") for (const g of groups) {
    g.points.sort((a, b) => a.x - b.x);
    const out: Point[] = [];
    for (const p of g.points) {
      const last = out[out.length - 1];
      if (last && last.x === p.x) { last.y += p.y; last.rows.push(...p.rows); merged = true; } else out.push({ ...p, rows: [...p.rows] });
    }
    g.points = out;
  }
  const all = groups.flatMap((g) => g.points);
  const used = all.reduce((n, p) => n + p.rows.length, 0);
  if (!all.length && !f) return null;
  let [xlo, xhi] = [Math.min(...all.map((p) => p.x), f?.xlo ?? Infinity), Math.max(...all.map((p) => p.x), f?.xhi ?? -Infinity)];
  let [ylo, yhi] = [Math.min(...all.map((p) => p.y), f?.ylo ?? Infinity), Math.max(...all.map((p) => p.y), f?.yhi ?? -Infinity)];
  if (!Number.isFinite(xlo)) [xlo, xhi, ylo, yhi] = [0, 1, 0, 1];
  if (xlo === xhi) { xlo -= 1; xhi += 1; }
  if (spec.kind === "line") ylo = Math.min(0, ylo);
  if (ylo === yhi) { ylo -= 1; yhi += 1; }
  const dropped = spec.color >= 0 || groups.length === 1 ? view.length - used : 0;
  const notes = [merged ? "同じ横軸の行は値を合計して 1 点に表示" : "", dropped > 0 ? `値のない ${dropped} 行は表示なし` : ""].filter(Boolean);
  return { kind: spec.kind, groups, time, xlo, xhi, ylo, yhi, labelWidth: 0, note: notes.join("。") };
}

/** 系列の名前（凡例・色の決め方の並び。「その他」は other）。 */
export function seriesOf(model: Model): { name: string; other: boolean }[] {
  if (model.kind === "bar") return model.series.map((name) => ({ name, other: false }));
  if (model.kind === "hist") return [{ name: "件数", other: false }];
  return model.groups.map((g) => ({ name: g.name, other: g.other }));
}

/** 印ごとの [鍵, 中身]（ダッシュボードの式 style(x) に渡す。x は横軸の値、y は縦軸の値、series は系列、row は元の行の番号）。 */
export function markKeys(model: Model, columns: string[], rows: SqlValue[][], spec: ChartSpec): [string, { x: unknown; y: number; series: string; row: number | null }][] {
  if (model.kind === "bar") return model.bars.flatMap((b, i) => b.values.map((v, s) => [`b${i}.${s}`, { x: b.label, y: v, series: model.series[s], row: b.rows[0] ?? null }] as [string, { x: unknown; y: number; series: string; row: number | null }]));
  if (model.kind === "hist") return model.bins.map((b, i) => [`h${i}`, { x: `${fmtNum(b.lo)} 〜 ${fmtNum(b.hi)}`, y: b.rows.length, series: "件数", row: b.rows[0] ?? null }]);
  return model.groups.flatMap((g, s) => g.points.map((p, i) => [`c${s}.${i}`, { x: model.time ? rows[p.rows[0]]?.[spec.x] ?? null : p.x, y: p.y, series: g.name, row: p.rows[0] ?? null }] as [string, { x: unknown; y: number; series: string; row: number | null }]));
}

/** 範囲（データの値）に入る点の行（折れ線は横の範囲だけ、散布図は四角）。 */
export function rowsInRange(model: Model, x0: number, x1: number, y0: number, y1: number): number[] {
  if (model.kind !== "line" && model.kind !== "scatter") return [];
  const [ax, bx] = [Math.min(x0, x1), Math.max(x0, x1)];
  const [ay, by] = [Math.min(y0, y1), Math.max(y0, y1)];
  const hit = model.groups.flatMap((g) => g.points).filter((p) => p.x >= ax && p.x <= bx && (model.kind === "line" || (p.y >= ay && p.y <= by))).flatMap((p) => p.rows);
  return [...new Set(hit)];
}
