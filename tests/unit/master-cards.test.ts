// 基礎情報のカードと条件「組織」（ダッシュボードの部品 A18、2026-12-20）: カードの問いを SQLite で実行し、条件「組織」の木と
// 絞り方（下の組織も）を確かめる。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { MASTER_CARDS, masterCardData, masterCardPanelSql, masterCardSql, masterCardsOf, sketch, wktParts } from "../../src/dash/master-cards";
import { orgSelectWhere, orgText, orgTreeOf } from "../../src/dash/org-select";
import { layoutValue, newLayout, newSelector, parseLayout, selectorSql, type Panel } from "../../src/dash/model";
import { treeSelector, type OrgBook, type TaxonomyMaster, type TreeNode } from "../../src/dash/trees";
import { selectorLabel, selectorWhere } from "../../src/dash/selector";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const box = (x: number, y: number, d = 0.01) => `POLYGON ((${x} ${y}, ${x + d} ${y}, ${x + d} ${y + d}, ${x} ${y + d}, ${x} ${y}))`;
const pt = (x: number, y: number) => `POINT (${x} ${y})`;

/** 表を足し、Resolver の表の一覧にも（列を知っている表）。 */
function world() {
  const db = new Database();
  const infos: TableInfo[] = [];
  const add = (name: string, cols: string[], rows: unknown[][], data = "") => {
    db.add(name, cols.map((c) => col(c, c === "OBJECTID" || c === "PRESENT" || c === "SORT_ORDER" || c === "ACTIVE" || c === "NAMED_AREA_OBJECTID" ? "INTEGER" : "TEXT")), rows as never);
    infos.push({ name, kind: name, roles: {}, columns: cols.map((c) => ({ name: c })) });
    if (data) db.add(data, cols.map((c) => col(c)), rows as never);
  };
  add("TBL_EVENT", ["OBJECTID", "EVENT_ID", "EVENT_NAME", "EVENT_KIND", "STATUS", "START_AT", "END_AT", "NOTE", "SHAPE"], [
    [1, "EV-1", "台風 1 号", "災害", "終了", "2026-11-01 00:00:00", "2026-11-05 00:00:00", null, box(139, 35, 1)],
    [2, "EV-2", "演習", "演習", "対応中", "2026-12-10 00:00:00", null, "沖合", box(140, 34, 0.5)],
  ], "イベント");
  add("TBL_EVENT_LINK", ["EVENT_ID", "ITEM_TYPE", "ITEM_ID", "ITEM_LABEL", "ITEM_TIME"], [
    ["EV-2", "image", "IMG-1", "OX1_001", "2026-12-11 01:00:00"], ["EV-2", "image", "IMG-2", "", "2026-12-12 01:00:00"],
    ["EV-2", "observation", "OBS-1", "貨物船", "2026-12-12 02:00:00"], ["EV-1", "request", "REQ-1", "台風の後", "2026-11-02 00:00:00"],
  ]);
  add("TBL_NAMED_AREA", ["OBJECTID", "NAMED_AREA_ID", "NAME", "KIND", "COUNTRY_CODE", "ACTIVE", "SHAPE"], [
    [10, "NA-1", "横須賀港", "港", "JP", 1, box(139.7, 35.3)], [11, "NA-2", "館山湾", "海域", "JP", 1, box(139.8, 35.0)],
  ], "地名");
  add("TBL_OBSERVATION", ["OBJECTID", "OBS_ID", "IMAGE_TIME", "KIND", "ACTIVITY", "OBJECT_NAME", "OBJECT_ID", "MEMBER_ID", "PRESENT", "BUILDING_ID", "NAMED_AREA_OBJECTID", "DELETED_AT", "SHAPE"], [
    [1, "OBS-1", "2026-12-12 02:00:00", "船舶 > 貨物船", "停泊", "あ丸", "T-1", null, 1, null, 10, null, pt(139.705, 35.305)],
    [2, "OBS-2", "2026-12-15 02:00:00", "船舶 > 艦艇 > 護衛艦", "航行", "かが", "T-2", "M-1", 1, "BLD-1", 10, null, pt(139.706, 35.306)],
    [3, "OBS-3", "2026-12-16 02:00:00", "船舶 > 艦艇 > 護衛艦", "", "かが", "T-2", "M-1", 0, null, 10, null, pt(139.707, 35.307)],
    [4, "OBS-4", "2026-12-17 02:00:00", "船舶 > 艦艇 > 護衛艦", "停泊", "かが", "T-2", "M-1", 1, null, 10, "2026-12-18 00:00:00", pt(139.708, 35.308)],
  ]);
  add("TBL_IMAGING_REQUEST", ["REQ_ID", "NAMED_AREA_ID"], [["REQ-1", "NA-1"], ["REQ-2", "NA-1"], ["REQ-3", "NA-2"]]);
  add("TBL_BUILDING", ["OBJECTID", "BUILDING_ID", "BUILDING_NAME", "BUILDING_STATE", "HEIGHT_M", "SHAPE"], [[1, "BLD-1", "倉庫", "使用中", "12", box(139.705, 35.305, 0.001)]], "建物");
  add("TBL_BUILDING_CHANGE", ["CHANGE_ID", "BUILDING_ID"], [["C-1", "BLD-1"], ["C-2", "BLD-1"]]);
  add("TBL_ORGANIZATION", ["ORG_ID", "ORG_NAME", "PARENT_ID", "ORG_KIND", "SORT_ORDER", "ACTIVE"], [
    ["ORG-A", "第1艦隊", null, "部隊", 1, 1], ["ORG-B", "第1護衛隊", "ORG-A", "部隊", 1, 1], ["ORG-C", "第1整備隊", "ORG-B", "部隊", 2, 1], ["ORG-D", "海運会社", null, "会社", 2, 1],
  ], "組織");
  add("TBL_ORG_LINK", ["LINK_ID", "ORG_ID", "ITEM_TYPE", "ITEM_ID", "ITEM_LABEL"], [
    ["L-1", "ORG-B", "member", "M-1", "かが"], ["L-2", "ORG-C", "thing", "T-1", "あ丸"], ["L-3", "ORG-A", "namedArea", "NA-1", "横須賀港"],
  ]);
  return { db, r: new Resolver(infos) };
}

