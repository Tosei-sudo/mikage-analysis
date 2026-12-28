// SPARQL の書き間違いの場所と理由（DOM なし）。Oxigraph の誤りの文は、英語の「expected one of …」で、場所も先へずれる（打ちかけの
// 語の長さだけ）。よくある間違い（SQL の書き方・括弧・接頭辞・? の付け忘れ …）は自分で見つけて、日本語で言う。
// 誤りがあると分かった文だけに使う（正しい文に使うと、正しい書き方を誤りと言うことがある）。
import { KIND_NAME } from "./names";
import { type Token, tokens } from "./query";
import { SPARQL_FUNCTIONS, SPARQL_KEYWORDS, SPARQL_OTHERS } from "./words";

export interface Trouble {
  /** 文の中の位置（文字）。 */
  at: number;
  word: string;
  why: string;
}

const AGGREGATES = new Set(["COUNT", "SUM", "AVG", "MIN", "MAX", "SAMPLE", "GROUP_CONCAT"]);
const FUNCTIONS = new Set(SPARQL_FUNCTIONS.map((f) => f.toUpperCase()));
const WORDS = new Set([...SPARQL_KEYWORDS, ...SPARQL_OTHERS, ...FUNCTIONS].map((k) => k.toUpperCase()));
const PREFIXES = new Set(["rdf", "rdfs", "xsd", "種類", "関係", "属性", "行", ...Object.values(KIND_NAME)]);
/** SQL の語 → SPARQL での書き方。 */
const SQL_WORDS = new Map(Object.entries({
  AND: "&& と書く", OR: "|| と書く", LIKE: "CONTAINS・REGEX で書く", IS: "BOUND・OPTIONAL で書く", BETWEEN: ">= と <= で書く",
  JOIN: "結合は不要。関係: でつなぐ", ON: "結合は不要。関係: でつなぐ", CASE: "IF で書く", TOP: "文の終わりに LIMIT 行数 と書く",
}));
const CLOSE: Record<string, string> = { "{": "}", "(": ")", "[": "]" };
const COMPARE = new Set(["=", "!=", "<", ">", "<=", ">=", "&&", "||"]);

const NAMED = "変数は ?名前 のように ? を付ける";
const WHOLE = "計算は (式 AS ?名前) のように ( ) で囲む";

/** 書いたままの形。 */
const raw = (t: Token) => (t.k === "var" ? `?${t.v}` : t.k === "iri" ? `<${t.v}>` : t.v);
const say = (t: Token, why: string, word = raw(t)): Trouble => ({ at: t.at, word, why });

