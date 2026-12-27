// ブラウザの中の SQLite（公式の WebAssembly 版）。読んだ表を入れて、読み取りの文だけを実行する。
// MIKAGE の mikage/core/analysis.py の Database と同じ決まり（authorizer で SELECT 以外を断る・値の長さの上限）。
import type { Database as Db, SqlValue, Sqlite3Static } from "@sqlite.org/sqlite-wasm";
import { nameInList, nameKey, nameSimilar, parameters, quoteName } from "./text";
import { categoryName, hasCategory, levelName } from "../core/classification";
import { msOfText, partsOf, valueText } from "../core/zone";
import { addAoi } from "./aoi";
import { inNamedShapes, stDistanceKm, stIntersects, stNear } from "./geo";
import { linkKey, listKeys, pathHead, satSeries } from "./keys";
import { TRACK_MAX_MINUTES, TRACK_MINUTES, epochMs, lineWkt, pointWkt, positionAt, satrecOf, trackBetween } from "../orbit/sat";
import { spanOf } from "../orbit/span";
import { satReach } from "../orbit/reach";
import { cloudCover } from "../orbit/cloud-point";
import { sunElevationOf } from "../orbit/daylight";
import { cloudIcon } from "../icons/sky";

/** 1 つの表から読む行の上限（超えたらエラー。条件で絞る）。 */
export const DEFAULT_TABLE_LIMIT = 100_000;
/** 問いが返す行の上限（それより後は捨て、結果にそう書く）。 */
export const RESULT_LIMIT = 200_000;
/** 1 つの値の長さの上限（randomblob・printf・group_concat …）。 */
export const LENGTH_LIMIT = 100_000_000;

export class AnalysisError extends Error {
  code: number | string;
  detail?: string;
  constructor(message: string, code: number | string = 0, detail?: string) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

export type ColumnType = "INTEGER" | "REAL" | "TEXT";
export interface Column {
  name: string;
  /** SQLite の型（日時は TEXT）。 */
  type: ColumnType;
  /** プラグインでの属性の役割（imageId・kind …）。 */
  role?: string;
  alias?: string;
  /** オブジェクト ID（esriFieldTypeOID）。 */
  oid?: boolean;
  /** 日時の列（Esri の日付・日付のみ・時差つき日時。SQLite には文字「YYYY-MM-DD HH:MM:SS」で入る）。 */
  date?: boolean;
}
export const col = (name: string, type: ColumnType = "TEXT", extra: Partial<Column> = {}): Column => ({ name, type, ...extra });

export interface Result {
  columns: string[];
  rows: SqlValue[][];
  /** RESULT_LIMIT より後を捨てたか。 */
  cut: boolean;
  seconds: number;
}

let lib: Sqlite3Static | null = null;
export function setSqlite(s: Sqlite3Static): void {
  lib = s;
}
export function sqlite(): Sqlite3Static {
  if (!lib) throw new AnalysisError("SQLite の準備中。少し待ってから再実行");
  return lib;
}

/** 読み取りでも呼べない関数（プラグインのセキュリティ点検 2026-11-08 と同じ）。 */
export const DENIED_FUNCTIONS = new Set([
  "fts3_tokenizer", "load_extension", "readfile", "writefile", "edit", "fsdir", "zipfile", "sqlar_compress", "sqlar_uncompress",
  "sqlite_dbpage", "sqlite_dbdata", "sqlite_dbptr", "shell_add_schema", "shell_module_schema", "shell_escape_crnl",
]);

type Authorizer = (action: number, arg1: string | 0, arg2: string | 0) => number;

/** SELECT・READ・FUNCTION・RECURSIVE だけを許す authorizer。 */
export function readingOnly(action: number, _arg1: string | 0, arg2: string | 0): number {
  const c = sqlite().capi;
  const allowed = [c.SQLITE_SELECT, c.SQLITE_READ, c.SQLITE_FUNCTION, c.SQLITE_RECURSIVE];
  if (!allowed.includes(action as never)) return c.SQLITE_DENY;
  if (action === c.SQLITE_FUNCTION && typeof arg2 === "string" && DENIED_FUNCTIONS.has(arg2.toLowerCase())) return c.SQLITE_DENY;
  return c.SQLITE_OK;
}

/** SQLite の誤りを日本語に。 */
export function sqlMessage(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error);
  text = text.replace(/^SQLITE_\w+:\s*(sqlite3 result code \d+:\s*)?/, "");
  if (text.includes("not authorized")) return "読み取り（SELECT）以外の文は実行不可";
  if (text.includes("one statement at a time")) return "一度に実行可能な文は 1 つ";
  if (text.startsWith("no such table:")) return `該当する表なし: ${text.split(":").slice(1).join(":").trim()}（使える表は「SQL・地図」の画面の左の「データ」）`;
  // SQLite は "名前" の列がないと、英語で「文字なら ' で」の続きを付ける
  if (text.startsWith("no such column:")) return `該当する列なし: ${text.split(":").slice(1).join(":").replace(/ - should this be a string literal in single-quotes\?\s*$/, "").trim()}`;
  return `SQL のエラー: ${text}`;
}

