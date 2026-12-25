// 撮像計画の衛星をこのページで読む（MIKAGE の撮像計画ドックの「衛星カタログを取得」と同じ順: 衛星カタログの行 → 衛星、
// 衛星名の対応表の別名、センサーの撮像モードごとに並べ（衛星とモードの紐付けも）、衛星の障害情報を付ける）。設定ファイル
// （satelliteCatalogs・sensorCatalogs・satelliteModes・satelliteAliases・satelliteOutages・satelliteKinds・cloudForecast・requestExports）を読み、
// 表は SQL の画面と同じ読み方（ArcGIS へは query だけ）。撮像の機会・次に撮れる日・入手時間の試算・上限シミュレーションの部品が使う。
// 登録までの見込みを出す部品は、地上局と処理の工程（groundStations）も読む（loadNetwork）。
import { S } from "../core/data.js";
import { sayerOf } from "../core/classification";
import { type Limit, limit, noteSatellites } from "../core/limit";
import { msOfText } from "../core/zone";
import { quoteName } from "../sql/text";
import * as sql from "../ui/sql/state";
import { type SatelliteKinds, DEFAULT_KINDS, satelliteKindsOf, setKinds } from "./kinds";
import { DEFAULT_MODE_LINK_FIELDS, type ModeLink, type SensorCatalog, type SensorMode, linkProblems, modeLinkOf, sensorCatalogOf, sensorModeOf, withModes } from "./modes";
import { NO_NAMES, SatelliteNames, aliasesOf, plain } from "./names";
import { DEFAULT_OUTAGE_FIELDS, type Outage, attach, outageOf } from "./outages";
import { type SatelliteSpec, satelliteCatalogOf, satelliteOf } from "./satellites";
import { DEFAULT_STATION_FIELDS, DEFAULT_STATION_LINK_FIELDS, DEFAULT_STEP_FIELDS, type DownlinkNetwork, networkOf } from "./stations";
import { type CloudForecastConfig, DEFAULT_CLOUD_FORECAST, cloudForecastOf } from "./weather";

/** 衛星カタログの役割（MIKAGE の SATELLITE_ROLES）。 */
const SATELLITE_ROLES = [
  "name", "id", "tle", "tle1", "tle2", "maxOffNadir", "minOffNadir", "swath", "length", "lookSide", "kind", "scenesPerPass", "minInterval",
  "maxPerDay", "leadTime", "series", "sensor", "mode", "resolution", "system", "shotsPerPass", "minSunElevation", "maxSquint",
  "satId",
];
const NAME = /^[A-Za-z0-9_.]+$/;
const LAYER = /\/(FeatureServer|MapServer)\/\d+\/?$/i;
/** 障害情報の日時の役割（SQL の答えは表示の時刻の文字: ミリ秒に直す）。 */
const OUTAGE_TIMES = ["start", "expected", "recovered"];

