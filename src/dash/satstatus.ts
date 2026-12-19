// MIKAGE の部品「衛星の状況」: 衛星カタログの衛星ごとに、稼働・制限あり・撮像停止、障害の理由・影響・復旧見込み、これからの障害（障害予定）、
// 直近の画像の数。障害の読み方は MIKAGE の撮像計画の障害情報（QGIS_SKYWATCH の mikage/core/plan/outages.py）と同じ:
// - 衛星名の列は衛星名・NORAD 番号・別名（衛星名の対応表。別名の列は「OX1, OPTX-01」のような並び）・衛星シリーズ（そのシリーズの衛星すべて）。衛星名が空の行はシステムの障害
//   （衛星カタログのシステムが同じ衛星すべて。撮像停止は「受付停止」）
// - 始めから復旧日時まで（復旧日時がなければ続く。復旧見込みを過ぎても復旧日時がなければ続く: 見込み超過）
// - 影響の言い方は MIKAGE の impacts() と同じ（撮像停止・使用不可の方向: 昇交右・オフナディア角 20° まで …）
// 状態は、撮像停止（センサー・モードを決めない撮像停止・受付停止が発生中）、制限あり（ほかの障害が発生中）、稼働（発生中の障害なし）。
// データ（衛星 × 復旧していない障害）は読み直す間隔で、状態（今の時刻で決まる）はパネルの更新の間隔で計算し直す。
// 直近の画像の数は、画像カタログの撮像日時が直近 30 日の画像だけを読んで（サーバーで絞る）、センサーの名前を衛星名・別名と比べて数える。
// DOM なし（単体テストが読む）。
import { nameKey, quoteName as q, sqlQuote } from "../sql/text";
import { valueText } from "../core/zone";
import type { DataDef, Panel } from "./model";
import { type Resolver, satKindSql } from "./templates";

const SAT = "TBL_SATELLITE";
const ALIAS = "TBL_SATELLITE_ALIAS";
const OUTAGE = "TBL_SATELLITE_OUTAGE";
const IMG = "TBL_IMAGE_CATALOG";

/** 衛星の状態（並びは重いほうから）。 */
export const SAT_STATES = ["撮像停止", "制限あり", "稼働"] as const;
export type SatState = (typeof SAT_STATES)[number];
/** 状態の色（文字・枠）: 撮像停止は赤、制限あり は橙、稼働は緑。障害予定は橙の枠だけ。 */
export const STATE_COLORS: Record<SatState | "障害予定", string> = { 撮像停止: "#dc2626", 制限あり: "#d97706", 稼働: "#16a34a", 障害予定: "#d97706" };
/** 直近の画像を数える日数（短いほう・長いほう）。 */
export const RECENT_DAYS = [7, 30] as const;

