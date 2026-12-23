// 増減の要因（設計 https://claude.ai/artifact/WAVwVmzPUk1MY5Vfufnws9 の 1）: 今の期間と前の期間の件数（合計）の差を、列の値ごとの
// 増減に分ける。どの列で分けるかは、内訳の割合がいちばん変わった列を先に。値の中へもう一段ずつ分けていける。決まった計算だけ（生成 AI は使わない）。
// 計算の決まり:
// - 分ける列: 種類が 2〜50 の列と曜日。ID・備考・位置・画像名などは除く（除いた列も選べば分けられる）。同じ分かれ方の列は 1 つに。
// - 内訳の変わり方: 値ごとの割合（前 → 今）の差のうち、偶然の揺れを超えるものを足したもの（0〜100%）。全体が同じ割合で増えたら 0%。
// - 偶然の揺れ: 増減が 2√(前 + 今) より小さい（件数がポアソン分布に従うときのおよそ 95%）。合計は √ の中を値の 2 乗の和に。
// - 曜日の内訳は、曜日ごとの日数（画像のある記録なら撮った画像の枚数）の違いを除いて比べる（撮像の日取りだけで先に来ないように）。
// - 撮像の影響: 画像が増えた分 = 画像の増減 ×（1 枚あたりの前と今の平均）、残りが 1 枚あたりの記録が増えた分（足すと全体の差）。
// DOM なし（単体テストが読む）。データへの問いは run で受け取る（state.ts の DataStore。ますや絞り込みの条件は run の側で効かせる）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { quoteName } from "../sql/text";
import { type Bin, WEEKDAY_NAMES, binCond, binSql, isTimeBin } from "../sql/bins";
import { type CompareHow, addDays, addMonths, compareRange, isCompareHow } from "./compare";
import type { ColumnKind } from "./data";
import { literal } from "./link";
import type { DayRange } from "../sql/narrow";
import { isPeriod, periodRange, periodWhere } from "./period";
import { COLUMN_NAMES, SEP, guessColumn } from "./trees";

export type FactorMeasure = "count" | "sum";

/** 決まっている条件・たどった段（列の値。values が 2 つ以上ならどれか）。 */
export interface FactorFixed {
  column: string;
  values: SqlValue[];
  /** まとめ方（曜日・数の幅など。なしは値そのまま）。 */
  bin?: Bin;
  /** 分類の道筋「船舶 > 貨物船」の頭（大分類）で。 */
  head?: boolean;
  /** 道筋のはじめの何段までで（クロス集計表の分類の段）。 */
  depth?: number;
}

/** 何の増減を見るか（データの名前は別に）。 */
export interface FactorAsk {
  measure: FactorMeasure;
  /** 合計する列（件数は ""）。 */
  of: string;
  /** 日時の列（"" はデータの期間の列）。 */
  time: string;
  where: FactorFixed[];
  /** 今の期間（"" は上の欄の期間、なければ直近 30 日。ほかは期間の値: 「30d」「2026-11-01~2026-11-30」）。 */
  span: string;
  how: CompareHow;
  /** 文に使う名前（「観測記録」）と単位（「件」）、値の換算。 */
  name: string;
  unit: string;
  factor: number;
}
/** 残したパネルの見え方（p.view.opts）。 */
export interface FactorOpts extends FactorAsk {
  /** たどった段。 */
  path: FactorFixed[];
  /** 分ける列（dimId。"" は自動: 内訳がいちばん変わった列）。 */
  column: string;
}

export const DEFAULT_SPAN = "30d";
/** 自動で分ける列の種類の数の上限と、選んだ列の上限。 */
export const MAX_KINDS = 50;
const MAX_CHOSEN = 2000;
/** 種類の数を先に見る行の数。 */
const SAMPLE = 3000;
/** 一度に比べる列の数。 */
const MAX_COLUMNS = 40;
/** 滝グラフに出す値の数（ほかは「ほか n 種類」に）。 */
export const SHOWN = 8;
const MAX_PATH = 8;
const MAX_FIXED = 12;

// ---- 分ける列 --------------------------------------------------------------------------------------

