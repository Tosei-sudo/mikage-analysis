// 日次の計算の材料（QGIS_SKYWATCH の mikage/core/request/day_material.py の read_material と同じもの。契約は MIKAGE の
// docs/daily-webtool.md と daily_material.schema.json）をこのページで作る: 設定ファイル・衛星（撮像モード・別名・障害情報）・
// 雲量予報の答え・ArcGIS から読んだ答え（MIKAGE の gather_day と同じ読み方。reads.ts）。Web ツール「日次の計算」に送ると、
// MIKAGE の計算がこの答えで読み直す（足りない読み込みは結果の misses）。読んだものはメモリにだけ持つ（ブラウザに残さない）。
import { esri } from "../core/esri";
import { part } from "../core/parts";
import { zoneName } from "../core/zone";
import { configRaw, loadSatellites } from "../orbit/load";
import { onDay } from "../orbit/outages";
import { fetchClouds } from "../orbit/weather";
import { lookAheadDays } from "../request/chances";
import type { Day } from "../request/py";
import { exportSystems, requestStores } from "../request/read";
import { missedIds } from "../request/simulate";
import { limited } from "../request/systems";
import { forecastPlaces } from "../request/workflow";
import { type Ask, type Reads, Recorder, Stopped } from "./recorder";
import { type CatalogConfig, type StoreConfig, readDay } from "./reads";
import { cloudsJson, materialSettings, outageJson, satelliteJson } from "./material-json";
import { zoneFor, zoneRules } from "./time-query";

export { SETTINGS_KEYS, materialSettings, outageJson, satelliteJson } from "./material-json";

export const MATERIAL_KIND = "mikage-daily-material";
export const MATERIAL_VERSION = 1;
/** 材料の .zip の中のファイル。 */
export const MATERIAL_FILE = "material.json";

/** 材料（daily_material.schema.json の material v1）。 */
export interface Material {
  kind: string;
  version: number;
  made: { by: string; mikage: string; at: number };
  day: Day;
  now: number;
  store: string;
  target: string | null;
  timeDisplay: string;
  settings: Record<string, unknown>;
  satellites: Record<string, unknown>[];
  outages: Record<string, unknown>[];
  outageProblem: string;
  names: string[][] | null;
  /** 別名と種別の組（衛星名の対応表に種別のある別名だけ。なければ項目なし）。 */
  nameKinds?: string[][];
  forecast: { asked: boolean; issued?: number | null; series?: Record<string, { times: number[]; cover: (number | null)[] }>; error?: string };
  reads: Reads;
  notes: string[];
  schemas: Record<string, unknown>;
}

/** このページでは材料を作れない（MIKAGE に計算を頼む）。 */
export class CannotMake extends Error {}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const layerUrl = (url: string) => url.split("?", 1)[0].replace(/\/+$/, "");
const LAYER = /\/(FeatureServer|MapServer)\/\d+\/?$/i;
const NAME = /^[A-Za-z0-9_.]+$/;
const ROLES = ["id", "acquired", "registered", "systemRegistered", "sensor", "angle", "azimuth"];

/** 撮像依頼の保存先（MIKAGE の request_store_of の題名・先を見る日数・前回の撮り方・撮像済みを聞くカタログ）。 */
export function storeConfigs(raw: Record<string, unknown> | null = configRaw()): StoreConfig[] {
  const list = Array.isArray(raw?.requestStores) ? (raw!.requestStores as unknown[]) : [];
  return requestStores().map((s) => {
    const value = isRecord(list[s.index]) ? (list[s.index] as Record<string, unknown>) : {};
    const label = typeof value.label === "string" && value.label ? value.label : `撮像依頼 ${s.index + 1}`;
    const catalog = typeof value.catalog === "string" && value.catalog ? value.catalog : null;
    const ahead = value.lookAheadDays;
    const same = value.sameGeometry;
    return {
      label, url: layerUrl(s.requests.url), history: s.history ? layerUrl(s.history.url) : null, shots: s.shots ? layerUrl(s.shots.url) : null,
      quotas: s.quotas ? layerUrl(s.quotas.url) : null, shares: s.shares ? layerUrl(s.shares.url) : null, groups: s.groups ? layerUrl(s.groups.url) : null,
      fields: s.requests.fields, historyFields: s.history?.fields ?? {}, shotFields: s.shots?.fields ?? {}, quotaFields: s.quotas?.fields ?? {},
      shareFields: s.shares?.fields ?? {}, groupFields: s.groups?.fields ?? {}, catalog,
      lookAheadDays: typeof ahead === "number" && ahead >= 0 && ahead <= 16 ? lookAheadDays(ahead) : 7,
      sameGeometry: typeof same === "boolean" ? same : true,
    };
  });
}

