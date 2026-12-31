// Esri の表を読む（query だけ。書き込みはしない）。MIKAGE の analysis.py の read_esri・esri.py の query_all と同じ決まり。
import { located } from "./aoi";
import * as cache from "./cache";
import { AnalysisError, Column, localText } from "./engine";
import { SHAPE, fold } from "./text";
import { COLUMN_TITLES, type Words, rowSays } from "../core/classification";
import type { Shown } from "../core/name-links";
import { pushAll } from "../many";
import { project, readThisSession, workTable } from "../work/store";

/** 1 回の IN (…) に入れる値の数（Oracle は 1,000 まで）。 */
export const CHUNK = { size: 500 };

export class EsriFailure extends Error {
  code: number | string;
  /** サインイン・つながらない: 読み方を変えても直らない。 */
  fatal: boolean;
  constructor(message: string, code: number | string = 0, fatal = false) {
    super(message);
    this.code = code;
    this.fatal = fatal;
  }
}
export class TooManyError extends EsriFailure {
  constructor(message: string) {
    super(message, "E_TOO_MANY", true);
  }
}
export class Cancelled extends EsriFailure {
  constructor() {
    super("取消", "E_CANCEL", true);
  }
}

/** レイヤーが自分について言うこと。 */
export class LayerInfo {
  raw: Record<string, any>;
  constructor(raw: Record<string, any>) {
    this.raw = raw || {};
  }
  get fields(): Record<string, any>[] {
    return (Array.isArray(this.raw.fields) ? this.raw.fields : []).filter((f: any) => f && typeof f === "object" && typeof f.name === "string");
  }
  get fieldTypes(): Map<string, string> {
    return new Map(this.fields.map((f) => [f.name as string, String(f.type ?? "")]));
  }
  get objectIdField(): string {
    const oid = this.raw.objectIdField;
    if (typeof oid === "string" && oid) return oid;
    return this.fields.find((f) => f.type === "esriFieldTypeOID")?.name ?? "OBJECTID";
  }
  get maxRecordCount(): number {
    const n = this.raw.maxRecordCount;
    return typeof n === "number" && n > 0 ? n : 0;
  }
  get paging(): boolean {
    return Boolean(this.raw.advancedQueryCapabilities?.supportsPagination);
  }
  get geometryType(): string {
    return typeof this.raw.geometryType === "string" ? this.raw.geometryType : "";
  }
  /** 点だけのレイヤー（1 行に 1 点）。 */
  get points(): boolean {
    return this.geometryType === "esriGeometryPoint";
  }
  /** 形が高さ（Z）を持つ。 */
  get hasZ(): boolean {
    return this.raw.hasZ === true;
  }
}

/** サーバーへの道（ブラウザでは core/esri.ts の esri()、テストでは偽のサーバー）。 */
export interface Client {
  /** レイヤーの情報。refresh: 直近（1 分）に聞いたもの以外は聞き直す。 */
  layer(url: string, refresh?: boolean): Promise<LayerInfo>;
  /** JSON の答え。サーバーの誤りは EsriFailure。 */
  ask(url: string, params: Record<string, string>): Promise<Record<string, any>>;
  /** キャッシュのキーに入れるトークン（サインインが変われば別）。 */
  tokenOf(url: string): string;
  /** 開いている作業データを使わず、サーバーに聞く（「最新にする」・作業データの保存）。 */
  ignoreWork?: boolean;
  /** 名前の列（小文字）が、読むと横の ID の行のいまの名前になるか（core/name-links.ts。前もって分からない列は null）。 */
  shown?(url: string, columns: string[]): Promise<Map<string, Shown | null>>;
  /** 失敗した問いを、ほかの読み方でやり直すとき（失敗として監査ログに残さない）。 */
  again?(url: string, error: unknown): void;
}

export type Feature = { attributes?: Record<string, any>; geometry?: any };

/** 問い合わせられる表。 */
export interface Table {
  name: string;
  title: string;
  /** 設定ファイルの表の種類（TBL_… の基の名前）。 */
  kind: string;
  url: string;
  /** 設定ファイルの where（分析の条件にいつも足す）。 */
  where: string | null;
  /** 役割 → 属性名。 */
  roles: Record<string, string>;
  /** 画像カタログの機密区分の言い方（設定ファイルの securityLevel）。 */
  words?: Words;
  /** 形状があるか（読むまで null）。 */
  spatial: boolean | null;
  /** 列（読んだ・レイヤーの情報を聞いたあと）。 */
  columns: Column[];
  /** 設定ファイルのどこか（例 observationStores[0].url）。 */
  at?: string;
  /** 設定ファイルの analysisTables の表（MIKAGE の表の定義にないもの。データベースのビューなど）。 */
  extra?: boolean;
}