/** 分ける列（列の値・分類の大分類・曜日）。 */
export interface FactorDim {
  column: string;
  bin?: Bin;
  head?: boolean;
}
export const dimId = (d: FactorDim): string => (d.head ? `${d.column}@head` : d.bin ? `${d.column}@${d.bin}` : d.column);
export function dimOf(id: string, columns: string[]): FactorDim | null {
  if (columns.includes(id)) return { column: id };
  const m = /^(.*)@(head|weekday)$/s.exec(id);
  if (!m || !columns.includes(m[1])) return null;
  return m[2] === "head" ? { column: m[1], head: true } : { column: m[1], bin: "weekday" };
}

/** 列 c（SQL の式）を分ける式（空の文字は空の値と同じに）。 */
function dimSql(c: string, d: FactorDim): string {
  if (d.head) return `NULLIF(TRIM(substr(${c}, 1, instr(${c} || ' >', ' >') - 1)), '')`;
  if (typeof d.bin === "string" && d.bin) return binSql(c, d.bin);
  return `NULLIF(${c}, '')`;
}

/** 条件（SQL）。 */
export function fixedCond(f: FactorFixed): string {
  const c = quoteName(f.column);
  const one = (v: SqlValue): string => {
    if (v === null || v === undefined || v === "") return `(${c} IS NULL OR ${c} = '')`;
    if (f.head) return `${dimSql(c, { column: f.column, head: true })} = ${literal(v)}`;
    if (f.depth) return `PATH_HEAD(${c}, ${f.depth}) = ${literal(v)}`;
    if (f.bin) return binCond(f.column, String(v), f.bin) ?? "0";
    return `${c} = ${literal(v)}`;
  };
  return f.values.length === 1 ? one(f.values[0]) : `(${f.values.map(one).join(" OR ") || "0"})`;
}

const ID_NAME = /(^|_)(ID|OID|OBJECTID|GLOBALID|GUID|UUID|KEY|NO|NUM|SEQ)$|[^\x00-\x7f](ID|OBJECTID)$|番号$/i;
const TEXT_NAME = /(^|_)(NOTE|MEMO|REMARKS?|COMMENTS?|DESCRIPTION|DESC|TEXT|BODY|URL|FILE|FILENAME|SHAPE|WKT|GEOM|GEOMETRY|LON|LAT|LONGITUDE|LATITUDE|X|Y)$|備考|メモ|説明|本文|URL|ファイル|形状|緯度|経度/i;
const FILE_PATH = /(^|_)PATH$/i;
const CLASS_PATH = /^(CLASS|KIND)_PATH$|^PATH$/i;
const IMAGE_NAME = /^(IMAGE_NAME|IMG_NAME|SCENE_NAME|画像名)$/i;

/** 自動では分けない列か（ID・備考・位置・画像名・日時。place は地名に読み替えられる ID の列）。 */
export function skipped(column: string, kind: ColumnKind | undefined, place = false): boolean {
  if (place) return false;
  return kind === "date" || ID_NAME.test(column) || TEXT_NAME.test(column) || IMAGE_NAME.test(column) || (FILE_PATH.test(column) && !CLASS_PATH.test(column));
}

/** 地名に読み替えられる列（管理番号・OBJECTID）。 */
export function placeColumn(columns: string[]): { column: string; by: "id" | "oid" } | null {
  const oid = guessColumn(columns, COLUMN_NAMES.areaOid);
  if (oid) return { column: oid, by: "oid" };
  const id = guessColumn(columns, COLUMN_NAMES.areaId);
  return id ? { column: id, by: "id" } : null;
}

// ---- 期間 ------------------------------------------------------------------------------------------

export interface FactorSpans {
  now: DayRange;
  before: DayRange;
}

/** 比べる 2 つの期間（period は上の欄の期間。終わりか始まりがない・比べられないときは null）。 */
export function spansOf(ask: Pick<FactorAsk, "span" | "how">, period: string, now: number = Date.now()): FactorSpans | null {
  const v = ask.span || (period && period !== "all" ? period : DEFAULT_SPAN);
  const range = periodRange(v, now);
  if (!range[0] || !range[1]) return null;
  const before = compareRange(range, ask.how);
  return before ? { now: range, before } : null;
}

