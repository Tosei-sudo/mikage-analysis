// ダッシュボードの MIKAGE の部品（第 1 弾の残り）: 地域（共有の関心地域・地名・管理番号リスト）・チーム・人・イベントの条件の
// 木と絞り方、決め方の読み書き、上の欄の言葉。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { setNamedShapes } from "../../src/sql/geo";
import { dayText, msAt, setZone } from "../../src/core/zone";
import { layoutValue, newLayout, parseLayout, selectorSql, type Panel } from "../../src/dash/model";
import { selectorLabel, selectorWhere, selectorWithin } from "../../src/dash/selector";
import { EMPTY_KEY, type TreeNode, treeSelector } from "../../src/dash/trees";
import {
  AREA_HEAD, CATEGORY_HEAD, COUNTRY_HEAD, EVENT_HEAD, EVENT_KIND_HEAD, LIST_HEAD, ME_KEY, OTHER_AREAS, OTHER_TEAMS, PERSON_HEAD, TEAM_HEAD, type AreaBook, type EventBook, type TeamBook,
  areaKey, areaTree, areaWhere, areasOfKeys, eventTree, eventWhere, listWhere, personName, setMe, tally, teamText, teamTree, teamWhere, visibleLists,
} from "../../src/dash/places";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("jst");
});

