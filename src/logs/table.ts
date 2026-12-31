// ログ分析で読んだ行を、SQL の画面の表 LOGS にする。
import type { PageTable } from "../ui/sql/state";
import { LOG_COLUMNS, logRow } from "./rows";
import { built, tableOfLine, usedOf } from "./state";

export const logTable: PageTable = {
  name: "LOGS", title: "ログ分析で読み込んだ行（監査ログと ArcGIS Server のログ）", columns: LOG_COLUMNS,
  rows: () => { const b = built.peek(); return b.lines.map((l) => logRow(l, b, tableOfLine(l))); },
  used: () => usedOf(built.peek().lines),
};

/** 「SQL で集計」の始めの問い。 */
export const LOG_SQL = `-- ログ分析で読み込んだ行（LOGS）の失敗を、原因・表・日ごとに集計
SELECT CAUSE, TABLE_NAME, substr(TIME, 1, 10) AS DAY, COUNT(DISTINCT FAILURE_ID) AS N, COUNT(DISTINCT USER_NAME) AS PEOPLE
FROM LOGS
WHERE SIDE <> 'server' AND FAILURE_ID IS NOT NULL
GROUP BY CAUSE, TABLE_NAME, DAY
ORDER BY N DESC`;
