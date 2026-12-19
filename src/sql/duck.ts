// 試作（DuckDB を試すだけ。マージしない）: DuckDB（WebAssembly）で engine.ts の Database と同じこと
// （読んだ表を入れ、読み取りの文を 1 つだけ実行）。同期で呼べるように、メインのスレッドで動く blocking 版を使う。
import * as arrow from "apache-arrow";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { AnalysisError, RESULT_LIMIT, plain, type Column, type Result } from "./engine";
import { parameters, quoteName, sqlQuote, tokens } from "./text";
import { stIntersects } from "./geo";

/** 使う DuckDB の口（@duckdb/duckdb-wasm の blocking 版の DuckDBBindings・DuckDBConnection の一部）。 */
export interface DuckConn {
  query(text: string): arrow.Table;
  prepare(text: string): { query(...params: unknown[]): arrow.Table; close(): void };
  createScalarFunction(name: string, returns: arrow.DataType, func: (...args: any[]) => unknown): void;
  insertArrowFromIPCStream(buffer: Uint8Array, options: { name: string; schema?: string; create?: boolean }): void;
  close(): void;
}
export interface DuckLib {
  connect(): DuckConn;
}

let lib: DuckLib | null = null;
let setUp = false;
export function setDuck(d: DuckLib): void {
  lib = d;
  setUp = false;
}
export function duck(): DuckLib {
  if (!lib) throw new AnalysisError("DuckDB の準備中。少し待ってから再実行");
  if (!setUp) {
    // 読み取りの守り（文の種類の点検と二重に）: ファイル・URL を読まない、拡張を読まない、設定を変えさせない
    const c = lib.connect();
    for (const s of ["SET enable_external_access = false", "SET autoinstall_known_extensions = false", "SET autoload_known_extensions = false",
      "SET allow_community_extensions = false", "SET lock_configuration = true"]) c.query(s);
    // 形状の関数（ArcGIS の ST_Geometry と同じ名前。SQLite の版と同じ JS。どの接続からも使える）。MEDIAN・STDDEV は DuckDB にある
    c.createScalarFunction("st_intersects", new arrow.Int32(), (a: unknown, b: unknown) => stIntersects(a as SqlValue, b as SqlValue));
    setUp = true;
  }
  return lib;
}

/** 日時（'YYYY-MM-DD HH:MM:SS' の文字）を DuckDB の TIMESTAMP で持つか（"text" は今の SQLite と同じ文字のまま）。 */
export type DateMode = "text" | "timestamp";
const DATE_TEXT = /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2}(\.\d+)?)?)?$/;

/** DuckDB の誤りを日本語に（engine.ts の sqlMessage に合わせる）。 */
export function duckMessage(error: unknown): string {
  let text = error instanceof Error ? error.message : String(error);
  text = text.split("\n")[0];
  let m: RegExpExecArray | null;
  if ((m = /^Catalog Error: Table with name (.+?) does not exist/.exec(text))) return `該当する表なし: ${m[1]}。左の一覧の名前で入力`;
  if ((m = /^Binder Error: Referenced column "?(.+?)"? not found/.exec(text))) return `該当する列なし: ${m[1]}`;
  return `SQL のエラー: ${text.replace(/^(\w+ Error): /, "$1: ")}`;
}

/** `:名前` を DuckDB の位置の値 `$1`・`$2`…に（names の順。文字列・コメント・引用符の名前の中は変えない）。 */
export function dollarParams(sql: string, names: string[], put: (name: string, n: number) => string = (_x, n) => "$" + n): string {
  const L = "\\p{L}\\p{M}_", W = "\\p{L}\\p{M}\\p{N}_";
  const re = new RegExp(`'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$)|(?<![${W}:]):([${L}][${W}]*)`, "gu");
  return sql.replace(re, (all, name) => (name ? put(name, names.indexOf(name) + 1) : all));
}

