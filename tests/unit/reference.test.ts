// SQL リファレンス: 載せた例がこのページの SQLite でそのまま動き、載せた結果と同じになるか。関数に説明の書き忘れがないか。
// 例を足した・直したときは UPDATE_REFERENCE=1 npx vitest run tests/unit/reference.test.ts で結果を書き直し、差分を目で確かめる。
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { aoiFinder } from "../../src/dash/aoi-book";
import { expandMetrics } from "../../src/dash/metrics";
import { bookOf, entryAt, entryOfError, grouped, search } from "../../src/reference/find";
import { SQL } from "../../src/reference/sql";
import { type Example, type Results, CHAPTERS, resultKey } from "../../src/reference/types";
import { setAoiFinder } from "../../src/sql/aoi";
import { type Column, Database, setSqlite } from "../../src/sql/engine";
import { setSatNames } from "../../src/sql/keys";
import { FUNCTIONS, KEYWORDS } from "../../src/ui/sql/words";
import { AREAS, TABLES } from "./reference-sample";

const FILE = join(__dirname, "..", "..", "src", "reference", "sql-results.json");
const book = bookOf(SQL);
let db: Database;

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  db = new Database();
  for (const [name, columns, rows] of TABLES) db.add(name, columns.map(([n, type]): Column => ({ name: n, type })), rows);
  setAoiFinder(aoiFinder({ areas: AREAS, categories: [], countries: [], lists: [] }, []));
  setSatNames(new Map(), new Map([["OPT-X1", "OPT-X"], ["OPT-X2", "OPT-X"], ["SAR-Y1", "SAR-Y"]]));
});

const run = (x: Example) => {
  const metrics = Object.entries(x.metrics ?? {}).map(([name, expr]) => ({ name, expr, data: "", unit: "", digits: null, note: "" }));
  return db.run(metrics.length ? expandMetrics(x.sql, metrics) : x.sql, x.values ?? {});
};
const all = SQL.flatMap((x) => (x.examples ?? []).map((e, i) => [resultKey(x.id, i), x, e] as const));

describe("例", () => {
  it("すべて動き、載せた結果と同じ", () => {
    const now: Results = {};
    for (const [key, , e] of all) {
      let r;
      try { r = run(e); } catch (err) { throw new Error(`${key}: ${(err as Error).message}\n${e.sql}`); }
      if (e.varies) continue;
      expect(r.rows.length, `${key} の行数（欄に収まる数で、空でない）`).toBeGreaterThan(0);
      expect(r.rows.length, key).toBeLessThanOrEqual(12);
      now[key] = { columns: r.columns, rows: r.rows.map((row) => row.map((v) => (typeof v === "bigint" ? Number(v) : v as string | number | null))) };
    }
    if (process.env.UPDATE_REFERENCE || !existsSync(FILE)) writeFileSync(FILE, `{\n${Object.entries(now).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(",\n")}\n}\n`);
    expect(now).toEqual(JSON.parse(readFileSync(FILE, "utf-8")));
  });
});

