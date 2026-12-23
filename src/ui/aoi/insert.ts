// 「AOI を選択」で選んだ IN_AOI(…) を、書いてある SQL に入れる（DOM なし）: 条件（WHERE）に足す・カーソルの所に入れる・書いてあるものを直す。
import { aoiSql } from "../../sql/builder";
import { splitAoi } from "../../sql/aoi";

/** SQL に書いてある IN_AOI（並びを文字で書いたもの）。 */
export interface AoiCall { start: number; end: number; shape: string; items: string[]; km: string }

const NAME = String.raw`(?:[\p{L}\p{N}_$]+|"[^"]+")`;
const COLUMN = String.raw`${NAME}(?:\s*\.\s*${NAME})?`;
// 位置は形状の列か、「経度, 緯度」
const CALL = new RegExp(String.raw`\bIN_AOI\s*\(\s*(${COLUMN}(?:\s*,\s*${COLUMN})?)\s*,\s*'((?:[^']|'')*)'\s*(?:,\s*(\d+(?:\.\d+)?)\s*)?\)`, "giu");

/** カーソルのところの IN_AOI（1 つしかなければ、カーソルがどこでもそれ）。 */
export function aoiCallAt(sql: string, caret: number): AoiCall | null {
  const all = [...sql.matchAll(CALL)].map((m): AoiCall => (
    { start: m.index, end: m.index + m[0].length, shape: m[1], items: splitAoi(m[2].replace(/''/g, "'")), km: m[3] ?? "" }));
  return all.find((c) => c.start <= caret && caret <= c.end) ?? (all.length === 1 ? all[0] : null);
}

// 引用符・コメントの中は飛ばし、括弧と語だけを見る
const PIECE = /'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\/|[();]|[\p{L}\p{N}_$]+/gu;
const AFTER = new Set(["GROUP", "HAVING", "WINDOW", "ORDER", "LIMIT"]);

interface Spots { from: number; join: boolean; where: number; or: boolean; end: number }
/** いちばん外の SELECT の、FROM・WHERE の後ろと条件の終わり（SELECT が 1 つでなければ null: どこに足すか決められない）。 */
function spots(sql: string): Spots | null {
  const out: Spots = { from: -1, join: false, where: -1, or: false, end: -1 };
  let depth = 0;
  let last = 0;
  for (const m of sql.matchAll(PIECE)) {
    const t = m[0];
    const w = t.toUpperCase();
    if (t === "(") depth++;
    else if (t === ")") depth--;
    else if (depth === 0) {
      if (["UNION", "INTERSECT", "EXCEPT"].includes(w)) return null;
      if (w === "FROM") out.from = m.index + 4;
      else if (w === "JOIN") out.join = true;
      else if (w === "WHERE") out.where = m.index + 5;
      else if (w === "OR" && out.where >= 0 && out.end < 0) out.or = true;
      else if (out.from >= 0 && out.end < 0 && (AFTER.has(w) || t === ";")) out.end = m.index;
    }
    if (!t.startsWith("--") && !t.startsWith("/*") && (out.end < 0)) last = m.index + t.length;
  }
  if (out.from < 0 || depth !== 0) return null;
  // 条件の終わり: 次の句の前（なければ、終わりのコメントの前）
  if (out.end < 0) out.end = Math.max(last, sql.replace(/(?:\s|--[^\n]*\n?)+$/, "").length);
  return out;
}

/** 位置の列のはじめの値: 結合があれば 1 つ目の表の別名つきで。 */
export function shapeOf(sql: string): string {
  const s = spots(sql);
  if (!s?.join) return "SHAPE";
  const m = new RegExp(String.raw`^\s*(${NAME})(?:\s+(?:AS\s+)?(${NAME}))?`, "iu").exec(sql.slice(s.from));
  const alias = m?.[2] && !/^(?:LEFT|RIGHT|FULL|INNER|CROSS|NATURAL|JOIN|ON|WHERE)$/i.test(m[2]) ? m[2] : m?.[1];
  return alias ? `${alias}.SHAPE` : "SHAPE";
}

/** 条件（WHERE）に足した SQL（足す所を決められなければ null）。 */
export function addToWhere(sql: string, shape: string, items: string[], km: string): string | null {
  const s = spots(sql);
  if (!s) return null;
  const aoi = aoiSql(shape, items, km);
  const tail = sql.slice(s.end);
  const rest = tail && !/^\s/.test(tail) ? `\n${tail}` : tail;
  if (s.where < 0) return `${sql.slice(0, s.end).trimEnd()}\nWHERE ${aoi}${rest}`;
  const own = sql.slice(s.where, s.end).trim();
  if (!own) return `${sql.slice(0, s.where)} ${aoi}${rest}`;
  // もとの条件が OR でも、AOI とは「どちらも」に
  return `${sql.slice(0, s.where)} ${aoi}\n  AND ${s.or ? `(${own}${own.includes("--") ? "\n" : ""})` : own}${rest}`;
}

/** カーソルの所（選んだ文字の代わり）に入れた SQL と、入れたあとのカーソル。 */
export function insertAt(sql: string, start: number, end: number, text: string): { sql: string; caret: number } {
  const before = sql.slice(0, start);
  const after = sql.slice(end);
  const put = `${before && !/[\s(]$/.test(before) ? " " : ""}${text}${after && !/^[\s),;]/.test(after) ? " " : ""}`;
  return { sql: before + put + after, caret: start + put.length };
}
