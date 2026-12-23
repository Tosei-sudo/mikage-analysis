// クロス集計表（パネルの種類 cross）: 行 × 列のますに集計した値。行は 3 段・列は 2 段・値は 3 つまで。DOM なし（単体テストが読む）。
// 問いは段ごとの GROUP BY を UNION ALL でつないだ 1 つの SQL（crossSql）: 小計・合計は、出したますの値を足さずに集計し直す
// （平均・中央値・種類の数は、足しても出ないため）。答えの 1 行が 1 つのますで、終わりの 2 列「行の段」「列の段」が
// その行の細かさ（行の段 1・列の段 0 = 1 段目の行の合計）。
// 木（行の見出し・列の見出し）と並び・割合・前の期間との差は、答えからページで組み立てる（crossGrid）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cellText } from "../sql/csv";
import { type Bin, type TimeBin, PART_BINS, WEEKDAY_NAMES, binCond, binLabel, binSql, isTimeBin, widthSql } from "../sql/bins";
import { quoteName, sqlQuote } from "../sql/text";
import { type CompareHow, type Shift, isCompareHow, shiftLabel } from "./compare";
import { literal } from "./link";
import { type Measure, MEASURES, measureName, measureSql } from "./model";
import { SEP, kindOf, pathOf } from "./trees";

export interface CrossDim {
  column: string;
  /** 日時のまとめ方（"" はそのまま）。 */
  time: TimeBin;
  /** 数の幅（なしはそのまま。time があれば使わない）。 */
  width?: number;
  /** 分類の道筋（「船舶 > 貨物船」）の、はじめの何段か（なしはそのまま）。 */
  depth?: number;
}
export interface CrossValue {
  measure: Measure;
  /** 値の列（件数のときは ""）。 */
  of: string;
  /** 計算した指標の名前。 */
  metric?: string;
}
/** 見せ方: 値・行の %・列の %・全体の %・前の期間との差。 */
export type CrossShow = "value" | "row" | "col" | "all" | "diff";
/** 並び: 合計の大きい順・名前の順（分類は分類体系の順）。日時・数の幅はいつも時・数の順。 */
export type CrossSort = "total" | "name";
export interface CrossSpec {
  rows: CrossDim[];
  cols: CrossDim[];
  values: CrossValue[];
  /** 小計（上の段の行・列の値）を出す。 */
  subtotal: boolean;
  /** 合計の行・列を出す。 */
  total: boolean;
  /** 数の濃さで色を付ける。 */
  heat: boolean;
  sort: CrossSort;
  show: CrossShow;
  /** 「前の期間との差」で比べる相手。 */
  how: CompareHow;
}

export const MAX_ROW_DIMS = 3;
export const MAX_COL_DIMS = 2;
export const MAX_VALUES = 3;
/** 出す行・列の上限（値が 2 つ以上なら、値の数も掛けた列の数で）。 */
export const MAX_LINES = 5000;
export const MAX_COLS = 100;
/** 分類の道筋の段の上限。 */
export const MAX_DEPTH = 6;
export const CROSS_SORTS: [CrossSort, string][] = [["total", "合計の大きい順"], ["name", "名前の順（分類は分類体系の順）"]];
/** 答えの終わりの 2 列（行・列の段）。 */
const ROW_LEVEL = "行の段";
const COL_LEVEL = "列の段";

export const newCross = (): CrossSpec => ({ rows: [], cols: [], values: [{ measure: "count", of: "" }], subtotal: true, total: true, heat: true, sort: "total", show: "value", how: "prev" });

// ---- 決め方の読み書き ----------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

function dimOf(v: unknown): CrossDim[] {
  if (!isObj(v) || !str(v.column, 200)) return [];
  const time = isTimeBin(v.time) ? v.time : "";
  const width = !time && typeof v.width === "number" && Number.isFinite(v.width) && v.width > 0 ? v.width : 0;
  const depth = !time && !width && typeof v.depth === "number" && Number.isInteger(v.depth) && v.depth >= 1 && v.depth <= MAX_DEPTH ? v.depth : 0;
  return [{ column: str(v.column, 200), time, ...(width ? { width } : {}), ...(depth ? { depth } : {}) }];
}

function valueOf(v: unknown): CrossValue[] {
  if (!isObj(v)) return [];
  const metric = str(v.metric, 64);
  if (metric) return [{ measure: "count", of: "", metric }];
  const measure = MEASURES.some(([k]) => k === v.measure) ? (v.measure as Measure) : "count";
  const of = measure === "count" ? "" : str(v.of, 200);
  return measure !== "count" && !of ? [] : [{ measure, of }];
}