/** まとめ方 bin の値（日・週・月・四半期・年）の期間（ほかは null）。 */
export function binSpan(value: string, bin: Bin): DayRange | null {
  let m: RegExpExecArray | null;
  if (bin === "day" || (!bin && value.length === 10)) return /^\d{4}-\d{2}-\d{2}$/.test(value) ? [value, value] : null;
  if (bin === "week") return /^\d{4}-\d{2}-\d{2}$/.test(value) ? [value, addDays(value, 6)] : null;
  if (bin === "month") return /^\d{4}-\d{2}$/.test(value) ? [`${value}-01`, addDays(addMonths(`${value}-01`, 1), -1)] : null;
  if (bin === "quarter" && (m = /^(\d{4})-Q([1-4])$/.exec(value))) {
    const lo = `${m[1]}-${String(Number(m[2]) * 3 - 2).padStart(2, "0")}-01`;
    return [lo, addDays(addMonths(lo, 3), -1)];
  }
  if (bin === "year") return /^\d{4}$/.test(value) ? [`${value}-01-01`, `${value}-12-31`] : null;
  return null;
}

/** 日時のまとまり 1 つを、1 つ前のまとまりと比べる比べ方（途中までの週・月・年は、前の週・月・年の同じところまでと）。 */
export function binHow(bin: Bin, whole: boolean): CompareHow {
  return whole || bin === "day" || bin === "quarter" ? "prev" : bin === "week" ? "week" : bin === "year" ? "year" : "month";
}

const daysOf = ([lo, hi]: DayRange) => Math.round((Date.parse(`${hi}T00:00:00Z`) - Date.parse(`${lo}T00:00:00Z`)) / 86400000) + 1;

/** 期間の中の曜日ごとの日数（月〜日）。 */
export function weekdaysOf(r: DayRange): number[] {
  const n = Math.max(0, daysOf(r));
  const first = (new Date(`${r[0]}T00:00:00Z`).getUTCDay() + 6) % 7;
  return Array.from({ length: 7 }, (_x, i) => Math.floor(n / 7) + ((i - first + 7) % 7 < n % 7 ? 1 : 0));
}

// ---- 計算 ------------------------------------------------------------------------------------------

export type Run = (sql: string) => { columns: string[]; rows: SqlValue[][] };

export interface FactorInput extends FactorSpans {
  /** データの名前（run の表の名前）と、絞る前の表（SQL の名前）。 */
  data: string;
  raw: string;
  columns: string[];
  kinds: Record<string, ColumnKind>;
  /** ID の列（"" はなし）・日時の列。 */
  key: string;
  time: string;
  measure: FactorMeasure;
  of: string;
  /** 決まっている条件とたどった段。 */
  fixed: FactorFixed[];
  /** 選んだ列（"" は自動）。 */
  column: string;
  /** 地名に読み替えられる ID の列（"" はなし。読み替えられないときは分けない）。 */
  place: string;
  /** 今日（まだ来ていない日は、曜日の日数に数えない）。 */
  today: string;
}

/** 値 1 つの増減。 */
export interface FactorValue {
  value: SqlValue;
  before: number;
  now: number;
  diff: number;
  /** 偶然の揺れの範囲。 */
  chance: boolean;
}
export interface FactorColumn {
  dim: FactorDim;
  id: string;
  /** 内訳の変わり方（0〜1。合計がマイナスなどで割合にできないときは null）。 */
  score: number | null;
  /** 増減の大きい順。 */
  values: FactorValue[];
}
export interface ImageSplit {
  /** 記録が 1 件以上ある画像の枚数。 */
  before: number;
  now: number;
  /** 画像が増えた分・1 枚あたりが増えた分。 */
  images: number;
  rate: number;
}
export interface FactorResult {
  before: number;
  now: number;
  diff: number;
  chance: boolean;
  /** 分けた列（内訳の変わり方の大きい順）。 */
  columns: FactorColumn[];
  /** 出す列（選んだ列か、いちばん変わった列。分けられる列がなければ null）。 */
  shown: FactorColumn | null;
  images: ImageSplit | null;
}

const num = (v: SqlValue | undefined): number => (typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : 0);
const q = quoteName;

/** 1 つの列の値ごとの集計。sq は偶然の揺れの元（件数、合計は値の 2 乗の和）。 */
interface Group { value: SqlValue; now: number; before: number; sqNow: number; sqBefore: number; sqDiff: number; rows: number; one: boolean }

const isOver = (diff: number, sq: number) => Math.abs(diff) >= 2 * Math.sqrt(sq) && diff !== 0;

