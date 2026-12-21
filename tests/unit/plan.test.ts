// 読み込みの計画（src/sql/plan.ts）: 読む列、送る条件と結合キー、覚えた答え。どれも Esri から読むものを減らすだけで、結果は変えない。
// サーバーは Oracle のように読む（ArcSDE・Oracle）。MIKAGE の mikage/tests/test_analysis_plan.py を移したもの。
import { afterEach, beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import * as cache from "../../src/sql/cache";
import { AnalysisError, Column, col, setSqlite } from "../../src/sql/engine";
import { CHUNK, Table, readEsri } from "../../src/sql/esri-read";
import {
  LocalReader, Read, WHY_ALWAYS, WHY_NULL, WHY_ON, WHY_PARSE, describe, esriText, fieldsOf, keyValues, planOf, prepareReads, readTables, runOn,
  usedColumns, worth,
} from "../../src/sql/plan";
import { buildSql, newBuilder, newFigure, newJoin } from "../../src/sql/builder";
import { referenced, wantsShape } from "../../src/sql/text";
import { FakeEsri, FakeLayer, ms } from "./helpers/fake-esri";

const AI = "https://example.com/arcgis/rest/services/AI/FeatureServer/0";
const CAT = "https://example.com/arcgis/rest/services/Images/FeatureServer/0";
const [S, D, I, T] = ["esriFieldTypeString", "esriFieldTypeDouble", "esriFieldTypeInteger", "esriFieldTypeDate"];

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});
beforeEach(() => {
  cache.clear();
  CHUNK.size = 500;
});
afterEach(() => {
  cache.clear();
  CHUNK.size = 500;
  cache.clock.now = () => performance.now() / 1000;
});

const table = (name: string, title: string, kind: string, url: string): Table => ({ name, title, kind, url, where: null, roles: {}, spatial: null, columns: [] });
const known = (t: Record<string, [string, string[] | null]>) => new Map(Object.entries(t).map(([k, [n, c]]) => [k, [n, c ? new Set(c) : null] as [string, Set<string> | null]]));
const TABLES = known({ tbl_ai_result: ["TBL_AI_RESULT", ["objectid", "image_id", "model", "score", "at", "cls"]], tbl_image_catalog: ["TBL_IMAGE_CATALOG", ["objectid", "img_id", "sat", "acq"]] });

function parts(sql: string, values: Record<string, unknown> = {}, tables = TABLES) {
  const plan = planOf(sql, values, tables)!;
  return Object.fromEntries([...plan.parts].map(([a, ps]) => [a, ps.map((p) => p.text)]));
}