/** 同じものを 2 度入れない（同じ列でも、まとめ方・段が違えば別のもの）。 */
export const sameDim = (a: CrossDim, b: CrossDim) => a.column === b.column && a.time === b.time && (a.width ?? 0) === (b.width ?? 0) && (a.depth ?? 0) === (b.depth ?? 0);
const uniqueDims = (list: CrossDim[], not: CrossDim[] = []) => list.filter((d, i) => !not.some((x) => sameDim(x, d)) && list.findIndex((x) => sameDim(x, d)) === i);

/** 読み込んだ値 → クロス集計表の決め方。 */
export function crossOf(v: unknown): CrossSpec {
  const o = isObj(v) ? v : {};
  const list = (x: unknown) => (Array.isArray(x) ? x : []);
  const rows = uniqueDims(list(o.rows).flatMap(dimOf)).slice(0, MAX_ROW_DIMS);
  const cols = uniqueDims(list(o.cols).flatMap(dimOf), rows).slice(0, MAX_COL_DIMS);
  const values = list(o.values).flatMap(valueOf).filter((x, i, all) => all.findIndex((y) => valueName(y) === valueName(x)) === i).slice(0, MAX_VALUES);
  return {
    rows, cols, values: values.length ? values : [{ measure: "count", of: "" }],
    subtotal: o.subtotal !== false, total: o.total !== false, heat: o.heat !== false, sort: o.sort === "name" ? "name" : "total",
    show: (["row", "col", "all", "diff"] as const).find((k) => k === o.show) ?? "value", how: isCompareHow(o.how) ? o.how : "prev",
  };
}

// ---- 名前と SQL --------------------------------------------------------------------------------------

const binOfDim = (d: CrossDim): Bin => (d.time ? d.time : d.width ? d.width : "");

/** 見出しの名前（「KIND（1 段目）」「観測日時（月ごと）」）。 */
export function dimName(d: CrossDim): string {
  if (d.time) return `${d.column}（${binLabel(d.time)}）`;
  if (d.width) return `${d.column}（幅 ${d.width}）`;
  return d.depth ? `${d.column}（${d.depth} 段目${d.depth > 1 ? "まで" : ""}）` : d.column;
}
export const valueName = (v: CrossValue): string => measureName({ group: "", time: "", split: "", measure: v.measure, of: v.of, ...(v.metric ? { metric: v.metric } : {}) });

/** 足して割合にできる値（件数・合計）。平均・中央値などは割合にしない。 */
export const additive = (v: CrossValue) => !v.metric && (v.measure === "count" || v.measure === "sum");

/** 列の値をまとめる SQL の式（空の文字は NULL と同じ「（空）」に。分類の段は切る前の道筋のまま）。 */
function baseSql(d: CrossDim): string {
  const c = quoteName(d.column);
  return `NULLIF(${d.time ? binSql(c, d.time) : d.width ? widthSql(c, d.width) : c}, '')`;
}
/** まとめた式 e を、分類の段で切る。 */
const headSql = (d: CrossDim, e: string) => (d.depth ? `PATH_HEAD(${e}, ${d.depth})` : e);
const dimSql = (d: CrossDim) => headSql(d, baseSql(d));

/** 組（いちばん細かいまとまり）の値からも計算できる値の、組ごとの途中の値と、まとめ直す式（平均は合計と数から。ほかの値は null）。 */
function partial(v: CrossValue, i: number): { parts: string[]; merge: string } | null {
  if (v.metric) return null;
  const c = quoteName(v.of);
  const [a, b] = [`"値${i}"`, `"数${i}"`];
  switch (v.measure) {
    case "count": return { parts: [`COUNT(*) AS ${a}`], merge: `SUM(${a})` };
    case "sum": return { parts: [`SUM(${c}) AS ${a}`], merge: `SUM(${a})` };
    case "avg": return { parts: [`TOTAL(${c}) AS ${a}`, `COUNT(${c}) AS ${b}`], merge: `SUM(${a}) / NULLIF(SUM(${b}), 0)` };
    case "max": return { parts: [`MAX(${c}) AS ${a}`], merge: `MAX(${a})` };
    case "min": return { parts: [`MIN(${c}) AS ${a}`], merge: `MIN(${a})` };
    default: return null;
  }
}

