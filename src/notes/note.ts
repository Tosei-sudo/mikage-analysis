// 分析ノート（.json）: 問い（SQL・SPARQL）と値、見せ方（表・グラフ・地図の決め方）を並べて残し、開いて実行し直す。
// 行は入れない（業務データを残さない。開いた人の読める表から読み直す）。列は名前で持つので、列の順が変わっても使える。
import type { HeightSpec, LabelSpec, LayerSpec, Place } from "../map/spec";
import { cleanIcon, cleanIcons } from "../icons/icons";
import { type ChartKind, type ChartOpts, colorsOf, isChartKind, optsOf } from "../ui/sql/chart-model";

export const NOTE_FORMAT = "mikage-analysis-note";
export const NOTE_VERSION = 1;

export interface NoteChart {
  kind: ChartKind;
  /** 列の名前（"" は件数・なし）。 */
  x: string;
  ys: string[];
  color: string;
  /** 2 段目からの列の名前（サンキー・ツリーマップ・サンバースト）。 */
  levels?: string[];
  /** 系列ごとの色（系列の名前 → #rrggbb）。 */
  colors?: Record<string, string>;
  /** 凡例（auto・show・hide）。 */
  legend?: "auto" | "show" | "hide";
  /** 細かな決め方（向き・積み上げ・基準線など）。 */
  opts?: ChartOpts;
}

export interface NoteEntry {
  title: string;
  lang: "sql" | "sparql";
  text: string;
  /** :名前 の値。 */
  values: Record<string, string>;
  /** 開いたとき見せるもの。 */
  view: "table" | "chart" | "map";
  chart: NoteChart | null;
  map: LayerSpec[];
  /** 空間・時空間の分析の条件（地図の横の「分析」。層は名前。ないこともある）。 */
  analysis?: NoteAnalysis | null;
}

/** 分析の条件（中身は画面の決め方のまま。開くときに画面の側で確かめる）。 */
export type NoteAnalysis = { kind: string; layer: string } & Record<string, unknown>;

export interface Note {
  title: string;
  savedAt: string;
  entries: NoteEntry[];
}

export class NoteError extends Error {}

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);

export function noteJson(note: Note): string {
  return JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, title: note.title, savedAt: note.savedAt, entries: note.entries }, null, 2) + "\n";
}

function placeOf(v: unknown): Place | null {
  if (!isObj(v)) return null;
  if (v.kind === "lonlat" && typeof v.lon === "string" && typeof v.lat === "string") return { kind: "lonlat", lon: v.lon, lat: v.lat };
  if ((v.kind === "wkt" || v.kind === "area") && typeof v.col === "string") return { kind: v.kind, col: v.col };
  return null;
}

const DRAWS = ["point", "track", "pair", "area", "heat", "grid", "obs",
  "quicklook"];
const OBS_KEYS = ["member", "object", "name", "kind", "time", "present", "unseen", "activity", "deleted", "length", "width", "heading"];

