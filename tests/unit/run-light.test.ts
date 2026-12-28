// SELECT * の形状を印に置き換えて計算しても、答えは置き換えないときと同じ。
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { beforeAll, expect, it } from "vitest";
import { col, setSqlite } from "../../src/sql/engine";
import { type Read, runLight, runOn } from "../../src/sql/plan";

beforeAll(async () => setSqlite(await sqlite3InitModule()));

const POLY = `POLYGON ((${Array.from({ length: 500 }, (_, i) => `${130 + i / 100} ${35 + (i % 7) / 10}`).join(", ")}, 130 35))`;
const read = (name: string, columns: [string, "TEXT" | "INTEGER"][], rows: unknown[][]): Read => ({ table: { name } as Read["table"], columns: columns.map(([n, t]) => col(n, t)), rows, note: "" });
const areas = read("TBL_A", [["ID", "INTEGER"], ["NAME", "TEXT"], ["SHAPE", "TEXT"]], [[1, "港", POLY], [2, "湾", POLY], [3, "沖", "POINT (139 35)"], [4, "なし", null]]);
const obs = read("TBL_O", [["OID", "INTEGER"], ["AID", "INTEGER"], ["SHAPE", "TEXT"]], Array.from({ length: 40 }, (_, i) => [i, i % 5, i % 3 ? `POINT (139.${i} 35)` : null]));
const plainTable = read("TBL_P", [["X", "INTEGER"]], [[1], [2]]);
const reads = [areas, obs, plainTable];

it.each([
  "SELECT * FROM TBL_A",
  "SELECT o.*, a.* FROM TBL_O o JOIN TBL_A a ON a.ID = o.AID ORDER BY o.OID",
  "SELECT a.*, COUNT(*) AS n FROM TBL_A a LEFT JOIN TBL_O o ON o.AID = a.ID GROUP BY a.ID ORDER BY a.ID",
  "SELECT DISTINCT * FROM (SELECT * FROM TBL_A UNION ALL SELECT * FROM TBL_A) ORDER BY ID",
  "SELECT * FROM TBL_A EXCEPT SELECT * FROM TBL_A WHERE ID > 1",
  "WITH t AS (SELECT * FROM TBL_A) SELECT * FROM t JOIN TBL_P ON X = ID",
  // 名前を付け替えて形状を使うもの・SHAPE と書くものは、置き換えずに計算する
  "WITH t(a, b, c) AS (SELECT * FROM TBL_A) SELECT a, LENGTH(c) AS n FROM t",
  "SELECT *, LENGTH(SHAPE) AS n FROM TBL_A",
  "SELECT NAME FROM TBL_A",
  "SELECT * FROM TBL_P",
])("%s", (sql) => {
  const before = JSON.stringify(areas.rows);
  const [light, whole] = [runLight(reads, sql), runOn(reads, sql)];
  expect([light.columns, light.rows]).toEqual([whole.columns, whole.rows]);
  expect(light.rows.length).toBeGreaterThan(0);
  expect(JSON.stringify(areas.rows)).toBe(before);
});
