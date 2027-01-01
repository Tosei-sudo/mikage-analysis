// 書きかけの SQL を読む（入力の候補のため）: SELECT と括弧の入れ子、FROM の表と別名、その SQL の中で作った名前（WITH の表・AS の列・WINDOW）。
// カーソルの前と後ろの両方を読むので、あとの行の FROM の表や、上の WITH で作った列も分かる。閉じていない括弧・引用符があっても、分かる所まで読む。
// 実行する SQL の読み方（sql/tree.ts。読めなければやめる）とは別。DOM なし。
import type { Column } from "../../../sql/engine";
import { pieces } from "../words";

export interface Tok {
  kind: string;
  text: string;
  /** 大文字にした文字。 */
  up: string;
  at: number;
  end: number;
}

/** 候補に出せる表（設定ファイルの表・ダッシュボードのデータ・組み立ての入力）。 */
export interface TableDef {
  name: string;
  title: string;
  columns: Column[];
}

/** SELECT の並びの 1 つ。 */
export interface Out {
  /** 付けた名前か、列の名前（どちらもなければ ""）。 */
  name: string;
  /** AS などで付けた名前か。 */
  given: boolean;
  /** 名前を除いた式。 */
  expr: string;
  at: number;
  end: number;
  /** 集計した値か（GROUP BY に書かない）。 */
  aggregate: boolean;
  /** 列そのもの（* は column が "*"）。 */
  ref: { of: string; column: string } | null;
}

/** FROM・JOIN の 1 つ。 */
export interface Source {
  alias: string;
  /** 表の名前（副問い合わせは ""）。 */
  table: string;
  query: Scope | null;
}

/** WITH の 1 つ。 */
export interface Cte {
  name: string;
  /** WITH 名前(列, …) の列。 */
  columns: string[];
  body: Scope;
}

/** SELECT 1 つ（query）か、関数・式の括弧。 */
export interface Scope {
  from: number;
  to: number;
  parent: Scope | null;
  query: boolean;
  /** FROM の中で結合をまとめた括弧。 */
  group: boolean;
  /** 括弧の前の語（関数・IN・OVER・FILTER）。 */
  lead: string;
  clauses: { name: string; end: number }[];
  sources: Source[];
  outs: Out[];
  ctes: Cte[];
  windows: string[];
  /** この SELECT が本体の WITH。 */
  self: Cte | null;
  /** UNION などの 2 つ目からは、1 つ目の SELECT（結果の列の名前はこちら）。 */
  first: Scope | null;
  /** 読んでいる途中: SELECT の並びの 1 つの始まり（なければ -1）・次は表か・別名を待つ表。 */
  item: number;
  want: boolean;
  last: Source | null;
}

const CLAUSES = new Set(["SELECT", "FROM", "JOIN", "ON", "USING", "WHERE", "GROUP BY", "HAVING", "ORDER BY", "LIMIT", "OFFSET", "WITH", "VALUES", "PARTITION BY", "ROWS", "RANGE", "WINDOW"]);
export const SETS = new Set(["UNION", "INTERSECT", "EXCEPT"]);
/** 行をまとめる関数。 */
export const AGGREGATES = new Set("COUNT SUM AVG MIN MAX TOTAL MEDIAN STDDEV PERCENTILE PERCENTILE_CONT PERCENTILE_DISC GROUP_CONCAT STRING_AGG JSON_GROUP_ARRAY JSON_GROUP_OBJECT".split(" "));
const NAMES = new Set(["word", "tbl", "qid"]);
const OPERANDS = new Set([...NAMES, "num", "str", "param"]);