/** 障害の影響（MIKAGE の Outage.impacts() と同じ言い方・順）。o は障害情報の列（なければ null）。 */
export function impactSql(o: (role: string) => string | null): string {
  const has = (role: string) => o(role) !== null;
  const flag = (role: string) => `CAST(COALESCE(${o(role)}, 0) AS INTEGER) = 1`;
  const parts: string[] = [];
  const whole = (role: string, before: string, after: string) => {
    if (has(role)) parts.push(`CASE WHEN ${o(role)} IS NOT NULL THEN '${before}' || PRINTF('%d', ${o(role)}) || '${after}、' ELSE '' END`);
  };
  const decimal = (role: string, before: string, after: string) => {
    if (has(role)) parts.push(`CASE WHEN ${o(role)} IS NOT NULL THEN '${before}' || PRINTF('%g', ${o(role)}) || '${after}、' ELSE '' END`);
  };
  if (has("stop")) {
    const system = has("satellite") ? `COALESCE(${o("satellite")}, '') = ''` : "1";
    parts.push(`CASE WHEN ${flag("stop")} THEN CASE WHEN ${system} THEN '受付停止、' ELSE '撮像停止、' END ELSE '' END`);
  }
  whole("ordersPerDay", "1 日 ", " 件まで");
  whole("scenesPerDay", "1 日 ", " 枚まで");
  const dirs = ([["noAscRight", "昇交右"], ["noAscLeft", "昇交左"], ["noDescRight", "降交右"], ["noDescLeft", "降交左"]] as const)
    .filter(([role]) => has(role)).map(([role, label]) => `CASE WHEN ${flag(role)} THEN '・${label}' ELSE '' END`);
  if (dirs.length) {
    const d = dirs.join(" || ");
    parts.push(`CASE WHEN (${d}) <> '' THEN '使用不可の方向: ' || SUBSTR(${d}, 2) || '、' ELSE '' END`);
  }
  decimal("maxOffNadir", "オフナディア角 ", "° まで");
  whole("maxPerDay", "1 日 ", " 回まで");
  whole("scenesPerPass", "1 パス ", " シーンまで");
  decimal("minInterval", "撮像間隔 ", " 分以上");
  if (has("noNight")) parts.push(`CASE WHEN ${flag("noNight")} THEN '夜間は撮像不可、' ELSE '' END`);
  if (has("other")) parts.push(`CASE WHEN COALESCE(${o("other")}, '') <> '' THEN ${o("other")} || '、' ELSE '' END`);
  return parts.length ? `COALESCE(NULLIF(RTRIM(${parts.join("\n      || ")}, '、'), ''), '影響の指定なし')` : `'影響の指定なし'`;
}

/**
 * データ「衛星の状況」: 衛星カタログの衛星ごとに 1 行（復旧していない障害があれば障害ごとに 1 行）。列は 衛星・シリーズ・種別・システム・
 * 障害（障害の行なら 1）・障害の始め・復旧見込み・復旧日時・撮像停止（センサー・モードを決めない撮像停止・受付停止なら 1）・理由・影響。
 */
export function satStatusData(r: Resolver, name = "衛星の状況"): DataDef {
  const c = (role: string) => `s.${q(r.col(SAT, role))}`;
  const opt = (role: string) => (r.hasCol(SAT, role) ? c(role) : "NULL");
  const series = opt("series");
  const system = opt("system");
  const kind = r.hasCol(SAT, "kind") ? satKindSql(c("kind")) : "'光学'";
  let outage = `0 AS "障害", NULL AS "障害の始め", NULL AS "復旧見込み", NULL AS "復旧日時", 0 AS "撮像停止", NULL AS "理由", NULL AS "影響"`;
  let join = "";
  if (r.has(OUTAGE)) {
    const o = (role: string) => (r.hasCol(OUTAGE, role) ? `o.${q(r.col(OUTAGE, role))}` : null);
    const sat = o("satellite") ?? "NULL";
    const sys = o("system") ?? "NULL";
    const sensor = o("sensor") ?? "NULL";
    const mode = o("mode") ?? "NULL";
    const keys = [`NAME_KEY(${c("name")})`, ...(r.hasCol(SAT, "id") ? [`NAME_KEY(${c("id")})`] : []), ...(series !== "NULL" ? [`NAME_KEY(${series})`] : [])];
    const alias = r.has(ALIAS)
      ? `\n      OR EXISTS (SELECT 1 FROM ${r.table(ALIAS)} a WHERE NAME_KEY(a.${q(r.col(ALIAS, "satellite"))}) = NAME_KEY(${c("name")}) AND NAME_IN_LIST(${sat}, a.${q(r.col(ALIAS, "alias"))}) = 1)`
      : "";
    const bySystem = system !== "NULL" ? `\n    OR (COALESCE(${sat}, '') = '' AND COALESCE(${sys}, '') <> '' AND NAME_KEY(${sys}) = NAME_KEY(${system}))` : "";
    const recovered = o("recovered");
    const stopAll = o("stop") ? `CASE WHEN CAST(COALESCE(${o("stop")}, 0) AS INTEGER) = 1 AND COALESCE(${sensor}, '') = '' AND COALESCE(${mode}, '') = '' THEN 1 ELSE 0 END` : "0";
    const target = `CASE WHEN COALESCE(${sat}, '') = '' THEN 'システム ' || COALESCE(${sys}, '') || ': '
      WHEN COALESCE(${sensor}, '') <> '' OR COALESCE(${mode}, '') <> '' THEN TRIM(COALESCE(${sensor}, '') || ' ' || COALESCE(${mode}, '')) || ': ' ELSE '' END`;
    outage = `COALESCE(o."__障害", 0) AS "障害", ${o("start") ?? "NULL"} AS "障害の始め", ${o("expected") ?? "NULL"} AS "復旧見込み", ${recovered ?? "NULL"} AS "復旧日時",
  CASE WHEN o."__障害" IS NULL THEN 0 ELSE ${stopAll} END AS "撮像停止",
  ${o("reason") ?? "NULL"} AS "理由",
  CASE WHEN o."__障害" IS NULL THEN NULL ELSE ${target} || ${impactSql(o)} END AS "影響"`;
    join = `
LEFT JOIN (SELECT *, 1 AS "__障害" FROM ${r.table(OUTAGE)}) o ON ((COALESCE(${sat}, '') <> '' AND (NAME_KEY(${sat}) IN (${keys.join(", ")})${alias}))${bySystem})${recovered ? `
  AND (${recovered} IS NULL OR ${recovered} > NOW())` : ""}`;
  }
  const text = `SELECT ${c("name")} AS "衛星", ${series} AS "シリーズ", ${kind} AS "種別", ${system} AS "システム",
  ${outage}
FROM ${r.table(SAT)} s${join}
WHERE ${c("name")} IS NOT NULL`;
  return { name, lang: "sql", text, key: "衛星", time: "-", reload: 60 };
}

