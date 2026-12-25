// 名前の横の ID（2026-12-25 tsudo「ミカゲで管理するデータは全て識別符号があるべき」「名前ではなく ID で」。MIKAGE の
// mikage/core/name_links.py・config_links.py と同じ決まり）: 撮像依頼のチーム（REQUEST_GROUP）のように、ほかの表の行を名前で
// 書いてある列には、横にその行の ID の列（TEAM_ID）がある。どの行かは ID で決まり、名前の列は書いたときの名前のまま（履歴など）
// のことがあるので、このページのどの読み込みも、query の答えの名前を ID の行のいまの名前にしてから渡す（core/esri.js の esri()）。
// あとは今まで通り名前で数え・つなぎ・絞れる。
//
// - ID のない行（ID ができる前に書いた行）・ID の行がもうないときは、書いてある名前のまま。ID の列のまだない表は名前だけで見る
// - many: 名前の並び（チームの結合ルール）。ID も同じ順の並び。数が合わなければ（ArcGIS Pro で名前だけ直した）書いてある名前のまま
// - typed: ArcGIS Pro だけで直す表（通報の条件）。いまある名前が書いてあれば、それが ID より先
// - 1 つの ID が何行かの表（モードごとに行を分けた衛星）では、書いてある名前がその中の行の名前ならそのまま。ほかははじめの行の名前
// - サーバーの行の名前は、このページの見る名前と違うことがある。SQL の条件・結合キーには、その名前の ID も入れて送る（sql/plan.ts）
import { type Client, LayerInfo, queryAll } from "../sql/esri-read";
import { zonedQuery } from "./time-zone";

/** 指される表: レイヤーと、ID の列、名前の列（年間撮像上限はセンサーとモードの 2 つ）。 */
export interface Directory {
  url: string;
  id: string;
  names: string[];
}

/** 表 url の、ほかの表の行を指す列: ID の列と、その横の名前の列（指される表の名前の列の順）。 */
export interface Link {
  url: string;
  id: string;
  names: string[];
  to: Directory;
  many?: boolean;
  typed?: boolean;
}

/** 名前の列が、読むと何になるか: 横の ID の列と、ID ごとのいまの名前。 */
export interface Shown {
  id: string;
  names: ReadonlyMap<string, string>;
}

/** 指される表の行: ID → いまの名前（何行かあればはじめの行の）と、名前（keyOf）→ ID（同じ名前の行ははじめの行の）。 */
interface Names {
  names: ReadonlyMap<string, readonly string[]>;
  ids: ReadonlyMap<string, string>;
}
type Ask = (url: string, params: Record<string, string>) => Promise<any>;

/** 指される表を読み直すまで・読めなかったあと聞き直すまでの時間。 */
const KEEP_MS = 60_000;
const WAIT_MS = 30_000;
/** 名前の代わり: どの行でも（どのジオフェンスでも、の通報の条件）。 */
const ANY = "*";

const layerKey = (url: string): string => url.split("?")[0].replace(/\/+$/, "").toLowerCase();
const textOf = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const idOf = (v: unknown): string => textOf(v).toUpperCase();
const keyOf = (names: readonly unknown[]): string => names.map((n) => textOf(n).toLowerCase()).join("\n");

/** 名前の並び「第1規則, 第2規則」の名前（1 つずつ）。 */
function namesIn(v: unknown): string[] {
  const out = new Map<string, string>();
  for (const name of textOf(v).split(/[,、，\n]+/).map((x) => x.trim())) if (name && !out.has(name.toLowerCase())) out.set(name.toLowerCase(), name);
  return [...out.values()];
}

// ---- 設定ファイルのどの表が、どの表を指すか -----------------------------------------------------------

/** 設定ファイル cfg の項目 at にある表の URL と属性名（core/sources.js の sourcesOf）。 */
export type Find = (cfg: unknown, spec: { t: string; at: string[]; fieldsAt?: string }) => { url: string; fields: Record<string, string> }[];

