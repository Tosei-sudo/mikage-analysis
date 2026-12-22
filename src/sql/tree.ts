// SQL の組み立て（WITH・副問い合わせ・UNION・結合）を木に読み、WHERE・ON の条件と結合キーを、もとの表まで届ける。DOM なし。
//
// どの使い方（FROM に書いた表 1 つ）にも、「この条件に合わない行は、あってもなくても SQL の答えが変わらない」条件だけを付ける:
// - WHERE と内部結合の ON の、その表の列だけの部分。LEFT JOIN の右は、行がないとき（NULL）に真にならない部分と、その ON
// - 外側の条件は、内側の結果の列が表の列そのもの（か日付の頭・決まった値）のとき、内側の WHERE に書いたのと同じ。
//   まとめる問い（GROUP BY）はまとめる列だけ。LIMIT・窓関数・WITH RECURSIVE の中へは届けない（先に行を減らすと答えが変わる）
// - UNION などは、それぞれの SELECT へ。何度も使う WITH は、使い方ごとの条件を OR で
// 読み解けない SELECT があれば、そこに名前の出る表・WITH は「どんな行も要る」とする（stray）。
import { type Node, Parser, ParseError, closes, columnsOf, constantOf, flat, nullRejected, opens, parts, settle, sqliteOperand, tokText, treeSql } from "./condition";
import type { Column } from "./engine";
import { Tok, fold, is, tokName, tokens } from "./text";

// 条件をサーバーへ送らない理由（「読み込み計画」）。
export const WHY_PARSE = "関数・計算・副問い合わせなどを含む（PC で計算）";
export const WHY_TWO = "2 つ以上の表にまたがる";
export const WHY_WHICH = "どの表の列か決まらない（表の別名を付けると送れる）";
export const WHY_NULL = "LEFT JOIN の右の表で、結合する行がないとき（NULL）も真になる";
export const WHY_ON = "LEFT JOIN の条件で、右の表以外の列（左の表の行は減らない）";
export const WHY_JOIN = "RIGHT JOIN・FULL JOIN のある SELECT（行を減らすと結合の結果が変わる）";
export const WHY_OUTER = "外側の SELECT の列と比べる";
export const WHY_CALC = "WITH・副問い合わせで計算した列（中の WHERE に書くと送れる）";
export const WHY_GROUP = "まとめた後（GROUP BY・集計関数）の値の条件（まとめる列の条件なら送れる）";
export const WHY_WINDOW = "窓関数（OVER）のある WITH・副問い合わせの外の条件（中の WHERE に書くと送れる）";
export const WHY_LIMIT = "LIMIT のある WITH・副問い合わせの外の条件（中の WHERE に書くと送れる）";
export const WHY_RECURSIVE = "WITH RECURSIVE の外の条件（中の WHERE に書くと送れる）";
export const WHY_USES = "WITH を 2 回以上使い、条件のない使い方がある";
export const WHY_UNREAD = "読み解けない書き方の中";

/** 表の列（fold した名前。Map なら SQLite の型も）。null は分からない。 */
export type Names = Set<string> | Map<string, string> | null;
/** 表: fold した名前 → [名前, 列]。 */
export type Known = Map<string, [string, Names]>;

/** ある使い方の、1 つの表の列だけの条件。 */
export interface Part {
  alias: string;
  /** SQL に書いたとおりの条件（メッセージ用）。 */
  text: string;
  tree: Node;
}

/** target の行を、先に読んだ source の列の値で絞れる結合キー。 */
export interface Key {
  source: string;
  sourceColumn: string;
  target: string;
  targetColumn: string;
}

/** 送らない条件: 文字・理由・もとの表の列の名前（fold。WITH で名前を変えた列の、もとの列も）。 */
export type Kept = [text: string, why: string, columns: string[]];

/** 表の使い方ごとの計画。使い方は、SQL での別名（fold。同じ別名が 2 つあれば「別名 2」）で表す。 */
export interface Plan {
  /** 使い方 → 表の名前。 */
  tables: Map<string, string>;
  /** その表の使い方が 1 つだけのもの（結合キーで絞れる）。 */
  own: Set<string>;
  parts: Map<string, Part[]>;
  keys: Key[];
  /** 使い方（なしは ""）→ 送らない条件。 */
  kept: Map<string, Kept[]>;
  /** SQL が書いたとおりの別名。 */
  names: Map<string, string>;
  /** どの行も要らない使い方（いつも偽の条件・使わない WITH）。 */
  dead: Set<string>;
  /** 読み解けない所に名前が出るので、すべての行を読む表の名前。 */
  stray: Set<string>;
}

// ---- 木 ----------------------------------------------------------------------------------------

/** 条件 1 つ。tree の列は ["col", 別名, 名前, Source]。 */
interface Cond {
  tree: Node;
  text: string;
  columns: string[];
  seq: number;
}

/** FROM の 1 つ。join: from（最初）・inner・cross（カンマか CROSS JOIN）・left。table（表）か query・cte（副問い合わせ・WITH）、どちらもなければ中の分からないもの。 */
interface Source {
  alias: string;
  join: "from" | "inner" | "cross" | "left";
  on: Tok[];
  using: boolean;
  core: Core;
  table: string | null;
  query: Query | null;
  cte: Cte | null;
  conds: Cond[];
  dead: boolean;
}

/** 結果の列。node: 表の列・日付の頭・決まった値（計算した列は null）。 */
interface Out {
  name: string;
  /** 付けた名前（書いたとおり。なければ ""）。 */
  title: string;
  node: Node | null;
  item: Tok[];
}

/** SELECT 1 つ（UNION などの 1 つずつ）。 */
interface Core {
  items: Tok[][];
  sources: Source[];
  where: Tok[];
  group: Tok[][];
  /** まとめる（GROUP BY・HAVING・集計関数）。 */
  grouped: boolean;
  windowed: boolean;
  /** RIGHT・FULL JOIN がある（この SELECT の条件は届けない）。 */
  blocked: boolean;
  /** 読み解けない。 */
  opaque: boolean;
  /** 式の中の副問い合わせ（開き括弧の番号 → 問い）。 */
  subs: Map<number, Query>;
  /** 式の中の副問い合わせなら、外側の SELECT。 */
  parent: Core | null;
  range: [number, number];
  outs?: Out[] | null;
}

