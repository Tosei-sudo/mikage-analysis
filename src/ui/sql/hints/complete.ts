// SQL の入力の候補: カーソルの所に次に書ける物だけを、使いそうな順に並べる（画面は SqlHints.tsx、SQL の読み方は outline.ts）。DOM なし。
// 候補の元（表・値・変数・よく使う順）は Book で渡す（画面ごとの Book は book.ts・dash/hints.ts）。
import { quoteName } from "../../../sql/text";
import { FUNCTIONS, KEYWORDS } from "../words";
import { AGGREGATES, type Col, Columns, type Out, SETS, type Scope, type Source, type TableDef, type Tok, bare, isName, isOpen, isOperand, outline, tokens } from "./outline";

/** local: この SQL の中で作った名前（WITH・表の別名・AS の列・WINDOW）。param: :名前。metric: 指標(名前)。class〜variable は SPARQL。 */
export type ItemKind = "table" | "column" | "local" | "param" | "metric" | "join" | "value" | "function" | "keyword" | "class" | "relation" | "attribute" | "prefix" | "variable";
export interface Item {
  /** 入れる文字。 */
  text: string;
  kind: ItemKind;
  /** 右に出す短い説明（列の日本語名・表の題名）。 */
  note: string;
  /** 選んだときに下に出す説明（なければ note）。 */
  about?: string;
  /** 打った字と比べる文字（なければ text）。 */
  key?: string;
}
/** 名前と、右に出す短い説明。 */
export interface Named { name: string; note: string }

/** 候補の元。 */
export interface Book {
  tables: readonly TableDef[];
  /** 2 つの表をつなぐ列（左の表・右の表の名前 → [左の列, 右の列]）。 */
  join?: (left: string, right: string) => [string, string] | null;
  /** 列の値（読み込み済みのデータから、多い順）。 */
  values?: (table: string, column: string) => readonly string[];
  /** よく使う順の点（大文字の名前。大きいほど先）。 */
  weight?: (name: string) => number;
  /** 決まっている :名前（note は今の値）。 */
  params?: readonly Named[];
  /** 指標(名前) で使える指標。 */
  metrics?: readonly Named[];
  /** 欄の文の前後に足して読む文（式だけの欄: 前が SELECT、後ろが FROM データ）。足した所の句は候補に出さない。 */
  around?: readonly [before: string, after: string];
}
export interface Found {
  /** 替える範囲（書きかけの語）。 */
  start: number;
  end: number;
  items: Item[];
  /** 打った語がもう 1 つの名前か（Enter は改行のまま）。 */
  whole: boolean;
}

interface Spot {
  book: Book;
  columns: Columns;
  start: number;
  end: number;
  /** 書きかけの語（文字列・:名前 は、頭の ' と : を除く）。 */
  word: string;
  mode: "word" | "string" | "param";
  toks: Tok[];
  past: Tok[];
  prev: Tok | undefined;
  prevUp: string;
  before: Tok | undefined;
  root: Scope;
  scope: Scope;
  query: Scope;
  clause: string;
}

const WORD = /[\p{L}\p{M}\p{N}_]*$/u;
const PLAIN = /^[\p{L}_][\p{L}\p{M}\p{N}_]*$/u;
const KW = new Set(KEYWORDS);
/** 式だけの欄では出さない句。 */
const NOT_IN_EXPR = new Set("AS|FROM|WHERE|GROUP BY|HAVING|ORDER BY|LIMIT|UNION ALL|JOIN|LEFT JOIN".split("|"));
/** 名前を SQL に書く形（空白・記号・句の名前は引用符で）。 */
const written = (name: string): string => (PLAIN.test(name) && !KW.has(name.toUpperCase()) ? name : quoteName(name));
const same = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();
const phrases = (words: string): Item[] => words.split("|").map((text) => ({ text, kind: "keyword", note: "" }));
const short = (text: string): string => text.replace(/\s+/g, " ").trim();