/** 答えの列の名前（行・列・値・段。同じ名前は「名前_2」に）。 */
export function crossColumns(s: CrossSpec): string[] {
  const out: string[] = [];
  for (const n of [...[...s.rows, ...s.cols].map(dimName), ...s.values.map(valueName), ROW_LEVEL, COL_LEVEL]) {
    let name = n;
    for (let i = 2; out.includes(name); i++) name = `${n}_${i}`;
    out.push(name);
  }
  return out;
}

/** 押した行（ます）を見分ける列: 行・列の値と段。 */
export function crossDims(s: CrossSpec): string[] {
  const names = crossColumns(s);
  return [...names.slice(0, s.rows.length + s.cols.length), ...names.slice(-2)];
}

/**
 * 集計の SQL（行の段 × 列の段ごとの GROUP BY。粗い段を先に: 答えが多すぎて切れても合計は残る）。記録を読むのは 1 回だけ:
 * - 件数・合計・平均・最大・最小だけなら、いちばん細かい組ごとに 1 回まとめ、段ごとの値はその組から（平均は合計 ÷ 数）。
 * - 中央値・標準偏差・種類の数・指標は組の値からは出ないので、見出しを付けた記録から段ごとに。
 */
export function crossSql(data: string, s: CrossSpec): string {
  const t = quoteName(data);
  const names = crossColumns(s).map(quoteName);
  const dims = [...s.rows, ...s.cols];
  const bases = [...new Set(dims.map(baseSql))];
  const base = (d: CrossDim) => `"見出し${bases.indexOf(baseSql(d)) + 1}"`;
  const parts = s.values.map(partial);
  const merged = parts.every((x) => x !== null);
  const [from, head, values] = merged
    ? [`"組"`, `WITH "組" AS MATERIALIZED (SELECT ${[...bases.map((e, i) => `${e} AS "見出し${i + 1}"`), ...parts.flatMap((x) => x!.parts)].join(", ")} FROM ${t} GROUP BY ${bases.map((_e, i) => i + 1).join(", ")})`,
      parts.map((x) => x!.merge)]
    : [`"記録" AS ${t}`, `WITH "記録" AS MATERIALIZED (SELECT ${[...bases.map((e, i) => `${e} AS "見出し${i + 1}"`), ...dims.flatMap((d, i) => (d.depth ? [`${dimSql(d)} AS "段${i + 1}"`] : [])),
      ...(s.values.some((v) => v.metric) ? [`${t}.*`] : [...new Set(s.values.filter((v) => v.of).map((v) => quoteName(v.of)))])].join(", ")} FROM ${t})`,
      s.values.map((v) => (v.metric ? `指標(${JSON.stringify(v.metric)})` : measureSql(v.measure, v.of)))];
  const shown = dims.map((d, i) => (merged || !d.depth ? headSql(d, base(d)) : `"段${i + 1}"`));
  const nr = s.rows.length;
  const levels: [number, number][] = [];
  for (let r = 0; r <= nr; r++) for (let c = 0; c <= s.cols.length; c++) levels.push([r, c]);
  levels.sort((a, b) => a[0] + a[1] - (b[0] + b[1]));
  return `${head}\n${levels.map(([r, c]) => {
    const used = dims.map((_d, i) => (i < nr ? i < r : i - nr < c));
    const cells = [...shown.map((e, i) => (used[i] ? e : "NULL")), ...values, String(r), String(c)].map((e, i) => `${e} AS ${names[i]}`);
    const by = used.flatMap((x, i) => (x ? [i + 1] : []));
    // 記録がなければ合計の行も出さない（「データなし」に）
    return `SELECT ${cells.join(", ")} FROM ${from} ${by.length ? `GROUP BY ${by.join(", ")}` : "HAVING COUNT(*) > 0"}`;
  }).join("\nUNION ALL ")}`;
}

/** 題の見当（「KIND × 地名」）。 */
export function crossTitle(s: CrossSpec): string {
  const names = (ds: CrossDim[]) => [...new Set(ds.map((d) => d.column))].join("・");
  const [r, c] = [names(s.rows), names(s.cols)];
  return r && c ? `${r} × ${c}` : r || c ? `${r || c}ごとの${valueName(s.values[0])}` : "";
}

// ---- 選んだます → データの条件 ---------------------------------------------------------------------------

function dimCond(d: CrossDim, v: SqlValue): string {
  if (v === null || v === undefined) return `${dimSql(d)} IS NULL`;
  const bin = binOfDim(d);
  const cond = bin !== "" && typeof v === "string" ? binCond(d.column, v, bin) : null;
  if (cond) return cond;
  // 分類の段は、その分類と下のすべて
  if (d.depth) return `PATH_HEAD(${quoteName(d.column)}, ${d.depth}) = ${sqlQuote(String(v))}`;
  return `${bin !== "" ? dimSql(d) : quoteName(d.column)} = ${literal(v)}`;
}