/**
 * 内訳の変わり方（0〜1）と、並べる元の値。前の割合と今の割合の差のうち、列の種類の数だけ見比べても偶然とは言いにくいもの
 * （標準偏差の max(2, √(2 ln 種類)) 倍を超えるもの）を足す。weight: 前の値の重み（曜日の日数の違い）。
 */
export function shiftOfShares(groups: Pick<Group, "now" | "before" | "sqNow" | "sqBefore">[], weight: number[] | null = null): { score: number | null; raw: number } {
  const w = groups.map((g, i) => g.before * (weight?.[i] ?? 1));
  const t0 = w.reduce((s, x) => s + x, 0);
  const t1 = groups.reduce((s, g) => s + g.now, 0);
  if (!(t0 > 0) || !(t1 > 0) || groups.some((g) => g.now < 0 || g.before < 0)) return { score: null, raw: groups.reduce((s, g) => s + Math.abs(g.now - g.before), 0) };
  const v0 = groups.reduce((s, g) => s + g.sqBefore, 0) / (t0 * t0);
  const v1 = groups.reduce((s, g) => s + g.sqNow, 0) / (t1 * t1);
  const z = Math.max(2, Math.sqrt(2 * Math.log(Math.max(1, groups.length))));
  let up = 0, down = 0, raw = 0;
  groups.forEach((g, i) => {
    const d = g.now / t1 - w[i] / t0;
    const p = (g.now + w[i]) / (t1 + t0);
    raw += Math.abs(d) / 2;
    if (Math.abs(d) <= z * Math.sqrt(p * (1 - p) * (v0 + v1))) return;
    if (d > 0) up += d;
    else down -= d;
  });
  return { score: Math.min(1, Math.max(up, down)), raw };
}

/** 曜日（月〜日）ごとの、撮れた量（日数。画像のある記録は画像の枚数）の [前, 今]。 */
function weekdayWeights(run: Run, x: FactorInput, rows: string, images: boolean): [number, number][] {
  if (images) {
    const got = run(`${rows} SELECT ${binSql(`"__t"`, "weekday")}, COUNT(DISTINCT CASE WHEN "__b" THEN "__i" END), COUNT(DISTINCT CASE WHEN "__n" THEN "__i" END) FROM "__r" GROUP BY 1`).rows;
    if (got.some((r) => num(r[1]) || num(r[2]))) {
      const by = new Map(got.map((r) => [String(r[0]), [num(r[1]), num(r[2])] as [number, number]]));
      return [...WEEKDAY_NAMES].map((w) => by.get(w) ?? [0, 0]);
    }
  }
  const end = x.now[1] > x.today && x.today >= x.now[0] ? x.today : x.now[1];
  const [a, b] = [weekdaysOf(x.before), weekdaysOf([x.now[0], end])];
  return a.map((n, i) => [n, b[i]]);
}

/** 曜日の内訳の変わり方: 前の値を撮れた量の比で今に合わせてから比べる（どちらかの期間に撮っていない曜日は比べられないので除く）。 */
function shiftOfWeekdays(list: Group[], amount: [number, number][]): { score: number | null; raw: number } {
  const both = list.flatMap((g) => { const [a, b] = amount[WEEKDAY_NAMES.indexOf(String(g.value))] ?? [0, 0]; return a && b ? [{ g, w: b / a }] : []; });
  return both.length ? shiftOfShares(both.map((x) => x.g), both.map((x) => x.w)) : { score: null, raw: 0 };
}

/** 値がある 1 時点にしか出ない列か（画像名・便名など。前と今の期間で値が入れ替わるのは当たり前なので、自動では分けない）。 */
function momentary(groups: Group[]): boolean {
  const many = groups.filter((g) => g.rows >= 2 && g.value !== null);
  const rows = groups.reduce((s, g) => s + g.rows, 0);
  if (groups.length > 5 && rows < groups.length * 1.5) return true;
  return many.length >= 5 && many.filter((g) => g.one).length >= many.length * 0.8;
}

