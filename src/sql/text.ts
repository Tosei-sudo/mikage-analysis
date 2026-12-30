// SQL の文字の扱い（MIKAGE の mikage/core/analysis.py・analysis_plan.py と同じ決まり）。

/** 形状の列（WKT、WGS 84）。 */
export const SHAPE = "SHAPE";

const L = "\\p{L}\\p{M}_";
const W = "\\p{L}\\p{M}\\p{N}_";
const STRING_OR_COMMENT = /'(?:[^']|'')*'|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$)/g;
const WORD = new RegExp(`"((?:[^"]|"")+)"|\\[([^\\]]+)\\]|\`([^\`]+)\`|([${L}][${W}]*)`, "gu");
const PARAMETER = new RegExp(`(?<![${W}:]):([${L}][${W}]*)`, "gu");

/** 文字列とコメントを空白にした SQL。 */
export function code(sql: string): string {
  return (sql || "").replace(STRING_OR_COMMENT, " ");
}

/** SQL の中の名前（引用符の名前は外して）。文字列・コメントの中は見ない。 */
export function words(sql: string): string[] {
  const out: string[] = [];
  for (const m of code(sql).matchAll(WORD)) out.push(m[1] !== undefined ? m[1].replace(/""/g, '"') : (m[2] ?? m[3] ?? m[4]));
  return out;
}

/** `names` のうち SQL に出てくる表（`names` の順。大文字・小文字は問わない）。 */
export function referenced(sql: string, names: Iterable<string>): string[] {
  const used = new Set(words(sql).map((w) => w.toLowerCase()));
  return [...names].filter((n) => used.has(n.toLowerCase()));
}

export function wantsShape(sql: string): boolean {
  return words(sql).some((w) => w.toUpperCase() === SHAPE);
}

/** SQL がすべての列（* か 表.*）を選ぶか（COUNT(*) は数えない）。 */
export function selectsAll(sql: string): boolean {
  return /(?:\bSELECT\s+(?:(?:DISTINCT|ALL)\s+)?|,\s*|\.\s*)\*/iu.test(code(sql));
}

/** SQL が実行のときに聞く `:名前`（出てくる順、1 回ずつ）。 */
export function parameters(sql: string): string[] {
  return [...new Set([...code(sql).matchAll(PARAMETER)].map((m) => m[1]))];
}

/** SQLite が名前を比べるときの形（a〜z だけ大文字・小文字を問わない）。 */
export function fold(name: string): string {
  return (name || "").replace(/[A-Z]/g, (c) => c.toLowerCase());
}

export function asciiUpper(text: string): string {
  return text.replace(/[a-z]/g, (c) => c.toUpperCase());
}

