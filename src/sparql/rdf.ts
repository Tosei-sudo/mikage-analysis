// 読んだ表を RDF（N-Triples）にする。決まりはネットワーク図（core/data.ts の ingest・refLinks・edgeLinks）と同じ:
// 1 行 = 1 つの記録の IRI（種類:・rdfs:label・属性:列名）、ID の列 = 関係:線の名前、紐付け・履歴・詳細の表の行 = 行: の IRI。
import { KIND_HAS_TABLE, TABLE_OF } from "../core/schema";
import type { Column } from "../sql/engine";
import type { Table } from "../sql/esri-read";
import { SHAPE } from "../sql/text";
import {
  REL_FROM, REL_TO, RDF_TYPE, RDFS_LABEL, XSD, attributeIri, kindIri, recordIri, relationIri, rowIri, rowKindIri,
} from "./names";

/** RDF にする 1 つの表（読んだ列と行）。 */
export interface RdfTable {
  table: Table;
  columns: Column[];
  rows: unknown[][];
  /** 日時の列（値は 'YYYY-MM-DD HH:MM:SS' の文字）。 */
  dates: Set<string>;
}

export interface Rdf {
  /** N-Triples（いくつかに分けた文字）。 */
  chunks: string[];
  triples: number;
}

const PATH_SEP = /\s*>\s*/;
const normPath = (p: string) => p.split(PATH_SEP).join(" > ");
const lastPart = (p: string) => p.split(PATH_SEP).pop() ?? p;
const parentPath = (p: string) => { const parts = p.split(PATH_SEP); return parts.length > 1 ? parts.slice(0, -1).join(" > ") : ""; };
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const DATE_TEXT = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(\.\d+)?$/;

/** N-Triples の文字の書き方。 */
export function ntString(s: string): string {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    if (ch === "\\") out += "\\\\";
    else if (ch === '"') out += '\\"';
    else if (ch === "\n") out += "\\n";
    else if (ch === "\r") out += "\\r";
    else if (ch === "\t") out += "\\t";
    else if (c < 0x20 || c === 0x7f) out += "\\u" + c.toString(16).toUpperCase().padStart(4, "0");
    else out += ch;
  }
  return out + '"';
}

/** 値 → N-Triples の目的語（書かないなら null）。数は型つき、日時は xsd:dateTime（日本時間・時差なし）。 */
export function literal(v: unknown, date: boolean): string | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return `"${v}"^^<${XSD}integer>`;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return null;
    return Number.isInteger(v) ? `"${v}"^^<${XSD}integer>` : `"${v}"^^<${XSD}double>`;
  }
  if (typeof v === "boolean") return `"${v}"^^<${XSD}boolean>`;
  const s = String(v);
  if (s.trim() === "") return null;
  if (date) {
    const m = DATE_TEXT.exec(s.trim());
    if (m) return `"${m[1]}T${m[2]}${m[3] ?? ""}"^^<${XSD}dateTime>`;
  }
  return ntString(s);
}

class Writer {
  chunks: string[] = [];
  lines: string[] = [];
  triples = 0;
  typed = new Set<string>();
  labeled = new Set<string>();
  add(s: string, p: string, o: string) {
    this.lines.push(`<${s}> <${p}> ${o} .`);
    this.triples++;
    if (this.lines.length >= 20_000) this.flush();
  }
  iri(s: string, p: string, o: string) {
    this.add(s, p, `<${o}>`);
  }
  /** 記録の IRI と 種類（同じ IRI には 1 回）。 */
  record(kind: string, key: string): string {
    const iri = recordIri(kind, key);
    if (!this.typed.has(iri)) {
      this.typed.add(iri);
      this.iri(iri, RDF_TYPE, kindIri(kind));
    }
    return iri;
  }
  flush() {
    if (this.lines.length) this.chunks.push(this.lines.join("\n") + "\n");
    this.lines = [];
  }
}

