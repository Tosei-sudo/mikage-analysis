// Oxigraph の答え → ふつうの値（ワーカーから画面へ渡す形。リファレンスの例のテストも同じものを使う）。
import type { Quad, Term } from "oxigraph/web.js";
import type { Form } from "./query";

export type Plain = { t: "iri" | "blank" | "literal" | "triple"; v: string; dt?: string; lang?: string };
/** SELECT の答え（変数は出てきた順。limit 行まで）。 */
export interface Solutions { names: string[]; rows: (Plain | null)[][]; cut: boolean }
/** CONSTRUCT・DESCRIBE の答え（主語・述語・目的語）。 */
export interface Triples { triples: Plain[][]; cut: boolean }

function plain(t: Term): Plain {
  if (t.termType === "NamedNode") return { t: "iri", v: t.value };
  if (t.termType === "BlankNode") return { t: "blank", v: t.value };
  if (t.termType === "Literal") {
    const out: Plain = { t: "literal", v: t.value };
    if (t.language) out.lang = t.language;
    else if (t.datatype && t.datatype.value !== "http://www.w3.org/2001/XMLSchema#string") out.dt = t.datatype.value;
    return out;
  }
  if (t.termType === "Quad") return { t: "triple", v: `${plain(t.subject).v} ${plain(t.predicate).v} ${plain(t.object).v}` };
  return { t: "literal", v: String((t as { value?: unknown }).value ?? "") };
}

/** store.query の答え → 形ごとの値（limit 行まで）。 */
export function plainAnswer(r: unknown, form: Form, limit: number): boolean | Solutions | Triples {
  if (typeof r === "boolean") return r;
  if (form === "select") {
    const sols = r as Map<string, Term>[];
    const names: string[] = [];
    const seen = new Set<string>();
    const kept = sols.slice(0, limit);
    for (const s of kept) for (const k of s.keys()) if (!seen.has(k)) { seen.add(k); names.push(k); }
    const rows = kept.map((s) => names.map((n) => { const t = s.get(n); return t ? plain(t) : null; }));
    return { names, rows, cut: sols.length > limit };
  }
  const quads = r as Quad[];
  return { triples: quads.slice(0, limit).map((q) => [plain(q.subject), plain(q.predicate), plain(q.object)]), cut: quads.length > limit };
}