/** ますの値の組（crossDims の順）→ 効いている見出しと値（同じ列の分類の段は、いちばん細かいものだけ）。 */
function partsOf(s: CrossSpec, tuple: SqlValue[]): [CrossDim, SqlValue][] {
  const n = s.rows.length + s.cols.length;
  const [r, c] = [Number(tuple[n]), Number(tuple[n + 1])];
  const axis = (dims: CrossDim[], from: number, level: number) => dims.slice(0, level).map((d, i): [CrossDim, SqlValue] => [d, tuple[from + i] ?? null]);
  return [axis(s.rows, 0, r), axis(s.cols, s.rows.length, c)].flatMap((list) =>
    list.filter(([d, v], i) => !(d.depth && v !== null && list.slice(i + 1).some(([e, w]) => e.column === d.column && !e.time && !e.width && w !== null))));
}

/** ますの値の組 → 決まっている項目（列・値・まとめ方・分類の段。増減の要因へ渡す形）。 */
export const crossCells = (s: CrossSpec, tuple: SqlValue[]) => partsOf(s, tuple).map(([d, value]) => ({ column: d.column, value, bin: binOfDim(d), depth: d.depth }));

/** 選んだます → データの条件（ますごとの AND を OR で。全体の合計は "1"）。 */
export function crossWhere(s: CrossSpec, tuples: SqlValue[][]): string {
  if (!tuples.length) return "0";
  const each = tuples.map((t) => partsOf(s, t).map(([d, v]) => dimCond(d, v)));
  if (each.some((x) => !x.length)) return "1";
  return each.map((x) => `(${x.join(" AND ")})`).join(" OR ");
}

const short = (t: string) => (t.length > 24 ? `${t.slice(0, 24)}…` : t);

/** 選択の言葉（「コンテナ船・千葉港」「コンテナ船・千葉港 ほか 2」）。 */
export function crossLabel(s: CrossSpec, tuples: SqlValue[][]): string {
  if (!tuples.length) return "";
  const parts = partsOf(s, tuples[0]).map(([d, v]) => short(d.depth || (typeof v === "string" && v.includes(SEP)) ? pathOf(String(v ?? "")).at(-1) ?? "（空）" : v === null ? "（空）" : cellText(v)));
  const first = parts.length ? parts.join("・") : "すべて";
  return tuples.length > 1 ? `${first} ほか ${(tuples.length - 1).toLocaleString("ja-JP")}` : first;
}

// ---- 木とます ----------------------------------------------------------------------------------------

/** 見出しの 1 つ（id 0 は根 = 合計）。 */
export interface CrossNode {
  id: number;
  /** 折りたたみ・並べ替えを覚える鍵（根からの値）。 */
  key: string;
  /** 段（根が 0）。 */
  level: number;
  value: SqlValue;
  label: string;
  /** ポインターで出す説明（分類の道筋など。見出しの文字と違うときだけ）。 */
  hint: string;
  parent: CrossNode | null;
  kids: CrossNode[];
}

/** 比べる前の期間の答え（日時の見出しは shift だけずらして今の期間に重ねる）。 */
export interface CrossBefore {
  rows: SqlValue[][];
  shift: Shift;
}

export interface CrossGrid {
  spec: CrossSpec;
  rows: SqlValue[][];
  rowRoot: CrossNode;
  colRoot: CrossNode;
  /** ますの行（答えの行の番号。なければ −1）。 */
  at: (row: CrossNode, col: CrossNode) => number;
  /** ますの値（v 番目の値。なければ null）。 */
  value: (row: CrossNode, col: CrossNode, v: number) => number | null;
  /** 前の期間の値。 */
  before: (row: CrossNode, col: CrossNode, v: number) => number | null;
}

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "bigint" ? Number(v) : null);
const plainKey = (v: SqlValue) => (typeof v === "bigint" ? String(v) : typeof v === "string" ? `'${v}` : String(v));

/** その分類そのもの（下の段まで付いていない）の見出し。 */
const NO_BELOW = "（下の分類なし）";

/** 見出しの文字。above: 上の段で出した同じ列の分類の道筋（その続きだけを出す）。 */
function labelFor(d: CrossDim, v: SqlValue, above: string[] | null): string {
  if (v === null || v === undefined) return "（空）";
  if (d.time || d.width || typeof v !== "string") return cellText(v);
  if (above || d.depth) {
    const path = pathOf(v);
    const rest = path.slice(above?.length ?? 0);
    return rest.length ? rest.join(SEP) : NO_BELOW;
  }
  return v;
}