/** 1 つの表の、役割 → 列の位置。 */
function reader(t: RdfTable) {
  const at = new Map(t.columns.map((c, i) => [c.name.toLowerCase(), i]));
  const oidAt = t.columns.findIndex((c) => c.oid);
  const val = (row: unknown[], role: string | undefined): unknown => {
    if (!role) return undefined;
    const field = t.table.roles[role];
    if (!field) return undefined;
    const i = at.get(field.toLowerCase());
    return i === undefined ? undefined : row[i];
  };
  return { val, oid: (row: unknown[]) => (oidAt >= 0 ? row[oidAt] : undefined) };
}

/** 表をまたいで引く: 地域の OBJECTID → ID、分類のパス → ID。 */
function lookups(tables: RdfTable[]) {
  const areaByOid = new Map<string, string>();
  const classByPath = new Map<string, string>();
  for (const t of tables) {
    const spec = TABLE_OF[t.table.kind];
    if (!spec?.kind) continue;
    const r = reader(t);
    for (const row of t.rows) {
      if (spec.kind === "area") {
        const o = r.oid(row);
        const k = text(r.val(row, spec.key)) || (o !== undefined && o !== null ? `oid:${o}` : "");
        if (k && o !== undefined && o !== null) areaByOid.set(String(o), k);
      }
      if (spec.pathRole) {
        const p = text(r.val(row, spec.pathRole));
        const k = text(r.val(row, spec.key)) || (p ? `path:${normPath(p)}` : "");
        if (p && k) classByPath.set(normPath(p), k);
      }
    }
  }
  return { areaByOid, classByPath };
}

type Spec = NonNullable<(typeof TABLE_OF)[string]>;
type Edge = NonNullable<Spec["edges"]>[number];
type Ref = NonNullable<Spec["refs"]>[number];
type Val = (role: string | undefined) => unknown;

/** 行を 3 つ組に書く（1 行 = 1 つの記録か、行: の IRI）。 */
class RowWriter {
  readonly w = new Writer();
  private readonly areaByOid: Map<string, string>;
  private readonly classByPath: Map<string, string>;
  constructor(tables: RdfTable[]) {
    ({ areaByOid: this.areaByOid, classByPath: this.classByPath } = lookups(tables));
  }

  private classKey(path: string): string {
    const p = normPath(path);
    return this.classByPath.get(p) ?? `path:${p}`;
  }
  /** core/data.ts の targetOf と同じ（OBJECTID・パスで指すものは、分かれば ID に）。 */
  private target(kind: string, v: string, by?: string): [string, string] {
    if (by === "oid") return [kind, this.areaByOid.get(v) ?? `oid:${v}`];
    if (by === "path") return ["class", this.classKey(v)];
    return [kind, v];
  }
  /** 記録の IRI。表のない種類（対象物）は、指す側の名前を名前にする。 */
  private hinted(kind: string, key: string, hint: string): string {
    const iri = this.w.record(kind, key);
    if (hint && !KIND_HAS_TABLE.has(kind) && !this.w.labeled.has(iri)) {
      this.w.labeled.add(iri);
      this.w.add(iri, RDFS_LABEL, literal(hint, false)!);
    }
    return iri;
  }

  /** 記録の行（ID がなければ null）。 */
  private record(spec: Spec, kind: string, val: Val, oid: unknown): string | null {
    const path = spec.pathRole ? text(val(spec.pathRole)) : "";
    let key = text(val(spec.key));
    if (!key && path) key = `path:${normPath(path)}`;
    if (!key && spec.oidKey && oid !== undefined && oid !== null) key = `oid:${oid}`;
    if (!key) return null;
    const subject = this.w.record(kind, key);
    let label = path ? lastPart(path) : "";
    for (const role of spec.label ?? []) { if (label) break; label = text(val(role)); }
    if (label) this.w.add(subject, RDFS_LABEL, literal(label, false)!);
    const parent = path ? parentPath(normPath(path)) : "";
    if (parent) this.w.iri(subject, relationIri("上位"), this.w.record("class", this.classKey(parent)));
    for (const ref of spec.refs ?? []) this.ref(subject, ref, val);
    return subject;
  }