export function quoteName(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

export function sqlQuote(text: string): string {
  return `'${String(text).replace(/'/g, "''")}'`;
}

/** 名前を比べる形（NFKC・小文字・文字と数字だけ。MIKAGE の plain と同じ考え: WorldView-3 → worldview3。SQL の NAME_KEY）。 */
export function nameKey(s: unknown): string {
  return String(s ?? "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/**
 * 名前が、区切った名前の並び（「OX1, OPTX-01」: 、，;； でも区切る。衛星名の対応表の別名など）のどれかと同じか（名前を比べる形で）。
 * SQL の NAME_IN_LIST(名前, 並び)。
 */
export function nameInList(name: unknown, list: unknown): boolean {
  const k = nameKey(name);
  return Boolean(k) && String(list ?? "").split(/[,、，;；]/).some((x) => nameKey(x) === k);
}

/** 小さいかな → 大きいかな（トラツク と トラック を同じに）。 */
const SMALL_KANA = "ァィゥェォッャュョヮヵヶ";
const LARGE_KANA = "アイウエオツヤユヨワカケ";
const KATAKANA = /^\p{Script=Katakana}$/u;
/** 似方を比べる形: NAME_KEY を、ひらがな → カタカナ、小さいかな → 大きいかな、長音なしに（コンテナー船 → コンテナ船）。 */
export function soundKey(s: unknown): string {
  return nameKey(s).replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).replace(/[ァ-ヶ]/g, (c) => LARGE_KANA[SMALL_KANA.indexOf(c)] ?? c).replace(/ー/g, "");
}

/**
 * 2 つの名前の似方（0〜100。100 は書き方の違いだけ）。SQL の NAME_SIMILAR(名前, 名前)。並んだ 2 文字の組がどれだけ重なるか
 * （大型トラック と トラック（大型）は 80、停泊 と 停泊中 は 67）。英数字が違うもの（C-130H と C-130J）と、漢字 1 字の
 * 置き換えだけのもの（大型船 と 小型船、輸送機 と 輸送艦）は、似ていても別の言葉なので 0。
 */
export function nameSimilar(a: unknown, b: unknown): number {
  const [x, y] = [[...soundKey(a)], [...soundKey(b)]];
  if (!x.length || !y.length) return 0;
  if (x.join("") === y.join("")) return 100;
  const codes = (s: string[]) => s.filter((c) => /[a-z0-9]/.test(c)).join("");
  if (codes(x) !== codes(y)) return 0;
  if (x.length === y.length) {
    const other = x.flatMap((c, i) => (c === y[i] ? [] : [[c, y[i]]]));
    if (other.length === 1 && !other[0].every((c) => KATAKANA.test(c))) return 0;
  }
  const pairs = (s: string[]) => s.slice(1).map((c, i) => s[i] + c);
  const [p, rest] = [pairs(x), pairs(y)];
  const total = p.length + rest.length;
  let same = 0;
  for (const g of p) {
    const i = rest.indexOf(g);
    if (i >= 0) { rest.splice(i, 1); same++; }
  }
  return total ? Math.round((200 * same) / total) : 0;
}

// ---- 字句 -----------------------------------------------------------------------------------------

export type Tok = [kind: string, value: string];

const KEYWORDS = new Set(`SELECT FROM WHERE GROUP HAVING WINDOW ORDER LIMIT OFFSET UNION INTERSECT EXCEPT WITH VALUES JOIN INNER LEFT RIGHT FULL OUTER
  CROSS NATURAL ON USING AS INDEXED AND OR NOT IN BETWEEN IS NULL LIKE GLOB REGEXP MATCH ESCAPE CASE WHEN THEN ELSE END EXISTS
  COLLATE DISTINCT ALL BY ISNULL NOTNULL CAST`.split(/\s+/));
const TOKEN = new RegExp(
  [
    "(?<space>\\s+)",
    "(?<comment>--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))",
    "(?<blob>[xX]'[^']*')",
    "(?<str>'(?:[^']|'')*')",
    '(?<qid>"(?:[^"]|"")*"|\\[[^\\]]*\\]|`(?:[^`]|``)*`)',
    "(?<num>0[xX][0-9a-fA-F]+|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?)",
    `(?<param>:[${L}][${W}]*|[@$][${L}][${W}]*|\\?\\d*)`,
    `(?<word>[${L}][${W}]*)`,
    "(?<op>\\|\\||<<|>>|<=|>=|<>|!=|==|->>|->|[=<>])",
    "(?<punct>[(),.;])",
    "(?<other>[^'\"\\[`])",
  ].join("|"),
  "uy",
);
const KINDS = ["space", "comment", "blob", "str", "qid", "num", "param", "word", "op", "punct", "other"];

/** 字句と、SQL の中の位置（始め・終わりの文字の番号）。 */
export type Span = [kind: string, value: string, start: number, end: number];

/** SQL の字句と位置（コメント・空白は除き、キーワードは大文字で種類 kw）。引用符が閉じていなければ null。 */
export function spans(sql: string): Span[] | null {
  const out: Span[] = [];
  const text = sql || "";
  let i = 0;
  while (i < text.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(text);
    if (!m || m.index !== i || m[0].length === 0) return null;
    const kind = KINDS.find((k) => m.groups![k] !== undefined)!;
    if (kind !== "space" && kind !== "comment") {
      const value = m[0];
      if (kind === "word" && KEYWORDS.has(value.toUpperCase())) out.push(["kw", value.toUpperCase(), i, i + value.length]);
      else out.push([kind, value, i, i + value.length]);
    }
    i += m[0].length;
  }
  return out;
}

/** SQL の字句（種類と文字。コメントは除き、キーワードは大文字で種類 kw）。引用符が閉じていなければ null。 */
export function tokens(sql: string): Tok[] | null {
  const s = spans(sql);
  return s ? s.map(([k, v]) => [k, v] as Tok) : null;
}

export const is = (t: Tok | undefined, kind: string, value?: string) => !!t && t[0] === kind && (value === undefined || t[1] === value);

/** 引用符の名前（"…"・[…]・`…`）を外した名前。 */
export function tokName(kind: string, value: string): string {
  if (kind !== "qid") return value;
  const inner = value.slice(1, -1);
  return value[0] === '"' ? inner.replace(/""/g, '"') : value[0] === "`" ? inner.replace(/``/g, "`") : inner;
}

/** FROM の並びの終わり。 */
const AFTER_FROM = new Set(["SELECT", "WHERE", "GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT", "UNION", "INTERSECT", "EXCEPT", "VALUES", "WITH"]);

/** SQL の名前の字句のうち、表を指すところ（字句の番号）と、WITH の表・表の別名として作っている名前。 */
function tableSpots(all: Span[]): { tables: number[]; dotted: number[]; made: Set<string>; aliases: Set<string> } {
  const out = { tables: [] as number[], dotted: [] as number[], made: new Set<string>(), aliases: new Set<string>() };
  const isName = (t: Span | undefined) => t?.[0] === "word" || t?.[0] === "qid";
  const at = (i: number, value: string) => all[i]?.[0] !== "qid" && all[i]?.[1] === value;
  // かっこの深さごとに: FROM の並びの中か、次が表か
  const depth = [{ from: false, want: false }];
  all.forEach((t, i) => {
    const now = depth[depth.length - 1];
    if (isName(t)) {
      const name = fold(tokName(t[0], t[1]));
      if (at(i - 1, ".")) return;
      if (at(i - 1, "WITH") || (at(i + 1, "AS") && at(i + 2, "("))) out.made.add(name);
      else if (at(i + 1, ".")) out.dotted.push(i);
      else if (now.want) out.tables.push(i);
      else if (now.from && (at(i - 1, "AS") || at(i - 1, ")") || isName(all[i - 1]))) out.aliases.add(name);
      now.want = false;
    } else if (at(i, "(")) depth.push({ from: now.want, want: now.want });
    else if (at(i, ")")) {
      if (depth.length > 1) depth.pop();
      depth[depth.length - 1].want = false;
    } else if (at(i, ",")) now.want = now.from;
    else if (at(i, "FROM") || at(i, "JOIN")) now.from = now.want = true;
    else if (t[0] === "kw" && AFTER_FROM.has(t[1])) now.from = now.want = false;
  });
  return out;
}

/**
 * SQL の表の名前を変える（to: 前 → 後）。変えるのは FROM・JOIN の表と「表.列」の表だけ: 同じ名前の列・文字列・コメント・
 * WITH で作った表・別名はそのまま。引用符が閉じていない SQL もそのまま。
 */
export function renameTables(sql: string, to: ReadonlyMap<string, string>): string {
  const all = to.size ? spans(sql) : null;
  if (!all) return sql;
  const names = new Map([...to].map(([a, b]) => [fold(a), b]));
  const { tables, dotted, made, aliases } = tableSpots(all);
  const name = (i: number) => fold(tokName(all[i][0], all[i][1]));
  const spots = [...tables, ...dotted.filter((i) => !aliases.has(name(i)))].filter((i) => names.has(name(i)) && !made.has(name(i))).sort((a, b) => a - b);
  let out = "";
  let end = 0;
  for (const i of spots) {
    out += sql.slice(end, all[i][2]) + quoteName(names.get(name(i))!);
    end = all[i][3];
  }
  return out + sql.slice(end);
}
