// SPARQL の入力の候補: この問いの中の変数（?名前）・種類:・関係:・属性:・接頭辞・キーワード・関数を、書く所（主語・述語・目的語・式）に合わせて。DOM なし。
import type { Column } from "../../../sql/engine";
import { KIND_NAME, ROW_KIND_NAME } from "../../../sparql/names";
import { SPARQL_FUNCTIONS, SPARQL_KEYWORDS } from "../../../sparql/words";
import { relationNames, sparqlPieces } from "../sparql-words";
import { type Found, type Item, type ItemKind, narrowed } from "./complete";

interface Tok { kind: string; text: string }
const TERMS = new Set(["param", "tbl", "str", "num"]);
const isTerm = (t: Tok | undefined): boolean => t !== undefined && (TERMS.has(t.kind) || t.text === "a");

/** 字句（空白とコメントは除く。記号は 1 文字ずつ）。 */
const tokens = (text: string): Tok[] => sparqlPieces(text).flatMap(([kind, s]): Tok[] =>
  (kind === "comment" ? [] : kind === "plain" ? [...s.replace(/\s/g, "")].map((c) => ({ kind: "sym", text: c })) : [{ kind, text: s }]));

/** 変数と、何の値か（?地域 a 種類:地域・属性:種別 ?種別・(COUNT(*) AS ?件数)）。 */
function variables(toks: Tok[]): Map<string, string> {
  const out = new Map<string, string>();
  toks.forEach((t, i) => {
    if (t.kind !== "param") return;
    const name = `?${t.text.slice(1)}`;
    let note = "";
    if (toks[i + 1]?.text === "a" && toks[i + 2]?.kind === "tbl") note = toks[i + 2].text;
    else if (toks[i - 1]?.text.toUpperCase() === "AS") {
      let [k, depth] = [i - 2, 0];
      while (k >= 0 && (depth || toks[k].text !== "(")) depth += Number(toks[k].text === ")") - Number(toks[k--].text === "(");
      note = `= ${toks.slice(k + 1, i - 1).map((x) => x.text).join("")}`;
    } else {
      let k = i - 1;
      while (/^[+*?]$/.test(toks[k]?.text ?? "")) k--; // 関係:上位+ ?上
      if (toks[k]?.kind === "tbl" && isTerm(toks[k - 1]) || toks[k - 1]?.text === ";") note = toks[k].text;
    }
    if (!out.get(name)) out.set(name, note);
  });
  return out;
}

/** 次に書くもの: 主語・述語・目的語（class: a のあと）・式の値・句のはじめなど（""）。 */
function expected(past: Tok[]): "subject" | "predicate" | "object" | "class" | "value" | "" {
  let n = 0;
  let depth = 0;
  for (let i = past.length - 1; i >= 0; i--) {
    const { kind, text } = past[i];
    if (text === ")") depth++;
    else if (text === "(" && depth-- === 0) return "value";
    else if (depth) continue;
    else if (isTerm(past[i])) n++;
    else if (text === ",") return n ? "" : "object";
    else if (text === ";") return n === 0 ? "predicate" : n === 1 ? ofPredicate(past) : "";
    else if ("{}.".includes(text)) return n === 0 ? "subject" : n === 1 ? "predicate" : n === 2 ? ofPredicate(past) : "";
    else if (kind === "kw") return /^(SELECT|DISTINCT|BY|ASC|DESC|DESCRIBE)$/i.test(text) ? "value" : "";
  }
  return "";
}
const ofPredicate = (past: Tok[]): "class" | "object" => (past[past.length - 1].text === "a" ? "class" : "object");

/** 書きかけの 接頭辞:名前・?変数・キーワードの候補。attributes: 属性: の候補（列の名前と説明）。 */
export function sparqlComplete(text: string, caret: number, attributes: readonly Column[], max = 50): Found {
  const before = text.slice(0, caret);
  const m = /([?$])?([\p{L}_][\p{L}\p{N}_]*:)?([\p{L}\p{N}_-]*)$/u.exec(before)!;
  const [all, sign = "", prefix = ""] = m;
  const start = caret - all.length;
  const none: Found = { start, end: caret, items: [], whole: false };
  // コメントと文字列の中（閉じていないもの）には出さない
  const last = sparqlPieces(before).at(-1);
  if (last && (last[0] === "comment" || (last[0] === "str" && !/^(["']).*\1$/s.test(last[1].length > 1 ? last[1] : "")))) return none;
  const past = tokens(text.slice(0, start));
  const vars = variables([...past, ...tokens(text.slice(caret + /^[\p{L}\p{N}_]*/u.exec(text.slice(caret))![0].length))]);
  const list = (kind: ItemKind, names: Iterable<string>, note: string): Item[] => [...names].map((n) => ({ text: n, kind, note }));
  const variable = (): Item[] => [...vars].map(([name, note]) => ({ text: name, key: sign ? name : name.slice(1), kind: "variable", note: note || "変数", about: `変数 ${name}${note ? `（${note}）` : ""}` }));
  const classes = () => list("class", [...Object.values(KIND_NAME), ...Object.values(ROW_KIND_NAME)].map((n) => `種類:${n}`), "種類");
  const found = (items: Item[]): Found => ({ ...none, items: narrowed(items, sign ? `?${m[3]}` : all, undefined, max), whole: vars.has(`?${m[3]}`) || SPARQL_KEYWORDS.includes(all.toUpperCase()) });
  if (sign) return prefix ? none : found(variable());
  if (prefix) {
    const names = prefix === "種類:" ? classes() : prefix === "関係:" ? list("relation", relationNames().map((n) => `関係:${n}`), "関係")
      : prefix === "属性:" ? [...new Map(attributes.map((c) => [c.name, c])).values()].map((c): Item => ({ text: `属性:${c.name}`, kind: "attribute", note: c.alias || c.role || "属性" })) : [];
    // 比べるのは : の後ろ（属性:種別 と、日本語名でも探せる）
    const rest = names.filter((x) => x.text !== all).map((x) => ({ ...x, key: x.text.slice(prefix.length) }));
    return { ...none, items: narrowed(rest, m[3], undefined, max), whole: rest.length < names.length };
  }
  const at = expected(past);
  const starts = at === "predicate" ? list("keyword", ["a"], "種類を指定") : [];
  const ways = at === "predicate" ? [...list("attribute", ["rdfs:label"], "名前"), ...list("prefix", ["属性:", "関係:"], "接頭辞")] : [];
  const typed = m[3] ? [
    ...list("prefix", ["種類:", "関係:", "属性:", ...Object.values(KIND_NAME).map((n) => `${n}:`)], "接頭辞"),
    ...list("keyword", SPARQL_KEYWORDS.filter((k) => k.length > 1), ""), ...list("function", SPARQL_FUNCTIONS.map((f) => `${f}(`), "関数"),
  ] : past.length ? [] : list("keyword", ["SELECT", "ASK", "CONSTRUCT", "DESCRIBE"], "");
  return found([...starts, ...ways, ...(at === "class" ? classes() : at && at !== "predicate" ? variable() : []), ...typed]);
}