// ---- カーソルの所を読む ----------------------------------------------------------------------------------

/** カーソルの所（コメントと引用符の名前の中は null）。 */
function spotOf(text: string, caret: number, book: Book): Spot | null {
  const names = new Set(book.tables.map((t) => t.name.toUpperCase()));
  const head = tokens(text.slice(0, caret), names);
  const last = head[head.length - 1];
  let [start, end, word] = [caret, caret, WORD.exec(text.slice(0, caret))![0]];
  let mode: Spot["mode"] = "word";
  if (last && isOpen(last)) {
    if (last.kind !== "str") return null;
    mode = "string";
    start = last.at;
    word = last.text.slice(1).replace(/''/g, "'");
    if (text[caret] === "'") end++;
  } else if (last?.end === caret && (last.kind === "param" || last.text === ":")) {
    mode = "param";
    start = last.at;
    word = last.text.slice(1);
  } else start -= word.length;
  const past = head.filter((t) => t.end <= start && t.kind !== "comment");
  const cut = word ? /^[\p{L}\p{M}\p{N}_]*/u.exec(text.slice(end))![0].length : 0;
  const toks = [...past, ...tokens(text.slice(end + cut), names, end + cut).filter((t) => t.kind !== "comment")];
  const all = outline(toks, text);
  let scope = all[0];
  for (const s of all) if (s.from <= start && start <= s.to && s.from >= scope.from) scope = s;
  let query = scope;
  while (!query.query) query = query.parent!;
  const prev = past[past.length - 1];
  const clauseOf = (s: Scope) => s.clauses.findLast((c) => c.end <= start)?.name;
  return {
    book, columns: new Columns(book.tables), start, end, word, mode, toks, past, prev, prevUp: prev?.up ?? "", before: past[past.length - 2], root: all[0], scope, query,
    clause: clauseOf(scope) ?? clauseOf(query) ?? "",
  };
}

// ---- 候補の部品 ------------------------------------------------------------------------------------------

const weigh = (s: Spot, name: string): number => s.book.weight?.(name.toUpperCase()) ?? 0;
/** 重い順（同じなら、もとの順）。 */
function heavy<T>(list: readonly T[], of: (x: T) => number): T[] {
  return list.map((x, i) => [x, of(x), i] as const).sort((a, b) => b[1] - a[1] || a[2] - b[2]).map(([x]) => x);
}

/** 列 1 つ。of: 前に付ける別名（"" はなし）。made: この SQL の中で計算した列か。 */
function columnItem(c: Col, of: string, place: string): Item {
  const calc = c.expr && !c.column;
  return {
    text: of ? `${written(of)}.${written(c.name)}` : written(c.name), key: c.name, kind: calc ? "local" : "column", note: c.note || (c.expr ? `= ${short(c.expr)}` : ""),
    about: calc ? `${c.name} = ${short(c.expr)}（${place}）` : [c.note, c.table && !(c.table === place && c.column === c.name) ? `${c.table} の ${c.column}` : place].filter(Boolean).join("・"),
  };
}
/** 表・WITH・副問い合わせの呼び名（説明に出す）。 */
const placeOf = (src: Source): string => src.table || (src.alias ? `副問い合わせ ${src.alias}` : "副問い合わせ");

/** q の FROM の表の列。qualify: 別名を付ける。 */
function columnsIn(s: Spot, q: Scope, qualify: boolean): Item[] {
  return heavy(q.sources.flatMap((src) => s.columns.of(src, q).map((c) => columnItem(c, qualify ? src.alias : "", placeOf(src)))), (x) => weigh(s, x.key!));
}

