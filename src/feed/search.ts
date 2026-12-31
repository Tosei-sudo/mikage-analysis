// 新着画像の検索をこのページで（2026-12-19 tsudo「画像カタログの検索とか回るとミカゲ側がちと重くなる」「最初のトークン取るとこ
// 以外、直接通信できないかな」）: カタログを読むのはこのページ。MIKAGE に聞くのは検索の作り（plan: 条件を WHERE と範囲にしたもの、
// カタログごと。QGIS_SKYWATCH の mikage/core/feed.py）と、見つけた画像の判読済み・画像の評価・観測記録の数（marks）だけ。
// カタログへの要求は、MIKAGE にもらったトークンで ArcGIS へ直接（届かなければ MIKAGE 経由。core/direct.ts）。
//
// 読み方は MIKAGE の画像カタログと同じ（mikage/core/catalog/search.py の search_catalog・record_of・cell_text、
// cross.py の RecordMerger）: カタログごとに新しい順に max 件まで、ページを分けて読み、グループの版の同じ画像は 1 枚にまとめ、
// 撮像日時の新しい順に max 件。サムネイル・画像ファイル・写っている地物・開く・判読済みにするのは MIKAGE（marks で渡した鍵で）。
import { MIKAGE_GONE } from "../core/mikage";
import { readFromMikage } from "../core/direct";
import { readFailed } from "../core/web-log";
import { timeText as zoneTimeText } from "../core/zone";
import { correctedAzimuth, type AzimuthRule } from "./azimuth";
import type { Conditions, Head, Review, SearchResult, Shape } from "./model";

/** 画像カタログの役割（MIKAGE の imageCatalogs の fields。カードに出す順）。 */
export const ROLES = ["id", "acquired", "registered", "systemRegistered", "sensor", "angle", "azimuth"] as const;
export type Role = (typeof ROLES)[number];
const TIME_ROLES: Role[] = ["acquired", "registered", "systemRegistered"];
/** グループのまとめ方で、空なら他の版から埋める役割（cross.py の _FILLED）。 */
const FILLED = ["geometry", "acquired", "registered", "systemRegistered", "sensor", "angle", "azimuth"] as const;

/** MIKAGE の検索の作りの、カタログ 1 つ分。 */
export interface CatalogPlan {
  label: string;
  url: string;
  /** 版のグループ（同じ画像 ID の画像を 1 枚にまとめる）。なければ空。 */
  group: string;
  /** どのページにも付ける問い（where・範囲・outFields・returnGeometry・outSR）。 */
  params: Record<string, string>;
  /** 新しい順に並べる列（撮像日時、なければ登録日時。空ならオブジェクト ID だけ）。 */
  order: string;
  objectIdField: string;
  /** 並べ替えと続き（resultOffset）を受け付けるサービス。 */
  paging: boolean;
  pageSize: number;
  fields: Record<Role, string>;
  /** 画像の場所の列（どれかに値があれば画像ファイルあり）。 */
  source: string[];
  labels: Partial<Record<Role, string>>;
  columns: { field: string; label: string }[];
  /** 方位角の手当て（設定ファイルの azimuthRules。前の MIKAGE の答えにはない）。 */
  azimuthRules?: AzimuthRule[];
  files: boolean;
  thumb: boolean;
  /** 写っている地物の表（footprintLayers）がある。 */
  sections: boolean;
}

export interface Plan {
  catalog: string;
  catalogs: CatalogPlan[];
  notes: string[];
  area: Shape | null;
  conditions: Conditions;
  /** 出す画像の数の上限（MIKAGE の MAX_IMAGES）。 */
  max: number;
  /** 個人の関心地域・地点など、どのカードにも写っている地物がありうる。 */
  personal: boolean;
}

/** MIKAGE の答え（画像 ID ごと。表がなければ null）。 */
export interface Marks {
  records: Record<string, number> | null;
  done: Record<string, number | null> | null;
  reviews: Record<string, Review | null> | null;
  notes: string[];
}

