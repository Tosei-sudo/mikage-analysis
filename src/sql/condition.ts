// SQL の条件（WHERE・ON の部分）を木に読み、値だけの部分を計算する。読み込みの計画（plan.ts）と SQL の組み立て（tree.ts）が使う。DOM なし。
import { addAoi } from "./aoi";
import { Database, addShapes, asOf, plain, sqlite } from "./engine";
import { Tok, is, sqlQuote, tokName } from "./text";

/** 数の書き方（素直な 10 進）。 */
export const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)$/;

/** 計算してから送ってよい関数（同じ引数なら同じ答え。今の時刻は 1 日の幅で吸収する）。 */
const CONSTANT_FUNCTIONS = new Set(["now", "date", "datetime", "time", "strftime", "substr", "substring", "coalesce", "ifnull", "nullif", "trim", "replace", "printf", "format"]);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Node = any[];

export const opens = (t: Tok) => is(t, "punct", "(") || is(t, "kw", "CASE");
export const closes = (t: Tok) => is(t, "punct", ")") || is(t, "kw", "END");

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

export class ParseError extends Error {}

const selects = (t: Tok) => is(t, "kw", "SELECT") || is(t, "kw", "WITH") || is(t, "kw", "VALUES");

/** strftime の書式 → 日時の文字（YYYY-MM-DD HH:MM:SS）の頭の文字数。 */
const FORMATS: Record<string, number> = { "%Y": 4, "%Y-%m": 7, "%Y-%m-%d": 10, "%Y-%m-%d %H": 13, "%Y-%m-%d %H:%M": 16, "%Y-%m-%d %H:%M:%S": 19 };

/**
 * 比較・IN・BETWEEN・LIKE・IS [NOT] NULL・IN_AOI(…)・形の条件（ST_INTERSECTS・ST_NEAR・ST_DISTANCE_KM(…) <= km）・AND・OR・NOT・括弧の条件を木に。ほかは ParseError。
 * sub: 式の中の副問い合わせ（開き括弧の字句）を木に（["late", 番号, "value" か "list"] か、決まった値）。なければ ParseError。
 */
