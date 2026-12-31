// SQL の組み立て（WITH・副問い合わせ・UNION・結合）を木に読み、WHERE・ON の条件と結合キーを、もとの表まで届ける。DOM なし。
//
// どの使い方（FROM に書いた表 1 つ）にも、「この条件に合わない行は、あってもなくても SQL の答えが変わらない」条件だけを付ける:
// - WHERE と内部結合の ON の、その表の列だけの部分。LEFT JOIN の右は、行がないとき（NULL）に真にならない部分と、その ON
// - 外側の条件は、内側の結果の列が表の列そのもの（か日付の頭・決まった値）のとき、内側の WHERE に書いたのと同じ。
//   まとめる問い（GROUP BY）はまとめる列だけ、窓関数は PARTITION BY の列だけ（組ごとなくなり、残る組の値は同じ）。
//   LIMIT・WITH RECURSIVE の中へは届けない（先に行を減らすと答えが変わる）
// - UNION などは、それぞれの SELECT へ。何度も使う WITH は、使う所ごとに別の副問い合わせとして読む
// - 結合キー（この列の値は、あの列の値のどれか）でつながる列には、相手の列だけの条件も同じに効く（infer）
// - 位置の結合キー（この列の形は、あの列の形のどれかの km 以内: ST_INTERSECTS・ST_NEAR・ST_DISTANCE_KM(…) <= km）も、同じように表まで届ける
// - 外の列を使わない副問い合わせは、その表を読んだ時点で、先に答えを求めておける（Ask。plan.ts がキー・比べる値に使う）
// 読み解けない SELECT があれば、そこに名前の出る表・WITH は「どんな行も要る」とする（stray）。
import { type Clock, type Node, Parser, ParseError, closes, columnsOf, constantOf, each, flat, has, nearKm, nullRejected, opened, opens, operands, parts, settle, sqliteOperand, tokText, treeSql } from "./condition";
import type { Column } from "./engine";
import { Tok, fold, is, tokName, tokens } from "./text";

// 条件をサーバーへ送らない理由（「読み込み計画」）。
export const WHY_PARSE = "関数・計算・副問い合わせなどを含む（PC で計算）";
export const WHY_TWO = "2 つ以上の表にまたがる";
export const WHY_WHICH = "どの表の列か特定できない（表の別名を付けると送信可能）";
export const WHY_NULL = "LEFT JOIN の右の表で、結合する行がないとき（NULL）も真になる";
export const WHY_ON = "LEFT JOIN の条件で、右の表以外の列（左の表の行は減らない）";
export const WHY_JOIN = "RIGHT JOIN・FULL JOIN のある SELECT（行を減らすと結合の結果が変わる）";
export const WHY_OUTER = "外側の SELECT の列との比較";
export const WHY_CALC = "WITH・副問い合わせで計算した列（中の WHERE に書くと送信可能）";
export const WHY_GROUP = "集計後の値（GROUP BY・集計関数）の条件（まとめる列の条件なら送信可能）";
export const WHY_WINDOW = "窓関数（OVER）のある WITH・副問い合わせの外の条件（PARTITION BY の列の条件か、中の WHERE に書くと送信可能）";
export const WHY_LIMIT = "LIMIT のある WITH・副問い合わせの外の条件（中の WHERE に書くと送信可能）";
export const WHY_RECURSIVE = "WITH RECURSIVE の外の条件（中の WHERE に書くと送信可能）";
export const WHY_UNREAD = "解析できない書き方の中";
export const WHY_FAR = "近さ（km）が固定の数でない（行ごとに異なる・未入力）";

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
  /** 結合キーの相手の列から分かった条件（送れなくても言わない）。 */
  derived?: true;
}

/**
 * target の行を、先に読んだ値で絞れる結合キー。値は、source の列の値（source が "" ならなし）か、副問い合わせの答え
 * （ask: Plan.asks の番号。あれば、使う表をすべて読んだあとはこちら: source の列の値より少ない）。
 * nulls: 値に NULL がなければ、合う行と NULL の行（NOT IN (SELECT …) の中）。
 * near: 値と等しい行ではなく、値（形）のどれかの near km 以内にある行（位置の結合キー。0 なら重なる行）。
 */
export interface Key {
  source: string;
  sourceColumn: string;
  target: string;
  targetColumn: string;
  ask?: number;
  nulls?: true;
  near?: number;
}

/** 外の列を使わない副問い合わせ。uses の表を読めば、それだけで答えを求められる。 */
export interface Ask {
  /** 値を 1 列目に返す SQL。 */
  sql: string;
  /** 「副問い合わせ SELECT …」か「WITH の 名前」（「読み込み計画」）。 */
  text: string;
  /** 使う表の使い方。 */
  uses: string[];
  /** 値を比べるときの、列の型（SQLite の型の扱い。none は計算した値で、相手の列の型に合わせる）。 */
  kind: "text" | "number" | "none";
}

/** 送らない条件: 文字・理由・もとの表の列の名前（fold。WITH で名前を変えた列の、もとの列も）。 */
export type Kept = [text: string, why: string, columns: string[]];

/** 表の使い方ごとの計画。使い方は、SQL での別名（fold。同じ別名が 2 つあれば「別名 2」）で表す。 */
export interface Plan {
  /** 使い方 → 表の名前。 */
  tables: Map<string, string>;
  parts: Map<string, Part[]>;
  keys: Key[];
  /** 先に答えを求める副問い合わせ（条件の木の ["late", 番号, "value" か "list"]・Key.ask）。 */
  asks: Ask[];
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

/** 条件 1 つ。tree の列は ["col", 別名, 名前, Source]。derived: 結合キーの相手の列から分かった条件（送れなくても言わない）。 */
interface Cond {
  tree: Node;
  text: string;
  columns: string[];
  seq: number;
  derived?: true;
}

/** 結合キーの相手: 表・副問い合わせ source の列か、式の中の副問い合わせ query の結果の列 index。 */
interface From {
  source: Source | null;
  column: string;
  query: Query | null;
  index: number;
  nulls?: true;
}

/** LEFT JOIN 1 つ（右は、表 1 つか、括弧でまとめた結合）。 */
type Left = Record<string, never>;

/** FROM の 1 つ。table（表）か query（副問い合わせ・WITH）、どちらもなければ中の分からないもの。 */
interface Source {
  alias: string;
  using: boolean;
  core: Core;
  table: string | null;
  query: Query | null;
  /** この表を右に持つ LEFT JOIN（外側から）。 */
  lefts: Left[];
  /** 中を読むのをやめた WITH（使い方が多すぎる）。 */
  lost: boolean;
  conds: Cond[];
  dead: boolean;
  /** 結合キーの相手から分かった条件（同じものを 2 度足さない）。 */
  known?: Set<string>;
}

/** 結果の列。node: 表の列・日付の頭・COALESCE(列, 値)・決まった値（ほかの計算した列は null）。 */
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
  /** ON（left: その ON で右の行を選ぶ LEFT JOIN。内部結合なら、その結合を右に持つもの。なければ null）。 */
  ons: { toks: Tok[]; left: Left | null }[];
  where: Tok[];
  group: Tok[][];
  having: Tok[];
  /** まとめる（GROUP BY・HAVING・集計関数）。 */
  grouped: boolean;
  windowed: boolean;
  /** WINDOW の名前（fold）→ 括弧の中。 */
  named: Map<string, Tok[]>;
  /** RIGHT・FULL JOIN がある（この SELECT の条件は届けない）。 */
  blocked: boolean;
  /** 読み解けない。 */
  opaque: boolean;
  /** 式の中の副問い合わせ（開き括弧の番号 → 問い）。 */
  subs: Map<number, Query>;
  /** FROM の副問い合わせの範囲。 */
  froms: [number, number][];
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
  /** 外側から届いた条件（まだ・どこからも使わないなら null）。 */
  given: Cond[] | null;
  /** どの行も要らない。 */
  dead: boolean;
  /** 読み解けない所から使われる。 */
  stray: boolean;
  /** 式の中の副問い合わせへ、外側の表の値で絞るキー。 */
  semi: Cond[];
  names?: string[] | null;
  /** 字句の範囲と、書いた所。from: 括弧でまとめた結合（SELECT * FROM を付けて読む）。 */
  range: [number, number];
  scope: Scope | null;
  cte: Cte | null;
  from: boolean;
  asks?: Map<number, number>;
}