export interface PlanInputs {
  /** 衛星（撮像モードごと、障害情報つき）。 */
  sats: SatelliteSpec[];
  /** 読めなかったもの（設定・行）。 */
  problems: string[];
  /** 衛星の障害情報（すべて）。 */
  outages: Outage[];
  /** 障害情報の行（障害情報の役割 → 値。日時はミリ秒。Worker に渡して読み直す）。 */
  outageRows: Record<string, unknown>[];
  /** 雲量の予報（使わないときは null）。 */
  clouds: CloudForecastConfig | null;
  kinds: SatelliteKinds;
  /** 設定ファイルの satelliteKinds（Worker で同じ種別にする）。 */
  kindsValue: unknown;
  /** 衛星カタログの題名。 */
  catalog: string;
  /** 衛星ごとの発注のシステム（sats と同じ並び。"" はなし）。 */
  systems: string[];
  /** TLE のない衛星（撮像モードごと。通過を計算できないので撮像の機会には出ず、入手時間の試算だけが使う）と、そのシステム。 */
  orbitless: SatelliteSpec[];
  orbitlessSystems: string[];
  /** 衛星名の対応表（satelliteAliases）の別名のまとまり（なければ NO_NAMES）。 */
  names: SatelliteNames;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const layerUrl = (url: string) => url.split("?", 1)[0].replace(/\/+$/, "");

/** 設定ファイル（開いていなければ null）。 */
export function configRaw(): Record<string, unknown> | null {
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw;
  return isRecord(raw) ? raw : null;
}

/** 設定ファイルの衛星カタログの題名（なければ []）。 */
export function catalogLabels(raw = configRaw()): string[] {
  const list = Array.isArray(raw?.satelliteCatalogs) ? (raw!.satelliteCatalogs as unknown[]) : [];
  return list.map((v, i) => (isRecord(v) && typeof v.label === "string" && v.label ? v.label : `衛星カタログ ${i + 1}`));
}

/** 読み方: fresh は ArcGIS から読み直す。over は表示の上限（超える衛星・表は読まない）。 */
interface How { fresh: boolean; over: Limit | null }
/** 衛星カタログの行に足す、衛星に付いた区分の文（SAT_REACH が、問いの上限を超える衛星を引かないために）。 */
const SAID = "\u0000said";

/** 表の行を読む（url の表。設定ファイルの表の一覧から。fresh は SQL の画面のキャッシュを使わない。shape は形状の WKT も SHAPE の列に）: 列 → 値の行。読めない表は null。 */
async function readTable(kind: string, url: string | null, at: string, { fresh, over }: How, shape = false): Promise<Record<string, unknown>[] | null> {
  const tables = sql.tables.peek().filter((t) => t.kind === kind);
  const t = (url ? tables.find((x) => layerUrl(x.url) === layerUrl(url)) : null) ?? tables.find((x) => x.at === at) ?? (url ? null : tables[0]);
  if (!t) return null;
  if (fresh) sql.forgetTables([t.url]);
  const a = await sql.query("sql", `SELECT * FROM ${quoteName(t.name)}`, {}, { force: true, over, shape });
  const rows = a.rows.map((row) => Object.fromEntries(a.columns.map((c, i) => [c, row[i] as unknown])));
  // 衛星ごとの機密区分（撮像計画・衛星パスの部品と SAT_REACH を使うもの）
  if (kind === "TBL_SATELLITE") {
    const columns = a.columns.map((name) => ({ name }));
    noteSatellites(t, columns, a.rows, !over);
    const say = sayerOf(t, columns);
    if (say) rows.forEach((row, i) => { row[SAID] = say(a.rows[i]); });
  }
  return rows;
}

/** 属性名（大文字・小文字を問わない）の値。 */
function pick(row: Record<string, unknown>, name: string): unknown {
  if (name in row) return row[name];
  const u = name.toUpperCase();
  const k = Object.keys(row).find((x) => x.toUpperCase() === u);
  return k === undefined ? null : row[k];
}
/** fields（役割 → 属性名）の属性名の値だけの行（大文字・小文字をそろえる）。 */
function attributes(row: Record<string, unknown>, fields: Record<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.values(fields).map((name) => [name, pick(row, name)]));
}

/** 衛星カタログの設定（MIKAGE の satellite_catalog_of の確かめ）: 読み方と URL。使えなければ null。 */
function catalogOf(value: unknown, index: number, problems: string[]) {
  const at = `satelliteCatalogs[${index}]`;
  if (!isRecord(value)) {
    problems.push(`${at} はオブジェクトで指定`);
    return null;
  }
  const url = value.url;
  if (typeof url !== "string" || !LAYER.test(url.split("?", 1)[0])) {
    problems.push(`${at} の url は …/FeatureServer/0 のようなレイヤー（テーブル）の URL で指定`);
    return null;
  }
  if (!isRecord(value.fields)) {
    problems.push(`${at} に fields（属性名の対応）なし`);
    return null;
  }
  const fields: Record<string, string> = {};
  for (const role of SATELLITE_ROLES) {
    const name = value.fields[role];
    if (name === null || name === undefined || name === "") continue;
    if (typeof name === "string" && NAME.test(name)) fields[role] = name;
    else problems.push(`${at} の fields.${role} は属性名（英数字と _）で指定`);
  }
  if (!fields.tle && !(fields.tle1 && fields.tle2)) {
    problems.push(`${at} に fields.tle（または tle1 と tle2）なし`);
    return null;
  }
  return { catalog: satelliteCatalogOf(value, fields, index), url: layerUrl(url) };
}