interface Query {
  cores: Core[];
  limited: boolean;
  recursive: boolean;
  /** WITH に書いた列の名前。 */
  columns: string[] | null;
  /** 使い方ごとの、外側から届いた条件。 */
  refs: { conds: Cond[]; dead: boolean }[];
  /** 読み解けない所からも使われる。 */
  stray: boolean;
  /** 式の中の副問い合わせへ、外側の表の値で絞るキー。 */
  semi: Cond[];
  names?: string[] | null;
}

interface Cte {
  name: string;
  query: Query | null;
}

interface Scope {
  ctes: Map<string, Cte>;
  up: Scope | null;
}

class Unreadable extends Error {}

const CLAUSES = ["SELECT", "FROM", "WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT"];
const SETS = new Set(["UNION", "INTERSECT", "EXCEPT"]);
const JOIN_WORDS = new Set(["JOIN", "INNER", "LEFT", "CROSS", "NATURAL", "RIGHT", "FULL", "OUTER"]);
/** 行をまとめる関数（ある SELECT は、先に行を減らすと残りの行の値が変わる）。 */
const AGGREGATES = new Set(["count", "sum", "total", "avg", "min", "max", "group_concat", "string_agg", "json_group_array", "json_group_object", "jsonb_group_array", "jsonb_group_object",
  "median", "stddev", "percentile", "percentile_cont", "percentile_disc"]);

const named = (t: Tok | undefined): t is Tok => t !== undefined && (t[0] === "word" || t[0] === "qid");
const selects = (t: Tok | undefined) => is(t, "kw", "SELECT") || is(t, "kw", "WITH") || is(t, "kw", "VALUES");

/** 全体を囲む括弧を外した字句（なければそのまま）。 */
function unwrap(toks: Tok[]): Tok[] {
  let out = toks;
  while (out.length > 2 && is(out[0], "punct", "(") && !selects(out[1]) && closing(out, 0) === out.length - 1) out = out.slice(1, -1);
  return out;
}

/** at の ( を閉じる ) の番号（なければ -1）。 */
function closing(toks: Tok[], at: number, end = toks.length): number {
  let depth = 0;
  for (let i = at; i < end; i++) {
    depth += Number(is(toks[i], "punct", "(")) - Number(is(toks[i], "punct", ")"));
    if (!depth) return i;
  }
  return -1;
}

/** i から始まる「列」か「別名.列」と、その次の番号。 */
function columnAt(toks: Tok[], i: number): [Node, number] | null {
  if (!named(toks[i])) return null;
  if (is(toks[i + 1], "punct", ".")) return named(toks[i + 2]) ? [["col", tokName(...toks[i]), tokName(...toks[i + 2])], i + 3] : null;
  return [["col", null, tokName(...toks[i])], i + 1];
}

/** カンマで分ける（括弧の中は見ない）。 */
function commas(toks: Tok[]): Tok[][] {
  const out: Tok[][] = [[]];
  let depth = 0;
  for (const t of toks) {
    depth += Number(opens(t)) - Number(closes(t));
    if (!depth && is(t, "punct", ",")) out.push([]);
    else out[out.length - 1].push(t);
  }
  return out;
}

/** SQL を木に読む。 */
class Reader {
  /** 書いた順の、表の使い方。 */
  sources: Source[] = [];
  ctes: Cte[] = [];
  /** 読み解けない所に出る名前（fold）。 */
  loose = new Set<string>();
  place = new Map<Tok, number>();
  constructor(readonly toks: Tok[], readonly known: Known) {
    toks.forEach((t, i) => this.place.set(t, i));
  }

  query(start: number, end: number, up: Scope | null, parent: Core | null): Query {
    const { toks } = this;
    let i = start;
    let scope = up;
    if (is(toks[i], "kw", "WITH")) {
      i++;
      if (toks[i]?.[0] === "word" && toks[i][1].toUpperCase() === "RECURSIVE" && !is(toks[i + 1], "kw", "AS") && !is(toks[i + 1], "punct", "(")) i++;
      scope = { ctes: new Map(), up };
      const bodies: [Cte, string[] | null, number, number][] = [];
      for (;;) {
        if (i >= end || !named(toks[i])) throw new Unreadable();
        const cte: Cte = { name: fold(tokName(...toks[i])), query: null };
        i++;
        let columns: string[] | null = null;
        if (is(toks[i], "punct", "(")) {
          const close = closing(toks, i, end);
          const list = commas(toks.slice(i + 1, close));
          if (close < 0 || list.some((x) => x.length !== 1 || !named(x[0]))) throw new Unreadable();
          columns = list.map((x) => tokName(...x[0]));
          i = close + 1;
        }
        if (!is(toks[i], "kw", "AS")) throw new Unreadable();
        i++;
        if (is(toks[i], "kw", "NOT")) i++;
        if (toks[i]?.[0] === "word" && toks[i][1].toUpperCase() === "MATERIALIZED") i++;
        const close = is(toks[i], "punct", "(") ? closing(toks, i, end) : -1;
        if (close < 0 || scope.ctes.has(cte.name)) throw new Unreadable();
        scope.ctes.set(cte.name, cte);
        bodies.push([cte, columns, i + 1, close]);
        i = close + 1;
        if (!is(toks[i], "punct", ",")) break;
        i++;
      }
      for (const [cte, columns, a, b] of bodies) {
        cte.query = { ...this.query(a, b, scope, parent), columns };
        this.ctes.push(cte);
      }
    }
    // UNION などで分ける
    const cores: Core[] = [];
    let depth = 0;
    let from = i;
    for (let j = i; j <= end; j++) {
      const t = toks[j];
      if (j < end) {
        depth += Number(opens(t)) - Number(closes(t));
        if (depth < 0) throw new Unreadable();
        if (depth || t[0] !== "kw" || !SETS.has(t[1])) continue;
      } else if (depth) throw new Unreadable();
      cores.push(this.core(from, j, scope, parent));
      from = is(toks[j + 1], "kw", "ALL") ? j + 2 : j + 1;
    }
    let limited = false;
    for (let j = i, d = 0; j < end; j++) {
      d += Number(opens(toks[j])) - Number(closes(toks[j]));
      if (!d && is(toks[j], "kw", "LIMIT")) limited = true;
    }
    return { cores, limited, recursive: false, columns: null, refs: [], stray: false, semi: [] };
  }

