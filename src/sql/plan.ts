// 読み込みの計画（MIKAGE の mikage/core/analysis_plan.py と決まりは同じ）。
// SQL はブラウザの SQLite で実行し、サーバー（ArcSDE・Oracle）には、SQL が捨てる行と列を読まないように頼むだけ。
// サーバーは SQL が要るより多く返すことはあっても、少なく返すことはない（送れないものは送らない。断られたら読み込み条件だけで読む）。
//
// 1. 列: SQL が読む列（空の表で SQLite にコンパイルさせて聞く: readColumns）と OBJECTID だけ。WITH の SELECT * のように、書いてあっても
//    外で使わない列は、読まずに NULL で入れておく
// 2. 条件: WHERE と各 JOIN の ON を、外側の AND で分けたもの。1 つの表の列だけの部分を、SQLite が残す行をサーバーも必ず残すときに
//    その表の WHERE に送る（数の比較・IN・BETWEEN、IS [NOT] NULL、文字の = / IN / LIKE（NOT の中でない。英字は UPPER(F) LIKE）、
//    日付と 'YYYY-MM-DD…'（両側に 1 日ずつ広げる: PC の文字は現地時刻、サーバーは時点））。LEFT JOIN の右の表には、行がないとき
//    （すべて NULL）に真にならない部分と、その ON の部分だけ。値だけの部分は先に計算して外す（(:種類 = '' OR KIND = :種類) は、種類を
//    選んだときは KIND = '…'、選ばないときは条件なし）。日付の列の頭（substr(F, 1, 10)・date(F)）も日付として、NOW()・date('now', …) は
//    計算した日で送る。WITH・副問い合わせ・UNION の中と外の条件も、もとの表まで届ける（tree.ts）。同じ表を何度も使うなら、使い方ごとの条件を OR で
// 3. 結合キー: 件数の少ない表から読み、結合する表は前に読んだ表のキーの値だけ（KEY IN (…) を CHUNK 個ずつ、数で多ければ範囲）。
//    F IN (SELECT G …)・EXISTS (SELECT … WHERE G = F) も同じ。結合キーで絞るのは、SQL で 1 回だけ使う表
// 4. 答えは数分覚えておく（cache.ts）
// 直すときは MIKAGE の core/analysis_condition.py・analysis_tree.py・analysis_plan.py も同じに（あちらに NOW() の関数はない）
import * as cache from "./cache";
import { NUMBER, type Node, columnsOf, simplify, treeSql } from "./condition";
import { AnalysisError, Column, Database, RESULT_LIMIT, type Result, checkSingle, plain, sqlMessage, sqlite, withAuthorizer, readingOnly } from "./engine";
import { CHUNK, Client, EsriFailure, LayerInfo, Table, esriColumns, ownCondition, readEsri, shapeColumn } from "./esri-read";
import { SHAPE, asciiUpper, fold, is, quoteName, sqlQuote, tokens } from "./text";
import { type Kept, type Key, type Part, type Plan, planOf } from "./tree";
import { workTable } from "../work/store";

export { type Kept, type Key, type Outputs, type Part, type Plan, WHY_NULL, WHY_ON, WHY_PARSE, WHY_TWO, WHY_WHICH, conditioned, mentions, outputsOf, planOf } from "./tree";

/** 件数の分からない表に、IN で聞いてよい回数。 */
export const UNKNOWN_CHUNKS = 10;
/** レイヤーが言わないときの 1 ページの行数。 */
export const PAGE = 2000;

const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const ROWID = new Set(["rowid", "oid", "_rowid_"]);
const NUMERIC_TYPES = new Set(["esrifieldtypeoid", "esrifieldtypesmallinteger", "esrifieldtypeinteger", "esrifieldtypebiginteger",
  "esrifieldtypesingle", "esrifieldtypedouble"]);

export const WHY_TWICE = "SQL に同じ表が 2 回以上あり、条件のない（送れない）使い方がある";
export const WHY_STRAY = "SQL の読み解けない所でも、この表を使う";
export const WHY_ROWID = "rowid を読む（行を減らすと値が変わる）";
export const WHY_REFUSED = "サーバーが受け付けない";
export const WHY_ALWAYS = "指定なし（すべての行で真）";

// ---- SQL が読む列 ------------------------------------------------------------------------------

/**
 * SQL が各表（fold した名前）から読む列（fold）。空の表で SQLite にコンパイルさせて聞く。そうできない SQL（EXPLAIN …、USING・
 * NATURAL JOIN: authorizer に比べる列が知らされない）は null。SQL の誤りは、何も読む前に AnalysisError。
 */
