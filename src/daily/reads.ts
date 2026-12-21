// 日次の計算が読むものを、このページで読む（QGIS_SKYWATCH の mikage/core/request/day_files.py の gather_day を orbits=False で
// 動かしたときの読み込み: 依頼の台帳・チーム・まだ追う出力履歴・撮像済みと撮像待ちの範囲・前回の撮り方・年間上限・前後の日の撮像）。
// 読んだ答えは Recorder が材料に覚える。Web ツールは材料の答えで MIKAGE の計算を読み直すので、どの表をどの条件で読むか（where・
// 形・件数の上限・IN の分け方）は MIKAGE の関数とそっくり同じにする（store.py・groups.py・covered.py・geometry.py・quota.py・
// shares.py・use_time.py）。読めなかったところは MIKAGE と同じところで止め、同じところで続ける（計算はツールがする）。
// DOM なし（設定と ask は呼ぶ側が渡す）。
import { type SatelliteNames, NO_NAMES, plain } from "../orbit/names";
import { subtracts } from "../request/covered";
import { wanted as lookWanted } from "../request/geometry";
import type { ImagingRequest } from "../request/model";
import { type Day, addDays, dayBounds } from "../request/py";
import { quotasOf, windowOf, type HistoryRow as QuotaRow, type ShotRow as QuotaShot } from "../request/quota";
import { requestOf, requestOrder } from "../request/rows";
import { sharesOf } from "../request/shares";
import { type Feature, type Recorder, ReadError, Stopped } from "./recorder";
import { esriRings } from "./shapes";
import type { TimeZone } from "../core/time-zone";
import { betweenCondition, textSample } from "./time-query";

type Fields = Record<string, string>;
type Attrs = Record<string, unknown>;

/** 撮像依頼の保存先（MIKAGE の RequestStoreConfig のうち、計算が読むところ）。 */
export interface StoreConfig {
  label: string;
  url: string;
  history: string | null;
  shots: string | null;
  quotas: string | null;
  shares: string | null;
  groups: string | null;
  fields: Fields;
  historyFields: Fields;
  shotFields: Fields;
  quotaFields: Fields;
  shareFields: Fields;
  groupFields: Fields;
  /** 撮像済みを聞く画像カタログの題名（null は先頭）。 */
  catalog: string | null;
  lookAheadDays: number;
  sameGeometry: boolean;
}

/** 画像カタログ（MIKAGE の CatalogConfig のうち、撮像済みの範囲を聞くところ）。 */
export interface CatalogConfig {
  label: string;
  url: string;
  fields: Fields;
  where: string | null;
  /** 時間帯（設定ファイルの timeZones。文字の日時の書き方）。 */
  zone: TimeZone | null;
}

/** 読んだもの（ページの材料作りが次に使うところ）と、読めなかったこと。 */
export interface DayReads {
  requests: ImagingRequest[];
  history: HistoryRow[];
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

/** 数（文字の数も。MIKAGE の _number）。 */
function numberOf(v: unknown): number | null {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (isNum(v)) return v;
  if (typeof v === "string" && v.trim()) {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** SQL の文字（'…'。' は ''）。 */
export const quote = (v: string): string => `'${String(v).replace(/'/g, "''")}'`;

const get = (a: Attrs, f: Fields, role: string): unknown => (f[role] ? a[f[role]] : undefined);

/** 撮像済み・撮像待ちを数える出力履歴の行（MIKAGE の HistoryRow のうち、読み方を決めるところ）。 */
export interface HistoryRow extends QuotaRow {
  satellite: string;
  imageId: string;
  part: number;
  rings: number[][][];
}

function historyRowOf(a: Attrs, geometry: unknown, f: Fields): HistoryRow {
  const done = numberOf(get(a, f, "boostDone"));
  const part = numberOf(get(a, f, "part"));
  const rings = geometry && typeof geometry === "object" ? (geometry as { rings?: unknown }).rings : null;
  const captured = text(get(a, f, "captured"));
  return {
    day: text(get(a, f, "day")).slice(0, 10), requestId: text(get(a, f, "requestId")), result: text(get(a, f, "result")) || "採用",
    captured: ["未判定", "撮像済み", "未撮像"].includes(captured) ? captured : "未判定", adoption: text(get(a, f, "adoption")),
    boostDone: Math.trunc(done || 0), shotId: text(get(a, f, "shotId")), satellite: text(get(a, f, "satellite")), imageId: text(get(a, f, "imageId")),
    part: part !== null && part >= 1 ? Math.trunc(part) : 0,
    rings: Array.isArray(rings) ? rings.map((r) => (Array.isArray(r) ? r.map((p) => (Array.isArray(p) ? p.slice(0, 2) : [])) : [])) : [],
  };
}

/** 撮像の範囲の行（MIKAGE の ShotRow のうち、読み方を決めるところ）。 */
export interface ShotRow extends QuotaShot {
  rings: number[][][];
  useStart: number | null;
  useEnd: number | null;
}

/** 日時の値の ms（数か文字。MIKAGE の time_of。読めなければ null）。 */
function momentOf(v: unknown): number | null {
  if (isNum(v)) return v;
  if (typeof v !== "string" || !v.trim()) return null;
  let t = v.trim();
  if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t)) t = `${t.replace(" ", "T")}Z`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) t = `${t}T00:00:00Z`;
  const n = Date.parse(t);
  return Number.isFinite(n) ? n : null;
}