const book: OrgBook = {
  orgs: [
    { id: "ORG-A", name: "第1艦隊", kana: "だいいちかんたい", aliases: [], parent: "", active: true, order: 1 },
    { id: "ORG-B", name: "第1護衛隊", kana: "", aliases: [], parent: "ORG-A", active: true, order: 1 },
    { id: "ORG-C", name: "第1整備隊", kana: "", aliases: [], parent: "ORG-B", active: true, order: 2 },
    { id: "ORG-D", name: "海運会社", kana: "", aliases: [], parent: "", active: false, order: 2 },
  ],
  links: [
    { org: "ORG-B", type: "member", item: "M-1", start: null, end: null },
    { org: "ORG-C", type: "thing", item: "T-1", start: null, end: null },
    { org: "ORG-D", type: "class", item: "CL-cargo", start: null, end: null },
  ],
};
const tax: TaxonomyMaster = {
  classes: [{ path: ["船舶", "貨物船"], id: "CL-cargo", levels: null, nameLabel: "", order: 1 }],
  members: [{ id: "M-1", path: ["船舶", "艦艇", "護衛艦"], name: "かが", aliases: [], order: 1 }],
};

describe("基礎情報のカード", () => {
  it("イベント: 種別・状態・期間、紐付けた件数（種類ごと）と最近紐付けたもの、範囲。対応中が先", () => {
    const { db, r } = world();
    const m = masterCardData("event", r)!;
    expect(m.data).toMatchObject({ name: "イベントのカード", text: masterCardSql("event", r), key: "EVENT_ID", time: "-" });
    expect(masterCardPanelSql(m.data.name)).toBe('SELECT * FROM "イベントのカード"');
    const a = db.run(m.data.text);
    const { cards } = masterCardsOf(a, m.key);
    expect(cards.map((c) => c.title)).toEqual(["演習", "台風 1 号"]);
    expect(cards[0]).toMatchObject({ key: "EV-2", sub: ["演習", "対応中"], counts: [["画像", 2], ["観測記録", 1]] });
    expect(cards[0].recent.map((x) => x.text)).toEqual(["観測記録 貨物船", "画像 IMG-2", "画像 OX1_001"]);
    expect(cards[0].attrs).toEqual([["開始", "2026-12-10 00:00:00"], ["メモ", "沖合"]]);
    expect(cards[1].counts).toEqual([["撮像依頼", 1]]);
    expect(wktParts(cards[0].shape).rings.length).toBe(1);
    db.close();
  });

  it("地域: 中の観測記録（消したものを除く）・撮像依頼の数と最近の観測記録（点つき）", () => {
    const { db, r } = world();
    const m = masterCardData("area", r)!;
    expect(m.data.text).toContain('FROM TBL_NAMED_AREA a\nWHERE COALESCE(a."ACTIVE", 1) <> 0');
    const { cards } = masterCardsOf(db.run(m.data.text), m.key);
    const yok = cards.find((c) => c.title === "横須賀港")!;
    expect(yok.counts).toEqual([["観測記録", 3], ["撮像依頼", 2]]);
    expect(yok.recent.map((x) => x.text)).toEqual(["船舶 > 艦艇 > 護衛艦（かが）・不在", "船舶 > 艦艇 > 護衛艦・航行（かが）", "船舶 > 貨物船・停泊（あ丸）"]);
    expect(yok.recent[0].p).toBe(pt(139.707, 35.307));
    expect(cards.find((c) => c.title === "館山湾")!.counts).toEqual([["観測記録", 0], ["撮像依頼", 1]]);
    // 小さな地図: 範囲の輪と記録の点
    const s = sketch(yok.shape, yok.recent.map((x) => x.p), 72, 52)!;
    expect(s.paths.length).toBe(1);
    expect(s.dots.length).toBe(3);
    for (const [x, y] of s.dots) expect(x >= 0 && x <= 72 && y >= 0 && y <= 52).toBe(true);
    db.close();
  });

  it("建物: 状態・高さ、観測記録・変更記録の数", () => {
    const { db, r } = world();
    const { cards } = masterCardsOf(db.run(masterCardSql("building", r)), "BUILDING_ID");
    expect(cards[0]).toMatchObject({ title: "倉庫", sub: ["使用中"], counts: [["観測記録", 1], ["変更記録", 2], ["イベント", 0], ["組織", 0]] });
    expect(cards[0].attrs).toEqual([["高さ（m）", "12"]]);
    db.close();
  });

  it("組織: 下の組織の紐付けも数え、持つ個体・対象物の最近の観測記録", () => {
    const { db, r } = world();
    const { cards } = masterCardsOf(db.run(masterCardSql("org", r)), "ORG_ID");
    expect(cards.map((c) => c.title)).toEqual(["第1艦隊", "第1護衛隊", "第1整備隊", "海運会社"]);
    const top = cards[0];
    expect(Object.fromEntries(top.counts)).toEqual({ 個体: 1, 対象物: 1, 地名: 1, 下の組織: 2 });
    expect(top.recent.length).toBe(3);
    expect(cards[1].attrs).toContainEqual(["上位の組織", "第1艦隊"]);
    expect(Object.fromEntries(cards[2].counts)).toEqual({ 対象物: 1 });
    expect(cards[3].counts).toEqual([]);
    db.close();
  });

  it("どの種類も保存の形を通る（パネルの種類・鍵の列）", () => {
    const { r } = world();
    for (const x of MASTER_CARDS) {
      const m = masterCardData(x.id, r)!;
      const p: Panel = {
        id: "c", kind: "masterCard", title: "", x: 0, y: 0, w: 6, h: 7, lang: "sql", text: masterCardPanelSql(m.data.name), chart: null, map: [], number: null,
        body: "", script: "", pick: null, data: m.data.name, link: "filter", build: null, masterCard: { kind: x.id, key: m.key },
      };
      const problems: string[] = [];
      const l = parseLayout(layoutValue({ ...newLayout(), data: [m.data], panels: [p] }), problems);
      expect(problems).toEqual([]);
      expect(l.panels[0].masterCard).toEqual({ kind: x.id, key: m.key });
    }
  });
});

