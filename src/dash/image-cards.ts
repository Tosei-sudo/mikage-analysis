// MIKAGE の部品「画像のカード」: データの画像（画像カタログの行）を、新着画像と同じカード（サムネイル・評価・判読済み・観測記録の数・
// MIKAGE で開く・MIKAGE の地図に表示）で並べる。サムネイル・開く・判読済みは MIKAGE がする（新着画像の窓口 mikage/feed/…）ので、
// MIKAGE から開いたときだけ。カードの鍵は新着画像と同じ（画像 ID。なければカタログとオブジェクト ID）なので、判読済みは新着画像と同じ。
// MIKAGE には、画像の鍵・画像 ID・カタログの名前・オブジェクト ID だけを渡す（MIKAGE がカタログからその画像を読む）。
// DOM なし（単体テストが読む）。
import { SC } from "../core/schema";
import { msOfText } from "../core/zone";
import { quoteName as q, referenced } from "../sql/text";
import { idKey, jsString, type Found } from "../feed/search";
import type { DataDef, Panel } from "./model";

const IMG = "TBL_IMAGE_CATALOG";
/** カードにする画像の数の上限（パネルの問いの LIMIT。新しい順）。 */
export const CARD_LIMIT = 200;
/** はじめに並べるカードの数（「さらに表示」で足す）。 */
export const CARD_STEP = 48;

/** 画像カタログの表（SQL の画面の表の一覧の形のうち、ここで使うもの）。 */
export interface CatalogTable {
  name: string;
  kind: string;
  url: string;
  roles: Record<string, string>;
  /** 設定ファイルのどこか（imageCatalogs[2].url）。 */
  at?: string;
}

/** 設定ファイルの画像カタログ（URL・名前）。 */
export interface CatalogSource {
  url: string;
  label: string;
  at?: string;
}

const roleOf = (t: CatalogTable, role: string) => t.roles[role] || (SC.tables as Record<string, Record<string, string>>)[IMG]?.[role] || role;

/** 問い（データの SQL）が読む画像カタログの表（なければ 1 つ目のカタログ）。 */
export function catalogOfText(text: string, tables: CatalogTable[]): CatalogTable | null {
  const catalogs = tables.filter((t) => t.kind === IMG);
  const used = referenced(text, catalogs.map((t) => t.name));
  return catalogs.find((t) => t.name === used[0]) ?? catalogs[0] ?? null;
}

/**
 * MIKAGE がそのカタログを呼ぶ名前（設定ファイルの label。なければ MIKAGE と同じ「カタログ n」: n は imageCatalogs の何番目か）。
 */
export function catalogLabel(t: CatalogTable, sources: CatalogSource[]): string {
  const norm = (u: string) => u.replace(/\/+$/, "").toLowerCase();
  const src = sources.find((s) => norm(s.url) === norm(t.url));
  if (src?.label) return src.label;
  const m = /imageCatalogs\[(\d+)\]/.exec(src?.at ?? t.at ?? "");
  return `カタログ ${m ? Number(m[1]) + 1 : 1}`;
}

/** カードに使う列（画像 ID・撮像日時・センサー・オフナディア角。属性名は設定ファイルのもの）。 */
export interface CardColumns {
  id: string;
  acquired: string;
  sensor: string;
  angle: string;
}

export const cardColumns = (t: CatalogTable): CardColumns => ({ id: roleOf(t, "id"), acquired: roleOf(t, "acquired"), sensor: roleOf(t, "sensor"), angle: roleOf(t, "angle") });

/** データ「画像」（画像カタログのすべての列。期間は撮像日時、ID は画像 ID）。 */
export function imageData(t: CatalogTable, name = "画像"): DataDef {
  const c = cardColumns(t);
  return { name, lang: "sql", text: `SELECT * FROM ${t.name}`, key: c.id, time: c.acquired };
}

/** パネル「画像のカード」（新しい順に CARD_LIMIT 枚まで。ほかの選択で絞る）。 */
export function imageCardsPanel(id: string, data: string, t: CatalogTable, at: [number, number, number, number]): Panel {
  const c = cardColumns(t);
  return {
    id, kind: "imageCards", title: "画像のカード", x: at[0], y: at[1], w: at[2], h: at[3], lang: "sql",
    text: `SELECT * FROM ${q(data)} ORDER BY ${q(c.acquired)} DESC LIMIT ${CARD_LIMIT}`, chart: null, map: [], number: null,
    body: "", script: "", pick: null, data, link: "filter", build: null,
    note: "新着画像と同じカード（サムネイル・画像の評価・判読済み・観測記録の数）。「MIKAGE で開く」「MIKAGE の地図に表示」は MIKAGE（QGIS）で動作。MIKAGE から開いたときのみ使用可能",
  };
}

/** 答えの 1 行のカード（MIKAGE に渡す形と、カードに出す値）。 */
export interface CardRow {
  /** 答えの行の番号（押したときの選択）。 */
  row: number;
  key: string;
  id: string;
  catalog: string;
  acquired: string;
  sensor: string;
  angle: string;
  found: Found;
}

/** 属性の指紋（新着画像の stampOf と同じ作り: 変わったら MIKAGE が読み直す）。 */
function stampOf(label: string, columns: string[], row: unknown[]): string {
  const text = JSON.stringify([[label, Object.fromEntries(columns.map((c, i) => [c, row[i]]))]]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36) + "-" + text.length.toString(36);
}

/**
 * 答えの行をカードに: 画像 ID の列（なければ OBJECTID）とオブジェクト ID のある行だけ。カタログは「カタログ」の列があればその名前、
 * なければデータの表のカタログ。同じ鍵の行は 1 枚（はじめの行）。
 */
export function cardRows(columns: string[], rows: unknown[][], cols: CardColumns, label: string, url: string): CardRow[] {
  const at = (name: string) => columns.findIndex((c) => c.toUpperCase() === name.toUpperCase());
  const [iId, iTime, iSensor, iAngle, iOid, iCat] = [at(cols.id), at(cols.acquired), at(cols.sensor), at(cols.angle), at("OBJECTID"), at("カタログ")];
  const out: CardRow[] = [];
  const seen = new Set<string>();
  rows.forEach((r, row) => {
    const oid = iOid >= 0 ? r[iOid] : null;
    if (oid === null || oid === undefined || oid === "") return;
    const id = iId >= 0 ? jsString(r[iId]).trim() : "";
    const catalog = iCat >= 0 && jsString(r[iCat]).trim() ? jsString(r[iCat]).trim() : label;
    const key = id && iId >= 0 ? "id:" + idKey(id) : `oid:${url.replace(/\/+$/, "").toLowerCase()}#${jsString(oid)}`;
    if (seen.has(key)) return;
    seen.add(key);
    const acquired = iTime >= 0 ? jsString(r[iTime]) : "";
    const sensor = iSensor >= 0 ? jsString(r[iSensor]) : "";
    const angle = iAngle >= 0 && r[iAngle] !== null && r[iAngle] !== "" && Number.isFinite(Number(r[iAngle])) ? `${Math.round(Number(r[iAngle]) * 10) / 10}°` : "";
    out.push({
      row, key, id: id || `（画像 ID なし: ${jsString(oid)}）`, catalog, acquired, sensor, angle,
      found: { key, id, catalogs: catalog, sensor, acquired: acquired ? msOfText(acquired) : null, versions: [{ catalog, oid: oid as number }], stamp: stampOf(catalog, columns, r) },
    });
  });
  return out;
}