/** MIKAGE に渡す、見つけた画像（カードの鍵・判読済みに書く文字・版のオブジェクト ID・属性の指紋）。 */
export interface Found {
  key: string;
  id: string;
  catalogs: string;
  sensor: string;
  acquired: number | null;
  versions: { catalog: string; oid: number | string }[];
  stamp: string;
}

type Attrs = Record<string, unknown>;
interface Geometry {
  rings?: number[][][];
  xmin?: number;
  ymin?: number;
  xmax?: number;
  ymax?: number;
}

/** カタログの 1 件（record_of）。others: グループの他の版（まとめたとき）。 */
export interface Rec {
  attributes: Attrs;
  geometry: Geometry | null;
  id: string;
  acquired: unknown;
  registered: unknown;
  systemRegistered: unknown;
  sensor: string;
  angle: number | null;
  azimuth: number | null;
  /** 画像の場所の列に値がある。 */
  source: boolean;
  objectId: unknown;
  catalog: CatalogPlan;
  others: Rec[];
}

/** JavaScript の String と同じ（null は空）。MIKAGE の js_string。 */
export function jsString(v: unknown): string {
  return v === null || v === undefined ? "" : String(v);
}

const NAIVE = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const ISO = /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?(Z|[+-]\d{2}:?\d{2})?$/i;

/**
 * 日時の値のミリ秒（数ならそのまま、文字は ISO の日時。ゾーンのない「2026-10-01 01:23:45」は ArcGIS の書き方どおり UTC）。
 * 読めなければ null（MIKAGE の util.time_of）。
 */
export function timeOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v !== "string" || !v.trim()) return null;
  let t = v.trim();
  if (!ISO.test(t)) return null;
  if (NAIVE.test(t)) t = t.replace(" ", "T") + "Z";
  const ms = Date.parse(t.replace(" ", "T"));
  return Number.isFinite(ms) ? ms : null;
}

/** 角度（数か数の文字。ほかは null）。 */
function degrees(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i.test(v)) return Number(v);
  return null;
}

/** 画像 ID の比べ方（前後の空白・全角半角・大文字小文字を除く）。MIKAGE の catalog/cross.py の image_key。 */
export function idKey(id: string): string {
  return id.normalize("NFKC").trim().toLowerCase();
}

/** フィーチャーの役割（MIKAGE の record_of）。 */
export function recordOf(feature: { attributes?: Attrs; geometry?: Geometry | null }, c: CatalogPlan, oidField: string): Rec {
  const a: Attrs = feature.attributes ?? {};
  const get = (role: Role): unknown => (c.fields[role] ? a[c.fields[role]] ?? null : null);
  let oid: unknown = oidField ? a[oidField] ?? null : null;
  if (oid === null) oid = ["OBJECTID", "objectid", "FID"].map((k) => a[k]).find((v) => v !== null && v !== undefined) ?? null;
  const id = get("id") ?? oid;
  const sensor = get("sensor");
  return {
    attributes: a,
    geometry: feature.geometry ?? null,
    id: id === null ? "" : jsString(id),
    acquired: get("acquired"),
    registered: get("registered"),
    systemRegistered: get("systemRegistered"),
    sensor: sensor === null ? "" : jsString(sensor),
    angle: degrees(get("angle")),
    azimuth: correctedAzimuth(c.azimuthRules, degrees(get("azimuth")), a),
    source: c.source.some((n) => typeof a[n] === "string" && (a[n] as string).trim() !== ""),
    objectId: oid,
    catalog: c,
    others: [],
  };
}

/** カードの鍵: 画像 ID（グループの版と同じ比べ方）、画像 ID の列がなければカタログとオブジェクト ID。 */
export function imageKey(r: Rec): string {
  if (r.id && r.catalog.fields.id) return "id:" + idKey(r.id);
  return `oid:${r.catalog.url.replace(/\/+$/, "").toLowerCase()}#${jsString(r.objectId)}`;
}

function hasFile(r: Rec): boolean {
  return r.catalog.files && r.source;
}

const empty = (v: unknown) => v === null || v === undefined || v === "";