export const isName = (t: Tok | undefined): boolean => t !== undefined && NAMES.has(t.kind);
/** 値・列・式の終わりの字句か。 */
export const isOperand = (t: Tok | undefined): boolean => t !== undefined && (OPERANDS.has(t.kind) || t.text === ")" || t.up === "END" || t.up === "NULL");
/** 引用符を外した名前。 */
export const bare = (t: string): string => t.replace(/^["[`]|["\]`]$/g, "").replace(/""/g, '"');

/** 字句（空白とコメントは除く。記号は 1 文字ずつ）。 */
export function tokens(text: string, tables: Set<string>, shift = 0): Tok[] {
  const out: Tok[] = [];
  let at = shift;
  for (const [kind, s] of pieces(text, tables)) {
    if (kind === "plain") {
      for (let i = 0; i < s.length; i++) if (!/\s/.test(s[i])) out.push({ kind: "sym", text: s[i], up: s[i], at: at + i, end: at + i + 1 });
    } else out.push({ kind, text: s, up: s.toUpperCase(), at, end: at + s.length });
    at += s.length;
  }
  return out;
}

/** 開いたままの引用符・コメントか（' と " は、数が合わなければ開いている）。 */
export function isOpen(t: Tok): boolean {
  if (t.kind === "comment") return t.text.startsWith("--") || t.text.length < 4 || !t.text.endsWith("*/");
  return (t.kind === "str" || t.kind === "qid") && /^['"`]/.test(t.text) && t.text.split(t.text[0]).length % 2 === 0;
}

const scope = (from: number, parent: Scope | null, query: boolean, lead = ""): Scope => ({
  from, to: Infinity, parent, query, group: false, lead, clauses: [], sources: [], outs: [], ctes: [], windows: [], self: null, first: null, item: -1, want: false, last: null,
});

/** 集計した値か（窓関数・副問い合わせの中は数えない）。 */
function aggregates(toks: Tok[]): boolean {
  for (let i = 0; i < toks.length; i++) {
    if (toks[i].text === "(" && toks[i + 1]?.up === "SELECT") i = closing(toks, i);
    else if (toks[i].kind === "fn" && AGGREGATES.has(toks[i].up) && toks[closing(toks, i + 1) + 1]?.up !== "OVER") return true;
  }
  return false;
}
/** i の ( を閉じる ) の番号（なければ終わり）。 */
function closing(toks: Tok[], i: number): number {
  let depth = 0;
  for (let k = i; k < toks.length; k++) {
    depth += Number(toks[k].text === "(") - Number(toks[k].text === ")");
    if (depth <= 0) return k;
  }
  return toks.length;
}

/** SELECT の並びの 1 つ。 */
function outOf(toks: Tok[], text: string): Out {
  const last = toks[toks.length - 1];
  const prev = toks[toks.length - 2];
  const as = prev?.up === "AS" && isName(last);
  const given = as || (isName(last) && isOperand(prev));
  const body = as ? toks.slice(0, -2) : given || (last.up === "AS" && prev) ? toks.slice(0, -1) : toks;
  const star = body[body.length - 1];
  const plain = (isName(star) || star.text === "*") && (body.length === 1 || (body.length === 3 && body[1].text === "." && isName(body[0])));
  const ref = plain ? { of: body.length === 3 ? bare(body[0].text) : "", column: bare(star.text) } : null;
  return {
    name: given ? bare(last.text) : ref && ref.column !== "*" ? ref.column : "", given, expr: text.slice(body[0].at, star.end), at: toks[0].at, end: last.end,
    aggregate: aggregates(body), ref,
  };
}

/** 閉じていない関数の括弧の中に来たら、その括弧はもう終わっている句か（COUNT( FROM …）。 */
function ends(s: Scope, clause: string): boolean {
  if (["FROM", "GROUP BY", "HAVING", "LIMIT", "WINDOW"].includes(clause) || SETS.has(clause)) return true;
  if (["JOIN", "ON", "USING"].includes(clause)) return !s.group;
  return clause === "WHERE" && s.lead !== "FILTER";
}

class Reader {
  all: Scope[] = [scope(0, null, true)];
  cur = this.all[0];
  constructor(readonly toks: Tok[], readonly text: string) {}

  read(): Scope[] {
    for (let i = 0; i < this.toks.length; i++) {
      const t = this.toks[i];
      if (t.text === "(") this.open(i);
      else if (t.text === ")") this.close(i);
      else if (t.kind === "kw") i += this.keyword(i);
      else this.other(i);
    }
    for (let s: Scope | null = this.cur; s; s = s.parent) this.endItem(s, this.toks.length);
    return this.all;
  }

  private clause = (s = this.cur): string => s.clauses[s.clauses.length - 1]?.name ?? "";

  private push(s: Scope): Scope {
    this.all.push(s);
    return (this.cur = s);
  }

