// ログ分析の行を、SQL の表 LOGS と CSV の 1 行に（同じ列）。DOM なし。
import { col, type Column } from "../sql/engine";
import { columnIn, oraIn } from "./causes";
import type { Built } from "./match";
import type { Line } from "./model";
import { exact, whatOf } from "./words";

export const LOG_COLUMNS: Column[] = [
  col("TIME", "TEXT", { date: true }), col("SIDE"), col("LEVEL"), col("COMPUTER"), col("USER_NAME"), col("KIND"), col("ACTION"), col("WHAT"), col("RESULT"), col("TABLE_NAME"),
  col("SERVICE"), col("CODE"), col("ORA"), col("CAUSE"), col("MESSAGE"), col("ROW_COUNT", "INTEGER"), col("ELAPSED_MS", "INTEGER"), col("REFUSED_COLUMNS"),
  col("FAILURE_ID"), col("LOG_TIME", "TEXT", { date: true }), col("CLOCK_SURE", "INTEGER"),
  col("SCREEN"), col("PANEL"),
];

/** 1 行（LOG_COLUMNS の順）。table: 行の表。FAILURE_ID は、失敗と、その失敗に結んだサーバーの行・続いた知らせで同じ。 */
export function logRow(l: Line, b: Built, table = ""): unknown[] {
  const id = b.owner.get(l.key) ?? b.echo.get(l.key) ?? (b.failures.has(l.key) ? l.key : null);
  const f = id ? b.failures.get(id) : undefined;
  const numbers = [...new Set(l.refused.flatMap((r) => Object.keys(r.columns)))];
  return [
    exact(l.at), l.web ? "web" : l.side, l.level, l.from || null, l.user || null, l.kind || null, l.action || null, whatOf(l), l.result || null, f?.table || table || null,
    l.service || null, l.code || null, oraIn([l.text, ...l.refused.map((r) => r.why)].join("\n")) || null, f?.cause.title ?? null, l.text || null, l.rows, l.ms,
    columnIn(l.text)?.column ?? (numbers.length ? numbers.join(",") : null), id, exact(l.raw), l.sure ? 1 : 0,
    l.screen || null, l.panels.join("、") || null,
  ];
}