/** 発生中の障害の行（今の時刻で。復旧日時を過ぎたものは除く）。 */
const NOW_HIT = `("障害" = 1 AND ("障害の始め" IS NULL OR "障害の始め" <= NOW()) AND ("復旧日時" IS NULL OR "復旧日時" > NOW()))`;
/** これからの障害の行。 */
const PLANNED = `("障害" = 1 AND "障害の始め" > NOW() AND ("復旧日時" IS NULL OR "復旧日時" > NOW()))`;

/** パネルの問い: 衛星ごとの状態・理由・影響・復旧見込み（なしは未定）・見込み超過・障害予定（いちばん早い始め）と予定の内容。 */
export function satStatusSql(data: string): string {
  return `SELECT "衛星", "シリーズ", "種別", "システム",
  CASE WHEN COALESCE(MAX(${NOW_HIT} AND "撮像停止" = 1), 0) = 1 THEN '撮像停止' WHEN COALESCE(MAX(${NOW_HIT}), 0) = 1 THEN '制限あり' ELSE '稼働' END AS "状態",
  GROUP_CONCAT(CASE WHEN ${NOW_HIT} THEN NULLIF("理由", '') END, '、') AS "理由",
  GROUP_CONCAT(CASE WHEN ${NOW_HIT} THEN "影響" END, ' / ') AS "影響",
  CASE WHEN COALESCE(MAX(${NOW_HIT} AND "復旧見込み" IS NULL), 0) = 1 THEN NULL ELSE MAX(CASE WHEN ${NOW_HIT} THEN "復旧見込み" END) END AS "復旧見込み",
  COALESCE(MAX(${NOW_HIT} AND "復旧見込み" <= NOW()), 0) AS "見込み超過",
  MIN(CASE WHEN ${PLANNED} THEN "障害の始め" END) AS "障害予定",
  GROUP_CONCAT(CASE WHEN ${PLANNED} THEN COALESCE(NULLIF("理由", '') || '、', '') || "影響" END, ' / ') AS "予定の内容"
FROM ${q(data)}
GROUP BY "衛星"
ORDER BY CASE "種別" WHEN '光学' THEN 1 WHEN 'SAR' THEN 2 WHEN 'IR' THEN 3 ELSE 4 END, "シリーズ", "衛星"`;
}