/**
 * 読んだ画像を 1 枚ずつに（cross.py の RecordMerger）: グループの版の同じ画像 ID は 1 件にまとめ（画像ファイルのある版、
 * 設定ファイルで先の版を表に。空の役割は他の版から埋める）、同じものを 2 度読んだら 1 件。順は最初に読んだ順。
 */
export function mergeRecords(records: Rec[], catalogs: CatalogPlan[]): Rec[] {
  const rank = new Map(catalogs.map((c, i) => [c, i] as const));
  const images = new Map<string, { shown: Rec; versions: Rec[] }>();
  for (const r of records) {
    const c = r.catalog;
    const key = c.group && r.id ? `group\u0000${c.group}\u0000${idKey(r.id)}`
      : r.objectId !== null ? `oid\u0000${c.url}\u0000${jsString(r.objectId)}`
        : `id\u0000${c.url}\u0000${r.id}\u0000${jsString(r.acquired)}`;
    const image = images.get(key);
    if (!image) {
      images.set(key, { shown: { ...r, others: [] }, versions: [r] });
      continue;
    }
    if (image.versions.some((v) => v.catalog === c)) continue;
    image.versions.push(r);
    const versions = [...image.versions].sort((x, y) =>
      Number(!hasFile(x)) - Number(!hasFile(y)) || (rank.get(x.catalog) ?? rank.size) - (rank.get(y.catalog) ?? rank.size));
    const first = versions[0];
    const shown: Rec = { ...first, others: versions.slice(1) };
    for (const name of FILLED) {
      const v = versions.find((x) => !empty(x[name]));
      (shown as unknown as Record<string, unknown>)[name] = v ? v[name] : first[name];
    }
    image.shown = shown;
  }
  return [...images.values()].map((i) => i.shown);
}

/** 撮像日時の新しい順（日時のないものは後ろ、同じなら読んだ順）。 */
export function newestFirst(records: Rec[]): Rec[] {
  const at = new Map(records.map((r) => [r, timeOf(r.acquired)] as const));
  return [...records].sort((a, b) => {
    const x = at.get(a) ?? null, y = at.get(b) ?? null;
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return y - x;
  });
}

/** 画像が見つかったカタログ（表の版を先に）。 */
export function versionsText(r: Rec): string {
  return [...new Set([r, ...r.others].map((v) => v.catalog.label))].join("・");
}

/** 日時の役割の文字（MIKAGE の時刻の表示で秒まで。日時でない文字はそのまま）。 */
function timeCell(v: unknown): string {
  if (empty(v)) return "";
  const t = timeOf(v);
  if (t === null) return typeof v === "string" ? v : "";
  return zoneTimeText(t, true);
}

function angleText(v: number | null): string {
  return v === null ? "" : `${jsString(Math.floor(v * 10 + 0.5) / 10)}°`;
}

/** カードの表の行（カタログ、役割、設定ファイルの columns。値のないものは出さない。MIKAGE の list_columns・cell_text）。 */
export function rowsOf(r: Rec): [string, string][] {
  const c = r.catalog;
  const rows: [string, string][] = [["カタログ", versionsText(r) || c.label]];
  for (const role of ROLES) {
    if (role === "id" || !c.fields[role]) continue;
    const label = c.labels[role] ?? role;
    const text = TIME_ROLES.includes(role) ? timeCell(r[role as "acquired"])
      : role === "angle" || role === "azimuth" ? angleText(r[role]) : r.sensor;
    rows.push([label, text]);
  }
  for (const col of c.columns) rows.push([col.label, jsString(r.attributes[col.field])]);
  return rows.filter((x) => x[1]);
}

/** 画像の外形（多角形。範囲の四隅だけのものは四角に）。 */
export function footprintOf(g: Geometry | null): number[][][] | null {
  if (!g) return null;
  if (Array.isArray(g.rings) && g.rings.length) return g.rings;
  const { xmin: w, ymin: s, xmax: e, ymax: n } = g;
  if ([w, s, e, n].every((v) => typeof v === "number")) return [[[w!, s!], [e!, s!], [e!, n!], [w!, n!], [w!, s!]]];
  return null;
}