/** FROM がまだない・別名が分からないとき: どの表の列でも、よく使う順に（WITH の列が先）。 */
function anyColumns(s: Spot): Item[] {
  const found = new Map<string, { item: Item; n: number }>();
  const add = (c: Col, place: string) => { const had = found.get(c.name); if (had) had.n++; else found.set(c.name, { item: columnItem(c, "", place), n: 1 }); };
  for (const cte of visibleCtes(s)) for (const c of s.columns.cte(cte)) add(c, `WITH ${cte.name}`);
  const own = new Set(found.keys());
  for (const t of s.book.tables) for (const c of t.columns) add({ name: c.name, note: c.alias && c.alias !== c.name ? c.alias : "", date: false, table: t.name, column: c.name, expr: "" }, t.name);
  return heavy([...found.values()], ({ item, n }) => (own.has(item.key!) ? 1e9 : weigh(s, item.key!) * 1000 + n)).map((x) => x.item);
}

/** ここで使える WITH（本体の中では、その WITH 自身は UNION の 2 つ目からだけ）。 */
const visibleCtes = (s: Spot) => s.columns.ctes(s.query).filter((c) => c !== s.query.self || Boolean(s.query.first));

/** 関数。only: 出すもの。 */
const functionItems = (s: Spot, only: (f: string) => boolean = () => true): Item[] =>
  heavy(FUNCTIONS.filter(only), (f) => weigh(s, f)).map((f) => ({ text: `${f}(`, kind: "function", note: "関数" }));

const metricItems = (s: Spot): Item[] => (s.book.metrics ?? []).map((m) => ({ text: `指標(${written(m.name)})`, key: `指標(${m.name}`, kind: "metric", note: m.note, about: `指標「${m.name}」: ${m.note}` }));

/** 書ける関数。WHERE・ON・GROUP BY に集計の関数は書けない（MIN・MAX は 2 つ以上の値の比べにも使うので、打ったら出す）。 */
const writable = (s: Spot) => (f: string): boolean => !["WHERE", "ON", "GROUP BY"].includes(s.clause) || !AGGREGATES.has(f) || (s.word !== "" && /^(MIN|MAX)$/.test(f));

/** :名前: この SQL のほかの所に書いたものと、決まっているもの。 */
function paramItems(s: Spot): Item[] {
  const known = new Map((s.book.params ?? []).map((p) => [p.name, p.note]));
  for (const t of s.toks) if (t.kind === "param" && !known.has(t.text.slice(1))) known.set(t.text.slice(1), "");
  return [...known].map(([name, note]) => ({ text: `:${name}`, key: name, kind: "param", note: note || "変数", about: note ? `変数 :${name}。現在の値: ${note}` : `変数 :${name}（実行時に値を入力）` }));
}

/** 表の別名（o. → 続けて列の候補）。別名を付けた表か、表が 2 つ以上のとき。 */
const aliasItems = (s: Spot): Item[] => s.query.sources.filter((x) => x.alias && (s.query.sources.length > 1 || !same(x.alias, x.table))).map((x) => ({
  text: `${written(x.alias)}.`, key: x.alias, kind: "local", note: x.table ? [x.table, s.columns.table(x.table)?.title].filter(Boolean).join(" ") : "副問い合わせ", about: `${x.alias} = ${[placeOf(x), s.columns.table(x.table)?.title].filter(Boolean).join("・")}（押すと列の候補）`,
}));

/** SELECT で付けた名前（AS の列）。集計した値は、ORDER BY・HAVING でだけ使える。 */
function namedOuts(s: Spot): Out[] {
  if (!["ORDER BY", "GROUP BY", "HAVING", "WHERE"].includes(s.clause) || s.scope.lead === "OVER") return [];
  const outs = s.clause === "ORDER BY" ? (s.query.first ?? s.query).outs : s.query.outs;
  return outs.filter((o) => o.given && (!o.aggregate || s.clause === "ORDER BY" || s.clause === "HAVING"));
}
const outItem = (o: Out): Item => ({ text: written(o.name), key: o.name, kind: "local", note: `= ${short(o.expr)}`, about: `${o.name} = ${short(o.expr)}（SELECT で付けた名前）` });

// ---- 表をつなぐ ------------------------------------------------------------------------------------------