function shotRowOf(a: Attrs, geometry: unknown, f: Fields): ShotRow {
  const scenes = numberOf(get(a, f, "scenes"));
  const uncounted = numberOf(get(a, f, "uncounted"));
  const pass = get(a, f, "passTime");
  const captured = text(get(a, f, "captured"));
  const rings = geometry && typeof geometry === "object" ? (geometry as { rings?: unknown }).rings : null;
  return {
    shotId: text(get(a, f, "shotId")), day: text(get(a, f, "day")).slice(0, 10), satellite: text(get(a, f, "satellite")),
    passTime: pass !== null && pass !== undefined ? momentOf(pass) : null, scenes: scenes !== null ? Math.trunc(scenes) : null,
    requestId: text(get(a, f, "requestId")), sensor: text(get(a, f, "sensor")), mode: text(get(a, f, "mode")),
    captured: ["未判定", "撮像済み", "未撮像"].includes(captured) ? captured : "未判定", uncounted: uncounted !== null ? Math.max(0, Math.trunc(uncounted)) : null,
    team: text(get(a, f, "team")), rings: Array.isArray(rings) ? (rings as number[][][]) : [],
    useStart: momentOf(get(a, f, "useStart")), useEnd: momentOf(get(a, f, "useEnd")),
  };
}

/** 読めない（MIKAGE が EsriError で止めるところ）か。取消は別。 */
const failed = (e: unknown): boolean => !(e instanceof Stopped);

/** レイヤーに要る属性があるか（MIKAGE の store._layer）。なければ E704 で止める（読む前に）。 */
async function layerWith(rec: Recorder, url: string, label: string, needed: string[]): Promise<string> {
  const info = await rec.layer(url);
  const names = new Set(Object.keys(info.fieldTypes));
  const missing = needed.filter((n) => !names.has(n));
  if (missing.length) throw new ReadError(`${label}に必要な項目なし（管理者に連絡: ${missing.join("・")}）`, "EsriError", "E704");
  return info.objectIdField;
}

// ---- 依頼の台帳・チーム ----

/** 台帳の依頼（名前・ID の順。MIKAGE の load_requests）。 */
export async function loadRequests(rec: Recorder, store: StoreConfig, where = "1=1"): Promise<ImagingRequest[]> {
  const f = store.fields;
  const oid = await layerWith(rec, store.url, store.label, [f.id]);
  const rows = await rec.queryAll(store.url, where || "1=1", "*", true, {}, 50_000);
  return requestOrder(rows.map((x) => requestOf(x.attributes ?? {}, x.geometry, f, oid)).filter((r): r is ImagingRequest => r !== null));
}

/** チームの表（MIKAGE の read_groups: 読めなくても止めない）。 */
export async function readGroups(rec: Recorder, store: StoreConfig): Promise<void> {
  if (!store.groups) return;
  try {
    const info = await rec.layer(store.groups);
    if (!(store.groupFields.name in info.fieldTypes)) return;
    await rec.queryAll(store.groups, "1=1", "*", false, {}, 10_000);
  } catch (e) {
    if (!failed(e)) throw e;
  }
}

// ---- 出力履歴・撮像の範囲 ----

