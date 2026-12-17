// ダッシュボードの決め方（MIKAGE の表 TBL_DASHBOARD の LAYOUT に JSON で残す。QGIS_SKYWATCH の mikage/core/dashboards.py）。
// パネル = 問い（SQL・SPARQL）＋見せ方（表・グラフ・地図・数値・文字）と、12 列の格子の上の位置。行は残さない（開いた人が読み直す）。
// DOM なし（単体テストが読む）。
import type { LayerSpec } from "../map/spec";
import type { NoteChart, NoteEntry } from "../notes/note";
import { parseNote, NOTE_FORMAT, NOTE_VERSION } from "../notes/note";
import { parameters, quoteName } from "../sql/text";
import { type DataLink, isDataName } from "./link";

export const DASH_FORMAT = "mikage-dashboard";
export const DASH_VERSION = 1;
/** 格子の列の数。 */
export const COLS = 12;
/** 格子の 1 段の高さ（px。「縦にスクロール」と狭い画面のとき）。 */
export const ROW_PX = 56;
/** パネルの間（px）。 */
export const GAP_PX = 8;
/** 「画面に合わせる」で縮めるときの 1 段の下限（px。これより小さくなるときは縦にスクロール）。 */
export const MIN_ROW_PX = 32;
/** 高さの決め方: fit は画面の高さに合わせて 1 画面に収める、scroll は 1 段の高さを決めたまま縦に伸ばす。 */
export type HeightMode = "fit" | "scroll";
export const HEIGHT_MODES: [HeightMode, string][] = [["fit", "画面に合わせる（1 画面に収める）"], ["scroll", "縦にスクロール（縦長）"]];
/** パネルの数の上限。 */
export const MAX_PANELS = 60;
/** 式の長さの上限（文字）。 */
export const MAX_SCRIPT = 20_000;
/** 文字のパネルの長さの上限。 */
export const MAX_BODY = 4000;
/** 自動更新の間隔（分。0 は止める）。 */
export const REFRESH_MINUTES = [0, 1, 5, 10, 30] as const;
/** MIKAGE の統合データ分析のポート（設定ファイルの analysisPort の既定。MIKAGE の core/config.py ANALYSIS_PORT と同じ）。 */
export const DEFAULT_PORT = 47632;

export type PanelKind = "number" | "table" | "chart" | "map" | "text";
export const PANEL_KINDS: [PanelKind, string][] = [["number", "数値"], ["table", "表"], ["chart", "グラフ"], ["map", "地図"], ["text", "文字"]];
export const KIND_LABEL = Object.fromEntries(PANEL_KINDS) as Record<PanelKind, string>;

/** 数値のパネル: 1 行目のこの列の値を大きく（列が "" なら件数）。比べる値の列・単位。 */
export interface NumberSpec {
  value: string;
  reference: string;
  unit: string;
}

/** 押して絞り込み: 押した行のこの列の値を、共通の条件 :param に入れる。 */
export interface PickSpec {
  column: string;
  param: string;
}

/** ほかのパネルの選択への反応: 絞り込む・強調する・連動しない。 */
export type LinkMode = "filter" | "highlight" | "none";
export const LINK_MODES: [LinkMode, string][] = [["filter", "絞り込む"], ["highlight", "強調する"], ["none", "連動しない"]];
/** 既定（地図は強調する、ほかは絞り込む）。 */
export const defaultLink = (kind: PanelKind): LinkMode => (kind === "map" ? "highlight" : "filter");

/** データから作るパネルの集計（項目の列ごとに、値の列を件数・合計・平均…で）。 */
export type Measure = "count" | "sum" | "avg" | "max" | "min";
export const MEASURES: [Measure, string][] = [["count", "件数"], ["sum", "合計"], ["avg", "平均"], ["max", "最大"], ["min", "最小"]];
/** 日時の項目のまとめ方（日時の頭で切る）。 */
export type TimeBin = "" | "day" | "month" | "year";
export const TIME_BINS: [TimeBin, string][] = [["", "そのまま"], ["day", "日ごと"], ["month", "月ごと"], ["year", "年ごと"]];
const BIN_LEN: Record<Exclude<TimeBin, "">, number> = { day: 10, month: 7, year: 4 };

export interface BuildSpec {
  /** 項目の列（"" は分けない）。 */
  group: string;
  time: TimeBin;
  measure: Measure;
  /** 値の列（件数のときは ""）。 */
  of: string;
  /** 色分けの列（折れ線のみ。"" はなし）。 */
  split: string;
}