/** 2 つの表・WITH をつなぐ列の名前（もとの表の関係から。WITH・副問い合わせは、中で選んだ列のもとの表で）。 */
function pairOf(s: Spot, left: Col[], right: Col[]): [string, string] | null {
  const from = (cols: Col[]) => [...new Set(cols.map((c) => c.table).filter(Boolean))];
  const named = (cols: Col[], table: string, column: string) => cols.find((c) => c.table === table && c.column === column)?.name;
  for (const a of from(left)) {
    for (const b of from(right)) {
      const pair = s.book.join?.(a, b);
      const names = pair && [named(left, a, pair[0]), named(right, b, pair[1])];
      if (names?.[0] && names[1]) return [names[0], names[1]];
    }
  }
  // 片方がこの SQL で作った表なら、同じ名前の ID の列
  const made = (cols: Col[]) => from(cols).length !== 1 || cols.some((c) => c.expr);
  const id = made(left) || made(right) ? left.find((c) => /(_ID|ID)$/i.test(c.name) && c.name.toUpperCase() !== "OBJECTID" && right.some((x) => same(x.name, c.name))) : undefined;
  return id ? [id.name, id.name] : null;
}

/** FROM・JOIN のあとの表（つながる列のある表・もう書いた列のある表を先に）。WITH の名前が先頭。 */
function tableItems(s: Spot): Item[] {
  const here = s.query.sources.filter((x) => x.table || x.query);
  const used = new Set(here.map((x) => x.table.toUpperCase()).filter(Boolean));
  const columnNames = new Set(s.past.filter((t) => t.kind === "word" && t.at >= s.query.from).map((t) => t.up));
  const holds = (t: TableDef) => (used.size ? 0 : t.columns.filter((c) => columnNames.has(c.name.toUpperCase())).length);
  const related = (t: TableDef) => !used.has(t.name.toUpperCase()) && [...used].some((u) => s.book.join?.(u, t.name));
  const ctes = visibleCtes(s).map((c): Item => {
    const cols = s.columns.cte(c).map((x) => x.name).join("、");
    return { text: written(c.name), key: c.name, kind: "local", note: "WITH", about: `WITH ${c.name}${cols ? `（${cols}）` : ""}` };
  });
  const tables = heavy(s.book.tables, (t) => (related(t) ? 1000 : 0) + holds(t) * 1000 + weigh(s, t.name)).map((t): Item => ({ text: written(t.name), key: t.name, kind: "table", note: t.title }));
  return [...ctes, ...tables];
}

/** JOIN のあと: つなぐ列が分かる表は、ON の条件まで。 */
function joinItems(s: Spot): Item[] {
  const here = s.query.sources.filter((x) => x.alias).map((x) => [x, s.columns.of(x, s.query)] as const);
  const taken = new Set(here.map(([x]) => x.alias.toLowerCase()));
  return tableItems(s).map((item): Item => {
    const cols = s.columns.of({ alias: "", table: item.key!, query: null }, s.query);
    for (const [src, own] of here) {
      const pair = pairOf(s, own, cols);
      if (!pair) continue;
      const letter = item.kind === "table" ? /^(?:TBL_|VW_)?([A-Z])/i.exec(item.key!)?.[1].toLowerCase() ?? "" : "";
      let alias = letter;
      for (let n = 2; alias && taken.has(alias); n++) alias = `${letter}${n}`;
      const of = alias || item.text;
      const on = `${of}.${written(pair[1])} = ${written(src.alias)}.${written(pair[0])}`;
      return { ...item, text: `${item.text}${alias ? ` AS ${alias}` : ""} ON ${on}`, kind: "join", about: `${[item.note, item.key].filter(Boolean).join("・")} を ${on} で結合` };
    }
    return item;
  });
}

