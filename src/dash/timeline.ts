// 「パネルを追加 ▸ MIKAGE ▸ タイムライン（ガントチャート）」: MIKAGE の表から、行（地点・衛星・依頼…）× 時間のタイムラインのグラフを 1 押しで足す
// （設計 A7「タイムライン（汎用）」: 期間は帯、時刻は点、色は列の値。テンプレート「地点ごとの撮像予定」「障害の期間」「依頼の期間」）。
// データは予定のカレンダーと同じもの（同じ問いのデータがあれば使う）。グラフはデータの記録をそのまま渡す（build.records）。
// 「撮像依頼の段取り」（2026-12-27 tsudo「この案で作る」）は、依頼ごとに 依頼の期間・撮像・判読 の 3 行。MIKAGE の表に進捗・前後関係の列は
// ないので、出力履歴と判読済みから計算したデータを足す（表は変えない）。
// 描くのはグラフの形「タイムライン」（ui/sql/chart-more.ts）。DOM なし（単体テストが読む）。
import { presetOf } from "./calendar";
import { freeSpot, type DataDef, type Panel } from "./model";
import type { NoteChart } from "../notes/note";
import type { Resolver } from "./templates";
import { quoteName } from "../sql/text";

export interface TimelinePreset {
  id: string;
  label: string;
  /** 使う表（TBL_…）。 */
  table: string;
  /** ほかに要る表・あれば使う表。 */
  needs?: string[];
  uses?: string[];
  hint: string;
}

const REQ = "TBL_IMAGING_REQUEST", HISTORY = "TBL_REQUEST_HISTORY", DONE = "TBL_IMAGE_DONE";
/** 段取りに出す依頼: 期間が終わってからの日数。 */
const STEPS_DAYS = 14;

export const TL_PRESETS: TimelinePreset[] = [
  { id: "shot", label: "地点ごとの撮像予定", table: "TBL_REQUEST_SHOT", hint: "行は依頼（地点）、撮像時刻を点で表示。衛星で色分け" },
  { id: "outage", label: "衛星の障害の期間", table: "TBL_SATELLITE_OUTAGE", hint: "行は衛星、発生〜復旧の帯（復旧前は復旧見込み、見込みもなければ現在まで）。復旧済み・復旧見込み・復旧未定で色分け" },
  { id: "request", label: "撮像依頼の期間", table: "TBL_IMAGING_REQUEST", hint: "行は依頼、開始〜終了の帯。状態で色分け" },
  { id: "event", label: "イベントの期間", table: "TBL_EVENT", hint: "行はイベント、開始〜終了の帯。種類で色分け" },
  { id: "steps", label: "撮像依頼の段取り", table: REQ, needs: [HISTORY], uses: [DONE], hint: "依頼ごとに、依頼の期間 → 撮像 → 判読 の 3 行。撮像済み・判読済みの割合を進捗として表示" },
];
/** 設定ファイルの表で足せるもの。 */
export const timelinesFor = (has: (table: string) => boolean): TimelinePreset[] => TL_PRESETS.filter((x) => [x.table, ...(x.needs ?? [])].every(has));

/** タイムラインにするもの: データ（なければ足す）と、パネルの問い・グラフの列。 */
export interface TimelineMade {
  data: DataDef;
  /** パネルの問い（"" はデータの記録をそのまま。{DATA} はデータの名前）。 */
  text: string;
  chart: NoteChart;
  title: string;
  note: string;
  /** パネルの大きさ（なしは 8 × 7）。 */
  size?: [number, number];
}

const q = quoteName;
const chartOf = (x: string, start: string, end: string, color: string): NoteChart => ({ kind: "timeline", x, ys: end ? [start, end] : [start], color });

