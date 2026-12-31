// 増減の要因を開く・計算する・パネルとして残す（計算の決まりは factors.ts、画面は views/Factors.tsx）。
// ほかの部品から開くとき（クロス集計表のますなど）:
//   const ask = factorsOfCells(p, { measure, of }, [{ column, value, bin }, …]);   // 列の値。日時の列のまとまり（日・週・月…）は、その期間を 1 つ前と比べる
//   if (ask) openFactors(p, ask);                                                   // null は比べられない（日時の列なし・時ごとのまとまりなど）
import { signal } from "@preact/signals-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { dayText } from "../core/zone";
import { status } from "../core/esri";
import type { Bin } from "../sql/bins";
import { quoteName, referenced } from "../sql/text";
import { guessColumns } from "../ui/sql/words";
import { fmtDigits } from "./values";
import * as sql from "../ui/sql/state";
import { compareName } from "./compare";
import { additive, crossCells, crossDims, valueName } from "./cross";
import { drillBuild, levelAt } from "./drill";
import {
  type FactorAsk, type FactorDim, type FactorFixed, type FactorInput, type FactorOpts, type FactorResult, type FactorSpans, type Words, DEFAULT_SPAN, binHow, binSpan, explain, factorOptsOut,
  fixedCond, placeColumn, spansOf,
} from "./factors";
import * as masters from "./masters";
import { type BuildSpec, type Panel, PART_BINS, binOf, measureName, newGauge } from "./model";
import { OBS_NAMES, presentOf } from "./obs";
import { periodLabel, periodRange, periodWhere } from "./period";
import { COLUMN_NAMES, SEP, guessColumn } from "./trees";
import * as st from "./state";

/** 開いている窓（パネル p の値の要因。null は閉じている）。 */
export const opened = signal<{ p: Panel; opts: FactorOpts } | null>(null);

// ---- 何の増減を見るか --------------------------------------------------------------------------------

export interface FactorCell {
  column: string;
  value: SqlValue;
  /** 項目のまとめ方（日時のまとめ方か数の幅。なしは値そのまま）。 */
  bin?: Bin;
  /** 分類の道筋の、はじめの何段までの値か。 */
  depth?: number;
}
/** 値の決め方と呼び名（name: 「観測記録」、unit: 「件」。なしは「件数」などの見当）。 */
export interface FactorValueOf {
  measure: FactorAsk["measure"];
  of: string;
  name?: string;
  unit?: string;
  factor?: number;
}

const unitOf = (data: string, v: Pick<FactorValueOf, "measure">) => {
  if (v.measure !== "count") return "";
  const key = st.layout.peek().data.find((d) => d.name === data)?.key ?? "";
  return key && key === guessColumn(st.dataColumns(data), COLUMN_NAMES.image) ? "枚" : "件";
};

/** パネル p の、列の値（cells）の件数・合計の増減（cells が空ならパネルの全体）。比べられないときは null。 */
export function factorsOfCells(p: Panel, v: FactorValueOf, cells: FactorCell[]): FactorOpts | null {
  const main = p.data ? st.timeColumnOf(p.data) : "";
  if (!main || st.dataResults.value[p.data]?.state !== "done") return null;
  const kinds = st.dataKinds(p.data);
  const where: FactorFixed[] = [];
  let time = "", how = p.compare ?? "prev";
  let range: [string, string] | null = null;
  for (const c of cells) {
    const bin = c.bin ?? "";
    const part = typeof bin === "string" && PART_BINS.has(bin);
    if (part || (typeof bin === "number" && bin > 0) || (!bin && kinds[c.column] !== "date")) {
      where.push({ column: c.column, values: [c.value], ...(bin ? { bin } : {}), ...(c.depth ? { depth: c.depth } : {}) });
      continue;
    }
    // 日時のまとまり: その期間（日・週・月・四半期・年。時・分は短すぎる）を、1 つ前と
    const got = typeof c.value === "string" ? binSpan(c.value, bin) : null;
    if (!got || (time && time !== c.column)) return null;
    time = c.column;
    const cut = c.column === main ? periodRange(st.period.value) : ["", ""];
    const lo: string = [got[0], cut[0], range?.[0] ?? ""].reduce((a, b) => (b > a ? b : a));
    let hi: string = [got[1], cut[1], range?.[1] ?? ""].reduce((a, b) => (b && b < a ? b : a));
    // 途中までのまとまり（今月など）は、記録のある今日まで
    const today = dayText(Date.now());
    if (hi > today && lo <= today) hi = lastDay(p.data, c.column, today, hi);
    if (hi < lo) return null;
    range = [lo, hi];
    how = binHow(bin, lo === got[0] && hi === got[1]);
  }
  return {
    measure: v.measure, of: v.measure === "sum" ? v.of : "", time: time && time !== main ? time : "", where, span: range ? `${range[0]}~${range[1]}` : "", how,
    name: v.name ?? "", unit: v.unit ?? unitOf(p.data, v), factor: v.factor ?? 1, path: [], column: "",
  };
}

