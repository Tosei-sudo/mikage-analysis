// SPARQL の名前: 記録の IRI（例 地域:NA-000102）、種類:・関係:・属性:・行: の接頭辞。どれも urn:mikage: の下に作る（外は読まない）。
import SCHEMA from "../schema/mikage-schema.json";
import { KINDS, TABLES } from "../core/schema.js";

export const BASE = "urn:mikage:";
export const RDF = "http://www.w3.org/1999/02/22-rdf-syntax-ns#";
export const RDFS = "http://www.w3.org/2000/01/rdf-schema#";
export const XSD = "http://www.w3.org/2001/XMLSchema#";
export const RDF_TYPE = RDF + "type";
export const RDFS_LABEL = RDFS + "label";

/** 点の種類（core/schema.js の KINDS）→ SPARQL での名前（接頭辞と 種類: の名前。空白なし）。 */
export const KIND_NAME: Record<string, string> = {
  obs: "観測記録", alert: "通報", obsArea: "不可範囲", review: "記録の確認",
  request: "撮像依頼", group: "依頼グループ", shot: "撮像の範囲",
  image: "画像", ai: "AI結果", satellite: "衛星",
  event: "イベント", ref: "参考情報", org: "組織",
  area: "地域", category: "カテゴリー", areaList: "管理番号リスト", country: "国",
  thing: "対象物", class: "分類", member: "個体",
  building: "建物", opening: "開口部", sight: "見通しの対象",
};
export const KIND_OF_NAME = new Map(Object.entries(KIND_NAME).map(([k, n]) => [n, k]));
for (const k of Object.keys(KINDS)) if (!(k in KIND_NAME)) throw new Error(`KIND_NAME に ${k} なし`);

const nospace = (s: string) => s.replace(/\s+/g, "");
const titles = SCHEMA.tables as Record<string, { title: string }>;
/** 行の表（紐付け・履歴・詳細）の 種類: の名前（MIKAGE の表の名前、空白なし）。 */
export const ROW_TABLES = TABLES.filter((s: any) => !s.kind);
export const ROW_KIND_NAME: Record<string, string> = Object.fromEntries(ROW_TABLES.map((s: any) => [s.t, nospace(titles[s.t]?.title ?? s.t)]));
export const ROW_TABLE_OF_NAME = new Map(Object.entries(ROW_KIND_NAME).map(([t, n]) => [n, t]));

/** 関係の名前（線の名前から空白を除く。例 「AI 結果」→「AI結果」）。 */
export const relationName = (label: string) => nospace(label);
/** 行から、その行が属する記録へ（紐付けの元・詳細の対象）。 */
export const REL_FROM = "元";
/** 行から、紐付けの相手へ。 */
export const REL_TO = "先";

export const NS = {
  種類: BASE + "種類:",
  関係: BASE + "関係:",
  属性: BASE + "属性:",
  行: BASE + "行:",
};
/** 記録の種類ごとの名前空間。 */
export const kindNs = (kind: string) => `${BASE}${KIND_NAME[kind]}:`;

/** 接頭辞の宣言（問いの前に 1 行で足す。書いた人が同じ名前を宣言してもよい）。 */
export function prologue(): string {
  const pairs: [string, string][] = [
    ["rdf", RDF], ["rdfs", RDFS], ["xsd", XSD],
    ["種類", NS.種類], ["関係", NS.関係], ["属性", NS.属性], ["行", NS.行],
    ...Object.keys(KIND_NAME).map((k) => [KIND_NAME[k], kindNs(k)] as [string, string]),
  ];
  return pairs.map(([p, iri]) => `PREFIX ${p}: <${iri}>`).join(" ");
}
/** prologue の接頭辞（表示で IRI を縮める）。長い名前空間から試す。 */
const PREFIXES: [string, string][] = [
  ["rdf", RDF], ["rdfs", RDFS], ["xsd", XSD],
  ...Object.entries(NS),
  ...Object.keys(KIND_NAME).map((k) => [KIND_NAME[k], kindNs(k)] as [string, string]),
].sort((a, b) => b[1].length - a[1].length) as [string, string][];

/** SPARQL の PN_CHARS_BASE（接頭辞つきの名前に、そのまま書ける文字）。 */
function base(cp: number): boolean {
  return (cp >= 0x41 && cp <= 0x5a) || (cp >= 0x61 && cp <= 0x7a) || (cp >= 0xc0 && cp <= 0xd6) || (cp >= 0xd8 && cp <= 0xf6)
    || (cp >= 0xf8 && cp <= 0x2ff) || (cp >= 0x370 && cp <= 0x37d) || (cp >= 0x37f && cp <= 0x1fff) || (cp >= 0x200c && cp <= 0x200d)
    || (cp >= 0x2070 && cp <= 0x218f) || (cp >= 0x2c00 && cp <= 0x2fef) || (cp >= 0x3001 && cp <= 0xd7ff) || (cp >= 0xf900 && cp <= 0xfdcf)
    || (cp >= 0xfdf0 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0xeffff);
}
/** PN_LOCAL の途中に書ける文字。 */
function inner(cp: number): boolean {
  return base(cp) || cp === 0x5f || cp === 0x2d || (cp >= 0x30 && cp <= 0x39) || cp === 0xb7 || (cp >= 0x300 && cp <= 0x36f)
    || (cp >= 0x203f && cp <= 0x2040) || cp === 0x3a || cp === 0x2e;
}
const pct = (ch: string) => [...new TextEncoder().encode(ch)].map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0")).join("");

/**
 * IRI の最後の部分（接頭辞のあと）にそのまま書けない文字を %XX に（SPARQL の PN_LOCAL の決まり）。
 * 表示した 地域:NA-000102 を、問いにそのまま書ける。
 */
export function localName(key: string): string {
  const chars = [...String(key)];
  return chars.map((ch, i) => {
    const cp = ch.codePointAt(0)!;
    if (i === 0) return base(cp) || cp === 0x5f || cp === 0x3a || (cp >= 0x30 && cp <= 0x39) ? ch : pct(ch);
    if (i === chars.length - 1 && ch === ".") return "%2E";
    return inner(cp) ? ch : pct(ch);
  }).join("");
}
export function unLocal(local: string): string {
  try {
    return decodeURIComponent(local);
  } catch {
    return local;
  }
}

export const recordIri = (kind: string, key: string) => kindNs(kind) + localName(key);
export const rowIri = (table: string, oid: unknown) => NS.行 + localName(`${table}-${oid}`);
export const kindIri = (kind: string) => NS.種類 + localName(KIND_NAME[kind]);
export const rowKindIri = (table: string) => NS.種類 + localName(ROW_KIND_NAME[table] ?? table);
export const relationIri = (label: string) => NS.関係 + localName(relationName(label));
export const attributeIri = (column: string) => NS.属性 + localName(column);

/** 表示用: 知っている名前空間は 接頭辞:名前、ほかは <IRI>。 */
export function compact(iri: string): string {
  for (const [p, ns] of PREFIXES) if (iri.startsWith(ns) && iri.length > ns.length) return `${p}:${iri.slice(ns.length)}`;
  return `<${iri}>`;
}

/** 記録の IRI → ネットワーク図の点（種類と ID）。記録でなければ null。 */
export function recordOf(iri: string): { kind: string; key: string } | null {
  if (!iri.startsWith(BASE)) return null;
  const rest = iri.slice(BASE.length);
  const i = rest.indexOf(":");
  if (i < 0) return null;
  const kind = KIND_OF_NAME.get(rest.slice(0, i));
  if (!kind) return null;
  return { kind, key: unLocal(rest.slice(i + 1)) };
}