group("計画", () => {
  it("the parts of the where and the on go to their table", () => {
    const b = newBuilder({ table: "TBL_AI_RESULT", joins: [newJoin("TBL_IMAGE_CATALOG", "IMAGE_ID", "IMG_ID")],
      where: `t0."MODEL" = :model AND t0.SCORE >= 0.5 AND (t1.ACQ > 1 OR t1.SAT IS NULL) AND t0.CLS LIKE 's%' `
        + "AND upper(t0.CLS) = 'S' AND t0.SCORE + 1 > 2 AND t0.SCORE NOT BETWEEN 1 AND 3 AND NOT t0.CLS IN ('a', 'b') AND SAT = 'x'",
      group: ["t0.IMAGE_ID"], figures: [newFigure("count")] });
    const plan = planOf(buildSql(b), {}, TABLES)!;
    expect(Object.fromEntries([...plan.parts].map(([a, ps]) => [a, ps.map((p) => p.text)]))).toEqual({
      t0: ['t0."MODEL" = :model', 't0."SCORE" >= 0.5', `t0."CLS" LIKE 's%'`, 't0."SCORE" NOT BETWEEN 1 AND 3', `(NOT t0."CLS" IN ('a', 'b'))`],
      // 1 つの表にしかない列は、修飾子がなくてもその表のもの。
      t1: ['(t1."ACQ" > 1 OR t1."SAT" IS NULL)', `"SAT" = 'x'`],
    });
    expect(plan.kept.get("")!.map(([, w]) => w)).toEqual([WHY_PARSE, WHY_PARSE]);
    // AND は OR より先: `a OR b AND c` は分けない。2 つの表にまたがれば残す。
    expect(parts("SELECT * FROM TBL_AI_RESULT a JOIN TBL_IMAGE_CATALOG c ON a.IMAGE_ID = c.IMG_ID WHERE a.MODEL = 'm' OR a.CLS = 'x' AND c.SAT = 'A'")).toEqual({});
    // コメントは除く。WHERE の後の句で終わる。CASE … END は分けない。
    expect(parts("SELECT * FROM TBL_AI_RESULT -- WHERE MODEL = 'x'\nWHERE /* AND SCORE > 9 */ SCORE > 1 AND "
      + "CASE WHEN MODEL = 'a' AND SCORE > 2 THEN 1 END = 1 GROUP BY CLS ORDER BY 1 LIMIT 3")).toEqual({ tbl_ai_result: ['"SCORE" > 1'] });
    // 2 回出る表（自己結合・副問い合わせ）は行を減らさない。
    expect(parts("SELECT * FROM TBL_AI_RESULT a JOIN TBL_AI_RESULT b ON a.IMAGE_ID = b.IMAGE_ID WHERE a.MODEL = 'x'")).toEqual({});
    expect(parts("SELECT * FROM TBL_AI_RESULT t WHERE t.SCORE > 1 AND t.MODEL IN (SELECT MODEL FROM TBL_AI_RESULT)")).toEqual({});
    // 表の名前そのものの修飾子と、カンマの結合。
    expect(parts("SELECT * FROM TBL_AI_RESULT, TBL_IMAGE_CATALOG WHERE TBL_AI_RESULT.IMAGE_ID = TBL_IMAGE_CATALOG.IMG_ID AND TBL_AI_RESULT.MODEL = 'm'"))
      .toEqual({ tbl_ai_result: [`TBL_AI_RESULT."MODEL" = 'm'`] });
    // 分からないもの: 計画なし（列はそれでも減らす）。
    for (const sql of ["WITH q AS (SELECT 1) SELECT * FROM TBL_AI_RESULT", "SELECT * FROM TBL_AI_RESULT UNION SELECT * FROM TBL_AI_RESULT",
      "SELECT * FROM TBL_AI_RESULT a RIGHT JOIN TBL_IMAGE_CATALOG c ON 1", "SELECT * FROM (SELECT * FROM TBL_AI_RESULT)",
      "SELECT * FROM TBL_AI_RESULT NATURAL JOIN TBL_IMAGE_CATALOG", "SELECT * FROM main.TBL_AI_RESULT",
      "SELECT * FROM TBL_AI_RESULT WHERE SCORE > 1 AND window = 2", "SELECT * FROM NOPE", "SELECT 'x", "SELECT 1",
      "SELECT * FROM TBL_AI_RESULT; SELECT 2"]) {
      expect(planOf(sql, {}, TABLES), sql).toBeNull();
    }
  });

  it("join keys and the right table of a left join", () => {
    const sql = "SELECT * FROM TBL_IMAGE_CATALOG c LEFT JOIN TBL_AI_RESULT a ON a.IMAGE_ID = c.IMG_ID AND a.MODEL = 'x' AND c.SAT = 'A' "
      + "WHERE a.SCORE > 1 AND (a.MODEL IS NULL OR a.SCORE > 1) AND NOT a.SCORE IS NOT NULL AND a.CLS <> :c AND c.ACQ = 1";
    const plan = planOf(sql, { c: "car" }, TABLES)!;
    expect(Object.fromEntries([...plan.parts].map(([a, ps]) => [a, ps.map((p) => p.text)]))).toEqual({
      a: ['a."SCORE" > 1', 'a."CLS" <> :c', `a."MODEL" = 'x'`], c: ['c."ACQ" = 1'] });
    expect(plan.kept.get("a")!.map(([, w]) => w)).toEqual([WHY_NULL, WHY_NULL]);
    expect(plan.kept.get("c")!.map(([, w]) => w)).toEqual([WHY_ON]);
    expect(plan.keys.map((k) => [k.source, k.target])).toEqual([["c", "a"]]);
    const b = newBuilder({ table: "A", joins: [newJoin("B", "X", "Y"), newJoin("C", "Z", "W", "inner", "t1")] });
    const tables = known({ a: ["A", null], b: ["B", null], c: ["C", null] });
    expect(planOf(buildSql(b), {}, tables)!.keys.map((k) => [k.source, k.sourceColumn, k.target, k.targetColumn])).toEqual([
      ["t0", "X", "t1", "Y"], ["t1", "Y", "t0", "X"], ["t1", "Z", "t2", "W"], ["t2", "W", "t1", "Z"]]);
    expect(planOf("SELECT * FROM A a, B b WHERE a.X = b.Y", {}, tables)!.keys.map((k) => [k.source, k.target])).toEqual([["a", "b"], ["b", "a"]]);
  });

  it("the esri text of a part, or why not, for oracle", () => {
    const fields = fieldsOf([{ name: "MODEL", type: S }, { name: "SCORE", type: D }, { name: "N", type: I }, { name: "AT", type: T }, { name: "GID", type: "esriFieldTypeGUID" }]);
    const tables = known({ t: ["T", ["model", "score", "n", "at", "gid"]] });
    const esri = (where: string, values: Record<string, unknown> = {}) =>
      (planOf("SELECT * FROM T WHERE " + where, values, tables)!.parts.get("t") ?? []).map((p) => esriText(p, fields, values)[0]);
    expect(esri("model = :m AND score >= :s AND n IN (1, 2, -3) AND N BETWEEN .5 AND 2 AND NOT (N > 1 OR N < -1)", { m: "it's", s: "0.5" }))
      .toEqual(["MODEL = 'it''s'", "SCORE >= 0.5", "N IN (1, 2, -3)", "N BETWEEN 0.5 AND 2", "(NOT (N > 1 OR N < -1))"]);
    expect(esri("SCORE > '0.25' AND SCORE > :x AND SCORE > 'abc' AND SCORE > :y AND SCORE > 1e3", { x: "1e3", y: "7" }))
      .toEqual(["SCORE > 0.25", null, null, "SCORE > 7", null]);
    expect(esri("MODEL IN ('a', 'b') AND MODEL = '' AND MODEL <> 'a' AND MODEL > 'a' AND NOT MODEL = 'b' AND MODEL NOT IN ('c') "
      + "AND MODEL IS NOT NULL AND NOT MODEL IS NULL AND (MODEL = 'a' OR N = 1)"))
      .toEqual(["MODEL IN ('a', 'b')", null, null, null, null, null, "MODEL IS NOT NULL", "(NOT MODEL IS NULL)", "(MODEL = 'a' OR N = 1)"]);
    expect(esri("MODEL LIKE 'yolo%' AND MODEL LIKE '%東京_' AND MODEL LIKE 'ａ%' AND MODEL NOT LIKE 'x' AND MODEL LIKE '10\\%%' ESCAPE '\\' "
      + "AND MODEL LIKE '' AND MODEL LIKE :p", { p: "v8%" }))
      .toEqual(["UPPER(MODEL) LIKE 'YOLO%'", "MODEL LIKE '%東京_'", null, null, "MODEL LIKE '10\\%%' ESCAPE '\\'", null, "UPPER(MODEL) LIKE 'V8%'"]);
    expect(esri("AT >= '2026-11-01' AND AT < :to AND AT BETWEEN '2026-01-31' AND '2026-02-28 12:00' AND AT = '2026-03-01' "
      + "AND AT <> '2026-01-01' AND '2026-05-05' <= AT AND AT > '11/01' AND AT >= julianday('now') AND NOT AT > '2026-01-01'", { to: "2026-12-31 23:59" }))
      .toEqual(["AT >= TIMESTAMP '2026-10-31 00:00:00'", "AT < TIMESTAMP '2027-01-02 00:00:00'",
        "(AT >= TIMESTAMP '2026-01-30 00:00:00' AND AT < TIMESTAMP '2026-03-02 00:00:00')",
        "(AT >= TIMESTAMP '2026-02-28 00:00:00' AND AT < TIMESTAMP '2026-03-03 00:00:00')", null,
        "AT >= TIMESTAMP '2026-05-04 00:00:00'", null, null]);
    expect(esri("GID = 'x' AND NOPE = 1 AND MODEL = 1 AND MODEL = N AND (N = 1 OR (N = 2 AND MODEL > 'a')) AND NOT (N = 1 AND MODEL = 'a')"))
      .toEqual([null, null, null, null, "(N = 1 OR N = 2)", null]);
    expect(esriText(planOf("SELECT * FROM T WHERE MODEL <> 'a'", {}, tables)!.parts.get("t")![0], fields)[1].startsWith("文字の大小比較")).toBe(true);
  });

  it("a part of values only is settled first, and a date worked out from values is sent", () => {
    const fields = fieldsOf([{ name: "MODEL", type: S }, { name: "SCORE", type: D }, { name: "AT", type: T }]);
    const tables = known({ t: ["T", ["model", "score", "at"]] });
    const esri = (where: string, values: Record<string, unknown> = {}, clock = true) =>
      (planOf("SELECT * FROM T WHERE " + where, values, tables, clock)!.parts.get("t") ?? []).map((p) => esriText(p, fields, values));
    // 共通の条件の「指定なしはすべて」: 値があればその条件、なければ条件なし
    const optional = "(:m = '' OR MODEL = :m) AND (:s = '' OR SCORE >= :s)";
    expect(esri(optional, { m: "m1", s: "" })).toEqual([["MODEL = 'm1'", ""], [null, WHY_ALWAYS]]);
    expect(esri(optional, { m: "", s: "0.5" })).toEqual([[null, WHY_ALWAYS], ["SCORE >= 0.5", ""]]);
    expect(esri("(:m = 'x' AND MODEL = 'a' OR :m = 'z' AND MODEL = 'b')", { m: "y" })).toEqual([["1=0", ""]]);
    expect(esri("MODEL LIKE '%' || :w || '%'", { w: "東" })).toEqual([["MODEL LIKE '%東%'", ""]]);
    // 日付の列の頭（上の欄の期間・日付の条件の形）と、値からの計算
    expect(esri("substr(AT, 1, 10) >= '2026-11-01' AND substr(\"AT\", 1, 10) <= :to AND date(AT) = '2026-11-05'", { to: "2026-11-30" }).map(([t]) => t))
      .toEqual(["AT >= TIMESTAMP '2026-10-31 00:00:00'", "AT < TIMESTAMP '2026-12-02 00:00:00'", "(AT >= TIMESTAMP '2026-11-04 00:00:00' AND AT < TIMESTAMP '2026-11-07 00:00:00')"]);
    expect(esri("AT >= date(:from, '-7 days')", { from: "2026-11-10" })).toEqual([["AT >= TIMESTAMP '2026-11-02 00:00:00'", ""]]);
    // 月までの頭（1 日の幅に収まらない）・日付でない列の頭は送らない
    expect(esri("substr(AT, 1, 7) >= '2026-11'")).toEqual([]);
    expect(esri("substr(MODEL, 1, 10) = 'abc'")[0][0]).toBeNull();
    // 問い直すたびに時刻が進む問い（読んだ表を持っておく）では、今の時刻を送らない
    expect(esri("AT >= date('now', '-30 days')")[0][0]).toMatch(/^AT >= TIMESTAMP '\d{4}-\d\d-\d\d 00:00:00'$/);
    expect(esri("AT >= NOW()")[0][0]).toMatch(/^AT >= TIMESTAMP '/);
    expect(esri("AT >= date('now', '-30 days')", {}, false)).toEqual([]);
  });

  it("the values of a join key as esri literals", () => {
    expect(keyValues([col("A", "INTEGER")], [[1], [2.0], [" 3"], [null], ["x"], [1]], "a", "number")).toEqual(["1", "2", "3"]);
    expect(keyValues([col("A", "REAL")], [["1e3"]], "A", "number")).toBeNull();
    expect(keyValues([col("A", "TEXT")], [["a'b"], [2], [null], [""]], "A", "text")).toEqual(["'a''b'", "'2'"]);
    expect(keyValues([col("A", "TEXT")], [[2.5]], "A", "text")).toBeNull();
    expect(keyValues([col("A", "TEXT")], [["x"]], "A", "number")).toBeNull();
    expect(keyValues([col("A")], [], "B", "text")).toBeNull();
    expect(worth(10, null, 1000, 100)).toBe(true);
    expect(worth(5001, null, 1000, 100)).toBe(false);
    expect(worth(600, 5000, 1000, 100_000)).toBe(true);
    expect(worth(600, 1500, 1000, 100_000)).toBe(false);
    expect(worth(5000, 200_000, 1000, 100_000)).toBe(true);
    expect(worth(0, 10, 1000, 100)).toBe(true);
  });

  it("the columns the sql reads", () => {
    const schemas = new Map<string, Column[]>([["A", [col("ID", "INTEGER"), col("NAME"), col("V", "REAL")]], ["B", [col("ID", "INTEGER"), col("X")]]]);
    const plainOf = (m: Map<string, Set<string>> | null) => (m ? Object.fromEntries([...m].map(([k, v]) => [k, [...v].sort()])) : m);
    expect(plainOf(usedColumns("SELECT COUNT(*) FROM A", schemas))).toEqual({ a: [], b: [] });
    expect(plainOf(usedColumns("SELECT * FROM A", schemas))!.a).toEqual(["id", "name", "v"]);
    expect(plainOf(usedColumns("SELECT a.*, b.X FROM A a JOIN B b ON a.ID = b.ID WHERE b.X = :x", schemas, { x: "1" }))).toEqual({ a: ["id", "name", "v"], b: ["id", "x"] });
    expect(usedColumns("SELECT COUNT(*) FROM A JOIN B USING (ID)", schemas)).toBeNull();
    expect(usedColumns("SELECT COUNT(*) FROM A NATURAL JOIN B", schemas)).toBeNull();
    expect(plainOf(usedColumns("WITH q AS (SELECT NAME FROM A WHERE V > 1) SELECT COUNT(*) FROM q, B WHERE B.x IN (SELECT id FROM a)", schemas)))
      .toEqual({ a: ["id", "name", "v"], b: ["x"] });
    expect(plainOf(usedColumns("SELECT rowid FROM A", schemas))!.a).toEqual(["rowid"]);
    for (const [sql, message] of [["SELECT NOPE FROM A", "該当する列なし: NOPE"], ["SELECT * FROM C", "該当する表なし"], ["DELETE FROM A", "読み取り（SELECT）以外"],
      ["SELECT ID FROM A JOIN B", "SQL のエラー: ambiguous"], ["SELECT 1; SELECT 2", "一度に実行可能な文は 1 つ"]]) {
      expect(() => usedColumns(sql, schemas), sql).toThrow(message);
    }
    expect(usedColumns("EXPLAIN SELECT * FROM A", schemas)).toBeNull();
  });
});

// ---- 読む -------------------------------------------------------------------------------------

function aiAndCatalog(page = 1000, fake = new FakeEsri()) {
  const ai = fake.addLayer(AI, new FakeLayer({ IMAGE_ID: S, MODEL: S, SCORE: D, NOTE: S }, page));
  const cat = fake.addLayer(CAT, new FakeLayer({ IMG_ID: S, SAT: S, N: I, PATH: S }, page));
  for (let i = 0; i < 40; i++) cat.add({ IMG_ID: `I${i}`, SAT: i % 2 ? "A" : "B", N: i, PATH: `/p/${i}` });
  for (const [img, model, score] of [["I1", "m1", 0.9], ["I1", "m1", 0.4], ["I2", "m1", 0.8], ["I3", "m2", 0.9], ["I9", "m2", 0.7]]) {
    ai.add({ IMAGE_ID: img, MODEL: model, SCORE: score, NOTE: "n" });
  }
  return { fake, tables: [table("TBL_AI_RESULT", "AI", "TBL_AI_RESULT", AI), table("TBL_IMAGE_CATALOG", "画像", "TBL_IMAGE_CATALOG", CAT)] };
}

const reader = (columns: Column[], rows: unknown[][]): LocalReader => ({ columns, read: () => ({ columns, rows }) });
const sortRows = (rows: unknown[][]) => [...rows].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : JSON.stringify(a) > JSON.stringify(b) ? 1 : 0));