/** 要因を計算する。 */
export function explain(run: Run, x: FactorInput): FactorResult {
  const inNow = periodWhere(x.time, `${x.now[0]}~${x.now[1]}`);
  const inBefore = periodWhere(x.time, `${x.before[0]}~${x.before[1]}`);
  if (!inNow || !inBefore) throw new Error("日時の列なし");
  const t = q(x.data);
  const both = `((${inNow}) OR (${inBefore}))`;
  const where = [both, ...x.fixed.map(fixedCond)].join(" AND ");
  const value = x.measure === "sum" ? `COALESCE(${q(x.of)}, 0)` : "1";
  const image = guessColumn(x.columns, COLUMN_NAMES.image);

  const chosen = x.column ? dimOf(x.column, x.columns) : null;
  const dims = candidates(run, x, t, where);
  if (chosen && !dims.some((d) => dimId(d) === dimId(chosen))) dims.push(chosen);

  // 行を 1 度だけ読み、列ごとに集計する
  const used = [...new Set(dims.map((d) => d.column))];
  const at = new Map(used.map((c, i) => [c, `"__c${i}"`]));
  const rows = `WITH "__r" AS MATERIALIZED (SELECT (${inNow}) AS "__n", (${inBefore}) AS "__b", ${value} AS "__x", ${q(x.time)} AS "__t"${image ? `, NULLIF(${q(image)}, '') AS "__i"` : ""}${used.map((c) => `, ${q(c)} AS ${at.get(c)}`).join("")} FROM ${t} WHERE ${where})`;
  const sums = `SUM("__n" * "__x"), SUM("__b" * "__x"), SUM("__n" * "__x" * "__x"), SUM("__b" * "__x" * "__x"), SUM(("__n" <> "__b") * "__x" * "__x"), COUNT(*), MIN("__t") = MAX("__t")`;
  const parts = dims.map((d, i) => `SELECT * FROM (SELECT ${i}, ${dimSql(at.get(d.column)!, d)}, ${sums} FROM "__r" GROUP BY 2 LIMIT ${chosen && dimId(d) === dimId(chosen) ? MAX_CHOSEN + 1 : MAX_KINDS + 1})`);
  const got = run(`${rows} SELECT -1 AS k, NULL AS v, ${sums} FROM "__r"${parts.map((p) => ` UNION ALL ${p}`).join("")}`).rows;
  const groups = new Map<number, Group[]>();
  for (const r of got) {
    const g: Group = { value: r[1], now: num(r[2]), before: num(r[3]), sqNow: num(r[4]), sqBefore: num(r[5]), sqDiff: num(r[6]), rows: num(r[7]), one: num(r[8]) === 1 };
    const k = num(r[0]);
    groups.set(k, [...(groups.get(k) ?? []), g]);
  }
  const all = groups.get(-1)![0];
  const weekdays = dims.some((d) => d.bin === "weekday") ? weekdayWeights(run, x, rows, Boolean(image && image !== x.key)) : null;

  const seen = new Set<string>();
  const columns: (FactorColumn & { raw: number })[] = [];
  let picked: (FactorColumn & { raw: number }) | null = null;
  dims.forEach((d, i) => {
    const list = groups.get(i) ?? [];
    const own = chosen !== null && dimId(d) === dimId(chosen);
    if (list.length > MAX_CHOSEN) throw new Error(`「${d.column}」は種類が ${MAX_CHOSEN.toLocaleString("ja-JP")} を超えるため、分けられない`);
    if (!own && (list.length < 2 || list.length > MAX_KINDS || momentary(list))) return;
    // 同じ分かれ方の列（ID と名前など）は、はじめの 1 つだけ
    const sign = list.map((g) => `${g.now}|${g.before}|${g.rows}|${g.sqDiff}`).sort().join("/");
    if (!own && seen.has(sign)) return;
    seen.add(sign);
    const { score, raw } = d.bin === "weekday" && weekdays ? shiftOfWeekdays(list, weekdays) : shiftOfShares(list);
    const values = list.map((g): FactorValue => ({ value: g.value, before: g.before, now: g.now, diff: g.now - g.before, chance: !isOver(g.now - g.before, g.sqDiff) }))
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff) || b.now - a.now);
    const c = { dim: d, id: dimId(d), score, raw, values };
    columns.push(c);
    if (own) picked = c;
  });
  // 片方の期間に記録がないと割合を比べられない: 地名・分類を先に
  const kind = guessColumn(x.columns, COLUMN_NAMES.taxonomy);
  const rank = (d: FactorDim) => (d.column === x.place ? 0 : d.column === kind ? 1 : 2);
  columns.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (a.score === null ? rank(a.dim) - rank(b.dim) : 0) || b.raw - a.raw);
  const diff = all.now - all.before;
  return {
    before: all.before, now: all.now, diff, chance: !isOver(diff, all.sqDiff),
    columns: columns.map(({ raw: _raw, ...c }) => c), shown: picked ?? columns[0] ?? null,
    images: image && image !== x.key ? imageSplit(run, x, rows, both, image, all) : null,
  };
}