/** 地図のラベル（書式のないものは捨てる。範囲の外の数・読めない色は既定に）。 */
function labelOf(v: unknown): LabelSpec | undefined {
  if (!isObj(v) || typeof v.text !== "string") return undefined;
  const within = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && x >= lo && x <= hi;
  return {
    text: v.text.slice(0, 300),
    ...(within(v.size, 8, 40) ? { size: v.size } : {}),
    ...(typeof v.color === "string" && /^#[0-9a-f]{6}$/i.test(v.color) ? { color: v.color.toLowerCase() } : {}),
    ...(within(v.from, 0.01, 200_000) ? { from: v.from } : {}),
    ...(v.all === true ? { all: true } : {}),
  };
}

/** 3D マップでの高さ（高さの元が読めないものは捨てる。範囲の外の数は既定に）。 */
function heightOf(v: unknown): HeightSpec | undefined {
  if (!isObj(v) || (v.from !== "z" && v.from !== "column" && v.from !== "none")) return undefined;
  const within = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && x >= lo && x <= hi;
  return {
    from: v.from, base: v.base === "ground" ? "ground" : "sea",
    ...(v.from === "column" && str(v.col) ? { col: str(v.col) } : {}), ...(v.from !== "none" && str(v.top) ? { top: str(v.top) } : {}),
    ...(v.unit === "ft" ? { unit: "ft" as const } : {}), ...(within(v.add, -10_000, 10_000) && v.add ? { add: v.add } : {}),
    ...(v.drop === "none" || v.drop === "wall" || v.drop === "posts" ? { drop: v.drop } : {}), ...(within(v.fade, 0.05, 1) ? { fade: v.fade } : {}),
  };
}

function layerOf(v: unknown): LayerSpec | null {
  if (!isObj(v)) return null;
  const place = placeOf(v.place);
  if (!place || !DRAWS.includes(v.draw as string)) return null;
  const label = v.draw === "heat" ? undefined : labelOf(v.label);
  const n = (x: unknown, d: number, lo: number, hi: number) => (typeof x === "number" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d);
  return {
    name: str(v.name, "レイヤー"), draw: v.draw as LayerSpec["draw"], place, place2: placeOf(v.place2),
    time: str(v.time), group: str(v.group), color: str(v.color),
    colorMode: v.colorMode === "value" || v.colorMode === "diverging" ? v.colorMode : "category",
    size: str(v.size), weight: str(v.weight), radius: n(v.radius, 16, 4, 60), cell: n(v.cell, 1, 0.001, 10000),
    cellShape: v.cellShape === "square" ? "square" : "hex", agg: v.agg === "sum" || v.agg === "mean" ? v.agg : "count",
    cluster: v.cluster === true, opacity: n(v.opacity, 0.85, 0.1, 1), visible: v.visible !== false,
    ...(cleanIcon(v.icon) ? { icon: cleanIcon(v.icon) } : {}),
    ...(Object.keys(cleanIcons(v.icons)).length ? { icons: cleanIcons(v.icons) } : {}),
    ...(label ? { label } : {}),
    ...(v.draw === "obs" && v.tag === "name" ? { tag: "name" as const } : {}),
    ...(heightOf(v.height) ? { height: heightOf(v.height) } : {}),
    ...(v.draw === "quicklook" && isObj(v.ql) && v.ql.order === "ring" ? { ql: { order: "ring" as const } } : {}),
    ...(v.draw === "obs" && isObj(v.obs) ? { obs: Object.fromEntries(OBS_KEYS.filter((k) => typeof (v.obs as Record<string, unknown>)[k] === "string").map((k) => [k, (v.obs as Record<string, string>)[k]])) } : {}),
  };
}

/** ファイルの中身 → ノート（読めないところは落とし、落としたことを problems に）。 */
export function parseNote(text: string, problems: string[] = []): Note {
  let v: unknown;
  try {
    v = JSON.parse(text.replace(/^﻿/, ""));
  } catch (e) {
    throw new NoteError(`JSON として読み込み不可: ${(e as Error).message}`);
  }
  if (!isObj(v) || v.format !== NOTE_FORMAT) throw new NoteError("分析ノート以外のファイル（format が mikage-analysis-note 以外）");
  if (typeof v.version !== "number" || v.version > NOTE_VERSION) throw new NoteError(`新しい版のノート（version ${String(v.version)}）。このツールの更新が必要`);
  const entries: NoteEntry[] = [];
  (Array.isArray(v.entries) ? v.entries : []).forEach((e, i) => {
    if (!isObj(e) || typeof e.text !== "string" || !e.text.trim()) {
      problems.push(`${i + 1} 番目に問いなし`);
      return;
    }
    const c = isObj(e.chart) && isChartKind(e.chart.kind) ? e.chart : null;
    const map = (Array.isArray(e.map) ? e.map : []).map(layerOf);
    if (map.some((m) => !m)) problems.push(`${i + 1} 番目の地図のレイヤーで読み込み不可のものを除外`);
    entries.push({
      title: str(e.title, `問い ${i + 1}`), lang: e.lang === "sparql" ? "sparql" : "sql", text: e.text,
      values: isObj(e.values) ? Object.fromEntries(Object.entries(e.values).filter(([, x]) => typeof x === "string")) as Record<string, string> : {},
      view: e.view === "chart" || e.view === "map" ? e.view : "table",
      chart: c ? chartLook({ kind: c.kind as NoteChart["kind"], x: str(c.x), ys: Array.isArray(c.ys) ? c.ys.filter((y): y is string => typeof y === "string") : [], color: str(c.color), ...levelsOf(c.levels) }, c) : null,
      map: map.filter((m): m is LayerSpec => Boolean(m)),
      ...(isObj(e.analysis) && typeof e.analysis.kind === "string" && typeof e.analysis.layer === "string" ? { analysis: e.analysis as NoteAnalysis } : {}),
    });
  });
  return { title: str(v.title, "分析ノート"), savedAt: str(v.savedAt), entries };
}

/** 色と凡例・細かな決め方を足す（読めるものだけ）。 */
function chartLook<T extends object>(base: T, v: { colors?: unknown; legend?: unknown; opts?: unknown }): T & Pick<NoteChart, "colors" | "legend" | "opts"> {
  const colors = colorsOf(v.colors);
  const legend = v.legend === "show" || v.legend === "hide" ? v.legend : undefined;
  const opts = optsOf(v.opts);
  return { ...base, ...(colors ? { colors } : {}), ...(legend ? { legend } : {}), ...(opts ? { opts } : {}) };
}

/** 段の列の名前（読めるものだけ。空ならなし）。 */
const levelsOf = (v: unknown): { levels?: string[] } => {
  const l = Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 8).map((x) => x.slice(0, 200)) : [];
  return l.length ? { levels: l } : {};
};

type SpecLike = { kind: NoteChart["kind"]; x: number; ys: number[]; color: number; levels?: number[]; colors?: Record<string, string>; legend?: "auto" | "show" | "hide"; opts?: ChartOpts };

/** グラフの決め方（列の番号）→ ノート（列の名前）。 */
export function chartToNote(spec: SpecLike, columns: string[]): NoteChart {
  const name = (i: number) => (i >= 0 && i < columns.length ? columns[i] : "");
  return chartLook({ kind: spec.kind, x: name(spec.x), ys: spec.ys.map(name), color: name(spec.color), ...levelsOf((spec.levels ?? []).map(name)) }, spec);
}

/** ノートのグラフ → 列の番号（列がなければ null。段の列でないものは落とす）。 */
export function chartFromNote(c: NoteChart, columns: string[]): SpecLike | null {
  const at = (n: string) => (n ? columns.indexOf(n) : -1);
  const x = at(c.x);
  if (x < 0) return null;
  const ys = c.ys.map(at);
  if (c.ys.some((n, k) => n && ys[k] < 0)) return null;
  const levels = (c.levels ?? []).map(at).filter((i) => i >= 0);
  return chartLook({ kind: c.kind, x, ys: ys.length ? ys : [-1], color: at(c.color), ...(levels.length ? { levels } : {}) }, c);
}
