// MIKAGE の基礎情報（分類体系・分類の既知の個体・組織台帳と組織の紐付け・衛星カタログ・衛星名の対応表・衛星の障害情報・
// 地名と共有の関心地域・地域のカテゴリー・国・管理番号リスト・チーム・利用者・イベントと紐付け）を読む。MIKAGE の条件の
// パネル（分類のツリー・衛星・地域・チーム・人・イベント）の木と「組織」「リスト」に使う。表は設定ファイルにあるものだけ（なければ null: 木はデータの値だけで作る）。
// ArcGIS へは query だけ（SQL の画面と同じ読み方。5 分は覚えたものを使う）。
// 読んだものはダッシュボードをまたいで使うので、表示の上限（core/limit.ts）によらずすべて読み（read…）、使う所（下の taxonomy などの
// computed）で、開いているダッシュボードの上限を超えるものを除く。
import { computed, effect, signal } from "@preact/signals-react";
import { S } from "../core/data.js";
import { SC } from "../core/schema.js";
import { levelOfValue, sayerOf } from "../core/classification";
import { type Limit, limit, nameOver, overText } from "../core/limit";
import * as sql from "../ui/sql/state";
import { msOfText } from "../core/zone";
import { quoteName } from "../sql/text";
import { setNamedShapes } from "../sql/geo";
import { setSatNames } from "../sql/keys";
import { tokens } from "../core/esri.js";
import { ClassNames, type NamedLevels, setClassNames } from "../obs/title";
import type { TreeMode } from "./model";
import { specsOf } from "./obs";
import {
  type Area, type AreaBook, type AreaCategory, type AreaList, type EventBook, type EventLink, type EventRow, type Team, type TeamBook, type UserRow, areaKey, visibleLists,
} from "./places";
import {
  type OrgBook, type OrgLink, type Org, type SatOutage, type SatRow, type SatelliteMaster, type TaxClass, type TaxMember, type TaxonomyMaster,
  pathOf, satIndex, satKindsOf, splitList, taxClassOf,
} from "./trees";

export type MasterKind = TreeMode;

export interface MasterInfo {
  state: "idle" | "running" | "done" | "error";
  error?: string;
  /** 読めなかった表・ない表（木はデータの値だけで作る）の理由。 */
  note?: string;
}

/** 読んだもの（すべて）。 */
const read = {
  taxonomy: signal<TaxonomyMaster | null>(null), orgs: signal<OrgBook | null>(null), satellites: signal<SatelliteMaster | null>(null),
  areas: signal<AreaBook | null>(null), teams: signal<TeamBook | null>(null), events: signal<EventBook | null>(null),
};
const progress = signal<Record<MasterKind, MasterInfo>>({
  taxonomy: { state: "idle" }, satellite: { state: "idle" }, area: { state: "idle" }, team: { state: "idle" }, event: { state: "idle" }, org: { state: "idle" },
});
/** 共有の関心地域（除かないもの。SQL の画面の IN_AOI と「AOI を選択」に）。 */
export const allAreas = computed(() => read.areas.value);

/** 使えるもの: main の表が表示の上限を超えればなし（null）、ほかは part で除く（over: 表の名前 → 表ごと超えるか）。 */
const within = <T>(from: { value: T | null }, main: string, part: (book: T, over: (table: string) => boolean, x: Limit) => T | null) => computed<T | null>(() => {
  const x = limit.value;
  const book = from.value;
  return !x || !book ? book : nameOver(x, main) ? null : part(book, (table) => nameOver(x, table), x);
});
export const taxonomy = within(read.taxonomy, "TBL_TAXONOMY", (b, over) => (over("TBL_TAXONOMY_MEMBER") ? { ...b, members: [] } : b));
/** 組織台帳と紐付け（分類体系といっしょに読む。表がなければ null: 「組織」の行は出さない）。 */
export const orgs = within(read.orgs, "TBL_ORGANIZATION", (b, over) => (over("TBL_ORG_LINK") ? null : b));
export const satellites = within(read.satellites, "TBL_SATELLITE", (b, over, x) => {
  const gone = new Set(b.sats.filter((s) => !x.allows(levelOfValue("TBL_SATELLITE", s.said ?? ""))).map((s) => s.name));
  return {
    ...b, sats: b.sats.filter((s) => !gone.has(s.name)), aliases: over("TBL_SATELLITE_ALIAS") ? [] : b.aliases.filter((a) => !gone.has(a.name)),
    outages: over("TBL_SATELLITE_OUTAGE") ? [] : b.outages.filter((o) => !gone.has(o.satellite)),
  };
});
export const areas = within(read.areas, "TBL_NAMED_AREA", (b, over) => ({
  ...b, categories: over("TBL_AREA_CATEGORY") ? [] : b.categories, countries: over("TBL_COUNTRY") ? [] : b.countries,
  lists: over("TBL_NAMED_AREA_LIST") || over("TBL_NAMED_AREA_LIST_ITEM") ? [] : b.lists,
}));
export const teams = within(read.teams, "TBL_REQUEST_GROUP", (b, over) => (over("TBL_USERS") ? { ...b, users: [] } : b));
export const events = within(read.events, "TBL_EVENT", (b, _over, x) => ({ ...b, links: b.links.filter((l) => x.allows(levelOfValue("TBL_EVENT_LINK", l.said ?? ""))) }));
const MAIN: Record<MasterKind, string> = { taxonomy: "TBL_TAXONOMY", satellite: "TBL_SATELLITE", area: "TBL_NAMED_AREA", team: "TBL_REQUEST_GROUP", event: "TBL_EVENT", org: "TBL_ORGANIZATION" };
export const info = computed<Record<MasterKind, MasterInfo>>(() => {
  const x = limit.value;
  if (!x) return progress.value;
  return Object.fromEntries(Object.entries(progress.value).map(([k, v]) => [k, v.state === "done" && nameOver(x, MAIN[k as MasterKind]) ? { ...v, note: overText(x) } : v])) as Record<MasterKind, MasterInfo>;
});