export function roleOf(table: Table, column: string): string {
  for (const [role, name] of Object.entries(table.roles)) if (typeof name === "string" && name.toLowerCase() === column.toLowerCase()) return role;
  return "";
}

/** 日時の属性の型（日付・日付のみ・時差つき日時）。 */
const DATE_FIELDS = new Set(["esrifieldtypedate", "esrifieldtypedateonly", "esrifieldtypetimestampoffset"]);

export function esriType(fieldType: string): "INTEGER" | "REAL" | "TEXT" {
  const t = (fieldType || "").toLowerCase();
  if (["esrifieldtypeoid", "esrifieldtypeinteger", "esrifieldtypesmallinteger", "esrifieldtypebiginteger"].includes(t)) return "INTEGER";
  if (t === "esrifieldtypedouble" || t === "esrifieldtypesingle") return "REAL";
  return "TEXT";
}

/** レイヤーの属性から表の列（SQLite が持てるもの。形状・BLOB・ラスターは除く）。 */
export function esriColumns(table: Table, fields: Record<string, any>[]): Column[] {
  const out: Column[] = fields
    .filter((f) => !["esrifieldtypegeometry", "esrifieldtypeblob", "esrifieldtyperaster"].includes(String(f.type ?? "").toLowerCase()))
    .map((f) => ({ name: f.name, type: esriType(f.type), role: roleOf(table, f.name), alias: String(f.alias || ""), oid: String(f.type ?? "").toLowerCase() === "esrifieldtypeoid",
      ...(DATE_FIELDS.has(String(f.type ?? "").toLowerCase()) ? { date: true } : {}) }));
  // 外部の画像カタログの対比表で振り分けた区分の列（カタログの元の列はそのまま）
  const there = new Set(out.map((c) => c.name.toLowerCase()));
  for (const [name, part] of rowSays(table)?.made ?? []) {
    if (!there.has(name.toLowerCase())) out.push({ name, type: "TEXT", role: roleOf(table, name), alias: COLUMN_TITLES[part], oid: false });
  }
  return out;
}

export const shapeColumn = (): Column => ({ name: SHAPE, type: "TEXT", role: "", alias: "形状（WKT）", oid: false });

// ---- 人が書く条件 -----------------------------------------------------------------------------

const CONDITION_TOKEN = /'(?:[^']|'')*'|"(?:[^"]|"")*"|--|\/\*|;|[()]|['"]/g;

/** 人が書いた条件を、設定ファイルの where と括弧で AND できない理由（なければ null）。 */
export function conditionProblem(text: string): string | null {
  let depth = 0;
  for (const m of (text || "").matchAll(CONDITION_TOKEN)) {
    const t = m[0];
    if (t === "'" || t === '"') return "引用符（' または \"）の閉じ忘れ";
    if (t === "(") depth++;
    else if (t === ")") {
      depth--;
      if (depth < 0) return "閉じ括弧 ) が開き括弧より多い";
    } else if (t === "--" || t === "/*") return "コメント（-- や /*）は使用不可";
    else if (t === ";") return "; は使用不可（条件は 1 つの式）";
  }
  return depth ? "括弧 ( の閉じ忘れ" : null;
}

export function ownCondition(text: string): string {
  const problem = conditionProblem(text);
  if (problem) throw new EsriFailure(`条件は使用不可: ${problem}（${text.trim()}）`);
  return `(${text.trim()})`;
}

// ---- すべての地物 -----------------------------------------------------------------------------

export interface QueryOptions {
  outFields?: string;
  geometry?: boolean;
  limit?: number;
  page?: number;
  cancelled?: () => boolean;
}

const tooMany = (limit: number) => new TooManyError(`件数が上限（${limit.toLocaleString("en-US")} 件）を超過。条件で絞り込んで再取得`);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * where に合う地物すべて（geometry なら WGS 84）。ページを使えるレイヤーは OBJECTID の順に、前のページの最後の OBJECTID より後を
 * 聞く（resultOffset はうしろのページほど遅い）。使えなければ ID を先に聞き、maxRecordCount ずつ。limit を超えれば TooManyError。
 */