/** 出力履歴の条件（MIKAGE の store.history_where）。 */
export function historyWhere(store: StoreConfig, o: { openRows?: boolean; first?: string; last?: string; requestIds?: readonly string[] } = {}): string {
  const hf = store.historyFields;
  const parts: string[] = [];
  if (o.openRows) {
    const { captured, result, boostDone: done } = hf;
    parts.push(`((${result} = '採用' AND (${captured} = '未判定' OR ${captured} IS NULL)) OR (${captured} = '未撮像' AND (${done} = 0 OR ${done} IS NULL)))`);
  }
  if (o.first) parts.push(`${hf.day} >= ${quote(o.first)}`);
  if (o.last) parts.push(`${hf.day} <= ${quote(o.last)}`);
  if (o.requestIds && o.requestIds.length) parts.push(`${hf.requestId} IN (${[...new Set(o.requestIds)].map(quote).join(",")})`);
  return parts.join(" AND ") || "1=1";
}

/** 出力履歴の行（要求外と依頼 ID のない行は除く。shapes なら範囲も。MIKAGE の load_history）。 */
export async function loadHistory(rec: Recorder, store: StoreConfig, where = "1=1", shapes = false): Promise<HistoryRow[]> {
  if (!store.history) return [];
  const hf = store.historyFields;
  await layerWith(rec, store.history, `${store.label} の出力履歴`, [hf.requestId, hf.day]);
  const withShapes = shapes && (await rec.layer(store.history)).geometryType === "esriGeometryPolygon";
  const rows = await rec.queryAll(store.history, where, "*", withShapes, {}, 100_000);
  const out: HistoryRow[] = [];
  for (const row of rows) {
    const a = row.attributes ?? {};
    if (!text(get(a, hf, "requestId")) || text(get(a, hf, "result")) === "要求外") continue;
    out.push(historyRowOf(a, withShapes ? row.geometry : null, hf));
  }
  return out;
}

/** 条件に合う撮像の範囲（MIKAGE の load_shots_where）。 */
export async function loadShotsWhere(rec: Recorder, store: StoreConfig, where: string, geometry = false): Promise<ShotRow[]> {
  if (!store.shots) return [];
  const sf = store.shotFields;
  await layerWith(rec, store.shots, `${store.label} の撮像の範囲`, [sf.shotId, sf.day]);
  const rows = await rec.queryAll(store.shots, where, "*", geometry, {}, 200_000);
  return rows.map((x) => shotRowOf(x.attributes ?? {}, x.geometry, sf));
}

const shotDaysWhere = (store: StoreConfig, first: string, last: string): string =>
  `${store.shotFields.day} >= ${quote(first)} AND ${store.shotFields.day} <= ${quote(last)}`;

// ---- 撮像済み・撮像待ちの範囲（covered.py） ----

/** 1 つの条件で聞く依頼の数（covered.IDS_PER_QUERY）。 */
const COVERED_IDS = 100;

const ALNUM = /[\p{L}\p{N}]/u;
const words = (s: unknown): string => [...String(s ?? "").toLowerCase()].map((ch) => (ALNUM.test(ch) ? ch : " ")).join("").split(/\s+/).filter(Boolean).join(" ");

/** 画像のセンサーの値が衛星のものか（MIKAGE の plan.names.names_satellite）。 */
export function namesSatellite(value: unknown, names: Set<string>, written: readonly unknown[] = []): boolean {
  const s = plain(value);
  if (!s) return false;
  if (names.has(s)) return true;
  const w = words(value);
  for (const x of written) {
    const ww = words(x);
    if (ww && (w === ww || w.startsWith(`${ww} `))) {
      const rest = w.slice(ww.length).split(" ").filter(Boolean);
      if (!(rest.length && /\p{Nd}/u.test(ww[ww.length - 1]) && /\p{L}/u.test(rest[0][0]) && rest[0].length === 1)) return true;
    }
  }
  for (const n of names) if (n && s.startsWith(n) && s.length > n.length && /\p{L}/u.test(n[n.length - 1]) && /^\p{Nd}+$/u.test(s.slice(n.length))) return true;
  return false;
}

/** 行に数える画像（MIKAGE の follow.fitting_images）。 */
function fittingImages(found: Feature[], sensor: string, row: HistoryRow, req: ImagingRequest, names: SatelliteNames): Feature[] {
  if (!(req.satellites.length || req.series.length)) return found;
  const want = names.expand(row.satellite, ...req.satellites, ...req.series);
  if (!want.size) return found;
  const written = [row.satellite, ...req.satellites, ...req.series];
  return found.filter((f) => namesSatellite((f.attributes ?? {})[sensor], want, written));
}