/** ON のあと: 最後の表と、前の表をつなぐ条件。 */
function onItems(s: Spot): Item[] {
  const list = s.query.sources;
  const last = list[list.length - 1];
  const cols = last ? s.columns.of(last, s.query) : [];
  return list.slice(0, -1).reverse().flatMap((a): Item[] => {
    const pair = pairOf(s, s.columns.of(a, s.query), cols);
    return pair ? [{ text: `${written(last.alias)}.${written(pair[1])} = ${written(a.alias)}.${written(pair[0])}`, kind: "join", note: "結合の条件", about: `${placeOf(a)} と ${placeOf(last)} をつなぐ条件` }] : [];
  });
}

// ---- 決まり（上から順に、はじめに当てはまったもの） ----------------------------------------------------------

const DAYS: [string, string][] = [["DATE(NOW(), '-7 days')", "直近 7 日"], ["DATE(NOW(), 'start of month')", "今月のはじめ"], ["DATE(NOW())", "今日"], ["DATE(NOW(), '-30 days')", "直近 30 日"], ["DATE(NOW(), 'start of year')", "今年のはじめ"]];
const dayItems = (): Item[] => DAYS.map(([text, note]) => ({ text, key: `${note} ${text}`, kind: "value", note }));

/** 比べている列（列 = … ・列 IN (… ・列 LIKE …・列 BETWEEN …）。 */
function comparedColumn({ past, scope, columns, query }: Spot): { col: Col; range: boolean } | null {
  let i = past.length - 1;
  let range = false;
  if (scope.lead === "IN" && !scope.query) {
    while (past[i]?.text !== "(") i--;
    i--;
  } else if (!["LIKE", "BETWEEN"].includes(past[i]?.up)) {
    if (!/^[=<>]$/.test(past[i]?.text ?? "")) return null;
    while (/^[=<>!]$/.test(past[i - 1]?.text ?? "")) i--;
    range = true;
  } else range = past[i].up === "BETWEEN";
  i--;
  if (past[i]?.up === "NOT") i--;
  if (!isName(past[i])) return null;
  const of = past[i - 1]?.text === "." && isName(past[i - 2]) ? bare(past[i - 2].text) : "";
  const col = columns.find(query, of, bare(past[i].text));
  return col && { col, range };
}

/** 値: 比べている列の、読み込み済みの値。日時の列には、よく使う期間。 */
function values(s: Spot): Item[] | null {
  const at = comparedColumn(s);
  if (!at) return s.mode === "string" ? [] : null;
  const known = at.col.column ? s.book.values?.(at.col.table, at.col.column) ?? [] : [];
  const items = known.map((v): Item => ({ text: `'${v.replace(/'/g, "''")}'`, key: v, kind: "value", note: "", about: [`${at.col.name} の値`, at.col.note].filter(Boolean).join("・") }));
  if (s.mode === "string") return items;
  const first = at.col.date && at.range ? dayItems() : items;
  return first.length ? [...first, ...operandItems(s)] : null;
}

/** 別名. のあと: その表・WITH・副問い合わせの列。 */
function dotted(s: Spot): Item[] | null {
  if (s.prevUp !== "." || !isName(s.before)) return null;
  const name = bare(s.before!.text);
  for (let q: Scope | null = s.query; q; q = q.parent) {
    const src = q.query && q.sources.find((x) => same(x.alias, name) || same(x.table, name));
    if (src) return heavy(s.columns.of(src, q).map((c) => columnItem(c, "", placeOf(src))), (x) => weigh(s, x.key!));
  }
  const cols = s.columns.of({ alias: "", table: name, query: null }, s.query);
  return cols.length ? cols.map((c) => columnItem(c, "", name)) : anyColumns(s);
}

/** 文・副問い合わせのはじめ。 */
function beginning(s: Spot): Item[] | null {
  if (SETS.has(s.prevUp)) return phrases("ALL|SELECT");
  if (!s.scope.query) return s.scope.lead === "EXISTS" && s.prevUp === "(" ? phrases("SELECT") : null;
  return s.query.clauses.some((c) => c.end <= s.start) ? null : phrases("SELECT|WITH");
}