export async function queryAll(client: Client, url: string, where: string, opt: QueryOptions = {}): Promise<Feature[]> {
  const info = await client.layer(url);
  const outFields = opt.outFields ?? "*";
  const limit = opt.limit ?? 1_000_000;
  // 条件に AOI を囲む四角があれば、問いの geometry に（sql/aoi.ts）
  const from = located(where || "1=1", info.points);
  const params: Record<string, string> = { ...from, outFields, returnGeometry: opt.geometry ? "true" : "false" };
  if (opt.geometry) params.outSR = "4326";
  // 形の高さ（Z）は 3D マップが使う。Z のないレイヤーには書かない（問いを変えない）
  if (opt.geometry && info.hasZ) params.returnZ = "true";
  const page = opt.page ?? 2000;
  const size = Math.max(1, Math.min(page, info.maxRecordCount || page));
  const check = () => {
    if (opt.cancelled?.()) throw new Cancelled();
  };
  if (info.paging) {
    const oid = info.objectIdField;
    const wanted = new Set(outFields.split(",").map((n) => n.trim().toUpperCase()));
    if (wanted.has("*") || wanted.has(oid.toUpperCase())) return pagesAfter(client, url, params, oid, size, limit, check);
    return pagesFrom(client, url, { ...params, orderByFields: oid }, 0, size, limit, check);
  }
  const ids = ((await client.ask(`${url}/query`, { ...from, returnIdsOnly: "true" })).objectIds || []).filter(isNum).sort((a: number, b: number) => a - b);
  if (ids.length > limit) throw tooMany(limit);
  const out: Feature[] = [];
  for (let i = 0; i < ids.length; i += size) {
    check();
    const r = await client.ask(`${url}/query`, { ...params, objectIds: ids.slice(i, i + size).map((n: number) => String(Math.trunc(n))).join(",") });
    out.push(...(r.features || []));
  }
  return out;
}

async function pagesAfter(client: Client, url: string, base: Record<string, string>, oid: string, size: number, limit: number,
  check: () => void): Promise<Feature[]> {
  const where = base.where;
  const params = { ...base, orderByFields: oid };
  const out: Feature[] = [];
  let last: number | null = null;
  const after = (n: number | null) => (n === null ? where : ["", "1=1"].includes(where.trim()) ? `${oid} > ${n}` : `(${where}) AND ${oid} > ${n}`);
  for (;;) {
    check();
    const r = await client.ask(`${url}/query`, { ...params, where: after(last), resultRecordCount: String(size) });
    const features: Feature[] = r.features || [];
    out.push(...features);
    const more = Boolean(r.exceededTransferLimit) || features.length >= size;
    const ids = features.map((f) => attribute(f, oid)).filter(isNum);
    if (!features.length || !more) break;
    if (!ids.length || (last !== null && Math.max(...ids) <= last)) {
      // 続きを決める OBJECTID がない（順でない）: 残りは位置で読む。
      pushAll(out, await pagesFrom(client, url, { ...params, where }, out.length, size, limit, check));
      break;
    }
    last = Math.trunc(Math.max(...ids));
    if (out.length >= limit) {
      const probe = await client.ask(`${url}/query`, { ...params, where: after(last), resultRecordCount: "1" });
      if ((probe.features || []).length) throw tooMany(limit);
      break;
    }
  }
  if (out.length > limit) throw tooMany(limit);
  return out;
}

async function pagesFrom(client: Client, url: string, params: Record<string, string>, start: number, size: number, limit: number,
  check: () => void): Promise<Feature[]> {
  const out: Feature[] = [];
  let offset = start;
  for (;;) {
    check();
    const r = await client.ask(`${url}/query`, { ...params, resultOffset: String(offset), resultRecordCount: String(size) });
    const features: Feature[] = r.features || [];
    out.push(...features);
    const more = Boolean(r.exceededTransferLimit) || features.length >= size;
    if (!features.length || !more) break;
    offset += features.length;
    if (offset >= limit) {
      const probe = await client.ask(`${url}/query`, { ...params, resultOffset: String(offset), resultRecordCount: "1" });
      if ((probe.features || []).length) throw tooMany(limit);
      break;
    }
  }
  if (start + out.length > limit) throw tooMany(limit);
  return out;
}

