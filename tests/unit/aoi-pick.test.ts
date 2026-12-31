// AOI を選ぶ画面の中身（DOM なし）: 名前の引き方（aoi-book）・簡易集計の条件・SQL への入れ方・条件「地域」の「位置」・置き場を AOI で絞る。
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { type OwnPlace, aoiFinder, aoiTree, itemOf, itemOfKey, itemText, keyOfItem } from "../../src/dash/aoi-book";
import { DataStore } from "../../src/dash/data";
import { type SelectorSpec, isAoiSelector, layoutValue, newSelector, newLayout, parseLayout, selectorSql } from "../../src/dash/model";
import type { Area, AreaBook } from "../../src/dash/places";
import { selectorFromText, selectorLabel, selectorText, selectorWhere, selectorZone } from "../../src/dash/selector";
import type { TreeNode } from "../../src/dash/trees";
import { setAoiFinder } from "../../src/sql/aoi";
import { buildSql, builderOf, newBuilder, newFigure, newJoin } from "../../src/sql/builder";
import { setSqlite } from "../../src/sql/engine";
import { addToWhere, aoiCallAt, insertAt, shapeOf } from "../../src/ui/aoi/insert";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const box = (w: number, s: number, e: number, n: number) => `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
const area = (id: string, name: string, more: Partial<Area> = {}): Area => (
  { oid: 1, id, name, kana: "", aliases: [], kind: "港", country: "JP", category: "", parent: "", use: "", active: true, shape: box(139, 35, 140, 36), ...more });
const book: AreaBook = {
  areas: [
    area("NA-1", "東京湾", { shape: box(139, 35, 140, 36), kind: "海域", category: "C1" }),
    area("NA-2", "横須賀港", { parent: "NA-1", aliases: ["Yokosuka", "横須賀"], shape: box(139.6, 35.2, 139.7, 35.3) }),
    area("NA-3", "長浦", { parent: "NA-2", shape: box(139.62, 35.29, 139.65, 35.32) }),
    area("NA-4", "大阪港", { shape: box(135.3, 34.6, 135.5, 34.7) }),
    area("NA-5", "北港", { shape: box(135.3, 34.6, 135.4, 34.7) }),
    area("NA-6", "北港", { shape: box(139.7, 35.5, 139.8, 35.6) }),
    area("NA-7", "岸壁（A, B）"),
    area("NA-8", "形状のない地域", { shape: "" }),
  ],
  categories: [{ id: "C1", name: "重点", parent: "", order: 1, active: true }], countries: [{ code: "JP", name: "日本" }],
  lists: [{ id: "L1", name: "毎日見る港", share: "全員", team: "", owner: "a", items: ["NA-2", "NA-4"] }],
};
const own: OwnPlace[] = [{ id: "11", name: "見張り場所", kind: "point", wkt: "POINT (139.65 35.25)" }, { id: "12", name: "東京湾", kind: "area", wkt: box(1, 1, 2, 2) }, { id: "13", name: "A, B", kind: "area", wkt: box(3, 3, 4, 4) }];
const find = aoiFinder(book, own);
const wkts = (item: string) => { const h = find(item); return typeof h === "string" ? h : h.wkts.length; };

describe("AOI の名前", () => {
  it("名前・管理番号・別名（幅・大文字・かなの違いは見ない）。上位の地域は下の地域も", () => {
    expect(wkts("横須賀港")).toBe(2);
    expect(wkts("na-1")).toBe(3);
    expect(wkts("ＹＯＫＯＳＵＫＡ")).toBe(2);
    expect(wkts("北港")).toBe(2); // 同じ名前はどちらも
    expect(wkts("形状のない地域")).toBe(0);
  });

  it("頭つき: リスト・国・カテゴリー・個人。頭なしは共有が先", () => {
    expect(wkts("リスト:毎日見る港")).toBe(3);
    expect(wkts("国:日本")).toBe(7);
    expect(wkts("国：JP")).toBe(7);
    expect(wkts("カテゴリー:重点")).toBe(3);
    expect(wkts("個人:東京湾")).toBe(1);
    expect(wkts("個人:13")).toBe(1);
    expect(wkts("見張り場所")).toBe(1);
  });

  it("見つからなければ、似た名前か理由", () => {
    expect(find("須賀港")).toBe("似た名前: 横須賀港");
    expect(find("個人:ない場所")).toContain("登録者本人のみ");
    expect(find("リスト:ない")).toBe("表示可能な管理番号リストになし");
    expect(aoiFinder(null, [], { shared: "読み込みに失敗" })("横須賀港")).toBe("読み込みに失敗");
  });

  it("選ぶ木の鍵と並びの行き来。紛らわしい名前は管理番号・ID で", () => {
    const all: TreeNode[] = [];
    const walk = (list: TreeNode[]) => { for (const x of list) { all.push(x); walk(x.children); } };
    const tree = aoiTree(book, own);
    walk(tree);
    expect(tree.map((x) => [x.label, x.caption])).toEqual([["共有の関心地域", true], ["管理番号リスト", true], ["個人の関心地域・地点", true]]);
    const keys = all.filter((x) => !x.caption).map((x) => x.key);
    expect(keys.length).toBe(book.areas.length + 1 + own.length);
    for (const k of keys) {
      const item = itemOfKey(book, own, k);
      expect(keyOfItem(book, own, item), item).toBe(k);
      const hit = find(item);
      expect(typeof hit, item).toBe("object");
    }
    expect(itemOf(book, book.areas[1])).toBe("横須賀港");
    expect(itemOf(book, book.areas[4])).toBe("NA-5");
    expect(itemOf(book, book.areas[6])).toBe("NA-7");
    expect(itemOfKey(book, own, "個人:13")).toBe("個人:13");
    expect(itemOfKey(book, own, "国:JP")).toBe("国:日本");
    expect(all.find((x) => x.key === "地域:NA-8")!.badge).toBe("形なし");
    expect(itemText(book, own, "NA-5")).toEqual({ name: "北港", kind: "共有" });
    expect(itemText(book, own, "個人:13")).toEqual({ name: "A, B", kind: "個人" });
    expect(itemText(book, own, "POINT(1 2)")).toEqual({ name: "描いた点", kind: "地図" });
  });
});

describe("簡易集計の AOI", () => {
  const b = newBuilder({ table: "T", figures: [newFigure()], aoi: { of: "t0", items: ["横須賀港", "個人:見張り場所"], km: "" } });
  it("条件に IN_AOI を足す。書いた条件が OR でも「どちらも」", () => {
    expect(buildSql(b)).toContain("WHERE IN_AOI(t0.SHAPE, '横須賀港, 個人:見張り場所')");
    expect(buildSql({ ...b, aoi: { ...b.aoi!, km: "2.5" }, where: "t0.A = 1" })).toContain("WHERE IN_AOI(t0.SHAPE, '横須賀港, 個人:見張り場所', 2.5)\n  AND t0.A = 1");
    expect(buildSql({ ...b, where: "t0.A = 1 or t0.B = 2" })).toContain("AND (t0.A = 1 or t0.B = 2)");
    expect(buildSql({ ...b, where: "t0.A = 1 -- メモ" })).toContain("AND (t0.A = 1 -- メモ\n)");
    expect(buildSql({ ...b, joins: [newJoin("U", "A", "A")], aoi: { of: "t1", items: ["O'Hare"], km: "" } })).toContain("IN_AOI(t1.SHAPE, 'O''Hare')");
    expect(buildSql({ ...b, aoi: { of: "t0", items: [], km: "2" } })).not.toContain("IN_AOI");
    expect(() => buildSql({ ...b, aoi: { ...b.aoi!, km: "-1" } })).toThrow("0 以上");
    expect(builderOf(JSON.parse(JSON.stringify(b))).aoi).toEqual(b.aoi);
    expect(builderOf({ table: "T" }).aoi).toBeUndefined();
  });
});

describe("書いてある SQL に入れる", () => {
  const add = (sql: string) => addToWhere(sql, "SHAPE", ["A"], "");
  it("WHERE がなければ足し、あれば前に。次の句・文の終わりはそのまま", () => {
    expect(add("SELECT * FROM T")).toBe("SELECT * FROM T\nWHERE IN_AOI(SHAPE, 'A')");
    expect(add("SELECT K, COUNT(*) FROM T\nGROUP BY K;")).toBe("SELECT K, COUNT(*) FROM T\nWHERE IN_AOI(SHAPE, 'A')\nGROUP BY K;");
    expect(add("SELECT * FROM T WHERE X = 1 ORDER BY X")).toBe("SELECT * FROM T WHERE IN_AOI(SHAPE, 'A')\n  AND X = 1\nORDER BY X");
    expect(add("SELECT * FROM T WHERE X = 1 OR Y = ')' LIMIT 3")).toBe("SELECT * FROM T WHERE IN_AOI(SHAPE, 'A')\n  AND (X = 1 OR Y = ')')\nLIMIT 3");
    expect(add("SELECT * FROM (SELECT * FROM U WHERE A = 1 OR B = 2) AS s -- 終わり")).toBe("SELECT * FROM (SELECT * FROM U WHERE A = 1 OR B = 2) AS s\nWHERE IN_AOI(SHAPE, 'A') -- 終わり");
    expect(add("WITH a AS (SELECT 1 AS X) SELECT * FROM a")).toBe("WITH a AS (SELECT 1 AS X) SELECT * FROM a\nWHERE IN_AOI(SHAPE, 'A')");
    expect(add("SELECT 1 FROM T UNION SELECT 2 FROM U")).toBeNull();
    expect(add("SELECT 1")).toBeNull();
  });

  it("書いてある IN_AOI を見つける・カーソルの所に入れる・位置の列", () => {
    const sql = "SELECT * FROM T WHERE IN_AOI(t.\"SHAPE\", 'O''Hare, POLYGON((1 1, 2 1, 2 2, 1 1))', 2.5) = 1";
    expect(aoiCallAt(sql, 0)).toEqual({ start: 22, end: sql.length - 4, shape: 't."SHAPE"', items: ["O'Hare", "POLYGON((1 1, 2 1, 2 2, 1 1))"], km: "2.5" });
    const two = "SELECT IN_AOI(SHAPE, 'A'), IN_AOI(SHAPE, 'B')";
    expect(aoiCallAt(two, 0)).toBeNull();
    expect(aoiCallAt(two, 30)?.items).toEqual(["B"]);
    expect(aoiCallAt("SELECT IN_AOI(SHAPE, :AOI)", 10)).toBeNull();
    expect(aoiCallAt("SELECT IN_AOI(t.LON, t.LAT, 'A')", 0)).toMatchObject({ shape: "t.LON, t.LAT", items: ["A"] });
    expect(insertAt("WHERE AND X = 1", 6, 6, "F()")).toEqual({ sql: "WHERE F() AND X = 1", caret: 10 });
    expect(insertAt("WHERE", 5, 5, "F()").sql).toBe("WHERE F()");
    expect(shapeOf("SELECT * FROM T AS a JOIN U AS b ON a.X = b.X")).toBe("a.SHAPE");
    expect(shapeOf("SELECT * FROM T JOIN U ON T.X = U.X")).toBe("T.SHAPE");
    expect(shapeOf("SELECT * FROM T")).toBe("SHAPE");
  });
});

describe("条件「地域」の「位置」", () => {
  const s: SelectorSpec = { ...newSelector(), mode: "area", by: "aoi", group: "parent", style: "checks", multiple: true };
  const poly = "POLYGON((139 35, 140 35, 140 36, 139 35))";
  it("値 → 範囲・上の欄の言葉・共有のリンク（往復）", () => {
    const v = { list: ["NA-2", poly], lo: "2" };
    expect(isAoiSelector(s)).toBe(true);
    expect(selectorZone(s, v)).toEqual({ list: `NA-2, ${poly}`, km: 2 });
    expect(selectorZone(s, { lo: "2" })).toBeNull();
    expect(selectorZone({ ...s, by: "id" }, v)).toBeNull();
    expect(selectorWhere(s, v)).toBe("");
    expect(selectorSql("データ", s)).toBe("");
    expect(selectorLabel(s, v, { taxonomy: null, satellites: null, areas: book })).toBe("地域 = 横須賀港 ほか 1・周り 2 km");
    expect(selectorFromText(s, selectorText(s, v))).toEqual(v);
    expect(selectorFromText(s, selectorText(s, { list: ["リスト:毎日見る港"] }))).toEqual({ list: ["リスト:毎日見る港"] });
  });

  it("保存と読み込みで残る", () => {
    const l = newLayout();
    l.data = [{ name: "D", lang: "sql", text: "SELECT 1", key: "" }] as never;
    l.panels = [{ id: "p", kind: "selector", title: "", x: 0, y: 0, w: 3, h: 3, lang: "sql", text: "", data: "D", link: "filter", selector: { ...s, initial: { list: ["NA-2"], lo: "1" } } }] as never;
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))));
    expect(back.panels[0].selector).toMatchObject({ mode: "area", by: "aoi", initial: { list: ["NA-2"], lo: "1" } });
  });
});

describe("置き場を AOI で絞る", () => {
  beforeEach(() => setAoiFinder(find));
  afterEach(() => setAoiFinder(null));
  const rows = (store: DataStore, name: string, ...keys: string[]) => store.run(`SELECT ID FROM "${name}" ORDER BY 1`, {}, (n) => keys.map((k) => store.zoneCond(n, k)).filter(Boolean)).rows.map((r) => r[0]);
  it("点・面・地域の列。範囲をいくつも（地図の範囲とも）。外すと戻る", () => {
    const store = new DataStore();
    store.load("点", { columns: ["ID", "LON", "LAT"], rows: [[1, 139.65, 35.25], [2, 139.72, 35.25], [3, 135.4, 34.65], [4, null, null]], cut: false });
    store.load("面", { columns: ["ID", "SHAPE"], rows: [[1, box(139.69, 35.29, 139.9, 35.9)], [2, box(130, 30, 131, 31)], [3, null]], cut: false });
    store.load("名", { columns: ["ID", "NOTE"], rows: [[1, "x"]], cut: false });
    expect(store.setZone("a", { list: "横須賀港", km: 0 })).toBe(true);
    expect([rows(store, "点", "a"), rows(store, "面", "a"), rows(store, "名", "a")]).toEqual([[1], [1], [1]]);
    expect(store.zoneCond("名", "a")).toBe("");
    // 横須賀港の東の端から 1.8 km
    store.setZone("a", { list: "横須賀港", km: 2 });
    expect(rows(store, "点", "a")).toEqual([1, 2]);
    store.setZone("b", { list: "POINT(139.72 35.25)", km: 1 });
    expect(rows(store, "点", "a", "b")).toEqual([2]);
    expect(rows(store, "点", "b")).toEqual([2]);
    store.setAoi([[139.6, 35, 139.7, 36]]);
    expect(store.aoiCond("点")).not.toBe("");
    expect(rows(store, "点", "a", "")).toEqual([1]);
    // 入れ直しても、範囲はそのまま
    store.load("点", { columns: ["ID", "LON", "LAT"], rows: [[9, 139.65, 35.25], [8, 1, 1]], cut: false });
    expect(rows(store, "点", "a")).toEqual([9]);
    store.setZone("a", null);
    expect(rows(store, "点", "a")).toEqual([8, 9]);
    store.close();
  });

  it("見つからない AOI は、黙って全件にも 0 件にもしない", () => {
    const store = new DataStore();
    store.load("点", { columns: ["ID", "LON", "LAT"], rows: [[1, 139.65, 35.25]], cut: false });
    store.setZone("a", { list: "ない港", km: 0 });
    expect(() => store.zoneCond("点", "a")).toThrow("該当する AOI なし: ない港");
    store.setZone("a", { list: "横須賀港", km: 0 });
    expect(rows(store, "点", "a")).toEqual([1]);
    store.close();
  });
});