/** 答え → 見出しの木とます。 */
export function crossGrid(spec: CrossSpec, rows: SqlValue[][], before: CrossBefore | null = null): CrossGrid {
  const [nr, nc, nv] = [spec.rows.length, spec.cols.length, spec.values.length];
  let ids = 0;
  const axis = (dims: CrossDim[]) => {
    const root: CrossNode = { id: 0, key: "", level: 0, value: null, label: "合計", hint: "", parent: null, kids: [] };
    const by = new Map<string, CrossNode>([["", root]]);
    const node = (values: SqlValue[]): CrossNode => {
      let at = root;
      values.forEach((v, i) => {
        const key = `${at.key}\u0001${plainKey(v)}`;
        let n = by.get(key);
        if (!n) {
          const d = dims[i];
          const above = dims.slice(0, i).findLastIndex((x) => x.column === d.column && Boolean(x.depth));
          const up = above < 0 ? null : pathOf(String(values[above] ?? ""));
          const label = labelFor(d, v, up);
          const full = v === null ? "" : cellText(v);
          n = { id: ++ids, key, level: i + 1, value: v, label, hint: full !== label ? full : "", parent: at, kids: [] };
          by.set(key, n);
          at.kids.push(n);
        }
        at = n;
      });
      return at;
    };
    return { root, node };
  };
  const row = axis(spec.rows);
  const col = axis(spec.cols);
  const cells = new Map<string, number>();
  const old = new Map<string, number>();
  const put = (list: SqlValue[][], into: Map<string, number>, shift: Shift | null) => list.forEach((x, i) => {
    const [r, c] = [Number(x[nr + nc + nv]), Number(x[nr + nc + nv + 1])];
    const moved = (d: CrossDim, v: SqlValue) => (shift && d.time && !PART_BINS.has(d.time) && typeof v === "string" ? shiftLabel(v, shift) : v ?? null);
    const a = row.node(spec.rows.slice(0, r).map((d, k) => moved(d, x[k])));
    const b = col.node(spec.cols.slice(0, c).map((d, k) => moved(d, x[nr + k])));
    into.set(`${a.id}:${b.id}`, i);
  });
  put(rows, cells, null);
  // 前の期間にだけあるます（なくなったもの）も、見出しに足す
  if (before) put(before.rows, old, before.shift);
  const at = (a: CrossNode, b: CrossNode) => cells.get(`${a.id}:${b.id}`) ?? -1;
  const read = (list: SqlValue[][], i: number | undefined, v: number) => (i === undefined || i < 0 ? null : num(list[i][nr + nc + v]));
  return {
    spec, rows, rowRoot: row.root, colRoot: col.root, at,
    value: (a, b, v) => read(rows, at(a, b), v),
    before: (a, b, v) => (before ? read(before.rows, old.get(`${a.id}:${b.id}`), v) : null),
  };
}

/** ますに出す値（見せ方のとおり。割合は 0〜1、差は今 − 前）。なければ null。 */
export function shownValue(g: CrossGrid, row: CrossNode, col: CrossNode, v: number, show: CrossShow = g.spec.show): number | null {
  const n = g.value(row, col, v);
  const add = additive(g.spec.values[v]);
  if (show === "diff") {
    const b = g.before(row, col, v);
    // 件数・合計は、片方にしかないますを 0 として
    if (n === null && b === null) return null;
    return n === null || b === null ? (add ? (n ?? 0) - (b ?? 0) : null) : n - b;
  }
  if (show === "value" || n === null || !add) return n;
  const whole = show === "row" ? g.value(row, g.colRoot, v) : show === "col" ? g.value(g.rowRoot, col, v) : g.value(g.rowRoot, g.colRoot, v);
  return whole ? n / whole : null;
}

/** 割合で出す値か（平均・中央値などは値のまま）。 */
export const isShare = (s: CrossSpec, v: number, show: CrossShow = s.show) => (show === "row" || show === "col" || show === "all") && additive(s.values[v]);

// ---- 並び ------------------------------------------------------------------------------------------

/** 列の見出しを押した並べ替え（col: 列の見出しの鍵、v: 値の番号）。 */
export interface CrossBy {
  col: string;
  v: number;
  desc: boolean;
}