/** 値を SQLite に入れる形に（真偽は 0/1、日付は文字、有限でない数は NULL）。 */
export function plain(value: unknown): SqlValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" || typeof value === "bigint") return value;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (value instanceof Uint8Array) return value;
  if (value instanceof Date) return localText(value.getTime());
  return String(value);
}

/**
 * Esri の日時（1970 年からのミリ秒、UTC）を、時刻の表示（日本時間・UTC、core/zone.ts）の文字 'YYYY-MM-DD HH:MM:SS' に
 * （印なし: SQL で比べる値）。
 */
export function localText(ms: unknown): string | null {
  if (ms === null || ms === undefined || typeof ms === "boolean") return null;
  const n = Number(ms);
  if (!Number.isFinite(n)) return String(ms);
  if (Number.isNaN(new Date(n).getTime())) return String(ms);
  return valueText(n);
}

/** 文が 1 つだけか（最後の ; は除いて）。 */
export function oneStatement(text: string): string {
  const t = (text || "").trim().replace(/;+\s*$/, "").trim();
  return t;
}

/** `:名前` の値を oo1 の bind の形（{":名前": 値}）に。 */
export function bindings(sql: string, values: Record<string, unknown> | undefined): Record<string, SqlValue> {
  const out: Record<string, SqlValue> = {};
  for (const n of parameters(sql)) out[`:${n}`] = plain(values?.[n]);
  return out;
}

/** 文の準備（authorizer つき）。ほかの文が続いていれば誤り。 */
export function withAuthorizer<T>(db: Db, auth: Authorizer, run: () => T): T {
  const capi = sqlite().capi;
  capi.sqlite3_set_authorizer(db.pointer as never, (_p: unknown, action: number, a1: string | 0, a2: string | 0) => auth(action, a1, a2), 0 as never);
  try {
    return run();
  } finally {
    capi.sqlite3_set_authorizer(db.pointer as never, 0 as never, 0 as never);
  }
}

/** 文が 2 つ以上なら誤り（oo1 の prepare は 2 つ目を黙って捨てるため、ここで確かめる）。 */
export function checkSingle(db: Db, text: string): void {
  const s = sqlite();
  const w = s.wasm;
  const stack = w.pstack.pointer;
  try {
    const ppStmt = w.pstack.allocPtr();
    const pzTail = w.pstack.allocPtr();
    const sql = w.allocCString(text, false);
    try {
      const rc = s.capi.sqlite3_prepare_v2(db.pointer as never, sql as never, -1, ppStmt as never, pzTail as never);
      const stmt = w.peekPtr(ppStmt);
      if (stmt) s.capi.sqlite3_finalize(stmt as never);
      if (rc !== 0) return; // 誤りは本番の準備で出す
      const tail = w.cstrToJs(w.peekPtr(pzTail) as never) as string;
      if (tail.replace(/--[^\n]*|\/\*[\s\S]*?(\*\/|$)/g, "").trim()) throw new AnalysisError("一度に実行可能な文は 1 つ");
    } finally {
      w.dealloc(sql as never);
    }
  } finally {
    w.pstack.restore(stack);
  }
}

/** 数として読める値（数の文字も。ほかは null）。 */
function numberOf(v: SqlValue): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "bigint") return Number(v);
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

