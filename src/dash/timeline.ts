// 「パネルを追加 ▸ MIKAGE ▸ タイムライン」: MIKAGE の表から、行（地点・衛星・依頼…）× 時間のタイムラインのグラフを 1 押しで足す
// （設計 A7「タイムライン（汎用）」: 期間は帯、時刻は点、色は列の値。テンプレート「地点ごとの撮像予定」「障害の期間」「依頼の期間」）。
// データは予定のカレンダーと同じもの（同じ問いのデータがあれば使う）。グラフはデータの記録をそのまま渡す（build.records）。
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
  hint: string;
}

export const TL_PRESETS: TimelinePreset[] = [
  { id: "shot", label: "地点ごとの撮像予定", table: "TBL_REQUEST_SHOT", hint: "行は依頼（地点）、撮像時刻を点で。衛星で色分け" },
  { id: "outage", label: "衛星の障害の期間", table: "TBL_SATELLITE_OUTAGE", hint: "行は衛星、発生〜復旧の帯（復旧前は復旧見込み、見込みもなければ今まで）。復旧済み・復旧見込み・復旧未定で色分け" },
  { id: "request", label: "撮像依頼の期間", table: "TBL_IMAGING_REQUEST", hint: "行は依頼、開始〜終了の帯。状態で色分け" },
  { id: "event", label: "イベントの期間", table: "TBL_EVENT", hint: "行はイベント、開始〜終了の帯。種類で色分け" },
];

/** タイムラインにするもの: データ（なければ足す）と、パネルの問い・グラフの列。 */
export interface TimelineMade {
  data: DataDef;
  /** パネルの問い（"" はデータの記録をそのまま。{DATA} はデータの名前）。 */
  text: string;
  chart: NoteChart;
  title: string;
  note: string;
}

const q = quoteName;
const chartOf = (x: string, start: string, end: string, color: string): NoteChart => ({ kind: "timeline", x, ys: end ? [start, end] : [start], color });

/** MIKAGE の表 → タイムライン（列の名前は設定ファイルから）。表がなければ null。 */
export function timelineOf(id: string, r: Resolver): TimelineMade | null {
  const p = TL_PRESETS.find((x) => x.id === id);
  const base = p ? presetOf(id, r) : null;
  if (!p || !base) return null;
  const c = (role: string) => r.col(p.table, role);
  const has = (role: string) => c(role) !== role && r.hasCol(p.table, role);
  const made = (text: string, chart: NoteChart, note: string): TimelineMade => ({ data: base.data, text, chart, title: p.label, note });
  switch (id) {
    case "shot": {
      const lane = has("names") ? c("names") : c("requestId");
      return made("", chartOf(lane, c("passTime"), "", has("satellite") ? c("satellite") : ""), "撮像予定の撮像時刻（点）を依頼ごとに。点を押すとその撮像予定を選ぶ");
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
        chartOf(lane, c("start"), "障害の終わり", "復旧"), "衛星ごとの障害の期間（発生〜復旧。復旧前は復旧見込み、見込みもなければ今まで）。帯を押すとその障害を選ぶ",
      );
    }
    case "request":
      return made("", chartOf(c("name"), c("start"), c("end"), has("status") ? c("status") : has("category") ? c("category") : ""), "撮像依頼の期間（開始〜終了）。帯を押すとその依頼を選ぶ");
    case "event":
      return made("", chartOf(c("name"), c("start"), c("end"), has("kind") ? c("kind") : ""), "イベントの期間（開始〜終了）。帯を押すとそのイベントを選ぶ");
  }
  return null;
}

/** タイムラインのパネル（データ name の記録。問いがデータの記録そのままなら build.records で）。 */
export function timelinePanel(blank: Panel, m: TimelineMade, name: string, all: Panel[]): Panel {
  const own = m.text ? m.text.replaceAll("{DATA}", q(name)) : "";
  const [w, h] = [8, 7];
  return {
    ...blank, ...freeSpot(all, w, h), w, h, title: m.title, data: name, lang: "sql", text: own, chart: m.chart, link: "highlight", note: m.note,
    build: own ? null : { group: "", time: "", measure: "count", of: "", split: "", records: true },
  };
}