  /** SELECT 1 つ。読み解けなければ opaque（中の名前はすべて loose）。 */
  core(start: number, end: number, scope: Scope | null, parent: Core | null): Core {
    const blank = (): Core => ({ items: [], sources: [], where: [], group: [], grouped: false, windowed: false, blocked: false, opaque: false, subs: new Map(), parent, range: [start, end] });
    const core = blank();
    const before = this.sources.length;
    try {
      if (is(this.toks[start], "kw", "VALUES")) this.subqueries(core, start + 1, end, scope);
      else this.select(core, start, end, scope);
      return core;
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      this.sources.length = before;
      for (const t of this.toks.slice(start, end)) if (named(t)) this.loose.add(fold(tokName(...t)));
      return { ...blank(), opaque: true };
    }
  }

  private select(core: Core, start: number, end: number, scope: Scope | null): void {
    const { toks } = this;
    const marks: [string, number][] = [];
    let depth = 0;
    for (let i = start; i < end; i++) {
      const t = toks[i];
      if (opens(t)) depth++;
      else if (closes(t)) depth--;
      else if (!depth) {
        if (is(t, "punct", ";")) throw new Unreadable();
        if (t[0] === "kw" && (CLAUSES.includes(t[1]) || t[1] === "WITH" || t[1] === "VALUES")) marks.push([t[1], i]);
      }
    }
    // 句の順のとおりに 1 つずつ（IS DISTINCT FROM・列の名前の window などは、ここで読み解けない）
    const order = marks.map(([n]) => CLAUSES.indexOf(n));
    if (marks[0]?.[0] !== "SELECT" || marks[0][1] !== start || order.some((n, i) => n < 0 || (i > 0 && n <= order[i - 1]))) throw new Unreadable();
    const part = (name: string, skip = 1): [number, number] | null => {
      const k = marks.findIndex(([n]) => n === name);
      return k < 0 ? null : [marks[k][1] + skip, marks[k + 1]?.[1] ?? end];
    };
    for (const [n, i] of marks) {
      if ((n === "GROUP" || n === "ORDER") && !is(toks[i + 1], "kw", "BY")) throw new Unreadable();
      // WINDOW は列の名前のこともある: `WINDOW w AS (` だけが句。
      if (n === "WINDOW" && !(named(toks[i + 1]) && is(toks[i + 2], "kw", "AS"))) throw new Unreadable();
    }
    const items = part("SELECT")!;
    if (is(toks[items[0]], "kw", "DISTINCT") || is(toks[items[0]], "kw", "ALL")) items[0]++;
    core.items = commas(toks.slice(...items));
    const from = part("FROM");
    if (from) this.from(core, ...from, scope);
    const where = part("WHERE");
    if (where) core.where = toks.slice(...where);
    const group = part("GROUP", 2);
    if (group) core.group = commas(toks.slice(...group));
    core.grouped = Boolean(group || part("HAVING"));
    core.windowed = Boolean(part("WINDOW"));
    for (const r of [items, where, group, part("HAVING"), part("WINDOW"), part("ORDER", 2), part("LIMIT")]) {
      if (!r) continue;
      this.subqueries(core, ...r, scope);
      this.outside(core, r, (t, i) => {
        if (t[0] !== "word" || !is(toks[i + 1], "punct", "(")) return;
        if (t[1].toUpperCase() === "OVER") core.windowed = true;
        else if (AGGREGATES.has(t[1].toLowerCase())) core.grouped = true;
      });
      // OVER 名前（WINDOW の名前）
      this.outside(core, r, (t, i) => {
        if (t[0] === "word" && t[1].toUpperCase() === "OVER" && named(toks[i + 1])) core.windowed = true;
      });
    }
  }

  /** 範囲の字句（副問い合わせの中は除く）を見る。 */
  outside(core: Core, [start, end]: [number, number], see: (t: Tok, i: number) => void): void {
    for (let i = start; i < end; i++) {
      if (core.subs.has(i)) i = closing(this.toks, i);
      else see(this.toks[i], i);
    }
  }

  /** 式の中の副問い合わせと、IN 表。 */
  private subqueries(core: Core, start: number, end: number, scope: Scope | null): void {
    const { toks } = this;
    for (let i = start; i < end; i++) {
      if (is(toks[i], "kw", "IN") && named(toks[i + 1])) this.loose.add(fold(tokName(...toks[i + 1])));
      if (!is(toks[i], "punct", "(") || !selects(toks[i + 1])) continue;
      const close = closing(toks, i, end);
      if (close < 0) throw new Unreadable();
      core.subs.set(i, this.query(i + 1, close, scope, core));
      i = close;
    }
  }

  private from(core: Core, start: number, end: number, scope: Scope | null): void {
    const { toks } = this;
    let i = start;
    let join: Source["join"] = "from";
    let using = false;
    const at = (j: number): Tok => (j < end ? toks[j] : ["", ""]);
    for (;;) {
      const s: Source = { alias: "", join, on: [], using, core, table: null, query: null, cte: null, conds: [], dead: false };
      if (is(at(i), "punct", "(") && selects(at(i + 1))) {
        const close = closing(toks, i, end);
        if (close < 0) throw new Unreadable();
        // FROM の副問い合わせは、並べた表の列は見えない（外側の SELECT の列だけ）
        s.query = this.query(i + 1, close, scope, core.parent);
        i = close + 1;
      } else {
        if (!named(at(i))) throw new Unreadable(); // 括弧の JOIN …
        const name = tokName(...at(i));
        i++;
        if (is(at(i), "punct", ".")) throw new Unreadable(); // main.T
        if (is(at(i), "punct", "(")) {
          // 表を返す関数（json_each など）
          const close = closing(toks, i, end);
          if (close < 0) throw new Unreadable();
          this.subqueries(core, i + 1, close, scope);
          i = close + 1;
        } else {
          for (let e = scope; e && !s.cte; e = e.up) s.cte = e.ctes.get(fold(name)) ?? null;
          if (!s.cte && this.known.has(fold(name))) s.table = fold(name);
        }
        s.alias = name;
      }
      if (is(at(i), "kw", "AS")) {
        i++;
        if (!named(at(i))) throw new Unreadable();
        s.alias = tokName(...at(i));
        i++;
      } else if (named(at(i))) {
        s.alias = tokName(...at(i));
        i++;
      }
      if (is(at(i), "kw", "INDEXED") || is(at(i), "kw", "NOT")) throw new Unreadable();
      if (is(at(i), "kw", "ON")) {
        i++;
        const from = i;
        let depth = 0;
        while (i < end) {
          const t = toks[i];
          if (opens(t)) depth++;
          else if (closes(t)) depth--;
          else if (!depth && (is(t, "punct", ",") || (t[0] === "kw" && JOIN_WORDS.has(t[1])))) break;
          i++;
        }
        s.on = toks.slice(from, i);
        if (!s.on.length) throw new Unreadable();
        this.subqueries(core, from, i, scope);
      } else if (is(at(i), "kw", "USING")) {
        const close = is(at(i + 1), "punct", "(") ? closing(toks, i + 1, end) : -1;
        if (close < 0) throw new Unreadable();
        i = close + 1;
        s.using = true;
      }
      if (!core.sources.length && (s.on.length || s.using)) throw new Unreadable();
      core.sources.push(s);
      this.sources.push(s);
      if (i >= end) return;
      using = false;
      if (is(at(i), "punct", ",")) {
        join = "cross";
        i++;
        continue;
      }
      if (is(at(i), "kw", "NATURAL")) {
        using = true;
        i++;
      }
      join = "inner";
      if (is(at(i), "kw", "INNER")) i++;
      else if (is(at(i), "kw", "CROSS")) {
        join = "cross";
        i++;
      } else if (["LEFT", "RIGHT", "FULL"].some((k) => is(at(i), "kw", k))) {
        if (is(at(i), "kw", "LEFT")) join = "left";
        else core.blocked = true;
        i++;
        if (is(at(i), "kw", "OUTER")) i++;
      }
      if (!is(at(i), "kw", "JOIN")) throw new Unreadable();
      i++;
    }
  }
}