const texts = (v: unknown): string[] =>
  typeof v === "string" ? v.split(/[,、]/).map((s) => s.trim()).filter(Boolean)
    : Array.isArray(v) ? v.filter((x) => typeof x === "string" || typeof x === "number").map((x) => String(x).trim()).filter(Boolean) : [];

/**
 * 衛星の発注のシステム（requestExports の system。MIKAGE の route.system_of_satellite: 衛星カタログの system、なければ
 * システムの series・satellites の名前）。システムの障害（衛星名のない障害情報）が当たる衛星を決める。
 */
export function systemNamesOf(raw: Record<string, unknown> | null): (sat: SatelliteSpec) => string {
  const list = Array.isArray(raw?.requestExports) ? (raw!.requestExports as unknown[]).filter(isRecord) : [];
  const systems = list.filter((v) => typeof v.system === "string" && v.system.trim()).map((v, i) => ({
    system: String(v.system).trim(), series: texts(v.series), satellites: texts(v.satellites),
    kinds: texts(v.kinds ?? v.kind), order: typeof v.order === "number" && Number.isFinite(v.order) ? v.order : i,
  })).sort((a, b) => a.order - b.order);
  const named = (names: string[], ...values: (string | null | undefined)[]) => {
    const wanted = new Set(names.map(plain).filter(Boolean));
    return values.some((v) => plain(v) && wanted.has(plain(v)));
  };
  return (sat) => {
    if (sat.system) return systems.find((s) => plain(s.system) === plain(sat.system))?.system ?? "";
    for (const s of systems) {
      if (s.kinds.length && !named(s.kinds, sat.kindName)) continue;
      if (named(s.satellites, sat.name, sat.id, ...(sat.aliases ?? [])) || named(s.series, sat.series)) return s.system;
    }
    return "";
  };
}

/** 衛星名の対応表（satelliteAliases）の別名と、その種別（fields.kind があれば）。 */
async function namesOf(raw: Record<string, unknown>, problems: string[], how: How): Promise<SatelliteNames> {
  const value = raw.satelliteAliases;
  if (value === undefined || value === null || value === false) return NO_NAMES;
  const items = Array.isArray(value) ? value : [value];
  const bySatellite = new Map<string, string[]>();
  const kinds: [string, string][] = [];
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const at = Array.isArray(value) ? `satelliteAliases[${i}]` : "satelliteAliases";
    if (!isRecord(item) || typeof item.url !== "string" || !isRecord(item.fields)) continue;
    const f = item.fields as Record<string, unknown>;
    if (typeof f.satellite !== "string" || typeof f.alias !== "string") continue;
    let rows: Record<string, unknown>[] | null;
    try {
      rows = await readTable("TBL_SATELLITE_ALIAS", item.url, at, how);
    } catch (e) {
      problems.push(`${typeof item.label === "string" && item.label ? item.label : `衛星名の対応表 ${i + 1}`} の取得に失敗: ${(e as Error).message}`);
      continue;
    }
    for (const row of rows ?? []) {
      const satellite = String(pick(row, f.satellite) ?? "").trim();
      if (!plain(satellite)) continue;
      const k = plain(satellite);
      if (!bySatellite.has(k)) bySatellite.set(k, [satellite]);
      const names = aliasesOf(pick(row, f.alias));
      bySatellite.get(k)!.push(...names);
      const kind = typeof f.kind === "string" && f.kind ? String(pick(row, f.kind) ?? "").trim() : "";
      if (kind) for (const n of names) kinds.push([n, kind]);
    }
  }
  return bySatellite.size ? SatelliteNames.of(bySatellite.values(), kinds) : NO_NAMES;
}