/** 画像の ID（id の属性、なければオブジェクト ID。MIKAGE の follow.image_id_of）。 */
function imageIdOf(f: Feature, catalog: CatalogConfig): string {
  const a = f.attributes ?? {};
  const idField = catalog.fields.id;
  let value = idField ? a[idField] : undefined;
  if (value === null || value === undefined) value = ["OBJECTID", "objectid", "FID"].map((k) => a[k]).find((v) => v !== null && v !== undefined) ?? "";
  return String(value);
}

/** 依頼の撮像済みの画像を聞く（MIKAGE の covered.taken_outlines の読み込み）。 */
async function takenReads(rec: Recorder, catalog: CatalogConfig, req: ImagingRequest, rows: HistoryRow[], names: SatelliteNames): Promise<void> {
  const own = rows.filter((r) => r.result === "採用" && r.captured === "撮像済み");
  if (!own.length || !req.rings.length) return;
  const acquired = catalog.fields.acquired;
  if (!acquired) throw new ReadError(`${catalog.label}に撮像日時の項目なし（管理者に連絡: fields.acquired）`, "EsriError", "E704");
  const types = (await rec.layer(catalog.url)).fieldTypes;
  const sensor = catalog.fields.sensor;
  const like = await textSample(rec, catalog.url, acquired, types[acquired], catalog.where);
  const area = JSON.stringify({ rings: esriRings(req.rings), spatialReference: { wkid: 4326 } });
  const seen = new Set<string>();
  const ask = async (where: string, spatial: boolean): Promise<Feature[]> => {
    const params: Record<string, string> = { where, outFields: "*", returnGeometry: "true", outSR: "4326" };
    if (spatial) Object.assign(params, { geometry: area, geometryType: "esriGeometryPolygon", inSR: "4326", spatialRel: "esriSpatialRelIntersects" });
    const a = await rec.askQuery(`${catalog.url}/query`, params);
    return (Array.isArray(a.features) ? a.features : []) as Feature[];
  };
  const byDay = new Map<string, HistoryRow[]>();
  for (const r of own) {
    if (!byDay.has(r.day)) byDay.set(r.day, []);
    byDay.get(r.day)!.push(r);
  }
  for (const day of [...byDay.keys()].sort()) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const [first, last] = dayBounds(day);
    const where = [betweenCondition(acquired, types[acquired], first, last, like, catalog.zone), ...(catalog.where ? [`(${catalog.where})`] : [])].join(" AND ");
    const found = await ask(where, true);
    for (const r of byDay.get(day)!) for (const f of sensor ? fittingImages(found, sensor, r, req, names) : found) seen.add(imageIdOf(f, catalog));
  }
  // 行が名指しする画像のうち、日の問い合わせに出なかったもの（手でほかの日の画像につないだもの）
  const named = [...new Set(own.map((r) => r.imageId).filter((x) => x && !seen.has(x)))].sort();
  if (!named.length) return;
  let where = "";
  const idField = catalog.fields.id;
  if (idField) {
    const kind = types[idField] ?? "";
    const numeric = ["esriFieldTypeInteger", "esriFieldTypeSmallInteger", "esriFieldTypeOID", "esriFieldTypeDouble"].includes(kind);
    const values = named.filter((v) => !numeric || isPyFloat(v));
    const listed = values.map((v) => (numeric ? v : quote(v))).join(",");
    where = values.length ? `${idField} IN (${listed})` : "";
  } else {
    const values = named.filter((v) => /^\p{Nd}+$/u.test(v));
    where = values.length ? `OBJECTID IN (${values.join(",")})` : "";
  }
  if (where) {
    try {
      await ask(where, false);
    } catch (e) {
      if (!failed(e)) throw e;
    }
  }
}

/** Python の float(text) が読めるか。 */
const isPyFloat = (t: string): boolean => {
  const s = t.trim().replace(/_/g, "");
  return /^[+-]?((\d+\.?\d*|\.\d+)(e[+-]?\d+)?|inf(inity)?|nan)$/i.test(s);
};

