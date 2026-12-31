// 「パネルを追加 ▸ MIKAGE ▸ 撮像依頼の流れ（ファネル）」（設計 B5「流れのファネル」）: 撮像依頼 → 撮像 → 画像 → 判読 → 通報 の
// 件数と、途中で進まなかった件数を、グラフの形「ファネル」で（ui/sql/chart-more.ts）。依頼ごとに 1 行、段の列は 1（進んだ）・0。
// 撮像: 依頼の出力履歴が「撮像済み」か画像あり。画像: 履歴に画像 ID。判読: その画像が判読済み。通報: その画像の観測記録に通報記録。
// データ「撮像依頼の流れ」は撮像依頼の表に段の列を足した問い（ダッシュボードのパネルの問いはデータの表だけを読むので、MIKAGE の表を
// 合わせるのはデータの側で）。ID の列は依頼 ID（ほかの撮像依頼のデータと自動でつなぐ）、期間は依頼の開始。DOM なし（単体テストが読む）。
import { freeSpot, type DataDef, type Panel } from "./model";
import type { NoteChart } from "../notes/note";
import type { Resolver } from "./templates";
import { quoteName } from "../sql/text";

export const FUNNEL_TABLES = ["TBL_IMAGING_REQUEST", "TBL_REQUEST_HISTORY", "TBL_IMAGE_DONE", "TBL_OBSERVATION", "TBL_ALERT_LOG"];
export const FUNNEL_STAGES = ["撮像依頼", "撮像", "画像", "判読", "通報"];

export interface FunnelMade {
  /** データ（撮像依頼 1 件が 1 行、段の列つき）。 */
  data: DataDef;
  chart: NoteChart;
  /** 足せなかった段（設定ファイルに表なし）。 */
  missing: string[];
}

const q = quoteName;

/** MIKAGE の表 → 撮像依頼の流れ（列の名前は設定ファイルから）。撮像依頼の表がなければ null。ない表の段は 0 にして missing に。 */
export function requestFunnelOf(r: Resolver): FunnelMade | null {
  if (!r.has(FUNNEL_TABLES[0])) return null;
  const col = (t: string, role: string) => q(r.col(t, role));
  const has = (t: string, role: string) => r.col(t, role) !== role && r.hasCol(t, role);
  const [REQ, HIST, DONE, OBS, LOG] = FUNNEL_TABLES;
  const reqId = col(REQ, "id");
  const missing: string[] = [];
  const flag = (stage: string, tables: string[], cond: () => string) => {
    const lack = tables.filter((t) => !r.has(t));
    if (lack.length) {
      missing.push(stage);
      return `0 AS ${q(stage)}`;
    }
    return `CASE WHEN EXISTS (${cond()}) THEN 1 ELSE 0 END AS ${q(stage)}`;
  };
  const h = () => `${r.table(HIST)} h`;
  const hReq = () => `h.${col(HIST, "requestId")} = d.${reqId}`;
  const image = () => `h.${col(HIST, "imageId")} IS NOT NULL AND h.${col(HIST, "imageId")} <> ''`;
  const captured = () => (has(HIST, "captured") ? `(h.${col(HIST, "captured")} = '撮像済み' OR ${image()})` : image());
  const notDeleted = has(OBS, "deleted") ? ` AND o.${col(OBS, "deleted")} IS NULL` : "";
  const parts = [
    `1 AS ${q(FUNNEL_STAGES[0])}`,
    flag("撮像", [HIST], () => `SELECT 1 FROM ${h()} WHERE ${hReq()} AND ${captured()}`),
    flag("画像", [HIST], () => `SELECT 1 FROM ${h()} WHERE ${hReq()} AND ${image()}`),
    flag("判読", [HIST, DONE], () => `SELECT 1 FROM ${h()} JOIN ${r.table(DONE)} x ON x.${col(DONE, "imageId")} = h.${col(HIST, "imageId")} WHERE ${hReq()}`),
    flag("通報", [HIST, OBS, LOG], () => `SELECT 1 FROM ${h()} JOIN ${r.table(OBS)} o ON o.${col(OBS, "imageId")} = h.${col(HIST, "imageId")}${notDeleted} JOIN ${r.table(LOG)} a ON a.${col(LOG, "obsId")} = o.${col(OBS, "id")} WHERE ${hReq()}`),
  ];
  const team = has(REQ, "group") ? r.col(REQ, "group") : "";
  const notGone = has(REQ, "deleted") ? ` WHERE d.${col(REQ, "deleted")} IS NULL` : "";
  return {
    data: { name: "撮像依頼の流れ", lang: "sql", text: `SELECT d.*, ${parts.join(",\n  ")}\nFROM ${r.table(REQ)} d${notGone}`, key: r.col(REQ, "id"), time: r.col(REQ, "start") },
    chart: { kind: "funnel", x: FUNNEL_STAGES[0], ys: [], color: team, levels: FUNNEL_STAGES.slice(1) },
    missing,
  };
}

/** ファネルのパネル（データ name の記録をそのまま。build.records）。 */
export function funnelPanel(blank: Panel, m: FunnelMade, name: string, all: Panel[]): Panel {
  const [w, h] = [8, 7];
  return {
    ...blank, ...freeSpot(all, w, h), w, h, title: "撮像依頼の流れ", data: name, lang: "sql", text: "", chart: m.chart, link: "filter",
    build: { group: "", time: "", measure: "count", of: "", split: "", records: true },
    note: `撮像依頼 → 撮像（出力履歴が撮像済みか画像あり）→ 画像 → 判読（判読済み）→ 通報（その画像の観測記録に通報記録あり）の件数。右は前の段から進まなかった数。段・進まなかった数を押すとその依頼を選択${m.missing.length ? `。設定ファイルに表がなく 0 の段: ${m.missing.join("・")}` : ""}`,
  };
}