  /** SELECT の並びの 1 つを終える。 */
  private endItem(s: Scope, i: number): void {
    if (s.item < 0) return;
    let from = s.item;
    if (["DISTINCT", "ALL"].includes(this.toks[from]?.up)) from++;
    s.item = -1;
    if (from < i) s.outs.push(outOf(this.toks.slice(from, i), this.text));
  }

  private open(i: number): void {
    const [prev, t, next] = [this.toks[i - 1], this.toks[i], this.toks[i + 1]];
    const up = this.cur;
    const query = ["SELECT", "WITH", "VALUES"].includes(next?.up) || (up.want && !isName(next));
    const s = scope(t.end, up, query, prev && ["fn", "kw", "word"].includes(prev.kind) ? prev.up : "");
    if (this.clause(up) === "WITH" && up.query) {
      const cte = this.cteAt(i, s);
      if (cte) {
        s.query = true;
        s.self = cte;
        up.ctes.push(cte);
      }
    } else if (up.want) {
      up.want = false;
      if (query) up.sources.push((up.last = { alias: "", table: "", query: s }));
      else Object.assign(s, { group: true, want: true, sources: up.sources });
    }
    this.push(s);
  }

  /** i の ( が WITH の本体なら、その WITH（名前 AS ( … ・名前(列, …) AS NOT MATERIALIZED ( …）。 */
  private cteAt(i: number, body: Scope): Cte | null {
    const { toks } = this;
    let k = i - 1;
    while (["MATERIALIZED", "NOT"].includes(toks[k]?.up)) k--;
    if (toks[k]?.up !== "AS") return null;
    const columns: string[] = [];
    if (toks[--k]?.text === ")") {
      while (k > 0 && toks[--k].text !== "(") if (isName(toks[k])) columns.unshift(bare(toks[k].text));
      k--;
    }
    return isName(toks[k]) ? { name: bare(toks[k].text), columns, body } : null;
  }

  private close(i: number): void {
    const s = this.cur;
    if (!s.parent) return;
    this.endItem(s, i);
    s.to = this.toks[i].at;
    this.cur = s.parent;
  }

  /** 句の始まり。読み進めた字句の数（GROUP BY の BY）を返す。 */
  private keyword(i: number): number {
    const [t, next] = [this.toks[i], this.toks[i + 1]];
    const two = ["GROUP", "ORDER", "PARTITION"].includes(t.up) && next?.up === "BY";
    const name = two ? `${t.up} BY` : t.up;
    while (!this.cur.query && this.cur.parent && ends(this.cur, name)) {
      this.cur.to = t.at;
      this.cur = this.cur.parent;
    }
    const s = this.cur;
    if (s.query && SETS.has(name)) {
      this.endItem(s, i);
      s.to = t.at;
      this.push(Object.assign(scope(t.end, s.parent, true, s.lead), { ctes: s.ctes, self: s.self, first: s.first ?? s }));
      return 0;
    }
    if (!CLAUSES.has(name)) return 0;
    this.endItem(s, i);
    s.clauses.push({ name, end: two ? next.end : t.end });
    s.want = name === "FROM" || name === "JOIN";
    s.last = null;
    if (name === "SELECT") s.item = i + 1;
    return Number(two);
  }

  private other(i: number): void {
    const s = this.cur;
    const [prev, t, next] = [this.toks[i - 1], this.toks[i], this.toks[i + 1]];
    const clause = this.clause();
    if (t.text === ",") {
      if (clause === "SELECT") {
        this.endItem(s, i);
        s.item = i + 1;
      } else if (clause === "FROM" || clause === "JOIN") Object.assign(s, { want: true, last: null });
      return;
    }
    if (clause === "WINDOW" && isName(t) && next?.up === "AS") s.windows.push(bare(t.text));
    if (s.want && (isName(t) || t.kind === "fn")) {
      s.want = false;
      s.sources.push((s.last = { alias: bare(t.text), table: bare(t.text), query: null }));
    } else if (s.last && isName(t) && (prev.up === "AS" || prev.text === ")" || isName(prev))) {
      s.last.alias = bare(t.text);
      s.last = null;
    }
  }
}

/** SQL の中の SELECT と括弧（はじめが、いちばん外側）。 */
export const outline = (toks: Tok[], text: string): Scope[] => new Reader(toks, text).read();