/** 部分（1 月・曜日…）・数の幅の並べる数。 */
function orderOf(d: CrossDim, v: SqlValue): number | string {
  const t = cellText(v);
  if (d.time === "weekday") return WEEKDAY_NAMES.indexOf(t);
  if (d.width || PART_BINS.has(d.time)) return Number.parseFloat(t);
  return t;
}
const compareValues = (a: number | string, b: number | string) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "ja", { numeric: true }));

/** 分類の道筋を分類体系の順で比べる（段ごと。分類体系にないものは後ろ）。 */
function comparePaths(a: string, b: string, order: Map<string, number>): number {
  const [x, y] = [pathOf(a), pathOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === y[i]) continue;
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const [p, q] = [order.get(kindOf(x.slice(0, i + 1))), order.get(kindOf(y.slice(0, i + 1)))];
    if (p !== undefined && q !== undefined && p !== q) return p - q;
    if ((p === undefined) !== (q === undefined)) return p === undefined ? 1 : -1;
    return x[i].localeCompare(y[i], "ja", { numeric: true });
  }
  return 0;
}

/**
 * 木の枝を並べる（同じ親の中で。空の値はいつも最後）。日時・数の幅は時・数の順、ほかは決めた並びで。
 * order: 分類体系の順（分類 → 番号）。by: 列の見出しを押した並べ替え（行だけ。どの見出しもその列の値で）。
 */
export function sortGrid(g: CrossGrid, order: Map<string, number>, by: CrossBy | null = null): void {
  const { spec } = g;
  const byCol = by ? findNode(g.colRoot, by.col) : null;
  const sortAxis = (root: CrossNode, dims: CrossDim[], total: (n: CrossNode) => number | null, picked: ((n: CrossNode) => number | null) | null, desc: boolean) => {
    const walk = (n: CrossNode) => {
      if (!n.kids.length) return;
      const d = dims[n.level];
      const fixed = Boolean(d.time || d.width);
      const byName = (a: CrossNode, b: CrossNode) => {
        if (fixed || typeof a.value !== "string" || typeof b.value !== "string") return compareValues(typeof a.value === "number" ? a.value : orderOf(d, a.value), typeof b.value === "number" ? b.value : orderOf(d, b.value));
        return order.size && (d.depth || a.value.includes(SEP) || order.has(a.value)) ? comparePaths(a.value, b.value, order) : compareValues(a.value, b.value);
      };
      const byNumber = (of: (x: CrossNode) => number | null, down: boolean) => (a: CrossNode, b: CrossNode) => {
        const [x, y] = [of(a), of(b)];
        if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
        return down ? y - x : x - y;
      };
      const first = picked ? byNumber(picked, desc) : !fixed && spec.sort === "total" ? byNumber(total, true) : null;
      n.kids.sort((a, b) => Number(a.value === null) - Number(b.value === null) || (first?.(a, b) ?? 0) || byName(a, b));
      n.kids.forEach(walk);
    };
    walk(root);
  };
  sortAxis(g.rowRoot, spec.rows, (n) => g.value(n, g.colRoot, 0) ?? g.before(n, g.colRoot, 0), byCol && by ? (n) => shownValue(g, n, byCol, by.v) : null, by?.desc ?? true);
  sortAxis(g.colRoot, spec.cols, (n) => g.value(g.rowRoot, n, 0) ?? g.before(g.rowRoot, n, 0), null, true);
}

export function findNode(root: CrossNode, key: string): CrossNode | null {
  if (root.key === key) return root;
  for (const n of root.kids) if (key === n.key || key.startsWith(`${n.key}\u0001`)) return findNode(n, key);
  return null;
}

// ---- 出す行・列 --------------------------------------------------------------------------------------

/** 出す行: まとまりの見出し（group。小計を出すか、折りたたんだとき値も）・いちばん細かい行（leaf）・合計（total）。 */
export interface CrossLine {
  node: CrossNode;
  kind: "group" | "leaf" | "total";
  /** 値を出す（小計を出さないまとまりの見出しは、開いている間は空）。 */
  values: boolean;
  open: boolean;
}
/** 出す列（値ごと）: いちばん細かい列・小計・合計。 */
export interface CrossCol {
  node: CrossNode;
  kind: "leaf" | "sub" | "total";
  v: number;
}
/** 列の見出しの 1 段（span: 何列分か）。 */
export interface CrossHead {
  text: string;
  hint: string;
  span: number;
  /** 並べ替えに使う列（いちばん下の段だけ）。 */
  col: CrossCol | null;
}