const flat = (nodes: TreeNode[], depth = 0): string[] => nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.label}${n.level ? `［${n.level}］` : ""} ${n.count}/${n.all}`, ...flat(n.children, depth + 1)]);
const box = (x0: number, y0: number, x1: number, y1: number) => `POLYGON ((${x0} ${y0}, ${x1} ${y0}, ${x1} ${y1}, ${x0} ${y1}, ${x0} ${y0}))`;

// MIKAGE の mock_esri と同じ形: 東京湾 ▸ 横須賀港 ▸ 横須賀本港・長浦港、カテゴリー 港湾 ▸ 軍港
const AREAS: AreaBook = {
  areas: [
    { oid: 1, id: "NA-000001", name: "東京湾", kana: "とうきょうわん", aliases: [], kind: "海域", country: "JP", category: "", parent: "", use: "地名", active: true, shape: box(139.6, 35.0, 140.1, 35.7) },
    { oid: 2, id: "NA-000101", name: "横須賀港", kana: "よこすかこう", aliases: ["ヨコスカ"], kind: "港", country: "JP", category: "PORT", parent: "NA-000001", use: "両方", active: true, shape: box(139.7, 35.26, 139.8, 35.34) },
    { oid: 3, id: "NA-000102", name: "横須賀本港", kana: "よこすかほんこう", aliases: [], kind: "施設", country: "JP", category: "PORT-NAVAL", parent: "NA-000101", use: "両方", active: true, shape: box(139.735, 35.285, 139.765, 35.315) },
    { oid: 4, id: "NA-000103", name: "長浦港", kana: "ながうらこう", aliases: [], kind: "", country: "JP", category: "PORT-NAVAL", parent: "NA-000101", use: "関心地域", active: false, shape: box(139.735, 35.3, 139.75, 35.312) },
    { oid: 5, id: "NA-000200", name: "釜山港", kana: "ぷさんこう", aliases: [], kind: "港", country: "KR", category: "PORT", parent: "", use: "関心地域", active: true, shape: box(129.0, 35.0, 129.1, 35.1) },
  ],
  categories: [
    { id: "PORT", name: "港湾", parent: "", order: 1, active: true }, { id: "PORT-NAVAL", name: "軍港", parent: "PORT", order: 1, active: true },
    { id: "AIRPORT", name: "空港・飛行場", parent: "", order: 2, active: true },
  ],
  countries: [{ code: "JP", name: "日本" }, { code: "KR", name: "韓国" }],
  lists: [
    { id: "L1", name: "横須賀の定点", share: "全員", team: "", owner: "モック", items: ["NA-000101", "NA-000102", "NA-000103"] },
    { id: "L2", name: "東京湾の広域", share: "チーム", team: "第1班", owner: "モック", items: ["NA-000001", "NA-000101"] },
    { id: "L3", name: "自分の確認用", share: "個人", team: "", owner: "root", items: ["NA-000102", "NA-999999"] },
  ],
};

describe("地域", () => {
  it("上位の地域別: 国 ▸ 上位の地域 ▸ 地域。件数は下の地域も足し、当たらない値は（地域にない）", () => {
    const counts = [
      { value: "NA-000102", count: 2, all: 3 }, { value: "na-000103", count: 1, all: 1 }, { value: "NA-000001", count: 0, all: 2 },
      { value: "NA-000200", count: 1, all: 1 }, { value: "NA-404", count: 1, all: 1 }, { value: null, count: 0, all: 1 },
    ];
    expect(flat(areaTree(AREAS, counts, { by: "id" }))).toEqual([
      "韓国［国］ 1/1", "  釜山港［港］ 1/1",
      "日本［国］ 3/6", "  東京湾［海域］ 3/6", "    横須賀港［港］ 3/4", "      長浦港［地域］ 1/1", "      横須賀本港［施設］ 2/3",
      "（地域にない） 1/1", "  NA-404 1/1", "（空） 0/1",
    ]);
    // 停止中の地域に印、別名・よみがな・管理番号で探せる
    const t = areaTree(AREAS, counts, { by: "id" });
    const naga = t[1].children[0].children[0].children[0];
    expect([naga.label, naga.badge]).toEqual(["長浦港", "停止中"]);
    expect(t[1].children[0].children[0].words).toContain("よこすか");
  });

  it("国が 1 つなら国の段は出さない・カテゴリー別は カテゴリー ▸ 下のカテゴリー ▸ 地域（上位の地域が出ていればその下）", () => {
    const jp = { ...AREAS, areas: AREAS.areas.filter((a) => a.country === "JP") };
    const counts = [{ value: "NA-000102", count: 2, all: 2 }, { value: "NA-000001", count: 1, all: 1 }];
    expect(flat(areaTree(jp, counts, { by: "id" }))).toEqual(["東京湾［海域］ 3/3", "  横須賀港［港］ 2/2", "    横須賀本港［施設］ 2/2"]);
    expect(flat(areaTree(jp, counts, { by: "id", group: "category", all: true }))).toEqual([
      "港湾［カテゴリー］ 0/0", "  軍港［カテゴリー］ 0/0", "空港・飛行場［カテゴリー］ 0/0",
      "（カテゴリーなし） 3/3", "  東京湾［海域］ 3/3", "    横須賀港［港］ 2/2", "      長浦港［地域］ 0/0", "      横須賀本港［施設］ 2/2",
    ]);
  });

  it("OBJECTID・地名・形で当てる（形は重なる地域すべて、上の地域には 1 回）", () => {
    setNamedShapes("area", new Map(AREAS.areas.map((a) => [areaKey(a), a.shape])));
    const byOid = areaTree(AREAS, [{ value: "3", count: 1, all: 1 }], { by: "oid" });
    expect(flat(byOid)).toEqual(["日本［国］ 1/1", "  東京湾［海域］ 1/1", "    横須賀港［港］ 1/1", "      横須賀本港［施設］ 1/1"]);
    const byName = areaTree(AREAS, [{ value: "釜山港", count: 4, all: 4 }], { by: "name" });
    expect(flat(byName)).toEqual(["韓国［国］ 4/4", "  釜山港［港］ 4/4"]);
    // 横須賀本港と長浦港の重なる点: 両方に 1、横須賀港・東京湾にも 1 回だけ
    const shapes = [{ value: "POINT (139.74 35.305)", count: 1, all: 1 }, { value: "POINT (150 10)", count: 2, all: 2 }];
    expect(flat(areaTree(AREAS, shapes, { by: "shape" }))).toEqual([
      "日本［国］ 1/1", "  東京湾［海域］ 1/1", "    横須賀港［港］ 1/1", "      長浦港［地域］ 1/1", "      横須賀本港［施設］ 1/1",
      "（どの地域にもない） 2/2",
    ]);
  });

  it("管理番号リスト: リストの地域だけ（上位の地域がリストになければ国の下へ）", () => {
    const counts = [{ value: "NA-000102", count: 2, all: 2 }, { value: "NA-000001", count: 1, all: 1 }, { value: "NA-000200", count: 1, all: 1 }];
    expect(flat(areaTree(AREAS, counts, { by: "id", list: "L1" }))).toEqual(["横須賀港［港］ 2/2", "  横須賀本港［施設］ 2/2"]);
    expect(listWhere("AREA", "id", "L1", AREAS)).toBe(`UPPER("AREA") IN ('NA-000101', 'NA-000102', 'NA-000103')`);
    expect(listWhere("AREA", "id", "L9", AREAS)).toBe("0");
  });

  it("見える管理番号リスト: 全員・自分のもの・自分のチーム", () => {
    const teams = [{ name: "第1班", members: ["root", "yamada"] }];
    expect(visibleLists(AREAS.lists, []).map((l) => l.name)).toEqual(["横須賀の定点"]);
    expect(visibleLists(AREAS.lists, ["ROOT"], teams).map((l) => l.name)).toEqual(["横須賀の定点", "東京湾の広域", "自分の確認用"]);
    expect(visibleLists(AREAS.lists, ["sato"], teams).map((l) => l.name)).toEqual(["横須賀の定点"]);
  });

  it("絞る条件: 国・カテゴリー・地域はその下の地域すべて", () => {
    expect(areasOfKeys(AREAS, [CATEGORY_HEAD + "PORT-NAVAL"]).map((a) => a.id).sort()).toEqual(["NA-000102", "NA-000103"]);
    expect(areasOfKeys(AREAS, [COUNTRY_HEAD + "KR"]).map((a) => a.id)).toEqual(["NA-000200"]);
    expect(areaWhere("NAMED_AREA_ID", "id", [AREA_HEAD + "NA-000101"], AREAS)).toBe(`UPPER("NAMED_AREA_ID") IN ('NA-000101', 'NA-000102', 'NA-000103')`);
    expect(areaWhere("NAMED_AREA_OBJECTID", "oid", [AREA_HEAD + "NA-000101", EMPTY_KEY], AREAS))
      .toBe(`(("NAMED_AREA_OBJECTID" IS NULL OR "NAMED_AREA_OBJECTID" = '') OR "NAMED_AREA_OBJECTID" IN (2, 3, 4))`);
    expect(areaWhere("PLACE", "name", [OTHER_AREAS + "NA-404"], AREAS)).toBe(`"PLACE" = 'NA-404'`);
    expect(areaWhere("SHAPE", "shape", [AREA_HEAD + "NA-000102"], AREAS)).toBe(`MIKAGE_IN_SHAPES("SHAPE", 'area:NA-000102')`);
    expect(areaWhere("SHAPE", "shape", [OTHER_AREAS], AREAS)).toBe(`("SHAPE" IS NOT NULL AND "SHAPE" <> '' AND NOT COALESCE(MIKAGE_IN_SHAPES("SHAPE", 'area:*'), 0))`);
  });

  it("位置で絞る SQL（MIKAGE_IN_SHAPES）とリスト（selectorWhere・selectorWithin・上の欄の言葉）", () => {
    setNamedShapes("area", new Map(AREAS.areas.map((a) => [areaKey(a), a.shape])));
    const db = new Database();
    db.add("R", [col("ID", "TEXT"), col("SHAPE", "TEXT"), col("NAMED_AREA_ID", "TEXT")], [
      ["r1", "POINT (139.74 35.305)", "NA-000103"], ["r2", "POINT (139.76 35.29)", "NA-000102"], ["r3", "POINT (139.65 35.5)", "NA-000001"], ["r4", "POINT (150 10)", null],
    ]);
    const ids = (where: string) => db.run(`SELECT ID FROM R WHERE ${where} ORDER BY ID`, {}).rows.map((r) => r[0]);
    const s = treeSelector("area", ["ID", "SHAPE"]);
    expect([s.column, s.by, s.group]).toEqual(["SHAPE", "shape", "parent"]);
    const m = { taxonomy: null, satellites: null, areas: AREAS };
    expect(ids(selectorWhere(s, { list: [AREA_HEAD + "NA-000102"] }, Date.now(), m))).toEqual(["r1", "r2"]);
    expect(ids(selectorWhere(s, { list: [OTHER_AREAS] }, Date.now(), m))).toEqual(["r4"]);
    const byId = treeSelector("area", ["ID", "SHAPE", "NAMED_AREA_ID"]);
    expect([byId.column, byId.by]).toEqual(["NAMED_AREA_ID", "id"]);
    // リストを選ぶと、リストの地域に絞る（パネル自身の件数も）
    const v = { list: [LIST_HEAD + "L1", AREA_HEAD + "NA-000101"] };
    expect(selectorWithin(byId, v, m)).toBe(`UPPER("NAMED_AREA_ID") IN ('NA-000101', 'NA-000102', 'NA-000103')`);
    expect(ids(selectorWhere(byId, v, Date.now(), m))).toEqual(["r1", "r2"]);
    expect(selectorLabel(byId, v, m, "")).toBe("地域 = 横須賀港・リスト 横須賀の定点");
    // リストにない地域を選んでいたら何も当たらない
    expect(ids(selectorWhere(byId, { list: [LIST_HEAD + "L1", AREA_HEAD + "NA-000001"] }, Date.now(), m))).toEqual([]);
    expect(selectorLabel(byId, { list: [LIST_HEAD + "L1"] }, m, "港")).toBe("港 = リスト 横須賀の定点");
    db.close();
  });
});

const TEAMS: TeamBook = {
  teams: [
    { name: "第1班", members: ["root", "yamada"], order: 1, active: true, note: "", parent: "", portal: "" },
    { name: "第1班A", members: ["suzuki", "Yamada"], order: 1, active: true, note: "", parent: "第1班", portal: "" },
    { name: "第2班", members: ["sato"], order: 2, active: true, note: "", parent: "", portal: "" },
    { name: "旧体制", members: [], order: 9, active: false, note: "", parent: "", portal: "" },
  ],
  users: [{ user: "yamada", team: "第1班A", recorder: "山田 太郎" }, { user: "tanaka", team: "第2班", recorder: "" }],
};

describe("チーム・人", () => {
  it("チームの列: チーム ▸ 下のチーム（上のチームは下の分も）、表にないチームは（チームの表にない）", () => {
    const counts = [{ value: "第1班A", count: 2, all: 2 }, { value: "第1班", count: 1, all: 1 }, { value: " 第2班 ", count: 1, all: 3 }, { value: "外部", count: 1, all: 1 }];
    expect(flat(teamTree(TEAMS, counts, { by: "team", all: true }))).toEqual([
      "第1班［チーム］ 3/3", "  第1班A［チーム］ 2/2", "第2班［チーム］ 1/3", "旧体制［チーム］ 0/0", "（チームの表にない） 1/1", "  外部 1/1",
    ]);
    expect(teamTree(TEAMS, [], { by: "team", all: true })[2].badge).toBe("使用停止");
    expect(teamWhere("REQUEST_GROUP", "team", [TEAM_HEAD + "第1班"], TEAMS)).toBe(`LOWER(TRIM("REQUEST_GROUP")) IN ('第1班', '第1班a')`);
  });

  it("人の列: チーム ▸ 人（2 つのチームの人はどちらにも。記録者名も同じ人）、チームの件数は 1 回だけ", () => {
    const counts = [{ value: "山田 太郎", count: 2, all: 2 }, { value: "SUZUKI", count: 1, all: 1 }, { value: "tanaka", count: 1, all: 1 }, { value: "モック", count: 1, all: 1 }];
    expect(flat(teamTree(TEAMS, counts, { by: "person" }))).toEqual([
      "第1班［チーム］ 3/3", "  第1班A［チーム］ 3/3", "    suzuki［人］ 1/1", "    山田 太郎（Yamada）［人］ 2/2", "  山田 太郎（yamada）［人］ 2/2",
      "第2班［チーム］ 1/1", "  tanaka［人］ 1/1", "（どのチームにもいない） 1/1", "  モック［人］ 1/1",
    ]);
    expect(teamWhere("OBSERVER", "person", [PERSON_HEAD + "yamada"], TEAMS)).toBe(`LOWER(TRIM("OBSERVER")) IN ('yamada', '山田 太郎')`);
    expect(teamWhere("OBSERVER", "person", [TEAM_HEAD + "第1班"], TEAMS)).toBe(`LOWER(TRIM("OBSERVER")) IN ('root', 'suzuki', 'yamada', '山田 太郎')`);
    expect(teamWhere("OBSERVER", "person", [OTHER_TEAMS + "モック", EMPTY_KEY], TEAMS)).toBe(`(("OBSERVER" IS NULL OR "OBSERVER" = '') OR LOWER(TRIM("OBSERVER")) = 'モック')`);
    const s = treeSelector("team", ["OBS_ID", "OBSERVER"]);
    expect([s.column, s.by]).toEqual(["OBSERVER", "person"]);
    expect(selectorLabel(s, { list: [PERSON_HEAD + "yamada", TEAM_HEAD + "第2班"] }, { taxonomy: null, satellites: null, teams: TEAMS }, "")).toBe("チーム・人 = 山田 太郎 ほか 1");
  });

  it("自分: 見ている人（CORP\\name・name@corp も同じ人）の記録・自分のチーム（下のチームも）。分からなければ何も当たらない", () => {
    expect([personName("CORP\\Yamada"), personName("yamada@corp.example"), personName(" Sato ")]).toEqual(["yamada", "yamada", "sato"]);
    try {
      setMe("CORP\\Yamada");
      const counts = [{ value: "山田 太郎", count: 2, all: 2 }, { value: "SUZUKI", count: 1, all: 1 }, { value: "corp\\yamada", count: 1, all: 1 }];
      const people = flat(teamTree(TEAMS, counts, { by: "person" }));
      expect(people[0]).toBe("自分（山田 太郎）［人］ 3/3");
      expect(teamWhere("OBSERVER", "person", [ME_KEY], TEAMS)).toBe(
        `((LOWER(TRIM("OBSERVER")) LIKE '%\\yamada' OR LOWER(TRIM("OBSERVER")) LIKE 'yamada@%') OR LOWER(TRIM("OBSERVER")) IN ('yamada', '山田 太郎'))`);
      const teams = flat(teamTree(TEAMS, [{ value: "第1班A", count: 2, all: 2 }, { value: "第2班", count: 1, all: 1 }], { by: "team", all: true }));
      expect(teams[0]).toBe("自分のチーム（第1班・第1班A）［チーム］ 2/2");
      expect(teamWhere("REQUEST_GROUP", "team", [ME_KEY], TEAMS)).toBe(`LOWER(TRIM("REQUEST_GROUP")) IN ('第1班', '第1班a')`);
      expect(teamText(ME_KEY, TEAMS)).toBe("自分");
      setMe("");
      expect(flat(teamTree(TEAMS, counts, { by: "person" }))[0]).not.toMatch(/^自分/);
      expect(teamWhere("OBSERVER", "person", [ME_KEY], TEAMS)).toBe("0");
    } finally {
      setMe("");
    }
  });

  it("tally: 1 つの値が木の何か所に当たっても、上の点には 1 回", () => {
    const leaf = (key: string): TreeNode => ({ key, label: key, level: "", children: [], count: 0, all: 0, words: "" });
    const a = { ...leaf("A"), children: [leaf("x"), leaf("y")] };
    const b = { ...leaf("B"), children: [leaf("x")] };
    tally([a, b], [{ value: "v", count: 1, all: 2 }], () => ["x", "y"]);
    expect([a.all, a.children[0].all, a.children[1].all, b.all, b.children[0].all]).toEqual([2, 2, 2, 2, 2]);
  });
});

const T = (d: number) => msAt(2026, 12, d, 9);
const EVENTS: EventBook = {
  events: [
    { id: "E1", name: "東京湾 船舶事故", kind: "事故", status: "対応中", start: T(10), end: null, note: "", shape: box(139.72, 35.27, 139.78, 35.33) },
    { id: "E2", name: "訓練 12 月", kind: "訓練", status: "終了", start: T(1), end: T(5), note: "", shape: "" },
    { id: "E3", name: "台風 30 号", kind: "風水害", status: "終了", start: T(3), end: T(4), note: "", shape: "" },
  ],
  links: [
    { event: "E1", type: "observation", item: "OBS-1" }, { event: "E1", type: "observation", item: "OBS-2" }, { event: "E1", type: "image", item: "IMG-9" },
    { event: "E2", type: "observation", item: "OBS-2" },
  ],
};

describe("イベント", () => {
  it("紐付けた項目: 種別 ▸ イベント（対応中が先）。1 つの記録が 2 つのイベントにあれば両方", () => {
    const counts = [{ value: "OBS-1", count: 1, all: 1 }, { value: "OBS-2", count: 1, all: 1 }, { value: "OBS-3", count: 1, all: 1 }];
    const t = eventTree(EVENTS, counts, { by: "link", item: "observation", dayOf: dayText });
    expect(flat(t)).toEqual(["事故［種別］ 2/2", "  東京湾 船舶事故［イベント］ 2/2", "訓練［種別］ 1/1", "  訓練 12 月［イベント］ 1/1"]);
    expect(t[0].children[0].badge).toBe("対応中");
    expect(t[0].children[0].hint).toContain("紐付け 画像 1・観測記録 2");
    expect(eventWhere({ link: "OBS_ID", time: "", shape: "" }, "link", "observation", [EVENT_HEAD + "E1"], EVENTS, dayText)).toBe(`TRIM("OBS_ID") IN ('OBS-1', 'OBS-2')`);
    expect(eventWhere({ link: "OBS_ID", time: "", shape: "" }, "link", "image", [EVENT_HEAD + "E2"], EVENTS, dayText)).toBe("0");
  });

  it("期間と範囲: 日が期間の中（終わりがなければ今も）で、範囲のあるイベントは形が重なるもの", () => {
    setNamedShapes("event", new Map(EVENTS.events.filter((e) => e.shape).map((e) => [e.id, e.shape])));
    const counts = [
      { value: null, day: "2026-12-11", shape: "POINT (139.75 35.3)", count: 1, all: 1 }, { value: null, day: "2026-12-11", shape: "POINT (150 10)", count: 2, all: 2 },
      { value: null, day: "2026-12-04", shape: null, count: 3, all: 3 },
    ];
    expect(flat(eventTree(EVENTS, counts, { by: "period", dayOf: dayText }))).toEqual([
      "事故［種別］ 1/1", "  東京湾 船舶事故［イベント］ 1/1", "風水害［種別］ 3/3", "  台風 30 号［イベント］ 3/3", "訓練［種別］ 3/3", "  訓練 12 月［イベント］ 3/3",
    ]);
    const cols = { link: "", time: "IMAGE_TIME", shape: "SHAPE" };
    expect(eventWhere(cols, "period", "observation", [EVENT_KIND_HEAD + "事故"], EVENTS, dayText))
      .toBe(`(substr("IMAGE_TIME", 1, 10) >= '2026-12-10' AND MIKAGE_IN_SHAPES("SHAPE", 'event:E1'))`);
    expect(eventWhere(cols, "period", "observation", [EVENT_HEAD + "E2"], EVENTS, dayText))
      .toBe(`(substr("IMAGE_TIME", 1, 10) >= '2026-12-01' AND substr("IMAGE_TIME", 1, 10) <= '2026-12-05')`);
    expect(eventWhere({ ...cols, link: "OBS_ID" }, "either", "observation", [EVENT_HEAD + "E2"], EVENTS, dayText))
      .toBe(`("OBS_ID" = 'OBS-2' OR (substr("IMAGE_TIME", 1, 10) >= '2026-12-01' AND substr("IMAGE_TIME", 1, 10) <= '2026-12-05'))`.replace(`"OBS_ID" =`, `TRIM("OBS_ID") =`));
  });

  it("決め方の見当・SQL・保存して読み直し", () => {
    const s = treeSelector("event", ["OBJECTID", "OBS_ID", "IMAGE_TIME", "SHAPE"], {}, "IMAGE_TIME");
    expect([s.column, s.by, s.item, s.time, s.shape]).toEqual(["OBS_ID", "link", "observation", "IMAGE_TIME", "SHAPE"]);
    const p = treeSelector("event", ["IMAGE_TIME", "SHAPE"], {}, "IMAGE_TIME");
    expect([p.column, p.by]).toEqual(["IMAGE_TIME", "period"]);
    expect(selectorSql("観測", p)).toBe(`SELECT NULL AS "値", substr("IMAGE_TIME", 1, 10) AS "日", "SHAPE" AS "形", COUNT(*) AS "件数" FROM "観測" GROUP BY 1, 2, 3`);
    expect(selectorSql("観測", { ...s, by: "either" })).toBe(`SELECT "OBS_ID" AS "値", substr("IMAGE_TIME", 1, 10) AS "日", "SHAPE" AS "形", COUNT(*) AS "件数" FROM "観測" GROUP BY 1, 2, 3`);
    const area = { ...treeSelector("area", ["NAMED_AREA_OBJECTID"]), group: "category" };
    const panel = (selector: typeof s): Panel => ({ id: "p", kind: "selector", title: "", x: 0, y: 0, w: 3, h: 6, lang: "sql", text: "", data: "観測", build: null, pick: null, selector, dock: "" } as unknown as Panel);
    const back = parseLayout(layoutValue({ ...newLayout(), panels: [panel(s), panel(area), panel(treeSelector("team", ["REQUEST_GROUP"]))] }));
    const got = back.panels.map((x) => x.selector!);
    expect([got[0].mode, got[0].by, got[0].item, got[0].time, got[0].shape]).toEqual(["event", "link", "observation", "IMAGE_TIME", "SHAPE"]);
    expect([got[1].mode, got[1].by, got[1].group]).toEqual(["area", "oid", "category"]);
    expect([got[2].mode, got[2].by, got[2].multiple]).toEqual(["team", "team", true]);
    expect(selectorLabel(s, { list: [EVENT_HEAD + "E1"] }, { taxonomy: null, satellites: null, events: EVENTS }, "")).toBe("イベント = 東京湾 船舶事故");
  });
});
