import { ALL_SPECS, SC } from "./schema";
import { badP, catalogWords, nameLinks, sourcesOf, warnP, type Problem, type Source } from "./sources";
import { isObj } from "./util";
import { esri } from "./esri";
import { S } from "./data";
import { classificationOf, wordsProblems } from "./classification";
import { NameLinks } from "./name-links";
import { expandExtra, extraEntries, type ExtraEntry, type ExtraSource } from "../sql/extra";

/** signIn の 1 つ: サーバーのドメインと、サインインの仕方。 */
export interface SignInRule { method: string; portal: string; domains: string[]; label: string }
/** 読んだ設定ファイル。 */
export interface Config {
  /** 表の名前 → 読み先（設定ファイルの順）。 */
  srcs: Map<string, Source[]>;
  /** analysisTables の書いたままと、サービスを開いたあとの読む表。 */
  extraEntries: ExtraEntry[];
  extra: ExtraSource[];
  signIn: SignInRule[];
  names: NameLinks | null;
  problems: Problem[];
  /** 設定ファイルの値そのまま。 */
  raw: Record<string, any>;
}

// ---------------------------------------------------------------- 設定ファイル

export function parseConfig(v: unknown): Config {
  const problems: Problem[] = [];
  const out: Config = { srcs: new Map(), extraEntries: [], extra: [], signIn: [], names: null, problems, raw: isObj(v) ? v : {} };
  if (!isObj(v)) { problems.push(badP("設定はオブジェクトで指定")); return out; }
  for (const spec of ALL_SPECS) {
    const list = sourcesOf(v, spec, problems);
    if (list.length) out.srcs.set(spec.t, list);
  }
  out.signIn = signInRules(v.signIn, problems);
  out.names = new NameLinks(nameLinks(v), esri);
  const said: string[] = [];
  out.extraEntries = extraEntries(v.analysisTables, said);
  const levels = classificationOf(v.classification, said);
  if (Array.isArray(v.imageCatalogs)) v.imageCatalogs.forEach((c: unknown, i: number) => {
    const at = `imageCatalogs[${i}].securityLevel`;
    if (isObj(c)) said.push(...wordsProblems(levels, catalogWords(c, said, at), at));
  });
  for (const t of said) problems.push(warnP(t));
  if (!out.srcs.size && !out.extraEntries.length) problems.push(badP("設定ファイルに取得可能な表なし（observationStores・namedAreas・organizations など）"));
  return out;
}
/** analysisTables のサービス・レイヤーを開いて、読む表にする（cfg.extra。サービスの情報を 1 回ずつ聞く）。 */
export async function openExtra(cfg: Config | null, ask: Parameters<typeof expandExtra>[1]): Promise<void> {
  if (!cfg || !cfg.extraEntries.length) return;
  const known = new Set([...cfg.srcs.values()].flat().map((s) => s.url.toLowerCase()));
  const said: string[] = [];
  cfg.extra = await expandExtra(cfg.extraEntries, ask, known, said);
  for (const t of said) cfg.problems.push(warnP(t));
}
/** 設定ファイルが読むサーバーの URL（MIKAGE の表と analysisTables。サインインの先）。 */
export const configUrls = (cfg: Config): string[] => [...[...cfg.srcs.values()].flat().map((s) => s.url), ...cfg.extraEntries.map((e) => e.url)];
/** signIn（core/sign_in.py の sign_in_rules_of）: サーバーのドメインごとのサインインの仕方。 */
export function signInRules(v: unknown, problems: Problem[]): SignInRule[] {
  if (v === undefined || v === null) return [];
  if (isObj(v)) v = [v];
  if (!Array.isArray(v)) { problems.push(warnP("signIn は配列で指定（無視）")); return []; }
  const out: SignInRule[] = [], seen = new Set<string>();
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
export function signInRuleFor(url: string): SignInRule | null {
  let host = "";
  try { host = new URL(url).hostname.toLowerCase(); } catch (e) { return null; }
  let best: SignInRule | null = null, at = 0;
  for (const r of (S.cfg && S.cfg.signIn) || []) for (const d of r.domains) {
    const p = d.startsWith("*.") ? (host.endsWith(d.slice(1)) && host !== d.slice(2) ? d.length : 0) : (host === d ? 10000 : 0);
    if (p > at) { best = r; at = p; }
  }
  return best;
}