function attribute(f: Feature, name: string): unknown {
  const a = f.attributes || {};
  if (name in a) return a[name];
  const k = Object.keys(a).find((x) => x.toLowerCase() === name.toLowerCase());
  return k === undefined ? undefined : a[k];
}

// ---- 形状 -------------------------------------------------------------------------------------

const ringArea = (ring: number[][]) => ring.slice(0, -1).reduce((s, a, i) => s + a[0] * ring[i + 1][1] - ring[i + 1][0] * a[1], 0) / 2;
const coords = (points: number[][]) => points.map((p) => `${Number(p[0])} ${Number(p[1])}${p.length > 2 ? ` ${p[2]}` : ""}`).join(", ");
const zNumber = (v: unknown): number | null => {
  const z = typeof v === "string" && v.trim() ? Number(v) : v;
  return isNum(z) ? Math.round(z * 1000) / 1000 : null;
};

/**
 * 形の頂点の高さ（Z）をそろえる（部分ごとに [x, y] か [x, y, z]）。Z のない形・どの頂点も 0 の形（Z を使っていないレイヤー）は
 * [x, y] だけ。一部の頂点だけ Z がないときは、前（はじめの頂点は次）の頂点の Z。
 */
function withZ(parts: number[][][]): { parts: number[][][]; z: string } {
  const all = parts.flat().map((p) => zNumber(p[2]));
  if (!all.some((z) => z)) return { parts: parts.map((r) => r.map((p) => [p[0], p[1]])), z: "" };
  let last = all.find((z) => z !== null)!;
  let i = 0;
  return { parts: parts.map((r) => r.map((p) => [p[0], p[1], (last = all[i++] ?? last)])), z: "Z " };
}

/** Esri JSON の形状を WKT に（点・マルチポイント・線・面。時計回りの輪が外側、ほかは穴。高さがあれば POINT Z (…) など）。 */
export function esriWkt(g: any): string | null {
  if (!g || typeof g !== "object") return null;
  try {
    if ("x" in g && "y" in g) {
      if (!isNum(g.x) || !isNum(g.y)) return null;
      const { parts, z } = withZ([[[g.x, g.y, g.z]]]);
      return `POINT ${z}(${coords(parts[0])})`;
    }
    if (Array.isArray(g.points) && g.points.length) {
      const { parts, z } = withZ([g.points]);
      return `MULTIPOINT ${z}(${parts[0].map((p) => `(${coords([p])})`).join(", ")})`;
    }
    if (Array.isArray(g.paths) && g.paths.length) {
      const { parts: paths, z } = withZ(g.paths.filter((p: number[][]) => p.length >= 2));
      if (paths.length === 1) return `LINESTRING ${z}(${coords(paths[0])})`;
      return paths.length ? `MULTILINESTRING ${z}(${paths.map((p) => `(${coords(p)})`).join(", ")})` : null;
    }
    if (Array.isArray(g.rings) && g.rings.length) {
      const polygons: number[][][][] = [];
      const { parts: outlines, z } = withZ((g.rings as number[][][]).filter((r) => r.length >= 4));
      for (const ring of outlines) {
        if (ringArea(ring) <= 0 || !polygons.length) polygons.push([ring]);
        else polygons[polygons.length - 1].push(ring);
      }
      if (!polygons.length) return null;
      const parts = polygons.map((rings) => `(${rings.map((r) => `(${coords(r)})`).join(", ")})`);
      return parts.length === 1 ? `POLYGON ${z}${parts[0]}` : `MULTIPOLYGON ${z}(${parts.join(", ")})`;
    }
  } catch {
    return null;
  }
  return null;
}

// ---- 表を読む ---------------------------------------------------------------------------------

export interface ReadOptions {
  shape?: boolean;
  limit?: number;
  cancelled?: () => boolean;
  /** サーバーへ送る Esri の WHERE（読み込み計画）。 */
  pushed?: string[];
  /** 位置の結合キーの四角の印（aoi.ts の nearMark）。サーバーが受け付けなければ、これだけ外して読む（notes に placeless）。 */
  near?: string[];
  /** 結合キー: 値（Esri の書き方）と、そのいくつかの値の条件。その行だけ読む。 */
  key?: [among: (values: string[]) => string, values: string[]] | null;
  /** 何をしたかのメモ（fallback・cache:<秒>・read）。 */
  notes?: string[];
  /** 読む列（fold した名前。OBJECTID はいつも）。null は全部。 */
  fields?: Set<string> | null;
  cacheMinutes?: number;
}