/** 属性の指紋（変わったら MIKAGE が読み直す）。 */
export function stampOf(r: Rec): string {
  const text = JSON.stringify([r, ...r.others].map((v) => [v.catalog.label, v.attributes]));
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + "-" + text.length.toString(36);
}

/** ArcGIS の答えが断り（{error}）か JSON でない。 */
export class SearchError extends Error {
  constructor(message: string, readonly code = 0) {
    super(message);
  }
}

type Ask = (url: string, params: Record<string, string>) => Promise<Record<string, unknown>>;

/** カタログに聞く（MIKAGE にもらったトークンで直接、できなければ MIKAGE 経由）。 */
export const askCatalog: Ask = async (url, params) => {
  const sent = performance.now();
  try {
    return await answerOf(url, params);
  } catch (e) {
    readFailed(url, e, performance.now() - sent);
    throw e;
  }
};
const answerOf: Ask = async (url, params) => {
  const a = await readFromMikage(url, params);
  if (!a) throw new SearchError(MIKAGE_GONE);
  let json: { error?: { code?: number; message?: string; details?: unknown[] } } & Record<string, unknown>;
  try {
    json = JSON.parse(a.text);
  } catch {
    throw new SearchError(`応答が JSON 以外（HTTP ${a.status}）`, a.status);
  }
  if (json && json.error) {
    const details = Array.isArray(json.error.details) ? json.error.details.filter(Boolean) : [];
    throw new SearchError(`${json.error.message || "エラー"}${details.length ? `（${details.join(" / ")}）` : ""}`, Number(json.error.code) || a.status);
  }
  return json;
};

/** 並べ替え・続きを断ったカタログ（このページを開いている間は、まとめて読んでここで並べる）。 */
const noPaging = new Set<string>();

type Feature = { attributes?: Attrs; geometry?: Geometry | null };

/**
 * カタログ 1 つの画像（新しい順に max 件まで）と、言っておくこと。並べ替えと続きを受け付けるサービスは pageSize 件ずつ
 * （日時が同じならオブジェクト ID の順: ページの間で飛ばさず重ねず）。受け付けないサービスは 1 度に返る分を読んでここで並べる。
 */
export async function readCatalog(c: CatalogPlan, max: number, ask: Ask = askCatalog): Promise<{ records: Rec[]; note: string }> {
  const url = c.url.replace(/\/+$/, "") + "/query";
  let oid = c.objectIdField;
  const features: Feature[] = [];
  if (c.paging && !noPaging.has(url)) {
    const ordering = c.order ? `${c.order} DESC, ${oid} DESC` : `${oid} DESC`;
    const size = Math.max(1, Math.min(max, c.pageSize || 1000));
    try {
      while (features.length < max) {
        const count = Math.min(size, max - features.length);
        let answer: Record<string, unknown>;
        try {
          answer = await ask(url, { ...c.params, orderByFields: ordering, resultOffset: String(features.length), resultRecordCount: String(count) });
        } catch (e) {
          // 古いサービスは並べ替えか続きを断る: はじめの問いが断られたら、ふつうに聞く
          if (!features.length && e instanceof SearchError && e.message !== MIKAGE_GONE) throw new Refused();
          throw e;
        }
        oid = (answer.objectIdFieldName as string) || oid;
        const page = ((answer.features as Feature[]) ?? []).filter((f) => f && typeof f === "object");
        features.push(...page);
        // 続きがあるとサービスが言う（全部のページで言わないサービスもある: 頼んだ数が返れば続きを聞く）
        if (!page.length || !(answer.exceededTransferLimit || page.length >= count)) break;
      }
      return { records: features.map((f) => recordOf(f, c, oid)), note: "" };
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      noPaging.add(url);
    }
  }
  const answer = await ask(url, c.params);
  oid = (answer.objectIdFieldName as string) || oid;
  const all = ((answer.features as Feature[]) ?? []).filter((f) => f && typeof f === "object");
  const records = newestFirst(all.map((f) => recordOf(f, c, oid))).slice(0, max);
  let note = "";
  if (answer.exceededTransferLimit && records.length < max) {
    let total: number | null = null;
    try {
      const n = (await ask(url, { ...c.params, returnCountOnly: "true", returnGeometry: "false" })).count;
      total = typeof n === "number" ? n : null;
    } catch { /* 数えられない */ }
    note = `${c.label}: ${total !== null ? `${total} 件中 ` : ""}${records.length} 件のみ（サービスから続きの応答なし）`;
  }
  return { records, note };
}