// ---- 列のもと -----------------------------------------------------------------------------------

const queryOf = (s: Source): Query | null => s.query ?? s.cte?.query ?? null;

/** SELECT の計画: 条件を、書いた所からもとの表まで届ける。 */
class Flow {
  readonly reader: Reader;
  root: Query | null = null;
  seq = 0;
  kept: Kept[] = [];
  /** 使い方の条件で、送らないもの。 */
  keptOf = new Map<Source, Kept[]>();
  private busy = new Set<Core>();

  constructor(toks: Tok[], readonly known: Known, readonly values: Record<string, unknown>, readonly clock: boolean) {
    this.reader = new Reader(toks, known);
    let end = toks.length;
    if (end && is(toks[end - 1], "punct", ";")) end--;
    try {
      if (selects(toks[0])) this.root = this.reader.query(0, end, null, null);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
    }
    for (const c of this.reader.ctes) if (this.reader.loose.has(c.name)) c.query!.stray = true;
  }

  /** 列の名前（分からなければ null）。 */
  names(s: Source): { has(name: string): boolean } | null {
    if (s.table !== null) return this.known.get(s.table)![1];
    const q = queryOf(s);
    const list = q && this.columns(q);
    return list ? new Set(list) : null;
  }

  /** 問いの結果の列の名前（fold。分からなければ null）。 */
  columns(q: Query): string[] | null {
    if (q.columns) return q.columns.map(fold);
    if (q.names === undefined) q.names = this.outs(q.cores[0])?.map((o) => o.name) ?? null;
    return q.names;
  }

  /** SELECT の結果の列（* を開いて。分からなければ null）。 */
  outs(core: Core): Out[] | null {
    if (core.outs !== undefined) return core.outs;
    if (core.opaque || !core.items.length || this.busy.has(core)) return null;
    this.busy.add(core);
    try {
      return (core.outs = this.expand(core));
    } finally {
      this.busy.delete(core);
    }
  }

  private expand(core: Core): Out[] | null {
    const out: Out[] = [];
    const star = (sources: Source[]): boolean => {
      for (const s of sources) {
        const names = s.table !== null ? [...(this.known.get(s.table)![1]?.keys() ?? [])] : this.columns(queryOf(s) ?? ({ columns: null, names: null } as Query)) ?? [];
        if (!names.length) return false;
        for (const n of names) out.push({ name: n, title: "", node: names.filter((x) => x === n).length > 1 ? null : ["col", s.alias, n, s], item: [] });
      }
      return sources.length > 0;
    };
    for (const item of core.items) {
      if (item.length === 1 && is(item[0], "other", "*")) {
        // USING・NATURAL の * は、同じ列を 1 つにまとめる
        if (core.sources.some((s) => s.using) || !star(core.sources)) return null;
        continue;
      }
      if (item.length === 3 && named(item[0]) && is(item[1], "punct", ".") && is(item[2], "other", "*")) {
        const alias = fold(tokName(...item[0]));
        if (!star(core.sources.filter((s) => fold(s.alias) === alias))) return null;
        continue;
      }
      const n = item.length;
      let expr = item;
      let name = "";
      const last = item[n - 1];
      if (n > 1 && is(item[n - 2], "kw", "AS")) {
        name = last[0] === "str" ? last[1].slice(1, -1) : tokName(...last);
        expr = item.slice(0, -2);
      } else if (n > 1 && named(last) && !["op", "other"].includes(item[n - 2][0]) && !is(item[n - 2], "punct", ".") && !["AND", "OR", "NOT", "LIKE", "IN", "COLLATE", "IS"].some((k) => is(item[n - 2], "kw", k))) {
        name = tokName(...last);
        expr = item.slice(0, -1);
      }
      let node: Node | null = null;
      try {
        const parser = new Parser(expr);
        node = parser.operand();
        if (parser.i !== expr.length || !["col", "head", "str", "num"].includes(node[0])) node = null;
      } catch (e) {
        if (!(e instanceof ParseError)) throw e;
      }
      const shown = name || (node?.[0] === "col" ? (node[2] as string) : tokText(expr));
      out.push({ name: fold(shown), title: name, node: node && this.bind(core, node, false), item: expr });
    }
    return out;
  }