/**
 * Esri の表の列と行（設定ファイルの where と、読み込み条件 where の両方を使う）。pushed・key・fields をサーバーが受け付けなければ、
 * それなしで読み直す（notes に fallback）。
 */
export async function readEsri(client: Client, table: Table, where: string, opt: ReadOptions = {}): Promise<{ columns: Column[]; rows: unknown[][] }> {
  const limit = opt.limit ?? 100_000;
  const notes = opt.notes ?? [];
  // 作業データにある表は、サーバーに聞かずに作業データの行（読み込み条件・結合キーは SQLite・SPARQL の側で効く）
  const saved = client.ignoreWork ? null : workTable(table);
  if (saved) {
    if (saved.rows.length > limit) throw new AnalysisError(`${table.name}: 作業データの行が上限（${limit.toLocaleString("en-US")} 行）を超過`, "E_TOO_MANY");
    notes.push("work");
    const got = project(saved, opt.fields ?? null, Boolean(opt.shape));
    table.spatial = Boolean(saved.info.geometryType);
    table.columns = saved.columns.filter((c) => c.name.toUpperCase() !== SHAPE || opt.shape);
    return got;
  }
  const clauses = table.where && table.where.trim() ? [`(${table.where})`] : [];
  if (where && where.trim()) {
    try {
      clauses.push(ownCondition(where));
    } catch (e) {
      throw new AnalysisError(`${table.name} の読み込み条件: ${(e as Error).message}`);
    }
  }
  let info: LayerInfo;
  let columns: Column[];
  let full: Column[];
  let features: Feature[];
  let drawn = false;
  let said: ReturnType<typeof rowSays> = null;
  try {
    info = await client.layer(table.url, true);
    full = esriColumns(table, info.fields);
    drawn = Boolean(info.geometryType) && Boolean(opt.shape) && !full.some((c) => c.name.toUpperCase() === SHAPE);
    if (drawn) full.push(shapeColumn());
    const fields = opt.fields ?? null;
    columns = fields === null ? full : full.filter((c) => fields.has(fold(c.name)) || c.oid);
    said = rowSays(table);
    let out: string[] | null = null;
    if (columns.length < full.length) {
      const own = new Map([...info.fieldTypes.keys()].map((n) => [n.toLowerCase(), n]));
      out = columns.filter((c) => !(drawn && c.name === SHAPE) && own.has(c.name.toLowerCase())).map((c) => c.name);
      if (columns.some((c) => said?.columns.has(c.name.toLowerCase()))) {
        for (const n of said!.reads.map((x) => own.get(x.toLowerCase()))) if (n && !out.includes(n)) out.push(n);
      }
      const oid = info.objectIdField;
      if (!out.includes(oid) && info.fieldTypes.has(oid)) out.push(oid);
    }
    const pushed = opt.pushed ?? [];
    const near = (opt.near ?? []).map((p) => `(${p})`);
    const read = (places: string[]) => esriFeatures(client, table, info, [...clauses, ...pushed.map((p) => `(${p})`)], opt.key ?? null,
      drawn && columns.some((c) => c.name === SHAPE), limit, opt.cancelled, out, opt.cacheMinutes ?? 0, notes, places);
    try {
      try {
        features = await read(near);
      } catch (e) {
        if (!near.length || (e instanceof EsriFailure && e.fatal) || opt.cancelled?.()) throw e;
        client.again?.(table.url, e);
        features = await read([]);
        notes.push("placeless");
      }
    } catch (e) {
      if (e instanceof EsriFailure && e.fatal) throw e;
      if (!(pushed.length || opt.key || columns.length < full.length) || opt.cancelled?.()) throw e;
      client.again?.(table.url, e);
      columns = full;
      features = await esriFeatures(client, table, info, clauses, null, drawn, limit, opt.cancelled, null, opt.cacheMinutes ?? 0, notes);
      notes.push("fallback");
    }
  } catch (e) {
    if (e instanceof AnalysisError) throw e;
    if (e instanceof Cancelled) throw new AnalysisError("取消");
    if (e instanceof TooManyError) throw new AnalysisError(`${table.name}: ${e.message}`, e.code);
    const err = e as EsriFailure;
    throw new AnalysisError(`${table.name} の取得に失敗: ${err.message}`, err.code ?? 0);
  }
  table.spatial = Boolean(info.geometryType);
  readThisSession.add(table.name);
  const dates = new Set(info.fields.filter((f) => String(f.type ?? "").toLowerCase() === "esrifieldtypedate").map((f) => f.name as string));
  // 機密区分と情報の種類は、名前にして（core/classification.ts の rowSays）
  const says = columns.map((c) => (said?.columns.has(c.name.toLowerCase()) ? c.name.toLowerCase() : ""));
  const level = says.some(Boolean) ? said : null;
  const rows = features.map((f) => {
    const a = f.attributes || {};
    const row = level?.of((name) => attribute(f, name));
    return columns.map((c, i) => (c.name === SHAPE && drawn ? esriWkt(f.geometry) : row && says[i] ? row.get(says[i]) : dates.has(c.name) ? localText(a[c.name]) : a[c.name]));
  });
  table.columns = full;
  return { columns, rows };
}