class Refused extends Error {}

/** 同時にいくつまでカタログに聞くか（サーバーごとに 4 本までのブラウザの決まりに合わせる）。 */
const AT_ONCE = 4;

async function eachLimited<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<PromiseSettledResult<R>[]> {
  const out: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        out[i] = { status: "fulfilled", value: await work(items[i]) };
      } catch (reason) {
        out[i] = { status: "rejected", reason };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, items.length) }, run));
  return out;
}

export interface Mikage {
  plan(conditions: Conditions): Promise<Plan>;
  marks(images: Found[]): Promise<Marks>;
}

/**
 * 条件で検索する: MIKAGE に検索の作りを聞き、カタログを読み、1 枚ずつにまとめて新しい順に max 件、MIKAGE に見つけた画像を
 * 渡して判読済み・評価・観測記録の数を聞き、カードの頭にする（古い順: 新しい画像が下）。
 */
export async function searchFeed(conditions: Conditions, mk: Mikage, ask: Ask = askCatalog, now: () => number = Date.now): Promise<SearchResult> {
  const plan = await mk.plan(conditions);
  const notes = [...plan.notes];
  const several = plan.catalogs.length > 1;
  // 1 件多く読む: 新しい max 件で切ったかがわかる
  const read = await eachLimited(plan.catalogs, (c) => readCatalog(c, plan.max + 1, ask));
  let records: Rec[] = [];
  read.forEach((r, i) => {
    const c = plan.catalogs[i];
    if (r.status === "fulfilled") {
      records.push(...r.value.records);
      if (r.value.note) notes.push(r.value.note);
      return;
    }
    const message = (r.reason as Error)?.message || String(r.reason);
    if (message === MIKAGE_GONE) throw new SearchError(MIKAGE_GONE);
    if (!several) throw new SearchError(`${c.label} の検索に失敗: ${message}`);
    notes.push(`${c.label}: 検索に失敗（${message}）`);
  });
  records = newestFirst(mergeRecords(records, plan.catalogs));
  if (records.length > plan.max) {
    notes.push(`新しい ${plan.max} 件のみ（条件で絞り込むと古い画像も表示可能）`);
    records = records.slice(0, plan.max);
  }
  const keys = records.map(imageKey);
  const marks = await mk.marks(records.map((r, i) => ({
    key: keys[i], id: r.id, catalogs: versionsText(r) || r.catalog.label, sensor: r.sensor, acquired: timeOf(r.acquired),
    versions: [r, ...r.others].filter((v) => v.objectId !== null).map((v) => ({ catalog: v.catalog.label, oid: v.objectId as number })),
    stamp: stampOf(r),
  })));
  notes.push(...marks.notes);
  const images: Head[] = records.map((r, i) => {
    const c = r.catalog;
    const id = r.id.trim();
    return {
      key: keys[i],
      id: r.id || `（画像 ID なし: ${jsString(r.objectId)}）`,
      catalog: c.label,
      acquired: timeOf(r.acquired),
      registered: timeOf(r.registered),
      sensor: r.sensor,
      rows: rowsOf(r),
      footprint: footprintOf(r.geometry),
      files: c.files,
      thumb: c.thumb,
      details: c.files || c.sections || plan.personal,
      markable: marks.done !== null && !!id,
      done: marks.done !== null && id in marks.done ? marks.done[id] || 0 : null,
      review: marks.reviews === null ? null : marks.reviews[id] ?? null,
      records: marks.records === null ? null : marks.records[id] ?? 0,
    };
  });
  images.reverse();
  return { images, notes, at: now(), area: plan.area, conditions: plan.conditions, catalog: plan.catalog };
}
