// つなぐ列で比べる値の形（ダッシュボードの連動・衛星の条件。SQL の関数 LINK_KEY・LIST_KEYS・SAT_SERIES）。
// - 並びの列（撮像依頼の SATELLITES「ASNARO-2,StriX-α」など）は、区切って 1 つずつ比べる（どれか 1 つが合えば当たる）。
// - 衛星名どうしは、衛星名の対応表の別名も同じ衛星に（WV3 と WorldView-3）。ページが衛星カタログを読んだら setSatNames で入れる。
import { nameKey, quoteName, sqlQuote } from "./text";

/** 比べ方: "sat" 衛星名（別名も同じ衛星）・"name" 名前を比べる形（NAME_KEY）・"" 値の文字そのまま（前後の空白は除く）。 */
export type KeyMode = "sat" | "name" | "";

/** 名前を比べる形 → 衛星カタログの衛星名（衛星名・別名から）と、衛星名 → シリーズ。 */
let satNames = new Map<string, string>();
let satSeriesOf = new Map<string, string>();

/** 衛星カタログ・衛星名の対応表を読んだら入れる（index: 名前を比べる形 → 衛星名、series: 衛星名 → シリーズ）。 */
export function setSatNames(index: Map<string, string>, series: Map<string, string>): void {
  satNames = new Map(index);
  satSeriesOf = new Map(series);
}

/** 並びの値を区切る（, 、 ， ; ；。前後の空白は除き、空は落とす。MIKAGE の撮像依頼は , か 、）。 */
export function splitItems(v: unknown): string[] {
  if (v === null || v === undefined) return [];
  return String(v).split(/[,、，;；]/).map((x) => x.trim()).filter(Boolean);
}

/** 衛星名の比べる形（別名は衛星カタログの衛星名の形に。カタログにない名前はそのままの形）。 */
export function satKey(v: unknown): string {
  const k = nameKey(v);
  const name = satNames.get(k);
  return name ? nameKey(name) : k;
}

/** 衛星のシリーズ（衛星カタログから。別名でも。なければ null）。 */
export function satSeries(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const name = satNames.get(nameKey(v)) ?? String(v).trim();
  return satSeriesOf.get(name) || null;
}

/** 分類の道筋（「船舶 > 貨物船 > 〇〇級」。MIKAGE の種別）の、はじめの n 段（SQL の関数 PATH_HEAD。クロス集計表の段）。空は null。 */
export function pathHead(v: unknown, n: number): string | null {
  if (v === null || v === undefined) return null;
  const path = String(v).split(/\s*[>›＞]\s*/).map((x) => x.trim()).filter(Boolean);
  return path.length ? path.slice(0, Math.max(1, n)).join(" > ") : null;
}

const textOf = (v: unknown): string => (v instanceof Uint8Array ? "" : typeof v === "bigint" ? v.toString() : String(v).trim());

/** 1 つの値の比べる形（NULL・空は null）。 */
export function linkKey(v: unknown, mode: unknown): string | null {
  if (v === null || v === undefined) return null;
  const t = textOf(v);
  if (!t) return null;
  const k = mode === "sat" ? satKey(t) : mode === "name" ? nameKey(t) : t;
  return k || null;
}

/** 並びの値を区切って、それぞれの比べる形（JSON の配列。json_each で 1 行ずつに）。 */
export function listKeys(v: unknown, mode: unknown): string {
  const out = new Set<string>();
  for (const x of splitItems(v === null || v === undefined ? null : textOf(v))) {
    const k = linkKey(x, mode);
    if (k) out.add(k);
  }
  return JSON.stringify([...out]);
}

// ---- 列の見分け ----------------------------------------------------------------------------------------

/**
 * 1 つのセルに値がいくつも入る列（MIKAGE の撮像依頼の衛星 SATELLITES「ASNARO-2,StriX-α」・衛星シリーズ・センサーモード・
 * 優先システム、撮像の範囲の依頼 ID の並び、結合ルールのセンサー）。つなぐ列・衛星の条件では区切って、どれか 1 つが合えば当たる。
 */
const LIST_COLUMN = /^(SATELLITES|SERIES|SENSOR_MODES|SYSTEMS|REQ_IDS|SENSORS)$/i;
export const isListColumn = (c: string) => LIST_COLUMN.test(c);