/** データ: 記録 1 件が 1 行の問い。開いたとき・更新のときに読み、ページの中の SQLite の表（データの名前）に入れる。 */
export interface DataDef {
  name: string;
  lang: "sql" | "sparql";
  text: string;
  /** ID の列（地図・表の選択はこの列の値で。"" は結果の列で見分ける）。 */
  key: string;
}
/** データの数の上限。 */
export const MAX_DATA = 12;

export interface Panel {
  id: string;
  kind: PanelKind;
  title: string;
  /** 格子の位置と大きさ（列・段）。 */
  x: number;
  y: number;
  w: number;
  h: number;
  lang: "sql" | "sparql";
  /** 問い（文字のパネルは ""）。 */
  text: string;
  chart: NoteChart | null;
  map: LayerSpec[];
  number: NumberSpec | null;
  /** 文字のパネルの中身。 */
  body: string;
  /** 式（JavaScript。transform・style の関数）。"" はなし。 */
  script: string;
  pick: PickSpec | null;
  /** 元のデータの名前（"" は自分の問い）。 */
  data: string;
  /** ほかのパネルの選択への反応（データのパネルのみ）。 */
  link: LinkMode;
  /** データから項目・値を選んで作ったときの決め方（text はこれから作った SQL）。 */
  build: BuildSpec | null;
}

export interface Param {
  name: string;
  /** はじめの値（URL の ?名前=値 で変えられる）。 */
  value: string;
}

export interface Layout {
  format: typeof DASH_FORMAT;
  version: number;
  /** 自動更新（分。0 は止める）。 */
  refresh: number;
  /** 高さの決め方。 */
  height: HeightMode;
  params: Param[];
  /** データ（連動の元）。 */
  data: DataDef[];
  /** データどうしをつなぐ列。 */
  links: DataLink[];
  panels: Panel[];
}

/** MIKAGE が返す 1 件（一覧では layout なし）。 */
export interface DashItem {
  id: string;
  title: string;
  description: string;
  owner: string;
  shared: boolean;
  revision: number;
  updated: number | null;
  mine: boolean;
  layout?: Layout;
}

export const newLayout = (): Layout => ({ format: DASH_FORMAT, version: DASH_VERSION, refresh: 0, height: "fit", params: [], data: [], links: [], panels: [] });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, d = "", max = 100_000) => (typeof v === "string" ? v.slice(0, max) : d);
const int = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.round(v))) : d);

/** 既定の大きさ（列・段）。 */
export const DEFAULT_SIZE: Record<PanelKind, [number, number]> = { number: [3, 2], table: [6, 5], chart: [6, 5], map: [6, 6], text: [4, 2] };

let seq = 0;
/** 新しいパネルの id（ダッシュボードの中で重ならなければよい）。 */
export function panelId(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  let id = "";
  do id = `p${Date.now().toString(36)}${(seq++).toString(36)}`; while (used.has(id));
  return id;
}

/** 名前（共通の条件）として使える文字か。:名前 と同じ決まり（文字で始まり、文字・数字・_）。 */
export const isParamName = (n: string) => /^[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u.test(n);

/** 読み込んだ値 → パネル（読めなければ null）。 */
export function panelOf(v: unknown, i: number, problems: string[] = []): Panel | null {
  if (!isObj(v)) return null;
  const kind = PANEL_KINDS.some(([k]) => k === v.kind) ? (v.kind as PanelKind) : null;
  if (!kind) {
    problems.push(`${i + 1} 番目のパネルの種類が不明`);
    return null;
  }
  // 地図のレイヤーと グラフの決め方は分析ノートの読み方をそのまま使う。
  const entry = parseNote(JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, entries: [{ text: str(v.text) || "x", chart: v.chart, map: v.map }] })).entries[0];
  const [dw, dh] = DEFAULT_SIZE[kind];
  const n = isObj(v.number) ? v.number : null;
  const pick = isObj(v.pick) && typeof v.pick.column === "string" && typeof v.pick.param === "string" && v.pick.column && isParamName(v.pick.param)
    ? { column: v.pick.column, param: v.pick.param } : null;
  const w = int(v.w, dw, 1, COLS);
  const data = str(v.data, "", 200);
  const link = LINK_MODES.some(([k]) => k === v.link) ? (v.link as LinkMode) : defaultLink(kind);
  return {
    id: str(v.id, "", 64) || `p${i + 1}`, kind, title: str(v.title, "", 200),
    x: int(v.x, 0, 0, COLS - w), y: int(v.y, 0, 0, 10_000), w, h: int(v.h, dh, 1, 40),
    lang: v.lang === "sparql" ? "sparql" : "sql", text: str(v.text),
    chart: entry?.chart ?? null, map: entry?.map ?? [],
    number: n ? { value: str(n.value, "", 200), reference: str(n.reference, "", 200), unit: str(n.unit, "", 40) } : null,
    body: str(v.body, "", MAX_BODY), script: str(v.script, "", MAX_SCRIPT), pick,
    data: isDataName(data) ? data : "", link, build: buildOf(v.build),
  };
}