/** 中央値（数の並び。空なら null）。 */
export function medianOf(values: number[]): number | null {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** 標準偏差（標本。2 つ未満なら null）。 */
export function stddevOf(values: number[]): number | null {
  if (values.length < 2) return null;
  const avg = values.reduce((a, v) => a + v, 0) / values.length;
  return Math.sqrt(values.reduce((a, v) => a + (v - avg) ** 2, 0) / (values.length - 1));
}

/** 日時の差の関数の単位（ミリ秒）。 */
export const BETWEEN_UNITS = { days_between: 86_400_000, hours_between: 3_600_000, minutes_between: 60_000 } as const;

/** 文を実行し始めた時刻（NOW()・衛星の位置の「今」を 1 つの文の中でそろえる。実行していないときは 0）。 */
let runAt = 0;
/** 今の時刻（ms。文の中では実行し始めた時刻）。 */
export const nowMs = (): number => runAt || Date.now();
/** f の中の「今」を at（ms）にする（ダッシュボードのページの時刻に連動した問い。null は実際の時刻）。f は待たない処理だけ。 */
export function asOf<T>(at: number | null, f: () => T): T {
  if (at === null) return f();
  const outer = runAt;
  runAt = at;
  try {
    return f();
  } finally {
    runAt = outer;
  }
}

/** 衛星の位置の時刻の引数（日時の文字は時刻の表示の時刻で。数は 1970 年からのミリ秒。なし・NULL は今）。読めなければ null。 */
function satTime(v: SqlValue | undefined): number | null {
  if (v === undefined || v === null) return nowMs();
  if (typeof v === "number" || typeof v === "bigint") return Number(v);
  return typeof v === "string" ? msOfText(v) : null;
}

/** TLE の 2 行と時刻 → 真下の点（読めなければ null）。 */
function satAt(l1: SqlValue, l2: SqlValue, t?: SqlValue) {
  const rec = satrecOf(l1, l2);
  const ms = satTime(t);
  return rec && ms !== null ? positionAt(rec, ms) : null;
}

/**
 * 衛星の位置の関数（衛星カタログの TLE_LINE1・TLE_LINE2 から SGP4 で。最後の引数に日時を入れると、その時点）:
 * SAT_POINT（真下の点の WKT）・SAT_LAT・SAT_LON（度）・SAT_ALT_KM（高度 km）・SAT_TRACK（地上軌跡の線。前の分・後の分か始めと終わりの日時。既定は前後 15 分）・
 * SAT_EPOCH（TLE の元期。時刻の表示の時刻の文字）。
 */
export const SAT_FUNCTIONS: Record<string, { arity: number[]; f: (...a: SqlValue[]) => SqlValue }> = {
  sat_point: { arity: [2, 3], f: (a, b, t) => { const p = satAt(a, b, t); return p ? pointWkt(p) : null; } },
  sat_lat: { arity: [2, 3], f: (a, b, t) => satAt(a, b, t)?.lat ?? null },
  sat_lon: { arity: [2, 3], f: (a, b, t) => satAt(a, b, t)?.lon ?? null },
  sat_alt_km: { arity: [2, 3], f: (a, b, t) => satAt(a, b, t)?.altKm ?? null },
  // SAT_TRACK(TLE1, TLE2[, 時間の引数]): 時間の引数は SAT_REACH と同じ（orbit/span.ts）。日時だけ・なしならその前後 15 分
  sat_track: {
    arity: [2, 3, 4, 5],
    f: (a, b, ...rest) => {
      const rec = satrecOf(a, b);
      const span = rec ? spanOf(rest, nowMs()) : null;
      if (!rec || !span) return null;
      const [start, end] = "at" in span ? [span.at - TRACK_MINUTES * 60_000, span.at + TRACK_MINUTES * 60_000] : [span.start, span.end];
      if (end - start > TRACK_MAX_MINUTES * 60_000) throw new Error(`SAT_TRACK の長さは ${TRACK_MAX_MINUTES / 60} 時間まで`);
      return lineWkt(trackBetween(rec, start, end));
    },
  },
  sat_epoch: { arity: [1], f: (a) => { const ms = epochMs(a); return ms === null ? null : valueText(ms); } },
  // SAT_REACH（衛星名[, 時間の引数]）: 見える範囲（MIKAGE の衛星パスと同じ撮像可能な範囲。orbit/reach.ts）
  sat_reach: { arity: [1, 2, 3, 4], f: (n, ...rest) => satReach(nowMs(), n, ...rest) },
};

/** 日時の値 → ミリ秒（日時の文字のほかは null。数は日時と見なさない）。 */
function timeMs(v: SqlValue): number | null {
  return typeof v === "string" ? msOfText(v) : null;
}

/** 終わり − 始め（unit ミリ秒で。どちらかが日時でなければ null）。DAYS_BETWEEN などの中身。 */
export function between(start: SqlValue, end: SqlValue, unit: number): number | null {
  const a = timeMs(start);
  const b = timeMs(end);
  return a === null || b === null ? null : (b - a) / unit;
}

/** 日時の部分の関数（時刻の表示の時刻で。曜日は月曜 1〜日曜 7）。日時でなければ null。 */
export const PART_FUNCTIONS: Record<string, (ms: number) => number> = {
  year: (ms) => partsOf(ms).year,
  quarter: (ms) => Math.floor((partsOf(ms).month + 2) / 3),
  month: (ms) => partsOf(ms).month,
  day: (ms) => partsOf(ms).day,
  hour: (ms) => partsOf(ms).hour,
  weekday: (ms) => { const p = partsOf(ms); return ((new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7) + 1; },
};
export function datePart(name: keyof typeof PART_FUNCTIONS, v: SqlValue): number | null {
  const ms = timeMs(v);
  return ms === null ? null : PART_FUNCTIONS[name](ms);
}

/**
 * 集計の関数 MEDIAN・STDDEV（Oracle と同じ名前。SQLite にはないので足す。数でない値・NULL は数えない）と、
 * 日時の差の関数 DAYS_BETWEEN・HOURS_BETWEEN・MINUTES_BETWEEN（始め, 終わり）、今の日時 NOW()、日時の部分の関数 YEAR・QUARTER・MONTH・DAY・HOUR・
 * WEEKDAY（月曜 1〜日曜 7）、形の関数 ST_INTERSECTS（WKT どうしが重なれば 1）、名前を比べる形 NAME_KEY（衛星名の
 * WorldView-3 と WORLDVIEW 3 を同じに。ダッシュボードの衛星の条件）、つなぐ列の比べる形 LINK_KEY・LIST_KEYS・SAT_SERIES（sql/keys.ts）。
 */
function addAggregates(db: Db): void {
  const capi = sqlite().capi;
  const bags = new Map<number, number[]>();
  const bag = (ctx: number) => {
    const k = Number(capi.sqlite3_js_aggregate_context(ctx as never, 4));
    let b = bags.get(k);
    if (!b) bags.set(k, (b = []));
    return b;
  };
  const take = (ctx: number) => {
    const k = Number(capi.sqlite3_js_aggregate_context(ctx as never, 0));
    const b = (k && bags.get(k)) || [];
    bags.delete(k);
    return b;
  };
  const step = (ctx: number, v: SqlValue) => {
    const n = numberOf(v);
    if (n !== null) bag(ctx).push(n);
  };
  db.createFunction({ name: "median", arity: 1, deterministic: true, xStep: step, xFinal: (ctx) => medianOf(take(ctx)) });
  db.createFunction({ name: "stddev", arity: 1, deterministic: true, xStep: step, xFinal: (ctx) => stddevOf(take(ctx)) });
  // 日時の差（日時は文字なので、引き算 b - a は年の数どうしの差になる。DAYS_BETWEEN(a, b) は b − a の日数）
  for (const [name, unit] of Object.entries(BETWEEN_UNITS)) {
    db.createFunction({ name, arity: 2, deterministic: true, xFunc: (_ctx, a: SqlValue, b: SqlValue) => between(a, b, unit) });
  }
  // 今の日時（時刻の表示の時刻の「YYYY-MM-DD HH:MM:SS」。DAYS_BETWEEN(撮像日時, NOW()) で今日までの日数）
  db.createFunction({ name: "now", arity: 0, deterministic: false, xFunc: () => valueText(nowMs()) });
  // 日時の部分（月だけ取り出して月ごとに集計 など）
  for (const name of Object.keys(PART_FUNCTIONS)) {
    db.createFunction({ name, arity: 1, deterministic: true, xFunc: (_ctx, v: SqlValue) => datePart(name, v) });
  }
  // 形状（WKT）が重なるか（ArcGIS の ST_Geometry と同じ名前。ダッシュボードの「位置でつなぐ」も）
  db.createFunction({ name: "st_intersects", arity: 2, deterministic: true, xFunc: (_ctx, a: SqlValue, b: SqlValue) => stIntersects(a, b) });
  // 距離（km）と、km 以内か（ダッシュボードの「近くの記録」。経度・緯度を中ほどの緯度で km の平面にして測る）
  db.createFunction({ name: "st_distance_km", arity: 2, deterministic: true, xFunc: (_ctx, a: SqlValue, b: SqlValue) => stDistanceKm(a, b) });
  db.createFunction({ name: "st_near", arity: 3, deterministic: true, xFunc: (_ctx, a: SqlValue, b: SqlValue, km: SqlValue) => stNear(a, b, typeof km === "bigint" ? Number(km) : km) });
  // 機密区分の値（名前か符号）の言い方: LEVEL_NAME(値) は日本語の名前、'en' は英語、'code' は符号（区分の一覧は設定ファイル。一覧にない値はそのまま）
  for (const arity of [1, 2]) {
    db.createFunction({ name: "level_name", arity, deterministic: false, xFunc: (_ctx, v: SqlValue, words: SqlValue = "") => levelName(v, words) });
    // 情報の種類（営業情報・技術情報）も同じに
    db.createFunction({ name: "category_name", arity, deterministic: false, xFunc: (_ctx, v: SqlValue, words: SqlValue = "") => categoryName(v, words) });
  }
  // その情報の種類（名前か符号。いくつかなら、そのすべて）が付いているか: HAS_CATEGORY(SECURITY_CATEGORY, '営業情報')
  db.createFunction({ name: "has_category", arity: 2, deterministic: false, xFunc: (_ctx, v: SqlValue, wanted: SqlValue) => (hasCategory(v, wanted) ? 1 : 0) });
  // 名前を比べる形（NFKC・小文字・文字と数字だけ。NULL は NULL）
  db.createFunction({ name: "name_key", arity: 1, deterministic: true, xFunc: (_ctx, v: SqlValue) => (v === null || v === undefined ? null : nameKey(v)) });
  // 分類の道筋のはじめの n 段（クロス集計表の段。sql/keys.ts）
  db.createFunction({ name: "path_head", arity: 2, deterministic: true, xFunc: (_ctx, v: SqlValue, n: SqlValue) => pathHead(v, Number(n)) });
  // 名前が区切った名前の並び（衛星名の対応表の別名「OX1, OPTX-01」など）のどれかか（1・0。名前を比べる形で）
  db.createFunction({ name: "name_in_list", arity: 2, deterministic: true, xFunc: (_ctx, v: SqlValue, list: SqlValue) => (nameInList(v, list) ? 1 : 0) });
  // 2 つの名前の似方（0〜100。書き方の違いだけなら 100。NULL は NULL）
  db.createFunction({ name: "name_similar", arity: 2, deterministic: true, xFunc: (_ctx, a: SqlValue, b: SqlValue) => (a === null || a === undefined || b === null || b === undefined ? null : nameSimilar(a, b)) });
  // つなぐ列の比べる形（ダッシュボードの連動）: 1 つの値・並びの値（JSON の配列）。比べ方 'sat' は衛星名（別名も同じ衛星）・'name'・''
  // 衛星名の対応表はページが読んだら入れ替わるので、同じ引数でも毎回
  db.createFunction({ name: "link_key", arity: 2, deterministic: false, xFunc: (_ctx, v: SqlValue, mode: SqlValue) => linkKey(v, mode) });
  db.createFunction({ name: "list_keys", arity: 2, deterministic: false, xFunc: (_ctx, v: SqlValue, mode: SqlValue) => listKeys(v, mode) });
  // 衛星のシリーズ（衛星カタログから。撮像依頼の衛星シリーズとつなぐ）
  db.createFunction({ name: "sat_series", arity: 1, deterministic: false, xFunc: (_ctx, v: SqlValue) => satSeries(v) });
  // MIKAGE の基礎情報の地域・イベントの範囲と重なるか（ダッシュボードの地域・イベントの条件。形はページが基礎情報を読んで入れる）
  db.createFunction({ name: "mikage_in_shapes", arity: 2, deterministic: false, xFunc: (_ctx, a: SqlValue, keys: SqlValue) => inNamedShapes(a, keys) });
  // AOI（関心地域の名前・管理番号・リスト・描いた形）に重なるか（sql/aoi.ts）
  addAoi(db);
  // 地点の雲量の予報（CLOUD_COVER(経度, 緯度[, 日時])・CLOUD_COVER(形状[, 日時])。予報はページが読む。orbit/cloud-point.ts）と、
  // 雲量のアイコン（段はダッシュボードの「天気アイコン」。icons/sky.ts）
  for (const arity of [1, 2, 3]) db.createFunction({ name: "cloud_cover", arity, deterministic: false, xFunc: (_ctx, ...args: SqlValue[]) => cloudCover(nowMs(), ...args) });
  db.createFunction({ name: "cloud_icon", arity: 1, deterministic: false, xFunc: (_ctx, v: SqlValue) => cloudIcon(v) });
  // 地点の太陽高度（SUN_ELEVATION(形状[, 日時])・SUN_ELEVATION(経度, 緯度[, 日時])。orbit/daylight.ts）
  for (const arity of [1, 2, 3]) db.createFunction({ name: "sun_elevation", arity, deterministic: false, xFunc: (_ctx, ...args: SqlValue[]) => sunElevationOf(nowMs(), ...args) });
  // 衛星の位置（時刻を入れないものは今の位置なので、同じ引数でも毎回計算する）
  for (const [name, { arity, f }] of Object.entries(SAT_FUNCTIONS)) {
    for (const n of arity) db.createFunction({ name, arity: n, deterministic: name === "sat_epoch", xFunc: (_ctx, ...args: SqlValue[]) => f(...args) });
  }
}

/** 読んだ表を入れた、メモリの中のデータベース。 */
export class Database {
  db: Db;
  tables = new Map<string, Column[]>();

  constructor() {
    const s = sqlite();
    this.db = new s.oo1.DB(":memory:", "c");
    // authorizer と二重に: ほかのデータベースはつながず、大きすぎる値は作らない
    s.capi.sqlite3_limit(this.db.pointer as never, s.capi.SQLITE_LIMIT_ATTACHED, 0);
    s.capi.sqlite3_limit(this.db.pointer as never, s.capi.SQLITE_LIMIT_LENGTH, LENGTH_LIMIT);
    addAggregates(this.db);
  }

  close(): void {
    this.db.close();
  }

  /** 表 `name` を `columns` で作り、`rows` を入れる。入れた行の数。 */
  add(name: string, columns: Column[], rows: Iterable<unknown[]>): number {
    if (!columns.length) throw new AnalysisError(`${name} に列なし`);
    const seen = new Set<string>();
    for (const c of columns) {
      if (seen.has(c.name.toLowerCase())) throw new AnalysisError(`${name} に同じ名前の列が 2 つ（${c.name}）`);
      seen.add(c.name.toLowerCase());
    }
    const spec = columns.map((c) => `${quoteName(c.name)} ${c.type}`).join(", ");
    this.db.exec(`DROP TABLE IF EXISTS ${quoteName(name)}`);
    this.db.exec(`CREATE TABLE ${quoteName(name)} (${spec})`);
    const st = this.db.prepare(`INSERT INTO ${quoteName(name)} VALUES (${columns.map(() => "?").join(", ")})`);
    let n = 0;
    this.db.exec("BEGIN");
    try {
      for (const r of rows) {
        st.bind(columns.map((_c, i) => plain(r[i])));
        st.stepReset();
        n++;
      }
      this.db.exec("COMMIT");
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      st.finalize();
    }
    this.tables.set(name, [...columns]);
    return n;
  }

  /** 読み取りの文を 1 つ実行する（ほかは断る）。列と行。 */
  run(sql: string, values?: Record<string, unknown>, cancelled?: () => boolean, limit = RESULT_LIMIT): Result {
    const text = oneStatement(sql);
    if (!text) throw new AnalysisError("SQL が空");
    const missing = parameters(text).filter((n) => values?.[n] === undefined || values?.[n] === null);
    if (missing.length) throw new AnalysisError(`値が未入力: ${missing.map((n) => ":" + n).join("、")}`);
    const start = performance.now();
    const capi = sqlite().capi;
    const outer = runAt;
    runAt ||= Date.now();
    if (cancelled) capi.sqlite3_progress_handler(this.db.pointer as never, 10_000, () => (cancelled() ? 1 : 0), 0 as never);
    try {
      return withAuthorizer(this.db, readingOnly, () => {
        checkSingle(this.db, text);
        let st;
        try {
          st = this.db.prepare(text);
        } catch (e) {
          throw new AnalysisError(sqlMessage(e));
        }
        try {
          if (!st.columnCount) throw new AnalysisError("結果を返す SELECT 文（または WITH …）で入力");
          if (st.parameterCount) st.bind(bindings(text, values));
          const columns = st.getColumnNames();
          const rows: SqlValue[][] = [];
          while (st.step()) {
            if (rows.length > limit) break;
            rows.push(st.get([]));
          }
          return { columns, rows: rows.slice(0, limit), cut: rows.length > limit, seconds: (performance.now() - start) / 1000 };
        } catch (e) {
          if (e instanceof AnalysisError) throw e;
          if (cancelled?.()) throw new AnalysisError("取消");
          throw new AnalysisError(sqlMessage(e));
        } finally {
          st.finalize();
        }
      });
    } finally {
      runAt = outer;
      if (cancelled) capi.sqlite3_progress_handler(this.db.pointer as never, 0, 0 as never, 0 as never);
    }
  }
}
