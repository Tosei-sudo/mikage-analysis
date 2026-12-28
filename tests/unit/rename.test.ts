// データの名前を変えたとき: 書いた SQL の表・データから作ったパネル・空間の集計・レイヤー・AI 結果の正解・指標が新しい名前になる。
import { describe, expect, it } from "vitest";
import { renameTables } from "../../src/sql/text";
import { metricWith, panelWith, renamesOf } from "../../src/dash/rename";
import { builtPanel, type MapLayer, type Panel } from "../../src/dash/model";

const to = new Map([["画像", "新着"], ["記録", 'A"B']]);
const count = { group: "", time: "", measure: "count", of: "", split: "" } as const;
const base: Panel = {
  id: "p", kind: "table", title: "", x: 0, y: 0, w: 4, h: 4, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "画像", link: "filter", build: null,
} as Panel;

describe("SQL の表の名前を変える", () => {
  it.each([
    ['SELECT * FROM "画像"', 'SELECT * FROM "新着"'],
    ["SELECT 画像.M, x.N FROM 画像 JOIN 記録 x ON x.N = 画像.M", 'SELECT "新着".M, x.N FROM "新着" JOIN "A""B" x ON x.N = "新着".M'],
    ["SELECT * FROM 画像, 記録 WHERE 1", 'SELECT * FROM "新着", "A""B" WHERE 1'],
    ["SELECT * FROM (画像 JOIN 記録)", 'SELECT * FROM ("新着" JOIN "A""B")'],
    ["SELECT * FROM (SELECT N, 画像 FROM 画像) t", 'SELECT * FROM (SELECT N, 画像 FROM "新着") t'],
    // 同じ名前の列・別名・文字列・コメントはそのまま
    ['SELECT COUNT(*) AS "画像", 画像 FROM "画像" GROUP BY 画像 -- 画像', 'SELECT COUNT(*) AS "画像", 画像 FROM "新着" GROUP BY 画像 -- 画像'],
    ["SELECT '画像' FROM 記録 WHERE a IN (画像, 'FROM 画像')", "SELECT '画像' FROM \"A\"\"B\" WHERE a IN (画像, 'FROM 画像')"],
    // 別名・WITH の表は、その SQL の中の名前
    ["SELECT 画像.N FROM 記録 AS 画像", 'SELECT 画像.N FROM "A""B" AS 画像'],
    ["SELECT 画像.N FROM 記録 画像 WHERE 画像.N > 0", 'SELECT 画像.N FROM "A""B" 画像 WHERE 画像.N > 0'],
    ["WITH 画像 AS (SELECT * FROM 記録) SELECT 画像.N FROM 画像", 'WITH 画像 AS (SELECT * FROM "A""B") SELECT 画像.N FROM 画像'],
    ["SELECT N FROM 画像 UNION ALL SELECT N FROM 記録 ORDER BY 1, 画像", 'SELECT N FROM "新着" UNION ALL SELECT N FROM "A""B" ORDER BY 1, 画像'],
    // 引用符が閉じていないもの
    ["SELECT * FROM 画像 WHERE a = 'x", "SELECT * FROM 画像 WHERE a = 'x"],
  ])("%s", (sql, want) => expect(renameTables(sql, to)).toBe(want));

  it("入れ替え（A → B、B → A）も一度に", () => {
    expect(renameTables("SELECT * FROM A JOIN B ON A.x = B.x", new Map([["A", "B"], ["B", "A"]]))).toBe('SELECT * FROM "B" JOIN "A" ON "B".x = "A".x');
  });
});

describe("データの名前を変えたダッシュボード", () => {
  it("書いた SQL のパネルは、ほかのデータの名前も。自分の問い（データなし）と SPARQL はそのまま", () => {
    expect(panelWith({ ...base, data: "別", text: "SELECT * FROM 別 JOIN 画像 USING (N)" }, to)).toMatchObject({ data: "別", text: 'SELECT * FROM 別 JOIN "新着" USING (N)' });
    const own = { ...base, data: "", text: "SELECT * FROM 画像" };
    expect(panelWith(own, to)).toBe(own);
  });

  it("データから作ったパネルは作り直したものと同じ。空間の集計の「数える記録」も", () => {
    const p = builtPanel({ ...base, kind: "chart", build: { ...count, group: "KIND" } });
    expect(panelWith(p, to)).toMatchObject({ data: "新着", text: p.text.replaceAll('"画像"', '"新着"') });
    const near = builtPanel({ ...base, kind: "chart", data: "地域", build: { ...count, group: "NAME", spatial: { records: "画像", at: { kind: "wkt", col: "SHAPE" }, how: "inside", km: 5, shape: "SHAPE" } } });
    expect(near.text).toContain('"画像"');
    const moved = panelWith(near, to);
    expect(moved.build!.spatial!.records).toBe("新着");
    expect(moved.text).toBe(near.text.replaceAll('"画像"', '"新着"'));
  });

  it("地図のレイヤー・AI 結果の正解・指標", () => {
    const layer = { id: "l", title: "", data: "記録", lang: "sql", text: "SELECT * FROM 記録", map: [], link: "filter" } as MapLayer;
    const p = panelWith({ ...base, kind: "map", data: "別", layers: [layer], view: { part: "ai_results", opts: { truth: "画像" } } as never }, to);
    expect(p.layers![0]).toMatchObject({ data: 'A"B', text: 'SELECT * FROM "A""B"' });
    expect(p.view!.opts!.truth).toBe("新着");
    const m = { name: "数", data: "画像", expr: "COUNT(画像.N)", unit: "", digits: null, note: "" };
    expect(metricWith(m, to)).toEqual({ ...m, data: "新着", expr: 'COUNT("新着".N)' });
    expect(renamesOf({ a: "a", b: "", c: "d" })).toEqual(new Map([["c", "d"]]));
  });
});
