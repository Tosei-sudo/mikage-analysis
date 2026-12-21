// 読み込みの計画（MIKAGE の mikage/core/analysis_plan.py を移したもの。決まりは同じ）。
// SQL はブラウザの SQLite で実行し、サーバー（ArcSDE・Oracle）には、SQL が捨てる行と列を読まないように頼むだけ。
// サーバーは SQL が要るより多く返すことはあっても、少なく返すことはない（送れないものは送らない。断られたら読み込み条件だけで読む）。
//
// 1. 列: SQL が読む列（空の表で SQLite にコンパイルさせて聞く: usedColumns）と OBJECTID だけ
// 2. 条件: WHERE と各 JOIN の ON を、外側の AND で分けたもの。1 つの表の列だけの部分を、SQLite が残す行をサーバーも必ず残すときに
//    その表の WHERE に送る（数の比較・IN・BETWEEN、IS [NOT] NULL、文字の = / IN / LIKE（NOT の中でない。英字は UPPER(F) LIKE）、
//    日付と 'YYYY-MM-DD…'（両側に 1 日ずつ広げる: PC の文字は現地時刻、サーバーは時点））。LEFT JOIN の右の表には、行がないとき
//    （すべて NULL）に真にならない部分と、その ON の部分だけ。値だけの部分は先に計算して外す（(:種類 = '' OR KIND = :種類) は、種類を
//    選んだときは KIND = '…'、選ばないときは条件なし）。日付の列の頭（substr(F, 1, 10)・date(F)）も日付として、NOW()・date('now', …) は
//    計算した日で送る
// 3. 結合キー: 件数の少ない表から読み、結合する表は前に読んだ表のキーの値だけ（KEY IN (…) を CHUNK 個ずつ、数で多ければ範囲）。
//    F IN (SELECT G FROM 表 WHERE …) も、その表を先に読んで G の値だけ
// 4. 答えは数分覚えておく（cache.ts）
// 値だけの部分・日付の頭・NOW() などの計算・IN (SELECT …) は、このページだけの足し（MIKAGE の analysis_plan.py にはまだない）
import * as cache from "./cache";
import { AnalysisError, Column, Database, RESULT_LIMIT, type Result, checkSingle, plain, sqlMessage, sqlite, withAuthorizer, readingOnly } from "./engine";
import { CHUNK, Client, EsriFailure, LayerInfo, Table, esriColumns, ownCondition, readEsri, shapeColumn } from "./esri-read";
import { SHAPE, Tok, asciiUpper, fold, is, quoteName, sqlQuote, tokName, tokens } from "./text";
import { workTable } from "../work/store";

/** 件数の分からない表に、IN で聞いてよい回数。 */
export const UNKNOWN_CHUNKS = 10;
/** レイヤーが言わないときの 1 ページの行数。 */
export const PAGE = 2000;

const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const ROWID = new Set(["rowid", "oid", "_rowid_"]);
const NUMERIC_TYPES = new Set(["esrifieldtypeoid", "esrifieldtypesmallinteger", "esrifieldtypeinteger", "esrifieldtypebiginteger",
  "esrifieldtypesingle", "esrifieldtypedouble"]);

// 条件をサーバーへ送らない理由（「読み込み計画」）。
export const WHY_PARSE = "関数・計算・副問い合わせなどを含む（PC で計算）";
export const WHY_TWO = "2 つ以上の表にまたがる";
export const WHY_WHICH = "どの表の列か決まらない（表の別名を付けると送れる）";
export const WHY_TWICE = "SQL に同じ表が 2 回以上ある（自己結合・副問い合わせ）";
export const WHY_NULL = "LEFT JOIN の右の表で、結合する行がないとき（NULL）も真になる";
export const WHY_ON = "LEFT JOIN の条件で、右の表以外の列（左の表の行は減らない）";
export const WHY_ROWID = "rowid を読む（行を減らすと値が変わる）";
export const WHY_REFUSED = "サーバーが受け付けない";
export const WHY_ALWAYS = "指定なし（すべての行で真）";