export interface CrossView {
  lines: CrossLine[];
  cols: CrossCol[];
  heads: CrossHead[][];
  /** いちばん細かい行・列の数（上限で省く前）と、省いた数。 */
  leafRows: number;
  leafCols: number;
  cutRows: number;
  cutCols: number;
  /** 列を後ろ（新しいほう）から残したか。 */
  newest: boolean;
}

const leavesOf = (root: CrossNode, depth: number): CrossNode[] => {
  if (!depth) return [];
  const out: CrossNode[] = [];
  const walk = (n: CrossNode) => (n.level === depth ? out.push(n) : n.kids.forEach(walk));
  walk(root);
  return out;
};

/** 並べた木 → 出す行・列と見出し（折りたたんだまとまりの中は出さない）。 */
export function crossView(g: CrossGrid, collapsed: ReadonlySet<string> = new Set()): CrossView {
  const { spec } = g;
  const [nr, nc, nv] = [spec.rows.length, spec.cols.length, spec.values.length];
  // 行
  const lines: CrossLine[] = [];
  const leafRows = leavesOf(g.rowRoot, nr).length;
  let shown = 0;
  const walk = (n: CrossNode) => {
    if (shown >= MAX_LINES) return;
    if (n.level === nr) {
      shown++;
      lines.push({ node: n, kind: "leaf", values: true, open: false });
      return;
    }
    if (single(n)) {
      shown++;
      lines.push({ node: n, kind: "leaf", values: true, open: false });
      return;
    }
    const open = !collapsed.has(n.key);
    lines.push({ node: n, kind: "group", values: spec.subtotal || !open, open });
    if (open) n.kids.forEach(walk);
    else shown++;
  };
  g.rowRoot.kids.forEach(walk);
  if (spec.total || !nr) lines.push({ node: g.rowRoot, kind: "total", values: true, open: false });
  // 列（日時で分けた列が多すぎるときは、新しいほうを残す）
  const all = leavesOf(g.colRoot, nc);
  const room = Math.max(1, Math.floor(MAX_COLS / nv));
  const newest = all.length > room && nc > 0 && Boolean(spec.cols[0].time) && !PART_BINS.has(spec.cols[0].time);
  const leaves = newest ? all.slice(-room) : all.slice(0, room);
  const each = (node: CrossNode, kind: CrossCol["kind"]): CrossCol[] => spec.values.map((_x, v) => ({ node, kind, v }));
  const cols: CrossCol[] = [];
  const groups: { node: CrossNode; from: number }[] = [];
  leaves.forEach((n, i) => {
    if (nc === 2 && leaves[i - 1]?.parent !== n.parent) groups.push({ node: n.parent!, from: cols.length });
    cols.push(...each(n, "leaf"));
    if (nc === 2 && spec.subtotal && leaves[i + 1]?.parent !== n.parent && n.parent!.kids.length > 1) cols.push(...each(n.parent!, "sub"));
  });
  const inner = cols.length;
  if (spec.total || !nc) cols.push(...each(g.colRoot, "total"));
  // 見出し: 1 段目のまとまり → いちばん細かい列 → 値の名前（2 つ以上か、列がないとき）
  const heads: CrossHead[][] = [];
  const names = spec.values.map(valueName);
  const several = nv > 1 || !nc;
  const totals = cols.length - inner;
  if (nc === 2) {
    heads.push([
      ...groups.map((x, i): CrossHead => ({ text: x.node.label, hint: x.node.hint, span: (groups[i + 1]?.from ?? inner) - x.from, col: null })),
      ...(totals ? [{ text: "", hint: "", span: totals, col: null }] : []),
    ]);
  }
  if (nc) {
    const row: CrossHead[] = [];
    for (let i = 0; i < cols.length; i += nv) {
      const c = cols[i];
      row.push({ text: c.kind === "sub" ? "小計" : c.kind === "total" ? "合計" : c.node.label, hint: c.kind === "leaf" ? c.node.hint : "", span: nv, col: several ? null : c });
    }
    heads.push(row);
  }
  if (several) heads.push(cols.map((c) => ({ text: names[c.v], hint: "", span: 1, col: c })));
  return { lines, cols, heads, leafRows, leafCols: all.length, cutRows: Math.max(0, leafRows - countLeaves(lines, nr)), cutCols: all.length - leaves.length, newest };
}

/** 出した行に入っている、いちばん細かい行の数（折りたたんだまとまりは中の数）。 */
function countLeaves(lines: CrossLine[], depth: number): number {
  return lines.reduce((n, l) => n + (l.kind === "leaf" ? 1 : l.kind === "group" && !l.open ? leavesOf(l.node, depth).length : 0), 0);
}