/** 決まった語が続く語。 */
const NEXT: Record<string, string> = {
  GROUP: "BY", ORDER: "BY", PARTITION: "BY", LEFT: "JOIN|OUTER JOIN", RIGHT: "JOIN", FULL: "JOIN", INNER: "JOIN", CROSS: "JOIN", OUTER: "JOIN", IS: "NULL|NOT NULL", NULLS: "LAST|FIRST",
  ROWS: "BETWEEN|UNBOUNDED PRECEDING", RANGE: "BETWEEN|UNBOUNDED PRECEDING", WITH: "RECURSIVE", CURRENT: "ROW", UNBOUNDED: "PRECEDING|FOLLOWING",
};
function fixed(s: Spot): Item[] | null {
  if (s.prevUp === "NOT" && s.before?.up === "IS") return phrases("NULL");
  if (s.prevUp === "NOT" && isOperand(s.before)) return phrases("IN (|LIKE|BETWEEN");
  if (s.prevUp === "OVER") return [...s.query.windows.map((w): Item => ({ text: written(w), kind: "local", note: "WINDOW", about: `WINDOW ${w}` })), ...phrases("(")];
  if (s.prevUp === "AS") return s.scope.lead === "CAST" ? phrases("TEXT|INTEGER|REAL") : s.clause === "WITH" ? phrases("(SELECT") : [];
  return s.prev?.kind === "kw" && s.prevUp in NEXT ? phrases(NEXT[s.prevUp]) : null;
}

/** WITH の並び（名前 AS (…) のあとと、名前のあと）。 */
function withList(s: Spot): Item[] | null {
  if (s.clause !== "WITH" || s.scope !== s.query) return null;
  if (s.prevUp === ")") return phrases(s.query.ctes.some((c) => c.body.to === s.prev!.at) ? "SELECT" : "AS");
  return isName(s.prev) ? phrases("AS") : [];
}

const inFrom = (s: Spot): boolean => (s.clause === "FROM" || s.clause === "JOIN") && (s.scope.query || s.scope.group);
/** 表を書く所。 */
function tablesHere(s: Spot): Item[] | null {
  if (s.prevUp === "JOIN") return joinItems(s);
  return s.prevUp === "FROM" || (inFrom(s) && [",", "("].includes(s.prevUp)) ? tableItems(s) : null;
}
/** 表のあと。 */
function afterTable(s: Spot): Item[] | null {
  if (!inFrom(s)) return null;
  const as = isName(s.prev) && ["FROM", "JOIN", ","].includes(s.before?.up ?? "") ? "|AS" : "";
  return phrases(s.clause === "JOIN" ? `ON${as}|USING|WHERE|JOIN|LEFT JOIN` : `WHERE|GROUP BY|ORDER BY|JOIN|LEFT JOIN${as}|LIMIT|UNION ALL|CROSS JOIN|INNER JOIN|EXCEPT|INTERSECT`);
}

const AFTER: Record<string, string> = {
  SELECT: "AS|FROM", WHERE: "AND|GROUP BY|ORDER BY|OR|LIMIT|UNION ALL", ON: "WHERE|AND|JOIN|LEFT JOIN|GROUP BY|ORDER BY|OR", HAVING: "ORDER BY|AND|OR|LIMIT",
  "GROUP BY": "ORDER BY|HAVING|LIMIT", "ORDER BY": "DESC|LIMIT|ASC|NULLS LAST", USING: "WHERE|GROUP BY|ORDER BY|JOIN|LEFT JOIN", LIMIT: "OFFSET", OFFSET: "",
};
const COMPARE = new Set(["=", "<", ">", "!", "LIKE", "GLOB", "IN", "BETWEEN", "IS"]);
/** 閉じていない CASE の中か。 */
const inCase = (s: Spot): boolean => s.past.reduce((n, t) => (t.at < s.scope.from ? n : n + Number(t.up === "CASE") - Number(t.up === "END")), 0) > 0;

