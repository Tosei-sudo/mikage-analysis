// 結果を CSV・TSV に（MIKAGE の analysis.py の csv_text・tsv_text と同じ。表計算ソフトが式として読む値は ' を前に付ける）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";

/** =・+・-・@・タブ・CR で始まる値に ' を前に（-12.5 のような数はそのまま）。 */
export function formulaSafe(text: string): string {
  if (["=", "+", "-", "@", "\t", "\r"].includes(text.slice(0, 1)) && !/^[-+]?\d[\d.,]*(?:[eE][-+]?\d+)?$/.test(text)) return "'" + text;
  return text;
}

export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Uint8Array) return [...value].map((b) => b.toString(16).padStart(2, "0")).join("");
  return String(value);
}

const csvCell = (text: string, delimiter: string) => (/["\r\n]/.test(text) || text.includes(delimiter) ? `"${text.replace(/"/g, '""')}"` : text);

/** 列名も式にしない（SQL の別名も人が書ける）。行は CRLF。 */
export function csvText(columns: string[], rows: SqlValue[][] | unknown[][], delimiter = ","): string {
  const lines = [columns.map((c) => csvCell(formulaSafe(String(c)), delimiter)).join(delimiter)];
  for (const r of rows) lines.push(r.map((v) => csvCell(formulaSafe(cellText(v)), delimiter)).join(delimiter));
  return lines.join("\r\n") + "\r\n";
}

const tsvCell = (text: string) => formulaSafe(text.replace(/[\t\r\n]/g, " "));

/** 表計算ソフトに貼る形（タブ区切り。改行・タブは空白に）。 */
export function tsvText(columns: string[], rows: SqlValue[][] | unknown[][]): string {
  const lines = [columns.map((c) => tsvCell(String(c))).join("\t")];
  for (const r of rows) lines.push(r.map((v) => tsvCell(cellText(v))).join("\t"));
  return lines.join("\n") + "\n";
}

/** 結果の列が持つもの: INTEGER・REAL・TEXT（NULL は除いて）。 */
export function columnType(values: Iterable<unknown>): "INTEGER" | "REAL" | "TEXT" {
  let kind = "" as "" | "INTEGER" | "REAL";
  for (const v of values) {
    if (v === null || v === undefined) continue;
    if (typeof v === "bigint") {
      kind = kind || "INTEGER";
      continue;
    }
    if (typeof v !== "number") return "TEXT";
    kind = !Number.isInteger(v) || kind === "REAL" ? "REAL" : "INTEGER";
  }
  return kind || "TEXT";
}