/** 撮像依頼の台帳（requestStores の 1 つ）の中で、チームを指す表: [表, 項目, 属性名の項目, ID と名前の役割]。 */
const TEAM_IN_STORE: [string, string, string, [string, string][]][] = [
  ["TBL_REQUEST_GROUP", "groups", "groupFields", [["parentId", "parent"]]],
  ["TBL_IMAGING_REQUEST", "url", "fields", [["groupId", "group"]]],
  ["TBL_REQUEST_HISTORY", "history", "historyFields", [["groupId", "group"]]],
  ["TBL_REQUEST_SHOT", "shots", "shotFields", [["teamId", "team"]]],
  ["TBL_REQUEST_APPROVAL", "approvals", "approvalFields", [["groupId", "group"]]],
  ["TBL_QUOTA_SHARE", "quotaShares", "quotaShareFields", [["teamId", "team"]]],
  ["TBL_QUOTA_SHARE_LOG", "quotaShareLog", "quotaShareLogFields", [["fromTeamId", "fromTeam"], ["toTeamId", "toTeam"]]],
];
/** ほかの設定の表のチーム（チームの表のある、はじめの台帳のチーム）。 */
const TEAM_ELSEWHERE: [string, string[], [string, string]][] = [
  ["TBL_NAMED_AREA", ["namedAreas", "alertReports.namedAreas"], ["ownerGroupId", "ownerGroup"]],
  ["TBL_NAMED_AREA_LIST", ["namedAreas.lists"], ["teamId", "team"]],
  ["TBL_USERS", ["users"], ["teamId", "team"]],
];

/** 設定ファイルの表のつながり（MIKAGE の config_links.links_of と同じ）。 */
export function linksOf(cfg: Record<string, unknown>, find: Find): Link[] {
  const out: Link[] = [];
  const directory = (from: unknown, t: string, at: string, names: string[], fieldsAt?: string, id = "id"): Directory | null => {
    const src = find(from, { t, at: [at], fieldsAt })[0];
    return src && src.fields[id] && names.every((n) => src.fields[n]) ? { url: src.url, id: src.fields[id], names: names.map((n) => src.fields[n]) } : null;
  };
  const link = (to: Directory | null, from: unknown, spec: { t: string; at: string[]; fieldsAt?: string }, id: string, names: string[], more: Partial<Link> = {}) => {
    if (to) for (const { url, fields: f } of find(from, spec)) if (f[id] && names.every((n) => f[n])) out.push({ url, id: f[id], names: names.map((n) => f[n]), to, ...more });
  };
  const rules = directory(cfg, "TBL_IMAGE_JOIN_RULE", "imageJoinRules", ["name"]);
  let shared: Directory | null = null;
  for (const store of Array.isArray(cfg.requestStores) ? cfg.requestStores : []) {
    const one = { requestStores: [store] };
    const at = (name: string) => `requestStores[].${name}`;
    const teams = directory(one, "TBL_REQUEST_GROUP", at("groups"), ["name"], "groupFields");
    shared ??= teams;
    for (const [t, name, fieldsAt, roles] of TEAM_IN_STORE) for (const [id, role] of roles) link(teams, one, { t, at: [at(name)], fieldsAt }, id, [role]);
    link(rules, one, { t: "TBL_REQUEST_GROUP", at: [at("groups")], fieldsAt: "groupFields" }, "joinRuleIds", ["joinRules"], { many: true });
    const quotas = directory(one, "TBL_IMAGING_QUOTA", at("quotas"), ["sensor", "mode"], "quotaFields");
    for (const [t, name] of [["TBL_QUOTA_SHARE", "quotaShares"], ["TBL_QUOTA_SHARE_LOG", "quotaShareLog"]]) link(quotas, one, { t, at: [at(name)], fieldsAt: `${name.replace(/s$/, "")}Fields` }, "quotaId", ["sensor", "mode"]);
  }
  for (const [t, at, [id, role]] of TEAM_ELSEWHERE) link(shared, cfg, { t, at }, id, [role]);
  link(directory(cfg, "TBL_ALERT_GEOFENCE", "alertReports.geofences", ["name"]), cfg, { t: "TBL_ALERT_RULE", at: ["alertReports.rules"] }, "areaId", ["area"], { typed: true });
  // 衛星の別名・障害情報の衛星: 衛星 ID の属性（satId）を書いたはじめの衛星カタログ、なければはじめのカタログの
  const catalogs = (Array.isArray(cfg.satelliteCatalogs) ? cfg.satelliteCatalogs : []).filter((c) => c?.fields?.name);
  const catalog = catalogs.find((c) => c.fields.satId) ?? catalogs[0];
  const satellites = catalog ? directory({ satelliteCatalogs: [catalog] }, "TBL_SATELLITE", "satelliteCatalogs[]", ["name"], undefined, "satId") : null;
  link(satellites, cfg, { t: "TBL_SATELLITE_ALIAS", at: ["satelliteAliases", "satelliteAliases[]"] }, "satId", ["satellite"]);
  link(satellites, cfg, { t: "TBL_SATELLITE_OUTAGE", at: ["satelliteOutages"] }, "satId", ["satellite"]);
  return out;
}