/** 値・列・式のあと: 比べる語・つなぐ語・次の句。 */
function afterOperand(s: Spot): Item[] | null {
  const star = s.prevUp === "*" && ["(", "SELECT", "DISTINCT", "ALL", ",", "."].includes(s.before?.up ?? "");
  if (!star && !isOperand(s.prev) && !["DESC", "ASC", "LAST", "FIRST", "TRUE", "FALSE", "ROW", "PRECEDING", "FOLLOWING"].includes(s.prevUp)) return null;
  const back = [...s.past].reverse();
  const stop = back.findIndex((t) => ["WHERE", "ON", "AND", "OR", "HAVING", "WHEN", "CASE", "THEN", "ELSE"].includes(t.up));
  const compared = back.slice(0, stop < 0 ? back.length : stop).some((t) => COMPARE.has(t.up));
  const condition = stop >= 0 && ["WHERE", "ON", "AND", "OR", "HAVING", "WHEN"].includes(back[stop].up);
  const next: string[] = [];
  if (condition && !compared) next.push("IS NULL|IS NOT NULL|LIKE|IN (|BETWEEN|NOT IN (|NOT LIKE");
  if (inCase(s)) next.push(back[stop]?.up === "WHEN" ? "THEN|AND|OR" : "WHEN|ELSE|END");
  else if (s.scope.lead === "OVER") next.push("ORDER BY|PARTITION BY|ROWS BETWEEN|DESC");
  else {
    if (s.clause === "SELECT" && s.prevUp === ")") next.push("AS|FILTER (WHERE|OVER (|FROM");
    next.push(s.scope.query ? AFTER[s.clause] ?? "AND|OR" : "AND|OR");
  }
  return phrases(next.filter(Boolean).join("|"));
}

/** 列・関数・この SQL の名前・変数。 */
function operandItems(s: Spot): Item[] {
  const { query, clause, prevUp, scope } = s;
  const first: Item[] = prevUp === "ON" ? onItems(s) : [];
  const cols = query.sources.length ? columnsIn(s, query, query.sources.length > 1) : anyColumns(s);
  const names = namedOuts(s).map(outItem);
  const outs = query.outs.filter((o) => o.end <= s.start);
  if (clause === "GROUP BY" && prevUp === "BY") {
    const plain = outs.map((o, i) => [o, i + 1] as const).filter(([o]) => !o.aggregate && o.ref?.column !== "*");
    if (plain.length) {
      first.push({ text: plain.map(([o]) => (o.given ? written(o.name) : o.expr)).join(", "), kind: "column", note: "集計していない列" });
      if (/^\d*$/.test(s.word)) first.push({ text: plain.map(([, n]) => n).join(", "), kind: "keyword", note: "列の番号" });
    }
  }
  const sorted = clause === "ORDER BY" || clause === "GROUP BY";
  if (sorted) {
    const picked = new Set(outs.map((o) => o.expr.toUpperCase()));
    first.push(...names, ...cols.filter((c) => picked.has(c.text.toUpperCase())));
  }
  if (prevUp === "(") {
    if (scope.lead === "OVER") first.push(...phrases("ORDER BY|PARTITION BY"));
    else if (scope.lead === "FILTER") first.push(...phrases("WHERE"));
    else if (scope.lead === "COUNT") first.push({ text: "*", kind: "keyword", note: "行の数" }, ...phrases("DISTINCT"));
    else if (!scope.lead || scope.lead === "IN") first.push(...phrases("SELECT"));
  }
  const words = prevUp === "SELECT" ? "DISTINCT|CASE|*" : ["WHERE", "AND", "OR", "ON", "HAVING", "WHEN"].includes(prevUp) ? "NOT|EXISTS (|CASE" : "CASE|NULL";
  const totals = clause === "SELECT" && scope === query ? functionItems(s, (f) => f === "COUNT") : clause === "HAVING" ? functionItems(s, (f) => AGGREGATES.has(f)) : [];
  const outer: Item[] = [];
  for (let q = query.parent; q; q = q.parent) if (q.query && q.sources.length) outer.push(...columnsIn(s, q, true));
  // よく使う列 5 つ → 集計・この SQL の名前・変数 → 残りの列 → 関数・語
  return [...first, ...cols.slice(0, 5), ...totals, ...aliasItems(s), ...(sorted ? [] : names), ...metricItems(s), ...paramItems(s), ...cols.slice(5), ...outer, ...functionItems(s, writable(s)), ...phrases(words)];
}

