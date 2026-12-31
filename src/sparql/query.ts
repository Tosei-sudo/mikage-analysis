// SPARQL の問いを読む: 形（SELECT・ASK・CONSTRUCT・DESCRIBE）、読み取りだけか、出てくる名前（種類:・関係:・属性:・記録）、
// 述語が変数か（そのときは全部の表の全部の列を読む）。そこから、読む表と列を決める。
import { KIND_HAS_TABLE, TABLES, TABLE_OF } from "../core/schema";
import { AnalysisError } from "../sql/engine";
import type { Table } from "../sql/esri-read";
import { BASE, KIND_OF_NAME, NS, REL_FROM, REL_TO, ROW_TABLE_OF_NAME, relationName, unLocal } from "./names";

export type Form = "select" | "ask" | "construct" | "describe";
type Kind = "iri" | "pname" | "var" | "str" | "num" | "word" | "punct";
/** at: 文の中の位置（文字）。 */
export interface Token { k: Kind; v: string; at: number }

const PN_PREFIX = String.raw`(?:[\p{L}_][\p{L}\p{N}_\-.·]*)?`;
const PN_LOCAL = String.raw`(?:[\p{L}\p{N}_:]|%[0-9A-Fa-f]{2}|\\[_~.\-!$&'()*+,;=/?#@%])(?:[\p{L}\p{N}_\-.:·]|%[0-9A-Fa-f]{2}|\\[_~.\-!$&'()*+,;=/?#@%])*`;
const RE = {
  space: /^\s+/,
  comment: /^#[^\n]*/,
  iri: /^<[^<>"{}|^`\\\s]*>/,
  str: /^("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')/,
  pname: new RegExp(`^${PN_PREFIX}:(?:${PN_LOCAL})?`, "u"),
  var: /^[?$][\p{L}\p{N}_]+/u,
  num: /^[+-]?(?:\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?)/,
  word: /^[\p{L}_][\p{L}\p{N}_]*/u,
  punct: /^(\^\^|&&|\|\||!=|<=|>=|[{}()[\].,;^!|/*+?=<>@-])/,
};

/** 字句に分ける（コメントは捨てる）。 */
export function tokens(text: string): Token[] {
  const out: Token[] = [];
  let s = text;
  while (s.length) {
    let m: RegExpExecArray | null;
    const at = text.length - s.length;
    if ((m = RE.space.exec(s)) || (m = RE.comment.exec(s))) { s = s.slice(m[0].length); continue; }
    if ((m = RE.iri.exec(s))) { out.push({ k: "iri", v: m[0].slice(1, -1), at }); s = s.slice(m[0].length); continue; }
    if ((m = RE.str.exec(s))) { out.push({ k: "str", v: m[0], at }); s = s.slice(m[0].length); continue; }
    if ((m = RE.pname.exec(s))) {
      let v = m[0];
      while (v.endsWith(".") && !v.endsWith("\\.")) v = v.slice(0, -1); // 名前の最後の . は文の終わり
      out.push({ k: "pname", v, at });
      s = s.slice(v.length);
      continue;
    }
    if ((m = RE.var.exec(s))) { out.push({ k: "var", v: m[0].slice(1), at }); s = s.slice(m[0].length); continue; }
    if ((m = RE.num.exec(s)) && !/^[+-]/.test(m[0])) { out.push({ k: "num", v: m[0], at }); s = s.slice(m[0].length); continue; }
    if ((m = RE.word.exec(s))) { out.push({ k: "word", v: m[0], at }); s = s.slice(m[0].length); continue; }
    if ((m = RE.punct.exec(s))) { out.push({ k: "punct", v: m[0], at }); s = s.slice(m[0].length); continue; }
    out.push({ k: "punct", v: s[0], at });
    s = s.slice(1);
  }
  return out;
}

const word = (t: Token | undefined, ...w: string[]) => Boolean(t && t.k === "word" && w.includes(t.v.toUpperCase()));
const punct = (t: Token | undefined, p: string) => Boolean(t && t.k === "punct" && t.v === p);

const UPDATES = ["INSERT", "DELETE", "LOAD", "CLEAR", "CREATE", "DROP", "COPY", "MOVE", "ADD", "WITH"];
const FORMS: Record<string, Form> = { SELECT: "select", ASK: "ask", CONSTRUCT: "construct", DESCRIBE: "describe" };

/** 書いた人の接頭辞の宣言（PREFIX 名: <IRI>）。 */
function declared(toks: Token[]): Map<string, string> {
  const out = new Map<string, string>();
  for (let i = 0; i + 2 < toks.length; i++) {
    if (word(toks[i], "PREFIX") && toks[i + 1].k === "pname" && toks[i + 2].k === "iri") out.set(toks[i + 1].v.replace(/:.*$/, ""), toks[i + 2].v);
  }
  return out;
}

/** 問いの形。読み取り以外・外のサーバー（SERVICE）は断る。 */
export function formOf(toks: Token[]): Form {
  let i = 0;
  while (i < toks.length && word(toks[i], "PREFIX", "BASE")) i += word(toks[i], "PREFIX") ? 3 : 2;
  const t = toks[i];
  if (!t) throw new AnalysisError("問いが空");
  if (t.k === "word" && UPDATES.includes(t.v.toUpperCase())) throw new AnalysisError("読み取り（SELECT・ASK・CONSTRUCT・DESCRIBE）以外は実行不可");
  const form = t.k === "word" ? FORMS[t.v.toUpperCase()] : undefined;
  if (!form && t.v === "-" && toks[1]?.v === "-") throw new AnalysisError("コメントは # で書く（-- は SQL の書き方）");
  if (!form) throw new AnalysisError("SELECT・ASK・CONSTRUCT・DESCRIBE のいずれかで開始");
  if (toks.some((x) => word(x, "SERVICE"))) throw new AnalysisError("SERVICE（外部のサーバーへの問い合わせ）は使用不可");
  return form;
}

/** 括弧の組の終わり（toks[i] が開き）。 */
function closing(toks: Token[], i: number, open: string, close: string): number {
  let depth = 0;
  for (let j = i; j < toks.length; j++) {
    if (punct(toks[j], open)) depth++;
    else if (punct(toks[j], close) && --depth === 0) return j;
  }
  return toks.length - 1;
}

const TERM: Kind[] = ["iri", "pname", "var", "str", "num"];
/** { } の中の 3 つ組を順に読む（述語の位置の変数を探す）。 */
class PatternReader {
  private i = 0;
  private readonly stack: ({ kind: "group" } | { kind: "bnode"; subject: boolean })[] = [];
  private state: "s" | "p" | "o" | "after" = "s";
  constructor(private readonly toks: Token[]) {}

  private get here(): Token | undefined {
    return this.toks[this.i];
  }
  /** 括弧の組（ここが開きなら）を読み飛ばす。 */
  private skip(open: string, close: string): boolean {
    if (!punct(this.here, open)) return false;
    this.i = closing(this.toks, this.i, open, close) + 1;
    return true;
  }
  /** ここが 1 つの語か ( … ) の組なら読み飛ばす。 */
  private skipOne(): void {
    if (!this.skip("(", ")")) this.i++;
  }
  private go(state: "s" | "p" | "o" | "after", step = 0): true {
    this.state = state;
    this.i += step;
    return true;
  }

  /** 道（関係:上位+、^関係:画像、(関係:a|関係:b)/関係:c）を読み飛ばす。 */
  private path(): void {
    for (;;) {
      if (punct(this.here, "^")) this.i++;
      if (punct(this.here, "!")) this.i++;
      this.skipOne();
      if (["*", "+", "?"].some((p) => punct(this.here, p))) this.i++;
      if (!punct(this.here, "/") && !punct(this.here, "|")) return;
      this.i++;
    }
  }

  /** FILTER・BIND・HAVING。EXISTS の { } は中を読む。 */
  private filter(): true {
    this.i++;
    if (word(this.here, "NOT")) this.i++;
    if (word(this.here, "EXISTS")) { this.i++; return true; }
    if (["word", "pname", "iri"].includes(this.here?.k ?? "")) this.i++; // FILTER regex(…)
    this.skip("(", ")");
    return this.go("s");
  }
  private values(): true {
    this.i++;
    this.skipOne();
    this.skip("{", "}");
    return this.go("s");
  }
  /** end（と、words の語）の前まで読み飛ばす。 */
  private until(end: string, ...words: string[]): true {
    while (this.i < this.toks.length && !punct(this.here, end) && !word(this.here, ...words)) this.skipOne();
    return true;
  }

  /** 3 つ組でない所（読んだら true）。 */
  private clause(t: Token): boolean {
    if (word(t, "FILTER", "BIND", "HAVING")) return this.filter();
    if (word(t, "VALUES")) return this.values();
    if (word(t, "OPTIONAL", "MINUS", "UNION")) return this.go("s", 1);
    if (word(t, "GRAPH")) return this.go("s", 2);
    if (word(t, "SELECT")) return this.until("{", "WHERE");
    if (word(t, "WHERE")) { this.i++; return true; }
    // 副問い合わせの終わりの修飾（} まで）
    return word(t, "GROUP", "ORDER", "LIMIT", "OFFSET") && this.until("}");
  }

  /** 3 つ組の区切り（読んだら true）。 */
  private mark(t: Token): boolean {
    if (punct(t, ".")) return this.go("s", 1);
    if (punct(t, ";")) return this.go("p", 1);
    if (punct(t, ",")) return this.go("o", 1);
    if (!punct(t, "]")) return false;
    const top = this.stack.pop();
    return this.go(top && top.kind === "bnode" && top.subject ? "p" : "after", 1);
  }

  private predicate(t: Token): void {
    if (word(t, "a")) this.i++;
    else this.path();
    this.state = "o";
  }

  /** 主語・目的語。 */
  private term(t: Token): void {
    const subject = this.state === "s";
    const next = subject ? "p" : "after";
    if (this.state === "after") this.i++;
    else if (punct(t, "[")) { this.stack.push({ kind: "bnode", subject }); this.go("p", 1); }
    else if (this.skip("(", ")")) this.state = next;
    else if (TERM.includes(t.k) || word(t, "true", "false")) {
      this.go(next, 1);
      if (t.k === "str" && (punct(this.here, "@") || punct(this.here, "^^"))) this.i += 2; // "…"@ja、"…"^^xsd:…
    } else this.i++;
  }

  findsVariable(): boolean {
    while (this.i < this.toks.length) {
      const t = this.toks[this.i];
      if (punct(t, "{")) { this.stack.push({ kind: "group" }); this.go("s", 1); continue; }
      if (punct(t, "}")) { this.stack.pop(); this.go("s", 1); continue; }
      if (!this.stack.length) { this.i++; continue; }
      if (this.clause(t) || this.mark(t)) continue;
      if (this.state !== "p") this.term(t);
      else if (t.k === "var") return true;
      else this.predicate(t);
    }
    return false;
  }
}

/** 3 つ組の述語の位置に変数があるか（?s ?p ?o）。あれば、どの表のどの列が要るか決まらない。 */
export const variablePredicate = (toks: Token[]): boolean => new PatternReader(toks).findsVariable();

/** 問いに出てくる名前。 */
export interface Names {
  /** 記録の種類（core/schema.ts の KINDS の名前）。 */
  kinds: Set<string>;
  /** 行の表（TBL_… の基の名前）。 */
  rowTables: Set<string>;
  relations: Set<string>;
  /** 属性の列の名前（大文字）。 */
  attributes: Set<string>;
}

export interface Analysis {
  form: Form;
  names: Names;
  /** すべての表のすべての列を読む（述語が変数・DESCRIBE・名前が 1 つもない）。 */
  everything: boolean;
  why: string;
}

/** 問いを読む。 */
export function analyze(text: string): Analysis {
  const toks = tokens(text);
  const form = formOf(toks);
  const prefixes = declared(toks);
  const names: Names = { kinds: new Set(), rowTables: new Set(), relations: new Set(), attributes: new Set() };
  const take = (iri: string) => {
    if (!iri.startsWith(BASE)) return;
    for (const [ns, add] of [
      [NS.種類, (l: string) => { const k = KIND_OF_NAME.get(l); if (k) names.kinds.add(k); const t = ROW_TABLE_OF_NAME.get(l); if (t) names.rowTables.add(t); }],
      [NS.関係, (l: string) => names.relations.add(l)],
      [NS.属性, (l: string) => names.attributes.add(l.toUpperCase())],
      [NS.行, (l: string) => { const m = /^(.*)-[^-]*$/.exec(l); if (m) names.rowTables.add(m[1].replace(/_\d+$/, "")); }],
    ] as [string, (l: string) => void][]) {
      if (iri.startsWith(ns)) { add(unLocal(iri.slice(ns.length))); return; }
    }
    const rest = iri.slice(BASE.length);
    const kind = KIND_OF_NAME.get(rest.slice(0, rest.indexOf(":")));
    if (kind) names.kinds.add(kind);
  };
  for (const t of toks) {
    if (t.k === "iri") take(t.v);
    else if (t.k === "pname") {
      const at = t.v.indexOf(":");
      const prefix = t.v.slice(0, at);
      const ns = prefixes.get(prefix) ?? (prefix in NS ? NS[prefix as keyof typeof NS] : KIND_OF_NAME.has(prefix) ? `${BASE}${prefix}:` : null);
      if (ns) take(ns + t.v.slice(at + 1).replace(/\\(.)/g, "$1"));
    }
  }
  const empty = !names.kinds.size && !names.rowTables.size && !names.relations.size && !names.attributes.size;
  const varPred = variablePredicate(toks);
  const everything = form === "describe" || varPred || empty;
  const why = form === "describe" ? "DESCRIBE（記録のすべてを返す）" : varPred ? "述語が変数（どの関係・属性か特定できない）" : empty ? "種類:・関係:・属性: の名前なし" : "";
  return { form, names, everything, why };
}

/** 関係の名前 → それを作る表（ref・edge の決まった名前）。値が名前になる表（組織の紐付けの種類など）は別に。 */
function relationTables(): { fixed: Map<string, Set<string>>; dynamic: Set<string> } {
  const fixed = new Map<string, Set<string>>();
  const dynamic = new Set<string>();
  const add = (label: string, t: string) => {
    const n = relationName(label);
    let s = fixed.get(n);
    if (!s) fixed.set(n, (s = new Set()));
    s.add(t);
  };
  for (const s of TABLES) {
    for (const r of s.refs ?? []) add(r.label, s.t);
    if (s.pathRole) add("上位", s.t);
    for (const e of s.edges ?? []) { add(e.label, s.t); if (e.labelRole) dynamic.add(s.t); }
    if (!s.kind) { add(REL_FROM, s.t); if (s.edges?.length) add(REL_TO, s.t); }
  }
  return { fixed, dynamic };
}
const REL = relationTables();

/** 種類 → それを作る表（表のある種類はその表。対象物のように表のない種類は、指す側の表）。 */
function kindTables(kind: string): string[] {
  if (KIND_HAS_TABLE.has(kind)) return TABLES.filter((s) => s.kind === kind).map((s) => s.t);
  const out = new Set<string>();
  for (const s of TABLES) {
    for (const r of s.refs ?? []) if (r.kind === kind) out.add(s.t);
    for (const e of s.edges ?? []) if (e.to?.[0] === kind || (e.typed && Object.values(e.typed.types).includes(kind))) out.add(s.t);
  }
  return [...out];
}

/** 表を RDF にするのに要る役割（ID・名前・指す列）。 */
export function rolesNeeded(t: string): string[] {
  const s = TABLE_OF[t];
  if (!s) return [];
  const out = new Set<string>();
  const add = (r: unknown) => { if (typeof r === "string" && r) out.add(r); };
  add(s.key); add(s.pathRole);
  for (const r of s.label ?? []) add(r);
  for (const r of s.refs ?? []) { add(r.role); add(r.hint); add(r.onlyIfEmpty); add(r.fallback?.role); }
  for (const e of s.edges ?? []) {
    add(e.from?.[1]); add(e.to?.[1]); add(e.labelRole);
    if (e.typed) { add(e.typed.type); add(e.typed.item); add(e.typed.hint); }
    for (const role of Object.keys(e.skip ?? {})) add(role);
  }
  add(s.detailOf?.role);
  return [...out];
}

/** 1 つの表の読み方（SPARQL）。 */
export interface Pick {
  table: Table;
  /** 読む列（属性名、大文字小文字そのまま）。null は全部。 */
  fields: Set<string> | null;
  /** なぜ読むか。 */
  why: string[];
}

/**
 * 読む表と列。columnsOf: 表の列（分かっていれば。属性: の名前と合わせる）。
 * OBJECTID・パスで指す表があれば、引くための表（地域・分類）も足す。
 */
export function picks(a: Analysis, tables: Table[], columnsOf: (t: Table) => string[]): Pick[] {
  const usable = tables.filter((t) => TABLE_OF[t.kind]);
  const why = new Map<Table, string[]>();
  const mark = (t: Table, w: string) => { const l = why.get(t) ?? []; if (!l.includes(w)) l.push(w); why.set(t, l); };
  const byBase = (base: string) => usable.filter((t) => t.kind === base);
  if (a.everything) for (const t of usable) mark(t, a.why);
  else {
    for (const k of a.names.kinds) for (const b of kindTables(k)) for (const t of byBase(b)) mark(t, `種類:${KIND_NAME_OF(k)}`);
    for (const b of a.names.rowTables) for (const t of byBase(b)) mark(t, `種類:${b}`);
    for (const r of a.names.relations) {
      // 行の 元・先 は、種類: で行の表を書いていればその表だけ
      if ((r === REL_FROM || r === REL_TO) && a.names.rowTables.size) continue;
      const fixed = REL.fixed.get(r);
      for (const b of fixed ?? REL.dynamic) for (const t of byBase(b)) mark(t, `関係:${r}`);
    }
    for (const c of a.names.attributes) for (const t of usable) if (columnsOf(t).some((n) => n.toUpperCase() === c)) mark(t, `属性:${c}`);
  }
  // OBJECTID・パスで指す先を引く表
  for (const t of [...why.keys()]) {
    const s = TABLE_OF[t.kind];
    for (const r of s.refs ?? []) {
      const by = r.by ?? r.fallback?.by;
      if (by === "oid") for (const x of usable.filter((u) => TABLE_OF[u.kind].kind === "area")) mark(x, "OBJECTID で地域を検索");
      if (by === "path" || r.fallback?.by === "path") for (const x of usable.filter((u) => TABLE_OF[u.kind].pathRole)) mark(x, "パスで分類を検索");
    }
  }
  return usable.filter((t) => why.has(t)).map((t) => {
    if (a.everything) return { table: t, fields: null, why: why.get(t)! };
    const fields = new Set<string>();
    for (const role of rolesNeeded(t.kind)) { const f = t.roles[role]; if (f) fields.add(f); }
    for (const c of columnsOf(t)) if (a.names.attributes.has(c.toUpperCase())) fields.add(c);
    return { table: t, fields, why: why.get(t)! };
  });
}
const KIND_NAME_OF = (k: string) => [...KIND_OF_NAME].find(([, v]) => v === k)?.[0] ?? k;