/** 下の段が、上と同じことしか言わない 1 つだけ（「（空）」の下の「（空）」・分類そのもの）: まとまりにせず 1 行で出す。 */
const single = (n: CrossNode): boolean => n.kids.length === 1 && ((n.value === null && n.kids[0].value === null) || n.kids[0].label === NO_BELOW) && (!n.kids[0].kids.length || single(n.kids[0]));

/** 値ごとの、いちばん細かいますの範囲（色の濃さの基準）。足せる値・割合・差は 0 から（差は絶対値）、平均などは最小から。 */
export function heatRange(g: CrossGrid, v: CrossView, show: CrossShow = g.spec.show): ([number, number] | null)[] {
  const out: ([number, number] | null)[] = g.spec.values.map(() => null);
  for (const l of v.lines) {
    if (l.kind !== "leaf") continue;
    for (const c of v.cols) {
      if (c.kind !== "leaf" && g.spec.cols.length) continue;
      const n = shownValue(g, l.node, c.node, c.v, show);
      if (n === null) continue;
      const zero = show === "diff" || additive(g.spec.values[c.v]);
      const x = zero ? Math.abs(n) : n;
      const at = out[c.v];
      out[c.v] = at ? [Math.min(at[0], x), Math.max(at[1], x)] : [zero ? 0 : x, x];
    }
  }
  return out;
}
/** 範囲の中の位置（0〜1）。 */
export const heatAt = (n: number, [lo, hi]: [number, number]) => (hi > lo ? Math.max(0, Math.min(1, (n - lo) / (hi - lo))) : 0);

/** 値ごとの小数の桁（すべて整数なら null。桁がばらばらだと縦に読み比べられないため、大きさで 1〜3 桁にそろえる）。 */
export function crossDigits(s: CrossSpec, rows: SqlValue[][]): (number | null)[] {
  return s.values.map((_v, k) => {
    let [top, whole] = [0, true];
    for (const x of rows) {
      const n = num(x[s.rows.length + s.cols.length + k]);
      if (n === null) continue;
      top = Math.max(top, Math.abs(n));
      if (!Number.isInteger(n)) whole = false;
    }
    return whole ? null : top >= 10 ? 1 : top >= 1 ? 2 : 3;
  });
}

// ---- 表の形で（CSV・データを見る） ------------------------------------------------------------------------

/** 今見えている形の表（行の見出しは段ごとに 1 列。数はそのまま、割合は % の数）。 */
export function crossSheet(g: CrossGrid, view: CrossView, show: CrossShow = g.spec.show): { columns: string[]; rows: SqlValue[][] } {
  const { spec } = g;
  const names = spec.values.map(valueName);
  const pathText = (n: CrossNode): string => (n.level > 1 ? `${pathText(n.parent!)} / ${n.label}` : n.label);
  const mark = (v: number) => (isShare(spec, v, show) ? `（${{ row: "行", col: "列", all: "全体" }[show as "row" | "col" | "all"]}の %）` : show === "diff" ? "（差）" : "");
  const head = (c: CrossCol) => {
    const at = c.kind === "total" ? (spec.cols.length ? "合計" : "") : c.kind === "sub" ? `${pathText(c.node)} / 小計` : pathText(c.node);
    const value = names.length > 1 || !at ? names[c.v] : "";
    return [at, value].filter(Boolean).join(" ") + mark(c.v);
  };
  const columns: string[] = [];
  for (const n of [...spec.rows.map(dimName), ...view.cols.map(head)]) {
    let name = n;
    for (let i = 2; columns.includes(name); i++) name = `${n}_${i}`;
    columns.push(name);
  }
  const labels = (l: CrossLine): SqlValue[] => {
    const out: SqlValue[] = spec.rows.map(() => null);
    for (let n: CrossNode | null = l.node; n && n.level; n = n.parent) out[n.level - 1] = n.label;
    if (l.kind === "leaf") for (let n = l.node; n.level < out.length; n = n.kids[0]) out[n.level] = n.kids[0].label;
    if (l.kind === "total" && out.length) out[0] = "合計";
    else if (l.kind === "group") out[l.node.level] = "小計";
    return out;
  };
  const cell = (l: CrossLine, c: CrossCol): SqlValue => {
    const n = shownValue(g, l.node, c.node, c.v, show);
    return n === null ? null : isShare(spec, c.v, show) ? Math.round(n * 1000) / 10 : n;
  };
  return { columns, rows: view.lines.filter((l) => l.values).map((l) => [...labels(l), ...view.cols.map((c) => cell(l, c))]) };
}
