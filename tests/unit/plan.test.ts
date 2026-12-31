// 読み込みの計画（src/sql/plan.ts）: 読む列、送る条件と結合キー、覚えた答え。どれも Esri から読むものを減らすだけで、結果は変えない。
// サーバーは Oracle のように読む（ArcSDE・Oracle）。MIKAGE の mikage/tests/test_analysis_plan.py を移したもの。
import { afterEach, beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import * as cache from "../../src/sql/cache";
import { AnalysisError, Column, col, setSqlite } from "../../src/sql/engine";
import { NONE, analysisRoles, classificationOf, current, levelOf, rowLevelColumns, usedOf, wordsOf } from "../../src/core/classification";
import { CHUNK, Table, readEsri } from "../../src/sql/esri-read";
import {
  LocalReader, Read, WHY_ALWAYS, WHY_NULL, WHY_ON, WHY_PARSE, describe, esriText, fieldsOf, keyValues, outputsOf, planOf, prepareReads, readTables, runOn,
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
    // 2 回出る表（自己結合・副問い合わせ）は、使い方ごとに（表に送るのは、どの使い方にも条件があるとき）。
    expect(parts("SELECT * FROM TBL_AI_RESULT a JOIN TBL_AI_RESULT b ON a.IMAGE_ID = b.IMAGE_ID WHERE a.MODEL = 'x'")).toEqual({ a: [`a."MODEL" = 'x'`] });
    expect(parts("SELECT * FROM TBL_AI_RESULT t WHERE t.SCORE > 1 AND t.MODEL IN (SELECT MODEL FROM TBL_AI_RESULT)")).toEqual({ t: ['t."SCORE" > 1'] });
    // 表の名前そのものの修飾子と、カンマの結合。
    expect(parts("SELECT * FROM TBL_AI_RESULT, TBL_IMAGE_CATALOG WHERE TBL_AI_RESULT.IMAGE_ID = TBL_IMAGE_CATALOG.IMG_ID AND TBL_AI_RESULT.MODEL = 'm'"))
      .toEqual({ tbl_ai_result: [`TBL_AI_RESULT."MODEL" = 'm'`] });
    // 分からないもの: 計画なし（列はそれでも減らす）。
    for (const sql of ["SELECT * FROM main.TBL_AI_RESULT",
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
    // 年・月の頭は、その始めから終わりまで（両側に 1 日ずつ）
    const span = (low: string, high: string) => `(AT >= TIMESTAMP '${low} 00:00:00' AND AT < TIMESTAMP '${high} 00:00:00')`;
    expect(esri("substr(AT, 1, 7) >= '2026-11' AND substr(AT, 1, 7) = '2026-02' AND strftime('%Y', AT) = '2026' AND AT LIKE '2026-11%'").map(([t]) => t))
      .toEqual(["AT >= TIMESTAMP '2026-10-31 00:00:00'", span("2026-01-31", "2026-03-02"), span("2025-12-31", "2027-01-02"), span("2026-10-31", "2026-12-02")]);
    // 年・月だけの文字は、その中のどの日時よりも小さい
    expect(esri("AT < '2026-11' AND substr(AT, 1, 7) <= '2026-11' AND substr(AT, 1, 7) < '2026-11-15'").map(([t]) => t))
      .toEqual(["AT < TIMESTAMP '2026-11-02 00:00:00'", "AT < TIMESTAMP '2026-12-02 00:00:00'", "AT < TIMESTAMP '2026-12-02 00:00:00'"]);
    expect(esri("date(AT) IN ('2026-11-02', '2026-11-05')")[0][0]).toBe(`(${span("2026-11-01", "2026-11-04")} OR ${span("2026-11-04", "2026-11-07")})`);
    for (const no of ["substr(AT, 1, 7) = '2026-13'", "AT LIKE '%-11-%'", "AT > '2026/11/01'", "strftime('%Y', AT) = 2026", "substr(MODEL, 1, 10) = 'abc'", "date(AT) IN ('x')"]) expect([no, esri(no)[0][0]]).toEqual([no, null]);
    // COALESCE の値で偽なら列の条件と同じ、真なら NULL の行も（列と同じ種類の値と比べるときだけ）
    const typed = new Map([["t", ["T", new Map([["model", "TEXT"], ["score", "REAL"], ["at", "TEXT"]])] as [string, Map<string, string>]]]);
    const coalesce = (where: string) => (planOf("SELECT * FROM T WHERE " + where, {}, typed)!.parts.get("t") ?? []).map((p) => esriText(p, fields)[0]);
    expect(coalesce("COALESCE(MODEL, '') = 'a'")).toEqual(["MODEL = 'a'"]);
    expect(coalesce("IFNULL(SCORE, 0) < 3")).toEqual(["(SCORE < 3 OR SCORE IS NULL)"]);
    expect(coalesce("NOT IFNULL(SCORE, 9) < 3")).toEqual(["(NOT (SCORE < 3 AND SCORE IS NOT NULL))"]);
    expect(coalesce("IFNULL(SCORE, 0) = '3'")).toEqual([]);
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
    expect(reads.TBL_IMAGE_CATALOG).toEqual([0, "結合する行がないため読み込みなし"]);
    expect(asked(fake, CAT)).toEqual([]);
    const answer = fake.answer.bind(fake);
    fake.answer = (url, form) => {
      if ((form.where ?? "").includes("MODEL") || (form.where ?? "").includes(" IN (") || (form.outFields ?? "*") !== "*") return { error: { code: 400, message: "Unable to perform query." } };
      return answer(url, form);
    };
    sql = sql.replace("'none'", "'m1'");
    [rows, reads] = await run(fake, tables, sql);
    expect(rows).toEqual([[3]]);
    expect(reads).toEqual({ TBL_AI_RESULT: [5, "サーバーでの絞り込み不可。読み込み条件のみで読み込み"], TBL_IMAGE_CATALOG: [40, "サーバーでの絞り込み不可。読み込み条件のみで読み込み"] });
    [rows, reads] = await run(fake, tables, "SELECT COUNT(*) FROM TBL_AI_RESULT WHERE MODEL = 'm1'");
    expect(rows).toEqual([[3]]);
    expect(reads).toEqual({ TBL_AI_RESULT: [5, "サーバーでの絞り込み不可。読み込み条件のみで読み込み"] });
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
    expect(text).toContain("件数: 3 行（サーバーの応答）");
    expect(text).toContain("サーバーへ送る WHERE: (MODEL = 'm1')");
    expect(text).toContain("読み込む列: 4 / 5（OBJECTID, IMAGE_ID, MODEL, NOTE）");
    expect(text).toContain(`送らない条件: a."NOTE" <> 'x' … 文字の大小比較`);
    expect(text).toContain("2. TBL_IMAGE_CATALOG（画像）  SQL では c");
    expect(text).toContain("サーバーへ送る WHERE: (N < 30)");
    expect(text).toContain("結合キー: 先に読み込む TBL_AI_RESULT の IMAGE_ID の値で IMG_ID を絞り込み");
    expect(text).not.toContain("TBL_IMAGE_CATALOG の IMG_ID の値");
    expect(text).toContain("PC のみで判定する条件: length(c.PATH) > 3 … 関数");
    await expect(prepareReads(fake.client(), tables.map((t) => [t, null]), "SELECT NOPE FROM TBL_AI_RESULT")).rejects.toThrow(AnalysisError);
  });

  it("the plan says how the conditions of a with, a union and a table used twice go, and why a table is read whole", async () => {
    const { fake, tables } = aiAndCatalog(5);
    const plan = async (sql: string) => {
      const reading = await prepareReads(fake.client(), tables.map((t) => [t, null]), sql);
      return describe(reading);
    };
    // WITH の外の条件は、中の表の列に直して送る。外で使わない列は読まない
    let text = await plan("WITH w AS (SELECT IMAGE_ID AS I, MODEL AS M, NOTE FROM TBL_AI_RESULT) SELECT I FROM w WHERE M = 'm1'");
    expect(text).toContain("サーバーへ送る WHERE: (MODEL = 'm1')");
    expect(text).toContain("読み込む列: 3 / 5（OBJECTID, IMAGE_ID, MODEL）");
    expect(text).not.toContain("すべての行を読み込む理由");
    // 2 回使う表は、どちらかで使う行を 1 度に読む
    text = await plan("SELECT COUNT(*) FROM TBL_AI_RESULT a JOIN TBL_AI_RESULT b ON a.IMAGE_ID = b.IMAGE_ID WHERE a.MODEL = 'm1' AND b.MODEL = 'm2'");
    expect(text).toContain("1. TBL_AI_RESULT（AI）  SQL では a・b");
    expect(text).toContain("(MODEL = 'm1') OR (MODEL = 'm2')");
    text = await plan("SELECT COUNT(*) FROM TBL_AI_RESULT a, TBL_AI_RESULT b WHERE a.MODEL = 'm1'");
    expect(text).toContain("サーバーへ送る WHERE: なし（すべての行）");
    expect(text).toContain("すべての行を読み込む理由: SQL に同じ表が 2 回以上あり、条件のない（送信不可の）使い方を含む");
    // 中の行を減らすと答えが変わる条件は送らず、理由を出す
    text = await plan("SELECT * FROM (SELECT * FROM TBL_AI_RESULT LIMIT 3) WHERE MODEL = 'm1'");
    expect(text).toContain("すべての行を読み込む理由: SQL の条件に、サーバーへ送信できるものなし（理由は下に表示）");
    expect(text).toContain("PC のみで判定する条件: \"MODEL\" = 'm1' … LIMIT のある WITH・副問い合わせの外の条件（中の WHERE に書くと送信可能）");
    text = await plan("SELECT * FROM (SELECT MODEL, COUNT(*) AS N FROM TBL_AI_RESULT GROUP BY MODEL) WHERE MODEL = 'm1' AND N > 1");
    expect(text).toContain("サーバーへ送る WHERE: (MODEL = 'm1')");
    expect(text).toContain("PC のみで判定する条件: \"N\" > 1 … 集計後の値");
    // UNION は、SELECT ごとに自分の表へ
    text = await plan("SELECT IMAGE_ID FROM TBL_AI_RESULT WHERE MODEL = 'm1' UNION SELECT IMG_ID FROM TBL_IMAGE_CATALOG WHERE N < 3");
    expect(text).toContain("サーバーへ送る WHERE: (MODEL = 'm1')");
    expect(text).toContain("サーバーへ送る WHERE: (N < 3)");
    // WITH の中の結合でも、つなぐ列の値で絞る
    text = await plan("WITH w AS (SELECT IMAGE_ID FROM TBL_AI_RESULT WHERE MODEL = 'm1') SELECT c.SAT FROM TBL_IMAGE_CATALOG c JOIN w ON w.IMAGE_ID = c.IMG_ID");
    expect(text).toContain("結合キー: 先に求める WITH の w の結果の値で IMG_ID を絞り込み");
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

/** 表 x（列 ID・K・NAME・CODE・V・AT）の条件。 */
const conditionOn = (r: ReturnType<typeof rng>, x: string): string => r.choice([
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
    // 年・月・日の頭、日付の IN・LIKE、NULL を値にする COALESCE
    r.choice([`substr(${x}.AT, 1, 7) = '2026-11'`, `substr(${x}.AT, 1, 7) > '2026-10'`, `strftime('%Y-%m-%d', ${x}.AT) >= :day`, `substr(${x}.AT, 1, 4) < '2026'`, `strftime('%Y', ${x}.AT) IN ('2025', '2026')`]),
    r.choice([`${x}.AT < '2026-11'`, `${x}.AT >= '2026'`, `${x}.AT <= '2026-12'`, `${x}.AT BETWEEN '2026-10' AND '2026-11-04'`, `${x}.AT LIKE '2026-11-0${r.int(1, 9)}%'`, `${x}.AT LIKE '2026-1%'`]),
    `date(${x}.AT) IN ('2026-11-02', :day)`, `COALESCE(${x}.NAME, '${r.choice(["a", "z"])}') ${r.choice(["=", "<>", ">", "<="])} 'a'`, `NOT COALESCE(${x}.NAME, '${r.choice(["a", "z"])}') = 'a'`,
    `IFNULL(${x}.K, ${r.int(0, 7)}) ${r.choice(["=", ">=", "<"])} ${r.int(0, 7)}`, `NOT (IFNULL(${x}.K, 9) BETWEEN 2 AND 9 AND ${x}.V > 1)`, `COALESCE(${x}.K, 1) = '1'`, `COALESCE(${x}.NAME, 'b') ${r.choice(["IS NULL", "IS NOT NULL", "IN ('b', 'c')", "NOT IN ('b')"])}`,
    `${x}.${r.choice(["ID", "K", "CODE"])} IN (SELECT ${r.choice(["ID", "K", "q.CODE"])} FROM R${r.int(0, 2)} q WHERE q.V > 1 AND NAME = 'a')`,
    `(${x}.K IN (SELECT K FROM R2) AND ${x}.V < 2)`, `${x}.K NOT IN (SELECT K FROM R1 WHERE K IS NOT NULL)`]);

/** Oracle のように読むサーバーの、行のでたらめな表 R0〜R2。 */
function randomTables(r: ReturnType<typeof rng>, most = 18) {
  const fake = new FakeEsri(true);
  const urls = [0, 1, 2].map((i) => `https://example.com/arcgis/rest/services/R/FeatureServer/${i}`);
  const fields = { ID: I, K: I, NAME: S, CODE: S, V: D, AT: T };
  const layers = urls.map((u, i) => fake.addLayer(u, new FakeLayer({ ...fields, ...(i === 2 ? { EXTRA: S } : {}) }, 3)));
  const days: number[] = [];
  for (let d = 1; d < 10; d++) for (const h of [0, 9, 15, 23]) days.push(ms(`2026-11-0${d} ${String(h).padStart(2, "0")}:30:00`));
  const range = (n: number) => Array.from({ length: n }, (_v, i) => i);
  layers.forEach((layer, i) => {
    for (let n = r.int(0, most); n > 0; n--) {
      layer.add({ ID: r.choice([null, ...range(8)]), K: r.choice([null, ...range(8)]), NAME: r.choice([null, "a", "b", "c"]),
        CODE: r.choice([null, "Ab", "ab", "AB", "x_y", "xay", "東京", "ä", "Ä", "10%", "2", "02"]), V: r.choice([null, 0.5, 1.5, 2, 2.5]), AT: r.choice([null, ...days]),
        ...(i === 2 ? { EXTRA: r.choice([null, "e1", "e2"]) } : {}) });
    }
  });
  return { fake, tables: urls.map((u, i) => table(`R${i}`, `R${i}`, "", u)) };
}

function randomCase(r: ReturnType<typeof rng>) {
  const { fake, tables } = randomTables(r);
  const n = r.choice([1, 2, 2, 3]);
  const aliasList = ["a", "b", "c"].slice(0, n);
  const froms = ["R0 a"];
  const where: string[] = [];
  const condition = (x: string) => conditionOn(r, x);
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
  return { fake, tables, sql, values: randomValues(r, sql) };
}

function randomValues(r: ReturnType<typeof rng>, sql: string): Record<string, string> {
  const values: Record<string, string> = { p: String(r.int(0, 7)), day: `2026-11-0${r.int(1, 9)}`, c: r.choice(["Ab", "ab", "東京", "", "x_y"]), like: r.choice(["a%", "%B", "", "Ä%", "x_y"]), none: "" };
  return Object.fromEntries(Object.entries(values).filter(([k]) => sql.includes(`:${k}`)));
}

const COLUMNS = ["ID", "K", "NAME", "CODE", "V", "AT"];
const ALL = COLUMNS.join(", ");

/** WITH・FROM の副問い合わせ・UNION・まとめ・LIMIT・窓関数・自己結合・EXISTS を重ねた SQL（どの段も列は ID・K・NAME・CODE・V・AT）。 */
function nestedCase(r: ReturnType<typeof rng>) {
  const { fake, tables } = randomTables(r, 40);
  const ctes: [string, string][] = [];
  // 値だけの WITH
  const fixed = r.random() < 0.2;
  if (fixed) ctes.push(["p", `p AS (SELECT ${r.int(0, 7)} AS pk, '${r.choice(["a", "b"])}' AS pn, '2026-11-0${r.int(1, 9)}' AS pd)`]);
  const where = (x: string, most = 2) => {
    const list = Array.from({ length: r.int(0, most) }, () => (r.random() < 0.25 ? r.choice([
      `EXISTS (SELECT 1 FROM ${from(0)} e WHERE e.K = ${x}.K AND ${conditionOn(r, "e")})`, `NOT EXISTS (SELECT * FROM ${from(0)} e WHERE e.ID = ${x}.ID AND e.V > 1)`,
      `EXISTS (SELECT COUNT(*) FROM ${from(0)} e WHERE e.K = ${x}.K)`, `${x}.K IN (SELECT K FROM ${from(0)} e WHERE ${conditionOn(r, "e")})`,
      `${x}.V >= (SELECT AVG(e.V) FROM ${from(0)} e WHERE e.K = ${x}.K AND e.ID > 1)`, `${x}.ID IN (SELECT MAX(ID) FROM ${from(0)} GROUP BY K)`,
      `(SELECT COUNT(*) FROM ${from(0)} e WHERE e.CODE = ${x}.CODE) > 1`,
      // 先に答えを求められるもの・NOT IN・同じ表の内と外
      `${x}.${r.choice(["K", "ID", "CODE"])} NOT IN (SELECT ${r.choice(["K", "ID", "CODE"])} FROM ${from(0)} e${r.random() < 0.6 ? ` WHERE ${conditionOn(r, "e")}` : ""})`,
      `${x}.K IN (SELECT K FROM ${from(0)} e WHERE ${conditionOn(r, "e")} ${r.choice(["UNION", "UNION ALL", "EXCEPT", "INTERSECT"])} SELECT ${r.choice(["ID", "K"])} FROM ${from(0)})`,
      `${x}.ID IN (SELECT K FROM ${from(0)} e ORDER BY ${ALL} LIMIT ${r.int(1, 4)})`, `${x}.K IN (SELECT K FROM ${from(0)} e WHERE ${conditionOn(r, "e")} GROUP BY K HAVING COUNT(*) > 1)`,
      `${x}.K = (SELECT K FROM ${from(0)} e WHERE ${conditionOn(r, "e")} ORDER BY ${ALL} LIMIT 1)`, `${x}.K ${r.choice(["=", ">=", "<"])} (SELECT MAX(K) FROM ${from(0)} e WHERE ${conditionOn(r, "e")})`,
      `${x}.AT ${r.choice([">=", "<", "="])} (SELECT ${r.choice(["MAX(AT)", "MIN(AT)", "substr(MIN(AT), 1, 10)"])} FROM ${from(0)} e WHERE ${conditionOn(r, "e")})`,
      `(${x}.K IN (SELECT K FROM ${from(0)} e WHERE ${conditionOn(r, "e")}) OR ${conditionOn(r, x)})`, `NOT ${x}.K IN (SELECT ID FROM ${from(0)} e WHERE ${conditionOn(r, "e")})`,
      `${x}.NAME = (SELECT NAME FROM ${from(0)} e WHERE e.K = ${x}.K AND e.ID > 3)`, `${x}.K IN (SELECT a.K FROM ${from(0)} a JOIN ${from(0)} b ON a.K = b.ID WHERE ${conditionOn(r, "b")})`,
      ...(fixed ? [`${x}.K >= (SELECT pk FROM p)`, `${x}.AT >= (SELECT pd FROM p)`, `${x}.NAME = (SELECT pn FROM p)`, `${x}.K IN (SELECT pk FROM p)`] : []),
    ]) : conditionOn(r, x)));
    return list.length ? ` WHERE ${list.join(" AND ")}` : "";
  };
  /** FROM に書くもの（表・WITH の名前・副問い合わせ）。 */
  const from = (depth: number): string => {
    const mine = ctes.map(([n]) => n).filter((n) => n !== "p");
    const names = ["R0", "R1", "R2", ...mine, ...mine];
    if (depth > 0 && r.random() < 0.6) return r.random() < 0.1 ? `((${select(depth - 1)}))` : `(${select(depth - 1)})`;
    return r.random() < 0.05 ? `(SELECT * FROM (${r.choice(names)}))` : r.choice(names);
  };
  const join = (depth: number) => {
    const kind = r.choice(["JOIN", "JOIN", "LEFT JOIN", "LEFT JOIN", ",", "RIGHT JOIN"]);
    const on = `a.${r.choice(["ID", "K"])} = b.${r.choice(["ID", "K"])}` + (r.random() < 0.3 ? ` AND ${conditionOn(r, r.choice(["a", "b"]))}` : "");
    const w = where(r.choice(["a", "b"]));
    if (fixed && r.random() < 0.3) return `${from(depth)} a JOIN ${from(depth)} b ON ${on}${r.choice([", p", " CROSS JOIN p", " JOIN p ON b.K = p.pk", " LEFT JOIN p ON a.K = p.pk"])}${w}${w ? " AND" : " WHERE"} ${r.choice(["a.K >= p.pk", "b.AT >= p.pd", "(p.pn = a.NAME OR p.pn IS NULL)"])}`;
    if (r.random() < 0.2) {
      // 括弧でまとめた結合（b と c）
      const inner = `(${from(0)} b ${r.choice(["JOIN", "LEFT JOIN", "JOIN", "RIGHT JOIN"])} ${from(0)} c ON b.${r.choice(["ID", "K"])} = c.${r.choice(["ID", "K"])}${r.random() < 0.3 ? ` AND ${conditionOn(r, r.choice(["b", "c"]))}` : ""})`;
      const more = where(r.choice(["a", "b", "c"]));
      if (r.random() < 0.2) return `${inner}, ${from(depth)} a WHERE ${on}${more.replace(" WHERE ", " AND ")}`;
      return `${from(depth)} a ${r.choice(["JOIN", "LEFT JOIN", "LEFT JOIN"])} ${inner} ON ${on}${r.random() < 0.4 ? ` AND ${conditionOn(r, r.choice(["a", "b", "c"]))}` : ""}${more}`;
    }
    return kind === "," ? `${from(depth)} a, ${from(depth)} b WHERE ${on}${w.replace(" WHERE ", " AND ")}` : `${from(depth)} a ${kind} ${from(depth)} b ON ${on}${w}`;
  };
  const select = (depth: number): string => {
    const one = () => r.choice([
      () => `SELECT ${r.choice([ALL, "a.ID, K, NAME, a.CODE, V, AT", "DISTINCT " + ALL])} FROM ${from(depth)} a${where("a")}`,
      () => `SELECT ${ALL} FROM ${from(depth)} a${where("a")}`,
      () => `SELECT K AS ID, a.ID AS K, CODE AS NAME, NAME CODE, V * 1 AS V, substr(AT, 1, 10) AS AT FROM ${from(depth)} a${where("a")}`,
      () => `SELECT a.ID, b.K, a.NAME, b.CODE, a.V, b.AT FROM ${join(depth)}`,
      () => `SELECT ID, K, NAME, MAX(CODE) AS CODE, SUM(V) AS V, ${r.choice(["substr(AT, 1, 10) AS AT", "MIN(AT) AS AT"])} FROM ${from(depth)} a${where("a")} GROUP BY ID, 2, NAME, substr(AT, 1, 10)`.replace(/(MIN\(AT\).*), substr\(AT, 1, 10\)$/, "$1"),
      () => `SELECT MAX(ID) AS ID, COUNT(*) AS K, 'a' AS NAME, MIN(CODE) AS CODE, 1.5 AS V, MAX(AT) AS AT FROM ${from(depth)} a${where("a")}`,
      () => `SELECT ID, K, NAME, CODE, ROW_NUMBER() OVER (PARTITION BY ${r.choice(["K", "K", "NAME, K", "ID", "a.K, substr(AT, 1, 10)", "COALESCE(K, 3)"])} ORDER BY ${ALL}) AS V, AT FROM ${from(depth)} a${where("a")}`,
      () => `SELECT ID, K, NAME, CODE, ${r.choice(["COUNT(*) OVER w", "COUNT(*) OVER (w ORDER BY ID)", "COUNT(*) OVER w + COUNT(*) OVER (PARTITION BY K)"])} AS V, AT FROM ${from(depth)} a${where("a")} WINDOW w AS (PARTITION BY ${r.choice(["K", "K, ID", "NAME"])})`,
      () => `SELECT ID, COALESCE(K, ${r.int(0, 7)}) AS K, COALESCE(NAME, 'a') AS NAME, CODE, V, substr(AT, 1, ${r.choice([4, 7, 10, 13])}) AS AT FROM ${from(depth)} a${where("a")}`,
      () => `SELECT ID, 2 AS K, '${r.choice(["a", "b"])}' AS NAME, CODE, NULL AS V, AT FROM ${from(depth)} a${where("a")}`,
      () => `SELECT ID, NAME AS K, K AS NAME, CODE, V, AT FROM ${from(depth)} a${where("a")}`,
    ])();
    const kind = r.random();
    if (kind < 0.25) return `${one()} ${r.choice(["UNION ALL", "UNION ALL", "UNION", "INTERSECT", "EXCEPT"])} ${one()}`;
    if (kind < 0.35) return `SELECT * FROM (${one()}) ORDER BY ${ALL} LIMIT ${r.int(1, 6)}`;
    if (kind < 0.55) return `SELECT * FROM ${from(depth)} a${where("a")}`;
    return one();
  };
  for (let n = r.int(0, 3); n > 0; n--) {
    const text = select(1);
    ctes.push([`w${ctes.length}`, r.random() < 0.2 ? `w${ctes.length}(${ALL}) AS (${text})` : `w${ctes.length} AS ${r.choice(["", "", "MATERIALIZED ", "NOT MATERIALIZED "])}(${text})`]);
  }
  const body = r.choice([() => select(2), () => select(2), () => `SELECT a.ID, a.CODE, b.V, b.AT FROM ${join(1)}`, () => `SELECT NAME, COUNT(*), SUM(V) FROM ${from(2)} a${where("a")} GROUP BY NAME`,
    () => `SELECT COUNT(*) FROM ${join(1)}`, () => `SELECT ${r.choice(COLUMNS)} FROM ${from(2)} a${where("a", 3)}`,
    () => `SELECT a.ID, (SELECT COUNT(*) FROM ${from(1)} e WHERE e.K = a.K AND ${conditionOn(r, "e")}) FROM ${from(1)} a${where("a")}`])();
  const sql = (ctes.length ? `WITH ${ctes.map(([, x]) => x).join(", ")} ` : "") + body;
  return { fake, tables, sql, values: randomValues(r, sql) };
}

/** 先に行を減らすと答えが変わる形・列のもとがまぎらわしい形（どれも、でたらめな表のいくつかで確かめる）。 */
const TRICKY = [
  // まとめた後・窓関数・LIMIT・WITH RECURSIVE の外の条件
  "SELECT * FROM (SELECT K, MAX(ID) AS ID, COUNT(*) AS N FROM R0 GROUP BY K) WHERE ID <= 3",
  "SELECT * FROM (SELECT K, NAME, COUNT(*) AS N FROM R0 GROUP BY K) WHERE K = 1 AND N > 1",
  "SELECT * FROM (SELECT COUNT(*) AS N, MAX(K) AS K FROM R0) WHERE K < 7",
  "SELECT * FROM (SELECT K, COUNT(*) AS N FROM R0 GROUP BY K HAVING COUNT(*) > 1) WHERE K IN (1, 3, 5)",
  "SELECT * FROM (SELECT substr(AT, 1, 10) AS D, COUNT(*) AS N FROM R0 GROUP BY D) WHERE D >= '2026-11-04'",
  "SELECT * FROM (SELECT substr(AT, 1, 13) AS D, MIN(ID) AS N FROM R0 GROUP BY substr(AT, 1, 10)) WHERE D >= '2026-11-04 12'",
  "SELECT * FROM (SELECT ID, K, ROW_NUMBER() OVER (ORDER BY OBJECTID) AS N FROM R0) WHERE K >= 3",
  "SELECT * FROM (SELECT ID, K, SUM(ID) OVER w AS N FROM R0 WINDOW w AS (PARTITION BY NAME)) WHERE K >= 3 AND N > 2",
  "SELECT * FROM (SELECT * FROM R0 ORDER BY OBJECTID LIMIT 5) WHERE K >= 3",
  "WITH w AS (SELECT ID, K FROM R0 LIMIT 4 OFFSET 2) SELECT * FROM R1 a JOIN w ON w.K = a.K AND a.ID = 2",
  "WITH RECURSIVE t(ID, UP, N) AS (SELECT ID, K, 0 FROM R0 WHERE ID = 3 UNION SELECT c.ID, c.K, t.N + 1 FROM t JOIN R0 c ON c.K = t.ID AND t.N < 4) SELECT * FROM t WHERE N > 0 AND UP <> 3",
  "WITH RECURSIVE t(ID, N) AS (SELECT ID, 0 FROM R1 WHERE K < 3 UNION SELECT c.K, t.N + 1 FROM t JOIN R0 c ON c.ID = t.ID WHERE c.V > 1 AND t.N < 3) SELECT * FROM t WHERE ID > 2",
  "WITH t AS (SELECT 1 AS ID UNION ALL SELECT ID + 1 FROM t WHERE ID < 6) SELECT * FROM t LEFT JOIN R0 a ON a.ID = t.ID WHERE t.ID > 2",
  // 外側の列の集計関数は、外側の SELECT のもの
  "SELECT * FROM (SELECT K, (SELECT SUM(a.ID)) AS S FROM R0 a) WHERE K > 2",
  "SELECT * FROM (SELECT K, (SELECT MAX(a.ID) FROM R1 LIMIT 1) AS S FROM R0 a) WHERE K > 2",
  // LEFT・RIGHT・FULL JOIN と NULL
  "SELECT * FROM (SELECT a.ID, b.NAME, b.V FROM R0 a LEFT JOIN R1 b ON a.K = b.K) WHERE NAME IS NULL",
  "SELECT * FROM (SELECT a.ID, b.NAME, b.V FROM R0 a LEFT JOIN R1 b ON a.K = b.K) WHERE NAME IS NULL OR V > 1",
  "SELECT * FROM R0 a LEFT JOIN (SELECT * FROM R1 WHERE V > 1) b ON a.K = b.K WHERE b.NAME IS NULL",
  "SELECT * FROM R0 a LEFT JOIN (SELECT x.K, y.NAME FROM R1 x LEFT JOIN R2 y ON x.ID = y.ID) b ON a.K = b.K AND b.NAME IS NULL",
  "SELECT * FROM (SELECT a.ID, a.K, b.NAME FROM R0 a RIGHT JOIN R1 b ON a.K = b.K) WHERE K IS NULL OR K > 3",
  "SELECT * FROM (SELECT a.ID, a.K, b.NAME, b.ID AS J FROM R0 a FULL JOIN R1 b ON a.K = b.K) WHERE J < 4 AND NAME = 'a'",
  "SELECT * FROM R0 a RIGHT JOIN R1 b ON a.K = b.K AND a.V > 1 WHERE a.ID IS NULL",
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN R1 b ON a.K = b.K JOIN R2 c ON c.K = b.ID WHERE c.V > 1",
  "SELECT COUNT(*) FROM R0 a LEFT JOIN R1 b ON a.K = b.K AND 1 = 0",
  "SELECT COUNT(*), MAX(a.ID) FROM R0 a, R1 b WHERE 1 = 0 AND a.K = b.K",
  "SELECT * FROM (SELECT K, V FROM R0) NATURAL JOIN (SELECT K, NAME FROM R1) WHERE K > 2",
  "SELECT * FROM R0 a JOIN R1 b USING (K) WHERE a.V > 1",
  "SELECT * FROM (SELECT * FROM R0 JOIN R1 USING (K)) WHERE K > 2",
  // UNION などの型と値
  "SELECT * FROM (SELECT K AS X FROM R0 UNION ALL SELECT NAME FROM R1) WHERE X < '3'",
  "SELECT * FROM (SELECT K AS X FROM R0 UNION ALL SELECT CODE FROM R1) WHERE X >= '3'",
  "SELECT * FROM (SELECT NAME AS X FROM R0 UNION ALL SELECT K FROM R1) WHERE X < :p",
  "SELECT * FROM (SELECT K AS X FROM R0 UNION ALL SELECT NULL UNION ALL SELECT V FROM R1) WHERE X > '1'",
  "SELECT * FROM (SELECT 'r0' AS SRC, ID FROM R0 UNION ALL SELECT 'r1', ID FROM R1) WHERE SRC = 'r1' AND ID > 2",
  "SELECT * FROM (SELECT 1 AS SRC, ID FROM R0 UNION ALL SELECT '1', ID FROM R1 UNION ALL SELECT K, ID FROM R2) WHERE SRC = '1'",
  "SELECT * FROM (SELECT ID, NAME FROM R0 EXCEPT SELECT ID, NAME FROM R1) WHERE ID > 1 AND NAME IN ('a', 'b')",
  "SELECT K FROM R0 EXCEPT SELECT K FROM R1 WHERE V > 1",
  "SELECT K FROM R0 WHERE V > 1 INTERSECT SELECT K FROM R1",
  "SELECT * FROM (SELECT * FROM R0 UNION ALL SELECT * FROM R1) WHERE K = 1",
  "SELECT * FROM (SELECT ID AS A, K AS B FROM R0 UNION SELECT K, ID FROM R0) WHERE A = 2",
  // 何度も使う WITH・自己結合・使わない WITH
  "WITH w AS (SELECT * FROM R0) SELECT x.ID, y.ID FROM w x JOIN w y ON x.K = y.K WHERE x.NAME = 'a' AND y.V > 1",
  "WITH w AS (SELECT * FROM R0) SELECT x.ID, y.ID FROM w x JOIN w y ON x.K = y.K WHERE x.NAME = 'a'",
  "WITH w AS (SELECT * FROM R0 WHERE V > 1) SELECT ID FROM w WHERE NAME = 'a' UNION ALL SELECT K FROM w WHERE ID = 3",
  "WITH w AS (SELECT a.ID, a.K, b.NAME FROM R0 a LEFT JOIN R1 b ON a.K = b.ID) SELECT * FROM w x, w y WHERE x.ID = 1 AND y.ID = 2 AND x.NAME = 'a' AND y.NAME IS NULL",
  "WITH w AS (SELECT * FROM R0 WHERE K > 2), z AS (SELECT * FROM w WHERE V > 1) SELECT (SELECT COUNT(*) FROM w), z.ID FROM z WHERE z.ID < 5",
  "WITH w AS (SELECT * FROM R0), z AS (SELECT * FROM R1) SELECT * FROM z WHERE ID = 1",
  "WITH w AS (SELECT K FROM R0 WHERE V > 1) SELECT * FROM R1 WHERE K IN w",
  "SELECT a.ID, b.ID FROM R0 a JOIN R0 b ON a.K = b.ID WHERE a.V > 1 AND b.NAME = 'a'",
  "SELECT * FROM R0 WHERE ID = (SELECT MAX(ID) FROM R0 WHERE V > 1) AND K > 1",
  "WITH R1 AS (SELECT * FROM R0 WHERE K = 2) SELECT * FROM R1",
  // 副問い合わせの中と外の表の値
  "SELECT * FROM R0 a WHERE EXISTS (SELECT COUNT(*) FROM R1 b WHERE b.K = a.K)",
  "SELECT * FROM R0 a WHERE EXISTS (SELECT 1 FROM R1 b WHERE b.K = a.K AND b.V > 1) AND a.ID > 1",
  "SELECT * FROM R0 a WHERE NOT EXISTS (SELECT 1 FROM R1 b WHERE b.K = a.K AND b.V > 1)",
  "SELECT * FROM R0 a WHERE EXISTS (SELECT 1 FROM R1 b WHERE b.K = a.K OR b.V > 2)",
  "SELECT * FROM R0 a LEFT JOIN R2 c ON a.K = c.K AND EXISTS (SELECT 1 FROM R1 b WHERE b.K = a.K)",
  "SELECT * FROM R0 a WHERE a.K NOT IN (SELECT K FROM R1 WHERE K IS NOT NULL AND V > 1)",
  "SELECT * FROM R0 a WHERE a.K IN (SELECT MAX(K) FROM R1 GROUP BY NAME)",
  "SELECT * FROM R0 a WHERE a.K IN (SELECT K FROM R1 ORDER BY OBJECTID LIMIT 3)",
  "SELECT * FROM R0 a WHERE a.K IN (SELECT K FROM R1 UNION SELECT ID FROM R2 WHERE V > 1)",
  "SELECT * FROM R0 a WHERE a.ID > 5 OR a.K IN (SELECT K FROM R1 WHERE V > 1)",
  "SELECT a.ID, (SELECT GROUP_CONCAT(b.ID) FROM R1 b WHERE b.K = a.K AND b.V > 1) FROM R0 a WHERE a.K > 2",
  "SELECT a.ID, (SELECT COUNT(*) FROM R1 WHERE K = a.K AND NAME = a.NAME) FROM R0 a",
  "SELECT * FROM R0 a WHERE (SELECT COUNT(*) FROM (SELECT * FROM R1 WHERE V > 1) b WHERE b.K = a.K) = 0",
  // 列の名前
  "SELECT * FROM (SELECT a.*, b.* FROM R0 a JOIN R1 b ON a.K = b.ID) WHERE NAME = 'a' AND K > 1",
  "SELECT * FROM (SELECT ID AS K, K AS ID FROM R0) WHERE K = 2",
  "SELECT ID AS K, K AS ID FROM R0 WHERE K = 2",
  "SELECT ID AS Q FROM R0 WHERE Q = 2 AND V > 1",
  "SELECT 3 AS X, ID FROM R0 WHERE X = 3 AND ID > 1",
  "SELECT 3 AS X, COUNT(*) FROM R0 WHERE X = 4",
  "SELECT 'a' AS X, ID FROM R0 WHERE X = NAME AND ID > 1",
  "SELECT 3 AS X, COUNT(*) FROM R0 GROUP BY X HAVING COUNT(*) > 1",
  "SELECT a.ID, b.X FROM R1 a LEFT JOIN (SELECT 3 AS X, ID, K FROM R0) b ON b.X = 3 AND a.K = b.K WHERE b.X = 3 OR a.V > 1",
  "SELECT a.ID, b.X FROM R1 a LEFT JOIN (SELECT 3 AS X, ID, K FROM R0) b ON b.X = 4 AND a.K = b.K",
  "SELECT a.ID, b.K FROM (SELECT 3 AS X, ID FROM R0) a JOIN R1 b ON b.K = a.X",
  "SELECT V * 2 AS W, ID FROM R0 WHERE W > 2 AND ID > 1",
  "SELECT * FROM (SELECT ID, V * 2 AS V FROM R0) WHERE V > 3",
  "WITH w(K, ID) AS (SELECT ID, K FROM R0) SELECT * FROM w WHERE K = 1",
  "SELECT * FROM (SELECT K, EXTRA, rowid AS R FROM R2) WHERE EXTRA = 'e1' AND R > 0",
  "SELECT rowid, ID FROM R0 WHERE K > 2",
  "SELECT * FROM R0, json_each('[1, 2, 3]') j WHERE j.value = R0.ID AND R0.V > 1",
  "SELECT * FROM (R0 a JOIN R1 b ON a.K = b.K) WHERE a.V > 1",
  "SELECT * FROM (SELECT * FROM (SELECT * FROM R0 WHERE V > 1) WHERE NAME = 'a') WHERE K > 1",
  "SELECT * FROM (SELECT DISTINCT NAME, K FROM R0) WHERE NAME = 'a'",
  "SELECT NAME FROM (SELECT * FROM R0) UNION SELECT CODE FROM (SELECT * FROM R1 WHERE K > 2)",
  "SELECT COUNT(*) FROM (SELECT * FROM R0)",
  "SELECT * FROM (SELECT ID, NAME FROM R0 WHERE V IS NOT DISTINCT FROM 1.5) WHERE ID > 1",
  // つなぐ列どうしで条件を移すのは、同じ種類の列だけ（数と文字・数の LIKE では、同じ値でも条件の答えが違う）
  "SELECT a.ID, b.ID FROM R0 a JOIN R1 b ON a.K = b.CODE WHERE a.K = 2",
  "SELECT a.ID, b.ID FROM R0 a JOIN R1 b ON a.K = b.V WHERE b.V LIKE '2.0'",
  "SELECT a.ID, b.ID FROM R0 a JOIN R1 b ON a.K = b.V WHERE a.K LIKE '2'",
  "SELECT a.ID, b.ID FROM R0 a LEFT JOIN R1 b ON a.K = b.K AND b.K = 2",
  "SELECT a.ID, b.ID FROM R0 a LEFT JOIN R1 b ON a.K = b.K WHERE a.K = 2 OR b.K IS NULL",
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN R1 b ON a.K = b.K LEFT JOIN R2 c ON c.K = b.K AND c.K > 2",
  // NOT IN: 中に NULL が 1 つでもあれば、どの行も残らない
  "SELECT * FROM R0 WHERE K NOT IN (SELECT K FROM R1 WHERE V > 2)",
  "SELECT * FROM R0 WHERE K NOT IN (SELECT K FROM R1 WHERE V > 2) AND K IN (1, 3, 5)",
  "SELECT * FROM R0 WHERE K IN (1, 3, 5) AND K NOT IN (SELECT ID FROM (SELECT ID, K FROM R1 WHERE V > 2) WHERE K > 1)",
  "SELECT * FROM R0 WHERE K IN (1, 3, 5) AND K NOT IN (SELECT b.K FROM R1 a LEFT JOIN R2 b ON a.ID = b.ID WHERE a.V > 2)",
  "SELECT * FROM R0 WHERE K IN (1, 3, 5) AND K NOT IN (SELECT b.K FROM R1 a LEFT JOIN R2 b ON a.ID = b.ID WHERE a.V > 2 AND a.K > 3)",
  "SELECT * FROM R0 WHERE K IN (1, 3, 5) AND NOT K IN (SELECT K FROM R1 WHERE V > 2 UNION SELECT ID FROM R2 WHERE V > 2)",
  "SELECT a.ID, b.K FROM R0 a LEFT JOIN R1 b ON a.K = b.K WHERE a.V > 1 AND b.K NOT IN (SELECT K FROM R2 WHERE V > 2)",
  "SELECT a.ID, b.K FROM R0 a LEFT JOIN R1 b ON a.K = b.K AND b.ID NOT IN (SELECT ID FROM R2 WHERE V > 2)",
  "SELECT * FROM R0 WHERE K IN (1, 3, 5) AND COALESCE(K NOT IN (SELECT K FROM R1 WHERE V > 2), 1)",
  // NOT IN: 比べる値が NULL の行は、中に 1 行でもあれば残らない（中を値で絞って空にしない）
  "SELECT * FROM R0 WHERE (K IS NULL OR K = 3) AND K NOT IN (SELECT ID FROM R1 WHERE ID > 3) OR ID = 1",
  "SELECT * FROM R0 WHERE COALESCE(K, 3) = 3 AND K NOT IN (SELECT ID FROM R1 WHERE ID > 3)",
  "SELECT * FROM R0 WHERE K NOT IN (SELECT ID FROM R1 WHERE ID > 6)",
  "SELECT a.ID, b.K FROM R0 a LEFT JOIN (SELECT K FROM R1 WHERE K < 3) b ON a.K = b.K WHERE b.K NOT IN (SELECT ID FROM R2 WHERE ID > 3)",
  "SELECT * FROM (SELECT a.ID, b.K FROM R0 a LEFT JOIN R1 b ON a.K = b.K AND b.K < 3) WHERE K NOT IN (SELECT ID FROM R2 WHERE ID > 3)",
  // 窓関数: 組の違う窓があれば、どちらの組でもある列の条件だけ
  "SELECT * FROM (SELECT ID, K, NAME, COUNT(*) OVER (PARTITION BY K) AS A, COUNT(*) OVER (PARTITION BY NAME) AS B FROM R0) WHERE K = 2",
  "SELECT * FROM (SELECT ID, K, NAME, COUNT(*) OVER (PARTITION BY K, NAME) AS A, COUNT(*) OVER (PARTITION BY NAME) AS B FROM R0) WHERE NAME = 'a' AND K > 2",
  "SELECT * FROM (SELECT ID, K, COUNT(*) OVER w AS A, SUM(ID) OVER (w ORDER BY ID) AS B FROM R0 WINDOW w AS (PARTITION BY K)) WHERE K = 2",
  "SELECT * FROM (SELECT K, COUNT(*) FILTER (WHERE V > 1) OVER (PARTITION BY NAME) AS A FROM R0) WHERE K = 2",
  "SELECT * FROM (SELECT K, COUNT(*) AS N, RANK() OVER (PARTITION BY K ORDER BY COUNT(*)) AS A FROM R0 GROUP BY K, NAME) WHERE K = 2",
  "SELECT * FROM (SELECT K, COUNT(*) AS N, RANK() OVER (ORDER BY COUNT(*)) AS A FROM R0 GROUP BY K) WHERE K > 2",
  "SELECT a.ID, x.A FROM R0 a JOIN (SELECT K, COUNT(*) OVER (PARTITION BY NAME) AS A FROM R1) x ON x.K = a.ID WHERE a.V > 2",
  "SELECT ID, COUNT(*) OVER (PARTITION BY K) AS A FROM R0 WHERE K > 2 ORDER BY SUM(ID) OVER (PARTITION BY NAME)",
  // 括弧の結合と、NULL で埋める段
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN (R1 b LEFT JOIN R2 c ON b.K = c.K) ON a.K = b.K AND c.NAME IS NULL",
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN (R1 b LEFT JOIN R2 c ON b.K = c.K AND c.V > 1) ON a.K = b.K WHERE c.V IS NULL",
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN (R1 b JOIN R2 c ON b.K = c.K) ON a.K = b.K AND a.V > 1",
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN (R1 b JOIN R2 c) ON a.K = b.K AND b.ID = c.ID",
  "SELECT a.ID, b.ID, c.ID FROM R0 a LEFT JOIN (R1 b JOIN R2 c ON b.K = c.K AND 1 = 0) ON a.K = b.K",
  "SELECT a.ID, b.ID, c.ID FROM (R1 b RIGHT JOIN R2 c ON b.K = c.K) JOIN R0 a ON a.K = c.ID WHERE b.ID IS NULL",
  "SELECT a.ID, b.ID, c.ID FROM (R1 b LEFT JOIN R2 c ON b.K = c.K), R0 a WHERE a.K = b.ID AND (c.V > 1 OR c.ID IS NULL)",
  // NULL を値にする COALESCE・年月
  "SELECT * FROM R0 WHERE NOT COALESCE(NAME, 'z') = 'a'",
  "SELECT * FROM R0 WHERE NOT (COALESCE(K, 0) > 2 AND V > 1)",
  "SELECT * FROM R0 WHERE COALESCE(K, '3') = '3'",
  "SELECT * FROM R0 WHERE COALESCE(CODE, 2) < 3 OR COALESCE(CODE, 2) = '2'",
  "SELECT * FROM R0 WHERE COALESCE(K, 3) IS NOT NULL AND COALESCE(NAME, 'a') IN ('a', 'b')",
  "SELECT * FROM (SELECT ID, COALESCE(K, 3) AS K FROM R0) x JOIN R1 b ON b.K = x.K WHERE x.K = 3",
  "SELECT * FROM (SELECT ID, substr(AT, 1, 7) AS M, substr(AT, 1, 4) AS Y FROM R0) WHERE M >= '2026-11' AND Y = '2026'",
  // 値だけの WITH の列も、LEFT JOIN の右では NULL になる
  "WITH p AS (SELECT 2 AS k, 'a' AS n) SELECT a.ID, p.n FROM R0 a LEFT JOIN p ON a.K = p.k WHERE p.n = 'a' OR p.n IS NULL",
  "WITH p AS (SELECT 2 AS k, 'a' AS n) SELECT a.ID, p.n FROM R0 a LEFT JOIN p ON a.K = p.k WHERE COALESCE(p.k, a.ID) > 2",
  "WITH p AS (SELECT 2 AS k WHERE 1 = 0) SELECT a.ID, (SELECT k FROM p) FROM R0 a WHERE COALESCE((SELECT k FROM p), 5) > a.K",
  "SELECT a.ID, x.C FROM R0 a LEFT JOIN (SELECT ID, 3 AS C FROM R1 WHERE V > 1) x ON x.ID = a.K WHERE x.C IS NULL OR a.K > x.C",
  // 先に答えを求める副問い合わせ
  "SELECT * FROM R0 WHERE K = (SELECT CODE FROM R1 WHERE CODE LIKE '%2' ORDER BY CODE LIMIT 1) OR ID = 1",
  "SELECT * FROM R0 WHERE CODE = (SELECT MAX(K) FROM R1 WHERE K < 3) OR ID = 1",
  "SELECT * FROM R0 WHERE CODE IN (SELECT K FROM R1 GROUP BY K) OR ID = 1",
  "SELECT * FROM R0 WHERE K NOT IN (SELECT MAX(K) FROM R1 WHERE V > 1 GROUP BY NAME)",
  "SELECT * FROM R0 WHERE K > (SELECT MIN(K) FROM R0 WHERE V > 1) AND K < (SELECT MAX(K) FROM R0 WHERE V < 2)",
  "SELECT * FROM R0 WHERE K >= (SELECT AVG(K) FROM R1 WHERE K IN (SELECT K FROM R2 WHERE V > 1))",
  "SELECT * FROM R0 WHERE ID IN (SELECT K FROM R1 WHERE K = (SELECT MAX(K) FROM R0 WHERE V > 1) UNION SELECT K FROM R2 WHERE V > 1)",
  "SELECT * FROM R0 WHERE K BETWEEN (SELECT MIN(K) FROM R1 WHERE V > 1) AND (SELECT MAX(K) FROM R2)",
];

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

  it("nor in the shapes where fewer rows would change the answer", async () => {
    CHUNK.size = 4;
    const r = rng(7);
    const empty: string[] = [];
    for (const sql of TRICKY) {
      let rows = 0;
      for (let n = 0; n < 8; n++) {
        const { fake, tables } = randomTables(r, 24);
        const values = sql.includes(":p") ? { p: "3" } : {};
        const plain = await run(fake, tables, sql, { values, plan: false });
        const planned = await run(fake, tables, sql, { values });
        expect(planned[0], JSON.stringify({ n, sql, reads: planned[1] })).toEqual(plain[0]);
        rows += plain[0].length;
      }
      if (!rows) empty.push(sql);
    }
    // 答えに行のある場面で確かめている
    expect(empty).toEqual([]);
  }, 120_000);

  it("nor when the conditions go through with, subqueries and unions", async () => {
    CHUNK.size = 2;
    const r = rng(Number(process.env.PLAN_SEED ?? 20261222));
    const cases = Number(process.env.PLAN_CASES ?? 400);
    const done = { conditions: 0, keys: 0, or: 0, fewer: 0, wrong: 0 };
    for (let n = 0; n < cases; n++) {
      const { fake, tables, sql, values } = nestedCase(r);
      let plain: Awaited<ReturnType<typeof run>>;
      try {
        plain = await run(fake, tables, sql, { values, plan: false });
      } catch {
        done.wrong++; // SQL の誤り（組み合わせで列の名前が決まらない など）
        continue;
      }
      fake.asked.length = 0;
      const planned = await run(fake, tables, sql, { values });
      expect(planned[0], JSON.stringify({ n, sql, values, reads: planned[1] })).toEqual(plain[0]);
      for (const [name, [count, note]] of Object.entries(planned[1])) {
        if (note.includes("条件")) done.conditions++;
        if (note.includes("結合キー ")) done.keys++;
        if (count < plain[1][name][0]) done.fewer++;
      }
      if (fake.asked.some(([, f]) => (f.where ?? "").includes(") OR ("))) done.or++;
    }
    expect(done.wrong).toBeLessThan(cases / 10);
    expect(done.conditions).toBeGreaterThan(cases / 4);
    expect(done.keys).toBeGreaterThan(cases / 20);
    expect(done.or).toBeGreaterThan(cases / 40);
    expect(done.fewer).toBeGreaterThan(cases / 4);
  }, 300_000);

  it("nor when a table is read for a range of a column that the result shows as it is", async () => {
    const r = rng(20261223);
    const wild = ["WITH w AS (SELECT * FROM R0) SELECT * FROM w WHERE K IN (SELECT ID FROM w)", "SELECT (SELECT COUNT(*) FROM R0), AT FROM R0",
      "WITH w AS (SELECT * FROM R0) SELECT AT, (SELECT COUNT(*) FROM w) FROM w", "SELECT a.ID, b.AT FROM R0 a LEFT JOIN R1 b ON a.K = b.K",
      "SELECT substr(AT, 1, 10) AS D, COUNT(*) AS N, MIN(AT) AS AT FROM R0 GROUP BY 1", "SELECT K, AT, COUNT(*) FROM R0 GROUP BY K",
      "SELECT a.ID, b.AT FROM R0 a RIGHT JOIN R1 b ON a.K = b.K", "SELECT a.AT, b.ID FROM R0 a RIGHT JOIN R1 b ON a.K = b.K"];
    let checked = 0;
    // 列はどの回も同じ: 列のもとの分かる SQL のときだけ表を読む
    const first = randomTables(r);
    const schemas = await Promise.all(first.tables.map(async (t) => ({ name: t.name, columns: (await readEsri(first.fake.client(), t, "", {})).columns })));
    for (let n = 0; n < 2500; n++) {
      const { fake, tables, sql, values } = n < 40 ? { ...randomTables(r, 24), sql: wild[n % wild.length], values: {} } : nestedCase(r);
      const day = `2026-11-0${r.int(2, 8)}`;
      const shown = [...(outputsOf(sql, schemas)?.values() ?? [])].filter((o) => o?.[2] === "AT");
      const reads: Read[] = [];
      if (shown.length) for (const t of tables) if (referenced(sql, [t.name]).length) reads.push({ table: t, ...(await readEsri(fake.client(), t, "", {})), note: "" });
      for (const o of shown as [string, string, string, boolean][]) {
        let whole: { columns: string[]; rows: unknown[][] };
        try {
          whole = runOn(reads, sql, values);
        } catch {
          break; // 名前が重なるなどで、SQL として正しくない
        }
        const at = whole.columns.indexOf(o[0]);
        const inside = (rows: unknown[][]) => sortRows(rows.filter((x) => typeof x[at] === "string" && (x[at] as string) >= day));
        const less = reads.map((x) => (x.table.name === o[1] ? { ...x, rows: x.rows.filter((y) => String(y[x.columns.findIndex((c) => c.name === "AT")] ?? "") >= day) } : x));
        expect(inside(runOn(less, sql, values).rows), JSON.stringify({ n, sql, o, day })).toEqual(inside(whole.rows));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(80);
  }, 120_000);
});

group("機密区分の列", () => {
  afterEach(() => { current.value = NONE; });
  const run = async (sql: string) => {
    const fake = new FakeEsri(true);
    const layer = fake.addLayer(CAT, new FakeLayer({ IMG_ID: S, SECURITY_LEVEL: S }));
    const ai = fake.addLayer(AI, new FakeLayer({ IMAGE_ID: S, NOTE: S }));
    ["2", "機密性2", "機密性１", "1", null].forEach((v, i) => layer.add({ IMG_ID: `i${i}`, SECURITY_LEVEL: v }));
    ["機密性2", "i3"].forEach((v) => ai.add({ IMAGE_ID: v, NOTE: "x" }));
    const cat: Table = { ...table("TBL_IMAGE_CATALOG", "画像カタログ", "TBL_IMAGE_CATALOG", CAT), roles: { id: "IMG_ID", securityLevel: "SECURITY_LEVEL" } };
    const reading = await prepareReads(fake.client(), [[cat, null], [table("TBL_AI_RESULT", "AI", "TBL_AI_RESULT", AI), null]].filter(([t]) => referenced(sql, [(t as Table).name]).length) as [Table, null][], sql, {});
    const reads = await readTables(fake.client(), reading, { limit: 1000 });
    const sent = fake.asked.map(([, form]) => form.where ?? "").filter((w) => /SECURITY_LEVEL/.test(w));
    return { rows: runOn(reads, sql).rows, sent };
  };

  it("符号の行と名前の行を同じ区分として数え、この列の条件とキーはサーバーへ送らない（送ると符号の行が抜ける）", async () => {
    current.value = classificationOf({ levels: [{ name: "機密性1", code: "1", en: "Level 1" }, { name: "機密性2", code: "2", en: "Level 2" }], default: "1" }, []);
    expect((await run("SELECT SECURITY_LEVEL, COUNT(*) FROM TBL_IMAGE_CATALOG GROUP BY 1 ORDER BY 1")).rows).toEqual([[null, 1], ["機密性1", 2], ["機密性2", 2]]);
    const one = await run("SELECT IMG_ID, LEVEL_NAME(SECURITY_LEVEL, 'en'), LEVEL_NAME(SECURITY_LEVEL, 'code') FROM TBL_IMAGE_CATALOG WHERE SECURITY_LEVEL = '機密性2' ORDER BY 1");
    expect(one).toEqual({ rows: [["i0", "Level 2", "2"], ["i1", "Level 2", "2"]], sent: [] });
    const linked = await run("SELECT c.IMG_ID FROM TBL_AI_RESULT a JOIN TBL_IMAGE_CATALOG c ON c.SECURITY_LEVEL = a.IMAGE_ID ORDER BY 1");
    expect(linked).toEqual({ rows: [["i0"], ["i1"]], sent: [] });
  });

  it("外部のカタログの対比表で振り分けた列: カタログの元の列を読んで作り、条件もキーも送らない。カタログの元の列の条件は送る", async () => {
    current.value = classificationOf({ levels: [{ name: "秘密" }, { name: "極秘" }], categories: [{ name: "営業情報", en: "Business" }, "技術情報"], default: "秘密" }, []);
    const words = wordsOf({ rules: [{ match: "TS*", level: "極秘" }, { match: "S-*", level: "秘密" }, { match: "*BIZ", categories: ["営業情報"] }, { field: "handling", match: "T", categories: ["技術情報"] }], default: "秘密" }, [], "x", "CLASS_TXT");
    const ask = async (sql: string, also?: (t: Table) => string[]) => {
      const fake = new FakeEsri(true);
      const layer = fake.addLayer(CAT, new FakeLayer({ IMG_ID: S, CLASS_TXT: S, HANDLING: S, MEMO: S }));
      ([["TS-BIZ", "T"], ["S-BIZ", null], [null, null], ["TS", "T"]] as const).forEach(([c, h], i) => layer.add({ IMG_ID: `i${i}`, CLASS_TXT: c, HANDLING: h, MEMO: "x" }));
      const cat: Table = { ...table("TBL_IMAGE_CATALOG", "画像カタログ", "TBL_IMAGE_CATALOG", CAT), roles: analysisRoles({ id: "IMG_ID", securityLevel: "CLASS_TXT" }, words), words };
      const reads = await readTables(fake.client(), await prepareReads(fake.client(), [[cat, null]], sql, { ...(also ? { also } : {}) }), { limit: 1000 });
      const asked = fake.asked.map(([, form]) => form).filter((f) => f.outFields);
      return { rows: runOn(reads, sql).rows, where: asked.map((f) => f.where), fields: asked.map((f) => String(f.outFields).split(",").sort()), columns: cat.columns.map((c) => [c.name, c.alias, c.role]), used: levelOf(usedOf(reads))?.name };
    };
    const one = await ask("SELECT IMG_ID, SECURITY_LEVEL, CATEGORY_NAME(SECURITY_CATEGORY, 'en') FROM TBL_IMAGE_CATALOG WHERE HAS_CATEGORY(SECURITY_CATEGORY, '営業情報') AND SECURITY_LEVEL = '極秘'");
    expect(one.rows).toEqual([["i0", "極秘", "Business, 技術情報"]]);
    expect(one.where.some((w) => /SECURITY|CLASS_TXT|HANDLING/.test(w ?? ""))).toBe(false);
    expect(one.fields).toEqual([["CLASS_TXT", "HANDLING", "IMG_ID", "OBJECTID"]]);
    expect(one.columns.slice(-2)).toEqual([["SECURITY_LEVEL", "機密区分", "securityLevel"], ["SECURITY_CATEGORY", "情報の種類", "securityCategory"]]);
    const own = await ask("SELECT IMG_ID, CLASS_TXT FROM TBL_IMAGE_CATALOG WHERE CLASS_TXT = 'TS'", rowLevelColumns);
    expect(own.rows).toEqual([["i3", "TS"]]);
    expect(own.where.every((w) => /CLASS_TXT = 'TS'/.test(w ?? ""))).toBe(true);
    // SQL に出なくても、読んだ行の区分に（レベルは極秘の行だけ）
    expect(own.used).toBe("極秘・技術情報");
    expect((await ask("SELECT IMG_ID FROM TBL_IMAGE_CATALOG", rowLevelColumns)).used).toBe("極秘・営業情報・技術情報");
    // SELECT * にも作った列
    expect((await ask("SELECT * FROM TBL_IMAGE_CATALOG WHERE IMG_ID = 'i1'")).rows).toEqual([[2, "i1", "S-BIZ", null, "x", "秘密", "営業情報"]]);
  });

  it("符号のない設定では、これまでどおりサーバーへ送る（英語があっても）", async () => {
    current.value = classificationOf({ levels: [{ name: "機密性1", en: "Low" }, { name: "機密性2", en: "Low" }], default: "機密性1" }, []);
    const one = await run("SELECT IMG_ID FROM TBL_IMAGE_CATALOG WHERE SECURITY_LEVEL = '機密性2'");
    expect(one.rows).toEqual([["i1"]]);
    expect(one.sent.length).toBeGreaterThan(0);
  });
});
