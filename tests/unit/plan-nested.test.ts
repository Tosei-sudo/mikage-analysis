// ネストした副問い合わせの読み込みの計画（src/sql/tree.ts・plan.ts）: どの形でも、答えは全部読んだときと同じで、読む行は要るものだけ。
// MIKAGE の mikage/tests/test_analysis_nested.py と同じ場面。
import { beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import * as cache from "../../src/sql/cache";
import { setSqlite } from "../../src/sql/engine";
import { type Table, readEsri } from "../../src/sql/esri-read";
import { describe, prepareReads, readTables, runOn } from "../../src/sql/plan";
import { referenced } from "../../src/sql/text";
import { FakeEsri, FakeLayer } from "./helpers/fake-esri";

const [S, D, T] = ["esriFieldTypeString", "esriFieldTypeDouble", "esriFieldTypeDate"];
const URL = "https://example.com/arcgis/rest/services/Nested/FeatureServer/";
const NAMES = ["OPT1", "OPT2", "SAR1", "SAR2"];

let fake: FakeEsri;
let all: { table: Table; columns: Awaited<ReturnType<typeof readEsri>>["columns"]; rows: unknown[][]; note: string }[];

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  fake = new FakeEsri(true);
  const day = (n: number) => Date.UTC(2026, 0, 1, 3) + n * 86_400_000;
  const add = (i: number, fields: Record<string, string>, rows: number, row: (n: number) => Record<string, unknown>) => {
    const layer = fake.addLayer(URL + i, new FakeLayer(fields, 60));
    for (let n = 0; n < rows; n++) layer.add(row(n));
  };
  // 観測記録 600（画像 1 枚に 3 件・半日おき）、画像 200（1.5 日おき・衛星は 4 つを順に）、AI の結果 800（画像 1 枚に 4 件）、衛星 4
  add(0, { OBS_ID: S, KIND: S, IMAGE_ID: S, MEMBER_ID: S, AT: T }, 600, (n) => ({ OBS_ID: `O${n}`, KIND: ["船舶", "航空機", "車両"][n % 3], IMAGE_ID: n % 100 === 99 ? null : `I${Math.floor(n / 3)}`, MEMBER_ID: `M${n % 40}`, AT: day(n / 2) }));
  add(1, { IMG_ID: S, SAT: S, ACQ: T, CLOUD: D }, 200, (n) => ({ IMG_ID: `I${n}`, SAT: NAMES[n % 4], ACQ: day(n * 1.5), CLOUD: n % 100 }));
  add(2, { IMAGE_ID: S, MODEL: S, SCORE: D }, 800, (n) => ({ IMAGE_ID: `I${Math.floor(n / 4)}`, MODEL: `m${n % 3}`, SCORE: (n % 100) / 100 }));
  add(3, { SAT_NAME: S, SYSTEM: S }, 4, (n) => ({ SAT_NAME: NAMES[n], SYSTEM: NAMES[n].slice(0, 3) }));
  const tables = ["OBS", "IMG", "AI", "SATS"].map((name, i): Table => ({ name, title: name, kind: name, url: URL + i, where: null, roles: {}, spatial: null, columns: [] }));
  all = await Promise.all(tables.map(async (table) => ({ table, ...(await readEsri(fake.client(), table, "", {})), note: "" })));
});
beforeEach(() => { cache.clear(); });

const sorted = (rows: unknown[][]) => rows.map((r) => JSON.stringify(r)).sort();

/** SQL を計画して読む: 表ごとに読んだ行の数。答えは、全部読んだときと同じ。 */
async function read(sql: string, values: Record<string, unknown> = {}) {
  const used = all.filter((x) => referenced(sql, [x.table.name]).length);
  const client = fake.client();
  const reading = await prepareReads(client, used.map((x) => [x.table, null]), sql, { values });
  fake.asked.length = 0;
  const reads = await readTables(client, reading, { limit: 100_000 });
  const answer = runOn(reads, sql, values).rows;
  expect(sorted(answer), sql).toEqual(sorted(runOn(used, sql, values).rows));
  const where = fake.asked.filter(([u, f]) => u.endsWith("/query") && f.returnCountOnly !== "true").map(([, f]) => f.where);
  return { answer: answer.length, rows: Object.fromEntries(reads.map((r) => [r.table.name, r.rows.length])), notes: Object.fromEntries(reads.map((r) => [r.table.name, r.note])), where, text: describe(reading) };
}
const rows = async (sql: string, values: Record<string, unknown> = {}) => {
  const { answer, rows: n } = await read(sql, values);
  expect(answer, sql).toBeGreaterThan(0);
  return n;
};