/** 撮像済み・撮像待ちの範囲の読み込み（MIKAGE の covered.read_covered）。 */
export async function readCovered(rec: Recorder, store: StoreConfig, catalog: CatalogConfig | null, requests: ImagingRequest[], day: Day,
  history: HistoryRow[], names: SatelliteNames): Promise<void> {
  const [first, last] = dayBounds(day);
  const want = new Map(requests.filter((r) => subtracts(r) && r.status === "有効" && Number.isFinite(r.start) && Number.isFinite(r.end)
    && r.start <= last && r.end >= first).map((r) => [r.id, r]));
  if (!want.size || !store.history) return;
  // 撮像待ち: 前の日に出してまだ照合していない行の撮像の範囲
  const rows = history.filter((r) => {
    const req = want.get(r.requestId);
    return req !== undefined && subtracts(req) && r.result === "採用" && (r.captured === "" || r.captured === "未判定")
      && r.adoption !== "不採用" && Boolean(r.day) && r.day < day;
  });
  const ids = [...new Set(rows.map((r) => r.shotId).filter(Boolean))].sort();
  if (ids.length && store.shots) {
    try {
      for (let i = 0; i < ids.length; i += COVERED_IDS) {
        await loadShotsWhere(rec, store, `${store.shotFields.shotId} IN (${ids.slice(i, i + COVERED_IDS).map(quote).join(",")})`, true);
      }
    } catch (e) {
      if (!failed(e)) throw e;
    }
  }
  // 撮像済み: まだ有効な依頼の撮像済みの行と、その画像
  if (catalog === null) return;
  const hf = store.historyFields;
  const keys = [...want.keys()].sort();
  const settled = new Map<string, HistoryRow[]>();
  try {
    for (let i = 0; i < keys.length; i += COVERED_IDS) {
      const where = `(${historyWhere(store, { requestIds: keys.slice(i, i + COVERED_IDS) })}) AND ${hf.captured} = '撮像済み'`;
      for (const r of await loadHistory(rec, store, where)) {
        if (!settled.has(r.requestId)) settled.set(r.requestId, []);
        settled.get(r.requestId)!.push(r);
      }
    }
  } catch (e) {
    if (!failed(e)) throw e;
    return;
  }
  for (const [rid, got] of settled) {
    try {
      await takenReads(rec, catalog, want.get(rid)!, got, names);
    } catch (e) {
      if (!failed(e)) throw e;
    }
  }
}

// ---- 前回の撮り方（geometry.py） ----

/** 前回の撮り方を見る日数と、1 つの条件で聞く数（geometry.LOOK_BACK_DAYS・IDS_PER_QUERY）。 */
const LOOK_BACK_DAYS = 120;
const LOOK_IDS = 200;

/** 定点の依頼の前回の撮像済みの行と、その撮像の範囲（MIKAGE の read_last_looks の読み込み）。 */
export async function readLastLooks(rec: Recorder, store: StoreConfig, requests: ImagingRequest[], day: Day): Promise<void> {
  const ids = lookWanted(requests, day).map((r) => r.id);
  if (!ids.length || !store.sameGeometry || !store.history || !store.shots) return;
  const hf = store.historyFields;
  const sf = store.shotFields;
  const first = addDays(day, -LOOK_BACK_DAYS);
  const last = addDays(day, -1);
  const rows: HistoryRow[] = [];
  for (let i = 0; i < ids.length; i += LOOK_IDS) {
    const where = `${historyWhere(store, { first, last, requestIds: ids.slice(i, i + LOOK_IDS) })} AND ${hf.captured} = '撮像済み' AND ${hf.shotId} IS NOT NULL`;
    rows.push(...(await loadHistory(rec, store, where)));
  }
  const shotIds = [...new Set(rows.map((r) => r.shotId).filter(Boolean))].sort();
  for (let i = 0; i < shotIds.length; i += LOOK_IDS) {
    await loadShotsWhere(rec, store, `${sf.shotId} IN (${shotIds.slice(i, i + LOOK_IDS).map(quote).join(",")})`);
  }
}

// ---- 年間撮像上限（quota.py・shares.py） ----

/** 依頼の ID を一度に聞く数（quota.IDS_PER_QUERY）。 */
const QUOTA_IDS = 500;

