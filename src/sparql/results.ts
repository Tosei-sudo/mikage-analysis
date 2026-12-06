// SPARQL の答えを、SQL と同じ表（列と行）に。IRI は 接頭辞:名前、数は数、日時は 'YYYY-MM-DD HH:MM:SS'（グラフで日時になる）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { ntString } from "./rdf";
import { BASE, KIND_OF_NAME, XSD, compact, localName, recordOf, unLocal } from "./names";
import type { Form, Token } from "./query";
import type { Plain, Solutions, Triples } from "./worker";

const NUMERIC = new Set(["integer", "decimal", "double", "float", "long", "int", "short", "byte", "nonNegativeInteger", "positiveInteger",
  "negativeInteger", "nonPositiveInteger", "unsignedLong", "unsignedInt", "unsignedShort", "unsignedByte"].map((t) => XSD + t));

/** 1 つの値 → 表のセル。 */
export function cell(t: Plain | null): SqlValue {
  if (!t) return null;
  if (t.t === "iri") return compact(t.v);
  if (t.t === "blank") return `_:${t.v}`;
  if (t.t === "literal" && t.dt) {
    if (NUMERIC.has(t.dt)) { const n = Number(t.v); return Number.isFinite(n) ? n : t.v; }
    if (t.dt === XSD + "dateTime") return t.v.replace("T", " ");
  }
  return t.v;
}

/** SELECT の変数の順（SELECT * なら、答えに出てきた順）。 */
export function projection(toks: Token[]): string[] | null {
  const i = toks.findIndex((t) => t.k === "word" && t.v.toUpperCase() === "SELECT");
  if (i < 0) return null;
  const out: string[] = [];
  for (let j = i + 1; j < toks.length; j++) {
    const t = toks[j];
    if (t.k === "word" && ["WHERE", "FROM"].includes(t.v.toUpperCase())) break;
    if (t.k === "punct" && t.v === "{") break;
    if (t.k === "punct" && t.v === "*") return null;
    if (t.k === "var") out.push(t.v);
    if (t.k === "punct" && t.v === "(") {
      // (式 AS ?名前)
      let depth = 0;
      for (; j < toks.length; j++) {
        if (toks[j].k === "punct" && toks[j].v === "(") depth++;
        else if (toks[j].k === "punct" && toks[j].v === ")" && --depth === 0) break;
        else if (toks[j].k === "word" && toks[j].v.toUpperCase() === "AS" && toks[j + 1]?.k === "var") out.push(toks[j + 1].v);
      }
    }
  }
  return out;
}

export interface SparqlTable {
  columns: string[];
  rows: SqlValue[][];
  cut: boolean;
  /** CONSTRUCT・DESCRIBE の 3 つ組（図と Turtle に使う）。 */
  triples?: Plain[][];
}

/** ワーカーの答え → 表。 */
export function tableOf(form: Form, raw: unknown, order: string[] | null): SparqlTable {
  if (form === "ask") return { columns: ["答え"], rows: [[raw ? "はい" : "いいえ"]], cut: false };
  if (form === "select") {
    const s = raw as Solutions;
    const names = order ? [...order, ...s.names.filter((n) => !order.includes(n))] : s.names;
    const at = new Map(s.names.map((n, i) => [n, i]));
    return { columns: names, rows: s.rows.map((r) => names.map((n) => (at.has(n) ? cell(r[at.get(n)!]) : null))), cut: s.cut };
  }
  const t = raw as Triples;
  return { columns: ["主語", "述語", "目的語"], rows: t.triples.map((x) => x.map(cell)), cut: t.cut, triples: t.triples };
}

/** 表示した 接頭辞:名前 → ネットワーク図の点（記録でなければ null）。 */
export function recordOfCell(v: unknown): { kind: string; key: string } | null {
  if (typeof v !== "string") return null;
  const i = v.indexOf(":");
  if (i <= 0) return null;
  const kind = KIND_OF_NAME.get(v.slice(0, i));
  return kind ? { kind, key: unLocal(v.slice(i + 1)) } : null;
}
export const recordOfTerm = (t: Plain) => (t.t === "iri" ? recordOf(t.v) : null);

/** 3 つ組を Turtle に（知っている名前は 接頭辞:名前）。 */
export function turtle(triples: Plain[][]): string {
  const used = new Map<string, string>();
  const term = (t: Plain): string => {
    if (t.t === "blank") return `_:${t.v}`;
    if (t.t === "literal") {
      const s = ntString(t.v);
      if (t.lang) return `${s}@${t.lang}`;
      return t.dt ? `${s}^^${term({ t: "iri", v: t.dt })}` : s;
    }
    if (t.t === "iri") {
      const c = compact(t.v);
      if (!c.startsWith("<")) {
        const at = c.indexOf(":");
        const [p, local] = [c.slice(0, at), c.slice(at + 1)];
        if (localName(unLocal(local)) === local || /^[A-Za-z][A-Za-z0-9_]*$/.test(local)) {
          used.set(p, t.v.slice(0, t.v.length - local.length));
          return c;
        }
      }
      return `<${t.v}>`;
    }
    return ntString(t.v);
  };
  const by = new Map<string, Plain[][]>();
  for (const x of triples) {
    const k = `${x[0].t}|${x[0].v}`;
    let l = by.get(k);
    if (!l) by.set(k, (l = []));
    l.push(x);
  }
  const body: string[] = [];
  for (const list of by.values()) {
    const s = term(list[0][0]);
    body.push(`${s} ${list.map((x) => `${term(x[1])} ${term(x[2])}`).join(" ;\n    ")} .`);
  }
  const head = [...used].map(([p, ns]) => `@prefix ${p}: <${ns}> .`);
  return [...head, "", ...body].join("\n") + "\n";
}

export const isMikage = (iri: string) => iri.startsWith(BASE);