const RULES: ((s: Spot) => Item[] | null)[] = [(s) => (s.mode === "param" ? paramItems(s) : null), values, dotted, beginning, fixed, withList, tablesHere, afterTable, afterOperand, operandItems];

// ---- 打った字で絞る ----------------------------------------------------------------------------------------

/** 打った字との合い方（0 前方一致・1 _ の後ろか日本語名の頭・2 途中・9 合わない）。 */
function rankOf(x: Item, word: string): number {
  const key = (x.key ?? x.text).toUpperCase();
  const note = x.note.toUpperCase();
  if (!word || key.startsWith(word)) return 0;
  if (note.startsWith(word) || key.split("_").some((w) => w.startsWith(word))) return 1;
  return key.includes(word) || (x.kind !== "local" && note.includes(word)) ? 2 : 9;
}

/** 打った字に合うもの（合い方の順。同じなら、この SQL の名前・語・よく使うものの順）。 */
export function narrowed(items: readonly Item[], typed: string, weight: (name: string) => number = () => 0, max = 50): Item[] {
  const word = typed.toUpperCase();
  const score = (x: Item) => (["local", "param", "metric"].includes(x.kind) ? 2e6 : x.kind === "keyword" ? 1e6 : x.kind === "function" || x.kind === "column" ? weight((x.key ?? x.text).toUpperCase().replace("(", "")) : 0);
  const seen = new Set<string>();
  const list = items.map((x) => [x, rankOf(x, word)] as const).filter(([x, rank]) => rank < 9 && x.text.toUpperCase() !== word && !seen.has(x.text) && Boolean(seen.add(x.text)));
  return heavy(list, ([x, rank]) => -rank * 1e9 + (word ? score(x) : 0)).slice(0, max).map(([x]) => x);
}

/** 打った語が、そのまま名前・語か、付けようとしている別名か（Enter は改行のまま: TBL_OBSERVATION と打って Enter → TBL_OBSERVATION_AREA にしない）。 */
function isWhole(s: Spot): boolean {
  if (!s.word || s.mode === "string") return false;
  const up = s.word.toUpperCase();
  const free = s.word.length === 1 && (isName(s.prev) || s.prevUp === ")");
  return free || KW.has(up) || FUNCTIONS.includes(up) || s.book.tables.some((t) => t.name.toUpperCase() === up || t.columns.some((c) => c.name.toUpperCase() === up))
    || s.toks.some((t) => (isName(t) || t.kind === "param") && bare(t.text).replace(/^:/, "").toUpperCase() === up);
}

/** カーソルの所の候補。 */
export function complete(text: string, caret: number, book: Book, max = 50): Found {
  const [before, after] = book.around ?? ["", ""];
  const s = spotOf(before + text + after, before.length + caret, book);
  if (!s || (s.mode === "word" && /^\p{N}/u.test(s.word))) return { start: caret, end: caret, items: [], whole: false };
  let items: Item[] | null = null;
  for (const rule of RULES) if ((items = rule(s))) break;
  if (book.around && s.scope === s.root) items = items!.filter((x) => x.kind !== "keyword" || !NOT_IN_EXPR.has(x.text));
  return { start: s.start - before.length, end: s.end - before.length, items: narrowed(items!, s.word, s.book.weight, max), whole: isWhole(s) };
}