  /** 列がどの FROM のものか（外側の SELECT のものも）。決まらなければ null。aliases: SELECT で付けた名前も見る（WHERE・GROUP BY）。 */
  private find(core: Core, c: Node, aliases: boolean): Node | null {
    const [, q, name] = c as [string, string | null, string];
    const at = (s: Source): Node => ["col", q, name, s];
    for (let k: Core | null = core; k; k = k.parent) {
      if (k.opaque) return null;
      if (q !== null) {
        const mine = k.sources.filter((s) => fold(s.alias) === fold(q));
        if (mine.length > 1) return null;
        if (mine.length) return at(mine[0]);
        continue;
      }
      const lists = k.sources.map((s) => this.names(s));
      if (lists.includes(null)) return k.sources.length === 1 && !k.parent ? at(k.sources[0]) : null;
      const found = k.sources.filter((_s, i) => lists[i]!.has(fold(name)));
      if (found.length) return found.length === 1 ? at(found[0]) : null;
      if (aliases || k !== core) {
        const outs = (this.outs(k) ?? []).filter((o) => o.name === fold(name));
        if (outs.length) return k === core && outs.length === 1 ? outs[0].node : null;
      }
    }
    // どこにもない名前（rowid など）は、表が 1 つだけならその表の列として（送れない理由を言う）
    return !core.parent && core.sources.length === 1 ? at(core.sources[0]) : null;
  }

  /** 木の列に FROM を付ける（付けられない列があれば null）。 */
  bind(core: Core, tree: Node, aliases = true): Node | null {
    return swap(tree, (c) => (c[3] ? c : this.find(core, c, aliases)));
  }

  /** この列の値は、ある表の使い方のある列の値のどれかか（まとめる・LIMIT があっても）。 */
  origin(s: Source, name: string): { source: Source; column: string } | null {
    if (s.table !== null) return { source: s, column: name };
    const q = queryOf(s);
    return q && this.originOf(q, this.columns(q)?.indexOf(fold(name)) ?? -1);
  }

  originOf(q: Query, index: number): { source: Source; column: string } | null {
    if (index < 0 || q.cores.length !== 1 || q.recursive || q.cores[0].opaque) return null;
    const node = this.outs(q.cores[0])?.[index]?.node;
    return node?.[0] === "col" && node[3].core === q.cores[0] ? this.origin(node[3], node[2]) : null;
  }

  /** 列の値の種類（UNION で、ほかの SELECT の値と比べ方がそろうか）。 */
  private kind(node: Node | null): "number" | "text" | "null" | "" {
    if (!node) return "";
    if (node[0] === "head" || node[0] === "str") return "text";
    if (node[0] === "num") return "number";
    const [, , name, s] = node as [string, unknown, string, Source];
    if (s.table !== null) {
      const names = this.known.get(s.table)![1];
      const type = names instanceof Map ? names.get(fold(name)) : undefined;
      return type === "TEXT" ? "text" : type === "INTEGER" || type === "REAL" ? "number" : "";
    }
    const q = queryOf(s);
    const i = q && !q.recursive ? (this.columns(q)?.indexOf(fold(name)) ?? -1) : -1;
    if (i < 0) return "";
    const kinds = new Set(q!.cores.map((_c, k) => this.kindAt(q!, k, i)));
    return kinds.size === 1 ? [...kinds][0] : "";
  }

  private kindAt(q: Query, core: number, index: number) {
    const o = this.outs(q.cores[core])?.[index];
    if (o && o.item.length === 1 && is(o.item[0], "kw", "NULL")) return "null";
    return this.kind(o?.node ?? null);
  }

  /** 字句に出る列の、もとの表の列の名前（fold。計算した列は、その式の列も）。 */
  touched(core: Core, toks: Tok[]): string[] {
    const out = new Set<string>();
    const seen = new Set<string>();
    const ids = new Map<Core, number>();
    const walk = (k: Core, list: Tok[]) => {
      for (const t of list) if (named(t)) name(k, fold(tokName(...t)));
    };
    const name = (k: Core, n: string) => {
      if (!ids.has(k)) ids.set(k, ids.size);
      const id = `${ids.get(k)} ${n}`;
      if (seen.has(id)) return;
      seen.add(id);
      out.add(n);
      for (let up: Core | null = k; up; up = up.parent) {
        for (const o of up.items.length ? (this.outs(up) ?? []) : []) if (up === k && o.name === n && o.item.length > 1) walk(up, o.item);
        for (const s of up.sources) {
          const q = queryOf(s);
          const i = q ? (this.columns(q)?.indexOf(n) ?? -1) : -1;
          if (i < 0) continue;
          for (const c of q!.cores) {
            const o = this.outs(c)?.[i];
            if (!o) continue;
            if (o.item.length) walk(c, o.item);
            else name(c, o.name);
          }
        }
      }
    };
    walk(core, toks);
    return [...out];
  }

  // ---- 条件を届ける -----------------------------------------------------------------------------

  /** 問いを外側から順に: 自分の WHERE・ON と外側から届いた条件を、FROM の表・副問い合わせに分ける。 */
  run(): void {
    if (!this.root) return;
    this.root.refs.push({ conds: [], dead: false });
    const order: Query[] = [];
    const state = new Map<Query, "open" | "done">();
    const visit = (q: Query) => {
      state.set(q, "open");
      for (const c of q.cores) {
        for (const n of [...c.sources.map(queryOf), ...c.subs.values()]) {
          if (!n) continue;
          if (state.get(n) === "open") n.recursive = true;
          else if (!state.has(n)) visit(n);
        }
      }
      state.set(q, "done");
      order.push(q);
    };
    visit(this.root);
    for (const c of this.reader.ctes) if (c.query!.stray && !state.has(c.query!)) visit(c.query!);
    // どこからも使わない WITH の表は、どの行も要らない
    for (const s of this.reader.sources) if (!order.some((q) => q.cores.includes(s.core))) s.dead = true;
    for (const q of order.reverse()) {
      for (const c of q.cores) this.own(c);
      this.deliver(q);
      for (const c of q.cores) {
        for (const s of c.sources) queryOf(s)?.refs.push({ conds: s.conds, dead: s.dead });
        for (const sub of c.subs.values()) sub.refs.push({ conds: sub.semi, dead: false });
      }
    }
  }

  private keep(text: string, why: string, columns: string[], s?: Source): void {
    if (s && s.table !== null) push(this.keptOf, s, [text, why, columns] as Kept);
    else this.kept.push([text, why, columns]);
  }

  /** SELECT の WHERE と ON。 */
  private own(core: Core): void {
    if (core.blocked) {
      for (const toks of [core.where, ...core.sources.map((s) => s.on)]) if (toks.length) this.keep(tokText(toks), WHY_JOIN, this.touched(core, toks));
      return;
    }
    for (const piece of parts(core.where)) this.add(core, piece, null);
    // 内部結合の ON は WHERE と同じ。LEFT JOIN の ON は右の表だけを絞る。
    for (const s of core.sources) for (const piece of parts(s.on)) this.add(core, piece, s.join === "left" ? s : null);
  }