/** 引用符・コメントの外の、全角の空白と記号。 */
function wide(text: string): Trouble | null {
  for (const m of text.matchAll(/#[^\n]*|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|<[^<>\s]*>|([　，．；（）｛｝＝＜＞？“”‘’])/g)) {
    if (m[1]) return { at: m.index, word: m[1] === "　" ? "全角の空白" : m[1], why: "全角の空白・記号は半角で書く" };
  }
  return null;
}

/** 括弧の組が合わない所。 */
function brackets(toks: Token[]): Trouble | null {
  const open: Token[] = [];
  for (const [i, t] of toks.entries()) {
    if (t.k !== "punct") continue;
    if (CLOSE[t.v]) open.push(t);
    else if ("})]".includes(t.v)) {
      const last = open.pop();
      // 組になる始まりが外にあれば、内側の閉じ忘れ。なければ、この括弧が余分
      if (last && CLOSE[last.v] !== t.v) return open.some((o) => CLOSE[o.v] === t.v) ? say(last, "括弧の閉じ忘れ") : say(t, "括弧が 1 つ多い");
      if (!last) return say(t, "括弧が 1 つ多い");
      if (!open.length && t.v === "}" && toks[i + 1]?.v === ";") return say(toks[i + 1], "文の終わりの ; は不要");
    }
  }
  return open.length ? say(open[open.length - 1], "括弧の閉じ忘れ") : null;
}

/** 前の語とつながっている（道の / | ^ ! と、型の ^^ の後）。 */
const joined = (was: Token | undefined) => was?.k === "punct" && ["/", "|", "^", "!", "^^"].includes(was.v);
/** 3 つ組の区切り（. か ;）を忘れて続けた所: 4 つ目の語。道（a/b・(a|b)・^a）は 1 つと数える。括弧の組が合っている文で使う。 */
function missingEnd(toks: Token[]): Trouble | null {
  /** 括弧ごとの、書いた語の数・書ける語の数（3 つ組でない所は Infinity）・区切りの後の最初の語。 */
  interface Place { n: number; most: number; first?: Token }
  const outside: Place[] = [];
  let here: Place = { n: 0, most: Infinity };
  let word = "";
  for (const [i, t] of toks.entries()) {
    const was = toks[i - 1];
    if (t.k === "punct") {
      if (CLOSE[t.v]) {
        // 3 つ組の中の ( は道の始まり、[ は名前のない相手。どちらも 1 つと数える
        if (t.v !== "{" && here.most !== Infinity && !joined(was)) here.n++;
        outside.push(here);
        here = { n: 0, most: t.v === "(" || word === "VALUES" ? Infinity : t.v === "[" ? 2 : 3 };
        if (t.v === "{") word = "";
      } else if ("})]".includes(t.v)) {
        here = outside.pop()!;
        // 中の { } や、FILTER( )・BIND( ) の後は、新しい 3 つ組
        if (outside.length && (t.v === "}" || (t.v === ")" && here.most === Infinity && word))) here = { n: 0, most: 3 };
        if (t.v === "}") word = "";
      } else if (here.most !== Infinity && ".;,".includes(t.v)) here = { n: 0, most: t.v === "." ? 3 : t.v === ";" ? 2 : 1 };
      else if (here.most !== Infinity && COMPARE.has(t.v)) return say(t, "比べる式は FILTER( ) の中に書く");
      continue;
    }
    if (t.k === "word" && t.v !== "a" && !/^(?:true|false)$/i.test(t.v)) {
      word = t.v.toUpperCase();
      here = { n: 0, most: Infinity };
      continue;
    }
    if (here.most === Infinity || joined(was)) continue;
    here.first ??= t;
    if (++here.n <= here.most) continue;
    if (here.most === 2 && here.first.k === "var") return say(here.first, "; の次は述語から書く（主語から書くなら、前の行は . で終える）");
    return say(t, "この前に . か ; が必要");
  }
  return null;
}

const upper = (t: Token | undefined) => (t?.k === "word" ? t.v.toUpperCase() : "");
const isPunct = (t: Token | undefined, p: string) => t?.k === "punct" && t.v === p;

/** 語を順に見ていく間の様子。 */
interface Scan {
  toks: Token[];
  /** 宣言した接頭辞。 */
  declared: Set<string>;
  /** { } ごとの、出てきた変数（BIND の AS は、同じ { } で使った名前にできない）。 */
  seen: Set<string>[];
  /** 開いている括弧の数と、SELECT の列を読んでいる間の、その始まりの数（SELECT の外は -1）。 */
  depth: number;
  list: number;
}

/** 記号: 引用符の閉じ忘れ・-- のコメント。括弧の数と { } の中の変数も数える。 */
function signTrouble(s: Scan, t: Token, next: Token | undefined): Trouble | null {
  if (t.v === '"' || t.v === "'") return say(t, "引用符の閉じ忘れ");
  if (t.v === "-" && isPunct(next, "-") && next!.at === t.at + 1) return say(t, "コメントは # で書く", "--");
  if (CLOSE[t.v]) s.depth++;
  else if ("})]".includes(t.v)) s.depth--;
  if (t.v === "{") s.seen.push(new Set());
  else if (t.v === "}" && s.seen.length > 1) s.seen.pop();
  return null;
}

/** SELECT の列（WHERE・FROM・{ まで）。 */
function listTrouble(s: Scan, t: Token, next: Token | undefined): Trouble | null {
  if (s.list < 0) return null;
  const u = upper(t);
  if (u === "WHERE" || u === "FROM" || isPunct(t, "{")) { s.list = -1; return null; }
  if (s.depth !== s.list) return null;
  if (isPunct(t, ",")) return say(t, "SELECT の変数は空白で区切る");
  if (AGGREGATES.has(u) || (t.k === "word" && isPunct(next, "("))) return say(t, WHOLE);
  return t.k === "word" && u !== "DISTINCT" && u !== "REDUCED" ? say(t, NAMED) : null;
}

/** AS の後の名前。出てきた変数も覚える。 */
function nameTrouble(s: Scan, t: Token, next: Token | undefined): Trouble | null {
  if (upper(t) === "AS") {
    if (next?.k === "word") return say(next, NAMED);
    if (next?.k === "var" && s.list < 0 && s.seen.at(-1)!.has(next.v)) return say(next, "すでに使っている名前。新しい名前にする");
  }
  if (t.k === "var" && s.list < 0) s.seen.at(-1)!.add(t.v);
  return null;
}

/** 決まった形で書く語（FILTER・HAVING・DESC・ASC・LIMIT・OFFSET）。 */
function clauseTrouble(t: Token, before: Token | undefined, next: Token | undefined): Trouble | null {
  const u = upper(t);
  const open = isPunct(next, "(");
  if ((u === "FILTER" || u === "HAVING") && next && !open && next.k !== "word" && next.k !== "pname") return say(t, "条件は ( ) で囲む");
  if ((u === "DESC" || u === "ASC") && before?.k === "var" && !open) return say(t, `並べる順は ${u}(?名前) のように書く`);
  return (u === "LIMIT" || u === "OFFSET") && next?.k !== "num" ? say(t, "後に行数（数字）が必要") : null;
}

/** 知らない語・接頭辞。 */
function wordTrouble(s: Scan, t: Token, next: Token | undefined): Trouble | null {
  if (t.k === "word" && t.v !== "a" && !WORDS.has(upper(t))) return say(t, isPunct(next, "(") ? "知らない関数" : "知らない語。値なら \" で囲み、変数なら ? を、名前なら 種類: などを付ける");
  if (t.k !== "pname") return null;
  const p = t.v.slice(0, t.v.indexOf(":"));
  if (!p) return say(t, ":名前 は SPARQL では使用不可（値を直接書く）");
  return !PREFIXES.has(p) && !s.declared.has(p) ? say(t, "知らない接頭辞") : null;
}

function tokenTrouble(s: Scan, i: number): Trouble | null {
  const t = s.toks[i], next = s.toks[i + 1];
  const sign = t.k === "punct" ? signTrouble(s, t, next) : null;
  if (sign) return sign;
  if (t.k === "iri" && !t.v) return say(t, "等しくないは != と書く");
  const u = upper(t);
  if (SQL_WORDS.has(u)) return say(t, SQL_WORDS.get(u)!);
  if (u === "SELECT") { s.list = s.depth; return null; }
  return listTrouble(s, t, next) ?? nameTrouble(s, t, next) ?? clauseTrouble(t, s.toks[i - 1], next) ?? wordTrouble(s, t, next);
}

/** 書き間違いを 1 つ（見つからなければ null）。 */
export function troubleOf(text: string): Trouble | null {
  const toks = tokens(text);
  const w = wide(text);
  if (w) return w;
  const declared = new Set(toks.flatMap((t, i) => (upper(t) === "PREFIX" && toks[i + 1]?.k === "pname" ? [toks[i + 1].v.replace(/:.*$/, "")] : [])));
  const s: Scan = { toks, declared, seen: [new Set()], depth: 0, list: -1 };
  for (const i of toks.keys()) {
    const found = tokenTrouble(s, i);
    if (found) return found;
  }
  return brackets(toks) ?? missingEnd(toks);
}

/** 文の中の位置 → 「1 行 10 文字目」。 */
const placeOf = (text: string, at: number) => {
  const lines = text.slice(0, at).split("\n");
  return `${lines.length} 行 ${lines[lines.length - 1].length + 1} 文字目`;
};

/** Oxigraph の誤りを日本語で短く（Oxigraph の行には、前に足した接頭辞の 1 行が入っているので引く）。 */
export function sparqlMessage(message: string, text: string): string {
  const m = /^error at (\d+):(\d+):\s*([\s\S]*)$/.exec(message);
  if (!m) return `SPARQL: ${message}`;
  if (/variable that is unbound/.test(m[3])) return "SPARQL の書き方に誤り: GROUP BY にない変数を、集計せずに SELECT に書いている";
  const t = troubleOf(text);
  if (t) return `SPARQL の書き方に誤り（${placeOf(text, t.at)}「${t.word}」）: ${t.why}`;
  if (/overrides an existing variable/.test(m[3])) return "SPARQL の書き方に誤り: SELECT の AS の後が、すでに使っている名前。新しい名前にする";
  return `SPARQL の書き方に誤り（${Math.max(1, Number(m[1]) - 1)} 行 ${m[2]} 文字目の付近）`;
}