/** 画像カタログ（MIKAGE の config.image_catalogs: 使えるもので練習モードだけでないもの）。 */
export function imageCatalogs(raw: Record<string, unknown> | null = configRaw()): CatalogConfig[] {
  const list = Array.isArray(raw?.imageCatalogs) ? (raw!.imageCatalogs as unknown[]) : [];
  const rules = raw ? zoneRules(raw) : [];
  const out: CatalogConfig[] = [];
  list.forEach((value, index) => {
    if (!isRecord(value) || typeof value.url !== "string" || !LAYER.test(value.url.split("?", 1)[0]) || !isRecord(value.fields)) return;
    const given = value.fields as Record<string, unknown>;
    const fields: Record<string, string> = {};
    for (const role of ROLES) if (typeof given[role] === "string" && NAME.test(given[role] as string)) fields[role] = given[role] as string;
    const files = typeof value.imageFiles === "boolean" ? value.imageFiles : true;
    if (files) {
      const sources = Array.isArray(given.source) ? given.source : [given.source];
      if (!sources.some((s) => typeof s === "string" && NAME.test(s))) return;
    }
    const mode = ["production", "training", "both"].includes(value.mode as string) ? value.mode : "production";
    if (mode === "training") return;
    const url = layerUrl(value.url);
    const where = typeof value.where === "string" && value.where.trim() ? value.where.trim() : null;
    out.push({ label: typeof value.label === "string" && value.label ? value.label : `カタログ ${index + 1}`, url, fields, where, zone: zoneFor(url, rules) });
  });
  return out;
}

/** 保存先の撮像済みを聞くカタログ（MIKAGE の day_material.catalog_of）。 */
export function catalogFor(store: StoreConfig, catalogs: CatalogConfig[]): CatalogConfig | null {
  if (store.catalog) return catalogs.find((c) => c.label === store.catalog) ?? null;
  return catalogs[0] ?? null;
}

