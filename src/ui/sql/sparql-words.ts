// SPARQL の色分けと、関係の名前（入力の候補は hints/sparql.ts）。
import { TABLES } from "../../core/schema";
import { REL_FROM, REL_TO, relationName } from "../../sparql/names";
import { SPARQL_FUNCTIONS, SPARQL_KEYWORDS } from "../../sparql/words";
import type { Piece } from "./words";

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
  for (const s of TABLES) {
    for (const r of s.refs ?? []) out.add(relationName(r.label));
    for (const e of s.edges ?? []) out.add(relationName(e.label));
  }
  out.add(REL_FROM);
  out.add(REL_TO);
  return [...out];
}