group("ネストした副問い合わせ", () => {
  it("a subquery in a subquery, extra brackets and a join in brackets are read through", async () => {
    expect(await rows("SELECT * FROM (SELECT * FROM (SELECT * FROM OBS) a) b WHERE KIND = '船舶' AND AT >= '2026-10-20'")).toEqual({ OBS: 6 });
    expect(await rows("SELECT * FROM ((SELECT * FROM OBS)) b WHERE KIND = '船舶' AND AT >= '2026-10-20'")).toEqual({ OBS: 6 });
    expect(await rows("SELECT * FROM (OBS o JOIN IMG i ON i.IMG_ID = o.IMAGE_ID) WHERE o.AT >= '2026-10-25'")).toEqual({ OBS: 8, IMG: 3 });
    expect(await rows("SELECT * FROM (SELECT * FROM OBS JOIN IMG ON IMG_ID = IMAGE_ID) x WHERE AT >= '2026-10-25'")).toEqual({ OBS: 8, IMG: 3 });
    expect(await rows("SELECT OBS_ID, x.SAT FROM (OBS o JOIN IMG i ON i.IMG_ID = o.IMAGE_ID) x WHERE AT >= '2026-10-25'")).toEqual({ OBS: 8, IMG: 3 });
    // LEFT JOIN の右の括弧: 中の結合は互いに絞り、左の表は減らさない
    expect(await rows("SELECT i.IMG_ID, a.SCORE FROM IMG i LEFT JOIN (AI a JOIN OBS o ON o.IMAGE_ID = a.IMAGE_ID) ON a.IMAGE_ID = i.IMG_ID AND a.SCORE > 0.98 WHERE i.ACQ >= '2026-10-01'"))
      .toEqual({ IMG: 18, AI: 1, OBS: 2 });
    expect(await rows("WITH a AS (WITH b AS (SELECT * FROM OBS) SELECT * FROM b WHERE KIND = '船舶') SELECT * FROM a WHERE AT >= '2026-10-20'")).toEqual({ OBS: 6 });
  }, 60_000);

  it("the same table inside and outside is read once for each use", async () => {
    const r = await read("SELECT * FROM OBS WHERE MEMBER_ID IN (SELECT MEMBER_ID FROM OBS WHERE IMAGE_ID = 'I190')");
    expect([r.answer, r.rows]).toEqual([45, { OBS: 45 }]);
    expect(r.where).toEqual(["(IMAGE_ID = 'I190')", "MEMBER_ID IN ('M10', 'M11', 'M12')"]);
    expect(r.notes.OBS).toBe("サーバーで絞り込み: 2 回に分けて（条件／結合キー 3 件）");
    expect(r.text).toContain("使い方ごとに、2 回に分けて読み込み（1 つの表に統合）");
    expect(r.text).toContain("結合キー: 先に読み込む この表 の MEMBER_ID の値で MEMBER_ID を絞り込み");
    // WITH を何度も使っても、使う所ごとの条件・キーで
    expect(await rows("WITH w AS (SELECT * FROM OBS) SELECT x.OBS_ID, y.OBS_ID FROM w x JOIN w y ON y.IMAGE_ID = x.IMAGE_ID WHERE x.OBS_ID IN ('O3', 'O30')")).toEqual({ OBS: 6 });
    expect(await rows("WITH w AS (SELECT * FROM IMG) SELECT o.OBS_ID, a.SAT, b.SAT FROM OBS o JOIN w a ON a.IMG_ID = o.IMAGE_ID LEFT JOIN w b ON b.IMG_ID = o.MEMBER_ID WHERE o.AT >= '2026-10-25'")).toEqual({ OBS: 8, IMG: 3 });
    // 条件もキーもない使い方があれば、1 回で全部
    expect((await read("SELECT (SELECT COUNT(*) FROM OBS), o.OBS_ID FROM OBS o WHERE o.OBS_ID = 'O1'")).rows).toEqual({ OBS: 600 });
  }, 60_000);

  it("the latest one of each group reads the groups only", async () => {
    const latest = "SELECT o.*, ROW_NUMBER() OVER (PARTITION BY MEMBER_ID ORDER BY AT DESC) AS rn FROM (SELECT * FROM OBS) o";
    expect(await rows(`SELECT * FROM (${latest}) WHERE rn = 1 AND MEMBER_ID = 'M7'`)).toEqual({ OBS: 15 });
    // 組にしない列の条件は送らない（最新の 1 件が変わる）
    expect(await rows(`SELECT * FROM (${latest}) WHERE rn = 1 AND KIND = '船舶'`)).toEqual({ OBS: 600 });
    expect((await read(`SELECT * FROM (${latest}) WHERE rn = 1 AND KIND = '船舶'`)).text).toContain("窓関数（OVER）のある WITH・副問い合わせの外の条件（PARTITION BY の列の条件か、中の WHERE に書くと送信可能）");
    expect(await rows("SELECT * FROM (SELECT OBS_ID, MEMBER_ID, COUNT(*) OVER w AS n, SUM(1) OVER (w ORDER BY AT) AS m FROM OBS WINDOW w AS (PARTITION BY MEMBER_ID)) WHERE MEMBER_ID = 'M7'")).toEqual({ OBS: 15 });
    expect(await rows("SELECT o.* FROM OBS o JOIN (SELECT MEMBER_ID, MAX(AT) AS m FROM OBS GROUP BY MEMBER_ID) x ON x.MEMBER_ID = o.MEMBER_ID AND x.m = o.AT WHERE o.MEMBER_ID = 'M7'")).toEqual({ OBS: 15 });
    expect(await rows("SELECT * FROM OBS o WHERE o.MEMBER_ID = 'M7' AND o.AT = (SELECT MAX(AT) FROM OBS p WHERE p.MEMBER_ID = o.MEMBER_ID)")).toEqual({ OBS: 15 });
  }, 60_000);

  it("the answer of a subquery that stands alone is worked out first", async () => {
    // 選ばれた 2 枚・1 枚だけを
    let r = await read("SELECT * FROM OBS WHERE IMAGE_ID IN (SELECT IMG_ID FROM IMG WHERE SAT = 'SAR1' ORDER BY ACQ DESC LIMIT 2)");
    expect([r.answer, r.rows]).toEqual([6, { IMG: 50, OBS: 6 }]);
    expect(r.where).toEqual(["(SAT = 'SAR1')", "IMAGE_ID IN ('I198', 'I194')"]);
    expect(r.text).toContain("結合キー: 先に求める 副問い合わせ SELECT IMG_ID FROM IMG WHERE SAT = 'SAR1' ORDER BY ACQ DESC LIMIT 2 の結果の値で IMAGE_ID を絞り込み");
    r = await read("SELECT * FROM OBS WHERE IMAGE_ID = (SELECT IMG_ID FROM IMG WHERE SAT = 'SAR1' ORDER BY ACQ DESC LIMIT 1)");
    expect([r.answer, r.where]).toEqual([3, ["(SAT = 'SAR1')", "(IMAGE_ID = 'I198')"]]);
    expect(r.text).toContain("先に結果を求めて送る条件: IMAGE_ID = (SELECT IMG_ID FROM IMG WHERE SAT = 'SAR1' ORDER BY ACQ DESC LIMIT 1)（副問い合わせの表の読み込み後に、その値で絞り込み）");
    r = await read("SELECT * FROM OBS WHERE AT >= (SELECT MAX(ACQ) FROM IMG WHERE SAT = 'SAR1')");
    expect([r.answer, r.where[1]]).toEqual([6, "(AT >= TIMESTAMP '2026-10-24 00:00:00')"]);
    // UNION・まとめた後の件数・結合した相手の条件で選んだ画像
    expect(await rows("SELECT * FROM OBS WHERE IMAGE_ID IN (SELECT IMG_ID FROM IMG WHERE ACQ >= '2026-10-25' UNION SELECT IMAGE_ID FROM AI WHERE SCORE > 0.98)")).toEqual({ AI: 8, IMG: 2, OBS: 25 });
    expect(await rows("SELECT * FROM OBS JOIN (SELECT IMAGE_ID AS G FROM AI WHERE SCORE > 0.9 GROUP BY IMAGE_ID HAVING COUNT(*) >= 4) x ON x.G = IMAGE_ID")).toEqual({ AI: 72, OBS: 46 });
    expect(await rows("WITH x AS (SELECT i.IMG_ID, a.SCORE FROM IMG i JOIN AI a ON a.IMAGE_ID = i.IMG_ID WHERE i.SAT = 'SAR1' AND a.SCORE > 0.98) SELECT o.* FROM OBS o JOIN x ON x.IMG_ID = o.IMAGE_ID")).toEqual({ AI: 8, IMG: 2, OBS: 6 });
    // OR の中でも
    r = await read("SELECT * FROM OBS WHERE OBS_ID = 'O1' OR IMAGE_ID IN (SELECT IMG_ID FROM IMG WHERE ACQ >= '2026-10-25')");
    expect([r.answer, r.rows]).toEqual([6, { IMG: 2, OBS: 6 }]);
    // 外の列を使う・聞くたびに変わる・並びで変わりうる副問い合わせは、先に求めない
    for (const sql of ["SELECT * FROM OBS o WHERE AT > (SELECT MAX(ACQ) FROM IMG WHERE IMG_ID = o.IMAGE_ID)", "SELECT * FROM OBS WHERE IMAGE_ID = (SELECT IMG_ID FROM IMG ORDER BY RANDOM() LIMIT 1)",
      "SELECT * FROM OBS WHERE AT > (SELECT MAX(date('now', '-9 years')) FROM IMG)", "SELECT * FROM OBS WHERE IMAGE_ID = (SELECT i.IMG_ID FROM IMG i JOIN AI a ON a.IMAGE_ID = i.IMG_ID ORDER BY i.SAT LIMIT 1)"]) {
      const text = describe(await prepareReads(fake.client(), all.map((x) => [x.table, null]), sql));
      expect(text, sql).toContain("1. ");
      expect(text, sql).not.toMatch(/先に(答えを)?求め/);
      if (!sql.includes("RANDOM")) expect((await read(sql)).rows.OBS, sql).toBeGreaterThan(590);
    }
  }, 60_000);

  it("a condition on one side of a join holds for the column it is joined to", async () => {
    expect(await rows("SELECT * FROM OBS o JOIN IMG i ON i.IMG_ID = o.IMAGE_ID WHERE o.IMAGE_ID IN ('I2', 'I6')")).toEqual({ IMG: 2, OBS: 6 });
    expect(await rows("SELECT * FROM (SELECT o.IMAGE_ID, i.SAT, COUNT(*) AS n FROM OBS o JOIN (SELECT * FROM IMG WHERE CLOUD < 50) i ON i.IMG_ID = o.IMAGE_ID GROUP BY o.IMAGE_ID, i.SAT) WHERE IMAGE_ID IN ('I2', 'I66')")).toEqual({ IMG: 1, OBS: 5 });
    // 3 段の結合: 使えるキーをすべて合わせて
    expect(await rows("SELECT * FROM (SELECT x.*, s.SYSTEM FROM (SELECT o.*, i.SAT FROM OBS o JOIN IMG i ON i.IMG_ID = o.IMAGE_ID) x JOIN SATS s ON s.SAT_NAME = x.SAT) y WHERE y.SYSTEM = 'SAR' AND y.AT >= '2026-10-01'"))
      .toEqual({ SATS: 2, OBS: 56, IMG: 10 });
    const inner = "SELECT IMAGE_ID FROM AI WHERE MODEL = 'm1' AND IMAGE_ID IN (SELECT IMG_ID FROM IMG WHERE SAT IN (SELECT SAT_NAME FROM SATS WHERE SYSTEM = 'SAR') AND ACQ >= '2026-10-01')";
    expect(await rows(`SELECT * FROM OBS WHERE IMAGE_ID IN (${inner})`)).toEqual({ SATS: 2, IMG: 10, AI: 13, OBS: 29 });
  }, 60_000);

  it("a table of values, a month, a default for null and not in", async () => {
    const p = "WITH p AS (SELECT :d AS d, 'SAR1' AS s)";
    const values = { d: "2026-10-25" };
    expect(await rows(`${p} SELECT * FROM OBS, p WHERE AT >= p.d`, values)).toEqual({ OBS: 8 });
    expect(await rows(`${p} SELECT * FROM (SELECT * FROM OBS) WHERE AT >= (SELECT d FROM p)`, values)).toEqual({ OBS: 8 });
    expect(await rows(`${p}, q AS (SELECT * FROM IMG JOIN p ON SAT = p.s) SELECT o.* FROM OBS o JOIN q ON q.IMG_ID = o.IMAGE_ID AND o.AT >= q.d`, { d: "2026-10-23" })).toEqual({ OBS: 12, IMG: 50 });
    expect(await rows("SELECT * FROM (SELECT OBS_ID, substr(AT, 1, 7) AS M FROM OBS) WHERE M = '2026-10'")).toEqual({ OBS: 56 });
    expect(await rows("SELECT * FROM (SELECT OBS_ID, COALESCE(KIND, '不明') AS KIND, AT FROM (SELECT * FROM OBS)) WHERE KIND = '船舶' AND AT >= '2026-10-20'")).toEqual({ OBS: 6 });
    // NOT IN の中は、比べる値の行と、NULL の行（あれば、どの行も残らない）
    const not = "SELECT * FROM IMG WHERE ACQ >= '2026-10-01' AND IMG_ID NOT IN (SELECT IMAGE_ID FROM OBS";
    const r = await read(`${not} WHERE KIND = '船舶' AND IMAGE_ID IS NOT NULL)`);
    expect(r.rows).toEqual({ IMG: 18, OBS: 18 });
    expect(r.where.slice(1)).toEqual([expect.stringMatching(/^\(KIND = '船舶'\) AND \(IMAGE_ID IS NOT NULL\) AND IMAGE_ID IN \('I182', /), "(KIND = '船舶') AND (IMAGE_ID IS NOT NULL) AND (IMAGE_ID IS NULL)"]);
    expect((await read(`${not})`)).answer).toBe(0);
  }, 60_000);
});