/** パネル「衛星の状況」（1 分ごとに状態を計算し直す）。 */
export function satStatusPanel(id: string, data: string, at: [number, number, number, number]): Panel {
  return {
    id, kind: "satStatus", title: "衛星の状況", x: at[0], y: at[1], w: at[2], h: at[3], lang: "sql", text: satStatusSql(data), chart: null, map: [], number: null,
    body: "", script: "", pick: null, data, link: "filter", build: null, tick: 60,
    note: "衛星カタログと衛星の障害情報から（MIKAGE の撮像計画と同じ読み方）。撮像停止: 撮像停止・受付停止が発生中、制限あり: ほかの障害が発生中、稼働: 発生中の障害なし。"
      + `画像の数は画像カタログの撮像日時の直近 ${RECENT_DAYS[0]} 日・${RECENT_DAYS[1]} 日（センサーの名前を衛星名・別名と比べて数える）`,
  };
}

// ---- 直近の画像の数 -----------------------------------------------------------------------------------

export interface Shots {
  /** 直近 7 日・30 日の画像の数。 */
  recent: number;
  month: number;
  /** いちばん新しい撮像日時（30 日の中。なければ null）。 */
  last: string | null;
}

/** 画像カタログ 1 つの、直近 30 日の画像のセンサー・画像 ID・撮像日時を読む問い（日時の比べはサーバーへ送る）。 */
export function shotsSql(r: Resolver, table: string, now: number = Date.now()): string | null {
  if (!r.hasCol(IMG, "sensor") || !r.hasCol(IMG, "acquired")) return null;
  const t = q(r.col(IMG, "acquired"));
  const id = r.hasCol(IMG, "id") ? q(r.col(IMG, "id")) : "OBJECTID";
  const since = valueText(now - RECENT_DAYS[1] * 86400000);
  return `SELECT ${q(r.col(IMG, "sensor"))} AS "センサー", ${id} AS "画像", ${t} AS "撮像日時" FROM ${table} WHERE ${t} >= ${sqlQuote(since)}`;
}

/** 読んだ画像をセンサーの名前（名前を比べる形）ごとに数える（同じ画像 ID はカタログをまたいで 1 枚）。 */
export function tally(rows: unknown[][], now: number = Date.now()): Map<string, Shots> {
  const recentFrom = valueText(now - RECENT_DAYS[0] * 86400000);
  const monthFrom = valueText(now - RECENT_DAYS[1] * 86400000);
  const out = new Map<string, Shots>();
  const seen = new Set<string>();
  for (const [sensor, id, at] of rows) {
    const k = nameKey(sensor);
    const t = typeof at === "string" ? at : at === null || at === undefined ? "" : String(at);
    if (!k || !t || t < monthFrom) continue;
    const one = `${k}\u0000${nameKey(id) || t}`;
    if (seen.has(one)) continue;
    seen.add(one);
    const s = out.get(k) ?? { recent: 0, month: 0, last: null };
    s.month += 1;
    if (t >= recentFrom) s.recent += 1;
    if (!s.last || t > s.last) s.last = t;
    out.set(k, s);
  }
  return out;
}

/** 衛星の直近の画像の数（衛星名と別名のどれかのセンサーの画像。名前が重なれば 1 回だけ数える）。 */
export function shotsOf(names: string[], counts: Map<string, Shots>): Shots {
  const keys = [...new Set(names.map(nameKey).filter(Boolean))];
  const out: Shots = { recent: 0, month: 0, last: null };
  for (const k of keys) {
    const s = counts.get(k);
    if (!s) continue;
    out.recent += s.recent;
    out.month += s.month;
    if (s.last && (!out.last || s.last > out.last)) out.last = s.last;
  }
  return out;
}

/** 日時の短い言い方（今年なら「12/20 18:00」、ほかの年は年から）。 */
export function whenText(v: unknown, now: number = Date.now()): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(v ?? ""));
  if (!m) return String(v ?? "");
  const text = `${Number(m[2])}/${Number(m[3])} ${m[4]}:${m[5]}`;
  return m[1] === valueText(now).slice(0, 4) ? text : `${m[1]}/${text}`;
}