/** 今日より後の記録（予定など）があればその日まで、なければ今日。 */
function lastDay(data: string, column: string, today: string, hi: string): string {
  try {
    const c = `substr(${quoteName(column)}, 1, 10)`;
    const last = st.dataStore().run(`SELECT MAX(${c}) FROM ${quoteName(data)} WHERE ${c} <= '${hi}'`, {}).rows[0]?.[0];
    return typeof last === "string" && last > today ? hi : today;
  } catch {
    return today;
  }
}

/** パネルの値の決め方（件数・合計で、項目と値を選んで作ったパネルだけ。ほかは null）。 */
function valueOfPanel(p: Panel): { v: FactorValueOf; b: BuildSpec; cells: FactorCell[] } | null {
  const b = p.build;
  if (!p.data || !b || b.metric || b.spatial || b.records) return null;
  const one = p.kind === "number" || p.kind === "gauge";
  if (!one && !((p.kind === "chart" || p.kind === "table") && b.group)) return null;
  const count = b.measure === "count" || !b.of;
  if (!count && b.measure !== "sum") return null;
  // ドリルダウンの中: たどった値の中を
  const steps = p.drill ? st.drills.value[p.id] ?? [] : [];
  const cells = steps.map((s, i): FactorCell => { const lv = levelAt(b, p.drill!, i)!; return { column: lv.column, value: s.value, bin: lv.time }; });
  const shown = steps.length ? drillBuild(b, p.drill!, steps) : b;
  const look = p.kind === "number" ? p.number : p.kind === "gauge" ? p.gauge ?? newGauge() : null;
  return {
    b: shown, cells,
    v: {
      measure: count ? "count" : "sum", of: count ? "" : b.of, name: one && p.title.trim() ? p.title.trim() : measureName(b), factor: look?.factor ?? 1,
      ...(look?.unit ? { unit: look.unit } : {}),
    },
  };
}

/** クロス集計表のます（column: 押した値の列。なしは表の全体の、はじめの値）。 */
function factorsOfCross(p: Panel, a: { columns: string[]; rows: SqlValue[][] } | undefined, rows: number[], column: string): FactorOpts | null {
  const s = p.cross;
  if (!s || rows.length > 1) return null;
  const at = a && column ? a.columns.indexOf(column) - s.rows.length - s.cols.length : 0;
  const v = s.values[at];
  if (!v || !additive(v)) return null;
  const row = a && rows.length ? a.rows[rows[0]] : null;
  const cells = row ? crossCells(s, crossDims(s).map((d) => row[a!.columns.indexOf(d)] ?? null)) : [];
  return factorsOfCells({ ...p, compare: s.how }, { measure: v.measure === "sum" ? "sum" : "count", of: v.of, name: valueName(v) }, cells);
}

/** パネルの値（rows: グラフ・表の行。なしはパネルの全体。column: 押した列）の増減の決め方。見られないパネル・値なら null。 */
export function factorsOf(p: Panel, a?: { columns: string[]; rows: SqlValue[][] }, rows: number[] = [], column = ""): FactorOpts | null {
  if (p.kind === "cross") return factorsOfCross(p, a, rows, column);
  const got = valueOfPanel(p);
  if (!got) return null;
  const { b, v } = got;
  const cells = [...got.cells];
  if (a && rows.length && b.group && (p.kind === "chart" || p.kind === "table")) {
    const pick = (column: string) => {
      const i = a.columns.indexOf(column);
      const values = i < 0 ? [] : [...new Set(rows.map((r) => a.rows[r]?.[i] ?? null))];
      return values.length === 1 ? values[0] : undefined;
    };
    // 分けて並べたグラフ: 分けた値も。名前を押したときは分けた値だけ
    const facet = p.kind === "chart" && b.facet ? pick(b.facet) : undefined;
    if (facet !== undefined) cells.push({ column: b.facet!, value: facet });
    if (facet !== undefined && column === b.facet) return factorsOfCells(p, v, cells);
    const group = pick(b.group);
    if (group === undefined) return null;
    cells.push({ column: b.group, value: group, bin: binOf(b) });
    const split = p.kind === "chart" && b.split && b.split !== b.group ? pick(b.split) : undefined;
    if (split !== undefined) cells.push({ column: b.split, value: split });
  }
  return factorsOfCells(p, v, cells);
}

export function openFactors(p: Panel, opts: FactorOpts): void {
  opened.value = { p, opts };
}

// ---- 計算 ------------------------------------------------------------------------------------------

