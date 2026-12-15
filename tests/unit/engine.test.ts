import { afterEach, beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite, localText, AnalysisError } from "../../src/sql/engine";
import { setZone } from "../../src/core/zone";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

describe("Database", () => {
  it("adds tables and runs a select with parameters", () => {
    const db = new Database();
    db.add("TBL_A", [col("ID", "INTEGER"), col("NAME")], [[1, "a"], [2, "b"], [3, null]]);
    const r = db.run("SELECT NAME FROM TBL_A WHERE ID >= :min ORDER BY ID;", { min: 2 });
    expect(r.columns).toEqual(["NAME"]);
    expect(r.rows).toEqual([["b"], [null]]);
    expect(r.cut).toBe(false);
  });

  it("refuses writes, attach, pragmas and more than one statement", () => {
    const db = new Database();
    db.add("TBL_A", [col("ID", "INTEGER")], [[1]]);
    for (const sql of ["DELETE FROM TBL_A", "INSERT INTO TBL_A VALUES (2)", "DROP TABLE TBL_A", "ATTACH ':memory:' AS x", "PRAGMA table_info(TBL_A)", "CREATE TABLE x(a)"]) {
      expect(() => db.run(sql), sql).toThrow(AnalysisError);
    }
    expect(() => db.run("SELECT 1; DELETE FROM TBL_A")).toThrow("一度に実行可能な文は 1 つ");
    expect(() => db.run("SELECT 1; -- note")).not.toThrow();
    expect(() => db.run("SELECT load_extension('x')")).toThrow(AnalysisError);
    expect(db.run("SELECT COUNT(*) FROM TBL_A").rows).toEqual([[1]]);
  });

  it("explains errors in Japanese and asks for missing values", () => {
    const db = new Database();
    db.add("TBL_A", [col("ID", "INTEGER")], [[1]]);
    expect(() => db.run("SELECT X FROM TBL_A")).toThrow("該当する列なし: X");
    expect(() => db.run("SELECT * FROM TBL_B")).toThrow("該当する表なし: TBL_B");
    expect(() => db.run("SELECT * FROM TBL_A WHERE ID = :id")).toThrow("値が未入力: :id");
  });

  it("cuts results at the limit", () => {
    const db = new Database();
    db.add("TBL_A", [col("ID", "INTEGER")], Array.from({ length: 10 }, (_v, i) => [i]));
    const r = db.run("SELECT ID FROM TBL_A", undefined, undefined, 4);
    expect(r.rows.length).toBe(4);
    expect(r.cut).toBe(true);
  });

  it("can be cancelled", () => {
    const db = new Database();
    expect(() => db.run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n) SELECT COUNT(*) FROM n", undefined, () => true)).toThrow("取消");
  });
});

describe("localText", () => {
  afterEach(() => setZone("jst"));
  it("formats ms in the chosen zone (日本時間 unless MIKAGE says UTC), with no mark (a value)", () => {
    const d = Date.UTC(2026, 11, 6, 0, 5, 7);
    expect(localText(d)).toBe("2026-12-06 09:05:07");
    setZone("utc");
    expect(localText(d)).toBe("2026-12-06 00:05:07");
    expect(localText(null)).toBeNull();
  });
});