interface RunOptions { values?: Record<string, unknown>; conditions?: Record<string, string>; plan?: boolean; limit?: number; readers?: Record<string, LocalReader>; minutes?: number }

/** SQL の行（並べ替えて）と、表ごとの [行数, メモ]。plan: false は前と同じにすべての表を全部読む。 */
async function run(fake: FakeEsri, tables: Table[], sql: string, o: RunOptions = {}): Promise<[unknown[][], Record<string, [number, string]>]> {
  const { values = {}, conditions = {}, plan = true, limit = 100_000, readers = {}, minutes = 0 } = o;
  const used = referenced(sql, tables.map((t) => t.name));
  const prepared: [Table, LocalReader | null][] = tables.filter((t) => used.includes(t.name)).map((t) => [t, readers[t.name] ?? null]);
  const client = fake.client();
  let reads: Read[];
  if (plan) {
    const reading = await prepareReads(client, prepared, sql, { values, conditions, shape: wantsShape(sql), cacheMinutes: minutes });
    reads = await readTables(client, reading, { conditions, limit, cacheMinutes: minutes });
  } else {
    reads = [];
    for (const [t, r] of prepared) {
      const got = r ? await r.read() : await readEsri(client, t, conditions[t.name] ?? "", { shape: wantsShape(sql), limit });
      reads.push({ table: t, columns: got.columns, rows: got.rows, note: "" });
    }
  }
  return [sortRows(runOn(reads, sql, values).rows), Object.fromEntries(reads.map((r) => [r.table.name, [r.rows.length, r.note] as [number, string]]))];
}

