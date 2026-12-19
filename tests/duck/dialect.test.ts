// 試作（DuckDB を試す）: SQLite でよく書く書き方が DuckDB でどうなるか（同じ表に両方で流す）。
import { writeFileSync } from "node:fs";
import { beforeAll, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { DuckDatabase } from "../../src/sql/duck";

beforeAll(async () => setSqlite(await sqlite3InitModule()));

const T = [col("OBJECTID", "INTEGER", { oid: true }), col("KIND"), col("NAME"), col("ACQ_TIME"), col("REG_TIME"), col("SCORE", "REAL"), col("N", "INTEGER"), col("SHAPE")];
const ROWS = [
  [1, "船", "Alpha", "2026-11-01 09:00:00", "2026-11-03 21:00:00", 0.9, 7, "POINT (139.7 35.4)"],
  [2, "船", "alpha", "2026-11-15 10:30:00", "2026-11-16 10:30:00", 0.4, 2, "POINT (139.8 35.5)"],
  [3, "車", "Beta", "2026-12-02 23:59:59", null, null, 5, null],
  [4, null, "ガンマ", "2025-01-31 00:00:00", "2025-02-01 00:00:00", 0.7, null, "POINT (139.6 35.3)"],
];
const CASES: [string, string][] = [
  ["整数の割り算", "SELECT N / 2 AS v FROM T ORDER BY OBJECTID"],
  ["LIKE の大文字・小文字", "SELECT COUNT(*) AS v FROM T WHERE NAME LIKE 'alpha'"],
  ["文字と数の比べ（'7' = 7）", "SELECT COUNT(*) AS v FROM T WHERE N = '7'"],
  ["二重引用符の文字（\"船\"）", "SELECT COUNT(*) AS v FROM T WHERE KIND = \"船\""],
  ["GROUP BY にない列（bare column）", "SELECT KIND, NAME, MAX(SCORE) AS v FROM T GROUP BY KIND ORDER BY KIND"],
  ["date(日時)", "SELECT date(ACQ_TIME) AS v FROM T ORDER BY OBJECTID"],
  ["date('now')", "SELECT date('now') IS NOT NULL AS v"],
  ["date(…, '+1 day')", "SELECT date(ACQ_TIME, '+1 day') AS v FROM T ORDER BY OBJECTID"],
  ["strftime('%Y-%m', 日時)", "SELECT strftime('%Y-%m', ACQ_TIME) AS v FROM T ORDER BY OBJECTID"],
  ["strftime('%w', 日時)（曜日）", "SELECT strftime('%w', ACQ_TIME) AS v FROM T ORDER BY OBJECTID"],
  ["julianday の差（日数）", "SELECT ROUND(julianday(REG_TIME) - julianday(ACQ_TIME), 2) AS v FROM T ORDER BY OBJECTID"],
  ["日時 - 日時（文字のまま）", "SELECT REG_TIME - ACQ_TIME AS v FROM T ORDER BY OBJECTID"],
  ["substr(日時, 1, 7)", "SELECT substr(ACQ_TIME, 1, 7) AS v FROM T ORDER BY OBJECTID"],
  ["日時 >= '2026-11-10'", "SELECT COUNT(*) AS v FROM T WHERE ACQ_TIME >= '2026-11-10'"],
  ["IIF", "SELECT IIF(SCORE > 0.5, '高', '低') AS v FROM T ORDER BY OBJECTID"],
  ["IFNULL", "SELECT IFNULL(KIND, '不明') AS v FROM T ORDER BY OBJECTID"],
  ["MAX(a, b)（2 つのうち大きい方）", "SELECT MAX(N, 3) AS v FROM T ORDER BY OBJECTID"],
  ["MIN(a, b)", "SELECT MIN(N, 3) AS v FROM T ORDER BY OBJECTID"],
  ["TOTAL", "SELECT TOTAL(SCORE) AS v FROM T"],
  ["GROUP_CONCAT", "SELECT GROUP_CONCAT(NAME) AS v FROM (SELECT NAME FROM T ORDER BY OBJECTID)"],
  ["GROUP_CONCAT(x, '、')", "SELECT GROUP_CONCAT(NAME, '、') AS v FROM (SELECT NAME FROM T ORDER BY OBJECTID)"],
  ["printf", "SELECT printf('%.1f', SCORE) AS v FROM T ORDER BY OBJECTID"],
  ["INSTR", "SELECT INSTR(NAME, 'a') AS v FROM T ORDER BY OBJECTID"],
  ["数 || 文字", "SELECT N || '件' AS v FROM T ORDER BY OBJECTID"],
  ["substr(数, …)", "SELECT substr(N, 1, 1) AS v FROM T ORDER BY OBJECTID"],
  ["CAST('12abc' AS INTEGER)", "SELECT CAST('12abc' AS INTEGER) AS v"],
  ["CAST(数 AS TEXT)", "SELECT CAST(N AS TEXT) AS v FROM T ORDER BY OBJECTID"],
  ["typeof", "SELECT typeof(SCORE) AS v FROM T ORDER BY OBJECTID"],
  ["比べた結果の合計 SUM(x > y)", "SELECT SUM(SCORE > 0.5) AS v FROM T"],
  ["比べた結果を返す", "SELECT SCORE > 0.5 AS v FROM T ORDER BY OBJECTID"],
  ["NULL の並び（ORDER BY 昇順）", "SELECT KIND AS v FROM T ORDER BY KIND"],
  ["LIMIT -1", "SELECT OBJECTID AS v FROM T ORDER BY OBJECTID LIMIT -1"],
  ["CASE で数と文字をまぜる", "SELECT CASE WHEN N > 4 THEN N ELSE 'なし' END AS v FROM T ORDER BY OBJECTID"],
  ["UNION で型をまぜる", "SELECT N AS v FROM T WHERE OBJECTID = 1 UNION ALL SELECT NAME FROM T WHERE OBJECTID = 2"],
  ["AVG(文字の列)", "SELECT AVG(NAME) AS v FROM T"],
  ["列の名前（別名なし）", "SELECT COUNT(*), AVG(SCORE), KIND FROM T GROUP BY KIND ORDER BY KIND"],
  ["カンマと JOIN のまぜ書き", "SELECT COUNT(*) AS v FROM T a, T b LEFT JOIN T c ON a.OBJECTID = c.OBJECTID WHERE a.OBJECTID = b.OBJECTID"],
  ["GLOB", "SELECT COUNT(*) AS v FROM T WHERE NAME GLOB 'A*'"],
  ["rowid", "SELECT rowid AS v FROM T ORDER BY OBJECTID LIMIT 1"],
  ["MEDIAN（足した関数）", "SELECT MEDIAN(N) AS v FROM T"],
  ["ST_INTERSECTS（足した関数）", "SELECT COUNT(*) AS v FROM T WHERE ST_INTERSECTS(SHAPE, 'POLYGON ((139.65 35.35, 139.75 35.35, 139.75 35.45, 139.65 35.45, 139.65 35.35))') = 1"],
  [":値（:from）", "SELECT COUNT(*) AS v FROM T WHERE ACQ_TIME >= :from"],
  ["WITH RECURSIVE（日付の並び）", "WITH RECURSIVE d(x) AS (SELECT '2026-11-01' UNION ALL SELECT date(x, '+1 day') FROM d WHERE x < '2026-11-03') SELECT x AS v FROM d"],
  ["窓関数 LAG", "SELECT OBJECTID - LAG(OBJECTID) OVER (ORDER BY OBJECTID) AS v FROM T ORDER BY OBJECTID"],
  ["COUNT(*) FILTER", "SELECT COUNT(*) FILTER (WHERE SCORE > 0.5) AS v FROM T"],
  ["日本語の列名・別名", "SELECT KIND AS 種別, COUNT(*) AS 件数 FROM T GROUP BY 1 ORDER BY 1"],
];

it("dialect", () => {
  const sq = new Database(), dk = new DuckDatabase();
  for (const db of [sq, dk]) db.add("T", T, ROWS);
  const out: unknown[] = [];
  const show = (f: () => { columns: string[]; rows: unknown[][] }) => {
    try {
      const r = f();
      return { columns: r.columns, rows: r.rows };
    } catch (e) {
      return { error: (e as Error).message.split("\n")[0] };
    }
  };
  for (const [name, sql] of CASES) {
    const a = show(() => sq.run(sql, { from: "2026-11-10" }));
    const b = show(() => dk.run(sql, { from: "2026-11-10" }));
    const same = JSON.stringify(a) === JSON.stringify(b);
    const sameRows = "rows" in a && "rows" in b && JSON.stringify(a.rows) === JSON.stringify(b.rows);
    out.push({ name, sql, verdict: same ? "同じ" : "error" in b && !("error" in a) ? "DuckDB でエラー" : "error" in a && !("error" in b) ? "SQLite でエラー" : sameRows ? "列の名前が違う" : "答えが違う", sqlite: a, duck: b });
  }
  writeFileSync("/tmp/duck/dialect.json", JSON.stringify(out, null, 1));
});