// ---- 読み込み -----------------------------------------------------------------------------------------

/** 行を返さない・サーバーがまとめた値を返す query（名前を入れる行がない）。 */
const NO_ROWS = ["returnCountOnly", "returnIdsOnly", "returnExtentOnly", "returnDistinctValues"];
const NO_ROW_TEXT = ["outStatistics", "groupByFieldsForStatistics"];

/** 読んだ名前を、横の ID の行のいまの名前に。ask: サーバーへの道（core/esri.js の esri()）。設定ファイルを開くごとに 1 つ。 */
export class NameLinks {
  private readonly at = new Map<string, Link[]>();
  private readonly columns = new Map<string, Set<string>>();
  private readonly kept = new Map<string, { names: Names | null; read: number; failed: number; asking: Promise<void> | null }>();

  constructor(links: Link[], private readonly ask: Ask, private readonly now: () => number = () => performance.now()) {
    for (const x of links) this.at.set(layerKey(x.url), [...(this.at.get(layerKey(x.url)) ?? []), x]);
  }

  /** レイヤーの情報の答えから、列を覚える（ID の列がもうあるか）。 */
  learn(url: string, info: unknown): void {
    const fields = (info as { fields?: unknown } | null)?.fields;
    if (this.at.has(layerKey(url)) && Array.isArray(fields)) this.columns.set(layerKey(url), new Set(fields.map((f) => String(f?.name ?? ""))));
  }

  private async columnsOf(url: string): Promise<Set<string>> {
    if (!this.columns.has(layerKey(url))) this.learn(url, await this.ask(url, {}));
    return this.columns.get(layerKey(url)) ?? new Set();
  }

  /** query の問いに、読む名前の横の ID を足す。答えに名前を入れる（put）つながりも。 */
  async asked<P extends Record<string, unknown>>(url: string, params: P): Promise<[P, Link[]]> {
    const layer = zonedQuery(url);
    const links = layer ? this.at.get(layerKey(layer)) : undefined;
    if (!links || NO_ROWS.some((k) => String(params[k] ?? "").toLowerCase() === "true") || NO_ROW_TEXT.some((k) => params[k])) return [params, []];
    const wanted = String(params.outFields ?? "").split(",").map((n) => n.trim()).filter(Boolean);
    const upper = new Set(wanted.map((n) => n.toUpperCase()));
    const read = links.filter((x) => upper.has("*") || x.names.some((n) => upper.has(n.toUpperCase())));
    if (!read.length) return [params, []];
    let columns: Set<string>;
    try {
      columns = await this.columnsOf(layer!);
    } catch {
      return [params, []]; // レイヤーが読めない: 理由は問いそのものの答えで
    }
    const named = read.filter((x) => columns.has(x.id));
    const more = upper.has("*") ? [] : named.map((x) => x.id).filter((n) => !upper.has(n.toUpperCase()));
    return [more.length ? { ...params, outFields: [...wanted, ...new Set(more)].join(",") } : params, named];
  }