/** 値を表の 1 列の Arrow のベクトルに（列の型は SQLite の型から。数でない値がまじる数の列は文字に）。 */
function vectorOf(c: Column, values: unknown[], dates: DateMode): arrow.Vector {
  const vs = values.map(plain);
  const nonNull = vs.filter((v) => v !== null);
  if (c.type !== "TEXT" && nonNull.every((v) => typeof v === "number" || typeof v === "bigint")) {
    if (c.type === "INTEGER" && nonNull.every((v) => typeof v === "bigint" || Number.isSafeInteger(v))) {
      return arrow.vectorFromArray(vs.map((v) => (v === null ? null : BigInt(v as number))), new arrow.Int64());
    }
    return arrow.vectorFromArray(vs.map((v) => (v === null ? null : Number(v))), new arrow.Float64());
  }
  if (dates === "timestamp" && nonNull.length && nonNull.every((v) => typeof v === "string" && DATE_TEXT.test(v))) {
    return arrow.vectorFromArray(vs.map((v) => (v === null ? null : Date.parse((v as string).replace(" ", "T") + (String(v).length === 10 ? "T00:00:00" : "") + "Z"))),
      new arrow.TimestampMillisecond());
  }
  return arrow.vectorFromArray(vs.map((v) => (v === null ? null : v instanceof Uint8Array ? `x'…'` : String(v))), new arrow.Utf8());
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
/** TIMESTAMP（時差なし。ミリ秒を UTC として）を 'YYYY-MM-DD HH:MM:SS' に。 */
function stampText(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

/** 結果の値を SQLite の値の形に（真偽は 1/0、日時は文字、リストなどは JSON の文字）。 */
function valueOf(type: arrow.DataType, v: unknown): SqlValue {
  if (v === null || v === undefined) return null;
  if (arrow.DataType.isBool(type)) return v ? 1 : 0;
  if (arrow.DataType.isTimestamp(type)) return stampText(Number(v));
  if (arrow.DataType.isDate(type)) return stampText(v instanceof Date ? v.getTime() : Number(v)).slice(0, 10);
  if (typeof v === "bigint") return Number.isSafeInteger(Number(v)) ? Number(v) : v.toString();
  if (typeof v === "number" || typeof v === "string") return v;
  if (v instanceof Uint8Array) return v;
  if (typeof (v as { toJSON?: unknown }).toJSON === "function") return JSON.stringify((v as { toJSON(): unknown }).toJSON(), (_k, x) => (typeof x === "bigint" ? Number(x) : x));
  return String(v);
}

let seq = 0;

/** 読んだ表を入れた、DuckDB の中の 1 つのスキーマ（Database ごとに別。閉じると消す）。 */
export class DuckDatabase {
  conn: DuckConn;
  schema: string;
  tables = new Map<string, Column[]>();
  dates: DateMode;

  constructor(dates: DateMode = "text") {
    this.dates = dates;
    this.conn = duck().connect();
    this.schema = `db_${++seq}`;
    this.conn.query(`CREATE SCHEMA ${this.schema}`);
    this.conn.query(`SET search_path = '${this.schema}'`);
  }

  close(): void {
    try {
      this.conn.query(`DROP SCHEMA ${this.schema} CASCADE`);
    } finally {
      this.conn.close();
    }
  }

  /** 表を作って行を入れる（Arrow の IPC で一度に）。入れた行の数。 */
  add(name: string, columns: Column[], rows: Iterable<unknown[]>): number {
    if (!columns.length) throw new AnalysisError(`${name} に列なし`);
    const list = Array.isArray(rows) ? (rows as unknown[][]) : [...rows];
    const vectors: Record<string, arrow.Vector> = {};
    columns.forEach((c, i) => (vectors[c.name] = vectorOf(c, list.map((r) => r[i]), this.dates)));
    this.conn.query(`DROP TABLE IF EXISTS ${this.schema}.${quoteName(name)}`);
    if (list.length) {
      this.conn.insertArrowFromIPCStream(arrow.tableToIPC(new arrow.Table(vectors), "stream"), { name, schema: this.schema, create: true });
    } else {
      const ty = (c: Column) => (c.type === "INTEGER" ? "BIGINT" : c.type === "REAL" ? "DOUBLE" : "VARCHAR");
      this.conn.query(`CREATE TABLE ${this.schema}.${quoteName(name)} (${columns.map((c) => `${quoteName(c.name)} ${ty(c)}`).join(", ")})`);
    }
    this.tables.set(name, [...columns]);
    return list.length;
  }

  /** ダッシュボードの一時ビューなど（試作: 点検なし）。 */
  exec(sql: string): void {
    this.conn.query(sql.replace(/\btemp\./gi, `${this.schema}.`).replace(/CREATE TEMP VIEW/i, "CREATE VIEW"));
  }

  /** 読み取りの文を 1 つ実行する（ほかは断る）。列と行。取り消しはできない（blocking 版）。 */
  run(sql: string, values?: Record<string, unknown>, _cancelled?: () => boolean, limit = RESULT_LIMIT): Result {
    const text = (sql || "").trim().replace(/;+\s*$/, "").trim();
    if (!text) throw new AnalysisError("SQL が空");
    if (!tokens(text)) throw new AnalysisError("SQL のエラー: 引用符が閉じていない");
    const names = parameters(text);
    const missing = names.filter((n) => values?.[n] === undefined || values?.[n] === null);
    if (missing.length) throw new AnalysisError(`値が未入力: ${missing.map((n) => ":" + n).join("、")}`);
    const start = performance.now();
    // :名前 は値の定数に。文全体を query() に渡す: query() は SELECT（WITH・VALUES・FROM …）1 つだけを受け付ける（読み取りの守り）
    const lit = (v: unknown) => { const x = plain(v); return x === null ? "NULL" : typeof x === "number" || typeof x === "bigint" ? String(x) : sqlQuote(String(x)); };
    const duckSql = dollarParams(text, names, (name) => lit(values![name]));
    let table: arrow.Table;
    try {
      table = this.conn.query(`SELECT * FROM query(${sqlQuote(duckSql)})`);
    } catch (e) {
      const m = String((e as Error).message);
      if (/Expected a single SELECT statement/.test(m)) {
        throw new AnalysisError(/;\s*\S/.test(duckSql.replace(/'(?:[^']|'')*'|--[^\n]*/g, "")) ? "一度に実行可能な文は 1 つ" : "読み取り（SELECT）以外の文は実行不可");
      }
      throw new AnalysisError(duckMessage(e));
    }
    const fields = table.schema.fields;
    const cols = fields.map((_f, i) => table.getChildAt(i)!);
    const n = Math.min(table.numRows, limit);
    const rows: SqlValue[][] = new Array(n);
    for (let r = 0; r < n; r++) rows[r] = cols.map((c, i) => valueOf(fields[i].type, c.get(r)));
    return { columns: fields.map((f) => f.name), rows, cut: table.numRows > limit, seconds: (performance.now() - start) / 1000 };
  }
}