  /** ID の列 = 関係:線の名前。 */
  private ref(subject: string, ref: Ref, val: Val): void {
    if (ref.onlyIfEmpty && text(val(ref.onlyIfEmpty))) return;
    let raw = val(ref.role);
    let by = ref.by;
    if (text(raw) === "" && ref.fallback) { raw = val(ref.fallback.role); by = ref.fallback.by; }
    const vals = ref.list ? text(raw).split(/[,、;\s]+/).filter(Boolean) : [text(raw)].filter(Boolean);
    const hint = ref.hint ? text(val(ref.hint)) : "";
    for (const v of vals) {
      const [kind, key] = this.target(ref.kind, v, by);
      this.w.iri(subject, relationIri(ref.label), this.hinted(kind, key, hint));
    }
  }

  /** 紐付け・履歴・詳細の表の行 = 行: の IRI（OBJECTID がなければ null）。 */
  private plain(spec: Spec, t: RdfTable, val: Val, oid: unknown): string | null {
    if (oid === undefined || oid === null) return null;
    const subject = rowIri(t.table.name, oid);
    this.w.iri(subject, RDF_TYPE, rowKindIri(t.table.kind));
    const parent = spec.detailOf ? text(val(spec.detailOf.role)) : "";
    if (parent) this.w.iri(subject, relationIri(REL_FROM), this.w.record(spec.detailOf!.kind, parent));
    return subject;
  }

  /** 紐付けの先（なければ null）。 */
  private edgeEnd(e: Edge, val: Val): string | null {
    if (e.typed) {
      const kind = e.typed.types[text(val(e.typed.type))];
      const item = text(val(e.typed.item));
      return kind && item ? this.hinted(kind, item, e.typed.hint ? text(val(e.typed.hint)) : "") : null;
    }
    const k = text(val(e.to![1]));
    return k ? this.w.record(e.to![0], k) : null;
  }

  /** 紐付け: 元 → 先（関係の名前は行の値か、決まった名前）。紐付けの行からも 元・先 をたどれる。 */
  private edges(spec: Spec, subject: string, val: Val): void {
    const { w } = this;
    let fromDone = Boolean(spec.detailOf);
    for (const e of spec.edges ?? []) {
      const fromKey = text(val(e.from[1]));
      if (!fromKey) continue;
      if (e.skip && Object.entries(e.skip as Record<string, string[]>).some(([role, vals]) => vals.includes(text(val(role))))) continue;
      const to = this.edgeEnd(e, val);
      if (!to) continue;
      const from = w.record(e.from[0], fromKey);
      const lab = e.labelRole ? text(val(e.labelRole)) : "";
      const rel = relationIri(lab ? `${e.prefix || ""}${lab}` : e.label);
      w.iri(from, rel, to);
      if (spec.kind) continue;
      if (!fromDone) { w.iri(subject, relationIri(REL_FROM), from); fromDone = true; }
      w.iri(subject, relationIri(REL_TO), to);
      w.iri(subject, rel, to);
    }
  }

  table(t: RdfTable, spec: Spec): void {
    const r = reader(t);
    const attrs = t.columns.map((c, i) => [i, attributeIri(c.name), t.dates.has(c.name)] as const).filter(([i]) => t.columns[i].name.toUpperCase() !== SHAPE);
    for (const row of t.rows) {
      const val: Val = (role) => r.val(row, role);
      const subject = spec.kind ? this.record(spec, spec.kind, val, r.oid(row)) : this.plain(spec, t, val, r.oid(row));
      if (subject === null) continue;
      this.edges(spec, subject, val);
      for (const [i, p, date] of attrs) {
        const o = literal(row[i], date);
        if (o !== null) this.w.add(subject, p, o);
      }
    }
  }
}

/** 読んだ表を N-Triples に。 */
export function toRdf(tables: RdfTable[]): Rdf {
  const rows = new RowWriter(tables);
  for (const t of tables) {
    const spec = TABLE_OF[t.table.kind];
    if (spec) rows.table(t, spec);
  }
  rows.w.flush();
  return { chunks: rows.w.chunks, triples: rows.w.triples };
}

/** 内容の印（FNV-1a）。同じデータなら SPARQL のワーカーに入れ直さない。 */
export function fingerprint(chunks: string[]): string {
  let h = 0x811c9dc5;
  let n = 0;
  for (const c of chunks) {
    n += c.length;
    for (let i = 0; i < c.length; i++) {
      h ^= c.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
  }
  return `${n}:${h.toString(16)}`;
}
