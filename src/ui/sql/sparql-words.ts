// SPARQL の色分けと入力の候補。
import { TABLES } from "../../core/schema.js";
import type { Column } from "../../sql/engine";
import { KIND_NAME, REL_FROM, REL_TO, ROW_KIND_NAME, relationName } from "../../sparql/names";
import type { Candidate, Piece } from "./words";

export const SPARQL_KEYWORDS = `SELECT DISTINCT REDUCED AS WHERE OPTIONAL FILTER BIND VALUES UNION MINUS GRAPH NOT EXISTS IN GROUP BY HAVING ORDER ASC DESC
LIMIT OFFSET ASK CONSTRUCT DESCRIBE PREFIX BASE a`.split(/\s+/);
export const SPARQL_FUNCTIONS = `COUNT SUM AVG MIN MAX SAMPLE GROUP_CONCAT STR LANG DATATYPE IRI BNODE STRLEN SUBSTR UCASE LCASE STRSTARTS STRENDS CONTAINS
STRBEFORE STRAFTER CONCAT REPLACE REGEX ABS ROUND CEIL FLOOR NOW YEAR MONTH DAY HOURS MINUTES SECONDS COALESCE IF BOUND isIRI isLITERAL`.split(/\s+/);
const KW = new Set(SPARQL_KEYWORDS.map((k) => k.toUpperCase()));
const FN = new Set(SPARQL_FUNCTIONS.map((k) => k.toUpperCase()));

const PIECE = /(?<comment>#[^\n]*)|(?<str>"(?:[^"\\\n]|\\.)*"?|'(?:[^'\\\n]|\\.)*'?)|(?<iri><[^<>"{}|^`\\\s]*>)|(?<param>[?$][\p{L}\p{N}_]+)|(?<tbl>[\p{L}_][\p{L}\p{N}_\-.]*:(?:[\p{L}\p{N}_\-:.%]*[\p{L}\p{N}_\-:%])?)|(?<num>\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|(?<word>[\p{L}_][\p{L}\p{N}_]*)/gu;

/** SPARQL を色分けの部品に（kind: plain・comment・str・num・param（変数）・tbl（名前）・kw・fn・word）。 */
export function sparqlPieces(text: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(PIECE)) {
    if (m.index > at) out.push(["plain", text.slice(at, m.index)]);
    const g = m.groups!;
    let kind = Object.keys(g).find((k) => g[k] !== undefined)!;
    if (kind === "iri") kind = "tbl";
    if (kind === "word") {
      const up = m[0].toUpperCase();
      if (KW.has(up) || m[0] === "a") kind = "kw";
      else if (FN.has(up)) kind = "fn";
    }
    out.push([kind, m[0]]);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(["plain", text.slice(at)]);
  return out;
}

/** 関係の名前（決まった名前。紐付けの種類のように行の値が名前になるものは入らない）。 */
export function relationNames(): string[] {
  const out = new Set<string>(["上位"]);
  for (const s of TABLES as any[]) {
    for (const r of s.refs ?? []) out.add(relationName(r.label));
    for (const e of s.edges ?? []) out.add(relationName(e.label));
  }
  out.add(REL_FROM);
  out.add(REL_TO);
  return [...out];
}
const RELATIONS = relationNames();

/** 書きかけの 接頭辞:名前・キーワードの候補。attributes: 属性: の候補（列の名前と説明）。 */
export function sparqlCandidates(text: string, caret: number, attributes: Column[], max = 10): { start: number; items: Candidate[] } {
  const before = text.slice(0, caret);
  const m = /([\p{L}_][\p{L}\p{N}_]*:)?([\p{L}\p{N}_\-]*)$/u.exec(before)!;
  const prefix = m[1] ?? "";
  const word = m[2];
  const start = caret - prefix.length - word.length;
  const items: Candidate[] = [];
  if (/[?$]$/.test(before.slice(0, start))) return { start, items: [] };
  const w = word.toUpperCase();
  if (prefix === "種類:") {
    for (const n of [...Object.values(KIND_NAME), ...Object.values(ROW_KIND_NAME)]) if (n.toUpperCase().startsWith(w)) items.push({ text: `種類:${n}`, kind: "table", note: "種類" });
  } else if (prefix === "関係:") {
    for (const n of RELATIONS) if (n.toUpperCase().startsWith(w)) items.push({ text: `関係:${n}`, kind: "function", note: "関係" });
  } else if (prefix === "属性:") {
    const seen = new Set<string>();
    for (const c of attributes) if (c.name.toUpperCase().startsWith(w) && !seen.has(c.name)) { seen.add(c.name); items.push({ text: `属性:${c.name}`, kind: "column", note: c.alias || c.role || "" }); }
  } else if (!prefix && word) {
    for (const p of ["種類:", "関係:", "属性:", ...Object.values(KIND_NAME).map((n) => `${n}:`)]) if (p.toUpperCase().startsWith(w) && p.length > word.length + 1) items.push({ text: p, kind: "table", note: "接頭辞" });
    for (const k of SPARQL_KEYWORDS) if (k.toUpperCase().startsWith(w) && k.toUpperCase() !== w && k.length > 1) items.push({ text: k, kind: "keyword", note: "" });
    for (const f of SPARQL_FUNCTIONS) if (f.toUpperCase().startsWith(w) && f.toUpperCase() !== w) items.push({ text: f + "(", kind: "function", note: "関数" });
  }
  return { start, items: items.filter((c) => c.text !== prefix + word).slice(0, max) };
}