export class Parser {
  i = 0;
  constructor(public toks: Tok[], private sub: ((open: Tok, list: boolean) => Node) | null = null) {}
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
  /** 副問い合わせの括弧（いまの字句が開き括弧）。 */
  query(list: boolean): Node {
    const open = this.peek();
    if (!this.sub) throw new ParseError("subquery");
    let depth = 0;
    do {
      const t = this.peek();
      if (!t[0]) throw new ParseError("subquery");
      depth += Number(is(t, "punct", "(")) - Number(is(t, "punct", ")"));
      this.i++;
    } while (depth);
    return this.sub(open, list);
  }
  predicate(): Node {
    if (this.is("punct", "(") && !selects(this.peek(1))) {
      this.i++;
      const tree = this.or();
      this.take("punct", ")");
      return tree;
    }
    if (this.called("IN_AOI")) return this.aoi();
    if (this.called("ST_INTERSECTS") || this.called("ST_NEAR")) return this.near();
    if (this.called("ST_DISTANCE_KM")) {
      const [a, b] = this.shapes(2);
      return within(a, b, this.is("op") ? this.take("op") : "", this.operand());
    }
    const left = this.operand();
    if (this.is("op")) {
      const op = this.take("op");
      if (this.called("ST_DISTANCE_KM")) {
        const [a, b] = this.shapes(2);
        return within(a, b, FLIP[op] ?? op, left);
      }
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
      if (this.is("punct", "(") && selects(this.peek(1))) return ["in", left, [this.query(true)], negated];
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
  /** いまの字句が関数 name( か。 */
  private called(name: string): boolean {
    return this.is("word") && this.peek()[1].toUpperCase() === name && is(this.peek(1), "punct", "(");
  }
  /** 関数の引数（いまの字句が関数の名前）。 */
  private args(): Node[] {
    this.i += 2;
    const out = [this.operand()];
    while (this.is("punct", ",")) {
      this.i++;
      out.push(this.operand());
    }
    this.take("punct", ")");
    return out;
  }
  private shapes(count: number): Node[] {
    const out = this.args();
    if (out.length !== count) throw new ParseError("arguments");
    return out;
  }
  /** ST_INTERSECTS(形, 形)・ST_NEAR(形, 形, km)（= 1・= 0・<> 0・> 0 が付いてもよい）: ["near", 形, 形, km, "" か "near"]。 */
  private near(): Node {
    const how = this.called("ST_NEAR") ? "near" : "";
    const [a, b, km] = this.shapes(how ? 3 : 2);
    const tree: Node = ["near", a, b, km ?? ["num", "0"], how];
    if (!this.is("op")) return tree;
    const op = this.take("op");
    const n = this.take("num");
    if (["=", "=="].includes(op) && (n === "1" || n === "0")) return n === "1" ? tree : ["not", tree];
    if (["<>", "!=", ">"].includes(op) && n === "0") return tree;
    throw new ParseError("near");
  }
  /** IN_AOI(形状, 並び[, km])・IN_AOI(経度, 緯度, 並び[, km])（= 1・= 0 が付いてもよい）: ["aoi", 形状か経度, 緯度か null, 並び, km か null]。 */
  aoi(): Node {
    const args = this.args();
    if (args.length < 2 || args.length > 4) throw new ParseError("IN_AOI");
    const lonlat = args.length === 4 || (args.length === 3 && args[1][0] === "col");
    const tree: Node = lonlat ? ["aoi", args[0], args[1], args[2], args[3] ?? null] : ["aoi", args[0], null, args[1], args[2] ?? null];
    if (!this.is("op")) return tree;
    this.take("op", this.is("op", "==") ? "==" : "=");
    const answer = this.take("num");
    if (answer !== "1" && answer !== "0") throw new ParseError("IN_AOI");
    return answer === "1" ? tree : ["not", tree];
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
  /**
   * 関数: 日付の列の頭（substr(F, 1, 7)・date(F)・strftime('%Y-%m', F)）は ["head", 列, 文字, 列を除いた形, 文字数]、
   * NULL を値にする COALESCE(F, 値)・IFNULL は ["coal", 列, 値]、列のない計算は ["fn", 文字]。ほかは ParseError。
   */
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
        && rest[3][0] === "num" && /^\d+$/.test(rest[3][1]) && Number(rest[3][1]) >= 4;
      if (last?.[0] === "word" || last?.[0] === "qid") {
        const column: Node = ["col", dotted ? tokName(...args[0]) : null, tokName(...last)];
        if (whole || head) return ["head", column, tokText(all), `${whole ? "date" : "substr"}(${tokText(rest)})`, whole ? 10 : Number(rest[3][1])];
        if ((name === "coalesce" || name === "ifnull") && is(rest[0], "punct", ",")) {
          const inner = new Parser(rest.slice(1));
          const value = inner.primary();
          if (inner.i === rest.length - 1 && ["str", "num", "param"].includes(value[0])) return ["coal", column, value];
        }
      }
    }
    if (name === "strftime" && args[0]?.[0] === "str" && is(args[1], "punct", ",")) {
      const size = FORMATS[args[0][1].slice(1, -1)];
      const at = is(args[3], "punct", ".") ? 4 : 2;
      const [first, last] = [args[2], args[at]];
      if (size && args.length === at + 1 && [first, last].every((t) => t?.[0] === "word" || t?.[0] === "qid"))
        return ["head", ["col", at === 4 ? tokName(...first) : null, tokName(...last)], tokText(all), `strftime(${args[0][1]})`, size];
    }
    all.forEach((t, i) => {
      const called = t[0] === "word" && is(all[i + 1], "punct", "(") && CONSTANT_FUNCTIONS.has(t[1].toLowerCase());
      if (!called && !["str", "num", "param"].includes(t[0]) && !is(t, "op", "||") && !(t[0] === "punct" && "(),".includes(t[1])) && !(t[0] === "other" && "+-*/".includes(t[1]))) throw new ParseError("function");
    });
    return ["fn", tokText(all)];
  }
  primary(): Node {
    const [kind, value] = this.peek();
    if (kind === "punct" && value === "(" && selects(this.peek(1))) return this.query(false);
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

const FLIP: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
/** ST_DISTANCE_KM(形, 形) op km: 近いほうを選ぶもの（<・<=・=）だけ ["near", 形, 形, km, op]。 */
function within(a: Node, b: Node, op: string, km: Node): Node {
  if (!["<", "<=", "=", "=="].includes(op)) throw new ParseError("distance");
  return ["near", a, b, km, op === "==" ? "=" : op];
}

/** ["num", 文字]（素直な 10 進。先頭の . は 0.）か ["numx", 文字]（1e3・0x1F …）。 */
function numberOf(text: string): Node {
  if (NUMBER.test(text)) return ["num", text.startsWith(".") ? "0" + text : text];
  return ["numx", text];
}

/** 木の列。key は結合キー（tree.ts: この列の値が、ほかの表の列の値のどれか）。 */
export function columnsOf(tree: Node): Node[] {
  switch (tree[0]) {
    case "col": return [tree];
    case "head": case "key": return [tree[1]];
    case "coal": return columnsOf(tree[1]);
    case "or": case "and": return tree[1].flatMap(columnsOf);
    case "not": return columnsOf(tree[1]);
    case "cmp": return [...columnsOf(tree[2]), ...columnsOf(tree[3])];
    case "null": return columnsOf(tree[1]);
    case "in": return [...columnsOf(tree[1]), ...tree[2].flatMap(columnsOf)];
    case "between": return [...columnsOf(tree[1]), ...columnsOf(tree[2]), ...columnsOf(tree[3])];
    case "like": return [...columnsOf(tree[1]), ...columnsOf(tree[2]), ...(tree[3] ? columnsOf(tree[3]) : [])];
    case "aoi": return aoiArgs(tree).flatMap(columnsOf);
    case "near": return [...columnsOf(tree[1]), ...columnsOf(tree[2]), ...columnsOf(tree[3])];
    default: return [];
  }
}

/** IN_AOI の引数（書いてあるものだけ）。 */
const aoiArgs = (p: Node): Node[] => p.slice(1).filter((o: Node | null) => o !== null);

/** 木の AND の部分（AND を囲む括弧の中も）。 */
export const flat = (tree: Node): Node[] => (tree[0] === "and" ? tree[1].flatMap(flat) : [tree]);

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
  if (k === "aoi") {
    const args = aoiArgs(tree).map(operand);
    return args.includes(null) ? null : `IN_AOI(${args.join(", ")})`;
  }
  if (k === "near") {
    const [a, b, km] = [operand(tree[1]), operand(tree[2]), operand(tree[3])];
    if (a === null || b === null || km === null) return null;
    return tree[4] === "" ? `ST_INTERSECTS(${a}, ${b})` : tree[4] === "near" ? `ST_NEAR(${a}, ${b}, ${km})` : `ST_DISTANCE_KM(${a}, ${b}) ${tree[4]} ${km}`;
  }
  return operand(tree);
}

const WORDLIKE = /^[\p{L}\p{N}\p{M}_]+$/u;

export function sqliteOperand(o: Node): string | null {
  const k = o[0];
  if (k === "col") return (o[1] !== null && !WORDLIKE.test(o[1]) ? `"${o[1]}".` : o[1] ? `${o[1]}.` : "") + `"${o[2].replace(/"/g, '""')}"`;
  if (k === "num" || k === "numx") return o[1];
  if (k === "str") return sqlQuote(o[1]);
  if (k === "param") return ":" + o[1];
  if (k === "now") return sqlQuote(o[1]);
  if (k === "head") return o[2];
  if (k === "coal") {
    const [a, b] = [sqliteOperand(o[1]), sqliteOperand(o[2])];
    return a === null || b === null ? null : `COALESCE(${a}, ${b})`;
  }
  return null;
}

/**
 * 位置の条件（["near", …]）の km の値。決まらなければ null（列・未入力・計算。ST_DISTANCE_KM(…) <= '10' は、数と文字の比較で
 * どの行も真なので、文字の値も）。
 */
export function nearKm(p: Node, values: Record<string, unknown>): number | null {
  const [, , , o, how] = p;
  const v = o[0] === "num" ? Number(o[1]) : o[0] === "param" ? values[o[1]] : null;
  const km = how === "near" && typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof km === "number" && Number.isFinite(km) ? km : null;
}

/** 木に、種類 kind の部分があるか。 */
export function has(tree: Node, kind: string): boolean {
  return Array.isArray(tree) && (tree[0] === kind || tree.some((x) => Array.isArray(x) && has(x, kind)));
}

/** 条件（比較・IN・BETWEEN・LIKE・IS NULL）の 1 つ 1 つを置き換える（f に、NOT の中でないか。f が null を返したら全体が null）。 */
export function each(tree: Node, f: (p: Node, positive: boolean) => Node | null, positive = true): Node | null {
  if (tree[0] === "or" || tree[0] === "and") {
    const items = tree[1].map((t: Node) => each(t, f, positive));
    return items.includes(null) ? null : [tree[0], items];
  }
  if (tree[0] === "not") {
    const inner = each(tree[1], f, !positive);
    return inner && ["not", inner];
  }
  return f(tree, positive);
}

/** 条件の、比べるもの（列・値・関数）。 */
export const operands = (p: Node): Node[] => {
  switch (p[0]) {
    case "in": return [p[1], ...p[2]];
    case "cmp": return [p[2], p[3]];
    case "between": return [p[1], p[2], p[3]];
    case "like": return [p[1], p[2], ...(p[3] ? [p[3]] : [])];
    case "null": return [p[1]];
    case "aoi": return aoiArgs(p);
    case "near": return p[4] === "" ? [p[1], p[2]] : [p[1], p[2], p[3]];
    default: return [];
  }
};

/** 条件の、比べるものを置き換える。 */
export function mapOperands(p: Node, f: (o: Node) => Node): Node {
  switch (p[0]) {
    case "cmp": return ["cmp", p[1], f(p[2]), f(p[3])];
    case "in": return ["in", f(p[1]), p[2].map(f), p[3]];
    case "between": return ["between", f(p[1]), f(p[2]), f(p[3]), p[4]];
    case "like": return ["like", f(p[1]), f(p[2]), p[3] && f(p[3]), p[4]];
    case "null": return ["null", f(p[1]), p[2]];
    case "aoi": return ["aoi", ...p.slice(1).map((o: Node | null) => o && f(o))];
    case "near": return ["near", f(p[1]), f(p[2]), p[4] === "" ? p[3] : f(p[3]), p[4]];
    default: return p;
  }
}

/**
 * COALESCE(F, 値) の条件を、F の条件に直す: 値で真なら F が NULL の行も残し、偽なら NOT の中では NULL でないことも見る（どちらも同じ答え）。
 * COALESCE の答えには列の型がない: F と同じ種類（kind）の値と比べるときだけ。直せなければ null。
 */
export function opened(tree: Node, values: Record<string, unknown>, kind: (column: Node) => string): Node | null {
  return each(tree, (p, positive) => {
    const all = operands(p);
    const coal = all.filter((o) => o[0] === "coal");
    if (!coal.length) return p;
    const [c] = coal;
    if (coal.length > 1 || c[1][0] !== "col") return null;
    const k = kind(c[1]);
    const same = (o: Node) => o === c || (o[0] === "param" ? typeof values[o[1]] === (k === "text" ? "string" : "number") : o[0] === (k === "text" ? "str" : "num"));
    if (!k || (p[0] !== "null" && !all.every(same)) || (p[0] === "like" && k !== "text")) return null;
    const put = (x: Node) => mapOperands(p, (o) => (o === c ? x : o));
    const v = constantOf(put(c[2]), values);
    if (v === undefined) return null;
    const plain = put(c[1]);
    // F が NULL なら値の答え、NULL でなければ IS NULL は偽・IS NOT NULL は真
    if (p[0] === "null") return (v === 1) !== p[2] ? plain : [p[2] ? "or" : "and", [["null", c[1], false], ["null", c[1], true]]];
    return v === 1 ? ["or", [plain, ["null", c[1], false]]] : v === 0 && !positive ? ["and", [plain, ["null", c[1], true]]] : plain;
  });
}

/** NOW() などを計算してよいか（true は今の時刻で、数はその時刻（ms）で）。 */
export type Clock = boolean | number;

/** 木の値（|| でつないだ文字・列のない計算）を求めて置き換える。求められなければ ParseError。 */
export function settle(tree: Node, values: Record<string, unknown>, clock: Clock): Node {
  if (!Array.isArray(tree)) return tree;
  if (tree[0] === "cat") {
    const items = tree[1].map((o: Node) => (o[0] === "str" ? o[1] : values[o[1]]));
    if (items.some((v: unknown) => v === undefined || v === null)) throw new ParseError("no value");
    return ["str", items.map(String).join("")];
  }
  if (tree[0] === "fn") {
    // 問い直すたびに今の時刻が進むパネル（読んだ表を持っておく）では、始めの時刻で行を減らさない
    if (clock === false) throw new ParseError("clock");
    let v: unknown;
    try {
      calc ??= new Database();
      const db = calc;
      v = asOf(clock === true ? null : clock, () => db.run(`SELECT ${tree[1]}`, values).rows[0]?.[0]);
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
export function constantOf(tree: Node, values: Record<string, unknown>): 0 | 1 | null | undefined {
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
export function simplify(tree: Node, values: Record<string, unknown>): Node | 0 | 1 | null {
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
  // 並びが空の IN_AOI は、どの行も真
  if (tree[0] === "aoi" && blank(tree[3], values)) return 1;
  if (columnsOf(tree).length) return tree;
  const v = constantOf(tree, values);
  return v === undefined ? tree : v;
}

const blank = (o: Node, values: Record<string, unknown>): boolean =>
  o[0] === "str" ? !o[1].trim() : o[0] === "param" && values[o[1]] !== undefined && values[o[1]] !== null && !String(values[o[1]]).trim();

let scratch: InstanceType<ReturnType<typeof sqlite>["oo1"]["DB"]> | null = null;
function scratchDb() {
  if (!scratch) {
    scratch = new (sqlite().oo1.DB)(":memory:", "c");
    addAoi(scratch);
    addShapes(scratch);
  }
  return scratch;
}

/** 表の列がすべて NULL（LEFT JOIN が足す、結合する行がない行）のとき、その部分が真にならないか。 */
export function nullRejected(tree: Node, values: Record<string, unknown>): boolean {
  const params: Record<string, ReturnType<typeof plain>> = {};
  const text = treeSql(tree, (o) => {
    if (o[0] === "col" || o[0] === "head") return "NULL";
    if (o[0] === "late") return o[2] === "value" ? "1" : null; // どの値と比べても NULL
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