/** センサーの撮像モード（sensorCatalogs）。 */
async function modesOf(raw: Record<string, unknown>, problems: string[], how: How): Promise<SensorMode[]> {
  const list = Array.isArray(raw.sensorCatalogs) ? raw.sensorCatalogs : [];
  const modes: SensorMode[] = [];
  for (let i = 0; i < list.length; i++) {
    const c: SensorCatalog | null = sensorCatalogOf(list[i], problems, i);
    if (!c) continue;
    modes.push(...c.modes);
    if (!c.url) continue;
    try {
      const rows = await readTable("TBL_SENSOR_MODE", c.url, `sensorCatalogs[${i}]`, how);
      for (const row of rows ?? []) {
        const m = sensorModeOf(attributes(row, c.fields), c);
        if (m) modes.push(m);
      }
    } catch (e) {
      problems.push(`${c.label} の取得に失敗: ${(e as Error).message}`);
    }
  }
  return modes;
}

/** 衛星とモードの紐付け（satelliteModes。URL か { url, fields, where }）。読めなければ、紐付けがないとき（センサー名のモード）と同じ。 */
async function linksOf(raw: Record<string, unknown>, modes: SensorMode[], problems: string[], how: How): Promise<ModeLink[]> {
  const { url, fields } = tableOf(raw.satelliteModes, DEFAULT_MODE_LINK_FIELDS);
  if (!url || !modes.length) return [];
  try {
    const rows = await readTable("TBL_SATELLITE_MODE_LINK", url, "satelliteModes", how);
    const links = (rows ?? []).map((row) => modeLinkOf((name) => pick(row, name), fields)).filter((l): l is ModeLink => l !== null);
    problems.push(...linkProblems(modes, links));
    return links;
  } catch (e) {
    problems.push(`衛星とモードの紐付けの取得に失敗: ${(e as Error).message}`);
    return [];
  }
}

/** URL か { url, fields } で書く 1 つの表の設定: URL（なければ null）と、役割 → 属性名（書いていない役割は defaults）。 */
function tableOf(value: unknown, defaults: Record<string, string>): { url: string | null; fields: Record<string, string> } {
  const url = typeof value === "string" ? value : isRecord(value) && typeof value.url === "string" ? value.url : null;
  const fields = { ...defaults };
  for (const [role, name] of Object.entries(isRecord(value) && isRecord(value.fields) ? value.fields : {})) if (typeof name === "string" && name) fields[role] = name;
  return { url, fields };
}

/** 衛星の障害情報の行（satelliteOutages。役割 → 値、日時はミリ秒）。 */
async function outageRowsOf(raw: Record<string, unknown>, problems: string[], how: How): Promise<Record<string, unknown>[]> {
  const value = raw.satelliteOutages;
  if (!value) return [];
  const { url, fields } = tableOf(value, DEFAULT_OUTAGE_FIELDS);
  let rows: Record<string, unknown>[] | null;
  try {
    rows = await readTable("TBL_SATELLITE_OUTAGE", url, "satelliteOutages", how);
  } catch (e) {
    problems.push(`衛星の障害情報の取得に失敗: ${(e as Error).message}`);
    return [];
  }
  return (rows ?? []).map((row) => {
    const out: Record<string, unknown> = {};
    for (const [role, name] of Object.entries(fields)) {
      let v = pick(row, name);
      if (OUTAGE_TIMES.includes(role) && typeof v === "string") v = msOfText(v);
      out[DEFAULT_OUTAGE_FIELDS[role] ?? role] = v;
    }
    return out;
  });
}