/** 条件（と結合キーの値の塊ごと）の地物。names の属性だけ（null は全部）。near: 位置の結合キーの四角（それなしで読んだ答えを覚えていれば、そちらを使う）。 */
async function esriFeatures(client: Client, table: Table, info: LayerInfo, clauses: string[], key: ReadOptions["key"], geometry: boolean,
  limit: number, cancelled: (() => boolean) | undefined, names: string[] | null, minutes: number, notes: string[], near: string[] = []): Promise<Feature[]> {
  const wanted = names ? new Set(names.map((n) => n.toLowerCase())) : null;
  const stamp = cache.stampOf(info.raw);
  const token = client.tokenOf(table.url);
  const over = () => new TooManyError(`件数が上限（${limit.toLocaleString("en-US")} 件）を超えたため取得を中止。条件で絞り込むか、古い行を整理`);
  const query = async (list: string[]): Promise<Feature[]> => {
    const where = [...list, ...near].join(" AND ") || "1=1";
    const got = (near.length ? cache.features(table.url, list.join(" AND ") || "1=1", token, wanted, geometry, stamp, minutes) : null)
      ?? cache.features(table.url, where, token, wanted, geometry, stamp, minutes);
    if (got) {
      if (got[0].length > limit) throw over();
      notes.push(`cache:${got[1].toFixed(0)}`);
      return got[0] as Feature[];
    }
    const since = cache.mark(table.url);
    const found = await queryAll(client, table.url, where, { outFields: names ? names.join(",") : "*", geometry, limit, cancelled });
    cache.keepFeatures(table.url, where, token, wanted, geometry, stamp, found, minutes, undefined, since);
    notes.push("read");
    return found;
  };
  if (!key) return query(clauses);
  const [among, values] = key;
  const oid = info.objectIdField;
  const out = new Map<unknown, Feature>();
  // 塊は 4 つずつ並べて聞く（同じサーバーへは core/esri.ts も 4 つまでに抑える）。上限は届くたびに確かめる。
  const chunks: string[][] = [];
  for (let i = 0; i < values.length; i += CHUNK.size) chunks.push(values.slice(i, i + CHUNK.size));
  const answers: Feature[][] = [];
  const seen = new Set<unknown>();
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop && next < chunks.length) {
      const c = next++;
      if (cancelled?.()) throw new Cancelled();
      try {
        answers[c] = await query([...clauses, among(chunks[c])]);
      } catch (e) {
        stop = true;
        throw e;
      }
      answers[c].forEach((f, i) => seen.add((f.attributes || {})[oid] ?? `row:${c}:${i}`));
      if (seen.size > limit) {
        stop = true;
        throw over();
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, chunks.length) }, worker));
  answers.forEach((found, c) => {
    found.forEach((f, i) => {
      const a = f.attributes || {};
      // 2 つの塊の値が同じ行に合うこともある（大文字・小文字を問わずに比べるサーバー）。
      out.set(a[oid] !== undefined && a[oid] !== null ? a[oid] : `row:${c}:${i}`, f);
    });
  });
  let found = [...out.values()];
  // 表を全部読むときと同じ OBJECTID の順に（ORDER BY のない問いの行の順を変えない）。
  const ids = found.map((f) => (f.attributes || {})[oid]);
  if (ids.every(isNum)) found = found.map((f, i) => [ids[i] as number, f] as const).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  return found;
}