export interface Given {
  input: FactorInput;
  spans: FactorSpans;
  conds: string[];
  /** 同じなら計算し直さない。 */
  key: string;
}

/** 今の期間・ほかのパネルの選択で、計算に渡すもの（計算できないときは理由）。 */
export function givenOf(p: Panel, o: FactorOpts): Given | string {
  const data = p.data;
  const columns = st.dataColumns(data);
  const main = st.timeColumnOf(data);
  const time = o.time || main;
  if (!time || !columns.includes(time)) return o.time ? `データ「${data}」に列「${o.time}」なし` : `データ「${data}」は日時の列がないため、前の期間と比較不可`;
  const missing = [...(o.measure === "sum" ? [o.of] : []), ...o.where.map((w) => w.column), ...o.path.map((w) => w.column)].find((c) => !columns.includes(c));
  if (missing) return `データ「${data}」に列「${missing}」なし`;
  const spans = spansOf(o, st.period.value);
  if (!spans) return "比較するには、開始と終了のある期間を選択";
  let conds: string[];
  try {
    conds = [...st.linkConds(p)(data), ...(time !== main ? st.periodConds(data) : [])];
  } catch (e) {
    return (e as Error).message;
  }
  const place = placeColumn(columns);
  const input: FactorInput = {
    data, raw: st.dataStore().table(data), columns, kinds: st.dataKinds(data), key: st.layout.value.data.find((d) => d.name === data)?.key ?? "", time,
    measure: o.measure, of: o.of, fixed: [...o.where, ...o.path], column: o.column, place: place && placeName(place) ? place.column : "", today: dayText(Date.now()), ...spans,
  };
  return { input, spans, conds, key: JSON.stringify([st.dataStore().version, conds, input], (_k, v) => (typeof v === "bigint" ? String(v) : v)) };
}

export function factorResult(g: Given): FactorResult {
  const store = st.dataStore();
  return explain((text) => store.run(text, {}, (n) => (n === g.input.data ? g.conds : [])), g.input);
}

/** 今見ているもの（たどった段）の、今の期間の元の記録を見る窓を開く。 */
export function showFactorRecords(g: Given, title: string): void {
  try {
    const conds = [...g.conds, periodWhere(g.input.time, `${g.spans.now[0]}~${g.spans.now[1]}`), ...g.input.fixed.map(fixedCond)];
    const t = st.dataStore().run(`SELECT * FROM ${quoteName(g.input.data)}`, {}, (n) => (n === g.input.data ? conds : []));
    st.records.value = { title: `${title} の元の記録`, note: `データ「${g.input.data}」の ${t.rows.length.toLocaleString("ja-JP")} 件（現在の期間 ${rangeText(g.spans.now)}）`, answer: { ...t, at: Date.now() }, data: g.input.data };
  } catch (e) {
    status(`元の記録の読み込みに失敗: ${(e as Error).message}`, "bad", true);
  }
}

/** パネルとして残す（見ていた列・たどった段のまま）。 */
export async function keepFactors(p: Panel, o: FactorOpts, title: string): Promise<void> {
  if (!st.canEdit.peek()) return;
  if (!st.editing.peek()) await st.startEdit();
  if (!st.editing.peek()) return;
  const made: Panel = { ...st.blankPanel("view"), title, data: p.data, build: null, link: p.link === "none" ? "none" : "filter", w: 8, h: 8, view: { part: "factors", opts: factorOptsOut(o) } };
  st.putPanel(made);
  status(`「${title}」を追加`);
}

// ---- 言葉 ------------------------------------------------------------------------------------------

/** 列の名前（MIKAGE の表の列は「種別」「衛星名」などの名前で。問いで付けた名前はそのまま）。 */
function columnNames(data: string): Map<string, string> {
  const out = new Map<string, string>();
  const d = st.layout.value.data.find((x) => x.name === data);
  if (!d) return out;
  const tables = sql.tables.value;
  for (const name of referenced(d.text, tables.map((t) => t.name))) {
    const t = tables.find((x) => x.name === name)!;
    for (const c of [...guessColumns({ ...t, columns: [] }), ...t.columns]) if (c.alias && !out.has(c.name)) out.set(c.name, c.alias);
  }
  return out;
}

/** 地名に読み替える（地名の表をまだ読んでいなければ null）。 */
function placeName(place: { by: "id" | "oid" }): Map<string, string> | null {
  const book = masters.areas.value;
  if (!book) return null;
  const out = new Map<string, string>();
  for (const a of book.areas) {
    const k = place.by === "oid" ? (a.oid === null ? "" : String(a.oid)) : a.id.toUpperCase();
    if (k && a.name) out.set(k, a.name);
  }
  return out.size ? out : null;
}

