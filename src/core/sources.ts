// 設定ファイルの項目から、表の読み先（URL・属性名・where）を集める（画面を使わない。core/config.ts が使う）。
import { SC, type TableSpec } from "./schema";
import { isName, isObj } from "./util";
import { wordsOf, type Words } from "./classification";
import { linksOf, type Link } from "./name-links";

/** 設定ファイルの読めないところ・気を付けるところ。 */
export interface Problem { text: string; level: "warn" | "bad" }
/** レイヤーの情報の属性。 */
export interface LayerField { name: string; type: string; alias?: string }
/** レイヤーの情報（読む項目だけ）。 */
export interface LayerInfo {
  name?: string; fields: LayerField[]; objectIdField?: string; maxRecordCount?: number;
  advancedQueryCapabilities?: { supportsPagination?: boolean };
  [name: string]: unknown;
}
/** 表の読み先。info からあとは、レイヤーの情報を読んでから入る（core/esri.ts の layerInfo）。 */
export interface Source {
  spec: TableSpec;
  url: string;
  /** 設定ファイルのどこか（例 observationStores[0].url）。 */
  at: string;
  label: string;
  /** 役割 → 属性名。 */
  fields: Record<string, string>;
  where: string | null;
  words?: Words;
  info: LayerInfo | null;
  byLower: Map<string, LayerField>;
  oidField: string;
  /** レイヤーの情報を読めなかった理由。 */
  error: string | null;
  /** 線に使うのに、レイヤーにない役割。 */
  missing: string[];
  paging?: boolean;
  pageSize?: number;
  /** 表の行をすべて読んだ（基礎情報）。 */
  full?: boolean;
  /** 同じ URL を指す、設定ファイルのほかの場所（2 つの台帳が同じチームの表を使うときなど。台帳ごとに読む request/read.ts が使う）。 */
  twins?: Source[];
}
/** 設定ファイルの項目の値と、その値を持つオブジェクト。 */
interface Found { v: unknown; holder?: unknown; at: string }

export const LAYER_URL = /\/(FeatureServer|MapServer)\/\d+\/?$/i;
/** 1 件ごとの機密区分を、設定ファイルに列を書いたときだけ読む表。 */
const GIVEN_LEVELS = new Set(["TBL_IMAGE_CATALOG", "TBL_SATELLITE"]);
export const warnP = (t: string): Problem => ({ text: t, level: "warn" });
export const badP = (t: string): Problem => ({ text: t, level: "bad" });

/** 設定ファイルの項目 path（"a[].b.c"）の値と、その値を持つオブジェクト（と場所の名前）。 */
export function valuesAt(cfg: unknown, path: string): Found[] {
  let items: (Found & { parent?: unknown })[] = [{ v: cfg, parent: null, at: "" }];
  for (const seg of path.split(".")) {
    const many = seg.endsWith("[]");
    const name = many ? seg.slice(0, -2) : seg;
    const next: (Found & { parent?: unknown })[] = [];
    for (const it of items) {
      if (!isObj(it.v) || !(name in it.v)) continue;
      const at = it.at ? `${it.at}.${name}` : name;
      const v = it.v[name];
      if (many) { if (Array.isArray(v)) v.forEach((x, i) => next.push({ v: x, parent: v, holder: it.v, at: `${at}[${i}]` })); }
      else next.push({ v, holder: it.v, at });
    }
    items = next;
  }
  return items;
}
/** 役割 → 属性名（設定ファイルに書いた名前。書いていない役割は既定）。 */
function namedFields(defaults: Record<string, string>, given: Record<string, unknown> | null): Record<string, string> {
  const f = { ...defaults };
  if (given) for (const [role, name] of Object.entries(given)) {
    if (!(role in defaults)) continue;
    if (Array.isArray(name)) { const first = name.find(isName); if (first) f[role] = first; }
    else if (isName(name)) f[role] = name;
  }
  return f;
}
/** 表の読み先（URL・属性名の対応・where）。同じ URL は 1 つ（2 つ目からは、はじめのものの twins）。 */
export function sourcesOf(cfg: unknown, spec: TableSpec, problems: Problem[]): Source[] {
  const defaults = SC.tables[spec.t] || {};
  const out: Source[] = [], seen = new Map<string, Source>();
  for (const path of spec.at) {
    for (const it of valuesAt(cfg, path)) {
      let url: string | null = null, fields: Record<string, unknown> | null = null, where: string | null = null;
      if (typeof it.v === "string") {
        url = it.v;
        if (spec.fieldsAt && isObj(it.holder) && isObj(it.holder[spec.fieldsAt])) fields = it.holder[spec.fieldsAt];
      } else if (isObj(it.v) && typeof it.v.url === "string") {
        url = it.v.url;
        if (isObj(it.v.fields)) fields = it.v.fields;
        if (typeof it.v.where === "string" && it.v.where.trim()) where = it.v.where.trim();
      } else continue;
      if (!/^https?:\/\//i.test(url) || !LAYER_URL.test(url.split("?")[0])) {
        problems.push(warnP(`${it.at} は …/FeatureServer/0 のようなレイヤー・表の URL でないため、取得対象外`));
        continue;
      }
      const clean = url.split("?")[0].replace(/\/+$/, "");
      const f = namedFields(defaults, fields);
      // 画像と衛星の機密区分は、設定ファイルに列を書いたカタログだけ読む（MIKAGE の core/catalog/config.py・core/orbit/satellites.py と同じ）
      if (GIVEN_LEVELS.has(spec.t)) for (const role of ["securityLevel", "securityCategory"]) if (!isName(fields?.[role])) delete f[role];
      // 観測記録の where（プロジェクトなど）はプラグインと同じに使う。
      if (spec.fieldsAt === "fields" && isObj(it.holder) && typeof it.holder.where === "string" && it.holder.where.trim()) where = it.holder.where.trim();
      // 画像カタログの区分の言い方（外部のカタログの対比表と、値のない画像の区分）
      const words = spec.t === "TBL_IMAGE_CATALOG" && isObj(it.v) ? catalogWords(it.v, [], it.at) : undefined;
      const label = [it.v, it.holder].map((o) => (isObj(o) && typeof o.label === "string" ? o.label.trim() : "")).find(Boolean) || "";
      const source: Source = { spec, url: clean, at: it.at, label, fields: f, where, words, info: null, byLower: new Map(), oidField: "OBJECTID", error: null, missing: [] };
      const first = seen.get(clean.toLowerCase());
      if (first) (first.twins ??= []).push(source);
      else {
        seen.set(clean.toLowerCase(), source);
        out.push(source);
      }
    }
  }
  return out;
}
/** 画像カタログ（imageCatalogs の 1 つ）の機密区分の言い方。 */
export const catalogWords = (c: Record<string, any>, problems: string[], at: string): Words => {
  const column = (role: string) => (isObj(c.fields) && isName(c.fields[role]) ? c.fields[role] : "");
  return wordsOf(c.securityLevel, problems, at, column("securityLevel"), column("securityCategory"));
};
/** 設定ファイルの、名前の横の ID で指す表のつながり（読めない項目は parseConfig がもう言っている）。 */
export const nameLinks = (v: Record<string, unknown>): Link[] => linksOf(v, (cfg, spec) => sourcesOf(cfg, spec, []));