/** MIKAGE の表 → タイムライン（列の名前は設定ファイルから）。表がなければ null。 */
export function timelineOf(id: string, r: Resolver): TimelineMade | null {
  const p = TL_PRESETS.find((x) => x.id === id);
  if (p?.id === "steps") return stepsOf(p, r);
  const base = p ? presetOf(id, r) : null;
  if (!p || !base) return null;
  const c = (role: string) => r.col(p.table, role);
  const has = (role: string) => c(role) !== role && r.hasCol(p.table, role);
  const made = (text: string, chart: NoteChart, note: string): TimelineMade => ({ data: base.data, text, chart, title: p.label, note });
  switch (id) {
    case "shot": {
      const lane = has("names") ? c("names") : c("requestId");
      return made("", chartOf(lane, c("passTime"), "", has("satellite") ? c("satellite") : ""), "撮像予定の撮像時刻（点）を依頼ごとに表示。点を押すとその撮像予定を選択");
    }
    case "outage": {
      // 終わり: 復旧日時、なければ復旧見込み、どちらもなければ今。色: 復旧済み・復旧見込み・復旧未定
      const ends = ["recovered", "expected"].filter(has).map((x) => q(c(x)));
      const state = [
        has("recovered") ? `WHEN ${q(c("recovered"))} IS NOT NULL THEN '復旧済み'` : "",
        has("expected") ? `WHEN ${q(c("expected"))} IS NOT NULL THEN '復旧見込み'` : "",
      ].filter(Boolean).join(" ");
      const lane = has("satellite") ? c("satellite") : has("system") ? c("system") : c("id");
      return made(
        `SELECT *, COALESCE(${[...ends, "NOW()"].join(", ")}) AS "障害の終わり", CASE ${state} ELSE '復旧未定' END AS "復旧" FROM {DATA}`,
        chartOf(lane, c("start"), "障害の終わり", "復旧"), "衛星ごとの障害の期間（発生〜復旧。復旧前は復旧見込み、見込みもなければ現在まで）。帯を押すとその障害を選択",
      );
    }
    case "request":
      return made("", chartOf(c("name"), c("start"), c("end"), has("status") ? c("status") : has("category") ? c("category") : ""), "撮像依頼の期間（開始〜終了）。帯を押すとその依頼を選択");
    case "event":
      return made("", chartOf(c("name"), c("start"), c("end"), has("kind") ? c("kind") : ""), "イベントの期間（開始〜終了）。帯を押すとそのイベントを選択");
  }
  return null;
}

/**
 * 撮像依頼の段取り: 期間が終わっていないか、終わって 14 日までの依頼を、期限の早い順に。
 * 撮像 = 出力履歴の採用の行の対象日（はじめ〜おわりの日）、進捗は撮像済み ÷ 出力した回数（同じ日・回・分担は 1 回。完了の依頼は 100%）。
 * 判読 = 画像が届いた撮像の対象日〜判読済みの日時（残りがあれば今まで）、進捗は判読済み ÷ 届いた画像。
 */