  private add(core: Core, whole: Tok[], right: Source | null): void {
    // 全体を囲む括弧は外し、中の AND で分ける
    const piece = unwrap(whole);
    if (piece !== whole) {
      const inner = parts(piece);
      if (inner.length > 1) {
        for (const x of inner) this.add(core, x, right);
        return;
      }
    }
    const columns = this.touched(core, piece);
    let tree: Node;
    try {
      tree = settle(new Parser(piece).parse(), this.values, this.clock);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      if (!this.semi(core, piece, right)) this.keep(tokText(piece), WHY_PARSE, columns);
      return;
    }
    for (const p of flat(tree)) this.put(core, { tree: p, text: treeSql(p, sqliteOperand) || tokText(piece), columns, seq: this.seq++ }, right);
  }

  /** WHERE（right なら、その LEFT JOIN の ON）の条件 1 つを、FROM のどれかに。 */
  private put(core: Core, cond: Cond, right: Source | null): void {
    const { text, columns } = cond;
    if (!columnsOf(cond.tree).length) {
      // 値だけの条件が偽: この SELECT（LEFT JOIN の右の表）の行はどれも要らない
      const v = constantOf(cond.tree, this.values);
      if (v === 0 || v === null) for (const s of right ? [right] : core.sources) s.dead = true;
      return;
    }
    const p = this.bind(core, cond.tree);
    if (!p) return this.keep(text, WHY_WHICH, columns);
    // 決まった値に付けた名前（SELECT 3 AS X … WHERE X = 3）
    if (!columnsOf(p).length) return this.put(core, { ...cond, tree: p }, right);
    const found = columnsOf(p).map((c) => c[3] as Source);
    if (p[0] === "cmp" && p[1] === "=" && p[2][0] === "col" && p[3][0] === "col" && found[0] !== found[1]) {
      const [a, b] = [p[2], p[3]];
      for (const [mine, other] of [[b, a], [a, b]]) if (mine[3].core === core && (right === null || right === mine[3])) this.key(mine, other[3], other[2], cond);
      return;
    }
    if (found.some((s) => s.core !== core)) return p[0] === "key" ? undefined : this.keep(text, WHY_OUTER, columns);
    const s = found[0];
    if (found.some((x) => x !== s)) return this.keep(text, WHY_TWO, columns);
    if (right !== null && s !== right) return this.keep(text, WHY_ON, columns, s);
    if (right === null && s.join === "left" && p[0] !== "key" && !nullRejected(p, this.values)) return this.keep(text, WHY_NULL, columns, s);
    s.conds.push({ ...cond, tree: p });
  }

  /** 結合キー: target の列の値は、source の列の値のどれか。 */
  private key(target: Node, source: Source, column: string, cond: Cond): void {
    (target[3] as Source).conds.push({ ...cond, tree: ["key", target, { source, column }], seq: this.seq++ });
  }

  /** F IN (SELECT G …)・EXISTS (SELECT … WHERE G = F): F の表と中の表を、互いの値で絞る。その形でなければ false。 */
  private semi(core: Core, piece: Tok[], right: Source | null): boolean {
    const cond = (): Cond => ({ tree: [], text: tokText(piece), columns: this.touched(core, piece), seq: this.seq++ });
    const mine = (c: Node | null) => c?.[0] === "col" && c[3].core === core && (right === null || right === c[3]);
    const whole = (at: number) => is(piece[at], "punct", "(") && closing(piece, at) === piece.length - 1 ? core.subs.get(this.reader.place.get(piece[at])!) : undefined;
    if (is(piece[0], "kw", "EXISTS")) {
      const q = whole(1);
      const inner = q?.cores.length === 1 ? q.cores[0] : null;
      if (!q || !inner || inner.opaque || inner.blocked || this.gathers(inner)) return false;
      let any = false;
      const see = (toks: Tok[]) => {
        const x = unwrap(toks);
        const list = parts(x);
        if (list.length > 1) return list.forEach(see);
        try {
          const p = this.bind(inner, new Parser(x).parse());
          if (!p || p[0] !== "cmp" || p[1] !== "=" || p[2][0] !== "col" || p[3][0] !== "col") return;
          for (const [a, b] of [[p[2], p[3]], [p[3], p[2]]]) {
            if (a[3].core !== inner || !mine(b)) continue;
            this.key(b, a[3], a[2], cond());
            any = true;
          }
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
        }
      };
      for (const x of parts(inner.where)) see(x);
      return any;
    }
    const c = columnAt(piece, 0);
    const q = c && is(piece[c[1]], "kw", "IN") ? whole(c[1] + 1) : undefined;
    const f = c && q ? this.bind(core, c[0]) : null;
    if (!q || !f || !mine(f)) return false;
    const from = this.originOf(q, 0);
    if (from) this.key(f, from.source, from.column, cond());
    q.semi.push({ ...cond(), tree: ["key", ["col", null, "", null, 0], { source: f[3], column: f[2] }] });
    return true;
  }

  /** まとめる SELECT か（中の副問い合わせに書いた、この SELECT の列の集計関数も）。 */
  private gathers(core: Core): boolean {
    if (core.grouped) return true;
    const { toks } = this.reader;
    const inside = (q: Query): boolean => q.cores.some((c) => {
      let found = c.opaque;
      this.reader.outside(c, c.range, (t, i) => {
        if (found || t[0] !== "word" || !AGGREGATES.has(t[1].toLowerCase()) || !is(toks[i + 1], "punct", "(")) return;
        const end = closing(toks, i + 1);
        for (let j = i + 2; j < end; j++) {
          const at = is(toks[j - 1], "punct", ".") ? null : columnAt(toks, j);
          if (at && !is(toks[at[1]], "punct", "(") && this.bind(c, at[0], false)?.[3]?.core !== c) found = true;
        }
      });
      return found || [...c.subs.values()].some(inside);
    });
    return (core.grouped = [...core.subs.values()].some(inside));
  }