function buildOf(v: unknown): BuildSpec | null {
  if (!isObj(v)) return null;
  const measure = MEASURES.some(([k]) => k === v.measure) ? (v.measure as Measure) : "count";
  const time = TIME_BINS.some(([k]) => k === v.time) ? (v.time as TimeBin) : "";
  return { group: str(v.group, "", 200), time, measure, of: measure === "count" ? "" : str(v.of, "", 200), split: str(v.split, "", 200) };
}

/** 読み込んだ値 → データ（読めなければ null）。 */
export function dataOf(v: unknown): DataDef | null {
  if (!isObj(v) || typeof v.name !== "string" || !isDataName(v.name)) return null;
  return { name: v.name.slice(0, 64), lang: v.lang === "sparql" ? "sparql" : "sql", text: str(v.text), key: str(v.key, "", 200) };
}

/** LAYOUT の値 → 決め方（読めないところは落とし、problems に）。 */
export function parseLayout(v: unknown, problems: string[] = []): Layout {
  if (!isObj(v) || v.format !== DASH_FORMAT) {
    problems.push("ダッシュボードの構成以外（format が mikage-dashboard 以外）");
    return newLayout();
  }
  if (typeof v.version === "number" && v.version > DASH_VERSION) problems.push(`新しい版の構成（version ${v.version}）。このツールを更新`);
  const panels: Panel[] = [];
  const ids = new Set<string>();
  (Array.isArray(v.panels) ? v.panels : []).slice(0, MAX_PANELS).forEach((p, i) => {
    const panel = panelOf(p, i, problems);
    if (!panel) return;
    if (ids.has(panel.id)) panel.id = panelId(ids);
    ids.add(panel.id);
    panels.push(panel);
  });
  const params: Param[] = [];
  for (const p of Array.isArray(v.params) ? v.params : []) {
    if (isObj(p) && typeof p.name === "string" && isParamName(p.name) && !params.some((q) => q.name === p.name)) params.push({ name: p.name, value: str(p.value, "", 1000) });
  }
  const refresh = REFRESH_MINUTES.includes(v.refresh as never) ? (v.refresh as number) : 0;
  const height: HeightMode = v.height === "scroll" ? "scroll" : "fit";
  const data: DataDef[] = [];
  for (const d of Array.isArray(v.data) ? v.data : []) {
    const x = dataOf(d);
    if (x && !data.some((y) => y.name === x.name) && data.length < MAX_DATA) data.push(x);
  }
  const names = new Set(data.map((d) => d.name));
  const links: DataLink[] = [];
  for (const l of Array.isArray(v.links) ? v.links : []) {
    if (!isObj(l)) continue;
    const x = { from: str(l.from, "", 64), fromColumn: str(l.fromColumn, "", 200), to: str(l.to, "", 64), toColumn: str(l.toColumn, "", 200) };
    if (names.has(x.from) && names.has(x.to) && x.from !== x.to && x.fromColumn && x.toColumn) links.push(x);
  }
  for (const p of panels) if (p.data && !names.has(p.data)) problems.push(`パネル「${p.title || p.id}」のデータ「${p.data}」なし`);
  return { format: DASH_FORMAT, version: DASH_VERSION, refresh, height, params, data, links, panels: compact(panels) };
}

// ---- データから作るパネル ---------------------------------------------------------------------------

/** 値の列の名前（「件数」「長さの合計」）。 */
export function measureName(b: BuildSpec): string {
  if (b.measure === "count" || !b.of) return "件数";
  return `${b.of}の${MEASURES.find(([k]) => k === b.measure)![1]}`;
}