describe("条件「組織」", () => {
  const keys = (nodes: TreeNode[]): unknown[] => nodes.map((n) => (n.children.length ? [n.label, n.count, keys(n.children)] : [n.label, n.count]));

  it("組織の列で: 組織 ▸ 下の組織の木（件数は上へ足す）、選んだ組織と下の組織で絞る", () => {
    const counts = [{ value: "ORG-B", count: 2, all: 2 }, { value: "org-c", count: 1, all: 1 }, { value: "X-9", count: 1, all: 1 }];
    const tree = orgTreeOf(book, tax, counts, { by: "org" });
    expect(keys(tree)).toEqual([["第1艦隊", 3, [["第1護衛隊", 3, [["第1整備隊", 1]]]]], ["（組織台帳にない）", 1, [["X-9", 1]]]]);
    expect(keys(orgTreeOf(book, tax, counts, { by: "org", all: true })).map((x) => (x as unknown[])[0])).toEqual(["第1艦隊", "海運会社", "（組織台帳にない）"]);
    expect(orgTreeOf(book, tax, [], { by: "org", all: true })[1].badge).toBe("使用停止");
    expect(orgSelectWhere("ORG_ID", "org", ["組織:ORG-B"], book, tax)).toBe(`LOWER(TRIM("ORG_ID")) IN ('org-b', 'org-c')`);
    expect(orgSelectWhere("ORG_ID", "org", ["組織:ORG-C", "他:X-9"], book, tax)).toBe(`LOWER(TRIM("ORG_ID")) IN ('org-c', 'x-9')`);
    expect(orgSelectWhere("ORG_ID", "org", ["組織:ORG-B"], null, tax)).toBe("");
    expect(orgText("組織:ORG-A", book)).toBe("第1艦隊 以下");
    expect(orgText("組織:ORG-C", book)).toBe("第1整備隊");
  });

  it("組織の持つもので: 個体・対象物・分類（下の組織も）。観測記録を絞る", () => {
    const { db } = world();
    const cols = { member: "MEMBER_ID", thing: "OBJECT_ID", record: "OBS_ID", time: "" };
    const ids = (where: string) => db.run(`SELECT OBS_ID FROM TBL_OBSERVATION WHERE ${where} ORDER BY 1`).rows.map((x) => x[0]);
    expect(ids(orgSelectWhere("KIND", "holding", ["組織:ORG-A"], book, tax, cols))).toEqual(["OBS-1", "OBS-2", "OBS-3", "OBS-4"]);
    expect(ids(orgSelectWhere("KIND", "holding", ["組織:ORG-B"], book, tax, cols))).toEqual(["OBS-1", "OBS-2", "OBS-3", "OBS-4"]);
    expect(ids(orgSelectWhere("KIND", "holding", ["組織:ORG-C"], book, tax, cols))).toEqual(["OBS-1"]);
    // 分類の紐付け（貨物船とその下）
    expect(ids(orgSelectWhere("KIND", "holding", ["組織:ORG-D"], book, tax, cols))).toEqual(["OBS-1"]);
    // 木の件数（分類・個体ごとの件数から）
    const counts = [{ value: "船舶 > 艦艇 > 護衛艦", member: "M-1", count: 3, all: 3 }, { value: "船舶 > 貨物船", member: null, count: 1, all: 1 }];
    expect(keys(orgTreeOf(book, tax, counts, { by: "holding" }))).toEqual([["第1艦隊", 3, [["第1護衛隊", 3, [["第1整備隊", 0]]]]], ["海運会社", 1]]);
    db.close();
  });

  it("組織の持つもので: 下の分類がほかの組織に紐付いていれば、その分類の件数は上の分類の組織に数えない（2026-12-25）", () => {
    const own: TaxonomyMaster = { classes: [["船舶", "貨物船"], ["船舶", "貨物船", "コンテナ船"]].map((path, i) => ({ path, id: `K${i}`, levels: null, nameLabel: "", order: i })), members: [] };
    const links = [["ORG-A", "K0"], ["ORG-D", "K1"]].map(([org, item]) => ({ org, type: "class", item, start: null, end: null }));
    const counts = [{ value: "船舶 > 貨物船", member: null, count: 2, all: 2 }, { value: "船舶 > 貨物船 > コンテナ船", member: null, count: 5, all: 5 }];
    const top = (l: typeof links) => orgTreeOf({ orgs: book.orgs, links: l }, own, counts, { by: "holding" }).map((n) => [n.label, n.count]);
    expect(top(links)).toEqual([["第1艦隊", 2], ["海運会社", 5]]);
    // 下の組織に紐付いた分類は、上の組織にも（1 度だけ）数える
    expect(top([...links, { ...links[1], org: "ORG-C" }])).toEqual([["第1艦隊", 7], ["海運会社", 5]]);
  });

  it("条件のパネル: 列の見当（組織の列 → 組織の列で、なければ分類の列で持つもの）、件数の問い・上の欄の言葉・保存の形", () => {
    const a = treeSelector("org", ["LINK_ID", "ORG_ID", "ITEM_TYPE"]);
    expect(a).toMatchObject({ mode: "org", column: "ORG_ID", by: "org" });
    const b = treeSelector("org", ["OBS_ID", "KIND", "MEMBER_ID", "OBJECT_ID"]);
    expect(b).toMatchObject({ mode: "org", column: "KIND", by: "holding", member: "MEMBER_ID" });
    expect(selectorSql("観測", a, [])).toBe(`SELECT "ORG_ID" AS "値", COUNT(*) AS "件数" FROM "観測" GROUP BY 1`);
    expect(selectorSql("観測", b, [])).toBe(`SELECT "KIND" AS "値", "MEMBER_ID" AS "個体", NULL AS "名前", COUNT(*) AS "件数" FROM "観測" GROUP BY 1, 2`);
    const m = { taxonomy: tax, satellites: null, orgs: book, columns: ["OBS_ID", "KIND", "MEMBER_ID", "OBJECT_ID"], time: "" };
    expect(selectorWhere(b, { list: ["組織:ORG-C"] }, Date.now(), m)).toBe(`"OBJECT_ID" = 'T-1'`);
    expect(selectorLabel(b, { list: ["組織:ORG-A"] }, m)).toBe("組織 = 第1艦隊 以下");
    const p: Panel = {
      id: "s", kind: "selector", title: "組織", x: 0, y: 0, w: 3, h: 6, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null,
      data: "観測", link: "filter", build: null, selector: b,
    };
    const l = parseLayout(layoutValue({ ...newLayout(), data: [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBS_ID" }], panels: [p] }), []);
    expect(l.panels[0].selector).toMatchObject({ mode: "org", column: "KIND", by: "holding", member: "MEMBER_ID" });
    expect(newSelector().mode).toBe("list");
  });
});