  /** まとめる列（GROUP BY）を、比べる文字に。 */
  private groupKeys(core: Core): Set<string> {
    const outs = this.outs(core);
    const out = new Set<string>();
    for (const g of core.group) {
      let node: Node | null = null;
      if (g.length === 1 && g[0][0] === "num") node = outs?.[Number(g[0][1]) - 1]?.node ?? null;
      else {
        try {
          const parser = new Parser(g);
          node = parser.operand();
          node = parser.i === g.length && ["col", "head"].includes(node[0]) ? this.bind(core, node) : null;
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
        }
      }
      if (node) out.add(this.same(node));
    }
    return out;
  }

  private numbers = new Map<Source, number>();
  private same(node: Node): string {
    const c = columnsOf(node)[0];
    if (!c) return "";
    const s = c[3] as Source;
    if (!this.numbers.has(s)) this.numbers.set(s, this.numbers.size);
    return `${node[0] === "head" ? node[3] : ""} ${this.numbers.get(s)} ${fold(c[2])}`;
  }

  /** 問いの結果の列 index の条件を、SELECT 1 つの中の条件にできるか。できればその列、できなければ理由。 */
  private through(q: Query, k: number, index: number): Node | string {
    const core = q.cores[k];
    if (core.opaque) return WHY_UNREAD;
    if (core.blocked) return WHY_JOIN;
    if (core.windowed) return WHY_WINDOW;
    const outs = this.outs(core);
    if (!outs || index < 0 || index >= outs.length || (q.cores.length > 1 && q.cores.some((c) => this.outs(c)?.length !== outs.length))) return WHY_WHICH;
    const { node } = outs[index];
    if (!node) return this.gathers(core) ? WHY_GROUP : WHY_CALC;
    if (columnsOf(node).length && this.gathers(core)) {
      const keys = this.groupKeys(core);
      if (!keys.has(this.same(node)) && !(node[0] === "head" && keys.has(this.same(node[1])))) return WHY_GROUP;
    }
    if (q.cores.length > 1) {
      // SQLite は、数の列と文字の列を UNION すると型をなくして比べる: 数の列は、どの SELECT でも数のときだけ
      const kinds = q.cores.map((_c, i) => this.kindAt(q, i, index));
      if (kinds[k] === "" || (kinds[k] === "number" && kinds.some((x) => x !== "number" && x !== "null"))) return WHY_CALC;
    }
    return node;
  }

  private deliver(q: Query): void {
    const refs = q.refs.filter((r) => !r.dead);
    const dead = (core: Core) => core.sources.forEach((s) => (s.dead = true));
    if (q.stray) return;
    if (!refs.length) return q.cores.forEach(dead);
    const barrier = q.recursive ? WHY_RECURSIVE : q.limited ? WHY_LIMIT : "";
    const lost = (c: Cond, why: string) => {
      if (c.tree[0] !== "key") this.keep(c.text, why, c.columns);
    };
    if (barrier) return refs.forEach((r) => r.conds.forEach((c) => lost(c, barrier)));
    const names = this.columns(q);
    q.cores.forEach((core, k) => {
      const inside = (c: Cond): Cond | string => {
        let why = "";
        const tree = swap(c.tree, (o) => {
          const at = o[4] ?? (names && names.indexOf(fold(o[2])) === names.lastIndexOf(fold(o[2])) ? names.indexOf(fold(o[2])) : -1);
          const node = this.through(q, k, at);
          if (typeof node !== "string") return node;
          why = node;
          return null;
        });
        if (!tree) return why || WHY_CALC;
        // 決まった数と文字の比べ方は、UNION の型で変わる
        if (q.cores.length > 1 && !columnsOf(tree).length && /"num/.test(JSON.stringify(tree)) && /"(str|param)"/.test(JSON.stringify(tree))) return WHY_CALC;
        return { ...c, tree };
      };
      const moved = refs.map((r) => r.conds.flatMap((c) => {
        const x = inside(c);
        if (typeof x === "string") lost(c, x);
        return typeof x === "string" ? [] : [x];
      }));
      if (moved.length === 1) return moved[0].forEach((c) => this.put(core, c, null));
      // 何度も使う WITH: 使い方ごとの条件を、FROM の表ごとに OR で
      const alive = moved.filter((list) => !list.some((c) => !columnsOf(c.tree).length && [0, null].includes(constantOf(c.tree, this.values) as 0)));
      if (!alive.length) return dead(core);
      const lists = alive.map((list) => list.filter((c) => c.tree[0] !== "key" && columnsOf(c.tree).length));
      const only = (c: Cond, s: Source) => columnsOf(c.tree).every((x) => x[3] === s);
      for (const s of core.sources) {
        const mine = lists.map((list) => list.filter((c) => only(c, s)));
        if (mine.every((list) => !list.length)) continue;
        if (mine.some((list) => !list.length)) {
          for (const c of mine.flat()) this.keep(c.text, WHY_USES, c.columns);
          continue;
        }
        const words = [...new Set(mine.map((list) => list.map((c) => c.text).join(" AND ")))];
        const tree: Node = ["or", mine.map((list) => (list.length > 1 ? ["and", list.map((c) => c.tree)] : list[0].tree))];
        this.put(core, { tree, text: words.length > 1 ? words.map((w) => `(${w})`).join(" OR ") : words[0], columns: [...new Set(mine.flat().flatMap((c) => c.columns))], seq: this.seq++ }, null);
      }
    });
  }

  /** 結果の列の名前（付けたとおり。付けていなければ、もとの列の名前）。表の列なら、その表（fold）と列。 */
  title(q: Query, index: number): string | [string, string] {
    if (q.columns) return q.columns[index] ?? "";
    const o = this.outs(q.cores[0])?.[index];
    if (!o || o.title || o.node?.[0] !== "col") return o?.title || o?.name || "";
    const s = o.node[3] as Source;
    if (s.table !== null) return [s.table, o.name];
    const inner = queryOf(s);
    return inner && !inner.recursive ? this.title(inner, this.columns(inner)?.indexOf(fold(o.node[2])) ?? -1) : o.name;
  }

  /** 結果の列 index を範囲で絞るのと、ある表の列を範囲で絞るのとが同じなら、その使い方と列（日付の頭でも）。 */
  filterable(q: Query, index: number): { source: Source; column: string; head: boolean } | null {
    if (q.cores.length !== 1 || q.limited || q.recursive || q.stray || q.cores[0].blocked) return null;
    const node = this.through(q, 0, index);
    if (typeof node === "string" || (node[0] !== "col" && node[0] !== "head")) return null;
    const c = node[0] === "head" ? node[1] : node;
    const s = c[3] as Source;
    if (s.core !== q.cores[0]) return null;
    if (s.table !== null) return { source: s, column: c[2], head: node[0] === "head" };
    const inner = queryOf(s);
    if (!inner || inner.refs.length > 1) return null;
    const got = this.filterable(inner, this.columns(inner)?.indexOf(fold(c[2])) ?? -1);
    return got && { ...got, head: got.head || node[0] === "head" };
  }
}

const push = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
  const list = m.get(k);
  if (list) list.push(v);
  else m.set(k, [v]);
};