  /** query の答えの行の名前を、ID の行のいまの名前に（その場で）。 */
  async put(answer: unknown, named: Link[]): Promise<void> {
    if (!named.length) return;
    const features = (answer as { features?: unknown } | null)?.features;
    const rows = (Array.isArray(features) ? features : []).map((f) => f?.attributes as Record<string, unknown> | undefined).filter((a) => a && typeof a === "object") as Record<string, unknown>[];
    for (const link of named) {
      const pointing = rows.filter((a) => idOf(a[link.id]));
      const names = pointing.length ? await this.namesOf(link.to) : null;
      if (!names?.names.size) continue;
      for (const a of pointing) {
        const now = nameNow(a, link, names);
        if (now) link.names.forEach((column, i) => { if (column in a) a[column] = now[i] || null; });
      }
    }
  }

  /**
   * 表 url の、名前の列（小文字）が読むと何になるか。サーバーの行の名前とは違うことがある。前もって分からないもの（名前の並び・
   * 指される表が読めない）は null。
   */
  async shown(url: string, columns: Iterable<string>): Promise<Map<string, Shown | null>> {
    const out = new Map<string, Shown | null>();
    const have = new Set(columns);
    for (const link of this.at.get(layerKey(url)) ?? []) {
      if (!have.has(link.id)) continue;
      const names = link.many ? null : await this.namesOf(link.to);
      link.names.forEach((column, i) => out.set(column.toLowerCase(), names && { id: link.id, names: new Map([...names.names].map(([id, all]) => [id, all[i]])) }));
    }
    return out;
  }

  /** 指される表の、ID ごとの名前（KEEP_MS は読み直さない）。まだ一度も読めていなければ null、ID の列がまだなければ空。 */
  private async namesOf(to: Directory): Promise<Names | null> {
    const key = [layerKey(to.url), to.id, ...to.names].join("\n");
    const had = this.kept.get(key) ?? { names: null, read: -Infinity, failed: -Infinity, asking: null };
    this.kept.set(key, had);
    if (this.now() - had.read < KEEP_MS || this.now() - had.failed < WAIT_MS) return had.names;
    had.asking ??= this.readNames(to).then((names) => { [had.names, had.read] = [names, this.now()]; }, () => { had.failed = this.now(); })
      .finally(() => { had.asking = null; });
    await had.asking;
    return had.names;
  }

  private async readNames(to: Directory): Promise<Names> {
    const info = new LayerInfo(await this.ask(to.url, {}));
    if ([to.id, ...to.names].some((n) => !info.fieldTypes.has(n))) return { names: new Map(), ids: new Map() };
    const client: Client = { layer: async () => info, ask: this.ask, tokenOf: () => "" };
    const rows = await queryAll(client, to.url, "1=1", { outFields: [info.objectIdField, to.id, ...to.names].join(",") });
    const names = new Map<string, string[]>();
    const ids = new Map<string, string>();
    for (const { attributes: a = {} } of rows) {
      const id = idOf(a[to.id]);
      if (!id) continue;
      const own = to.names.map((n) => textOf(a[n]));
      if (!names.has(id)) names.set(id, own);
      if (!ids.has(keyOf(own))) ids.set(keyOf(own), id);
    }
    return { names, ids };
  }
}

/** ID のある行の、いまの名前（null: 書いてあるまま）。 */
function nameNow(a: Record<string, unknown>, link: Link, { names, ids: known }: Names): readonly string[] | null {
  if (link.many) {
    const [said, ids] = [namesIn(a[link.names[0]]), textOf(a[link.id]).split(",").map(idOf)];
    return said.length === ids.length ? [said.map((n, i) => names.get(ids[i])?.[0] ?? n).join(", ")] : null;
  }
  const said = link.names.map((n) => textOf(a[n]));
  if (link.typed && (!said.some(Boolean) || (said.length === 1 && said[0] === ANY) || known.has(keyOf(said)))) return null;
  const id = idOf(a[link.id]);
  const now = names.get(id);
  return !now || (keyOf(said) !== keyOf(now) && known.get(keyOf(said)) === id) ? null : now;
}