const asked = (fake: FakeEsri, url: string, what = "where") => fake.asked.filter(([u, form]) => u === `${url}/query` && form.returnCountOnly !== "true").map(([, form]) => form[what] ?? "");

group("読む", () => {
  it("the catalog is read for the images of the ai results only", async () => {
    const { fake, tables } = aiAndCatalog(5);
    const b = newBuilder({ table: "TBL_AI_RESULT", joins: [newJoin("TBL_IMAGE_CATALOG", "IMAGE_ID", "IMG_ID")], where: "t0.MODEL = :model AND t0.SCORE >= 0.5",
      group: ["t1.SAT"], figures: [newFigure("count")] });
    const [rows, reads] = await run(fake, tables, buildSql(b), { values: { model: "m1" } });
    expect(rows).toEqual([["A", 1], ["B", 1]]);
    expect(reads).toEqual({ TBL_AI_RESULT: [2, "サーバーで絞り込み: 条件・列 4/5"], TBL_IMAGE_CATALOG: [2, "サーバーで絞り込み: 結合キー 2 件・列 3/5"] });
    expect(asked(fake, AI)).toEqual(["(MODEL = 'm1') AND (SCORE >= 0.5)"]);
    expect(asked(fake, AI, "outFields")).toEqual(["OBJECTID,IMAGE_ID,MODEL,SCORE"]);
    expect(asked(fake, CAT)).toEqual(["IMG_ID IN ('I1', 'I2')"]);
    expect(asked(fake, CAT, "outFields")).toEqual(["OBJECTID,IMG_ID,SAT"]);
    fake.asked.length = 0;
    expect((await run(fake, tables, buildSql(b), { values: { model: "m1" }, plan: false }))[0]).toEqual(rows);
    expect(asked(fake, CAT).length).toBeGreaterThanOrEqual(8);
    expect(new Set(asked(fake, CAT, "outFields"))).toEqual(new Set(["*"]));
  });

  it("sql written by hand is narrowed too", async () => {
    const { fake, tables } = aiAndCatalog(5, new FakeEsri(true));
    const sql = "SELECT c.SAT, COUNT(*) AS n FROM TBL_IMAGE_CATALOG c\n"
      + "JOIN TBL_AI_RESULT a ON a.IMAGE_ID = c.IMG_ID AND a.MODEL LIKE 'M%' -- the model\n"
      + "WHERE a.SCORE >= 0.5 AND c.N < 30 GROUP BY c.SAT ORDER BY n DESC";
    const [rows, reads] = await run(fake, tables, sql);
    expect(rows).toEqual([["A", 3], ["B", 1]]);
    expect(Object.keys(reads)).toEqual(["TBL_AI_RESULT", "TBL_IMAGE_CATALOG"]);
    expect(asked(fake, AI)).toEqual(["(SCORE >= 0.5) AND (UPPER(MODEL) LIKE 'M%')"]);
    expect(asked(fake, CAT)).toEqual(["(N < 30) AND IMG_ID IN ('I1', 'I2', 'I3', 'I9')"]);
    expect((await run(fake, tables, sql, { plan: false }))[0]).toEqual(rows);
  });

  it("a small joined table is read first, and a left join keeps its side", async () => {
    const { fake, tables } = aiAndCatalog(5);
    const b = newBuilder({ table: "TBL_IMAGE_CATALOG", joins: [newJoin("TBL_AI_RESULT", "IMG_ID", "IMAGE_ID")], where: "t1.MODEL = 'm2'", group: ["t0.IMG_ID"], figures: [newFigure("count")] });
    let [rows, reads] = await run(fake, tables, buildSql(b));
    expect(rows).toEqual([["I3", 1], ["I9", 1]]);
    expect(Object.keys(reads)).toEqual(["TBL_AI_RESULT", "TBL_IMAGE_CATALOG"]);
    expect(reads.TBL_IMAGE_CATALOG).toEqual([2, "サーバーで絞り込み: 結合キー 2 件・列 2/5"]);
    expect(asked(fake, CAT)).toEqual(["IMG_ID IN ('I3', 'I9')"]);
    b.joins[0].type = "left";
    [rows, reads] = await run(fake, tables, buildSql(b));
    expect(rows.length).toBe(2);
    expect(reads.TBL_IMAGE_CATALOG).toEqual([40, "サーバーで絞り込み: 列 2/5"]);
    expect((await run(fake, tables, buildSql(b), { plan: false }))[0]).toEqual(rows);
  });

  it("in (select …) reads the inner table first, and the outer one for its values only", async () => {
    const { fake, tables } = aiAndCatalog(5);
    const sql = "SELECT IMG_ID FROM TBL_IMAGE_CATALOG WHERE IMG_ID IN (SELECT IMAGE_ID FROM TBL_AI_RESULT WHERE MODEL = :m AND SCORE >= 0.5)";
    const [rows, reads] = await run(fake, tables, sql, { values: { m: "m1" } });
    expect(rows).toEqual([["I1"], ["I2"]]);
    expect(Object.keys(reads)).toEqual(["TBL_AI_RESULT", "TBL_IMAGE_CATALOG"]);
    expect(asked(fake, AI)).toEqual(["(MODEL = 'm1') AND (SCORE >= 0.5)"]);
    expect(asked(fake, CAT)).toEqual(["IMG_ID IN ('I1', 'I2')"]);
    expect((await run(fake, tables, sql, { values: { m: "m1" }, plan: false }))[0]).toEqual(rows);
    // NOT IN・計算した値は、PC で
    fake.asked.length = 0;
    const not = sql.replace("IMG_ID IN", "IMG_ID NOT IN");
    expect((await run(fake, tables, not, { values: { m: "m1" } }))[0].length).toBe(38);
    expect(asked(fake, CAT)[0]).toBe("1=1");
  });

  it("no keys reads nothing, and what the server refuses is read as before", async () => {
    const { fake, tables } = aiAndCatalog(5);
    let sql = buildSql(newBuilder({ table: "TBL_AI_RESULT", joins: [newJoin("TBL_IMAGE_CATALOG", "IMAGE_ID", "IMG_ID")], where: "t0.MODEL = 'none'", figures: [newFigure("count")] }));
    let [rows, reads] = await run(fake, tables, sql);
    expect(rows).toEqual([[0]]);
    expect(reads.TBL_IMAGE_CATALOG).toEqual([0, "結合する行がないので読み込みなし"]);
    expect(asked(fake, CAT)).toEqual([]);
    const answer = fake.answer.bind(fake);
    fake.answer = (url, form) => {
      if ((form.where ?? "").includes("MODEL") || (form.where ?? "").includes(" IN (") || (form.outFields ?? "*") !== "*") return { error: { code: 400, message: "Unable to perform query." } };
      return answer(url, form);
    };
    sql = sql.replace("'none'", "'m1'");
    [rows, reads] = await run(fake, tables, sql);
    expect(rows).toEqual([[3]]);
    expect(reads).toEqual({ TBL_AI_RESULT: [5, "サーバーで絞り込めず、読み込み条件だけで読み込み"], TBL_IMAGE_CATALOG: [40, "サーバーで絞り込めず、読み込み条件だけで読み込み"] });
    [rows, reads] = await run(fake, tables, "SELECT COUNT(*) FROM TBL_AI_RESULT WHERE MODEL = 'm1'");
    expect(rows).toEqual([[3]]);
    expect(reads).toEqual({ TBL_AI_RESULT: [5, "サーバーで絞り込めず、読み込み条件だけで読み込み"] });
  });

  it("keys go in chunks, many number keys as a range, and a local table gives keys too", async () => {
    CHUNK.size = 2;
    const { fake, tables: esri } = aiAndCatalog(5);
    const watch = reader([col("IMG"), col("NOTE")], [["I1", "a"], ["I4", "b"], ["I5", null], [null, "c"], ["I1", "d"]]);
    const sql = "SELECT c.SAT, COUNT(*) FROM watch w JOIN TBL_IMAGE_CATALOG c ON c.IMG_ID = w.IMG GROUP BY c.SAT";
    const tables = [...esri, table("watch", "注目画像", "", ""), table("nums", "番号", "", "")];
    let [rows, reads] = await run(fake, tables, sql, { readers: { watch } });
    expect(rows).toEqual([["A", 3], ["B", 1]]);
    expect(reads).toEqual({ watch: [5, ""], TBL_IMAGE_CATALOG: [3, "サーバーで絞り込み: 結合キー 3 件・列 3/5"] });
    expect(asked(fake, CAT)).toEqual(["IMG_ID IN ('I1', 'I4')", "IMG_ID IN ('I5')"]);
    await expect(run(fake, tables, sql, { readers: { watch }, limit: 2 })).rejects.toThrow("上限");
    const nums = reader([col("N", "INTEGER")], Array.from({ length: 12 }, (_v, i) => [10 + i]));
    fake.asked.length = 0;
    [rows, reads] = await run(fake, tables, "SELECT COUNT(*) FROM nums JOIN TBL_IMAGE_CATALOG c ON c.N = nums.N", { readers: { nums } });
    expect(rows).toEqual([[12]]);
    expect(reads.TBL_IMAGE_CATALOG).toEqual([12, "サーバーで絞り込み: 結合キーの範囲 10〜21・列 2/5"]);
    expect(asked(fake, CAT)).toEqual(["(N BETWEEN 10 AND 21)", "((N BETWEEN 10 AND 21)) AND OBJECTID > 15", "((N BETWEEN 10 AND 21)) AND OBJECTID > 20"]);
  });

  it("answers are kept until the layer changes or the minutes pass", async () => {
    let now = 1000;
    cache.clock.now = () => now;
    const { fake, tables } = aiAndCatalog(50);
    const sql = "SELECT COUNT(*) FROM TBL_AI_RESULT WHERE MODEL = 'm1'";
    expect((await run(fake, tables, sql, { minutes: 5 }))[1]).toEqual({ TBL_AI_RESULT: [3, "サーバーで絞り込み: 条件・列 2/5"] });
    fake.asked.length = 0;
    let [rows, reads] = await run(fake, tables, sql, { minutes: 5 });
    expect(rows).toEqual([[3]]);
    expect(reads.TBL_AI_RESULT[1]).toBe("サーバーで絞り込み: 条件・列 2/5、キャッシュ（1 分以内）");
    expect(asked(fake, AI)).toEqual([]);
    // 同じ問いで列が少なければ、覚えた答えを使う。
    await run(fake, tables, "SELECT * FROM TBL_AI_RESULT", { minutes: 5 });
    fake.asked.length = 0;
    expect((await run(fake, tables, "SELECT NOTE FROM TBL_AI_RESULT", { minutes: 5 }))[1].TBL_AI_RESULT[1].endsWith("キャッシュ（1 分以内）")).toBe(true);
    expect(asked(fake, AI)).toEqual([]);
    // データが変わったとレイヤーが言えば読み直す。
    fake.layers.get(AI)!.extra = { editingInfo: { dataLastEditDate: 1 } };
    await run(fake, tables, sql, { minutes: 5 });
    expect(asked(fake, AI).length).toBe(1);
    fake.asked.length = 0;
    await run(fake, tables, sql, { minutes: 5 });
    expect(asked(fake, AI)).toEqual([]);
    fake.layers.get(AI)!.extra = { editingInfo: { dataLastEditDate: 2 } };
    fake.layers.get(AI)!.add({ IMAGE_ID: "I7", MODEL: "m1", SCORE: 0.1 });
    [rows, reads] = await run(fake, tables, sql, { minutes: 5 });
    expect(rows).toEqual([[4]]);
    // 分が過ぎれば読み直す。0 は覚えない。「最新にする」はすべて忘れる。
    now += 301;
    fake.asked.length = 0;
    await run(fake, tables, sql, { minutes: 5 });
    expect(asked(fake, AI).length).toBe(1);
    cache.clear();
    await run(fake, tables, sql, { minutes: 0 });
    await run(fake, tables, sql, { minutes: 0 });
    expect(asked(fake, AI).length).toBe(3);
  });

  it("an answer asked before the answers were forgotten, and come after, is not kept", () => {
    const [url, where] = [AI, "1=1"];
    let since = cache.mark(url);
    cache.forget(url);
    cache.keepFeatures(url, where, "", null, false, 1, [{ a: 1 }], 5, undefined, since);
    cache.keepCount(url, where, "", 1, 1, 5, undefined, since);
    expect(cache.features(url, where, "", null, false, 1, 5)).toBeNull();
    expect(cache.count(url, where, "", 1, 5)).toBeNull();
    since = cache.mark(url);
    cache.keepFeatures(url, where, "", null, false, 1, [{ a: 1 }], 5, undefined, since);
    expect(cache.features(url, where, "", null, false, 1, 5)![0]).toEqual([{ a: 1 }]);
    // 別のサインイン（トークン）は読み直す。
    expect(cache.features(url, where, "other", null, false, 1, 5)).toBeNull();
  });

  it("the plan of reading says what goes to the server", async () => {
    const { fake, tables } = aiAndCatalog(5);
    const sql = "SELECT c.SAT, COUNT(*) FROM TBL_AI_RESULT a JOIN TBL_IMAGE_CATALOG c ON a.IMAGE_ID = c.IMG_ID "
      + "WHERE a.MODEL = :m AND a.NOTE <> 'x' AND length(c.PATH) > 3 GROUP BY c.SAT";
    const conditions = { TBL_IMAGE_CATALOG: "N < 30" };
    const reading = await prepareReads(fake.client(), tables.map((t) => [t, null]), sql, { values: { m: "m1" }, conditions, countAll: true });
    const text = describe(reading, conditions);
    expect(fake.asked.filter(([u]) => u.endsWith("/query")).every(([, form]) => form.returnCountOnly === "true")).toBe(true);
    expect(text).toContain("1. TBL_AI_RESULT（AI）  SQL では a");
    expect(text).toContain("件数: 3 行（サーバーの答え）");
    expect(text).toContain("サーバーへ送る WHERE: (MODEL = 'm1')");
    expect(text).toContain("読む列: 4 / 5（OBJECTID, IMAGE_ID, MODEL, NOTE）");
    expect(text).toContain(`送らない条件: a."NOTE" <> 'x' … 文字の大小比較`);
    expect(text).toContain("2. TBL_IMAGE_CATALOG（画像）  SQL では c");
    expect(text).toContain("サーバーへ送る WHERE: (N < 30)");
    expect(text).toContain("結合キー: 先に読む TBL_AI_RESULT の IMAGE_ID の値で IMG_ID を絞る");
    expect(text).not.toContain("TBL_IMAGE_CATALOG の IMG_ID の値");
    expect(text).toContain("PC だけで見る条件: length(c.PATH) > 3 … 関数");
    await expect(prepareReads(fake.client(), tables.map((t) => [t, null]), "SELECT NOPE FROM TBL_AI_RESULT")).rejects.toThrow(AnalysisError);
  });
});