function stepsOf(p: TimelinePreset, r: Resolver): TimelineMade | null {
  if (!timelinesFor((t) => r.has(t)).includes(p)) return null;
  const has = (t: string, role: string) => r.col(t, role) !== role && r.hasCol(t, role);
  const col = (t: string, role: string) => q(r.col(t, role));
  const c = (role: string) => `d.${col(REQ, role)}`;
  const h = (role: string) => `h.${col(HISTORY, role)}`;
  const id = col(REQ, "id"), end = col(REQ, "end");
  // 同じ名前の依頼は行が混ざらないように、管理番号か ID を添える
  const mark = has(REQ, "managementNo") ? `COALESCE(NULLIF(${c("managementNo")}, ''), ${c("id")})` : c("id");
  const kept = ["id", "name", "managementNo", "group", "category", "status", "start", "end"].filter((x) => has(REQ, x));
  const conds = [`(${c("end")} IS NULL OR ${c("end")} >= datetime(NOW(), '-${STEPS_DAYS} days'))`, ...(has(REQ, "deleted") ? [`${c("deleted")} IS NULL`] : [])];
  const image = has(HISTORY, "imageId") ? `COALESCE(${h("imageId")}, '') <> ''` : "0";
  const captured = [...(has(HISTORY, "captured") ? [`${h("captured")} = '撮像済み'`] : []), image].join(" OR ");
  const turn = ["day", "occurrence", "part"].filter((x) => has(HISTORY, x)).map((x) => `COALESCE(${h(x)}, ${x === "occurrence" ? 1 : 0})`).join(" || '#' || ");
  const used = has(HISTORY, "result") ? ` AND ${h("result")} = '採用'` : "";
  const finished = has(REQ, "status") ? `r.${col(REQ, "status")} = '完了'` : "0";
  const row = (n: number, step: string, start: string, stop: string, done: string, before: string) =>
    `SELECT r.*, ${n} AS "順", r."依頼の名前" || ' ▸ ${step}' AS "作業", '${step}' AS "工程", ${start} AS "始まり", ${stop} AS "終わり", ${done} AS "進捗", ${before ? `r."依頼の名前" || ' ▸ ${before}'` : "NULL"} AS "前の作業"`;
  const read = r.has(DONE);
  const text = `WITH r AS (
  SELECT ${kept.map((x) => c(x)).join(", ")}, CASE WHEN COUNT(*) OVER (PARTITION BY ${c("name")}) > 1 THEN ${c("name")} || '（' || ${mark} || '）' ELSE COALESCE(${c("name")}, ${c("id")}) END AS "依頼の名前"
  FROM ${r.table(REQ)} d WHERE ${conds.join(" AND ")}
), t AS (
  SELECT ${h("requestId")} AS id, ${turn} AS turn, MIN(${h("targetDate")}) AS day, MAX(${captured}) AS done
  FROM ${r.table(HISTORY)} h WHERE ${h("requestId")} IN (SELECT ${id} FROM r)${used} GROUP BY 1, 2
)${read ? `, i AS (
  SELECT ${h("requestId")} AS id, ${h("imageId")} AS image, MIN(${h("targetDate")}) AS day, MAX(x.${col(DONE, "at")}) AS done
  FROM ${r.table(HISTORY)} h LEFT JOIN ${r.table(DONE)} x ON x.${col(DONE, "imageId")} = ${h("imageId")}
  WHERE ${h("requestId")} IN (SELECT ${id} FROM r) AND ${image} GROUP BY 1, 2
)` : ""}
SELECT * FROM (
  ${row(1, "依頼", `r.${col(REQ, "start")}`, `r.${end}`, "NULL", "")} FROM r
  UNION ALL
  ${row(2, "撮像", "MIN(t.day)", "datetime(MAX(t.day), '+1 day')", `CASE WHEN ${finished} THEN 1.0 ELSE ROUND(1.0 * SUM(t.done) / COUNT(*), 3) END`, "依頼")} FROM r JOIN t ON t.id = r.${id} GROUP BY r.${id}${read ? `
  UNION ALL
  ${row(3, "判読", "MIN(i.day)", "CASE WHEN COUNT(i.done) = COUNT(*) THEN MAX(i.done) ELSE NOW() END", "ROUND(1.0 * COUNT(i.done) / COUNT(*), 3)", "撮像")} FROM r JOIN i ON i.id = r.${id} GROUP BY r.${id}` : ""}
) ORDER BY ${end} IS NULL, ${end}, ${id}, "順"`;
  return {
    data: { name: p.label, lang: "sql", text, key: r.col(REQ, "id"), time: "-" }, text: "", title: p.label, size: [12, 9],
    chart: { kind: "timeline", x: "作業", ys: ["始まり", "終わり", "進捗"], color: "工程", levels: ["前の作業"], opts: { sort: "data" } },
    note: `期間の終了前か、終了から ${STEPS_DAYS} 日以内の撮像依頼を期限の早い順に表示。撮像の進捗は 撮像済み ÷ 出力した回数（完了の依頼は 100%）${read ? "、判読の進捗は 判読済み ÷ 届いた画像" : "。設定ファイルに判読済みの表がないため判読の行なし"}。帯を押すとその依頼を選択`,
  };
}

/** タイムラインのパネル（データ name の記録。問いがデータの記録そのままなら build.records で）。 */
export function timelinePanel(blank: Panel, m: TimelineMade, name: string, all: Panel[]): Panel {
  const own = m.text ? m.text.replaceAll("{DATA}", q(name)) : "";
  const [w, h] = m.size ?? [8, 7];
  return {
    ...blank, ...freeSpot(all, w, h), w, h, title: m.title, data: name, lang: "sql", text: own, chart: m.chart, link: "highlight", note: m.note,
    build: own ? null : { group: "", time: "", measure: "count", of: "", split: "", records: true },
  };
}