async function askJson(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: "omit", cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status} ${r.statusText}`.trim());
  try {
    return await r.json();
  } catch {
    throw new Error("JSON 以外の応答");
  }
}

/** このページの版（ビルドが入れる）。 */
function pageVersion(): string {
  const meta = typeof document === "undefined" ? null : document.querySelector('meta[name="mikage-analysis-version"]');
  return meta?.getAttribute("content") ?? "";
}

export interface MakeOptions {
  day: Day;
  /** 撮像依頼の保存先の題名（なければ先頭）。 */
  store?: string | null;
  /** 書き出すシステム（null はすべて）。 */
  target?: string | null;
  now?: number;
  cancelled?: () => boolean;
  /** ArcGIS への問い合わせ（既定は core/esri.ts の esri）。 */
  ask?: Ask;
  /** 雲量予報の問い合わせ（既定は fetch。テスト用）。 */
  askForecast?: (url: string) => Promise<unknown>;
  /** 進み具合（ArcGIS に聞いた回数）。 */
  progress?: (asked: number) => void;
}

/**
 * 1 日の材料を作る（MIKAGE の read_material と同じ順: 障害情報・別名 → 依頼・チーム・出力履歴 → 撮像済み・撮像待ち →
 * 雲量予報 → 前回の撮り方 → 年間撮像上限 → 前後の日の使用時間）。作れないとき（設定ファイルがない・保存先がない・
 * 雲量予報がファイル）は CannotMake。
 */
export async function makeMaterial(o: MakeOptions): Promise<Material> {
  const raw = configRaw();
  if (!raw) throw new CannotMake("設定ファイルなし");
  const stores = storeConfigs(raw);
  if (!stores.length) throw new CannotMake("撮像依頼の保存先が未設定（requestStores）");
  const store = (o.store ? stores.find((s) => s.label === o.store) : null) ?? stores[0];
  const inputs = await loadSatellites({ force: true });
  // 雲量予報がファイル・フォルダー（MIKAGE が読む）だとこのページでは読めない: MIKAGE に頼む
  if (inputs.clouds && !inputs.clouds.url) throw new CannotMake("雲量予報はファイル（MIKAGE で読み込み）");
  const now = o.now ?? Date.now();
  const cancelled = o.cancelled ?? (() => false);
  const ask: Ask = o.ask ?? ((url, params) => esri(url, params) as Promise<Record<string, unknown>>);
  const rec = new Recorder(async (url, params) => {
    const a = await ask(url, params);
    o.progress?.(rec.asked);
    return a;
  }, cancelled);
  const { systems } = exportSystems();
  const reads = await readDay(rec, {
    store, catalog: catalogFor(store, imageCatalogs(raw)), day: o.day, names: inputs.names,
    useTimeLimited: systems.some((s) => limited(s.useTime)), now,
  });
  // 雲量予報（その日の依頼と持ち越しの場所。MIKAGE の gather_day と同じ場所）
  // MIKAGE はいつも聞ける（asked）。予報の設定がなければ計算が「雲量予報なし（組織の設定）」と言う
  const forecast: Material["forecast"] = { asked: true };
  if (inputs.clouds) {
    const places = forecastPlaces(reads.requests, o.day, onDay(inputs.sats, o.day, now), missedIds(reads.history));
    if (places.length) {
      try {
        Object.assign(forecast, cloudsJson(await fetchClouds(inputs.clouds, places, o.askForecast ?? askJson, cancelled)));
      } catch (e) {
        if (e instanceof Stopped) throw e;
        forecast.error = `${inputs.clouds.label}: ${(e as Error).message}`;
      }
    }
  }
  if (cancelled()) throw new Stopped("取消");
  const outageProblem = inputs.problems.find((p) => p.startsWith("衛星の障害情報")) ?? "";
  return {
    kind: MATERIAL_KIND, version: MATERIAL_VERSION, made: { by: "ページ", mikage: pageVersion(), at: now },
    day: o.day, now, store: store.label, target: o.target || null, timeDisplay: zoneName.peek(), settings: materialSettings(raw),
    satellites: inputs.sats.map(satelliteJson), outages: inputs.outages.map(outageJson), outageProblem,
    names: inputs.names.groups.map((g) => [...g].sort()), ...(inputs.names.kinds.length ? { nameKinds: inputs.names.kinds.map((x) => [...x]) } : {}), forecast, reads: rec.reads(), notes: [], schemas: {},
  };
}

/** 材料の JSON（MIKAGE の material_text: 空白なし）。 */
export const materialText = (m: Material): string => JSON.stringify(m);

/** 材料の .zip（中は material.json）。 */
export async function packMaterial(m: Material): Promise<Blob> {
  const { default: JSZip } = await part(() => import("jszip"));
  const zip = new JSZip();
  zip.file(MATERIAL_FILE, materialText(m));
  return zip.generateAsync({ type: "blob", compression: "DEFLATE" });
}

/** 材料の印（JSON の SHA-256 の先頭 16 桁。MIKAGE の day_material.stamp。ツールの結果の material と比べる）。 */
export async function stampOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}
