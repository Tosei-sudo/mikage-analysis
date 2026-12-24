// @ts-nocheck — data_network.html（QGIS_SKYWATCH）から移したコード。型は付けていない
import { ALL_SPECS, SC } from "./schema.js";
import { $, isName, isObj, text } from "./util.js";
import { signIn } from "./esri.js";
import { S } from "./data.js";
import { classificationOf, wordsOf, wordsProblems } from "./classification";
import { expandExtra, extraEntries } from "../sql/extra";

// ---------------------------------------------------------------- 設定ファイル

export const LAYER_URL = /\/(FeatureServer|MapServer)\/\d+\/?$/i;
/** 1 件ごとの機密区分を、設定ファイルに列を書いたときだけ読む表。 */
const GIVEN_LEVELS = new Set(["TBL_IMAGE_CATALOG", "TBL_SATELLITE"]);
export const warnP = (t) => ({ text: t, level: "warn" });
export const badP = (t) => ({ text: t, level: "bad" });

/** 設定ファイルの項目 path（"a[].b.c"）の値と、その値を持つオブジェクト（と場所の名前）。 */
export function valuesAt(cfg, path) {
  let items = [{ v: cfg, parent: null, at: "" }];
  for (const seg of path.split(".")) {
    const many = seg.endsWith("[]");
    const name = many ? seg.slice(0, -2) : seg;
    const next = [];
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
/** 表の読み先（URL・属性名の対応・where）。同じ URL は 1 つ。 */
export function sourcesOf(cfg, spec, problems) {
  const defaults = SC.tables[spec.t] || {};
  const out = [], seen = new Set();
  for (const path of spec.at) {
    for (const it of valuesAt(cfg, path)) {
      let url = null, fields = null, where = null;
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
      if (seen.has(clean.toLowerCase())) continue;
      seen.add(clean.toLowerCase());
      const f = { ...defaults };
      if (fields) for (const [role, name] of Object.entries(fields)) {
        if (!(role in defaults)) continue;
        if (Array.isArray(name)) { const first = name.find(isName); if (first) f[role] = first; }
        else if (isName(name)) f[role] = name;
      }
      // 画像と衛星の機密区分は、設定ファイルに列を書いたカタログだけ読む（MIKAGE の core/catalog/config.py・core/orbit/satellites.py と同じ）
      if (GIVEN_LEVELS.has(spec.t)) for (const role of ["securityLevel", "securityCategory"]) if (!isName(fields?.[role])) delete f[role];
      // 観測記録の where（プロジェクトなど）はプラグインと同じに使う。
      if (spec.fieldsAt === "fields" && isObj(it.holder) && typeof it.holder.where === "string" && it.holder.where.trim()) where = it.holder.where.trim();
      // 画像カタログの区分の言い方（外部のカタログの対比表と、値のない画像の区分）
      const words = spec.t === "TBL_IMAGE_CATALOG" && isObj(it.v) ? catalogWords(it.v, [], it.at) : undefined;
      const label = [it.v, it.holder].map((o) => (isObj(o) && typeof o.label === "string" ? o.label.trim() : "")).find(Boolean) || "";
      out.push({ spec, url: clean, at: it.at, label, fields: f, where, words, info: null, byLower: new Map(), oidField: "OBJECTID", error: null, missing: [] });
    }
  }
  return out;
}
/** 画像カタログ（imageCatalogs の 1 つ）の機密区分の言い方。 */
const catalogWords = (c, problems, at) => {
  const column = (role) => (isObj(c.fields) && isName(c.fields[role]) ? c.fields[role] : "");
  return wordsOf(c.securityLevel, problems, at, column("securityLevel"), column("securityCategory"));
};
export function parseConfig(v) {
  const problems = [];
  const out = { srcs: new Map(), extraEntries: [], extra: [], signIn: [], problems, raw: isObj(v) ? v : {} };
  if (!isObj(v)) { problems.push(badP("設定はオブジェクトで指定")); return out; }
  for (const spec of ALL_SPECS) {
    const list = sourcesOf(v, spec, problems);
    if (list.length) out.srcs.set(spec.t, list);
  }
  out.signIn = signInRules(v.signIn, problems);
  const said = [];
  out.extraEntries = extraEntries(v.analysisTables, said);
  const levels = classificationOf(v.classification, said);
  if (Array.isArray(v.imageCatalogs)) v.imageCatalogs.forEach((c, i) => {
    const at = `imageCatalogs[${i}].securityLevel`;
    if (isObj(c)) said.push(...wordsProblems(levels, catalogWords(c, said, at), at));
  });
  for (const t of said) problems.push(warnP(t));
  if (!out.srcs.size && !out.extraEntries.length) problems.push(badP("設定ファイルに取得可能な表なし（observationStores・namedAreas・organizations など）"));
  return out;
}
/** analysisTables のサービス・レイヤーを開いて、読む表にする（cfg.extra。サービスの情報を 1 回ずつ聞く）。 */
export async function openExtra(cfg, ask) {
  if (!cfg || !cfg.extraEntries.length) return;
  const known = new Set([...cfg.srcs.values()].flat().map((s) => s.url.toLowerCase()));
  const said = [];
  cfg.extra = await expandExtra(cfg.extraEntries, ask, known, said);
  for (const t of said) cfg.problems.push(warnP(t));
}
/** 設定ファイルが読むサーバーの URL（MIKAGE の表と analysisTables。サインインの先）。 */
export const configUrls = (cfg) => [...[...cfg.srcs.values()].flat().map((s) => s.url), ...cfg.extraEntries.map((e) => e.url)];
/** signIn（core/sign_in.py の sign_in_rules_of）: サーバーのドメインごとのサインインの仕方。 */
export function signInRules(v, problems) {
  if (v === undefined || v === null) return [];
  if (isObj(v)) v = [v];
  if (!Array.isArray(v)) { problems.push(warnP("signIn は配列で指定（無視）")); return []; }
  const out = [], seen = new Set();
  v.forEach((e, i) => {
    if (!isObj(e) || !SC.signInMethods.some(([k]) => k === e.method)) return problems.push(warnP(`signIn[${i}] の method は ${SC.signInMethods.map(([k]) => k).join("・")} で指定（無視）`));
    let portal = typeof e.portal === "string" ? e.portal.trim().replace(/\/+$/, "") : "";
    if (!/^https?:\/\/[^/]+/i.test(portal)) portal = "";
    if (e.method !== "none" && !portal) return problems.push(warnP(`signIn[${i}] の portal（ポータルの URL）なし（無視）`));
    const domains = (Array.isArray(e.domains) ? e.domains : []).filter((d) => typeof d === "string" && d.trim()).map((d) => d.trim().toLowerCase());
    if (portal) { const host = new URL(portal).hostname.toLowerCase(); if (!domains.includes(host)) domains.push(host); }
    const kept = domains.filter((d) => !seen.has(d));
    kept.forEach((d) => seen.add(d));
    if (kept.length) out.push({ method: e.method, portal, domains: kept, label: typeof e.label === "string" && e.label.trim() ? e.label.trim() : domains[0] });
  });
  return out;
}
export function signInRuleFor(url) {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return null; }
  let best = null, at = 0;
  for (const r of (S.cfg && S.cfg.signIn) || []) for (const d of r.domains) {
    const p = d.startsWith("*.") ? (host.endsWith(d.slice(1)) && host !== d.slice(2) ? d.length : 0) : (host === d ? 10000 : 0);
    if (p > at) { best = r; at = p; }
  }
  return best;
}