// つなぐ列の衛星名（SQL の LINK_KEY・SAT_SERIES）も別名を同じ衛星に
effect(() => {
  const m = satellites.value;
  setSatNames(m ? satIndex(m) : new Map(), new Map((m?.sats ?? []).map((x) => [x.name, x.series])));
});
// 対象物の言い方（分類名(名前)）の、上の分類の名前を付けて呼ぶ階層。呼び方の変わらない読み直しでは作り直さない（地図を描き直さない）
const namedLevels = computed(() => JSON.stringify((taxonomy.value?.classes ?? []).flatMap((c): NamedLevels[] => (
  c.levels ? [{ path: c.path, levels: c.levels, ...(c.parentNameLevels ? { parentNameLevels: c.parentNameLevels } : {}) }] : []))));
/** 今の分類の呼び方（変わったら、観測記録の名札のある地図を描き直す。名札は obs/title.ts の titleOf）。 */
export const classNames = signal(new ClassNames());
effect(() => {
  const now = new ClassNames(JSON.parse(namedLevels.value) as NamedLevels[]);
  setClassNames(now);
  classNames.value = now;
});
// 条件のパネルの、選んだ地域・イベントの形
const shapesOf = (group: string, shapes: () => Map<string, string> | null) => {
  let any = false;
  effect(() => {
    const now = shapes();
    if (now || any) setNamedShapes(group, now ?? new Map());
    any ||= Boolean(now);
  });
};
shapesOf("area", () => areas.value && new Map(areas.value.areas.filter((x) => x.shape).map((x) => [areaKey(x), x.shape])));
shapesOf("event", () => events.value && new Map(events.value.events.filter((x) => x.shape).map((x) => [x.id, x.shape])));

/** 基礎情報の名前（読み込み中・失敗の知らせ）。 */
export const MASTER_LABEL: Record<MasterKind, string> = { taxonomy: "分類体系", satellite: "衛星カタログ", area: "地名・共有の関心地域", team: "チームの表", event: "イベント", org: "組織台帳" };

const roles = SC.tables as Record<string, Record<string, string>>;

/** 設定ファイルの表（同じ種類の 1 つ目）と、役割 → 属性名。 */
export function tableOf(kind: string): { name: string; col: (role: string) => string } | null {
  const t = sql.tables.peek().find((x) => x.kind === kind);
  if (!t) return null;
  return { name: t.name, col: (role) => t.roles[role] || roles[kind]?.[role] || role };
}