/** 障害情報の行（outageRowsOf の形）→ 障害情報。 */
export const outagesOf = (rows: Record<string, unknown>[]): Outage[] => rows.map((r) => outageOf(r, DEFAULT_OUTAGE_FIELDS)).filter((o): o is Outage => o !== null);

/** 読んだもの（表示の上限ごと。設定が変わったら捨てる）。 */
let kept: { stamp: string; by: Map<string, { at: number; value: PlanInputs }> } = { stamp: "", by: new Map() };
/** 読んだものを使う間（ミリ秒）。 */
const KEEP_MS = 5 * 60_000;

/**
 * 撮像計画の衛星を読む（catalog: satelliteCatalogs の何番目。5 分は読んだものを使う。force で ArcGIS から読み直す）。
 * 設定ファイルの satelliteKinds をこのページの種別にする（setKinds）。over: 表示の上限（既定は、開いているダッシュボードのもの）。
 */
export async function loadSatellites(opts: { catalog?: number; force?: boolean; over?: Limit | null; systemOf?: (sat: SatelliteSpec) => string } = {}): Promise<PlanInputs> {
  const raw = configRaw();
  const problems: string[] = [];
  const index = opts.catalog ?? 0;
  const stamp = JSON.stringify([index, raw?.satelliteCatalogs, raw?.sensorCatalogs, raw?.satelliteModes, raw?.satelliteAliases, raw?.satelliteOutages, raw?.satelliteKinds, raw?.requestExports]);
  const over = opts.over === undefined ? limit.peek() : opts.over;
  if (kept.stamp !== stamp) kept = { stamp, by: new Map() };
  const mine = kept.by;
  const had = mine.get(over?.key ?? "");
  if (!opts.force && !opts.systemOf && had && Date.now() - had.at < KEEP_MS) return had.value;
  const kindsValue = raw?.satelliteKinds ?? null;
  const kinds = kindsValue ? satelliteKindsOf(kindsValue, problems) : DEFAULT_KINDS;
  setKinds(kinds);
  const empty: PlanInputs = {
    sats: [], problems, outages: [], outageRows: [], clouds: !raw ? null : "cloudForecast" in raw ? cloudForecastOf(raw.cloudForecast, problems) : DEFAULT_CLOUD_FORECAST,
    kinds, kindsValue, catalog: "", systems: [], orbitless: [], orbitlessSystems: [], names: NO_NAMES,
  };
  if (!raw) {
    problems.push("設定ファイルなし");
    return empty;
  }
  const list = Array.isArray(raw.satelliteCatalogs) ? raw.satelliteCatalogs : [];
  if (!list.length) {
    problems.push("設定ファイルに衛星カタログ（satelliteCatalogs）なし");
    return empty;
  }
  const c = catalogOf(list[Math.min(index, list.length - 1)], Math.min(index, list.length - 1), problems);
  if (!c) return empty;
  const how: How = { fresh: opts.force ?? false, over };
  const rows = await readTable("TBL_SATELLITE", c.url, `satelliteCatalogs[${index}]`, how);
  if (!rows) {
    problems.push(`${c.catalog.label} の表が設定ファイルの表の一覧にない`);
    return { ...empty, catalog: c.catalog.label };
  }
  const own: SatelliteSpec[] = [];
  for (const row of rows) {
    const s = satelliteOf(attributes(row, c.catalog.fields), c.catalog, kinds, true);
    if (typeof s === "string") {
      problems.push(s);
      continue;
    }
    if (!s.tle1) problems.push(`${s.name}: TLE なし`);
    own.push(row[SAID] ? { ...s, said: String(row[SAID]) } : s);
  }
  const names = await namesOf(raw, problems, how);
  const named = names === NO_NAMES ? own : own.map((s) => ({ ...s, aliases: [...names.expand(s.name, s.id)].sort() }));
  const modes = await modesOf(raw, problems, how);
  const links = await linksOf(raw, modes, problems, how);
  const outageRows = await outageRowsOf(raw, problems, how);
  const outages = outagesOf(outageRows);
  const systemOf = opts.systemOf ?? systemNamesOf(raw);
  const moded = withModes(named, modes, links);
  const sats = attach(moded.filter((s) => s.tle1), outages, systemOf);
  const orbitless = moded.filter((s) => !s.tle1);
  const system = (s: SatelliteSpec) => systemOf(s) || "";
  const value: PlanInputs = { ...empty, sats, outages, outageRows, catalog: c.catalog.label, systems: sats.map(system), orbitless, orbitlessSystems: orbitless.map(system), names };
  if (!opts.systemOf) mine.set(over?.key ?? "", { at: Date.now(), value });
  return value;
}

