// 一覧の CSV（出している行と順のまま）。
import { current, saidOf, usedTables } from "../../core/classification";
import { valueText } from "../../core/zone";
import { fileStamp, saveCsv } from "../../export/save";
import { csvText } from "../../sql/csv";
import type { Row } from "../api";
import { levelOfRow, levelOfRows, leveled } from "../levels";
import * as m from "../model";
import * as st from "../state";

const day = (v: number | null) => (v === null ? "" : m.dayField(v));
const time = (v: number | null) => (v === null ? "" : valueText(v, true));

const COLUMNS: [string, (r: Row) => unknown][] = [
  ["番号", (r) => r.no], ["プロジェクト", (r) => st.projectOf(r.project)?.name], ["題名", (r) => r.title], ["種類", (r) => st.optionOf(r.kind)?.name], ["状態", (r) => st.optionOf(r.state)?.name],
  ["区分", (r) => m.CLASS_WORD[r.stateClass]], ["優先度", (r) => m.PRIORITY_WORD[r.priority]], ["影響", (r) => (r.impact ? m.IMPACT_WORD[r.impact] : "")], ["担当", (r) => (r.assignee ? st.nameOf(r.assignee) : "")],
  ["報告者", (r) => st.nameOf(r.reporter)], ["報告", (r) => time(r.reportedAt)], ["部品", (r) => st.optionOf(r.part)?.name], ["ラベル", (r) => r.labels.join("・")], ["開始", (r) => day(r.start)], ["期限", (r) => day(r.due)],
  ["解決の目標", (r) => time(r.resolveDue)], ["完了", (r) => time(r.closedAt)], ["発生バージョン", (r) => r.foundVersion], ["修正バージョン", (r) => r.fixedVersion], ["親チケット", (r) => st.rowOf(r.parent)?.no],
  ["スプリント", (r) => st.planOf(r.sprint)?.name], ["リリース", (r) => st.planOf(r.release)?.name], ["見積り（時間）", (r) => r.estimate], ["作業時間", (r) => r.spent], ["エラーコード", (r) => r.errorCode],
  ["承認", (r) => m.APPROVAL_WORD[r.approval]], ["更新", (r) => time(r.activityAt)],
];

/** チケットの表（機密区分の印と監査ログのため）。 */
export const ticketTables = () => usedTables(["TBL_TICKET"]);

export function saveList(rows: Row[]): void {
  const part = (which: "level" | "category") => (r: Row) => { const x = levelOfRow(r); return x ? saidOf(x, "name", which) : ""; };
  const columns: typeof COLUMNS = [...COLUMNS, ...(leveled.value ? [["機密区分", part("level")] as const, ...(current.value.categories.length ? [["情報の種類", part("category")] as const] : [])] : [])].map(([name, f]) => [name, f]);
  const text = csvText(columns.map(([name]) => name), rows.map((r) => columns.map(([, f]) => f(r) ?? "")));
  saveCsv(`チケット_${fileStamp()}.csv`, text, { what: "web-tickets", used: ticketTables(), raised: levelOfRows(rows), count: rows.length });
}