// ---- 結果は変わらない --------------------------------------------------------------------------

/** 決まった種から作る乱数（Mulberry32）。 */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    random: next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    choice: <V>(items: readonly V[]): V => items[Math.floor(next() * items.length)],
  };
}

function randomCase(r: ReturnType<typeof rng>) {
  const fake = new FakeEsri(true);
  const urls = [0, 1, 2].map((i) => `https://example.com/arcgis/rest/services/R/FeatureServer/${i}`);
  const fields = { ID: I, K: I, NAME: S, CODE: S, V: D, AT: T };
  const layers = urls.map((u, i) => fake.addLayer(u, new FakeLayer({ ...fields, ...(i === 2 ? { EXTRA: S } : {}) }, 3)));
  const days: number[] = [];
  for (let d = 1; d < 10; d++) for (const h of [0, 9, 15, 23]) days.push(ms(`2026-11-0${d} ${String(h).padStart(2, "0")}:30:00`));
  const range = (n: number) => Array.from({ length: n }, (_v, i) => i);
  layers.forEach((layer, i) => {
    for (let n = r.int(0, 18); n > 0; n--) {
      layer.add({ ID: r.choice([null, ...range(8)]), K: r.choice([null, ...range(8)]), NAME: r.choice([null, "a", "b", "c"]),
        CODE: r.choice([null, "Ab", "ab", "AB", "x_y", "xay", "東京", "ä", "Ä", "10%"]), V: r.choice([null, 0.5, 1.5, 2.5]), AT: r.choice([null, ...days]),
        ...(i === 2 ? { EXTRA: r.choice([null, "e1", "e2"]) } : {}) });
    }
  });
  const tables = urls.map((u, i) => table(`R${i}`, `R${i}`, "", u));
  const n = r.choice([1, 2, 2, 3]);
  const aliasList = ["a", "b", "c"].slice(0, n);
  const froms = ["R0 a"];
  const where: string[] = [];
  const condition = (x: string) => r.choice([
    `${x}.ID >= ${r.int(0, 7)}`, `${x}.K IN (1, 3, 5)`, `${x}.V BETWEEN 1 AND 2`, `${x}.K IS NULL`, `${x}.NAME IS NOT NULL`,
    `${x}.NAME = '${r.choice(["a", "b", "c"])}'`, `${x}.NAME <> 'b'`, `${x}.NAME IN ('a', 'c')`, `${x}.NAME NOT IN ('a')`, `${x}.NAME = ''`,
    `${x}.NAME <> ''`, `${x}.NAME > 'a'`, `${x}.CODE LIKE 'a%'`, `${x}.CODE LIKE '%B'`, `${x}.CODE LIKE 'x\\_y' ESCAPE '\\'`,
    `${x}.CODE LIKE 'x_y'`, `${x}.CODE NOT LIKE 'a%'`, `${x}.CODE LIKE '東%'`, `${x}.CODE LIKE 'Ä%'`, `${x}.CODE LIKE '10%'`,
    `${x}.AT >= '2026-11-0${r.int(1, 9)}'`, `${x}.AT < '2026-11-0${r.int(1, 9)} 12:00'`, `${x}.AT = '2026-11-05'`,
    `${x}.AT BETWEEN '2026-11-03' AND '2026-11-06 09:30:00'`, `date(${x}.AT) = '2026-11-05'`, `${x}.AT >= :day`,
    `${x}.AT <= '2026-11-04 09:30:00'`, `NOT ${x}.AT > '2026-11-06'`,
    `(${x}.V > 1 OR ${x}.NAME = 'a')`, `NOT ${x}.NAME = 'b'`, `NOT (${x}.ID > 3 AND ${x}.CODE LIKE 'a%')`,
    `NOT (${x}.ID > 3 OR ${x}.CODE LIKE 'a%')`, `(${x}.ID = 1 OR (${x}.K = 2 AND ${x}.NAME > 'a'))`, `${x}.ID + 1 > 3`,
    `${x}.ID <> :p`, `${x}.CODE = :c`, `${x}.CODE LIKE :like`,
    // 値だけの部分（指定なしはすべて）・日付の頭・計算した日時・|| でつないだパターン・IN (SELECT …)
    `(:c = '' OR ${x}.CODE = :c)`, `(:none = '' OR ${x}.CODE = :none)`, `NOT (:none <> '' AND ${x}.ID > 3)`, `NOT (:none = '' AND ${x}.ID > 3)`,
    `(:none <> '' OR ${x}.V > 1)`, `(NULL = 1 OR ${x}.ID > 2)`, `NOT (NULL = 1 AND ${x}.ID > 2)`, `NOT (NULL = 1 OR ${x}.ID > 2)`, `(:p > 3 AND ${x}.V > 1)`,
    `(:day = '' OR ${x}.AT >= :day) AND (:none = '' OR ${x}.AT <= :none)`, `substr(${x}.AT, 1, 10) >= '2026-11-0${r.int(1, 9)}'`,
    `substr(${x}.AT, 1, 10) BETWEEN '2026-11-03' AND :day`, `date(${x}.AT) <= :day`, `${x}.AT >= date(:day, '-1 days')`, `${x}.AT < datetime('2026-11-05', '+6 hours')`,
    `${x}.AT <= NOW()`, `(${x}.CODE LIKE '%' || :c || '%' OR ${x}.V > 2)`, `substr(${x}.CODE, 1, 10) = 'ab'`,
    `${x}.${r.choice(["ID", "K", "CODE"])} IN (SELECT ${r.choice(["ID", "K", "q.CODE"])} FROM R${r.int(0, 2)} q WHERE q.V > 1 AND NAME = 'a')`,
    `(${x}.K IN (SELECT K FROM R2) AND ${x}.V < 2)`, `${x}.K NOT IN (SELECT K FROM R1 WHERE K IS NOT NULL)`]);
  aliasList.slice(1).forEach((x, j) => {
    const i = j + 1;
    const other = r.choice(aliasList.slice(0, i));
    let on = `${other}.${r.choice(["ID", "K"])} = ${x}.${r.choice(["ID", "K"])}`;
    if (r.random() < 0.3) on += ` AND ${condition(r.choice([x, other]))}`;
    const kind = r.choice(["JOIN", "LEFT JOIN", "LEFT JOIN", ","]);
    if (kind === ",") {
      froms.push(`, R${i} ${x}`);
      where.push(on);
    } else froms.push(` ${kind} R${i} ${x} ON ${on}`);
  });
  for (let k = r.int(0, 4); k > 0; k--) where.push(condition(r.choice(aliasList)));
  if (n === 3 && r.random() < 0.3) where.push(r.random() < 0.5 ? "EXTRA = 'e1'" : "a.ID = c.K");
  const select = r.choice(["COUNT(*)", "a.NAME, COUNT(*), COUNT(DISTINCT a.ID)", "*", "a.*", `${aliasList[aliasList.length - 1]}.CODE, a.AT, a.V`]);
  let sql = `SELECT ${select} FROM ${froms.join("")}` + (where.length ? " WHERE " + where.join(" AND ") : "");
  if (select.startsWith("a.NAME")) sql += " GROUP BY a.NAME";
  const values: Record<string, string> = { p: String(r.int(0, 7)), day: `2026-11-0${r.int(1, 9)}`, c: r.choice(["Ab", "ab", "東京", "", "x_y"]), like: r.choice(["a%", "%B", "", "Ä%", "x_y"]), none: "" };
  return { fake, tables, sql, values: Object.fromEntries(Object.entries(values).filter(([k]) => sql.includes(`:${k}`))) };
}

group("結果は変わらない", () => {
  it("the plan never changes the result (300 random cases on an oracle-like server)", async () => {
    CHUNK.size = 2;
    const r = rng(20261117);
    const done = { conditions: 0, keys: 0, range: 0, none: 0 };
    for (let n = 0; n < 300; n++) {
      const { fake, tables, sql, values } = randomCase(r);
      const planned = await run(fake, tables, sql, { values });
      const plain = await run(fake, tables, sql, { values, plan: false });
      expect(planned[0], JSON.stringify({ n, sql, values, reads: planned[1] })).toEqual(plain[0]);
      for (const [, note] of Object.values(planned[1])) {
        if (note.includes("条件")) done.conditions++;
        if (note.includes("結合キー ")) done.keys++;
        if (note.includes("範囲")) done.range++;
        if (note.includes("読み込みなし")) done.none++;
      }
    }
    // 送る条件・結合キーを本当に使った場面がある（何もしない計画では確かめにならない）。
    expect(done.conditions).toBeGreaterThan(50);
    expect(done.keys).toBeGreaterThan(10);
  }, 120_000);
});