/** 計算してから送ってよい関数（同じ引数なら同じ答え。今の時刻は 1 日の幅で吸収する）。 */
const CONSTANT_FUNCTIONS = new Set(["now", "date", "datetime", "time", "strftime", "substr", "substring", "coalesce", "ifnull", "nullif", "trim", "replace", "printf", "format"]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = any[];

const opens = (t: Tok) => is(t, "punct", "(") || is(t, "kw", "CASE");
const closes = (t: Tok) => is(t, "punct", ")") || is(t, "kw", "END");

/** 字句をもう一度文字に（メッセージ用）。 */
export function tokText(toks: Tok[]): string {
  let out = "";
  let before = "";
  for (const [k, v] of toks) {
    if (out && !(k === "punct" && [")", ",", "."].includes(v)) && !out.endsWith("(") && !out.endsWith(".") && !(k === "punct" && v === "(" && before === "word")) out += " ";
    out += v;
    before = k;
  }
  return out;
}

// ---- 条件 -------------------------------------------------------------------------------------

/** 括弧と CASE … END の外の AND で分けた字句（BETWEEN の AND は除く）。外に OR があれば全部で 1 つ（AND が OR より先）。 */
export function parts(toks: Tok[]): Tok[][] {
  let depth = 0;
  for (const t of toks) {
    depth += Number(opens(t)) - Number(closes(t));
    if (is(t, "kw", "OR") && depth === 0) return toks.length ? [toks] : [];
  }
  const out: Tok[][] = [];
  let now: Tok[] = [];
  depth = 0;
  const between = new Set<number>();
  for (const t of toks) {
    if (opens(t)) depth++;
    else if (closes(t)) depth--;
    else if (is(t, "kw", "BETWEEN")) between.add(depth);
    else if (is(t, "kw", "AND")) {
      if (between.has(depth)) between.delete(depth);
      else if (depth === 0) {
        out.push(now);
        now = [];
        continue;
      }
    }
    now.push(t);
  }
  out.push(now);
  return out.filter((p) => p.length);
}

class ParseError extends Error {}

/** 比較・IN・BETWEEN・LIKE・IS [NOT] NULL・AND・OR・NOT・括弧の条件を木に。ほかは ParseError。 */
export class Parser {
  i = 0;
  constructor(public toks: Tok[]) {}
  peek(offset = 0): Tok {
    return this.toks[this.i + offset] ?? ["", ""];
  }
  take(kind: string, value?: string): string {
    const [k, v] = this.peek();
    if (k !== kind || (value !== undefined && v !== value)) throw new ParseError(`${kind} ${value ?? ""}`);
    this.i++;
    return v;
  }
  is(kind: string, value?: string): boolean {
    return is(this.peek(), kind, value);
  }
  parse(): Node {
    const tree = this.or();
    if (this.i !== this.toks.length) throw new ParseError("left over");
    return tree;
  }
  or(): Node {
    const items = [this.and()];
    while (this.is("kw", "OR")) {
      this.i++;
      items.push(this.and());
    }
    return items.length === 1 ? items[0] : ["or", items];
  }
  and(): Node {
    const items = [this.not()];
    while (this.is("kw", "AND")) {
      this.i++;
      items.push(this.not());
    }
    return items.length === 1 ? items[0] : ["and", items];
  }
  not(): Node {
    if (this.is("kw", "NOT")) {
      this.i++;
      return ["not", this.not()];
    }
    return this.predicate();
  }
  predicate(): Node {
    if (this.is("punct", "(")) {
      this.i++;
      const tree = this.or();
      this.take("punct", ")");
      return tree;
    }
    const left = this.operand();
    if (this.is("op")) {
      const op = this.take("op");
      if (!["=", "==", "!=", "<>", "<", "<=", ">", ">="].includes(op)) throw new ParseError("operator");
      return ["cmp", op === "==" ? "=" : op === "!=" ? "<>" : op, left, this.operand()];
    }
    if (this.is("kw", "IS")) {
      this.i++;
      const negated = this.is("kw", "NOT");
      if (negated) this.i++;
      this.take("kw", "NULL");
      return ["null", left, negated];
    }
    const negated = this.is("kw", "NOT");
    if (negated) this.i++;
    if (this.is("kw", "IN")) {
      this.i++;
      this.take("punct", "(");
      const items = [this.operand()];
      while (this.is("punct", ",")) {
        this.i++;
        items.push(this.operand());
      }
      this.take("punct", ")");
      return ["in", left, items, negated];
    }
    if (this.is("kw", "BETWEEN")) {
      this.i++;
      const low = this.operand();
      this.take("kw", "AND");
      return ["between", left, low, this.operand(), negated];
    }
    if (this.is("kw", "LIKE")) {
      this.i++;
      const pattern = this.operand();
      let escape: Node | null = null;
      if (this.is("kw", "ESCAPE")) {
        this.i++;
        escape = this.operand();
      }
      return ["like", left, pattern, escape, negated];
    }
    throw new ParseError("no operator");
  }
  /** 値か列。値どうしの || はつなげる（'%' || :言葉 || '%'）。 */
  operand(): Node {
    const first = this.primary();
    if (!this.is("op", "||")) return first;
    const items = [first];
    while (this.is("op", "||")) {
      this.i++;
      items.push(this.primary());
    }
    if (items.some((o) => o[0] !== "str" && o[0] !== "param")) throw new ParseError("concat");
    return ["cat", items];
  }
  /** 関数: 日付の列の頭（substr(F, 1, 10)・date(F)）は ["head", 列, 文字]、列のない計算は ["fn", 文字]。ほかは ParseError。 */
  call(): Node {
    const start = this.i;
    const name = this.peek()[1].toLowerCase();
    let depth = 0;
    do {
      const t = this.peek();
      if (!t[0]) throw new ParseError("function");
      depth += Number(is(t, "punct", "(")) - Number(is(t, "punct", ")"));
      this.i++;
    } while (depth || this.i === start + 1);
    const all = this.toks.slice(start, this.i);
    const args = all.slice(2, -1);
    const named = args[0]?.[0] === "word" || args[0]?.[0] === "qid";
    if (named && !is(args[1], "punct", "(")) {
      const dotted = is(args[1], "punct", ".");
      const last = dotted ? args[2] : args[0];
      const rest = args.slice(dotted ? 3 : 1);
      const whole = name === "date" && !rest.length;
      const head = (name === "substr" || name === "substring") && rest.length === 4 && is(rest[0], "punct", ",") && is(rest[1], "num", "1") && is(rest[2], "punct", ",")
        && rest[3][0] === "num" && /^\d+$/.test(rest[3][1]) && Number(rest[3][1]) >= 10;
      if ((whole || head) && (last?.[0] === "word" || last?.[0] === "qid")) return ["head", ["col", dotted ? tokName(...args[0]) : null, tokName(...last)], tokText(all)];
    }
    all.forEach((t, i) => {
      const called = t[0] === "word" && is(all[i + 1], "punct", "(") && CONSTANT_FUNCTIONS.has(t[1].toLowerCase());
      if (!called && !["str", "num", "param"].includes(t[0]) && !is(t, "op", "||") && !(t[0] === "punct" && "(),".includes(t[1])) && !(t[0] === "other" && "+-*/".includes(t[1]))) throw new ParseError("function");
    });
    return ["fn", tokText(all)];
  }
  primary(): Node {
    const [kind, value] = this.peek();
    if (kind === "num") {
      this.i++;
      return numberOf(value);
    }
    if (kind === "other" && value === "-" && this.peek(1)[0] === "num") {
      this.i += 2;
      const n = numberOf(this.toks[this.i - 1][1]);
      return [n[0], "-" + n[1]];
    }
    if (kind === "str") {
      this.i++;
      return ["str", value.slice(1, -1).replace(/''/g, "'")];
    }
    if (kind === "param" && value.startsWith(":")) {
      this.i++;
      return ["param", value.slice(1)];
    }
    if (kind === "word" || kind === "qid") {
      if (kind === "word" && is(this.peek(1), "punct", "(")) return this.call();
      this.i++;
      const first = tokName(kind, value);
      if (this.is("punct", ".")) {
        this.i++;
        const [k, v] = this.peek();
        if (k !== "word" && k !== "qid") throw new ParseError("column");
        this.i++;
        return ["col", first, tokName(k, v)];
      }
      if (this.is("punct", "(")) throw new ParseError("function");
      return ["col", null, first];
    }
    throw new ParseError("operand");
  }
}

/** ["num", 文字]（素直な 10 進。先頭の . は 0.）か ["numx", 文字]（1e3・0x1F …）。 */
function numberOf(text: string): Node {
  if (NUMBER.test(text)) return ["num", text.startsWith(".") ? "0" + text : text];
  return ["numx", text];
}

export function columnsOf(tree: Node): Node[] {
  switch (tree[0]) {
    case "col": return [tree];
    case "head": return [tree[1]];
    case "or": case "and": return tree[1].flatMap(columnsOf);
    case "not": return columnsOf(tree[1]);
    case "cmp": return [...columnsOf(tree[2]), ...columnsOf(tree[3])];
    case "null": return columnsOf(tree[1]);
    case "in": return [...columnsOf(tree[1]), ...tree[2].flatMap(columnsOf)];
    case "between": return [...columnsOf(tree[1]), ...columnsOf(tree[2]), ...columnsOf(tree[3])];
    case "like": return [...columnsOf(tree[1]), ...columnsOf(tree[2]), ...(tree[3] ? columnsOf(tree[3]) : [])];
    default: return [];
  }
}

/** 木の AND の部分（AND を囲む括弧の中も）。 */
const flat = (tree: Node): Node[] => (tree[0] === "and" ? tree[1].flatMap(flat) : [tree]);

/** 木を SQL の文字に（各値は operand が書く。書けないものがあれば null）。 */
export function treeSql(tree: Node, operand: (o: Node) => string | null): string | null {
  const k = tree[0];
  if (k === "or" || k === "and") {
    const items = tree[1].map((t: Node) => treeSql(t, operand));
    return items.includes(null) ? null : `(${items.join(` ${k.toUpperCase()} `)})`;
  }
  if (k === "not") {
    const inner = treeSql(tree[1], operand);
    return inner === null ? null : `(NOT ${inner})`;
  }
  if (k === "cmp") {
    const a = operand(tree[2]);
    const b = operand(tree[3]);
    return a === null || b === null ? null : `${a} ${tree[1]} ${b}`;
  }
  if (k === "null") {
    const a = operand(tree[1]);
    return a === null ? null : `${a} IS ${tree[2] ? "NOT " : ""}NULL`;
  }
  if (k === "in") {
    const a = operand(tree[1]);
    const items = tree[2].map(operand);
    return a === null || items.includes(null) ? null : `${a} ${tree[3] ? "NOT " : ""}IN (${items.join(", ")})`;
  }
  if (k === "between") {
    const [a, low, high] = [operand(tree[1]), operand(tree[2]), operand(tree[3])];
    return a === null || low === null || high === null ? null : `${a} ${tree[4] ? "NOT " : ""}BETWEEN ${low} AND ${high}`;
  }
  if (k === "like") {
    const a = operand(tree[1]);
    const p = operand(tree[2]);
    const e = tree[3] ? operand(tree[3]) : "";
    return a === null || p === null || e === null ? null : `${a} ${tree[4] ? "NOT " : ""}LIKE ${p}${e ? ` ESCAPE ${e}` : ""}`;
  }
  return operand(tree);
}

const WORDLIKE = /^[\p{L}\p{N}\p{M}_]+$/u;

function sqliteOperand(o: Node): string | null {
  const k = o[0];
  if (k === "col") return (o[1] !== null && !WORDLIKE.test(o[1]) ? `"${o[1]}".` : o[1] ? `${o[1]}.` : "") + `"${o[2].replace(/"/g, '""')}"`;
  if (k === "num" || k === "numx") return o[1];
  if (k === "str") return sqlQuote(o[1]);
  if (k === "param") return ":" + o[1];
  if (k === "now") return sqlQuote(o[1]);
  if (k === "head") return o[2];
  return null;
}

/** 木の値（|| でつないだ文字・列のない計算）を求めて置き換える。求められなければ ParseError。 */
function settle(tree: Node, values: Record<string, unknown>, clock: boolean): Node {
  if (!Array.isArray(tree)) return tree;
  if (tree[0] === "cat") {
    const items = tree[1].map((o: Node) => (o[0] === "str" ? o[1] : values[o[1]]));
    if (items.some((v: unknown) => v === undefined || v === null)) throw new ParseError("no value");
    return ["str", items.map(String).join("")];
  }
  if (tree[0] === "fn") {
    // 問い直すたびに今の時刻が進むパネル（読んだ表を持っておく）では、始めの時刻で行を減らさない
    if (!clock) throw new ParseError("clock");
    let v: unknown;
    try {
      calc ??= new Database();
      v = calc.run(`SELECT ${tree[1]}`, values).rows[0]?.[0];
    } catch {
      throw new ParseError("function");
    }
    if (typeof v !== "string") throw new ParseError("function");
    return ["now", v];
  }
  // 値の文字・列の名前・演算子は配列でないのでそのまま
  return tree.map((x: Node) => (Array.isArray(x) ? (typeof x[0] === "string" ? settle(x, values, clock) : x.map((y: Node) => settle(y, values, clock))) : x));
}
let calc: Database | null = null;

/** 列のない部分の答え（真 1・偽 0・NULL は null）。値が未入力・計算した時刻を含むときは undefined。 */
function constantOf(tree: Node, values: Record<string, unknown>): 0 | 1 | null | undefined {
  const params: Record<string, ReturnType<typeof plain>> = {};
  const text = treeSql(tree, (o) => {
    if (o[0] === "now") return null;
    if (o[0] === "param") {
      const v = values[o[1]];
      if (v === undefined || v === null) return null;
      params[":" + o[1]] = plain(v);
    }
    return sqliteOperand(o);
  });
  if (text === null) return undefined;
  try {
    const st = scratchDb().prepare(`SELECT CASE WHEN (${text}) THEN 1 WHEN NOT (${text}) THEN 0 END`);
    try {
      if (st.parameterCount) st.bind(params);
      st.step();
      return st.get(0) as 0 | 1 | null;
    } finally {
      st.finalize();
    }
  } catch {
    return undefined;
  }
}

/**
 * 値だけの部分を先に計算して外した木（すべて決まれば 真 1・偽 0・NULL は null）。NULL の部分は AND・OR のどちらからも外してよい:
 * 残りの行は同じか増えるだけ（NOT の中でも、偽の行は減らない）。
 */
function simplify(tree: Node, values: Record<string, unknown>): Node | 0 | 1 | null {
  if (tree[0] === "or" || tree[0] === "and") {
    const stop = tree[0] === "or" ? 1 : 0;
    const items = tree[1].map((t: Node) => simplify(t, values));
    if (items.includes(stop)) return stop;
    const left = items.filter((t: Node | 0 | 1 | null) => Array.isArray(t));
    if (!left.length) return items.includes(null) ? null : stop === 1 ? 0 : 1;
    return left.length === 1 ? left[0] : [tree[0], left];
  }
  if (tree[0] === "not") {
    const inner = simplify(tree[1], values);
    return Array.isArray(inner) ? ["not", inner] : inner === null ? null : inner ? 0 : 1;
  }
  if (columnsOf(tree).length) return tree;
  const v = constantOf(tree, values);
  return v === undefined ? tree : v;
}

// ---- SQL ---------------------------------------------------------------------------------------

/** FROM の表。join: from（最初）・inner・cross（カンマか CROSS JOIN）・left。 */
interface Source {
  alias: string;
  table: string;
  join: "from" | "inner" | "cross" | "left";
  on: Tok[];
  using: boolean;
}

const CLAUSES = new Set(["FROM", "WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "VALUES", "WITH", "SELECT"]);
const JOIN_WORDS = new Set(["JOIN", "INNER", "LEFT", "CROSS", "NATURAL", "RIGHT", "FULL", "OUTER"]);

/** 素直な SELECT 1 つの FROM と WHERE。ほか（WITH・UNION・分からない FROM …）は null。 */
function statement(input: Tok[]): [Source[], Tok[]] | null {
  let toks = input;
  if (toks.length && is(toks[toks.length - 1], "punct", ";")) toks = toks.slice(0, -1);
  if (!toks.length || !is(toks[0], "kw", "SELECT")) return null;
  const marks: [string, number][] = [];
  let depth = 0;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (opens(t)) depth++;
    else if (closes(t)) {
      depth--;
      if (depth < 0) return null;
    } else if (depth === 0) {
      if (is(t, "punct", ";")) return null;
      if (t[0] === "kw" && CLAUSES.has(t[1])) marks.push([t[1], i]);
    }
  }
  if (depth) return null;
  const names = marks.map(([n]) => n);
  if (names[0] !== "SELECT" || names[1] !== "FROM" || names.slice(1).some((n) => ["SELECT", "UNION", "INTERSECT", "EXCEPT", "VALUES", "WITH"].includes(n))) return null;
  if (names.filter((n) => n === "FROM").length > 1 || names.filter((n) => n === "WHERE").length > 1 || (names.includes("WHERE") && names.indexOf("WHERE") !== 2)) return null;
  for (const [n, i] of marks) {
    const after = toks[i + 1] ?? ["", ""];
    if ((n === "GROUP" || n === "ORDER") && !is(after, "kw", "BY")) return null;
    // WINDOW は列の名前のこともある: `WINDOW w AS (` だけが句。
    if (n === "WINDOW" && !((after[0] === "word" || after[0] === "qid") && is(toks[i + 2], "kw", "AS"))) return null;
  }
  const bounds = [...marks.map(([, i]) => i), toks.length];
  const sources = sourcesOf(toks.slice(bounds[1] + 1, bounds[2]));
  if (!sources) return null;
  const where = names.includes("WHERE") ? toks.slice(bounds[2] + 1, bounds[3]) : [];
  return [sources, where];
}

function sourcesOf(toks: Tok[]): Source[] | null {
  const out: Source[] = [];
  let i = 0;
  let join: Source["join"] = "from";
  const n = toks.length;
  const at = (j: number): Tok => toks[j] ?? ["", ""];
  for (;;) {
    const [k, v] = at(i);
    if (k !== "word" && k !== "qid") return null; // 副問い合わせ・括弧の JOIN …
    const name = tokName(k, v);
    i++;
    if (is(at(i), "punct", ".") || is(at(i), "punct", "(")) return null; // main.T、表を返す関数
    let alias = name;
    if (is(at(i), "kw", "AS")) {
      i++;
      if (at(i)[0] !== "word" && at(i)[0] !== "qid") return null;
      alias = tokName(...at(i));
      i++;
    } else if (at(i)[0] === "word" || at(i)[0] === "qid") {
      alias = tokName(...at(i));
      i++;
    }
    if (is(at(i), "kw", "INDEXED") || is(at(i), "kw", "NOT")) return null;
    let on: Tok[] = [];
    let using = false;
    if (is(at(i), "kw", "ON")) {
      i++;
      const start = i;
      let depth = 0;
      while (i < n) {
        const t = toks[i];
        if (opens(t)) depth++;
        else if (closes(t)) depth--;
        else if (depth === 0 && (is(t, "punct", ",") || (t[0] === "kw" && JOIN_WORDS.has(t[1])))) break;
        i++;
      }
      on = toks.slice(start, i);
      if (!on.length) return null;
    } else if (is(at(i), "kw", "USING")) {
      i++;
      if (!is(at(i), "punct", "(")) return null;
      while (i < n && !is(toks[i], "punct", ")")) i++;
      i++;
      using = true;
    }
    if (!out.length && (on.length || using)) return null;
    out.push({ alias, table: name, join, on, using });
    if (i >= n) return out;
    const t = toks[i];
    if (is(t, "punct", ",")) {
      join = "cross";
      i++;
    } else if (is(t, "kw", "JOIN")) {
      join = "inner";
      i++;
    } else if ((is(t, "kw", "INNER") || is(t, "kw", "CROSS")) && is(at(i + 1), "kw", "JOIN")) {
      join = t[1] === "INNER" ? "inner" : "cross";
      i += 2;
    } else if (is(t, "kw", "LEFT")) {
      i++;
      if (is(at(i), "kw", "OUTER")) i++;
      if (!is(at(i), "kw", "JOIN")) return null;
      join = "left";
      i++;
    } else return null; // NATURAL・RIGHT・FULL …
  }
}

// ---- 計画 --------------------------------------------------------------------------------------

/** WHERE（か ON）の、1 つの表の列だけの部分。 */
export interface Part {
  alias: string;
  /** SQLite で読める形（メッセージ用）。 */
  text: string;
  tree: Node;
}

/** target の行を、先に読んだ source の列の値で絞れる結合キー。 */
export interface Key {
  source: string;
  sourceColumn: string;
  target: string;
  targetColumn: string;
  /** IN (SELECT …) の表: どのみち読むので、件数が多くても先に読む。 */
  first?: boolean;
}

export interface Plan {
  /** 別名（fold）→ 表の名前。 */
  tables: Map<string, string>;
  /** SQL が 1 回だけ書く表の別名（その別名のためだけに表を読む）。 */
  own: Set<string>;
  parts: Map<string, Part[]>;
  keys: Key[];
  /** 別名（fold。なしは ""）→ 送らない条件と理由。 */
  kept: Map<string, [string, string][]>;
  /** SQL が書いたとおりの別名。 */
  names: Map<string, string>;
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
};

/**
 * SQL のうちサーバーでできること。tables（fold した名前 → [名前, fold した列名か null]）の表の素直な SELECT でなければ null。
 * clock: NOW()・date('now', …) を今の時刻で計算してよいか。
 */
export function planOf(sql: string, values: Record<string, unknown> = {}, tables: Map<string, [string, Set<string> | null]> = new Map(), clock = true): Plan | null {
  const toks = tokens(sql);
  if (!toks) return null;
  const st = statement(toks);
  if (!st) return null;
  const [sources, where] = st;
  const byAlias = new Map<string, Source>();
  for (const s of sources) {
    if (!tables.has(fold(s.table)) || byAlias.has(fold(s.alias))) return null;
    byAlias.set(fold(s.alias), s);
  }
  const names = new Map([...byAlias].map(([a, s]) => [a, tables.get(fold(s.table))![0]]));
  // 1 回だけ書く表: その FROM だけ（修飾子 T.x は除く）。
  const seen = new Map<string, number>();
  toks.forEach(([k, v], i) => {
    if (k !== "word" && k !== "qid") return;
    const qualifier = is(toks[i + 1], "punct", ".") && !(i && is(toks[i - 1], "punct", "."));
    if (!qualifier) seen.set(fold(tokName(k, v)), (seen.get(fold(tokName(k, v))) ?? 0) + 1);
  });
  const own = new Set([...byAlias].filter(([, s]) => seen.get(fold(s.table)) === 1).map(([a]) => a));
  const nullSide = new Set(sources.filter((s) => s.join === "left").map((s) => fold(s.alias)));
  const plan: Plan = { tables: names, own, parts: new Map(), keys: [], kept: new Map(), names: new Map([...byAlias].map(([a, s]) => [a, s.alias])) };

  const resolve = (c: Node): string | null => {
    if (c[1] !== null) return byAlias.has(fold(c[1])) ? fold(c[1]) : null;
    if (sources.length === 1) return fold(sources[0].alias);
    const found: string[] = [];
    for (const [a, s] of byAlias) {
      const columns = tables.get(fold(s.table))![1];
      if (columns === null) return null;
      if (columns.has(fold(c[2]))) found.push(a);
    }
    return found.length === 1 ? found[0] : null;
  };
  const keep = (alias: string, text: string, why: string) => push(plan.kept, alias, [text, why] as [string, string]);
  /** F IN (SELECT G FROM 表 WHERE …) の部分: 表を先に読んで、G の値で F の表を絞る（結合キー）。その形でなければ false。 */
  const semi = (piece: Tok[], right: string | null): boolean => {
    const found = inSelect(piece);
    if (!found) return false;
    const target = resolve(found.column);
    const st2 = statement(found.inner);
    if (target === null || (right !== null && target !== right) || !st2 || st2[0].length !== 1) return false;
    const [source] = st2[0];
    const [name, columns] = tables.get(fold(source.table)) ?? ["", null];
    const picked = pickedColumn(found.inner);
    const mine = (c: Node) => (c[1] === null || fold(c[1]) === fold(source.alias)) && Boolean(columns?.has(fold(c[2])));
    if (!name || !picked || !mine(picked)) return false;
    const alias = `in ${plan.tables.size}`; // SQL の別名と重ならない（空白つき）
    plan.tables.set(alias, name);
    plan.names.set(alias, source.alias);
    plan.keys.push({ source: alias, sourceColumn: picked[2], target, targetColumn: found.column[2], first: true });
    if (seen.get(fold(source.table)) !== 1) return true;
    plan.own.add(alias);
    // 中の WHERE のうち、その表の列だけの部分もサーバーへ
    for (const inner of parts(st2[1])) {
      try {
        for (const p of flat(settle(new Parser(inner).parse(), values, clock))) {
          const cs = columnsOf(p);
          if (cs.length && cs.every(mine)) push(plan.parts, alias, { alias, text: treeSql(p, sqliteOperand) || tokText(inner), tree: p });
        }
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
        keep(alias, tokText(inner), WHY_PARSE);
      }
    }
    return true;
  };
  const add = (whole: Tok[], right: string | null) => {
    // 全体を囲む括弧は外し、中の AND で分ける
    const piece = unwrap(whole);
    if (piece !== whole) {
      const inner = parts(piece);
      if (inner.length > 1) {
        for (const x of inner) add(x, right);
        return;
      }
    }
    let tree: Node;
    try {
      tree = settle(new Parser(piece).parse(), values, clock);
    } catch (e) {
      if (e instanceof ParseError && semi(piece, right)) return;
      if (!(e instanceof ParseError)) throw e;
      keep("", tokText(piece), WHY_PARSE);
      return;
    }
    for (const p of flat(tree)) {
      const text = treeSql(p, sqliteOperand) || tokText(piece);
      const columns = columnsOf(p);
      if (!columns.length) continue;
      const found = columns.map(resolve);
      if (found.includes(null)) {
        keep("", text, WHY_WHICH);
        continue;
      }
      if (p[0] === "cmp" && p[1] === "=" && p[2][0] === "col" && p[3][0] === "col" && found[0] !== found[1]) {
        const [a, b] = found as string[];
        if (right === null) plan.keys.push({ source: a, sourceColumn: p[2][2], target: b, targetColumn: p[3][2] }, { source: b, sourceColumn: p[3][2], target: a, targetColumn: p[2][2] });
        else if (right === a || right === b) {
          const [other, mine] = b === right ? [a, b] : [b, a];
          plan.keys.push({ source: other, sourceColumn: (other === a ? p[2] : p[3])[2], target: mine, targetColumn: (other === a ? p[3] : p[2])[2] });
        }
        continue;
      }
      if (new Set(found).size !== 1) {
        keep("", text, WHY_TWO);
        continue;
      }
      const alias = found[0]!;
      if (right !== null && alias !== right) keep(alias, text, WHY_ON);
      else if (!own.has(alias)) keep(alias, text, WHY_TWICE);
      else if (right === null && nullSide.has(alias) && !nullRejected(p, values)) keep(alias, text, WHY_NULL);
      else push(plan.parts, alias, { alias, text, tree: p });
    }
  };
  for (const piece of parts(where)) add(piece, null);
  for (const s of sources.slice(1)) {
    // 内部結合の ON は WHERE と同じ。LEFT JOIN の ON は右の表だけを絞る。
    for (const piece of parts(s.on)) add(piece, s.join === "left" ? fold(s.alias) : null);
  }
  return plan;
}

/** 全体を囲む括弧を外した字句（なければそのまま）。 */
function unwrap(toks: Tok[]): Tok[] {
  let out = toks;
  while (out.length > 2 && is(out[0], "punct", "(") && closing(out, 0) === out.length - 1) out = out.slice(1, -1);
  return out;
}

/** at の ( を閉じる ) の番号（なければ -1）。 */
function closing(toks: Tok[], at: number): number {
  let depth = 0;
  for (let i = at; i < toks.length; i++) {
    depth += Number(is(toks[i], "punct", "(")) - Number(is(toks[i], "punct", ")"));
    if (!depth) return i;
  }
  return -1;
}

/** i から始まる「列」か「別名.列」と、その次の番号。 */
function columnAt(toks: Tok[], i: number): [Node, number] | null {
  const name = (t: Tok | undefined) => t !== undefined && (t[0] === "word" || t[0] === "qid");
  if (!name(toks[i])) return null;
  if (is(toks[i + 1], "punct", ".")) return name(toks[i + 2]) ? [["col", tokName(...toks[i]), tokName(...toks[i + 2])], i + 3] : null;
  return [["col", null, tokName(...toks[i])], i + 1];
}

/** 字句が `F IN (SELECT …)` だけなら、F と中の SELECT。 */
function inSelect(toks: Tok[]): { column: Node; inner: Tok[] } | null {
  const c = columnAt(toks, 0);
  if (!c) return null;
  const [column, i] = c;
  if (!is(toks[i], "kw", "IN") || !is(toks[i + 1], "punct", "(") || !is(toks[i + 2], "kw", "SELECT") || closing(toks, i + 1) !== toks.length - 1) return null;
  return { column, inner: toks.slice(i + 2, -1) };
}

/** `SELECT [DISTINCT] 列 FROM …` の列（1 つの列そのものでなければ null）。 */
function pickedColumn(toks: Tok[]): Node | null {
  const at = is(toks[1], "kw", "DISTINCT") || is(toks[1], "kw", "ALL") ? 2 : 1;
  const c = columnAt(toks, at);
  return c && is(toks[c[1]], "kw", "FROM") ? c[0] : null;
}

/** 行をまとめる関数（ある SQL は、先に行を減らすと残りの行の値が変わる）。 */
const AGGREGATES = new Set(["count", "sum", "total", "avg", "min", "max", "group_concat", "string_agg", "json_group_array", "json_group_object", "median", "stddev"]);

/** 結果の列（fold した名前）→ それが表の列そのもののとき [結果の名前, 表の名前, 表の列]、ほかは null。 */
export type Outputs = Map<string, [string, string, string] | null>;

/**
 * 1 行が表の行の組そのものの SQL（素直な SELECT 1 つ。まとめる関数・GROUP BY・窓関数・LIMIT なし。どの表も 1 回だけ）の、結果の列。
 * この形なら、結果を表の列の範囲で絞るのと、表をその範囲だけ読んでから問うのとが同じになる。ほかの形は null。
 */
export function outputsOf(sql: string, tables: { name: string; columns: Column[] }[]): Outputs | null {
  const toks = tokens(sql);
  const st = toks && statement(toks);
  if (!toks || !st || gathers(toks)) return null;
  const named = (t: Tok | undefined) => t !== undefined && (t[0] === "word" || t[0] === "qid");
  const uses = (name: string) => toks.filter((t, i) => named(t) && fold(tokName(...t)) === fold(name) && !is(toks[i + 1], "punct", ".")).length;
  const sources = st[0].map((s) => ({ alias: fold(s.alias), table: tables.find((t) => fold(t.name) === fold(s.table)) }));
  if (sources.some((s) => !s.table || uses(s.table.name) !== 1)) return null;

  const out: Outputs = new Map();
  // 同じ名前の列が 2 つあって別のものなら、どちらを指すか決めない
  const put = (name: string, source: [string, string] | null) => {
    const had = out.get(fold(name));
    const same = !out.has(fold(name)) || (had && source && had[1] === source[0] && had[2] === source[1]);
    out.set(fold(name), source && same ? [name, ...source] : null);
  };
  const star = (alias: string | null) => {
    for (const s of sources) if (alias === null || s.alias === alias) for (const c of s.table!.columns) put(c.name, [s.table!.name, c.name]);
  };
  const add = (item: Tok[]) => {
    if (item.length === 1 && is(item[0], "other", "*")) return star(null);
    if (item.length === 3 && named(item[0]) && is(item[1], "punct", ".") && is(item[2], "other", "*")) return star(fold(tokName(...item[0])));
    const last = item[item.length - 1];
    if (!named(last)) return;
    const at = columnAt(item, 0);
    const rest = at ? item.slice(at[1]) : null;
    // 列そのもの: 「列」「列 別名」「列 AS 別名」。ほかは計算
    if (!at || !rest || (rest.length && !(rest.length === 1 || (rest.length === 2 && is(rest[0], "kw", "AS"))))) return put(tokName(...last), null);
    const [, qualifier, column] = at[0] as [string, string | null, string];
    const found = sources.filter((s) => qualifier === null || s.alias === fold(qualifier))
      .flatMap((s) => s.table!.columns.filter((c) => fold(c.name) === fold(column)).map((c): [string, string] => [s.table!.name, c.name]));
    put(rest.length ? tokName(...last) : column, found.length === 1 ? found[0] : null);
  };
  let depth = 0;
  let item: Tok[] = [];
  for (const t of toks.slice(is(toks[1], "kw", "DISTINCT") || is(toks[1], "kw", "ALL") ? 2 : 1)) {
    depth += Number(is(t, "punct", "(")) - Number(is(t, "punct", ")"));
    const from = !depth && is(t, "kw", "FROM");
    if (from || (!depth && is(t, "punct", ","))) {
      add(item);
      item = [];
    } else item.push(t);
    if (from) break;
  }
  return out;
}

/** 行をまとめる・数えて切る SQL か（外側の SELECT の GROUP BY・HAVING・WINDOW・LIMIT・まとめる関数・OVER。副問い合わせの中は見ない）。 */
function gathers(toks: Tok[]): boolean {
  const inner: boolean[] = []; // 開いている括弧ごとに、副問い合わせか
  return toks.some((t, i) => {
    if (is(t, "punct", "(")) inner.push(is(toks[i + 1], "kw", "SELECT") || is(toks[i + 1], "kw", "WITH"));
    else if (is(t, "punct", ")")) inner.pop();
    if (inner.includes(true)) return false;
    if (t[0] === "kw") return !inner.length && ["GROUP", "HAVING", "WINDOW", "LIMIT"].includes(t[1]);
    return t[0] === "word" && is(toks[i + 1], "punct", "(") && (AGGREGATES.has(t[1].toLowerCase()) || t[1].toUpperCase() === "OVER");
  });
}

/** 行を選ぶ条件（WHERE・ON・HAVING。副問い合わせの中も）に、この列の名前があるか。 */
export function conditioned(sql: string, column: string): boolean {
  const toks = tokens(sql);
  if (!toks) return false;
  const stack = [false];
  for (const t of toks) {
    const top = stack.length - 1;
    if (is(t, "punct", "(")) stack.push(stack[top]);
    else if (is(t, "punct", ")")) {
      if (top) stack.pop();
    } else if (["WHERE", "ON", "HAVING"].some((k) => is(t, "kw", k))) stack[top] = true;
    else if (["SELECT", "FROM", "JOIN", "GROUP", "ORDER", "LIMIT", "WINDOW", "UNION", "INTERSECT", "EXCEPT"].some((k) => is(t, "kw", k))) stack[top] = false;
    else if ((t[0] === "word" || t[0] === "qid") && stack[top] && fold(tokName(...t)) === fold(column)) return true;
  }
  return false;
}

/** 字句に、この列の名前があるか。 */
export const mentions = (text: string, column: string) => (tokens(text) ?? []).some((t) => (t[0] === "word" || t[0] === "qid") && fold(tokName(...t)) === fold(column));

let scratch: InstanceType<ReturnType<typeof sqlite>["oo1"]["DB"]> | null = null;
function scratchDb() {
  if (!scratch) scratch = new (sqlite().oo1.DB)(":memory:", "c");
  return scratch;
}

/** 表の列がすべて NULL（LEFT JOIN が足す、結合する行がない行）のとき、その部分が真にならないか。 */
export function nullRejected(tree: Node, values: Record<string, unknown>): boolean {
  const params: Record<string, ReturnType<typeof plain>> = {};
  const text = treeSql(tree, (o) => {
    if (o[0] === "col" || o[0] === "head") return "NULL";
    if (o[0] === "param") {
      const v = values[o[1]];
      if (v === undefined || v === null) return null;
      params[":" + o[1]] = plain(v);
    }
    return sqliteOperand(o);
  });
  if (text === null) return false;
  try {
    const db = scratchDb();
    const st = db.prepare(`SELECT CASE WHEN (${text}) THEN 1 ELSE 0 END`);
    try {
      if (st.parameterCount) st.bind(params);
      st.step();
      return st.get(0) === 0;
    } finally {
      st.finalize();
    }
  } catch {
    return false;
  }
}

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
  /** SQL での別名（fold。計画になければ ""）。 */
  alias: string;
  info: LayerInfo | null;
  /** レイヤーの情報を読めなかった理由。 */
  problem: string;
  fields: Map<string, [string, string]>;
  /** すべての列（SQL が SHAPE を読めば SHAPE も）。 */
  columns: Column[];
  /** SQL が読む列（fold）。null は全部。 */
  wanted: Set<string> | null;
  pushed: string[];
  kept: [string, string][];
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

/**
 * 表（PC の表は reader、Esri の表は readEsri で読む）を SQL のために読む計画: レイヤーの情報、読む列、送る条件と順。
 * SQL の誤りはここで AnalysisError（何も読む前）。
 */
export async function prepareReads(client: Client, prepared: [Table, LocalReader | null][], sql: string, opt: PrepareOptions = {}): Promise<Reading> {
  const values = opt.values ?? {};
  const conditions = opt.conditions ?? {};
  const minutes = opt.cacheMinutes ?? 0;
  const reads: TableRead[] = prepared.map(([table, reader]) => ({
    table, reader, alias: "", info: null, problem: "", fields: new Map(), columns: [], wanted: null, pushed: [], kept: [], count: null, keys: [], refused: false,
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
  if (reads.every((r) => r.columns.length && !r.problem)) used = usedColumns(sql, new Map(reads.map((r) => [r.table.name, r.columns])), values);
  const known = new Map(reads.map((r) => [fold(r.table.name), [r.table.name, r.columns.length ? new Set(r.columns.map((c) => fold(c.name))) : null] as [string, Set<string> | null]]));
  const plan = planOf(sql, values, known, opt.clock ?? true);
  const aliasOf = new Map(plan ? [...plan.own].map((a) => [plan.tables.get(a)!, a]) : []);
  for (const r of reads) {
    if (plan) {
      const mine = [...plan.tables].filter(([, t]) => t === r.table.name).map(([a]) => a);
      r.kept = mine.flatMap((a) => plan.kept.get(a) ?? []);
    }
    if (!isEsri(r) || !r.info) continue;
    let rowid = false;
    if (used) {
      r.wanted = used.get(fold(r.table.name)) ?? new Set();
      const names = new Set(r.columns.map((c) => fold(c.name)));
      rowid = [...r.wanted].some((w) => ROWID.has(w) && !names.has(w));
    }
    const a = aliasOf.get(r.table.name);
    if (!plan || a === undefined) continue;
    r.alias = a;
    if (rowid) {
      r.kept.push(...(plan.parts.get(a) ?? []).map((p) => [p.text, WHY_ROWID] as [string, string]));
      continue;
    }
    for (const p of plan.parts.get(a) ?? []) {
      const [text, why] = esriText(p, r.fields, values);
      if (text) r.pushed.push(text);
      else r.kept.push([p.text, why]);
    }
    r.keys = plan.keys.filter((k) => k.target === a);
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
  // IN (SELECT …) の表で、ほかの表のキーで減らないものは先に（どのみち全部読む）
  const firsts = new Set(plan ? plan.keys.filter((k) => k.first).map((k) => plan.tables.get(k.source)!) : []);
  const early = (r: TableRead) => Number(firsts.has(r.table.name) && !r.keys.length);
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
    const x = { table: t, columns: got.columns, rows: got.rows, note: noteOf(r, key, span, got.columns, notes) };
    read.set(t.name, x);
    out.push(x);
  }
  return out;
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
  if (!plan) lines.push("・SQL の FROM・WHERE を読めないので、条件と結合キーはサーバーへ送らない（WITH・UNION・副問い合わせの FROM など）。", "");
  else if (!reading.compiled) lines.push("・読む列は決められない（全部の列を読む）。", "");
  const names = plan ? plan.names : new Map<string, string>();
  reading.tables.forEach((r, n) => {
    const i = n + 1;
    const t = r.table;
    const title = t.title && t.title !== t.name ? `${t.name}（${t.title}）` : t.name;
    const shown = names.get(r.alias) ?? r.alias;
    const alias = r.alias && fold(shown) !== fold(t.name) ? `  SQL では ${shown}` : "";
    lines.push(`${i}. ${title}${alias}`);
    if (!isEsri(r)) lines.push(`   ${r.reader!.label ?? "このページの中の表"}（サーバーには聞かない）`);
    else if (!r.info) lines.push(`   レイヤーの情報を読めない: ${r.problem}`);
    else {
      const b = base(t, conditions[t.name] ?? "") ?? [];
      const where = [...b, ...r.pushed.map((p) => `(${p})`)].join(" AND ") || (r.keys.length ? "なし（結合キーだけ）" : "なし（すべての行）");
      if (r.count !== null) lines.push(`   件数: ${fmt(r.count)} 行（サーバーの答え）${r.count > limit ? `。上限 ${fmt(limit)} 行を超える（条件で絞る）` : ""}`);
      lines.push(`   サーバーへ送る WHERE: ${where}`);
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