/** 表のすべての行（表示の上限によらず。said: 行に付いた機密区分の文）。 */
async function rows(kind: string, wanted: string[], shape = false): Promise<{ get: (row: unknown[], role: string) => unknown; said: (row: unknown[]) => string; rows: unknown[][] } | null> {
  const t = tableOf(kind);
  if (!t) return null;
  const a = await sql.query("sql", `SELECT * FROM ${quoteName(t.name)}`, {}, { force: true, shape, over: null });
  // 役割のほかに OBJECTID・SHAPE（列の名前のまま）
  const at = new Map(wanted.map((r) => [r, a.columns.findIndex((c) => c.toUpperCase() === (r === "OBJECTID" || r === "SHAPE" ? r : t.col(r).toUpperCase()))]));
  const table = sql.tables.peek().find((x) => x.name === t.name);
  const said = (table && sayerOf(table, a.columns.map((name) => ({ name })))) ?? (() => "");
  return { rows: a.rows as unknown[][], said, get: (row, role) => { const i = at.get(role) ?? -1; return i >= 0 ? row[i] : null; } };
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const msOf = (v: unknown): number | null => {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return v;
  return msOfText(String(v));
};
const yes = (v: unknown) => v === 1 || v === true || v === "1" || /^(true|yes|はい|停止|○)$/i.test(text(v));

async function readTaxonomy(): Promise<{ master: TaxonomyMaster | null; note: string }> {
  const t = await rows("TBL_TAXONOMY", ["path", "id", "levels", "parentNameLevels", "nameLabel", "order", "specs", "length"]);
  if (!t) return { master: null, note: "設定ファイルに分類体系の表なし（データの値で木を作成）" };
  // 諸元と全長（個体・分類のカード）
  const sized = (get: (role: string) => unknown) => {
    const length = Number(get("length"));
    return { specs: specsOf(get("specs")), length: get("length") !== null && get("length") !== "" && Number.isFinite(length) && length > 0 ? length : null };
  };
  const classes = t.rows.map((r, i): TaxClass | null => {
    const c = taxClassOf({ path: t.get(r, "path"), id: t.get(r, "id"), levels: t.get(r, "levels"), parentNameLevels: t.get(r, "parentNameLevels"), nameLabel: t.get(r, "nameLabel"), order: t.get(r, "order") }, i);
    return c ? { ...c, ...sized((role) => t.get(r, role)) } : null;
  }).filter((c): c is TaxClass => Boolean(c));
  const members: TaxMember[] = [];
  const m = await rows("TBL_TAXONOMY_MEMBER", ["id", "path", "name", "aliases", "order", "specs", "length"]).catch(() => null);
  m?.rows.forEach((r, i) => {
    const id = text(m.get(r, "id"));
    const name = text(m.get(r, "name"));
    if (!id || !name) return;
    const order = Number(m.get(r, "order"));
    members.push({
      id, path: pathOf(text(m.get(r, "path"))), name, aliases: splitList(m.get(r, "aliases")), order: Number.isFinite(order) && m.get(r, "order") !== null ? order : i,
      ...sized((role) => m.get(r, role)),
    });
  });
  return { master: { classes, members }, note: "" };
}

/** 組織台帳と紐付け（どちらかがなければ null）。 */
async function readOrgs(): Promise<OrgBook | null> {
  const o = await rows("TBL_ORGANIZATION", ["id", "name", "kana", "alias", "parent", "active", "order"]);
  const l = o ? await rows("TBL_ORG_LINK", ["org", "type", "item", "start", "end"]) : null;
  if (!o || !l) return null;
  const list: Org[] = o.rows.map((r) => {
    const order = Number(o.get(r, "order"));
    const active = o.get(r, "active");
    return {
      id: text(o.get(r, "id")), name: text(o.get(r, "name")), kana: text(o.get(r, "kana")), aliases: splitList(o.get(r, "alias")), parent: text(o.get(r, "parent")),
      active: active === null || active === undefined || active === "" || Number(active) !== 0, order: o.get(r, "order") !== null && Number.isFinite(order) ? order : null,
    };
  }).filter((x) => x.id && x.name);
  const links: OrgLink[] = l.rows.map((r) => ({ org: text(l.get(r, "org")), type: text(l.get(r, "type")), item: text(l.get(r, "item")), start: msOf(l.get(r, "start")), end: msOf(l.get(r, "end")) }))
    .filter((x) => x.org && x.type && x.item);
  return { orgs: list, links };
}

async function readSatellites(): Promise<{ master: SatelliteMaster | null; note: string }> {
  const t = await rows("TBL_SATELLITE", ["name", "series", "kind", "system"]);
  if (!t) return { master: null, note: "設定ファイルに衛星カタログなし（データの値の一覧）" };
  const sats: SatRow[] = t.rows.map((r) => ({ name: text(t.get(r, "name")), series: text(t.get(r, "series")), kind: text(t.get(r, "kind")), system: text(t.get(r, "system")), said: t.said(r) }))
    .filter((s) => s.name);
  const a = await rows("TBL_SATELLITE_ALIAS", ["satellite", "alias", "kind"]).catch(() => null);
  const aliases = (a?.rows ?? []).map((r) => {
    const kind = text(a!.get(r, "kind"));
    return { name: text(a!.get(r, "satellite")), alias: text(a!.get(r, "alias")), ...(kind ? { kind } : {}) };
  }).filter((x) => x.name && x.alias);
  const o = await rows("TBL_SATELLITE_OUTAGE", ["satellite", "system", "reason", "stop", "start", "expected", "recovered"]).catch(() => null);
  const outages: SatOutage[] = (o?.rows ?? []).map((r) => ({
    satellite: text(o!.get(r, "satellite")), system: text(o!.get(r, "system")), reason: text(o!.get(r, "reason")), stop: yes(o!.get(r, "stop")),
    start: msOf(o!.get(r, "start")), expected: msOf(o!.get(r, "expected")), recovered: msOf(o!.get(r, "recovered")),
  })).filter((x) => x.satellite || x.system);
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw;
  return { master: { sats, aliases, outages, kinds: satKindsOf(raw?.satelliteKinds) }, note: "" };
}

const numOrNull = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const activeOf = (v: unknown) => v === null || v === undefined || v === "" || Number(v) !== 0;

/** サインインした人の名前（管理番号リストのチーム・個人の読み分け）。 */
export function signedInUsers(): string[] {
  return [...tokens.values()].map((t: { user?: string }) => t.user ?? "").filter((u) => u && u !== "Windows");
}

async function readTeams(): Promise<TeamBook | null> {
  const t = await rows("TBL_REQUEST_GROUP", ["name", "users", "order", "active", "note", "parent", "portalGroup"]);
  if (!t) return null;
  const list: Team[] = t.rows.map((r) => ({
    name: text(t.get(r, "name")), members: splitList(t.get(r, "users")).flatMap((x) => x.split(/[\s、,]+/)).filter(Boolean), order: numOrNull(t.get(r, "order")),
    active: activeOf(t.get(r, "active")), note: text(t.get(r, "note")), parent: text(t.get(r, "parent")), portal: text(t.get(r, "portalGroup")),
  })).filter((x) => x.name);
  const u = await rows("TBL_USERS", ["user", "team", "recorder"]).catch(() => null);
  const users: UserRow[] = (u?.rows ?? []).map((r) => ({ user: text(u!.get(r, "user")), team: text(u!.get(r, "team")), recorder: text(u!.get(r, "recorder")) })).filter((x) => x.user);
  return { teams: list, users };
}

async function readAreas(): Promise<{ master: AreaBook | null; note: string }> {
  const a = await rows("TBL_NAMED_AREA", ["OBJECTID", "SHAPE", "id", "name", "kana", "alias", "kind", "country", "category", "parent", "use", "active"], true);
  if (!a) return { master: null, note: "設定ファイルに地名のレイヤーなし（データの値の一覧）" };
  const list: Area[] = a.rows.map((r) => ({
    oid: numOrNull(a.get(r, "OBJECTID")), id: text(a.get(r, "id")), name: text(a.get(r, "name")), kana: text(a.get(r, "kana")), aliases: splitList(a.get(r, "alias")),
    kind: text(a.get(r, "kind")), country: text(a.get(r, "country")), category: text(a.get(r, "category")), parent: text(a.get(r, "parent")), use: text(a.get(r, "use")),
    active: activeOf(a.get(r, "active")), shape: text(a.get(r, "SHAPE")),
  })).filter((x) => x.name || x.id);
  const c = await rows("TBL_AREA_CATEGORY", ["id", "name", "parent", "order", "active"]).catch(() => null);
  const categories: AreaCategory[] = (c?.rows ?? []).map((r) => ({ id: text(c!.get(r, "id")), name: text(c!.get(r, "name")), parent: text(c!.get(r, "parent")), order: numOrNull(c!.get(r, "order")), active: activeOf(c!.get(r, "active")) })).filter((x) => x.id);
  const k = await rows("TBL_COUNTRY", ["code", "name"]).catch(() => null);
  const countries = (k?.rows ?? []).map((r) => ({ code: text(k!.get(r, "code")), name: text(k!.get(r, "name")) })).filter((x) => x.code);
  const l = await rows("TBL_NAMED_AREA_LIST", ["id", "name", "share", "team", "owner"]).catch(() => null);
  const li = l ? await rows("TBL_NAMED_AREA_LIST_ITEM", ["list", "areaId", "order"]).catch(() => null) : null;
  const items = new Map<string, { id: string; order: number }[]>();
  (li?.rows ?? []).forEach((r, i) => {
    const list = text(li!.get(r, "list"));
    const id = text(li!.get(r, "areaId"));
    if (list && id) items.set(list, [...(items.get(list) ?? []), { id, order: numOrNull(li!.get(r, "order")) ?? i }]);
  });
  const lists: AreaList[] = (l?.rows ?? []).map((r) => {
    const id = text(l!.get(r, "id"));
    return { id, name: text(l!.get(r, "name")), share: text(l!.get(r, "share")), team: text(l!.get(r, "team")), owner: text(l!.get(r, "owner")),
      items: (items.get(id) ?? []).sort((x, y) => x.order - y.order).map((x) => x.id) };
  }).filter((x) => x.id && x.name);
  const users = signedInUsers();
  const shown = lists.some((x) => x.share.trim() === "チーム") ? visibleLists(lists, users, (await readTeams().catch(() => null))?.teams ?? []) : visibleLists(lists, users);
  return { master: { areas: list, categories, countries, lists: shown.sort((x, y) => x.name.localeCompare(y.name, "ja")) }, note: "" };
}

async function readEvents(): Promise<{ master: EventBook | null; note: string }> {
  const e = await rows("TBL_EVENT", ["SHAPE", "id", "name", "kind", "status", "start", "end", "note"], true);
  if (!e) return { master: null, note: "設定ファイルにイベントのレイヤーなし" };
  const list: EventRow[] = e.rows.map((r) => ({
    id: text(e.get(r, "id")), name: text(e.get(r, "name")), kind: text(e.get(r, "kind")), status: text(e.get(r, "status")), start: msOf(e.get(r, "start")), end: msOf(e.get(r, "end")),
    note: text(e.get(r, "note")), shape: text(e.get(r, "SHAPE")),
  })).filter((x) => x.id);
  const l = await rows("TBL_EVENT_LINK", ["event", "type", "item"]).catch(() => null);
  const links: EventLink[] = (l?.rows ?? []).map((r) => ({ event: text(l!.get(r, "event")), type: text(l!.get(r, "type")), item: text(l!.get(r, "item")), said: l!.said(r) })).filter((x) => x.event && x.item);
  return { master: { events: list, links }, note: "" };
}

const running = new Map<MasterKind, Promise<void>>();

/** 基礎情報を読む（読んでいる最中なら、その終わりを待つ）。done は読み終えたとき（木を作り直す・選択の条件を作り直す）。 */
export function load(kinds: MasterKind[], done: () => void = () => {}): Promise<void> {
  const jobs = [...new Set(kinds)].map((k) => {
    const had = running.get(k);
    if (had) return had;
    progress.value = { ...progress.peek(), [k]: { state: "running" } };
    const job = (async () => {
      try {
        let r: { note: string } = { note: "" };
        if (k === "taxonomy" || k === "org") {
          // 組織の条件も分類体系を読む（組織の持つ分類・個体で絞る）
          const t = await readTaxonomy();
          read.taxonomy.value = t.master;
          // 組織は読めなくても木は出す（「組織」の行を出さないだけ）
          read.orgs.value = await readOrgs().catch(() => null);
          r = k === "org" ? { note: read.orgs.peek() ? "" : "設定ファイルに組織台帳（organizations）なし" } : t;
        } else if (k === "satellite") {
          const t = await readSatellites();
          read.satellites.value = t.master;
          r = t;
        } else if (k === "area") {
          const t = await readAreas();
          read.areas.value = t.master;
          r = t;
        } else if (k === "team") {
          read.teams.value = await readTeams();
          r = { note: read.teams.peek() ? "" : "設定ファイルにチームの表なし（データの値の一覧）" };
        } else {
          const t = await readEvents();
          read.events.value = t.master;
          r = t;
        }
        progress.value = { ...progress.peek(), [k]: { state: "done", ...(r.note ? { note: r.note } : {}) } };
      } catch (e) {
        progress.value = { ...progress.peek(), [k]: { state: "error", error: (e as Error).message } };
      } finally {
        running.delete(k);
      }
    })();
    running.set(k, job);
    return job;
  });
  return Promise.all(jobs).then(() => done());
}

/** 対象物の名札を出すとき: 分類の呼び方のために、分類体系をまだ読んでいなければ読む（表の一覧を読み終える前・表がなければ何もしない）。 */
export function needClassNames(): void {
  if (!read.taxonomy.peek() && progress.peek().taxonomy.state !== "running" && tableOf("TBL_TAXONOMY")) void load(["taxonomy"]);
}

/** 選択の条件・上の欄の言葉に使う、今の基礎情報。 */
export const context = () => ({ taxonomy: taxonomy.peek(), satellites: satellites.peek(), orgs: orgs.peek(), areas: areas.peek(), teams: teams.peek(), events: events.peek() });
export type MasterContext = ReturnType<typeof context>;