describe("書き忘れ・つながり", () => {
  it("MIKAGE で足した関数に説明がある（中で使うものを除く）", () => {
    const inside = new Set(["LINK_KEY", "LIST_KEYS", "MIKAGE_IN_SHAPES"]); // ダッシュボードの連動が作る SQL だけで使う
    const src = ["engine.ts", "aoi.ts"].map((f) => readFileSync(join(__dirname, "..", "..", "src", "sql", f), "utf-8")).join("\n");
    const added = new Set([...src.matchAll(/createFunction\(\{ name: "(\w+)"/g)].map((m) => m[1].toUpperCase()));
    const own = db.db.exec({ sql: "SELECT DISTINCT upper(name) FROM pragma_function_list WHERE builtin = 0", rowMode: 0, returnValue: "resultRows" }) as string[];
    for (const f of added) expect(own).toContain(f);
    const lacking = own.filter((f) => !inside.has(f) && !SQLITE_OWN.test(f) && book.byKey.get(f)?.chapter !== "mikage");
    expect(lacking).toEqual([]);
  });

  it("入力の候補の関数・キーワードに説明がある", () => {
    expect(FUNCTIONS.filter((f) => !book.byKey.has(f))).toEqual([]);
    const pairs = [...book.byKey.keys()].flatMap((k) => k.split(" "));
    expect(KEYWORDS.filter((k) => !pairs.includes(k) && !["TRUE", "FALSE", "FIRST", "LAST"].includes(k))).toEqual([]);
  });

  it("説明のある関数は、入力の候補と色分けにもある", () => {
    const known = new Set([...FUNCTIONS, ...KEYWORDS]);
    const names = SQL.filter((x) => x.chapter === "function" || x.chapter === "mikage").flatMap((x) => x.keys ?? []).filter((k) => /^\w+$/.test(k));
    expect(names.filter((k) => !known.has(k) && !NOT_HERE.has(k))).toEqual([]);
  });

  it("id と語に重なりがなく、関連と章が正しい。文末・用語の決まり", () => {
    expect(new Set(SQL.map((x) => x.id)).size).toBe(SQL.length);
    const keys = SQL.flatMap((x) => x.keys ?? []);
    expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
    for (const x of SQL) {
      expect(x.id).toMatch(/^[a-z0-9_]+$/);
      for (const s of x.see ?? []) expect(book.byId.has(s) && s !== x.id, `${x.id} の関連 ${s}`).toBe(true);
      expect(x.short, x.id).not.toMatch(/。$/);
      const text = JSON.stringify(x);
      expect(text, x.id).not.toMatch(/——|できる|できない|できます|いちばん|ようす/);
      for (const b of [...(x.body ?? []), ...(x.notes ?? [])]) expect(b, x.id).toMatch(/[。`」]$/);
    }
    expect(grouped(SQL).map((c) => c.chapter)).toEqual(CHAPTERS.map(([k]) => k));
  });

  it("入れる部分（part）は、例の文に出てくるか、短い式", () => {
    for (const [key, , e] of all) if (e.part) expect(e.part.length, key).toBeLessThanOrEqual(170);
  });
});

/** SQLite の拡張のうち、組み込みの印のないもの（全文検索・R*Tree など）。 */
const SQLITE_OWN = /^(?:FTS|RTREE|SNIPPET|HIGHLIGHT|BM25|MATCH|MATCHINFO|OFFSETS|OPTIMIZE|GEOPOLY|SQLITE|SQLAR|REGEXP|->)/;
/** ほかの製品の言い方で、この項目に案内するもの（関数としては使えない）。 */
const NOT_HERE = new Set(["CHR", "INITCAP", "EXTRACT", "CURRENT_DATE", "CURRENT_TIMESTAMP", "UNBOUNDED"]);

describe("引く", () => {
  const ids = (w: string) => search(book, w).slice(0, 6).map((x) => x.id);
  it("検索: 関数の名前・やりたいこと・ほかの製品の言い方", () => {
    expect(ids("hours_between")[0]).toBe("days_between");
    expect(ids("月ごと")).toContain("howto_month");
    expect(ids("NVL")[0]).toBe("ora_nvl");
    expect(ids("ピボット")[0]).toBe("howto_pivot");
    expect(ids("四捨五入")[0]).toBe("round");
    expect(ids("ｃｏｕｎｔ")[0]).toBe("count");
    expect(ids("重複 探す")[0]).toBe("howto_duplicate");
    expect(ids("")).toEqual([]);
    expect(ids("ぬるぽっぽ")).toEqual([]);
  });

  it("カーソルの所の語（| の所）", () => {
    const at = (s: string) => entryAt(book, s.replace("|", ""), s.indexOf("|"))?.id ?? null;
    expect(at("SELECT CO|UNT(*) FROM T")).toBe("count");
    expect(at("SELECT |COUNT(*) FROM T")).toBe("count");
    expect(at("SELECT COUNT|(*) FROM T")).toBe("count");
    expect(at("SELECT 1 FROM T GR|OUP BY 1")).toBe("group_by");
    expect(at("SELECT 1 FROM T GROUP B|Y 1")).toBe("group_by");
    expect(at("SELECT 1 FROM T ORDER B|Y 1")).toBe("order_by");
    expect(at("SELECT 1 FROM T LEFT JO|IN U")).toBe("left_join");
    expect(at("SELECT 1 FROM T JO|IN U")).toBe("join");
    expect(at("SELECT hours_between(IMAGE_TIME, CRE|ATED_AT) FROM T")).toBe("days_between");
    expect(at("SELECT ROUND(AVG(X), |1) FROM T")).toBe("round");
    expect(at("SELECT STRFTIME('%Y|-%m', X)")).toBe("strftime");
    expect(at("SELECT A |<= B")).toBe("compare");
    expect(entryAt(book, "SELECT A || B", 10)?.id).toBe("concat_op");
    expect(at("SELECT 1 WHERE A = :種|別")).toBe("parameter");
    expect(at("SELECT 指|標(率)")).toBe("board_metric");
    expect(at("SELECT AAA, BB|B")).toBe(null);
    expect(at("|")).toBe(null);
  });

  it("エラーの文: 実際に出る文から、直し方か Oracle の読み替えへ", () => {
    const of = (sql: string) => {
      try { db.run(sql, {}); } catch (e) { return entryOfError(book, (e as Error).message)?.id ?? null; }
      throw new Error(`エラーにならない: ${sql}`);
    };
    expect(of("SELECT NVL(NOTE, '') FROM TBL_OBSERVATION")).toBe("ora_nvl");
    expect(of("SELECT TO_CHAR(IMAGE_TIME, 'YYYY') FROM TBL_OBSERVATION")).toBe("ora_to_char_date");
    expect(of("SELECT SYSDATE")).toBe("ora_sysdate");
    expect(of("SELECT 1 FROM DUAL")).toBe("ora_dual");
    expect(of("SELECT * FROM TBL_OBSERVATION WHERE ROWNUM <= 5")).toBe("ora_rownum");
    expect(of("SELECT * FROM TBL_OBSERVATION WHERE NOTE REGEXP 'a'")).toBe("ora_regexp");
    expect(of("SELECT * FROM GENERATE_SERIES(1, 3)")).toBe("recursive");
    expect(of("SELECT FOO(1)")).toBe("err_function");
    expect(of("SELECT ROUND()")).toBe("round");
    expect(of("SELECT * FROM TBL_NAI")).toBe("err_table");
    expect(of("SELECT * FROM TBL_OBSERVATION WHERE ACTIVITY = 停泊")).toBe("err_column");
    expect(of("SELECT KIND, FROM TBL_OBSERVATION")).toBe("err_syntax");
    expect(of("SELECT * FROM TBL_OBSERVATION WHERE (QUANTITY = 1")).toBe("err_incomplete");
    expect(of("SELECT * FROM TBL_OBSERVATION WHERE KIND = 'a")).toBe("err_token");
    expect(of("SELECT KIND FROM TBL_OBSERVATION WHERE COUNT(*) > 1")).toBe("err_aggregate");
    expect(of("SELECT IMAGE_ID FROM TBL_OBSERVATION, TBL_IMAGE_REVIEW")).toBe("err_ambiguous");
    expect(of("SELECT * FROM TBL_OBSERVATION HAVING COUNT(*) > 1")).toBe("err_having");
    expect(of("SELECT 1 UNION ALL SELECT 1, 2")).toBe("err_union");
    expect(of("SELECT KIND FROM TBL_OBSERVATION ORDER BY 9")).toBe("err_order");
    expect(of("SELECT KIND FROM TBL_OBSERVATION WHERE QUANTITY = (SELECT 1, 2)")).toBe("err_subselect");
    expect(of("SELECT JSON_EXTRACT('a', '$.b')")).toBe("err_json");
    expect(of("SELECT :値")).toBe("err_value");
    expect(of("SELECT 1; SELECT 2")).toBe("err_one");
    expect(of("DELETE FROM TBL_OBSERVATION")).toBe("err_readonly");
    expect(of("SELECT IN_AOI(SHAPE, 'ない港') FROM TBL_OBSERVATION")).toBe("in_aoi");
    expect(entryOfError(book, "TBL_X: 件数が上限（100,000 件）を超えたため取得を中止。条件で絞るか、古い行を整理")?.id).toBe("err_limit");
    expect(entryOfError(book, "通信に失敗")).toBe(null);
  });
});