/** WITH の 1 つ。使う所ごとに読む。 */
interface Cte {
  name: string;
  columns: string[] | null;
  range: [number, number];
  scope: Scope;
  parent: Core | null;
  /** 読んでいる途中のもの（中で自分を使えば WITH RECURSIVE）。 */
  open: Query | null;
  used: boolean;
  /** 読み解けない所からの使い方・使わない WITH として読んだ。 */
  extra: "" | "unused" | "stray";
}

interface Scope {
  ctes: Map<string, Cte>;
  up: Scope | null;
}

class Unreadable extends Error {}

const CLAUSES = ["SELECT", "FROM", "WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT"];
const SETS = new Set(["UNION", "INTERSECT", "EXCEPT"]);
/** WITH を使う所ごとに読む数の上限（超えたら、その WITH の表はすべて読む）。 */
const MOST = 100;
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

/** at の ( から始まる引数の関数が、窓関数（… OVER。FILTER (…) を挟むことも）か。 */
function over(toks: Tok[], at: number): boolean {
  const word = (t: Tok | undefined, name: string) => t?.[0] === "word" && t[1].toUpperCase() === name;
  const next = closing(toks, at) + 1;
  return word(toks[next], "OVER") || (word(toks[next], "FILTER") && is(toks[next + 1], "punct", "(") && word(toks[closing(toks, next + 1) + 1], "OVER"));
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
  /** 読んだ順の、表の使い方。 */
  sources: Source[] = [];
  ctes: Cte[] = [];
  /** 読み解けない所に出る名前（fold）。 */
  loose = new Set<string>();
  place = new Map<Tok, number>();
  /** 読み解けない所から使う WITH（どの行も要る）。 */
  strays: Query[] = [];
  private copies = 0;
  constructor(readonly toks: Tok[], readonly known: Known) {
    toks.forEach((t, i) => this.place.set(t, i));
  }

  /** SQL 全体。 */
  all(end: number): Query {
    const root = this.query(0, end, null, null);
    for (let again = true; again;) {
      again = false;
      for (const cte of [...this.ctes]) {
        const extra = this.loose.has(cte.name) ? "stray" : cte.used ? "" : "unused";
        if (!extra || cte.extra === "stray" || cte.extra === extra) continue;
        cte.extra = extra;
        again = true;
        try {
          const q = this.copy(cte);
          q.stray = extra === "stray";
          if (q.stray) this.strays.push(q);
        } catch (e) {
          if (!(e instanceof Unreadable)) throw e;
          this.lose(...cte.range);
        }
      }
    }
    return root;
  }

  private lose(start: number, end: number): void {
    for (const t of this.toks.slice(start, end)) if (named(t)) this.loose.add(fold(tokName(...t)));
  }

  private copy(cte: Cte): Query {
    const q = blankQuery(cte.range, cte.scope);
    cte.open = q;
    try {
      return Object.assign(q, this.query(...cte.range, cte.scope, cte.parent), { columns: cte.columns, cte });
    } finally {
      cte.open = null;
    }
  }

  /** WITH の名前を使う所の、その中身（中で自分を使うときは同じもの。数が多すぎれば null）。 */
  private use(cte: Cte): Query | null {
    cte.used = true;
    if (cte.open) return cte.open;
    if (this.copies++ >= MOST) {
      this.loose.add(cte.name);
      return null;
    }
    return this.copy(cte);
  }

  query(start: number, end: number, up: Scope | null, parent: Core | null): Query {
    const { toks } = this;
    let i = start;
    let scope = up;
    if (is(toks[i], "kw", "WITH")) {
      i++;
      if (toks[i]?.[0] === "word" && toks[i][1].toUpperCase() === "RECURSIVE" && !is(toks[i + 1], "kw", "AS") && !is(toks[i + 1], "punct", "(")) i++;
      scope = { ctes: new Map(), up };
      for (;;) {
        if (i >= end || !named(toks[i])) throw new Unreadable();
        const cte: Cte = { name: fold(tokName(...toks[i])), columns: null, range: [0, 0], scope, parent, open: null, used: false, extra: "" };
        i++;
        if (is(toks[i], "punct", "(")) {
          const close = closing(toks, i, end);
          const list = commas(toks.slice(i + 1, close));
          if (close < 0 || list.some((x) => x.length !== 1 || !named(x[0]))) throw new Unreadable();
          cte.columns = list.map((x) => tokName(...x[0]));
          i = close + 1;
        }
        if (!is(toks[i], "kw", "AS")) throw new Unreadable();
        i++;
        if (is(toks[i], "kw", "NOT")) i++;
        if (toks[i]?.[0] === "word" && toks[i][1].toUpperCase() === "MATERIALIZED") i++;
        const close = is(toks[i], "punct", "(") ? closing(toks, i, end) : -1;
        if (close < 0 || scope.ctes.has(cte.name)) throw new Unreadable();
        scope.ctes.set(cte.name, cte);
        cte.range = [i + 1, close];
        this.ctes.push(cte);
        i = close + 1;
        if (!is(toks[i], "punct", ",")) break;
        i++;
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
    return { ...blankQuery([start, end], up), cores, limited };
  }

  /** SELECT 1 つ。読み解けなければ opaque（中の名前はすべて loose）。 */
  core(start: number, end: number, scope: Scope | null, parent: Core | null): Core {
    const core = blankCore(parent, [start, end]);
    const before = this.sources.length;
    try {
      if (is(this.toks[start], "kw", "VALUES")) this.subqueries(core, start + 1, end, scope);
      else this.select(core, start, end, scope);
      return core;
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
      this.sources.length = before;
      this.lose(start, end);
      return { ...blankCore(parent, [start, end]), opaque: true };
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
    const having = part("HAVING");
    if (having) core.having = toks.slice(...having);
    core.grouped = Boolean(group || having);
    const windows = part("WINDOW");
    for (const w of windows ? commas(toks.slice(...windows)) : []) {
      if (!named(w[0]) || !is(w[1], "kw", "AS") || !is(w[2], "punct", "(") || closing(w, 2) !== w.length - 1) throw new Unreadable();
      core.named.set(fold(tokName(...w[0])), w.slice(3, -1));
    }
    for (const r of [items, where, group, having, windows, part("ORDER", 2), part("LIMIT")]) {
      if (!r) continue;
      this.subqueries(core, ...r, scope);
      this.outside(core, r, (t, i) => {
        if (t[0] !== "word" || !is(toks[i + 1], "punct", "(")) return;
        if (t[1].toUpperCase() === "OVER") core.windowed = true;
        else if (AGGREGATES.has(t[1].toLowerCase()) && !over(toks, i + 1)) core.grouped = true;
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

  /** FROM の並び（括弧の中も）。lefts: この並びを右に持つ LEFT JOIN。 */
  private from(core: Core, start: number, end: number, scope: Scope | null, lefts: Left[] = []): void {
    const { toks } = this;
    let i = start;
    let left: Left | null = null;
    let using = false;
    let first = true;
    const at = (j: number): Tok => (j < end ? toks[j] : ["", ""]);
    for (;;) {
      const before = core.sources.length;
      i = this.item(core, i, end, scope, left ? [...lefts, left] : lefts);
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
        if (i === from || first) throw new Unreadable();
        core.ons.push({ toks: toks.slice(from, i), left: left ?? lefts[lefts.length - 1] ?? null });
        this.subqueries(core, from, i, scope);
      } else if (is(at(i), "kw", "USING")) {
        const close = is(at(i + 1), "punct", "(") ? closing(toks, i + 1, end) : -1;
        if (close < 0 || first) throw new Unreadable();
        i = close + 1;
        using = true;
      }
      if (using) for (const s of core.sources.slice(before)) s.using = true;
      if (i >= end) return;
      [first, left, using] = [false, null, false];
      if (is(at(i), "punct", ",")) {
        i++;
        continue;
      }
      if (is(at(i), "kw", "NATURAL")) {
        using = true;
        i++;
      }
      if (is(at(i), "kw", "INNER") || is(at(i), "kw", "CROSS")) i++;
      else if (["LEFT", "RIGHT", "FULL"].some((k) => is(at(i), "kw", k))) {
        if (is(at(i), "kw", "LEFT")) left = {};
        else core.blocked = true;
        i++;
        if (is(at(i), "kw", "OUTER")) i++;
      }
      if (!is(at(i), "kw", "JOIN")) throw new Unreadable();
      i++;
    }
  }

  /** FROM の 1 つ（表・WITH・副問い合わせ・括弧の中の並び）と別名。次の番号。 */
  private item(core: Core, start: number, end: number, scope: Scope | null, lefts: Left[]): number {
    const { toks } = this;
    let i = start;
    const at = (j: number): Tok => (j < end ? toks[j] : ["", ""]);
    const s: Source = { alias: "", using: false, core, table: null, query: null, lefts, lost: false, conds: [], dead: false };
    /** AS 別名（なければ null）。 */
    const alias = (): string | null => {
      if (is(at(i), "kw", "AS")) i++;
      else if (!named(at(i))) return null;
      if (!named(at(i))) throw new Unreadable();
      return tokName(...at(i++));
    };
    if (is(at(i), "punct", "(")) {
      const close = closing(toks, i, end);
      if (close < 0) throw new Unreadable();
      const open = i + 1;
      i = close + 1;
      const name = alias();
      s.alias = name ?? "";
      if (selects(toks[open]) || name !== null) core.froms.push([open, close]);
      // FROM の副問い合わせは、並べた表の列は見えない（外側の SELECT の列だけ）
      if (selects(toks[open])) s.query = this.query(open, close, scope, core.parent);
      else if (name === null) {
        // 括弧だけの (A JOIN B ON …)・((SELECT …)): 中の表を、ここに並べたのと同じ
        this.from(core, open, close, scope, lefts);
        return i;
      } else {
        // 別名を付けた (A JOIN B ON …) x は、(SELECT * FROM A JOIN B ON …) x と同じ
        s.query = { ...blankQuery([open, close], scope), cores: [blankCore(core.parent, [open, close])], from: true };
        s.query.cores[0].items = [[["other", "*"] as Tok]];
        this.from(s.query.cores[0], open, close, scope);
      }
    } else {
      if (!named(at(i))) throw new Unreadable();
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
        let cte: Cte | undefined;
        for (let e = scope; e && !cte; e = e.up) cte = e.ctes.get(fold(name));
        if (cte) {
          s.query = this.use(cte);
          s.lost = !s.query;
        } else if (this.known.has(fold(name))) s.table = fold(name);
      }
      s.alias = alias() ?? name;
    }
    core.sources.push(s);
    this.sources.push(s);
    return i;
  }
}

const blankQuery = (range: [number, number], scope: Scope | null): Query =>
  ({ cores: [], limited: false, recursive: false, columns: null, given: null, dead: false, stray: false, semi: [], range, scope, cte: null, from: false });

const blankCore = (parent: Core | null, range: [number, number]): Core => ({
  items: [], sources: [], ons: [], where: [], group: [], having: [], grouped: false, windowed: false, named: new Map(), blocked: false, opaque: false, subs: new Map(), froms: [], parent, range,
});

// ---- 列のもと -----------------------------------------------------------------------------------

/** 結合キーの相手から分かった条件の、列の所。 */
const HOLE: Node = ["col", null, "", null, 0];
/** 今の時刻・乱数で答えが変わる関数の名前（ある副問い合わせは、先に答えを求めない）。 */
const MOVING = new Set(["now", "random", "randomblob", "current_date", "current_time", "current_timestamp", "changes", "last_insert_rowid", "total_changes"]);
/** 引数がなければ今の時刻の関数。 */
const CLOCKS = new Set(["date", "time", "datetime", "julianday", "unixepoch", "strftime", "timediff"]);
/** 値の並びで答えが変わる集計関数。 */
const LISTS = new Set(["group_concat", "string_agg", "json_group_array", "json_group_object", "jsonb_group_array", "jsonb_group_object"]);

/** SELECT の計画: 条件を、書いた所からもとの表まで届ける。 */
class Flow {
  readonly reader: Reader;
  root: Query | null = null;
  seq = 0;
  kept: Kept[] = [];
  /** 使い方の条件で、送らないもの。 */
  keptOf = new Map<Source, Kept[]>();
  private busy = new Set<Core>();
  asks: { sql: string; text: string; sources: Source[]; kind: Ask["kind"] }[] = [];

  constructor(toks: Tok[], readonly known: Known, readonly values: Record<string, unknown>, readonly clock: Clock) {
    this.reader = new Reader(toks, known);
    let end = toks.length;
    if (end && is(toks[end - 1], "punct", ";")) end--;
    try {
      if (selects(toks[0])) this.root = this.reader.all(end);
    } catch (e) {
      if (!(e instanceof Unreadable)) throw e;
    }
  }

  /** 列の名前（分からなければ null）。 */
  names(s: Source): { has(name: string): boolean } | null {
    if (s.table !== null) return this.known.get(s.table)![1];
    const q = s.query;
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
        const names = s.table !== null ? [...(this.known.get(s.table)![1]?.keys() ?? [])] : this.columns(s.query ?? ({ columns: null, names: null } as Query)) ?? [];
        if (!names.length) return false;
        for (const n of names) out.push({ name: n, title: "", node: names.filter((x) => x === n).length > 1 ? null : (this.fixed(s, n) ?? ["col", s.alias, n, s]), item: [] });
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
        node = settle(parser.operand(), this.values, this.clock);
        if (parser.i !== expr.length || !["col", "head", "coal", "str", "num", "param", "now"].includes(node[0])) node = null;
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
    const at = (s: Source): Node => this.fixed(s, name) ?? ["col", q, name, s];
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

  /** 行がいつもちょうど 1 つの、値だけの問い（SELECT :d AS d）か。 */
  private single(q: Query): boolean {
    const [c] = q.cores;
    return q.cores.length === 1 && !q.limited && !q.recursive && !c.opaque && !c.blocked && !c.where.length && !c.ons.length && !c.grouped
      && c.sources.every((s) => s.query !== null && !s.lefts.length && this.single(s.query));
  }

  /** どの行でも同じ値の列（WITH p AS (SELECT :d AS d) の d など）なら、その値。LEFT JOIN などで NULL になる所では null。 */
  private fixed(s: Source, name: string): Node | null {
    if (!s.query || s.lefts.length || s.core.blocked || s.query.cores.length !== 1 || s.query.recursive || s.query.cores[0].opaque) return null;
    const at = (this.columns(s.query) ?? []).flatMap((n, i) => (n === fold(name) ? [i] : []));
    const node = at.length === 1 ? this.outs(s.query.cores[0])?.[at[0]]?.node : null;
    return node && !columnsOf(node).length ? node : null;
  }

  /** 木の列に FROM を付ける（付けられない列があれば null）。 */
  bind(core: Core, tree: Node, aliases = true): Node | null {
    return swap(tree, (c) => (c[3] ? c : this.find(core, c, aliases)));
  }

  /** この列の値は、ある表の使い方のある列の値のどれかか（まとめる・LIMIT があっても）。nullable: LEFT JOIN で足した NULL もある。 */
  origin(s: Source, name: string): { source: Source; column: string; nullable: boolean } | null {
    if (s.table !== null) return { source: s, column: name, nullable: false };
    return s.query && this.originOf(s.query, this.columns(s.query)?.indexOf(fold(name)) ?? -1);
  }

  originOf(q: Query, index: number): { source: Source; column: string; nullable: boolean } | null {
    if (index < 0 || q.cores.length !== 1 || q.recursive || q.cores[0].opaque) return null;
    const node = this.outs(q.cores[0])?.[index]?.node;
    if (node?.[0] !== "col" || node[3].core !== q.cores[0]) return null;
    const from = this.origin(node[3], node[2]);
    return from && { ...from, nullable: from.nullable || q.cores[0].blocked || node[3].lefts.length > 0 };
  }

  private fromOf(f: From) {
    return f.source ? this.origin(f.source, f.column) : f.query && this.originOf(f.query, f.index);
  }

  /** 列の値の種類（UNION で、ほかの SELECT の値と比べ方がそろうか）。solid: 列の型のあるものだけ（計算・値には、比べる相手の型が効く）。 */
  private kind(node: Node | null, solid = false): "number" | "text" | "null" | "" {
    if (!node) return "";
    if (node[0] !== "col") return solid || !["head", "str", "num"].includes(node[0]) ? "" : node[0] === "num" ? "number" : "text";
    const [, , name, s] = node as [string, unknown, string, Source];
    if (s.table !== null) {
      const names = this.known.get(s.table)![1];
      const type = names instanceof Map ? names.get(fold(name)) : undefined;
      return type === "TEXT" ? "text" : type === "INTEGER" || type === "REAL" ? "number" : "";
    }
    const q = s.query;
    const i = q && !q.recursive ? (this.columns(q)?.indexOf(fold(name)) ?? -1) : -1;
    if (i < 0) return "";
    return this.kindOf(q!, i, solid);
  }

  /** 問いの結果の列の種類（どの SELECT でも同じとき）。 */
  private kindOf(q: Query, index: number, solid: boolean) {
    const kinds = new Set(q.recursive ? [] : q.cores.map((_c, k) => this.kindAt(q, k, index, solid)));
    return kinds.size === 1 ? [...kinds][0] : "";
  }

  private kindAt(q: Query, core: number, index: number, solid = false) {
    const o = this.outs(q.cores[core])?.[index];
    if (!solid && o && o.item.length === 1 && is(o.item[0], "kw", "NULL")) return "null";
    return this.kind(o?.node ?? null, solid);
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
          const q = s.query;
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

  /**
   * 問いを内側から順に、自分の WHERE・ON を FROM の表・副問い合わせに分け、次に外側から順に、外側から届いた条件を足して中へ渡す。
   * どちらの回でも、結合キーの相手の列の条件を写す（内側の WHERE は 1 回目に外側へ、外側の条件は 2 回目に内側へ伝わる）。
   */
  run(): void {
    if (!this.root) return;
    this.root.given = [];
    const order: Query[] = [];
    const state = new Map<Query, "open" | "done">();
    const visit = (q: Query) => {
      state.set(q, "open");
      for (const c of q.cores) {
        for (const n of [...c.sources.map((s) => s.query), ...c.subs.values()]) {
          if (!n) continue;
          if (state.get(n) === "open") n.recursive = true;
          else if (!state.has(n)) visit(n);
        }
      }
      state.set(q, "done");
      order.push(q);
    };
    visit(this.root);
    for (const q of this.reader.strays) if (!state.has(q)) visit(q);
    // どこからも使わない WITH の表は、どの行も要らない
    const live = new Set(order.flatMap((q) => q.cores));
    for (const s of this.reader.sources) if (!live.has(s.core)) s.dead = true;
    for (const q of order) {
      for (const c of q.cores) {
        this.own(c);
        this.infer(c);
      }
    }
    for (const q of order.reverse()) {
      this.deliver(q);
      for (const c of q.cores) {
        this.infer(c);
        for (const s of c.sources) {
          if (!s.query || s.query.given) continue;
          s.query.given = s.conds;
          s.query.dead = s.dead;
        }
        for (const sub of c.subs.values()) sub.given = [...sub.semi, ...this.inside(sub)];
      }
    }
  }

  // ---- 結合キーの相手の条件 ---------------------------------------------------------------------

  /** ある列の値が、いつも満たす条件（列の所は HOLE）。fixed: 値と等しい（列の型がなくても同じ）。 */
  private facts(f: From, depth = 0): { tree: Node; fixed: boolean }[] {
    const out: { tree: Node; fixed: boolean }[] = [];
    if (depth > 12) return out;
    if (f.source) {
      const s = f.source;
      const name = fold(f.column);
      for (const c of s.conds) {
        if (c.tree[0] === "key" || !columnsOf(c.tree).every((x) => x[3] === s && fold(x[2]) === name)) continue;
        out.push({ tree: swap(c.tree, () => HOLE)!, fixed: false });
      }
      if (s.query && !s.query.recursive) out.push(...this.facts({ source: null, column: "", query: s.query, index: this.columns(s.query)?.indexOf(name) ?? -1 }, depth + 1));
      return out;
    }
    const q = f.query!;
    if (f.index < 0 || q.recursive) return out;
    const arms: { tree: Node; fixed: boolean }[][] = [];
    for (const core of q.cores) {
      if (core.opaque || core.blocked) return [];
      if (core.sources.length && core.sources.every((s) => s.dead)) continue; // 行のない SELECT
      const node = this.outs(core)?.[f.index]?.node;
      if (!node) return [];
      if (node[0] === "col") arms.push(node[3].core === core ? this.facts({ source: node[3], column: node[2], query: null, index: 0 }, depth + 1) : []);
      else arms.push(columnsOf(node).length ? [] : [{ tree: ["cmp", "=", HOLE, node], fixed: true }]);
    }
    if (arms.length === 1) return arms[0];
    if (!arms.length || arms.length > 6 || arms.some((a) => !a.length)) return [];
    const fixed = arms.every((a) => a.some((x) => x.fixed));
    if (!fixed && arms.some((a) => a.some((x) => x.fixed))) return [];
    return [{ tree: ["or", arms.map((a) => (a.length > 1 ? ["and", a.map((x) => x.tree)] : a[0].tree))], fixed }];
  }

  /** target の列に写せる、相手 f の列の条件。 */
  private copies(target: Node | null, f: From): Node[] {
    const mine = this.kind(target, true);
    const theirs = f.source ? this.kind(["col", null, f.column, f.source], true) : this.kindOf(f.query!, f.index, true);
    return this.facts(f).filter((x) => x.fixed || (mine && mine === theirs && !(mine === "number" && has(x.tree, "like")))).map((x) => x.tree);
  }

  /** 結合キーの相手の列だけの条件を、自分の列にも（A.K = B.K で A.K = 3 なら B.K = 3。相手の相手へも伝わる）。 */
  private infer(core: Core): void {
    for (let again = true, n = 0; again && n < 8; n++) {
      again = false;
      for (const s of core.sources) {
        const sign = (column: string, tree: Node) => `${fold(column)} ${JSON.stringify(tree)}`;
        for (const c of [...s.conds]) {
          if (c.tree[0] !== "key") continue;
          const [, target, from, near] = c.tree as [string, Node, From, number?];
          if (from.nulls || near !== undefined) continue;
          for (const tree of this.copies(target, from)) {
            s.known ??= new Set(s.conds.flatMap((x) => {
              const list = x.tree[0] === "key" ? [] : columnsOf(x.tree);
              return list.length && list.every((y) => fold(y[2]) === fold(list[0][2])) ? [sign(list[0][2], swap(x.tree, () => HOLE)!)] : [];
            }));
            const id = sign(target[2], tree);
            if (s.known.has(id) || s.known.size > 40) continue;
            s.known.add(id);
            s.conds.push({ tree: swap(tree, () => target)!, text: "", columns: [], seq: this.seq++, derived: true });
            again = true;
          }
        }
      }
    }
  }

  /** 式の中の副問い合わせ（F IN (SELECT G …)）の結果の列に、F の条件を写したもの。 */
  private inside(sub: Query): Cond[] {
    return sub.semi.flatMap((c) => {
      const from = c.tree[2] as From;
      const target: Node = ["col", null, "", null, 0];
      const theirs = from.source ? this.kind(["col", null, from.column, from.source], true) : "";
      const mine = this.kindOf(sub, 0, true);
      return this.facts(from).flatMap((x): Cond[] => {
        if (!x.fixed && !(mine && mine === theirs && !(mine === "number" && has(x.tree, "like")))) return [];
        // NOT IN: F が NULL でない（条件が NULL を除く）ときだけ。NULL の行は残す
        if (from.nulls && ((this.fromOf(from)?.nullable ?? true) || !nullRejected(x.tree, this.values))) return [];
        const tree = from.nulls ? ["or", [x.tree, ["null", target, false]]] : x.tree;
        return [{ tree, text: "", columns: [], seq: this.seq++, derived: true }];
      });
    });
  }

  // ---- 先に答えを求める副問い合わせ -------------------------------------------------------------

  /** 問い q の結果の列 index の値だけを返す SQL（外の列を使わず、いつ聞いても同じ答えのとき）の番号。だめなら -1。 */
  private ask(q: Query, index: number): number {
    q.asks ??= new Map();
    const had = q.asks.get(index);
    if (had !== undefined) return had;
    const made = this.askOf(q, index);
    const id = made ? this.asks.push(made) - 1 : -1;
    q.asks.set(index, id);
    return id;
  }

  private askOf(q: Query, index: number): Flow["asks"][number] | null {
    if (index < 0 || q.recursive || q.stray) return null;
    const { toks } = this.reader;
    const kind = this.askKind(q, index);
    const sources = this.uses(q);
    if (!kind || !sources?.length || !this.steady(q)) return null;
    const alone = !q.cte && !q.from && q.cores.every((c) => this.outs(c)?.length === 1);
    const names = this.columns(q);
    const name = names?.[index] ?? "";
    const plain = (n: string) => !n.includes("]") && n !== "";
    // 名前で選べる列だけ（付けた名前か、列そのもの）
    const own = q.columns?.[index] ?? (this.outs(q.cores[0])?.[index]?.title || (this.outs(q.cores[0])?.[index]?.node?.[0] === "col" ? name : ""));
    if (!alone && (!plain(own) || names!.filter((n) => n === name).length !== 1)) return null;
    let scope = q.cte ? q.cte.scope : q.scope;
    const all: Tok[] = q.cte ? [] : toks.slice(...q.range);
    const write = (list: Tok[]): string => list.map(([k, v]) => (k === "qid" ? `[${tokName(k, v)}]` : v)).join(" ");
    let sql = q.cte ? `SELECT DISTINCT [${own}] FROM [${q.cte.name}]` : write(all);
    if (q.from) sql = `SELECT * FROM ${sql}`;
    if (!alone && !q.cte) sql = `SELECT DISTINCT [${own}] FROM (${sql})`;
    const wanted = new Set<string>([...(q.cte ? [q.cte.name] : []), ...all.filter(named).map((t) => fold(tokName(...t)))]);
    for (; scope; scope = scope.up) {
      const used: Cte[] = [];
      for (let again = true; again;) {
        again = false;
        for (const c of scope.ctes.values()) {
          if (!wanted.has(c.name) || used.includes(c)) continue;
          used.push(c);
          again = true;
          const inner = toks.slice(...c.range);
          all.push(...inner);
          for (const t of inner) if (named(t)) wanted.add(fold(tokName(...t)));
        }
      }
      if (!used.length) continue;
      if (used.some((c) => !plain(c.name) || c.columns?.some((n) => !plain(n)))) return null;
      const heads = [...scope.ctes.values()].filter((c) => used.includes(c)).map((c) => `[${c.name}]${c.columns ? `(${c.columns.map((n) => `[${n}]`).join(", ")})` : ""} AS (${write(toks.slice(...c.range))})`);
      sql = `WITH ${heads.join(", ")} ${/^WITH /.test(sql) ? `SELECT * FROM (${sql})` : sql}`;
    }
    if (all.some((t, i) => this.moving(all, t, i))) return null;
    return { sql, text: q.cte ? `WITH の ${q.cte.name}` : `副問い合わせ ${tokText(toks.slice(...q.range))}`, sources, kind };
  }

  /** 聞くたびに答えが変わりうる字句・書き直せない字句か。 */
  private moving(all: Tok[], t: Tok, i: number): boolean {
    if (t[0] === "qid") return tokName(...t).includes("]");
    if (t[0] === "str") return /^'\s*now\s*'$/i.test(t[1]);
    if (t[0] === "param") return !t[1].startsWith(":") || /^\s*now\s*$/i.test(String(this.values[t[1].slice(1)] ?? ""));
    // IN 表・IN WITH の名前（使う表が分からない）
    if (is(t, "kw", "IN")) return named(all[i + 1]);
    if (t[0] !== "word") return false;
    const name = t[1].toLowerCase();
    if (MOVING.has(name)) return true;
    if (!is(all[i + 1], "punct", "(")) return false;
    return /^(sat|cloud)_/.test(name) || CLOCKS.has(name) && (is(all[i + 2], "punct", ")") || (name === "strftime" && is(all[i + 3], "punct", ")")));
  }

  /** 問いの結果の列を値と比べるときの型（SELECT ごとに違えば ""）。 */
  private askKind(q: Query, index: number): Ask["kind"] | "" {
    const solid = this.kindOf(q, index, true);
    if (solid === "text" || solid === "number") return solid;
    const loose = (core: Core): boolean => {
      const o = this.outs(core)?.[index];
      if (!o) return false;
      if (o.node) return o.node[0] !== "col" || (o.node[3].core === core && o.node[3].query !== null && this.askKind(o.node[3].query, this.columns(o.node[3].query)?.indexOf(fold(o.node[2])) ?? -1) === "none");
      // 関数・計算・値の答えには、列の型がない（CAST・括弧だけの列・COLLATE は決めない）
      const [a, b] = o.item;
      return !o.item.some((t) => is(t, "kw", "COLLATE")) && ((a?.[0] === "word" && is(b, "punct", "(")) || is(a, "kw", "CASE") || (named(a) && (b?.[0] === "op" || b?.[0] === "other")));
    };
    return !q.recursive && q.cores.length && q.cores.every(loose) ? "none" : "";
  }

  /** 問いの中で使う表（中の分からないものがあれば null）。 */
  private uses(q: Query): Source[] | null {
    const out: Source[] = [];
    for (const c of q.cores) {
      if (c.opaque) return null;
      for (const s of c.sources) {
        if (s.lost || (s.table !== null && this.reader.loose.has(s.table))) return null;
        if (s.table !== null) out.push(s);
      }
      for (const n of [...c.sources.map((s) => s.query), ...c.subs.values()]) {
        const inner = n ? (n.recursive ? null : this.uses(n)) : [];
        if (!inner) return null;
        out.push(...inner);
      }
    }
    return out;
  }

  /** どの行を選ぶかが、行の並びで変わらないか: 並びの効く書き方（LIMIT・窓関数・まとめない列）は、結合のない問いだけ。first: 1 行目だけを使う（値として比べる）。 */
  private steady(q: Query, first = false): boolean {
    const chain = (x: Query): boolean => x.cores.every((c) => c.sources.length <= 1 && !c.subs.size && c.sources.every((s) => !s.query || chain(s.query)));
    return q.cores.every((c) => {
      const loose = q.limited || this.windows(c) !== null || (this.gathers(c) ? this.bare(c) || (first && c.group.length > 0) : first);
      return (!loose || chain(q)) && [...c.sources.map((s) => s.query), ...c.subs.values()].every((n) => !n || this.steady(n));
    });
  }

  /** まとめる SELECT に、まとめる列でも集計でもない列（組のどれかの行の値）か、並びの効く集計があるか。 */
  private bare(core: Core): boolean {
    const keys = this.groupKeys(core);
    const outs = this.outs(core);
    // * の列
    if (outs?.some((o) => !o.item.length && (!o.node || (columnsOf(o.node).length && !keys.has(this.same(o.node)))))) return true;
    const lists = [...(outs ?? [{ item: core.items.flat() }]).map((o) => o.item), core.having];
    return lists.some((toks) => {
      for (let i = 0; i < toks.length; i++) {
        const t = toks[i];
        if (core.subs.has(this.reader.place.get(t) ?? -1)) return true;
        if (t[0] === "word" && is(toks[i + 1], "punct", "(")) {
          const name = t[1].toLowerCase();
          if (LISTS.has(name)) return true;
          if (AGGREGATES.has(name)) i = closing(toks, i + 1);
          continue;
        }
        const at = columnAt(toks, i);
        if (!at) continue;
        const node = this.bind(core, at[0]);
        if (!node || (columnsOf(node).length && !keys.has(this.same(node)))) return true;
        i = at[1] - 1;
      }
      return false;
    });
  }

  // ---- 条件を分ける -----------------------------------------------------------------------------

  private keep(text: string, why: string, columns: string[], s?: Source): void {
    if (s && s.table !== null) push(this.keptOf, s, [text, why, columns] as Kept);
    else this.kept.push([text, why, columns]);
  }

  /** SELECT の WHERE と ON。 */
  private own(core: Core): void {
    if (core.blocked) {
      for (const toks of [core.where, ...core.ons.map((o) => o.toks)]) if (toks.length) this.keep(tokText(toks), WHY_JOIN, this.touched(core, toks));
      return;
    }
    for (const piece of parts(core.where)) this.add(core, piece, null);
    // 内部結合の ON は WHERE と同じ。LEFT JOIN の ON は右の表だけを絞る。
    for (const o of core.ons) for (const piece of parts(o.toks)) this.add(core, piece, o.left);
  }

  /** 条件 1 つ。right: その LEFT JOIN の右の行だけを選ぶ（ON）。 */
  private add(core: Core, whole: Tok[], right: Left | null): void {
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
    if (piece.some((t) => is(t, "kw", "SELECT")) && this.semi(core, piece, right)) return;
    let tree: Node;
    try {
      tree = settle(new Parser(piece, (open, list) => this.sub(core, open, list)).parse(), this.values, this.clock);
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      this.keep(tokText(piece), WHY_PARSE, columns);
      return;
    }
    for (const p of flat(tree)) this.put(core, { tree: p, text: treeSql(p, sqliteOperand) || tokText(piece), columns, seq: this.seq++ }, right);
  }

  /** 式の中の副問い合わせ: 値だけの問い（SELECT d FROM p）はその値、ほかは先に答えを求めるもの。どちらでもなければ ParseError。 */
  private sub(core: Core, open: Tok, list: boolean): Node {
    const q = core.subs.get(this.reader.place.get(open) ?? -1);
    if (!q) throw new ParseError("subquery");
    const outs = !list && this.single(q) ? this.outs(q.cores[0]) : null;
    if (outs?.length === 1 && outs[0].node && !columnsOf(outs[0].node).length) return outs[0].node;
    const id = this.ask(q, 0);
    if (id < 0 || (!list && !this.steady(q, true))) throw new ParseError("subquery");
    return ["late", id, list ? "list" : "value"];
  }

  /** 先に求めた答えと比べる条件が、値と比べるのと同じ答えになるか（列の型がそろう）。 */
  private alike(p: Node): boolean {
    let ok = true;
    each(p, (x) => {
      const all = operands(x);
      for (const o of all) {
        if (o[0] !== "late") continue;
        const { kind } = this.asks[o[1]];
        for (const y of all) if (columnsOf(y).length && kind !== "none" && (y[0] === "col" ? this.kind(y, true) !== kind : kind !== "text")) ok = false;
      }
      return x;
    });
    return ok;
  }

  /** WHERE（right なら、その LEFT JOIN の ON）の条件 1 つを、FROM のどれかに。 */
  private put(core: Core, cond: Cond, right: Left | null): void {
    const { text, columns } = cond;
    const keep = (why: string, s?: Source) => {
      if (!cond.derived && cond.tree[0] !== "key") this.keep(text, why, columns, s);
    };
    if (!columnsOf(cond.tree).length) {
      // 値だけの条件が偽: この SELECT（LEFT JOIN の右の表）の行はどれも要らない
      const v = constantOf(cond.tree, this.values);
      if (v === 0 || v === null) for (const s of core.sources) if (!right || s.lefts.includes(right)) s.dead = true;
      return;
    }
    const bound = this.bind(core, cond.tree);
    if (!bound) return keep(WHY_WHICH);
    const p = bound[0] === "key" ? bound : opened(bound, this.values, (c) => this.kind(c, true));
    if (!p || !this.alike(p)) return keep(WHY_PARSE);
    // 決まった値に付けた名前（SELECT 3 AS X … WHERE X = 3）
    if (!columnsOf(p).length) return this.put(core, { ...cond, tree: p }, right);
    const found = columnsOf(p).map((c) => c[3] as Source);
    if (p[0] === "near" && p[1][0] === "col" && p[2][0] === "col" && found[0] !== found[1]) {
      const km = nearKm(p, this.values);
      if (km === null) return keep(WHY_FAR);
      this.pair(core, p[1], p[2], right, km);
      return;
    }
    if (p[0] === "cmp" && p[1] === "=" && p[2][0] === "col" && p[3][0] === "col" && found[0] !== found[1]) {
      this.pair(core, p[2], p[3], right);
      return;
    }
    if (found.some((s) => s.core !== core)) return keep(WHY_OUTER);
    const s = found[0];
    if (found.some((x) => x !== s)) return keep(WHY_TWO);
    if (right !== null && !s.lefts.includes(right)) return keep(WHY_ON, s);
    // この条件のあとに、行のない所を NULL で埋める LEFT JOIN がある
    if (s.lefts.length > (right ? s.lefts.indexOf(right) + 1 : 0) && p[0] !== "key" && !nullRejected(p, this.values)) return keep(WHY_NULL, s);
    s.conds.push({ ...cond, tree: p });
  }

  /** 2 つの表の列の a = b（near があれば、a と b が near km 以内）: 互いの値で絞る。 */
  private pair(core: Core, a: Node, b: Node, right: Left | null, near?: number): void {
    for (const [mine, other] of [[b, a], [a, b]]) {
      if (mine[3].core === core && (right === null || mine[3].lefts.includes(right))) this.key(mine, { source: other[3], column: other[2], query: null, index: 0 }, near);
    }
  }

  /** 結合キー: target の列の値は、from の値のどれか（near があれば、どれかの near km 以内）。 */
  private key(target: Node, from: From, near?: number): void {
    (target[3] as Source).conds.push({ tree: ["key", target, from, ...(near === undefined ? [] : [near])], text: "", columns: [], seq: this.seq++ });
  }

  /** 位置の条件（ST_NEAR など）のある問いか。 */
  private near(q: Query): boolean {
    return this.reader.toks.slice(...q.range).some((t) => t[0] === "word" && /^st_(intersects|near|distance_km)$/i.test(t[1]));
  }

  /** 外の SELECT の列を使う問いか（それだけでは答えを求められない）。 */
  private correlated(q: Query): boolean {
    const cores = new Set<Core>();
    const collect = (x: Query) => {
      for (const c of x.cores) {
        if (cores.has(c)) continue;
        cores.add(c);
        for (const n of [...c.sources.map((s) => s.query), ...c.subs.values()]) if (n) collect(n);
      }
    };
    collect(q);
    const { toks } = this.reader;
    return [...cores].some((c) => {
      let found = false;
      this.reader.outside(c, c.range, (t, i) => {
        if (found || c.opaque || !named(t) || is(toks[i - 1], "punct", ".") || is(toks[i - 1], "kw", "AS") || c.froms.some(([a, b]) => a <= i && i < b)) return;
        const at = columnAt(toks, i)!;
        if (is(toks[at[1]], "punct", "(")) return;
        const node = this.find(c, at[0], true);
        if (node?.[0] === "col" && !cores.has(node[3].core)) found = true;
      });
      return found;
    });
  }

  /**
   * F IN (SELECT G …)・EXISTS (SELECT … WHERE G = F): F の表と中の表を、互いの値で絞る。その形でなければ false。
   * F NOT IN (SELECT G …) は中の表だけを絞って false。F = (SELECT G …) は、先に答えを求められなければ、F の表を G の値で。
   */
  private semi(core: Core, piece: Tok[], right: Left | null): boolean {
    const mine = (c: Node | null) => c?.[0] === "col" && c[3].core === core && (right === null || c[3].lefts.includes(right));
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
          const p = this.bind(inner, settle(new Parser(x).parse(), this.values, this.clock));
          const near = p?.[0] === "near" ? (nearKm(p, this.values) ?? undefined) : undefined;
          const pair = near !== undefined ? [p![1], p![2]] : p?.[0] === "cmp" && p[1] === "=" ? [p[2], p[3]] : null;
          if (!pair || pair.some((c) => c[0] !== "col")) return;
          for (const [a, b] of [pair, [pair[1], pair[0]]]) {
            if (a[3].core !== inner || !mine(b)) continue;
            this.key(b, { source: a[3], column: a[2], query: null, index: 0 }, near);
            any = true;
          }
        } catch (e) {
          if (!(e instanceof ParseError)) throw e;
        }
      };
      for (const x of parts(inner.where)) see(x);
      return any;
    }
    // F [NOT] IN (SELECT G …)・NOT F IN (SELECT G …)
    let not = is(piece[0], "kw", "NOT");
    const c = columnAt(piece, Number(not));
    if (!c) return false;
    let i = c[1];
    if (is(piece[i], "kw", "NOT")) {
      if (not) return false;
      not = true;
      i++;
    }
    const equal = !not && (is(piece[i], "op", "=") || is(piece[i], "op", "=="));
    const q = equal || is(piece[i], "kw", "IN") ? whole(i + 1) : undefined;
    const f = q ? this.bind(core, c[0]) : null;
    if (!q || !f || !mine(f)) return false;
    // いちばん近い 1 件（F = (SELECT … WHERE ST_NEAR(外の形, 中の形, km) … LIMIT 1)）は、先に答えを求められない: 中の表の値で絞る
    const asked = this.ask(q, 0) >= 0 && !(equal && this.near(q) && this.correlated(q));
    const keyed = !not && (equal ? !asked && this.originOf(q, 0) : asked || this.originOf(q, 0));
    if (keyed) this.key(f, { source: null, column: "", query: q, index: 0 });
    if (equal) return Boolean(keyed);
    const s = f[3] as Source;
    if (not && (s.lefts.length || core.blocked)) return false; // NULL で足した行も比べる
    q.semi.push({ tree: ["key", HOLE, { source: s, column: f[2], query: null, index: 0, ...(not ? { nulls: true } : {}) }], text: "", columns: [], seq: this.seq++ });
    return Boolean(keyed);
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
    return this.listKeys(core, core.group, this.outs(core));
  }

  /** 窓関数の、どの PARTITION BY にもある列（窓関数がなければ null）。 */
  private windows(core: Core): Set<string> | null {
    const { toks } = this.reader;
    if (!core.windowed || core.opaque) return null;
    const spec = (list: Tok[], depth = 0): Set<string> => {
      const word = (t: Tok | undefined, ...names: string[]) => t?.[0] === "word" && names.includes(t[1].toUpperCase());
      const own = named(list[0]) && !word(list[0], "PARTITION", "RANGE", "ROWS", "GROUPS");
      const from = own ? 1 : 0;
      if (!word(list[from], "PARTITION") || !is(list[from + 1], "kw", "BY")) {
        const base = own && depth < 5 ? core.named.get(fold(tokName(...list[0]))) : undefined;
        return base ? spec(base, depth + 1) : new Set();
      }
      let end = from + 2;
      for (let d = 0; end < list.length; end++) {
        d += Number(opens(list[end])) - Number(closes(list[end]));
        if (!d && (is(list[end], "kw", "ORDER") || word(list[end], "RANGE", "ROWS", "GROUPS"))) break;
      }
      return this.listKeys(core, commas(list.slice(from + 2, end)), null);
    };
    const all: Set<string>[] = [];
    this.reader.outside(core, core.range, (t, i) => {
      if (t[0] !== "word" || t[1].toUpperCase() !== "OVER" || core.froms.some(([a, b]) => a <= i && i < b)) return;
      if (is(toks[i + 1], "punct", "(")) all.push(spec(toks.slice(i + 2, closing(toks, i + 1))));
      else if (named(toks[i + 1])) all.push(spec([toks[i + 1]]));
    });
    return all.length ? new Set([...all[0]].filter((k) => all.every((x) => x.has(k)))) : new Set();
  }

  /** 式の並びのうち、列・日付の頭・COALESCE（番号なら結果の列）を、比べる文字に。 */
  private listKeys(core: Core, lists: Tok[][], outs: Out[] | null): Set<string> {
    const out = new Set<string>();
    for (const g of lists) {
      let node: Node | null = null;
      if (g.length === 1 && g[0][0] === "num") node = outs?.[Number(g[0][1]) - 1]?.node ?? null;
      else {
        try {
          const parser = new Parser(g);
          node = parser.operand();
          node = parser.i === g.length && ["col", "head", "coal"].includes(node[0]) ? this.bind(core, node) : null;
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
    const how = node[0] === "head" ? node[3] : node[0] === "coal" ? (node[1][0] === "col" ? `coalesce(${JSON.stringify(node[2])})` : "?") : "";
    return `${how} ${this.numbers.get(s)} ${fold(c[2])}`;
  }

  /** 組にする列（比べる文字）のどれかで決まる値か（列そのもの・その日付の頭・COALESCE）。 */
  private grouped(keys: Set<string>, node: Node): boolean {
    const c = columnsOf(node)[0];
    return keys.has(this.same(node)) || keys.has(this.same(c));
  }

  /** 問いの結果の列 index の条件を、SELECT 1 つの中の条件にできるか。できればその列、できなければ理由。 */
  private through(q: Query, k: number, index: number): Node | string {
    const core = q.cores[k];
    if (core.opaque) return WHY_UNREAD;
    if (core.blocked) return WHY_JOIN;
    const windows = this.windows(core);
    const outs = this.outs(core);
    if (!outs || index < 0 || index >= outs.length || (q.cores.length > 1 && q.cores.some((c) => this.outs(c)?.length !== outs.length))) return WHY_WHICH;
    const { node } = outs[index];
    if (!node) return windows ? WHY_WINDOW : this.gathers(core) ? WHY_GROUP : WHY_CALC;
    if (columnsOf(node).length && windows && !this.grouped(windows, node)) return WHY_WINDOW;
    if (columnsOf(node).length && this.gathers(core) && !this.grouped(this.groupKeys(core), node)) return WHY_GROUP;
    if (q.cores.length > 1) {
      // SQLite は、数の列と文字の列を UNION すると型をなくして比べる: 数の列は、どの SELECT でも数のときだけ
      const kinds = q.cores.map((_c, i) => this.kindAt(q, i, index));
      if (kinds[k] === "" || (kinds[k] === "number" && kinds.some((x) => x !== "number" && x !== "null"))) return WHY_CALC;
    }
    return node;
  }

  /** 外側から届いた条件を、SELECT ごとの条件に。 */
  private deliver(q: Query): void {
    if (q.stray) return;
    if (!q.given || q.dead) return q.cores.forEach((c) => c.sources.forEach((s) => (s.dead = true)));
    const lost = (c: Cond, why: string) => {
      if (c.tree[0] !== "key" && !c.derived) this.keep(c.text, why, c.columns);
    };
    const barrier = q.recursive ? WHY_RECURSIVE : q.limited ? WHY_LIMIT : "";
    if (barrier) return q.given.forEach((c) => lost(c, barrier));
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
        if (q.cores.length > 1 && !columnsOf(tree).length && has(tree, "num") && (has(tree, "str") || has(tree, "param"))) return WHY_CALC;
        return { ...c, tree };
      };
      for (const c of q.given!) {
        const x = inside(c);
        if (typeof x === "string") lost(c, x);
        else this.put(core, x, null);
      }
    });
  }

  /** 結合キーの値のもと: 表の列と、先に答えを求める副問い合わせ（表の列の値より少なくなりそうなときだけ）。 */
  keyOf(f: From): { source: Source | null; column: string; ask: number; nulls?: true } {
    const from = this.fromOf(f);
    const q = f.query ?? f.source?.query ?? null;
    const index = f.query ? f.index : q ? (this.columns(q)?.indexOf(fold(f.column)) ?? -1) : -1;
    // 1 つの表の列を、そのまま出すだけの問い（条件は、表を読むときに送る）
    const plain = (x: Query): boolean => x.cores.length === 1 && !x.limited && !x.cores[0].where.length && !x.cores[0].having.length && x.cores[0].sources.length === 1
      && x.cores[0].sources.every((s) => !s.query || plain(s.query));
    const ask = q && !(from && plain(q)) ? this.ask(q, index) : -1;
    if (f.nulls && from?.nullable) return { source: null, column: "", ask, nulls: f.nulls };
    return { source: from?.source ?? null, column: from?.column ?? "", ask, ...(f.nulls ? { nulls: f.nulls } : {}) };
  }

  /** 結果の列の名前（付けたとおり。付けていなければ、もとの列の名前）。表の列なら、その表（fold）と列。 */
  title(q: Query, index: number): string | [string, string] {
    if (q.columns) return q.columns[index] ?? "";
    const o = this.outs(q.cores[0])?.[index];
    if (!o || o.title || o.node?.[0] !== "col") return o?.title || o?.name || "";
    const s = o.node[3] as Source;
    if (s.table !== null) return [s.table, o.name];
    const inner = s.query;
    return inner && !inner.recursive ? this.title(inner, this.columns(inner)?.indexOf(fold(o.node[2])) ?? -1) : o.name;
  }

  /** 結果の列 index を範囲で絞るのと、ある表の列を範囲で絞るのとが同じなら、その使い方と列（日付の頭でも）。 */
  filterable(q: Query, index: number): { source: Source; column: string; head: boolean } | null {
    if (q.cores.length !== 1 || q.limited || q.recursive || q.stray || q.cores[0].blocked) return null;
    const node = this.through(q, 0, index);
    // 年・月だけの頭は、日の範囲で絞るのと同じにならない
    if (typeof node === "string" || (node[0] !== "col" && !(node[0] === "head" && node[4] >= 10))) return null;
    const c = node[0] === "head" ? node[1] : node;
    const s = c[3] as Source;
    if (s.core !== q.cores[0]) return null;
    if (s.table !== null) return { source: s, column: c[2], head: node[0] === "head" };
    const inner = s.query;
    if (!inner) return null;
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
    if (tree[0] === "key") return c[0] === "col" ? ["key", c, ...tree.slice(2)] : null;
    return c[0] === "col" ? ["head", c, tree[2], tree[3], tree[4]] : c[0] === "head" ? ["head", c[1], tree[2], c[3] === tree[3] ? c[3] : `${tree[3]} ${c[3]}`, Math.min(tree[4], c[4])] : null;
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
export function planOf(sql: string, values: Record<string, unknown> = {}, tables: Known = new Map(), clock: Clock = true): Plan | null {
  const toks = tokens(sql);
  if (!toks?.length) return null;
  const flow = new Flow(toks, tables, values, clock);
  if (!flow.root) return null;
  flow.run();
  const uses = flow.reader.sources.filter((s) => s.table !== null);
  if (!uses.length) return null;
  const plan: Plan = { tables: new Map(), parts: new Map(), keys: [], asks: [], kept: new Map(), names: new Map(), dead: new Set(), stray: new Set() };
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
    for (const c of once(flow.keptOf.get(s) ?? [])) push(plan.kept, id, c);
    for (const c of s.conds) {
      if (c.tree[0] !== "key") {
        push(plan.parts, id, { alias: id, text: c.text, tree: c.tree, ...(c.derived ? { derived: true as const } : {}) });
        continue;
      }
      const { source, column, ask, nulls } = flow.keyOf(c.tree[2]);
      if ((!source && ask < 0) || source === s) continue;
      const key: Key = { source: source ? ids.get(source)! : "", sourceColumn: source ? column : "", target: id, targetColumn: c.tree[1][2], ...(ask >= 0 ? { ask } : {}), ...(nulls ? { nulls } : {}),
        ...(c.tree[3] === undefined ? {} : { near: c.tree[3] as number }) };
      if (!keys.some(([, k]) => JSON.stringify(k) === JSON.stringify(key))) keys.push([c.seq, key]);
    }
  }
  // keyOf が足すこともあるので、最後に
  plan.asks = flow.asks.map(({ sql, text, sources, kind }) => ({ sql, text, kind, uses: sources.map((s) => ids.get(s)!) }));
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