export function usedColumns(sql: string, schemas: Map<string, Column[]>, values: Record<string, unknown> = {}): Map<string, Set<string>> | null {
  void values;
  const text = (sql || "").trim().replace(/;+\s*$/, "").trim();
  const toks = tokens(text);
  if (!text || !toks || !toks.length || toks[0][1].toUpperCase() === "EXPLAIN") return null;
  if (toks.some((t) => is(t, "kw", "USING") || is(t, "kw", "NATURAL"))) return null;
  const s = sqlite();
  const db = new s.oo1.DB(":memory:", "c");
  try {
    for (const [name, columns] of schemas) {
      if (!columns.length) return null;
      try {
        db.exec(`CREATE TABLE ${quoteName(name)} (${columns.map((c) => `${quoteName(c.name)} ${c.type}`).join(", ")})`);
      } catch {
        return null;
      }
    }
    const found = new Map<string, Set<string>>([...schemas.keys()].map((n) => [fold(n), new Set<string>()]));
    const READ = s.capi.SQLITE_READ;
    const auth = (action: number, a1: string | 0, a2: string | 0) => {
      if (action === READ && typeof a1 === "string" && typeof a2 === "string" && a2) {
        const k = fold(a1);
        if (!found.has(k)) found.set(k, new Set());
        found.get(k)!.add(fold(a2));
      }
      return readingOnly(action, a1, a2);
    };
    const explain = "EXPLAIN " + text;
    withAuthorizer(db, auth, () => {
      checkSingle(db, explain);
      let st;
      try {
        st = db.prepare(explain);
      } catch (e) {
        throw new AnalysisError(sqlMessage(e));
      }
      st.finalize();
    });
    return found;
  } finally {
    db.close();
  }
}

/**
 * SQL が値を本当に読む列（表の名前 → 列。どちらも fold）。空の表で SQLite が作る手順（EXPLAIN）の、表から列を取り出す命令から。
 * WITH の SELECT * のように、書いてあっても外で使わない列は入らない。手順が分からなければ null。
 */