/** 読んだ衛星・地上局を忘れる（設定ファイルを開き直したとき・テスト）。 */
export function forgetSatellites(): void {
  kept = { stamp: "", by: new Map() };
  keptNetwork = { stamp: "", by: new Map() };
}

// ---- 地上局と処理の工程 --------------------------------------------------------------------------------

let keptNetwork: { stamp: string; by: Map<string, { at: number; value: DownlinkNetwork | null }> } = { stamp: "", by: new Map() };

/** 設定ファイルに地上局の表があるか。 */
export const hasStations = (raw = configRaw()): boolean => Boolean(tableOf(raw?.groundStations, {}).url);

/**
 * 地上局・下ろせる衛星とシステム・処理の工程（設定ファイルの groundStations: { url, links, steps }。なければ null）を読む。
 * 読めない表があれば例外。読んだものの使い方・上限は loadSatellites と同じ。
 */
export async function loadNetwork(opts: { force?: boolean; over?: Limit | null } = {}): Promise<DownlinkNetwork | null> {
  const value = configRaw()?.groundStations;
  const table = tableOf(value, DEFAULT_STATION_FIELDS);
  if (!table.url) return null;
  const over = opts.over === undefined ? limit.peek() : opts.over;
  const stamp = JSON.stringify(value);
  if (keptNetwork.stamp !== stamp) keptNetwork = { stamp, by: new Map() };
  const mine = keptNetwork.by;
  const had = mine.get(over?.key ?? "");
  if (!opts.force && had && Date.now() - had.at < KEEP_MS) return had.value;
  const how: How = { fresh: opts.force ?? false, over };
  const more = isRecord(value) ? value : {};
  const links = tableOf(more.links, DEFAULT_STATION_LINK_FIELDS);
  const steps = tableOf(more.steps, DEFAULT_STEP_FIELDS);
  const read = async (kind: string, url: string | null, at: string, title: string) => {
    if (!url) return [];
    try {
      return (await readTable(kind, url, at, how, kind === "TBL_GROUND_STATION")) ?? [];
    } catch (e) {
      throw new Error(`${title}の取得に失敗: ${(e as Error).message}`);
    }
  };
  const [a, b, c] = await Promise.all([
    read("TBL_GROUND_STATION", table.url, "groundStations", "地上局"),
    read("TBL_GROUND_STATION_LINK", links.url, "groundStations.links", "地上局の紐付け"),
    read("TBL_PROCESS_STEP", steps.url, "groundStations.steps", "処理の工程"),
  ]);
  const by = (row: Record<string, unknown>) => (name: string) => pick(row, name);
  const network = networkOf({ stations: a.map((row) => ({ row: by(row), shape: pick(row, "SHAPE") })), links: b.map(by), steps: c.map(by) },
    { stations: table.fields, links: links.fields, steps: steps.fields });
  if (!links.url) network.problems.push("設定ファイルの groundStations.links（地上局の紐付け）なし: 地上局を使える衛星なし");
  mine.set(over?.key ?? "", { at: Date.now(), value: network });
  return network;
}