/** 集計の SQL（データの名前の表に問う）。項目の列は同じ名前で返す（選んだ値をデータの条件にするため）。 */
export function buildSql(kind: PanelKind, data: string, b: BuildSpec | null): string {
  const t = quoteName(data);
  if (kind === "map" || !b || (kind === "table" && !b.group)) return `SELECT * FROM ${t}`;
  const m = b.measure === "count" || !b.of ? "COUNT(*)" : `${b.measure.toUpperCase()}(${quoteName(b.of)})`;
  const value = `${m} AS ${quoteName(measureName(b))}`;
  if (kind === "number" || !b.group) return `SELECT ${value} FROM ${t}`;
  const g = quoteName(b.group);
  const group = b.time ? `substr(${g}, 1, ${BIN_LEN[b.time]}) AS ${g}` : g;
  const split = kind === "chart" && b.split && b.split !== b.group ? quoteName(b.split) : "";
  const order = b.time ? "1" : `${quoteName(measureName(b))} DESC`;
  return `SELECT ${group}${split ? `, ${split}` : ""}, ${value} FROM ${t} GROUP BY 1${split ? ", 2" : ""} ORDER BY ${order}${split ? ", 2" : ""}`;
}

/** 集計に合うグラフ（日ごとは折れ線、ほかは棒）。 */
export function buildChart(b: BuildSpec, keep: NoteChart | null = null): NoteChart {
  const kind = b.time === "day" ? "line" : keep?.kind === "line" && !b.time ? "bar" : keep?.kind ?? "bar";
  return { ...(keep?.colors ? { colors: keep.colors } : {}), ...(keep?.legend ? { legend: keep.legend } : {}), kind, x: b.group, ys: [measureName(b)], color: kind === "line" ? b.split : "" };
}

// ---- 共通の条件 --------------------------------------------------------------------------------------

/** パネルの問いが聞く :名前（SQL のみ。SPARQL は :名前 を接頭辞に使うので聞かない）。 */
export function panelParams(p: Panel): string[] {
  return p.kind === "text" || p.lang !== "sql" ? [] : parameters(p.text);
}

/** ダッシュボードの共通の条件（パネルの :名前 を出てくる順に。決めた値はそのまま）。 */
export function paramsOf(panels: Panel[], kept: Param[] = []): Param[] {
  const names: string[] = [];
  for (const p of panels) for (const n of [...panelParams(p), ...(p.pick ? [p.pick.param] : [])]) if (!names.includes(n)) names.push(n);
  return names.map((name) => ({ name, value: kept.find((k) => k.name === name)?.value ?? "" }));
}

/** 値が変わった :名前 を使うパネル（実行し直すもの）。 */
export function affected(panels: Panel[], names: string[]): Panel[] {
  const set = new Set(names);
  return panels.filter((p) => panelParams(p).some((n) => set.has(n)));
}

// ---- 格子 -------------------------------------------------------------------------------------------

type Box = Pick<Panel, "x" | "y" | "w" | "h">;
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 置いたパネルと重ならないよう下へずらし、上が空いている間だけ上げる（ほかのパネルを飛び越えては上げない。
 * 縦長のダッシュボードで、下に置いたパネルが上の空きへ飛んでいかないように）。
 */
function settle<T extends Box>(q: T, placed: Box[]): T {
  while (placed.some((o) => overlaps(o, q))) q.y++;
  while (q.y > 0 && !placed.some((o) => overlaps(o, { ...q, y: q.y - 1 }))) q.y--;
  return q;
}

