// SPARQL のワーカー（Oxigraph）。重い問いで画面が止まらないように、また「取消」でワーカーごと止められるように、別のスレッドで動かす。
// wasm はメインのスレッドがコンパイルして渡す（このファイルはビルドで HTML の中に入る）。
import { initSync, Store, type Quad, type Term } from "oxigraph/web.js";

export type Plain = { t: "iri" | "blank" | "literal" | "triple"; v: string; dt?: string; lang?: string };
export type Request =
  | { id: number; op: "init"; module: WebAssembly.Module }
  | { id: number; op: "load"; nt: string[] }
  | { id: number; op: "query"; text: string; form: "select" | "ask" | "construct" | "describe"; limit: number };
/** SELECT の答え（変数は出てきた順。limit 行まで）。 */
export interface Solutions { names: string[]; rows: (Plain | null)[][]; cut: boolean }
/** CONSTRUCT・DESCRIBE の答え（主語・述語・目的語）。 */
export interface Triples { triples: Plain[][]; cut: boolean }
export type Answer = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

let store: Store | null = null;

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

function run(m: Request): unknown {
  if (m.op === "init") {
    initSync({ module: m.module });
    store = new Store();
    return true;
  }
  if (!store) throw new Error("SPARQL の準備ができていない");
  if (m.op === "load") {
    store = new Store();
    if (m.nt.length) store.load(m.nt, { format: "application/n-triples", no_transaction: true, lenient: true });
    return store.size;
  }
  const r = store.query(m.text);
  if (typeof r === "boolean") return r;
  if (m.form === "select") {
    const sols = r as Map<string, Term>[];
    const names: string[] = [];
    const seen = new Set<string>();
    const kept = sols.slice(0, m.limit);
    for (const s of kept) for (const k of s.keys()) if (!seen.has(k)) { seen.add(k); names.push(k); }
    const rows = kept.map((s) => names.map((n) => { const t = s.get(n); return t ? plain(t) : null; }));
    return { names, rows, cut: sols.length > m.limit } satisfies Solutions;
  }
  const quads = r as Quad[];
  return { triples: quads.slice(0, m.limit).map((q) => [plain(q.subject), plain(q.predicate), plain(q.object)]), cut: quads.length > m.limit } satisfies Triples;
}

self.onmessage = (e: MessageEvent<Request>) => {
  const m = e.data;
  let answer: Answer;
  try {
    answer = { id: m.id, ok: true, value: run(m) };
  } catch (err) {
    answer = { id: m.id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  (self as unknown as Worker).postMessage(answer);
};