export function readColumns(sql: string, schemas: Map<string, Column[]>): Map<string, Set<string>> | null {
  const text = (sql || "").trim().replace(/;+\s*$/, "").trim();
  const toks = tokens(text);
  if (!toks?.length || toks[0][1].toUpperCase() === "EXPLAIN") return null;
  // 実行するときと同じ作り（関数・表の列と型）にして、同じ手順にする
  const db = new Database();
  try {
    for (const [name, columns] of schemas) db.add(name, columns, []);
    const root = new Map<number, string>();
    db.db.exec({ sql: "SELECT rootpage, name FROM sqlite_schema WHERE type = 'table'", rowMode: "array", callback: (r) => void root.set(Number(r[0]), String(r[1])) });
    const out = new Map([...schemas.keys()].map((n) => [fold(n), new Set<string>()]));
    const open = new Map<number, string>();
    const steps: [string, number, number, number][] = [];
    withAuthorizer(db.db, readingOnly, () => {
      db.db.exec({ sql: `EXPLAIN ${text}`, rowMode: "array", callback: (r) => void steps.push([String(r[1]), Number(r[2]), Number(r[3]), Number(r[4])]) });
    });
    for (const [op, cursor, page, base] of steps) {
      if (op !== "OpenRead") continue;
      const name = base === 0 ? root.get(page) : undefined;
      if (name === undefined || (open.has(cursor) && open.get(cursor) !== name)) return null;
      open.set(cursor, name);
    }
    for (const [op, cursor, index] of steps) {
      const name = open.get(cursor);
      if (name === undefined) continue;
      const columns = schemas.get(name)!;
      if (op.startsWith("Column")) {
        if (!columns[index]) return null;
        out.get(fold(name))!.add(fold(columns[index].name));
      } else if (op === "RowData" || op === "RowCell") return null; // 行をまるごと
    }
    return out;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

// ---- 条件の Esri の書き方 ----------------------------------------------------------------------

/** "number"・"text"・"date" か null（GUID・形状 …: サーバーで比べない）。 */
function kindOf(fieldType: string): "number" | "text" | "date" | null {
  const t = (fieldType || "").toLowerCase();
  if (NUMERIC_TYPES.has(t)) return "number";
  if (t === "esrifieldtypestring") return "text";
  if (t === "esrifieldtypedate") return "date";
  return null;
}

/** レイヤーの属性: 小文字の名前 → [名前, 型]。 */
export function fieldsOf(infoFields: Record<string, any>[]): Map<string, [string, string]> {
  return new Map(infoFields.filter((f) => f && typeof f.name === "string").map((f) => [f.name.toLowerCase(), [f.name, String(f.type ?? "")]]));
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** 'YYYY-MM-DD…' の日を days ずらした日の 00:00 の `TIMESTAMP '…'`。 */
export function day(text: string, days: number): string | null {
  const m = DATE.exec(text || "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || y < 1) return null;
  t.setUTCDate(t.getUTCDate() + days);
  if (t.getUTCFullYear() < 1 || t.getUTCFullYear() > 9999) return null;
  return `TIMESTAMP '${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} 00:00:00'`;
}

/** `F LIKE 'p'` を、SQLite が残す行を Oracle も残す形に（SQLite は a〜z の大文字・小文字を問わない）: 英字があれば UPPER(F) LIKE 'P'。 */
export function likeText(name: string, pattern: string, escape: string | null): [string | null, string] {
  if (pattern === "") return [null, "空文字（Oracle では NULL）"];
  if (escape !== null && ([...escape].length !== 1 || escape.toUpperCase() !== escape.toLowerCase())) return [null, "ESCAPE は記号 1 文字"];
  if ([...pattern].some((ch) => ch.codePointAt(0)! > 127 && ch.toUpperCase() !== ch.toLowerCase())) return [null, "大文字・小文字のある英字以外の文字（全角英字など）を含むパターン"];
  const end = escape !== null ? ` ESCAPE ${sqlQuote(escape)}` : "";
  if (/[A-Za-z]/.test(pattern)) return [`UPPER(${name}) LIKE ${sqlQuote(asciiUpper(pattern))}${end}`, ""];
  return [`${name} LIKE ${sqlQuote(pattern)}${end}`, ""];
}

/** 部分を Oracle 向けの Esri の WHERE に（属性名はレイヤーのとおり、:名前 は値）と ""。SQLite が残す行をサーバーが捨てうるときは null と理由。 */
export function esriText(part: Part, fields: Map<string, [string, string]>, values: Record<string, unknown> = {}): [string | null, string] {
  const why: string[] = [];
  const no = (reason: string): null => {
    why.push(reason);
    return null;
  };
  const value = (o: Node): string | null => {
    if (o[0] === "str") return o[1];
    if (o[0] === "param") {
      const v = values[o[1]];
      return v === undefined || v === null ? null : String(v);
    }
    return null;
  };
  /** 日付と比べる値（計算した時刻も: 両側に 1 日ずつ広げるので、読むまでの間に進んでもよい）。 */
  const dateValue = (o: Node): string => (o[0] === "now" ? o[1] : value(o)) ?? "";
  const fieldName = (o: Node) => fields.get((o[0] === "head" ? o[1] : o)[2].toLowerCase())![0];
  const isColumn = (o: Node) => o[0] === "col" || o[0] === "head";
  const number = (o: Node): string | null => {
    if (o[0] === "col") return fieldName(o);
    if (o[0] === "num") return o[1];
    if (o[0] === "head" || o[0] === "now") return no("日付でない列の計算");
    const text = value(o);
    if (text === null) return no(o[0] === "param" ? "未入力の値" : "数の書き方（1e3 など）");
    // 数の列は、数である文字をその数として比べる（SQLite の型の扱い）。
    return NUMBER.test(text) ? text : no("数の列と数でない値の比較");
  };
  const textValue = (o: Node): string | null => {
    if (o[0] === "col") return fieldName(o);
    if (o[0] === "head" || o[0] === "now") return no("日付でない列の計算");
    const text = value(o);
    if (text === null) return no(o[0] === "param" ? "未入力の値" : "文字の列と数の比較");
    if (text === "") return no("空文字（Oracle では NULL）");
    return sqlQuote(text);
  };
  const predicate = (p: Node, positive: boolean): string | null => {
    const columns = columnsOf(p);
    if (!columns.length) return no("列のない式");
    const kinds = new Set<string | null>();
    for (const c of columns) {
      const f = fields.get(c[2].toLowerCase());
      if (!f) return no(`表にない列: ${c[2]}`);
      if (!FIELD.test(f[0])) return no(`サーバーに送れない列名: ${f[0]}`);
      kinds.add(kindOf(f[1]));
    }
    if (kinds.has(null)) return no("数・文字・日付以外の列（GUID など）");
    if (kinds.size > 1) return no("型の違う列どうしの比較");
    const kind = [...kinds][0];
    if (p[0] === "null") return p[1][0] === "col" ? `${fieldName(p[1])} IS ${p[2] ? "NOT " : ""}NULL` : no("列のない式");
    if (kind === "number") {
      if (p[0] === "like") return no("数の列の LIKE");
      return treeSql(p, number);
    }
    if (!positive || p[p.length - 1] === true) return no("NOT・<> の中の文字・日付の条件（Oracle で残る行が SQLite と違うことがある）");
    if (kind === "text") {
      if (p[0] === "cmp" && p[1] === "=") return treeSql(p, textValue);
      if (p[0] === "in" && p[1][0] === "col" && p[2].every((o: Node) => o[0] !== "col")) return treeSql(p, textValue);
      if (p[0] === "like" && p[1][0] === "col") {
        const pattern = value(p[2]);
        const escape = p[3] ? value(p[3]) : null;
        if (pattern === null || (p[3] && escape === null)) return no("LIKE のパターンが値でない（未入力・列）");
        const [text, reason] = likeText(fieldName(p[1]), pattern, escape);
        return text ?? no(reason);
      }
      return no("文字の大小比較・<>（Oracle の並び順や NULL の扱いが SQLite と違うことがある）");
    }
    // 日付: PC の文字は現地時刻、サーバーは時点。両側に 1 日ずつ広げる。
    if (p[0] === "cmp") {
      const flip: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
      const [column, op, other] = isColumn(p[2]) ? [p[2], p[1], p[3]] : [p[3], flip[p[1]] ?? p[1], p[2]];
      const name = fieldName(column);
      const text = dateValue(other);
      const low = day(text, -1);
      const high = day(text, 2);
      if (isColumn(other) || low === null || high === null) return no("日付は 'YYYY-MM-DD…' の値と比べると送れる");
      if (op === ">" || op === ">=") return `${name} >= ${low}`;
      if (op === "<" || op === "<=") return `${name} < ${high}`;
      if (op === "=") return `(${name} >= ${low} AND ${name} < ${high})`;
      return no("日付の <>");
    }
    if (p[0] === "between" && isColumn(p[1])) {
      const name = fieldName(p[1]);
      const low = day(dateValue(p[2]), -1);
      const high = day(dateValue(p[3]), 2);
      if (low === null || high === null) return no("日付は 'YYYY-MM-DD…' の値と比べると送れる");
      return `(${name} >= ${low} AND ${name} < ${high})`;
    }
    return no("日付の IN・LIKE");
  };
  const walk = (t: Node, positive: boolean): string | null => {
    if (t[0] === "or" || t[0] === "and") {
      let items: (string | null)[] = t[1].map((x: Node) => walk(x, positive));
      // AND の一部を外すと行は増える（NOT の中の OR も）。
      if ((t[0] === "and") === positive) {
        items = items.filter((x) => x);
        if (!items.length) return null;
      } else if (items.includes(null)) return null;
      return items.length === 1 ? items[0] : `(${items.join(` ${t[0].toUpperCase()} `)})`;
    }
    if (t[0] === "not") {
      const inner = walk(t[1], !positive);
      return inner === null ? null : `(NOT ${inner})`;
    }
    return predicate(t, positive);
  };
  const tree = simplify(part.tree, values);
  if (tree === 1) return [null, WHY_ALWAYS];
  if (!Array.isArray(tree)) return ["1=0", ""]; // どの行も残らない
  const text = walk(tree, true);
  return text ? [text, ""] : [null, [...new Set(why)].join("、") || "送れない"];
}

// ---- 結合キー ----------------------------------------------------------------------------------

const columnKind = (c: Column) => (c.type === "INTEGER" || c.type === "REAL" ? "number" : c.type === "TEXT" ? "text" : null);

/** SQLite が数と読みうる文字（1e3・+5 …）で、NUMBER の書き方でないもの。 */
function maybeNumber(text: string): boolean {
  const t = text.trim();
  return (t !== "" && !Number.isNaN(Number(t))) || /^[+-]?(inf|infinity|nan)$/i.test(t);
}

/**
 * 列 name の値を kind の Esri の書き方で（1 回ずつ。NULL と '' は除く: Oracle では何にも合わない）。サーバーが SQLite と同じに
 * 合わせるように書けない値（文字の列の小数 …）があれば null。
 */
export function keyValues(columns: Column[], rows: unknown[][], name: string, kind: "number" | "text"): string[] | null {
  const at = columns.findIndex((c) => fold(c.name) === fold(name));
  if (at < 0 || columnKind(columns[at]) !== kind) return null;
  const out = new Set<string>();
  for (const r of rows) {
    const v = at < r.length ? plain(r[at]) : null;
    if (v === null) continue;
    if (kind === "number") {
      if (typeof v === "number") {
        if (Number.isInteger(v) && Math.abs(v) < 2 ** 53) out.add(String(v));
        else {
          const text = String(v);
          if (!NUMBER.test(text)) return null;
          out.add(text);
        }
      } else if (typeof v === "bigint") out.add(String(v));
      else if (typeof v === "string") {
        // 数でなければ SQLite は文字のまま持つ: 文字は数と等しくならない。
        if (NUMBER.test(v.trim())) out.add(v.trim());
        else if (maybeNumber(v)) return null;
      } else return null;
    } else {
      if (typeof v === "string") {
        if (v) out.add(sqlQuote(v));
      } else if ((typeof v === "number" && Number.isInteger(v)) || typeof v === "bigint") out.add(sqlQuote(String(v)));
      else return null;
    }
  }
  return [...out];
}

/** keys 個の値で読むほうが、表を読むより要求が少ないか（表が上限を超えるときも）。 */
export function worth(keys: number, count: number | null, page: number, limit: number): boolean {
  const chunks = Math.ceil(keys / CHUNK.size);
  if (count === null) return chunks <= UNKNOWN_CHUNKS;
  if (count > limit) return true;
  return chunks < Math.ceil(count / Math.max(1, page));
}

// ---- 読み込みの計画 ----------------------------------------------------------------------------

/** PC の中の表（ネットワーク図の RECORDS・LINKS など）。 */
export interface LocalReader {
  columns: Column[];
  /** 読み込み計画と読んだ表の一覧に出すこと（なければ「このページの中の表」）。 */
  label?: string;
  read(cancelled?: () => boolean): { columns: Column[]; rows: unknown[][] } | Promise<{ columns: Column[]; rows: unknown[][] }>;
}

export interface Read {
  table: Table;
  columns: Column[];
  rows: unknown[][];
  /** サーバーでしたこと（なしは ""）。 */
  note: string;
}

/** 1 つの表の読み方（「読み込み計画」に出すもの）。 */
export interface TableRead {
  table: Table;
  reader: LocalReader | null;
  /** SQL での使い方（計画の番号。なければ空）。 */
  uses: string[];
  info: LayerInfo | null;
  /** レイヤーの情報を読めなかった理由。 */
  problem: string;
  fields: Map<string, [string, string]>;
  /** すべての列（SQL が SHAPE を読めば SHAPE も）。 */
  columns: Column[];
  /** SQL が読む列（fold）。null は全部。 */
  wanted: Set<string> | null;
  /** SQL に出るが値は使わない列（読まずに NULL で入れる）。 */
  blank: Set<string>;
  pushed: string[];
  /** 送らない条件: 文字・理由（・もとの表の列の名前）。 */
  kept: (Kept | [string, string])[];
  /** すべての行を読む理由（送る条件・結合キーがあれば ""）。 */
  whole: string;
  count: number | null;
  keys: Key[];
  refused: boolean;
}

export interface Reading {
  sql: string;
  plan: Plan | null;
  /** 読む順（PC の表が先）。 */
  tables: TableRead[];
  shape: boolean;
  /** SQL を空の表でコンパイルできたか（読む列が分かった）。 */
  compiled: boolean;
}

const isEsri = (r: TableRead) => r.reader === null;

/** 設定ファイルの where と読み込み条件（送れなければ null: readEsri が理由を言う）。 */
export function base(table: Table, condition: string): string[] | null {
  const out = table.where && table.where.trim() ? [`(${table.where})`] : [];
  if (condition && condition.trim()) {
    try {
      out.push(ownCondition(condition));
    } catch {
      return null;
    }
  }
  return out;
}

export async function countOf(client: Client, table: Table, clauses: string[], stamp: number | null, minutes: number): Promise<number | null> {
  const saved = client.ignoreWork ? null : workTable(table);
  if (saved) return saved.rows.length;
  const where = clauses.join(" AND ") || "1=1";
  const token = client.tokenOf(table.url);
  const known = cache.count(table.url, where, token, stamp, minutes);
  if (known !== null) return known;
  const since = cache.mark(table.url);
  let n: unknown;
  try {
    n = (await client.ask(`${table.url}/query`, { where, returnCountOnly: "true" })).count;
  } catch (e) {
    if (e instanceof EsriFailure || e instanceof Error) return null;
    throw e;
  }
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  cache.keepCount(table.url, where, token, stamp, Math.trunc(n), minutes, undefined, since);
  return Math.trunc(n);
}

export interface PrepareOptions {
  values?: Record<string, unknown>;
  /** 表ごとの読み込み条件（Esri の WHERE）。 */
  conditions?: Record<string, string>;
  shape?: boolean;
  /** 結合がなくても件数を聞く（「読み込み計画」・要求の数の見込み）。 */
  countAll?: boolean;
  cacheMinutes?: number;
  /** NOW()・date('now', …) を今の時刻で計算してよいか（読んだ表を持っておき、あとで問い直すなら false）。 */
  clock?: boolean;
  /** 件数を聞く前に、送る条件（pushed）を足す（ダッシュボード: 期間・直近 90 日。sql/narrow.ts）。 */
  narrow?: (plan: Plan | null, reads: TableRead[]) => void;
}

/** 表の使い方ごとの条件を、表に送る条件（pushed）・結合キー・送らない条件（kept）に。 */
function push(plan: Plan, r: TableRead, rowid: boolean, values: Record<string, unknown>): void {
  const conditions = (a: string) => plan.parts.get(a) ?? [];
  const columns = (p: Part) => columnsOf(p.tree).map((c) => fold(c[2]));
  const keepAll = (uses: string[], why: string) => {
    for (const a of uses) r.kept.push(...conditions(a).map((p): Kept => [p.text, why, columns(p)]));
  };
  if (rowid || plan.stray.has(r.table.name)) {
    r.whole = rowid ? WHY_ROWID : WHY_STRAY;
    keepAll(r.uses, r.whole);
    return;
  }
  const alive = r.uses.filter((a) => !plan.dead.has(a));
  if (!alive.length) {
    if (r.uses.length) r.pushed.push("1=0"); // どの行も使わない
    return;
  }
  const sent = alive.map((a) => conditions(a).flatMap((p) => {
    const [text, why] = esriText(p, r.fields, values);
    if (!text) r.kept.push([p.text, why, columns(p)]);
    return text ? [text] : [];
  }));
  r.keys = plan.keys.filter((k) => k.target === alive[0]);
  if (sent.length === 1) r.pushed.push(...sent[0]);
  else {
    // どの使い方にもある条件と、使い方ごとの残りを OR で
    const common = [...new Set(sent[0])].filter((x) => sent.every((list) => list.includes(x)));
    const rest = [...new Set(sent.map((list) => list.filter((x) => !common.includes(x)).map((x) => (list.length - common.length > 1 ? `(${x})` : x)).join(" AND ")))];
    r.pushed.push(...common);
    if (rest.every(Boolean)) r.pushed.push(rest.map((x) => `(${x})`).join(" OR "));
    else for (const a of alive) r.kept.push(...conditions(a).filter((p) => { const [t] = esriText(p, r.fields, values); return t && !common.includes(t); }).map((p): Kept => [p.text, WHY_TWICE, columns(p)]));
  }
  if (r.pushed.length || r.keys.length) return;
  if (sent.some((list) => list.length)) r.whole = WHY_TWICE;
  else r.whole = r.kept.length || plan.kept.get("")?.length ? "SQL の条件に、サーバーへ送れるものなし（理由は下に）" : "SQL に、この表の行を絞る条件なし";
}

/**
 * 表（PC の表は reader、Esri の表は readEsri で読む）を SQL のために読む計画: レイヤーの情報、読む列、送る条件と順。
 * SQL の誤りはここで AnalysisError（何も読む前）。
 */
export async function prepareReads(client: Client, prepared: [Table, LocalReader | null][], sql: string, opt: PrepareOptions = {}): Promise<Reading> {
  const values = opt.values ?? {};
  const conditions = opt.conditions ?? {};
  const minutes = opt.cacheMinutes ?? 0;
  const reads: TableRead[] = prepared.map(([table, reader]) => ({
    table, reader, uses: [], info: null, problem: "", fields: new Map(), columns: [], wanted: null, blank: new Set(), pushed: [], kept: [], whole: "", count: null, keys: [], refused: false,
  }));
  await Promise.all(reads.map(async (r) => {
    if (!isEsri(r)) {
      r.columns = [...(r.reader!.columns.length ? r.reader!.columns : r.table.columns)];
      return;
    }
    try {
      // 聞き直す（直近 1 分のものは使う）: データが最後に変わった時刻で、覚えた答えを使えるか決まる。
      r.info = await client.layer(r.table.url, true);
    } catch (e) {
      r.problem = (e as Error).message; // 前と同じに読む（readEsri が理由を言う）
      return;
    }
    r.fields = fieldsOf(r.info.fields);
    r.columns = esriColumns(r.table, r.info.fields);
    if (r.info.geometryType && opt.shape && !r.columns.some((c) => c.name.toUpperCase() === SHAPE)) r.columns.push(shapeColumn());
  }));
  let used: Map<string, Set<string>> | null = null;
  let seen: Map<string, Set<string>> | null = null;
  if (reads.every((r) => r.columns.length && !r.problem)) {
    const schemas = new Map(reads.map((r) => [r.table.name, r.columns]));
    used = usedColumns(sql, schemas, values);
    seen = readColumns(sql, schemas);
  }
  const known = new Map(reads.map((r) => [fold(r.table.name), [r.table.name, r.columns.length ? new Map(r.columns.map((c) => [fold(c.name), c.type])) : null] as [string, Map<string, string> | null]]));
  const plan = planOf(sql, values, known, opt.clock ?? true);
  const byName = new Map(reads.map((r) => [r.table.name, r]));
  // 列の名前は表のとおりに（SQL には大文字・小文字を問わずに書ける）
  for (const k of plan?.keys ?? []) {
    const named = (use: string, column: string) => byName.get(plan!.tables.get(use)!)?.columns.find((c) => fold(c.name) === fold(column))?.name ?? column;
    [k.sourceColumn, k.targetColumn] = [named(k.source, k.sourceColumn), named(k.target, k.targetColumn)];
  }
  for (const r of reads) {
    if (plan) {
      r.uses = [...plan.tables].filter(([, t]) => t === r.table.name).map(([a]) => a);
      r.kept = r.uses.flatMap((a) => plan.kept.get(a) ?? []);
    }
    if (!isEsri(r) || !r.info) continue;
    const name = fold(r.table.name);
    const names = new Set(r.columns.map((c) => fold(c.name)));
    const mine = used?.get(name);
    const rowid = [...(used ? (mine ?? []) : (tokens(sql) ?? []).map((t) => fold(t[1])))].some((w) => ROWID.has(w) && !names.has(w));
    r.wanted = used ? (mine ?? new Set()) : null;
    if (seen) {
      const wanted = new Set(seen.get(name) ?? []);
      // 結合キーの値は、この表の行から取る
      for (const k of plan?.keys ?? []) if (plan!.tables.get(k.source) === r.table.name) wanted.add(fold(k.sourceColumn));
      r.blank = new Set([...(mine ?? names)].filter((c) => names.has(c) && !wanted.has(c)));
      r.wanted = wanted;
    }
    if (plan) push(plan, r, rowid, values);
  }
  opt.narrow?.(plan, reads);
  const esri = reads.filter((r) => isEsri(r) && r.info);
  const keyed = esri.some((r) => r.keys.length);
  if (keyed || opt.countAll) {
    await Promise.all(esri.map(async (r) => {
      const b = base(r.table, conditions[r.table.name] ?? "");
      if (!b) return;
      const stamp = cache.stampOf(r.info!.raw);
      const mine = r.pushed.map((p) => `(${p})`);
      r.count = await countOf(client, r.table, [...b, ...mine], stamp, minutes);
      if (r.count === null && mine.length) {
        r.count = await countOf(client, r.table, b, stamp, minutes);
        if (r.count !== null) {
          // サーバーが条件を受け付けない: 前と同じに読む。
          r.kept.push(...r.pushed.map((p) => [p, WHY_REFUSED] as [string, string]));
          r.pushed = [];
          r.refused = true;
        }
      }
    }));
  }
  const place = new Map(reads.map((r, i) => [r, i]));
  const esriAll = reads.filter(isEsri);
  // ほかの表のキーにはなるが、自分はキーで減らない表は先に（どのみち全部読む）
  const early = (r: TableRead) => Number(!r.keys.length && Boolean(plan?.keys.some((k) => plan.tables.get(k.source) === r.table.name)));
  if (keyed) esriAll.sort((x, y) => early(y) - early(x) || Number(x.count === null) - Number(y.count === null) || (x.count ?? 0) - (y.count ?? 0) || place.get(x)! - place.get(y)!);
  return { sql, plan, tables: [...reads.filter((r) => !isEsri(r)), ...esriAll], shape: Boolean(opt.shape), compiled: used !== null };
}

/** 読むのに要る要求の数の見込み（件数が分かる表だけ。結合キーで減ることはある）。 */
export function requestEstimate(reading: Reading, limit: number): number {
  let n = 0;
  for (const r of reading.tables) {
    if (!isEsri(r) || !r.info) continue;
    const page = Math.max(1, Math.min(PAGE, r.info.maxRecordCount || PAGE));
    n += r.count === null ? 1 : Math.max(1, Math.ceil(Math.min(r.count, limit) / page));
  }
  return n;
}

export interface ReadTablesOptions {
  conditions?: Record<string, string>;
  limit: number;
  cancelled?: () => boolean;
  progress?: (percent: number, table: Table) => void;
  cacheMinutes?: number;
}

/** 計画どおりに各表を 1 回ずつ読む（読んだ順）。 */
export async function readTables(client: Client, reading: Reading, opt: ReadTablesOptions): Promise<Read[]> {
  const out: Read[] = [];
  const read = new Map<string, Read>();
  const steps = reading.tables.length + 1;
  const plan = reading.plan;
  const conditions = opt.conditions ?? {};
  const minutes = opt.cacheMinutes ?? 0;
  for (const r of reading.tables) {
    if (opt.cancelled?.()) throw new AnalysisError("取消");
    opt.progress?.((100 * out.length) / steps, r.table);
    const t = r.table;
    if (!isEsri(r)) {
      const got = await r.reader!.read(opt.cancelled);
      const x = { table: t, columns: [...got.columns], rows: [...got.rows], note: r.reader!.label ?? "" };
      read.set(t.name, x);
      out.push(x);
      continue;
    }
    const notes: string[] = [];
    let key: [string, string[]] | null = null;
    let span: [string, string, string] | null = null;
    if (r.keys.length && r.info && plan) {
      let best: [string, string[], "number" | "text"] | null = null;
      for (const k of r.keys) {
        const sourceName = plan.tables.get(k.source);
        if (!sourceName || !read.has(sourceName)) continue;
        const f = r.fields.get(k.targetColumn.toLowerCase());
        const kind = f ? kindOf(f[1]) : null;
        if ((kind !== "number" && kind !== "text") || !FIELD.test(f![0])) continue;
        const source = read.get(sourceName)!;
        const found = keyValues(source.columns, source.rows, k.sourceColumn, kind);
        if (found && (!best || found.length < best[1].length)) best = [f![0], found, kind];
      }
      const page = Math.max(1, Math.min(PAGE, r.info.maxRecordCount || PAGE));
      if (best) {
        if (best[2] === "number" && best[1].length > CHUNK.size) span = await spanOf(client, r, best[0], best[1], conditions, page, opt.limit, minutes);
        if (!span && worth(best[1].length, r.count, page, opt.limit)) key = [best[0], best[1]];
      }
    }
    const mine = [...r.pushed, ...(span ? [span[0]] : [])];
    const got = await readEsri(client, t, conditions[t.name] ?? "", {
      shape: reading.shape, limit: opt.limit, cancelled: opt.cancelled, pushed: mine, key, notes, fields: r.wanted, cacheMinutes: minutes,
    });
    const x = { table: t, ...filled(got, r), note: noteOf(r, key, span, got.columns, notes) };
    read.set(t.name, x);
    out.push(x);
  }
  return out;
}

/** 値を使わない列を、NULL で足す（列の順は表のとおり）。 */
function filled(got: { columns: Column[]; rows: unknown[][] }, r: TableRead): { columns: Column[]; rows: unknown[][] } {
  const at = new Map(got.columns.map((c, i) => [fold(c.name), i]));
  const columns = r.columns.filter((c) => at.has(fold(c.name)) || r.blank.has(fold(c.name)));
  if (columns.length === got.columns.length) return got;
  const from = columns.map((c) => at.get(fold(c.name)) ?? -1);
  return { columns, rows: got.rows.map((row) => from.map((i) => (i < 0 ? null : row[i]))) };
}

/** 多くの数の結合キーの `F BETWEEN 最小 AND 最大`（その行のほうが、キーの IN より要求が少ないとき）。 */
async function spanOf(client: Client, r: TableRead, name: string, keys: string[], conditions: Record<string, string>, page: number, limit: number,
  minutes: number): Promise<[string, string, string] | null> {
  const numbers = [...keys].sort((a, b) => Number(a) - Number(b));
  const [low, high] = [numbers[0], numbers[numbers.length - 1]];
  const clause = `${name} BETWEEN ${low} AND ${high}`;
  const b = base(r.table, conditions[r.table.name] ?? "");
  if (!b) return null;
  const n = await countOf(client, r.table, [...b, ...r.pushed.map((p) => `(${p})`), clause], cache.stampOf(r.info!.raw), minutes);
  if (n === null || n > limit) return null;
  const pages = Math.max(1, Math.ceil(n / page));
  const whole = r.count !== null && r.count <= limit ? Math.ceil(r.count / page) : Infinity;
  return pages < Math.ceil(keys.length / CHUNK.size) && pages < whole ? [clause, low, high] : null;
}

export const fmt = (n: number) => n.toLocaleString("en-US");
export const ago = (seconds: number) => (seconds < 60 ? "1 分以内" : `${Math.floor(seconds / 60)} 分前`);

function noteOf(r: TableRead, key: [string, string[]] | null, span: [string, string, string] | null, columns: Column[], notes: string[]): string {
  let text: string;
  if (notes.includes("fallback") || r.refused) text = "サーバーで絞り込めず、読み込み条件だけで読み込み";
  else if (key && !key[1].length) return "結合する行がないので読み込みなし";
  else {
    const done = [...(r.pushed.length ? ["条件"] : []), ...(key ? [`結合キー ${fmt(key[1].length)} 件`] : []), ...(span ? [`結合キーの範囲 ${span[1]}〜${span[2]}`] : [])];
    if (columns.length < r.table.columns.length) done.push(`列 ${columns.length}/${r.table.columns.length}`);
    text = done.length ? "サーバーで絞り込み: " + done.join("・") : "";
  }
  const ages = notes.filter((n) => n.startsWith("cache:")).map((n) => Number(n.split(":")[1]));
  if (ages.length) {
    const cached = notes.includes("read") ? "一部キャッシュ" : `キャッシュ（${ago(Math.max(...ages))}）`;
    text = text ? `${text}、${cached}` : cached;
  }
  return text;
}

// ---- 「読み込み計画」 ---------------------------------------------------------------------------

/** 読み込みの計画を日本語で（「読み込み計画」）。 */
export function describe(reading: Reading, conditions: Record<string, string> = {}, cacheMinutes = 0, limit = 100_000): string {
  const plan = reading.plan;
  const lines = ["読み込み計画（実行前の見込み。結合キーの値は、前の表を読んでから決まる）", ""];
  if (!plan) lines.push("・SQL を読み解けないので、条件と結合キーはサーバーへ送らない（括弧でまとめた JOIN・main.表 など）。", "");
  else if (!reading.compiled) lines.push("・読む列は決められない（全部の列を読む）。", "");
  const names = plan ? plan.names : new Map<string, string>();
  reading.tables.forEach((r, n) => {
    const i = n + 1;
    const t = r.table;
    const title = t.title && t.title !== t.name ? `${t.name}（${t.title}）` : t.name;
    const shown = [...new Set(r.uses.map((a) => names.get(a) ?? a))];
    const alias = shown.some((x) => fold(x) !== fold(t.name)) ? `  SQL では ${shown.join("・")}` : "";
    lines.push(`${i}. ${title}${alias}`);
    if (!isEsri(r)) lines.push(`   ${r.reader!.label ?? "このページの中の表"}（サーバーには聞かない）`);
    else if (!r.info) lines.push(`   レイヤーの情報を読めない: ${r.problem}`);
    else {
      const b = base(t, conditions[t.name] ?? "") ?? [];
      const where = [...b, ...r.pushed.map((p) => `(${p})`)].join(" AND ") || (r.keys.length ? "なし（結合キーだけ）" : "なし（すべての行）");
      if (r.count !== null) lines.push(`   件数: ${fmt(r.count)} 行（サーバーの答え）${r.count > limit ? `。上限 ${fmt(limit)} 行を超える（条件で絞る）` : ""}`);
      lines.push(`   サーバーへ送る WHERE: ${where}`);
      if (r.whole && !r.pushed.length && !b.length) lines.push(`   すべての行を読む理由: ${r.whole}`);
      const before = new Set(reading.tables.slice(0, n).map((x) => x.table.name));
      for (const k of r.keys) {
        const source = plan ? plan.tables.get(k.source) ?? k.source : k.source;
        if (before.has(source)) {
          lines.push(`   結合キー: 先に読む ${source} の ${k.sourceColumn} の値で ${k.targetColumn} を絞る（IN で ${CHUNK.size} 件ずつ、数値で多いときは範囲。全部読むほうが早ければ使わない）`);
        }
      }
      if (r.wanted) {
        const readCols = r.columns.filter((c) => r.wanted!.has(fold(c.name)) || c.oid).map((c) => c.name);
        lines.push(`   読む列: ${readCols.length} / ${r.columns.length}（${readCols.join(", ")}）`);
      } else lines.push(`   読む列: すべて（${r.columns.length}）`);
      const got = cache.age(t.url, cache.stampOf(r.info.raw), cacheMinutes);
      if (got !== null) lines.push(`   キャッシュ: ${ago(got)}に読んだ答えがある（同じ問い合わせはサーバーに聞かない）`);
    }
    for (const [text, why] of r.kept) lines.push(`   送らない条件: ${text} … ${why}`);
    lines.push("");
  });
  if (plan) for (const [text, why] of plan.kept.get("") ?? []) lines.push(`・PC だけで見る条件: ${text} … ${why}`);
  return lines.join("\n").trimEnd() + "\n";
}

/** 読んだ表を入れたデータベースで SQL を実行する（Database を作って閉じる）。 */
/**
 * 読んだ表を入れたままのデータベース（同じ問いを、サーバーへ聞かずに計算し直す。ダッシュボードの「更新の間隔」で
 * NOW()・SAT_POINT など時刻で変わる値を出し直す）。使い終えたら close。
 */
export class KeptQuery {
  private db: Database | null = new Database();
  constructor(reads: Read[], readonly sql: string, private values: Record<string, unknown> = {}) {
    try {
      for (const r of reads) this.db!.add(r.table.name, r.columns, r.rows);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  run(cancelled?: () => boolean, limit = RESULT_LIMIT): Result {
    if (!this.db) throw new AnalysisError("問い直す表なし（読み直しが必要）");
    return this.db.run(this.sql, this.values, cancelled, limit);
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

export function runOn(reads: Read[], sql: string, values: Record<string, unknown> = {}, cancelled?: () => boolean, limit = RESULT_LIMIT) {
  const db = new Database();
  try {
    for (const r of reads) db.add(r.table.name, r.columns, r.rows);
    return db.run(sql, values, cancelled, limit);
  } finally {
    db.close();
  }
}