/** 地名の表が要るのにまだ読んでいなければ読む（読んでいる間は true）。 */
export function waitsPlaces(data: string): boolean {
  if (!placeColumn(st.dataColumns(data))) return false;
  const s = masters.info.value.area.state;
  return s === "idle" || s === "running";
}
export function loadPlaces(data: string): void {
  if (placeColumn(st.dataColumns(data)) && masters.info.peek().area.state === "idle") void masters.load(["area"]);
}

export interface Names {
  column: (d: FactorDim) => string;
  /** 値の名前（分類は末尾の段だけ。full はすべて）。 */
  value: (d: FactorDim, v: SqlValue, full?: boolean) => string;
}

export function namesOf(data: string): Names {
  const names = columnNames(data);
  const columns = st.dataColumns(data);
  const place = placeColumn(columns);
  const places = place ? placeName(place) : null;
  const present = columns.find((c) => OBS_NAMES.present.some((n) => n.toUpperCase() === c.toUpperCase()));
  const kind = guessColumn(columns, COLUMN_NAMES.taxonomy);
  const plain = (c: string) => (places && c === place!.column ? "地名" : names.get(c) ?? c);
  return {
    column: (d) => (d.head ? (d.column === kind ? "大分類" : `${plain(d.column)}の大分類`) : d.bin === "weekday" ? (d.column === st.timeColumnOf(data) ? "曜日" : `${plain(d.column)}の曜日`) : plain(d.column)),
    value: (d, v, full = false) => {
      if (v === null || v === undefined || v === "") return "（空）";
      if (d.bin === "weekday") return `${v}曜`;
      if (places && d.column === place!.column) return places.get(String(v).toUpperCase()) ?? `${v}`;
      if (d.column === present && presentOf(v) !== null) return presentOf(v) ? "在" : "不在";
      const t = String(v);
      return !full && !d.head && t.includes(SEP) ? t.slice(t.lastIndexOf(SEP) + SEP.length) : t;
    },
  };
}

const TODAY_YEAR = () => dayText(Date.now()).slice(0, 4);
/** 期間の日付（「11/24〜12/23」。年が違えば年から）。 */
export function rangeText([lo, hi]: readonly [string, string]): string {
  const short = lo.slice(0, 4) === hi.slice(0, 4) && lo.slice(0, 4) === TODAY_YEAR();
  const one = (d: string) => `${short ? "" : `${d.slice(0, 4)}/`}${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  return lo === hi ? one(lo) : `${one(lo)}〜${one(hi)}`;
}

/** 比べる期間の言葉（「直近 30 日（11/24〜12/23）と、前の期間（10/25〜11/23）」）。 */
export function spanText(o: Pick<FactorAsk, "span" | "how">, s: FactorSpans): string {
  const upper = st.period.value;
  const v = o.span || (upper && upper !== "all" ? upper : DEFAULT_SPAN);
  const now = v.includes("~") ? rangeText(s.now) : `${periodLabel(v)}（${rangeText(s.now)}）`;
  return `${now}と、${compareName(o.how)}（${rangeText(s.before)}）`;
}

/** 見ているものの名前（「千葉港の観測記録」）。 */
export function subject(o: Pick<FactorOpts, "where" | "path" | "name" | "measure" | "of">, names: Names): string {
  const of = [...o.where, ...o.path].map((f) => f.values.map((v) => names.value(f, v)).join("・"));
  const name = o.name || (o.measure === "sum" ? `${names.column({ column: o.of })}の合計` : "件数");
  return of.length ? `${of.join("・")}の${name}` : name;
}

/** 数と単位（「221 件」）。 */
export const amount = (o: Pick<FactorOpts, "unit" | "factor">) => (v: number, unit = true): string => {
  const n = v * o.factor;
  // 計算の端数（1 枚あたりの分など）は、大きさに合わせて丸める
  const digits = Number.isInteger(n) ? 0 : Math.abs(n) >= 100 ? 0 : 1;
  return `${fmtDigits(n, digits)}${unit && o.unit ? ` ${o.unit}` : unit ? " " : ""}`;
};

export function wordsOf(o: FactorOpts, r: FactorResult, names: Names): Words {
  const d = r.shown?.dim ?? { column: "" };
  return { name: subject(o, names), fmt: amount(o), value: (v) => names.value(d, v), label: r.shown ? names.column(d) : "" };
}

/** 今の期間がまだ終わっていないとき・2 つの期間が重なるときの注意（なければ ""）。 */
export function spanNote(s: FactorSpans): string {
  const today = dayText(Date.now());
  if (s.now[0] <= today && today < s.now[1]) return `現在の期間は途中まで（${rangeText([s.now[0], today])}）、前の期間は最後まで（${rangeText(s.before)}）の比較`;
  if (s.before[1] >= s.now[0]) return "2 つの期間に重なりあり（重なる日の記録は両方に含まれる）";
  return "";
}