/** 衛星名の列（つなぐ両方がこれなら、衛星名の対応表の別名も同じ衛星として比べる）。 */
const SAT_COLUMN = /^(SAT_NAME|SATELLITE|SATELLITES|SENSOR|SENSOR_NAME|衛星|衛星名|センサー)$/i;
export const isSatColumn = (c: string) => SAT_COLUMN.test(c);

/** 列の名前（大文字・小文字を問わない。なければ ""）。 */
const named = (columns: string[], name: string) => columns.find((c) => c.toUpperCase() === name) ?? "";

/**
 * 撮像依頼の衛星の並び（SATELLITES）なら、同じデータの衛星シリーズ・種別の列（なければ ""）。ほかの列は null。
 * MIKAGE の依頼は、衛星を指定したものはその衛星、衛星を指定せずシリーズを指定したものはそのシリーズの衛星、どちらもなければ種別の衛星すべて。
 */
export function requestColumns(column: string, columns: string[]): { series: string; kind: string } | null {
  return /^SATELLITES$/i.test(column) ? { series: named(columns, "SERIES"), kind: named(columns, "KIND") } : null;
}

/** 列の値が空か（NULL・空白だけ）の SQL。 */
export const emptySql = (x: string) => `COALESCE(TRIM(${x}), '') = ''`;

// ---- 衛星の条件の候補（ダッシュボードの衛星の木） ----------------------------------------------------------

/** 衛星の木の鍵の頭（種別・シリーズ。撮像依頼の衛星を指定していない依頼を、この頭の値として数える）。 */
export const SAT_KIND_HEAD = "種別:";
export const SAT_SERIES_HEAD = "シリーズ:";
/**
 * 種別つきの衛星・シリーズの頭（「衛星@IR:KOMPSAT-3A」「シリーズ@IR:KOMPSAT」）。光学と IR の両方を積む衛星の、主な種別の
 * ほかの種別の点の鍵と、撮像依頼の衛星・シリーズ（依頼の種別つき）の値。
 */
export const SAT_OF_KIND_HEAD = "衛星@";
export const SERIES_OF_KIND_HEAD = "シリーズ@";

/**
 * 衛星の条件の候補を読む SQL（値ごとの件数。selectorSql から）。並びの列は区切って 1 つずつ数える。撮像依頼は、衛星を指定せず
 * シリーズを指定した依頼を「シリーズ:名前」、どちらも指定していない依頼を「種別:名前」として数える（木のシリーズ・種別の枝に）。
 * 種別のある依頼は「衛星@種別:名前」「シリーズ@種別:名前」（光学と IR の両方を積む衛星を、依頼の種別の枝に数える）。
 */
export function satelliteCountSql(table: string, column: string, columns: string[] = []): string {
  const c = quoteName(column);
  if (!isListColumn(column)) return `SELECT ${c} AS "値", COUNT(*) AS "件数" FROM ${table} GROUP BY 1`;
  const req = requestColumns(column, columns);
  const col = (x: string) => `${table}.${quoteName(x)}`;
  const each = (x: string) => `json_each(LIST_KEYS(${col(x)}, '')) AS "__e"`;
  /** 並びの 1 つの値（head: 種別のない依頼・種別のある依頼の頭）。 */
  const value = (head: string, ofKind: string) => {
    const one = `${head ? `${sqlQuote(head)} || ` : ""}"__e".value`;
    return req?.kind ? `CASE WHEN ${emptySql(col(req.kind))} THEN ${one} ELSE ${sqlQuote(ofKind)} || TRIM(${col(req.kind)}) || ':' || "__e".value END` : one;
  };
  const out = [`SELECT ${value("", SAT_OF_KIND_HEAD)} AS "値", COUNT(*) AS "件数" FROM ${table}, ${each(column)} GROUP BY 1`];
  if (req?.series) out.push(`SELECT ${value(SAT_SERIES_HEAD, SERIES_OF_KIND_HEAD)}, COUNT(*) FROM ${table}, ${each(req.series)} WHERE ${emptySql(col(column))} GROUP BY 1`);
  const rest = [emptySql(col(column)), ...(req?.series ? [emptySql(col(req.series))] : [])].join(" AND ");
  const kindValue = req?.kind ? `CASE WHEN ${emptySql(col(req.kind))} THEN NULL ELSE ${sqlQuote(SAT_KIND_HEAD)} || TRIM(${col(req.kind)}) END` : "NULL";
  out.push(`SELECT ${kindValue}, COUNT(*) FROM ${table} WHERE ${rest} GROUP BY 1`);
  return out.join("\nUNION ALL ");
}

