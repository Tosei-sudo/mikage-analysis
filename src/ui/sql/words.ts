// SQL の色分けと、色分け・入力の候補（hints/）が使うキーワードと関数（DOM を使わない部分）。
import SCHEMA from "../../schema/mikage-schema.json";
import type { Column } from "../../sql/engine";
import type { Table } from "../../sql/esri-read";
import { esriType } from "../../sql/esri-read";

export const KEYWORDS = `SELECT FROM WHERE GROUP BY HAVING ORDER LIMIT OFFSET UNION ALL INTERSECT EXCEPT WITH RECURSIVE VALUES AS JOIN INNER LEFT RIGHT FULL OUTER CROSS ON USING
AND OR NOT IN BETWEEN IS NULL LIKE GLOB ESCAPE CASE WHEN THEN ELSE END EXISTS DISTINCT ASC DESC NULLS FIRST LAST CAST OVER PARTITION WINDOW ROWS RANGE
UNBOUNDED PRECEDING FOLLOWING CURRENT ROW FILTER TRUE FALSE`.split(/\s+/);
/** 入力の候補と色分けの関数。どれもリファレンス（src/reference/）に説明がある（tests/unit/reference.test.ts）。 */
export const FUNCTIONS = `COUNT SUM AVG MIN MAX TOTAL MEDIAN STDDEV PERCENTILE PERCENTILE_CONT PERCENTILE_DISC GROUP_CONCAT STRING_AGG
ABS SIGN ROUND FLOOR CEIL CEILING TRUNC MOD SQRT POWER POW EXP LN LOG LOG10 LOG2 SIN COS TAN ASIN ACOS ATAN ATAN2 RADIANS DEGREES PI RANDOM
COALESCE IFNULL NULLIF IIF IF TYPEOF LENGTH LOWER UPPER TRIM LTRIM RTRIM SUBSTR SUBSTRING REPLACE INSTR CONCAT CONCAT_WS PRINTF FORMAT CHAR UNICODE HEX
DATE TIME DATETIME STRFTIME JULIANDAY UNIXEPOCH TIMEDIFF DAYS_BETWEEN HOURS_BETWEEN MINUTES_BETWEEN NOW YEAR QUARTER MONTH DAY HOUR WEEKDAY
ROW_NUMBER RANK DENSE_RANK PERCENT_RANK CUME_DIST NTILE LAG LEAD FIRST_VALUE LAST_VALUE NTH_VALUE
JSON_EXTRACT JSON_EACH JSON_TREE JSON_ARRAY_LENGTH JSON_VALID JSON_GROUP_ARRAY JSON_GROUP_OBJECT JSON_OBJECT JSON_ARRAY
ST_INTERSECTS ST_DISTANCE_KM ST_NEAR IN_AOI SAT_POINT SAT_LAT SAT_LON SAT_ALT_KM SAT_TRACK SAT_EPOCH SAT_REACH SAT_SERIES CLOUD_COVER CLOUD_ICON SUN_ELEVATION
NAME_KEY NAME_IN_LIST NAME_SIMILAR PATH_HEAD LEVEL_NAME CATEGORY_NAME HAS_CATEGORY`.split(/\s+/);
const KW = new Set(KEYWORDS);
const FN = new Set(FUNCTIONS);

const L = "\\p{L}\\p{M}_";
const W = "\\p{L}\\p{M}\\p{N}_";
const PIECE = new RegExp(
  [
    "(?<comment>--[^\\n]*|\\/\\*[\\s\\S]*?(?:\\*\\/|$))",
    "(?<str>'(?:[^']|'')*'?)",
    '(?<qid>"(?:[^"]|"")*"?|\\[[^\\]]*\\]?|`(?:[^`]|``)*`?)',
    "(?<num>\\b(?:0[xX][0-9a-fA-F]+|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][+-]?\\d+)?))",
    `(?<param>:[${L}][${W}]*)`,
    `(?<word>[${L}][${W}]*)`,
  ].join("|"),
  "gu",
);

export type Piece = [kind: string, text: string];

/** SQL を色分けの部品に（すべての文字を残す。kind: plain・comment・str・qid・num・param・kw・fn・tbl・word）。 */
export function pieces(sql: string, tableNames: Set<string>): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of sql.matchAll(PIECE)) {
    if (m.index > at) out.push(["plain", sql.slice(at, m.index)]);
    const g = m.groups!;
    let kind = Object.keys(g).find((k) => g[k] !== undefined)!;
    if (kind === "word") {
      const up = m[0].toUpperCase();
      if (KW.has(up)) kind = "kw";
      else if (FN.has(up) && /^\s*\(/.test(sql.slice(m.index + m[0].length))) kind = "fn";
      else if (tableNames.has(up)) kind = "tbl";
    }
    out.push([kind, m[0]]);
    at = m.index + m[0].length;
  }
  if (at < sql.length) out.push(["plain", sql.slice(at)]);
  return out;
}

const schemaFields = SCHEMA.tables as Record<string, { fields: { name: string; role?: string; type: string; alias?: string }[] }>;
const SCHEMA_TYPES: Record<string, Column["type"]> = { INTEGER: "INTEGER", DOUBLE: "REAL", FLOAT: "REAL", SHORT: "INTEGER", LONG: "INTEGER" };

/** レイヤーの情報を聞く前の、表の列の見込み（MIKAGE の表の定義と、設定ファイルの属性名の対応から）。 */
export function guessColumns(table: Table): Column[] {
  if (table.columns.length) return table.columns;
  const def = schemaFields[table.kind];
  if (!def) return [];
  const out: Column[] = [{ name: "OBJECTID", type: "INTEGER", oid: true, alias: "", role: "" }];
  const seen = new Set(["objectid"]);
  for (const f of def.fields) {
    const name = (f.role && table.roles[f.role]) || f.name;
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    out.push({ name, type: SCHEMA_TYPES[f.type] ?? esriType(f.type), role: f.role ?? "", alias: f.alias ?? "", ...(f.type === "DATE" ? { date: true } : {}) });
  }
  return out;
}