/** 年間撮像上限・チームの配分・その年の撮像の範囲と出力履歴（MIKAGE の read_quota_data の読み込み）。 */
export async function readQuotaData(rec: Recorder, store: StoreConfig, days: Day[]): Promise<void> {
  if (!store.quotas) return;
  const f = store.quotaFields;
  const info = await rec.layer(store.quotas);
  if (!(f.sensor in info.fieldTypes)) throw new ReadError(`年間撮像上限の表に必要な項目なし（管理者に連絡: ${f.sensor}）`, "EsriError", "E704");
  const quotaRows = await rec.queryAll(store.quotas, "1=1", "*", false, {}, 10_000);
  const quotas = quotasOf(quotaRows.map((x) => x.attributes ?? {}), f, [], info.objectIdField);
  if (!quotas.length || !days.length) return;
  // チームの配分とチームの木（読めなくても上限は使う）
  let shares = 0;
  if (store.shares) {
    const sf = store.shareFields;
    try {
      await layerWith(rec, store.shares, "チームの配分の表", [sf.sensor, sf.team, sf.yearStart]);
      const rows = await rec.queryAll(store.shares, "1=1", "*", false, {}, 20_000);
      shares = sharesOf(rows.map((x) => x.attributes ?? {}), sf, [], (await rec.layer(store.shares)).objectIdField).length;
      if (shares && store.groups) await readGroups(rec, store);
    } catch (e) {
      if (!failed(e)) throw e;
      shares = 0;
    }
  }
  if (!store.shots) return;
  const windows = quotas.flatMap((q) => days.map((d) => windowOf(d, q.startMonth)));
  const first = windows.map((w) => w.first).sort()[0];
  const last = windows.map((w) => addDays(w.end, -1)).sort().reverse()[0];
  const shots = await loadShotsWhere(rec, store, shotDaysWhere(store, first, last));
  const open = shots.filter((s) => s.captured !== "撮像済み" && s.captured !== "未撮像");
  if (open.length && store.history) {
    const hf = store.historyFields;
    const a = open.map((s) => s.day).sort()[0];
    const b = open.map((s) => s.day).sort().reverse()[0];
    await loadHistory(rec, store, `${hf.day} >= ${quote(a)} AND ${hf.day} <= ${quote(b)} AND ${hf.shotId} IS NOT NULL AND ${hf.shotId} <> ''`);
  }
  if (shares) {
    const ids = [...new Set(shots.filter((s) => !s.team && s.requestId).map((s) => s.requestId))].sort();
    const fid = store.fields.id;
    try {
      for (let i = 0; i < ids.length; i += QUOTA_IDS) await loadRequests(rec, store, `${fid} IN (${ids.slice(i, i + QUOTA_IDS).map(quote).join(",")})`);
    } catch (e) {
      if (!failed(e)) throw e;
    }
  }
}

// ---- 前後の日の撮像（use_time.py） ----

/** 前後の日の撮像の範囲（使用時間つき）と、その出力履歴（MIKAGE の read_other_uses の読み込み）。 */
export async function readOtherUses(rec: Recorder, store: StoreConfig, day: Day): Promise<void> {
  if (!store.shots) return;
  const a = addDays(day, -1);
  const b = addDays(day, 1);
  const shots = (await loadShotsWhere(rec, store, shotDaysWhere(store, a, b)))
    .filter((s) => s.day !== day && s.useStart !== null && s.useEnd !== null && s.useEnd >= s.useStart);
  if (!shots.length || !store.history) return;
  const hf = store.historyFields;
  // どの撮像を数えるかはツールが決める（ここは読むだけ）
  await loadHistory(rec, store, `${hf.day} >= ${quote(a)} AND ${hf.day} <= ${quote(b)} AND ${hf.shotId} IS NOT NULL AND ${hf.shotId} <> ''`);
}

// ---- 1 日分 ----

/** 1 日の計算が読むものを読む（MIKAGE の gather_day の読み込みの順。台帳とまだ追う出力履歴が読めなければ止める）。 */
export async function readDay(rec: Recorder, o: {
  store: StoreConfig; catalog: CatalogConfig | null; day: Day; names: SatelliteNames; useTimeLimited: boolean;
}): Promise<DayReads> {
  const { store, day } = o;
  const requests = await loadRequests(rec, store);
  await readGroups(rec, store);
  const history = store.history ? await loadHistory(rec, store, historyWhere(store, { openRows: true }), true) : [];
  // ここからは読めなくても計算は続く（MIKAGE と同じところで）。同じサーバーへの同時の要求は esri が 4 つまでにする
  const steps: Promise<void>[] = [];
  if (store.history) steps.push(readCovered(rec, store, o.catalog, requests, day, history, o.names ?? NO_NAMES).catch((e) => { if (!failed(e)) throw e; }));
  if (store.sameGeometry) steps.push(readLastLooks(rec, store, requests, day).catch((e) => { if (!failed(e)) throw e; }));
  if (store.quotas) steps.push(readQuotaData(rec, store, [day]).catch((e) => { if (!failed(e)) throw e; }));
  if (store.shots && o.useTimeLimited) steps.push(readOtherUses(rec, store, day).catch((e) => { if (!failed(e)) throw e; }));
  const done = await Promise.allSettled(steps);
  const stop = done.find((x): x is PromiseRejectedResult => x.status === "rejected");
  if (stop) throw stop.reason;
  return { requests, history };
}