// ---- 列を引く ------------------------------------------------------------------------------------------

/** 列: 名前・日本語名と、もとの表の列（計算した列は expr だけ）。 */
export interface Col {
  name: string;
  /** 日本語名。 */
  note: string;
  date: boolean;
  table: string;
  column: string;
  expr: string;
}

/** 行を返す関数の列。 */
const FUNCTION_COLUMNS: Record<string, string[]> = { JSON_EACH: ["key", "value", "type", "atom", "id", "parent", "fullkey", "path"] };
FUNCTION_COLUMNS.JSON_TREE = FUNCTION_COLUMNS.JSON_EACH;
const made = (name: string, expr = ""): Col => ({ name, note: "", date: /^(DATE|DATETIME)\s*\(/i.test(expr), table: "", column: "", expr });
const same = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

/** 表・WITH・副問い合わせの列を引く（AS で変えた名前から、もとの表の列まで）。 */
export class Columns {
  private tables: Map<string, TableDef>;
  constructor(tables: readonly TableDef[]) {
    this.tables = new Map(tables.map((t) => [t.name.toUpperCase(), t]));
  }

  table = (name: string): TableDef | undefined => this.tables.get(name.toUpperCase());

  /** s から見える WITH（近いものから）。 */
  ctes(s: Scope | null): Cte[] {
    const out: Cte[] = [];
    for (let q = s; q; q = q.parent) out.push(...q.ctes);
    return out;
  }

  /** FROM の 1 つの列。 */
  of(src: Source, at: Scope, seen: readonly Scope[] = []): Col[] {
    if (src.query) return this.outs(src.query, seen);
    const cte = this.ctes(at).find((c) => same(c.name, src.table));
    if (cte) return this.cte(cte, seen);
    const fixed = FUNCTION_COLUMNS[src.table.toUpperCase()];
    if (fixed) return fixed.map((n) => made(n));
    const t = this.table(src.table);
    return (t?.columns ?? []).map((c) => ({ name: c.name, note: c.alias && c.alias !== c.name ? c.alias : "", date: Boolean(c.date), table: t!.name, column: c.name, expr: "" }));
  }

  /** WITH の列（WITH 名前(列, …) なら、その名前で）。 */
  cte(c: Cte, seen: readonly Scope[] = []): Col[] {
    const cols = this.outs(c.body, seen);
    return c.columns.length ? c.columns.map((name, i) => (cols[i] ? { ...cols[i], name } : made(name))) : cols;
  }

  /** SELECT の結果の列（名前のない式は除く）。seen: たどっている途中の SELECT（WITH RECURSIVE で回らないように）。 */
  outs(q: Scope, seen: readonly Scope[] = []): Col[] {
    if (seen.includes(q)) return [];
    const down = [...seen, q];
    return q.outs.flatMap((o): Col[] => {
      if (o.ref?.column === "*") return q.sources.filter((s) => !o.ref!.of || same(s.alias, o.ref!.of)).flatMap((s) => this.of(s, q, down));
      if (!o.name) return [];
      const col = o.ref && this.find(q, o.ref.of, o.ref.column, down);
      return [col ? { ...col, name: o.name } : made(o.name, o.expr)];
    });
  }

  /** s から見える列（of: 別名。なければ ""）。内側の SELECT から外側へ。 */
  find(s: Scope | null, of: string, column: string, seen: readonly Scope[] = []): Col | null {
    for (let q = s; q; q = q.parent) {
      for (const src of q.query ? q.sources : []) {
        if (of && !same(src.alias, of)) continue;
        const col = this.of(src, q, seen).find((c) => same(c.name, column));
        if (col) return col;
      }
    }
    return null;
  }
}

/** SQL の結果の列（実行しないで分かる分。ダッシュボードのデータの列の候補に）。 */
export function columnsOfSql(sql: string, tables: readonly TableDef[]): Col[] {
  const [root] = outline(tokens(sql, new Set(tables.map((t) => t.name.toUpperCase()))).filter((t) => t.kind !== "comment"), sql);
  const seen = new Set<string>();
  return new Columns(tables).outs(root).filter((c) => !seen.has(c.name) && Boolean(seen.add(c.name)));
}