/** 木の列を置き換える（f が null を返したら null）。日付の頭の列に、日付の頭を入れたら 1 つに。 */
function swap(tree: Node, f: (c: Node) => Node | null): Node | null {
  if (tree[0] === "col") return f(tree);
  if (tree[0] === "head" || tree[0] === "key") {
    const c = f(tree[1]);
    if (!c) return null;
    if (tree[0] === "key") return c[0] === "col" ? ["key", c, tree[2]] : null;
    return c[0] === "col" ? ["head", c, tree[2], tree[3]] : c[0] === "head" ? ["head", c[1], tree[2], c[3] === tree[3] ? c[3] : `${tree[3]} ${c[3]}`] : null;
  }
  const out: Node = [];
  for (const x of tree) {
    if (!Array.isArray(x)) {
      out.push(x);
      continue;
    }
    const y = typeof x[0] === "string" ? swap(x, f) : x.map((z: Node) => swap(z, f));
    if (!y || (typeof x[0] !== "string" && y.includes(null))) return null;
    out.push(y);
  }
  return out;
}

// ---- 計画 --------------------------------------------------------------------------------------

/**
 * SQL のうちサーバーでできること。tables（fold した名前 → [名前, fold した列名か null]）を使う SELECT でなければ null。
 * clock: NOW()・date('now', …) を今の時刻で計算してよいか。
 */
export function planOf(sql: string, values: Record<string, unknown> = {}, tables: Known = new Map(), clock = true): Plan | null {
  const toks = tokens(sql);
  if (!toks?.length) return null;
  const flow = new Flow(toks, tables, values, clock);
  if (!flow.root) return null;
  flow.run();
  const uses = flow.reader.sources.filter((s) => s.table !== null);
  if (!uses.length) return null;
  const plan: Plan = { tables: new Map(), own: new Set(), parts: new Map(), keys: [], kept: new Map(), names: new Map(), dead: new Set(), stray: new Set() };
  const ids = new Map<Source, string>();
  for (const s of uses) {
    let id = fold(s.alias);
    for (let n = 2; plan.tables.has(id); n++) id = `${fold(s.alias)} ${n}`;
    ids.set(s, id);
    const name = tables.get(s.table!)![0];
    plan.tables.set(id, name);
    plan.names.set(id, s.alias);
    if (s.dead) plan.dead.add(id);
    if (flow.reader.loose.has(s.table!)) plan.stray.add(name);
  }
  for (const n of flow.reader.loose) if (tables.has(n)) plan.stray.add(tables.get(n)![0]);
  const once = (list: Kept[]) => list.filter((x, i) => list.findIndex((y) => y[0] === x[0] && y[1] === x[1]) === i);
  if (flow.kept.length) plan.kept.set("", once(flow.kept));
  const keys: [number, Key][] = [];
  for (const s of uses) {
    const id = ids.get(s)!;
    const alone = uses.filter((x) => x.table === s.table).length === 1 && !flow.reader.loose.has(s.table!);
    if (alone) plan.own.add(id);
    for (const c of once(flow.keptOf.get(s) ?? [])) push(plan.kept, id, c);
    for (const c of s.conds) {
      if (c.tree[0] !== "key") push(plan.parts, id, { alias: id, text: c.text, tree: c.tree });
      else if (alone) {
        const from = flow.origin(c.tree[2].source, c.tree[2].column);
        const key = from && ids.has(from.source) ? { source: ids.get(from.source)!, sourceColumn: from.column, target: id, targetColumn: c.tree[1][2] as string } : null;
        if (key && !keys.some(([, k]) => JSON.stringify(k) === JSON.stringify(key))) keys.push([c.seq, key]);
      }
    }
  }
  plan.keys = keys.sort((a, b) => a[0] - b[0]).map(([, k]) => k);
  return plan;
}

/** 結果の列（fold した名前）→ 範囲で絞ると表の列を絞ったのと同じになるとき [結果の名前, 表の名前, 表の列, 日付の頭か]、ほかは null。 */
export type Outputs = Map<string, [string, string, string, boolean] | null>;

/**
 * SQL の結果の列のもと。[…] の列は、結果をその列の範囲で絞るのと、表をその範囲だけ読んでから問うのとが同じになる
 * （LIMIT・窓関数・まとめた後の値・2 回使う表では、同じにならないので null）。列が分からない SQL は null。
 */
export function outputsOf(sql: string, tables: { name: string; columns: Column[] }[]): Outputs | null {
  const toks = tokens(sql);
  if (!toks?.length) return null;
  const known: Known = new Map(tables.map((t) => [fold(t.name), [t.name, new Map(t.columns.map((c) => [fold(c.name), c.type]))]]));
  const flow = new Flow(toks, known, {}, false);
  if (!flow.root) return null;
  flow.run();
  const names = flow.columns(flow.root);
  if (!names) return null;
  const columnOf = (table: string, column: string) => tables.find((t) => fold(t.name) === table)?.columns.find((c) => fold(c.name) === fold(column))?.name;
  const out: Outputs = new Map();
  names.forEach((name, i) => {
    const got = flow.filterable(flow.root!, i);
    const alone = got && !flow.reader.loose.has(got.source.table!) && flow.reader.sources.filter((s) => s.table === got.source.table).length === 1;
    // 同じ名前の列が 2 つあって別のものなら、どちらを指すか決めない
    const column = alone ? columnOf(got.source.table!, got.column) : undefined;
    const title = flow.title(flow.root!, i);
    const shown = typeof title === "string" ? title : (columnOf(...title) ?? title[1]);
    const now: [string, string, string, boolean] | null = column ? [shown, known.get(got!.source.table!)![0], column, got!.head] : null;
    const had = out.get(name);
    out.set(name, !out.has(name) || (had && now && had[1] === now[1] && had[2] === now[2]) ? now : null);
  });
  return out;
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