/** 上に詰める（上のパネルから順に、すぐ上が空いている間だけ上げる）。並びは上・左の順に。 */
export function compact<T extends Box>(panels: T[]): T[] {
  const sorted = [...panels].sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: T[] = [];
  for (const p of sorted) {
    const w = Math.min(p.w, COLS);
    placed.push(settle({ ...p, x: Math.min(Math.max(0, p.x), COLS - w), w, y: Math.max(0, p.y) }, placed));
  }
  return placed.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** 空いているところ（いちばん上・左）。 */
export function freeSpot(panels: Box[], w: number, h: number): { x: number; y: number } {
  w = Math.min(COLS, Math.max(1, w));
  for (let y = 0; y < 10_000; y++) for (let x = 0; x + w <= COLS; x++) if (!panels.some((o) => overlaps(o, { x, y, w, h }))) return { x, y };
  return { x: 0, y: 0 };
}

/**
 * パネルを動かす・大きさを変える: 重なったほかのパネルを下へ押し、上に詰める。
 * 動かしたパネルは決めた位置に置く（ほかが上に詰まっても、その段より上には動かさない）。
 */
export function moveTo<T extends Panel>(panels: T[], id: string, box: Box): T[] {
  const me = panels.find((p) => p.id === id);
  if (!me) return panels;
  const w = Math.min(COLS, Math.max(1, Math.round(box.w)));
  const moved = { ...me, w, h: Math.max(1, Math.round(box.h)), x: Math.min(COLS - w, Math.max(0, Math.round(box.x))), y: Math.max(0, Math.round(box.y)) };
  const others = panels.filter((p) => p.id !== id).sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: T[] = [moved];
  // ほかは上から順に、動かしたパネルと重なれば下へずらし、すぐ上が空いていれば上げる
  for (const o of others) placed.push(settle({ ...o }, placed));
  return placed.sort((a, b) => a.y - b.y || a.x - b.x);
}

/** 格子の高さ（段）。 */
export const gridRows = (panels: Box[]) => panels.reduce((m, p) => Math.max(m, p.y + p.h), 0);

/**
 * 1 段の高さ（px）。scroll は決まった高さ。fit は、見えている高さ room に rows 段がちょうど収まる高さ
 * （MIN_ROW_PX より小さくなるときは MIN_ROW_PX にして縦にスクロール）。
 */
export function rowPx(mode: HeightMode, room: number, rows: number): number {
  if (mode !== "fit" || !(room > 0)) return ROW_PX;
  const n = Math.max(1, rows);
  return Math.max(MIN_ROW_PX, Math.floor((room - GAP_PX * (n - 1)) / n));
}

// ---- 分析ノート・結果から ---------------------------------------------------------------------------

/** 結果から思いつくパネルの題（「活動ごとの件数」など。思いつかなければ ""）。 */
export function titleFor(columns: string[], rows: unknown[][], chart?: NoteChart | null): string {
  if (chart?.x) return `${chart.x}ごとの${chart.ys[0] || "件数"}`;
  const first = rows[0] ?? [];
  const isNum = (i: number) => typeof first[i] === "number";
  if (columns.length === 2 && !isNum(0) && isNum(1)) return `${columns[0]}ごとの${columns[1]}`;
  if (columns.length === 1 && rows.length === 1 && isNum(0)) return columns[0];
  return "";
}

/** 分析ノートの項目 → パネル（見せ方が表・グラフ・地図のまま。位置は呼ぶ側で決める）。 */
export function panelFromEntry(e: NoteEntry, id: string): Panel {
  const kind: PanelKind = e.view === "map" ? "map" : e.view === "chart" ? "chart" : "table";
  const [w, h] = DEFAULT_SIZE[kind];
  return { id, kind, title: e.title, x: 0, y: 0, w, h, lang: e.lang, text: e.text, chart: e.chart, map: e.map, number: null, body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null };
}

// ---- アドレス ----------------------------------------------------------------------------------------

/** ページのアドレスの #dashboard/<ID>?名前=値（MIKAGE が共有のリンクから送り直す形）。 */
export function parseHash(hash: string): { id: string; values: Record<string, string> } | null {
  const m = /^#dashboard\/([A-Za-z0-9_-]{1,64})(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  const values: Record<string, string> = {};
  if (m[2]) for (const [k, v] of new URLSearchParams(m[2])) if (isParamName(k)) values[k] = v;
  return { id: m[1], values };
}

/** ページの中のアドレス（このページで開き直すとき）。 */
export function hashOf(id: string, values: Record<string, string> = {}): string {
  const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v !== "")).toString();
  return `#dashboard/${id}${q ? `?${q}` : ""}`;
}

/** 共有のリンク（合言葉なし。どの PC でも、MIKAGE が動いていれば開く）。 */
export function shareUrl(id: string, port: number = DEFAULT_PORT, values: Record<string, string> = {}): string {
  const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v !== "")).toString();
  return `http://127.0.0.1:${port}/dashboard/${encodeURIComponent(id)}${q ? `?${q}` : ""}`;
}

/** 設定ファイルの analysisPort（なければ既定）。 */
export function portOf(config: unknown): number {
  const p = isObj(config) ? config.analysisPort : undefined;
  return typeof p === "number" && Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : DEFAULT_PORT;
}

/** 保存する JSON の値（MIKAGE に送る）。 */
export function layoutValue(l: Layout): Layout {
  return { format: DASH_FORMAT, version: DASH_VERSION, refresh: l.refresh, height: l.height, params: l.params, data: l.data, links: l.links, panels: compact(l.panels) };
}