/** 自動で分ける列の候補（はじめの行を見て、種類の多すぎる列・文章・JSON・小数を除く）。 */
function candidates(run: Run, x: FactorInput, t: string, where: string): FactorDim[] {
  const names = x.columns.filter((c) => c !== x.key && c !== x.time && c !== x.of && !skipped(c, x.kinds[c], c === x.place));
  const long = daysOf(x.now) >= 7 && daysOf(x.before) >= 7;
  const weekday: FactorDim[] = long ? [{ column: x.time, bin: "weekday" }] : [];
  if (!names.length) return weekday;
  const { rows } = run(`SELECT ${names.map(q).join(", ")} FROM ${t} WHERE ${where} LIMIT ${SAMPLE}`);
  const out: FactorDim[] = [];
  names.forEach((c, i) => {
    const kinds = new Set<SqlValue>();
    let n = 0, chars = 0, json = 0, path = 0, whole = true;
    for (const r of rows) {
      const v = r[i];
      if (v === null || v === undefined || v === "") {
        kinds.add(null);
        continue;
      }
      n++;
      kinds.add(v);
      if (typeof v === "number") {
        if (!Number.isInteger(v)) whole = false;
      } else if (typeof v === "string") {
        chars += v.length;
        if (/^\s*[[{]/.test(v)) json++;
        if (v.includes(SEP)) path++;
      } else if (typeof v !== "bigint") whole = false;
    }
    // 見た行が一部なら、値が 1 つだけ・空だけでも、残りの行に別の値があるかもしれない
    const part = rows.length >= SAMPLE;
    if ((!n && !part) || !whole || json > n / 2 || chars > n * 60) return;
    if (x.kinds[c] === "number" && c !== x.place && kinds.size > 12) return;
    // 分類の道筋（船舶 > 貨物船）は、大分類でも
    if (path && path >= n / 2) out.push({ column: c, head: true });
    if ((kinds.size >= 2 || part) && kinds.size <= MAX_KINDS) out.push({ column: c });
  });
  return [...out.slice(0, MAX_COLUMNS), ...weekday];
}

/**
 * 撮像の影響。条件（分類・ますなど）で画像の中の一部の記録だけを数えているときは、「記録のある画像」が増えたのが撮像のためか
 * 中身のためか分けられないので出さない（数えた画像の、絞る前の記録の 95% 以上を数えているときだけ）。
 */
function imageSplit(run: Run, x: FactorInput, rows: string, both: string, image: string, all: Pick<Group, "now" | "before">): ImageSplit | null {
  const [r] = run(`${rows} SELECT COUNT(DISTINCT CASE WHEN "__b" THEN "__i" END), COUNT(DISTINCT CASE WHEN "__n" THEN "__i" END), COUNT("__i"), COUNT(*),
    (SELECT COUNT(*) FROM ${x.raw} WHERE ${both} AND ${q(image)} IN (SELECT "__i" FROM "__r")) FROM "__r"`).rows;
  const [before, now, withImage, count, whole] = r.map(num);
  if (!before && !now) return null;
  if (withImage < count * 0.95 || withImage < whole * 0.95) return null;
  // 1 枚に 1 件の記録なら、分けても同じ
  if (x.measure === "count" && all.now + all.before <= before + now) return null;
  const r1 = now ? all.now / now : all.before / before;
  const r0 = before ? all.before / before : r1;
  const exact = ((now - before) * (r0 + r1)) / 2;
  // 件数は 1 件に丸める（残りと足して、全体の差のまま）
  const images = x.measure === "count" ? Math.round(exact) : exact;
  return { before, now, images, rate: all.now - all.before - images };
}

// ---- 滝グラフ --------------------------------------------------------------------------------------

export interface BridgeRow {
  kind: "before" | "value" | "rest" | "now";
  /** 値の行。 */
  v?: FactorValue;
  /** 「ほか」にまとめた種類の数。 */
  count?: number;
  before: number;
  now: number;
  /** 棒の始まりと終わり（値の目盛り）。 */
  from: number;
  to: number;
  chance: boolean;
}
export interface Bridge {
  rows: BridgeRow[];
  /** 横軸の範囲（変化が小さいときは途中から）。 */
  lo: number;
  hi: number;
  ticks: number[];
}

/** きりのよい刻み（およそ n 個に）。 */
function step(span: number, n: number): number {
  const raw = span / n;
  const p = 10 ** Math.floor(Math.log10(raw));
  return ([1, 2, 5, 10].find((m) => m * p >= raw * 0.999) ?? 10) * p;
}

/** 前の期間 → 値ごとの増減 → 今の期間。増えたときは増えた値から、減ったときは減った値から。shown より多い値は「ほか」に（0 はすべて出す）。 */
export function bridge(r: Pick<FactorResult, "before" | "now" | "diff">, c: Pick<FactorColumn, "values"> | null, shown = SHOWN): Bridge {
  const values = c?.values ?? [];
  const some = values.filter((v) => v.diff !== 0);
  const cut = shown > 0 && values.length > shown + 1 ? some.slice(0, shown) : values;
  const rest = values.filter((v) => !cut.includes(v));
  const dir = r.diff < 0 ? -1 : 1;
  const list = [...cut].sort((a, b) => (b.diff - a.diff) * dir || b.now - a.now);
  let at = r.before;
  const rows: BridgeRow[] = [{ kind: "before", before: r.before, now: r.before, from: 0, to: r.before, chance: false }];
  const put = (row: Omit<BridgeRow, "from" | "to">) => {
    const to = at + row.now - row.before;
    rows.push({ ...row, from: at, to });
    at = to;
  };
  for (const v of list) put({ kind: "value", v, before: v.before, now: v.now, chance: v.chance });
  if (rest.length) {
    const sum = (k: "before" | "now") => rest.reduce((s, v) => s + v[k], 0);
    put({ kind: "rest", count: rest.length, before: sum("before"), now: sum("now"), chance: rest.every((v) => v.chance) });
  }
  rows.push({ kind: "now", before: r.now, now: r.now, from: 0, to: r.now, chance: false });

  const ends = rows.flatMap((x) => (x.kind === "before" || x.kind === "now" ? [x.to] : [x.from, x.to]));
  const top = Math.max(0, ...ends);
  const low = Math.min(...ends);
  // 全体に比べて変化が小さいときは、横軸を途中から（増減の棒が見えるように）
  const zoom = low > 0 && top > low && top - low < top * 0.25;
  const span = (zoom ? (top - low) * 1.4 : top - Math.min(0, low)) || 1;
  const s = Math.max(step(span, 4), ends.every(Number.isInteger) ? 1 : 0);
  const lo = zoom ? Math.max(0, Math.floor((low - (top - low) * 0.4) / s) * s) : Math.min(0, Math.floor(low / s) * s);
  const hi = Math.max(top, lo + s);
  const ticks: number[] = [];
  for (let i = 0; i < 12 && lo + i * s <= hi * 1.0001; i++) ticks.push(Number((lo + i * s).toPrecision(12)));
  return { rows, lo, hi, ticks };
}

// ---- 文 --------------------------------------------------------------------------------------------

export interface Piece {
  text: string;
  bold?: boolean;
}

/** 言葉にするときの決め方（fmt: 数と単位、value: 値の名前、label: 分けた列の名前）。 */
export interface Words {
  name: string;
  fmt: (v: number) => string;
  value: (v: SqlValue) => string;
  label: string;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

/** 1 行の説明（決まった計算の決まった言い方）。 */
export function sentence(r: FactorResult, w: Words): Piece[] {
  const { before, now, diff, shown } = r;
  if (!before && !now) return [{ text: `${w.name}は、どちらの期間も ${w.fmt(0)}。` }];
  const up = diff > 0;
  const head: Piece[] = diff
    ? [{ text: `${w.name}は ${w.fmt(before)}から ${w.fmt(now)}へ、` }, { text: `${w.fmt(Math.abs(diff))}の${up ? "増加" : "減少"}`, bold: true }, { text: r.chance ? "（偶然の揺れの範囲）。" : "。" }]
    : [{ text: `${w.name}は ${w.fmt(now)}で、` }, { text: "増減なし", bold: true }, { text: "。" }];
  if (!shown) return head;
  const sure = shown.values.filter((v) => !v.chance);
  const same = sure.find((v) => (diff ? v.diff > 0 === up : v.diff > 0));
  const other = sure.find((v) => (diff ? v.diff > 0 !== up : v.diff < 0));
  const most = (v: FactorValue): Piece[] => [{ text: `いちばん${v.diff > 0 ? "増えた" : "減った"}のは` }, { text: w.value(v.value), bold: true }, { text: `（${v.diff > 0 ? "+" : "−"}${w.fmt(Math.abs(v.diff)).trim()}）` }];
  if (!same && !other) return [...head, { text: shown.values.length ? `${w.label}ごとの増減は、どれも偶然の揺れの範囲。` : "" }];
  // 増えた値と減った値が打ち消し合っている・差より大きい値がある: 割合にせず、それぞれの一番を
  const against = shown.values.reduce((s, v) => s + (diff && v.diff > 0 !== up ? Math.abs(v.diff) : 0), 0);
  if (!diff || !same || !before || !now || same.diff / diff > 1 || against > Math.abs(diff) / 2) {
    const [one, two] = same ? [same, other] : [other!, undefined];
    return [...head, ...most(one), ...(two ? [{ text: "、" }, ...most(two)] : []), { text: "。" }];
  }
  const share = same.diff / diff;
  return [
    ...head, { text: `${up ? "増えた" : "減った"}分の ` }, { text: `${pct(share)} は${w.value(same.value)}`, bold: true },
    { text: before < 0 || same.before < 0 ? "。" : same.before === 0 ? `（前の期間では ${w.fmt(0).trim()}）。` : `（前の期間では全体の ${pct(same.before / before)}）。` },
  ];
}

// ---- 残したパネルの見え方 ----------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const valueOf = (v: unknown): v is string | number | null => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

function fixedOf(v: unknown, max: number): FactorFixed[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((f): FactorFixed[] => {
    if (!isObj(f) || !str(f.column) || !Array.isArray(f.values)) return [];
    const values = f.values.filter(valueOf).slice(0, 200);
    if (!values.length) return [];
    const bin: Bin = typeof f.bin === "number" && f.bin > 0 && Number.isFinite(f.bin) ? f.bin : isTimeBin(f.bin) ? f.bin : "";
    return [{ column: str(f.column), values, ...(bin ? { bin } : {}), ...(f.head === true ? { head: true } : {}),
      ...(typeof f.depth === "number" && Number.isInteger(f.depth) && f.depth > 0 && f.depth <= 9 ? { depth: f.depth } : {}) }];
  }).slice(0, max);
}

/** 読み込んだ値（p.view.opts）→ 見え方。 */
export function factorOpts(v: Record<string, unknown>): FactorOpts {
  const of = str(v.of);
  const span = str(v.span, 40);
  return {
    measure: v.measure === "sum" && of ? "sum" : "count", of: v.measure === "sum" ? of : "", time: str(v.time), where: fixedOf(v.where, MAX_FIXED),
    span: span && span !== "all" && isPeriod(span) ? span : "", how: isCompareHow(v.how) ? v.how : "prev",
    name: str(v.name, 80), unit: str(v.unit, 20), factor: typeof v.factor === "number" && Number.isFinite(v.factor) && v.factor !== 0 ? v.factor : 1,
    path: fixedOf(v.path, MAX_PATH), column: str(v.column, 220),
  };
}

/** 見え方 → 保存する形（決めたものだけ）。 */
export function factorOptsOut(o: FactorOpts): Record<string, unknown> {
  const plain = (list: FactorFixed[]) => list.map((f) => ({ ...f, values: f.values.map((x) => (typeof x === "bigint" ? Number(x) : x)) }));
  return {
    ...(o.measure === "sum" ? { measure: "sum", of: o.of } : {}), ...(o.time ? { time: o.time } : {}), ...(o.where.length ? { where: plain(o.where) } : {}),
    ...(o.span ? { span: o.span } : {}), ...(o.how !== "prev" ? { how: o.how } : {}), ...(o.name ? { name: o.name } : {}), ...(o.unit ? { unit: o.unit } : {}),
    ...(o.factor !== 1 ? { factor: o.factor } : {}), ...(o.path.length ? { path: plain(o.path) } : {}), ...(o.column ? { column: o.column } : {}),
  };
}
