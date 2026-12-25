// ダッシュボードの MIKAGE の部品（2026-12-19〜）: 分類のツリー・衛星の条件の木と絞り方、決め方の読み書き、共有のリンクの値。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { msAt, setZone } from "../../src/core/zone";
import { layoutValue, newLayout, parseLayout, selectorSql, type Panel } from "../../src/dash/model";
import { selectorFromText, selectorLabel, selectorText, selectorWhere, selectorWithin } from "../../src/dash/selector";
import {
  EMPTY_KEY, MEMBER_HEAD, ORG_HEAD, OTHER_SATS, type OrgBook, type SatelliteMaster, type TaxonomyMaster, type TreeNode, activeOutages, guessColumn, COLUMN_NAMES,
  foldText, keepsClass, keepsMember, kindOfSat, levelCaptions, nameKey, narrowedAt, orgScope, orgTree, orgWhere, orgsWithClasses, satKindsOf, satelliteTree, satelliteWhere,
  scopeIsEmpty, taxClassOf, taxonomyTree, taxonomyWhere, topKeys, treeSelector,
} from "../../src/dash/trees";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("jst");
});

const TAX: TaxonomyMaster = {
  classes: [
    ["船舶", "大分類,種別,級", "艦名"], ["船舶 > 貨物船"], ["船舶 > 貨物船 > コンテナ船"], ["船舶 > 支援船"], ["船舶 > 支援船 > 〇〇級"],
    ["航空機", "大分類,種別,型式", "機番"], ["航空機 > 輸送機"], ["車両"],
  ].map(([path, levels, nameLabel], i) => taxClassOf({ path, id: `C${i}`, levels, nameLabel, order: i }, i)!),
  members: [
    { id: "m1", path: ["船舶", "支援船", "〇〇級"], name: "△△", aliases: ["AA-101", "Sankaku"], order: 0 },
    { id: "m2", path: ["船舶", "支援船", "〇〇級"], name: "□□", aliases: ["AA-102"], order: 1 },
  ],
};

const flat = (nodes: TreeNode[], depth = 0): string[] => nodes.flatMap((n) => [`${"  ".repeat(depth)}${n.label}${n.level ? `［${n.level}］` : ""} ${n.count}/${n.all}`, ...flat(n.children, depth + 1)]);

describe("分類のツリー", () => {
  const counts = [
    { value: "船舶 > 貨物船", count: 3, all: 5 },
    { value: "船舶 > 支援船 > 〇〇級", member: "m1", count: 2, all: 2 },
    { value: "船舶 > 支援船 > 〇〇級", member: null, count: 1, all: 1 },
    { value: "車両", count: 0, all: 4 },
    { value: "その他 > 不明", count: 1, all: 1 },
    { value: null, count: 1, all: 1 },
  ];

  it("分類体系の並び・段の名前・個体（艦名）・件数は下の分も足す。データにない分類は出さない", () => {
    expect(flat(taxonomyTree(TAX, counts))).toEqual([
      "船舶［大分類］ 6/8",
      "  貨物船［種別］ 3/5",
      "  支援船［種別］ 3/3",
      "    〇〇級［級］ 3/3",
      "      △△［艦名］ 2/2",
      "車両 0/4",
      "その他 1/1",
      "  不明 1/1",
      "（分類なし） 1/1",
    ]);
  });

  it("「データにない分類・個体も出す」で分類体系のすべて（件数 0）", () => {
    const all = flat(taxonomyTree(TAX, counts, { all: true }));
    expect(all).toContain("  貨物船［種別］ 3/5");
    expect(all).toContain("    コンテナ船［級］ 0/0");
    expect(all).toContain("      □□［艦名］ 0/0");
    expect(all).toContain("航空機［大分類］ 0/0");
    expect(all).toContain("  輸送機［種別］ 0/0");
  });

  it("分類体系がなければデータの値から（「 > 」で段に、› ＞ も区切り）", () => {
    expect(flat(taxonomyTree(null, [{ value: "船舶 › 支援船", count: 1, all: 1 }, { value: "船舶＞支援船", count: 2, all: 2 }, { value: "船舶", count: 1, all: 1 }]))).toEqual([
      "船舶 4/4",
      "  支援船 3/3",
    ]);
  });

  it("個体は名前と別名で探せる言葉を持つ", () => {
    const m = taxonomyTree(TAX, counts)[0].children[1].children[0].children[0];
    expect(m.key).toBe(`${MEMBER_HEAD}m1`);
    expect(m.words).toContain(nameKey("Sankaku"));
    expect(m.hint).toBe("別名: AA-101、Sankaku");
  });

  it("上の分類を選んでいれば下の鍵は落とす（個体も）", () => {
    const path = (id: string) => TAX.members.find((m) => m.id === id)?.path ?? null;
    expect(topKeys(["船舶 > 支援船", "船舶 > 支援船 > 〇〇級", `${MEMBER_HEAD}m1`, "車両", EMPTY_KEY], path)).toEqual(["船舶 > 支援船", "車両", EMPTY_KEY]);
    expect(topKeys(["船舶 > 支援船 > 〇〇級", `${MEMBER_HEAD}m1`], path)).toEqual(["船舶 > 支援船 > 〇〇級"]);
    expect(topKeys(["船舶 > 貨物船", `${MEMBER_HEAD}m1`], path)).toEqual(["船舶 > 貨物船", `${MEMBER_HEAD}m1`]);
  });

  it("絞る条件: 分類はその分類と下のすべて、個体は個体の列、（分類なし）は空", () => {
    const db = new Database();
    db.add("D", [col("KIND"), col("MEMBER_ID")], [
      ["船舶", null], ["船舶 > 支援船", null], ["船舶 > 支援船 > 〇〇級", "m1"], ["船舶 > 支援船 > 〇〇級", "m2"], ["船舶 > 支援船X", null], ["船舶 > 貨物船", null], [null, null], ["", null],
    ]);
    const n = (keys: string[]) => db.run(`SELECT COUNT(*) FROM D WHERE ${taxonomyWhere("KIND", "MEMBER_ID", keys)}`).rows[0][0];
    expect(n(["船舶 > 支援船"])).toBe(3);
    expect(n(["船舶"])).toBe(6);
    expect(n([`${MEMBER_HEAD}m1`])).toBe(1);
    expect(n([`${MEMBER_HEAD}m1`, "船舶 > 貨物船"])).toBe(2);
    expect(n([EMPTY_KEY])).toBe(2);
    expect(taxonomyWhere("KIND", "MEMBER_ID", [])).toBe("");
    // 個体の列がなければ個体では絞らない
    expect(taxonomyWhere("KIND", "", [`${MEMBER_HEAD}m1`])).toBe("");
  });
});

const SATS: SatelliteMaster = {
  sats: [
    { name: "OPT-X1", series: "OPT-X", kind: "光学", system: "A" },
    { name: "OPT-X2", series: "OPT-X", kind: "光学", system: "A" },
    { name: "SAR-Y1", series: "SAR-Y", kind: "SAR", system: "B" },
    { name: "SAR-Y2", series: "SAR-Y", kind: "Synthetic Aperture Radar", system: "B" },
    { name: "TIR-1", series: "", kind: "熱赤外", system: "C" },
  ],
  aliases: [{ name: "OPT-X1", alias: "OX1, OPTX-01" }, { name: "OPT-X2", alias: "OX2" }, { name: "SAR-Y1", alias: "SY1" }],
  outages: [
    { satellite: "SY1", system: "", reason: "姿勢制御の不具合", stop: true, start: 1000, expected: Date.UTC(2026, 11, 25), recovered: null },
    { satellite: "", system: "A", reason: "地上局の保守", stop: false, start: 1000, expected: null, recovered: null },
    { satellite: "TIR-1", system: "", reason: "復旧済み", stop: true, start: 1000, expected: null, recovered: 2000 },
  ],
  kinds: satKindsOf(undefined),
};

describe("衛星", () => {
  it("種別: 同じ名前、なければ match（SAR・IR）、なければ光学。設定ファイルの satelliteKinds で変えられる", () => {
    expect(kindOfSat("SAR")).toBe("SAR");
    expect(kindOfSat("Synthetic Aperture Radar")).toBe("SAR");
    expect(kindOfSat("熱赤外")).toBe("IR");
    expect(kindOfSat("")).toBe("光学");
    const kinds = satKindsOf(["光学", { name: "レーダー", match: "SAR|radar" }, "SAR"]);
    expect(kinds.map((k) => k.name)).toEqual(["光学", "レーダー", "SAR"]);
    expect(kindOfSat("SAR", kinds)).toBe("SAR");
    expect(kindOfSat("radar", kinds)).toBe("レーダー");
  });

  it("名前を比べる形（記号・大文字小文字・全角を見ない）", () => {
    expect(nameKey("WorldView-3")).toBe(nameKey("WORLDVIEW 3"));
    expect(nameKey("ＯＰＴ－Ｘ１")).toBe("optx1");
  });

  it("種別 ▸ 衛星シリーズ ▸ 衛星。別名は衛星にまとめ、カタログにない値は別の枝。障害中の印", () => {
    const counts = [
      { value: "OPT-X1", count: 2, all: 2 }, { value: "OX1", count: 1, all: 1 }, { value: "optx-01", count: 1, all: 1 },
      { value: "SY1", count: 3, all: 3 }, { value: "SAR-Y2", count: 0, all: 1 }, { value: "TIR-1", count: 1, all: 1 },
      { value: "謎の衛星", count: 1, all: 1 }, { value: null, count: 1, all: 1 },
    ];
    const tree = satelliteTree(SATS, counts, { now: 5000 });
    expect(flat(tree)).toEqual([
      "光学［種別］ 4/4",
      "  OPT-X［衛星シリーズ］ 4/4",
      "    OPT-X1［衛星］ 4/4",
      "SAR［種別］ 3/4",
      "  SAR-Y［衛星シリーズ］ 3/4",
      "    SAR-Y1［衛星］ 3/3",
      "    SAR-Y2［衛星］ 0/1",
      "IR［種別］ 1/1",
      "  TIR-1［衛星］ 1/1",
      "（衛星カタログにない） 1/1",
      "  謎の衛星［衛星］ 1/1",
      "（衛星名なし） 1/1",
    ]);
    const y1 = tree[1].children[0].children[0];
    // MIKAGE の衛星の一覧と同じ印（発生中・見込み超過は「障害」、予定だけなら「障害予定」）
    expect(y1.badge).toBe("障害");
    expect(y1.hint).toContain("衛星の障害（発生中）: 姿勢制御の不具合、撮像停止、復旧見込み 12/25 09:00");
    expect(y1.hint).toContain("別名: SY1");
    // システムの障害はそのシステムの衛星すべてに
    expect(tree[0].children[0].children[0].badge).toBe("障害");
    expect(tree[0].children[0].children[0].hint).toContain("衛星の障害（発生中）: 地上局の保守");
    // 復旧済みは印なし
    expect(tree[2].children[0].badge).toBeUndefined();
    expect([...activeOutages(SATS, 5000).keys()].sort()).toEqual(["OPT-X1", "OPT-X2", "SAR-Y1"]);
    // 予定・見込み超過
    const later = { ...SATS, outages: [{ satellite: "OPT-X1", system: "", reason: "", stop: true, start: 9000, expected: null, recovered: null }] };
    expect(satelliteTree(later, [{ value: "OPT-X1", count: 1, all: 1 }], { now: 5000 })[0].children[0].children[0]).toMatchObject({ badge: "障害予定" });
    const over = { ...SATS, outages: [{ satellite: "OPT-X1", system: "", reason: "", stop: false, start: 1000, expected: 2000, recovered: null }] };
    expect(satelliteTree(over, [{ value: "OPT-X1", count: 1, all: 1 }], { now: 5000 })[0].children[0].children[0].hint).toMatch(/衛星の障害（見込み超過）: 復旧見込み .* を超過$/);
  });

  it("「データにない衛星も出す」でカタログのすべて", () => {
    const all = flat(satelliteTree(SATS, [], { all: true, now: 5000 }));
    expect(all).toContain("    OPT-X2［衛星］ 0/0");
    expect(all).toContain("    SAR-Y2［衛星］ 0/0");
  });

  it("衛星カタログがなければ値の一覧", () => {
    expect(flat(satelliteTree(null, [{ value: "B", count: 1, all: 1 }, { value: "A", count: 2, all: 2 }]))).toEqual(["A［衛星］ 2/2", "B［衛星］ 1/1"]);
  });

  it("絞る条件: 種別・シリーズ・衛星はその衛星の名前と別名のどれか（綴りの違いも）", () => {
    const db = new Database();
    db.add("D", [col("SATELLITE")], [["OPT-X1"], ["OX1"], ["optx 01"], ["OPT-X2"], ["SY1"], ["SAR-Y2"], ["TIR-1"], ["謎の衛星"], [null]]);
    const n = (keys: string[]) => db.run(`SELECT COUNT(*) FROM D WHERE ${satelliteWhere("SATELLITE", keys, SATS)}`).rows[0][0];
    expect(n(["衛星:OPT-X1"])).toBe(3);
    expect(n(["シリーズ:OPT-X"])).toBe(4);
    expect(n(["種別:SAR"])).toBe(2);
    expect(n(["種別:IR"])).toBe(1);
    expect(n(["衛星:SAR-Y1", "衛星:TIR-1"])).toBe(2);
    expect(n([OTHER_SATS])).toBe(1);
    expect(n(["値:謎の衛星"])).toBe(1);
    expect(n([EMPTY_KEY])).toBe(1);
    // カタログから消えた衛星を選んでいるときは何も当たらない
    expect(n(["衛星:もうない"])).toBe(0);
    expect(satelliteWhere("SATELLITE", [], SATS)).toBe("");
  });
});

describe("決め方・上の欄・共有のリンク", () => {
  const tree = treeSelector("taxonomy", ["OBJECTID", "KIND", "MEMBER_ID", "OBJECT_NAME", "SATELLITE"]);

  it("列の見当（分類・個体・個体の名前・衛星）", () => {
    expect(tree).toMatchObject({ mode: "taxonomy", column: "KIND", member: "MEMBER_ID", memberName: "OBJECT_NAME", look: "tree", multiple: true, param: "" });
    expect(treeSelector("satellite", ["IMG_ID", "SENSOR_NAME"]).column).toBe("SENSOR_NAME");
    expect(treeSelector("taxonomy", ["名前", "種別", "個体ID"])).toMatchObject({ column: "種別", member: "個体ID", memberName: "名前" });
    expect(guessColumn(["kind"], COLUMN_NAMES.taxonomy)).toBe("kind");
    // 見当が付かなければ前の列（データにあれば）
    expect(treeSelector("taxonomy", ["A", "B"], { column: "B" }).column).toBe("B");
  });

  it("候補を読む問い（種別と個体ごとの件数・衛星の値ごとの件数）", () => {
    expect(selectorSql("観測", tree)).toBe(`SELECT "KIND" AS "値", "MEMBER_ID" AS "個体", MAX("OBJECT_NAME") AS "名前", COUNT(*) AS "件数" FROM "観測" GROUP BY 1, 2`);
    expect(selectorSql("観測", treeSelector("satellite", ["SATELLITE"]))).toBe(`SELECT "SATELLITE" AS "値", COUNT(*) AS "件数" FROM "観測" GROUP BY 1`);
  });

  it("構成の JSON に残して読み直す（段ごとのボタン・データにないものも出す・開いたときの値）", () => {
    const l = newLayout();
    const p: Panel = {
      id: "p1", kind: "selector", title: "分類", x: 0, y: 0, w: 3, h: 6, lang: "sql", text: "", chart: null, map: [], number: null, body: "", script: "", pick: null,
      data: "観測", link: "filter", build: null, dock: "side", selector: { ...tree, look: "levels", all: true, multiple: false, initial: { list: ["船舶 > 支援船"] } },
    };
    l.panels = [p];
    l.data = [{ name: "観測", lang: "sql", text: "SELECT * FROM TBL_OBSERVATION", key: "OBJECTID" }];
    const problems: string[] = [];
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))), problems).panels[0].selector!;
    expect(problems).toEqual([]);
    expect(back).toMatchObject({ mode: "taxonomy", column: "KIND", member: "MEMBER_ID", memberName: "OBJECT_NAME", look: "levels", all: true, multiple: false, initial: { list: ["船舶 > 支援船"] } });
    // 木はデータを絞るだけ（:名前 は読み捨てる）
    const odd = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...l, panels: [{ ...p, selector: { ...p.selector!, look: "tree", multiple: false, param: "x" } }] })))).panels[0].selector!;
    expect(odd).toMatchObject({ param: "", multiple: true, look: "tree" });
  });

  it("selectorWhere・上の欄の言葉・共有のリンクの値", () => {
    const m = { taxonomy: TAX, satellites: SATS };
    const v = { list: ["船舶 > 支援船", `${MEMBER_HEAD}m2`, EMPTY_KEY] };
    expect(selectorWhere(tree, v, Date.now(), m)).toContain(`instr("KIND", '船舶 > 支援船 > ') = 1`);
    expect(selectorLabel(tree, v, m, "分類")).toBe("分類 = 支援船 ほか 2");
    expect(selectorLabel(tree, { list: [`${MEMBER_HEAD}m2`] }, m)).toBe("分類 = □□");
    const sat = treeSelector("satellite", ["SATELLITE"]);
    expect(selectorLabel(sat, { list: ["種別:SAR"] }, m, "")).toBe("衛星 = SAR");
    expect(selectorWhere(sat, { list: ["衛星:SAR-Y1"] }, Date.now(), m)).toBe(`NAME_KEY("SATELLITE") IN ('sary1', 'sy1')`);
    const text = selectorText(tree, v);
    expect(text).toBe(`船舶 > 支援船,${MEMBER_HEAD}m2,${EMPTY_KEY}`);
    expect(selectorFromText(tree, text)).toEqual(v);
  });
});

const DAY = (y: number, m: number, d: number) => msAt(y, m, d);
const BOOK: OrgBook = {
  orgs: [
    { id: "ORG-A", name: "サンプル海軍", kana: "さんぷるかいぐん", aliases: [], parent: "", active: true, order: 1 },
    { id: "ORG-A2", name: "第2支援群", kana: "だいにしえんぐん", aliases: ["2SG"], parent: "ORG-A", active: true, order: 2 },
    { id: "ORG-A1", name: "第1支援群", kana: "だいいちしえんぐん", aliases: ["1SG"], parent: "ORG-A", active: true, order: 1 },
    { id: "ORG-B", name: "サンプル空軍", kana: "さんぷるくうぐん", aliases: [], parent: "", active: true, order: 2 },
    { id: "ORG-C", name: "サンプル造船", kana: "さんぷるぞうせん", aliases: [], parent: "", active: true, order: 3 },
  ],
  links: [
    // □□ は第2支援群（12/1 から）、△△ は 11 月だけ第1支援群
    { org: "ORG-A2", type: "member", item: "m2", start: DAY(2026, 12, 1), end: null },
    { org: "ORG-A1", type: "member", item: "m1", start: DAY(2026, 11, 1), end: DAY(2026, 11, 30) },
    // 空軍は輸送機（分類）を使う
    { org: "ORG-B", type: "class", item: "C6", start: null, end: null },
    // 第1支援群の対象物 T9（分類は貨物船）
    { org: "ORG-A1", type: "thing", item: "T9", start: null, end: null },
    // 造船は建物だけ（分類体系のものなし）
    { org: "ORG-C", type: "building", item: "BLD-1", start: null, end: null },
  ],
};

describe("組織で絞る（観測記録ドックの「組織」）", () => {
  it("組織の木（表示順）と、分類体系のもの・対象物に紐付いた組織（とその上）", () => {
    expect(orgTree(BOOK).map((x) => `${"  ".repeat(x.depth)}${x.org.name}`)).toEqual(["サンプル海軍", "  第1支援群", "  第2支援群", "サンプル空軍", "サンプル造船"]);
    const wanted = orgsWithClasses(BOOK, TAX);
    expect([...wanted].sort()).toEqual(["org-a", "org-a1", "org-a2", "org-b"]);
    expect(orgTree(BOOK, (o) => wanted.has(o.id.toLowerCase())).map((x) => x.org.id)).toEqual(["ORG-A", "ORG-A1", "ORG-A2", "ORG-B"]);
  });

  it("持つもの: 組織とその下の組織の個体・分類・対象物。紐付いた分類はその下すべて", () => {
    const navy = orgScope(BOOK, "org-a", TAX)!;
    expect([...navy.members.keys()].sort()).toEqual(["m1", "m2"]);
    expect([...navy.things.keys()]).toEqual(["T9"]);
    expect(keepsClass(navy, ["船舶"])).toBe(true);
    expect(keepsClass(navy, ["船舶", "支援船", "〇〇級"])).toBe(true);
    expect(keepsClass(navy, ["船舶", "貨物船"])).toBe(false);
    expect(keepsClass(navy, ["航空機"])).toBe(false);
    const air = orgScope(BOOK, "ORG-B", TAX)!;
    expect(keepsClass(air, ["航空機"])).toBe(true);
    expect(keepsClass(air, ["航空機", "輸送機"])).toBe(true);
    expect(keepsMember(air, "m1", ["船舶", "支援船", "〇〇級"])).toBe(false);
    expect(scopeIsEmpty(orgScope(BOOK, "ORG-C", TAX)!)).toBe(true);
    expect(orgScope(BOOK, "ない", TAX)).toBeNull();
  });

  it("木: その組織のもの（データになくても）と、組織で絞ったあとの件数があるものだけ", () => {
    // 件数は組織で絞ったあと（パネル自身も組織で絞る）
    const counts = (org: string) => [
      { value: "船舶 > 貨物船", count: org === "ORG-A" ? 1 : 0, all: 5 }, // 対象物 T9 の記録
      { value: "船舶 > 支援船 > 〇〇級", member: "m1", count: 0, all: 2 },
      { value: "航空機 > 輸送機", count: 0, all: 3 },
    ];
    expect(flat(taxonomyTree(TAX, counts("ORG-A2"), { scope: orgScope(BOOK, "ORG-A2", TAX) }))).toEqual([
      "船舶［大分類］ 0/7",
      "  支援船［種別］ 0/2",
      "    〇〇級［級］ 0/2",
      "      □□［艦名］ 0/0",
    ]);
    expect(flat(taxonomyTree(TAX, counts("ORG-A"), { scope: orgScope(BOOK, "ORG-A", TAX) }))).toEqual([
      "船舶［大分類］ 1/7",
      "  貨物船［種別］ 1/5",
      "  支援船［種別］ 0/2",
      "    〇〇級［級］ 0/2",
      "      △△［艦名］ 0/2",
      "      □□［艦名］ 0/0",
    ]);
  });

  it("データの条件: 紐付けの期間の中の記録（日時の列があれば）。分類を選べば両方", () => {
    const db = new Database();
    db.add("D", [col("KIND"), col("MEMBER_ID"), col("OBJECT_ID"), col("OBS_ID"), col("IMAGE_TIME")], [
      ["船舶 > 支援船 > 〇〇級", "m1", "T1", "R1", "2026-11-15 10:00:00"], // 第1支援群の間
      ["船舶 > 支援船 > 〇〇級", "m1", "T1", "R2", "2026-12-05 10:00:00"], // もう離れた
      ["船舶 > 支援船 > 〇〇級", "m2", "T2", "R3", "2026-11-20 10:00:00"], // 第2支援群の前
      ["船舶 > 支援船 > 〇〇級", "m2", "T2", "R4", "2026-12-02 10:00:00"], // 第2支援群
      ["船舶 > 貨物船", null, "T9", "R5", "2026-10-01 10:00:00"], // 対象物 T9（期間なし）
      ["航空機 > 輸送機", null, "T3", "R6", "2026-10-01 10:00:00"],
      ["航空機 > 輸送機 > 何か", null, "T4", "R7", "2026-10-01 10:00:00"],
    ]);
    const cols = { kind: "KIND", member: "MEMBER_ID", thing: "OBJECT_ID", record: "OBS_ID", time: "IMAGE_TIME" };
    const ids = (where: string) => db.run(`SELECT OBS_ID FROM D WHERE ${where} ORDER BY OBS_ID`).rows.map((r) => r[0]);
    const w = (org: string) => orgWhere(orgScope(BOOK, org, TAX)!, cols, (ms) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10), TAX);
    expect(ids(w("ORG-A"))).toEqual(["R1", "R4", "R5"]);
    expect(ids(w("ORG-A2"))).toEqual(["R4"]);
    expect(ids(w("ORG-B"))).toEqual(["R6", "R7"]);
    expect(w("ORG-C")).toBe("0");
    // 日時の列がなければ期間を見ない
    expect(ids(orgWhere(orgScope(BOOK, "ORG-A1", TAX)!, { ...cols, time: "" }, () => "", TAX))).toEqual(["R1", "R2", "R5"]);
    // 条件のパネルの値として（組織と分類の両方）
    const s = { ...treeSelector("taxonomy", ["KIND", "MEMBER_ID", "OBJECT_ID", "OBS_ID"]) };
    const m = { taxonomy: TAX, satellites: null, orgs: BOOK, columns: ["KIND", "MEMBER_ID", "OBJECT_ID", "OBS_ID", "IMAGE_TIME"], time: "IMAGE_TIME" };
    const v = { list: [`${ORG_HEAD}ORG-A`, "船舶 > 支援船"] };
    expect(ids(selectorWhere(s, v, 0, m))).toEqual(["R1", "R4"]);
    expect(ids(selectorWithin(s, v, m))).toEqual(["R1", "R4", "R5"]);
    expect(selectorLabel(s, v, m, "分類")).toBe("分類 = 支援船・組織 サンプル海軍");
    expect(selectorLabel(s, { list: [`${ORG_HEAD}ORG-A2`] }, m, "")).toBe("分類 = 組織 第2支援群");
    // 組織台帳を読む前は組織で絞らない（読めたら作り直す）
    expect(selectorWhere(s, v, 0, { ...m, orgs: null })).not.toContain("IMAGE_TIME");
    expect(selectorText(s, v)).toBe(`${ORG_HEAD}ORG-A,船舶 > 支援船`);
  });

  it("紐付いた分類の下で、ほかの組織に紐付いた分類は除く（いちばん近い分類の紐付けが先。観測記録ドックと同じ、2026-12-25）", () => {
    // 支援船は海軍、その下の 〇〇級 は造船
    const book: OrgBook = { orgs: BOOK.orgs, links: [
      { org: "ORG-A", type: "class", item: "C3", start: null, end: null },
      { org: "ORG-C", type: "class", item: "C4", start: DAY(2026, 12, 1), end: null },
    ] };
    const kyu = ["船舶", "支援船", "〇〇級"];
    const navy = orgScope(book, "ORG-A", TAX)!;
    const yard = orgScope(book, "ORG-C", TAX)!;
    expect([keepsClass(navy, kyu.slice(0, 2)), keepsClass(navy, [...kyu.slice(0, 2), "△△級"]), keepsClass(navy, kyu)]).toEqual([true, true, false]);
    expect([keepsClass(yard, kyu.slice(0, 2)), keepsClass(yard, kyu)]).toEqual([true, true]);
    // 自分の紐付けのない個体も、その分類の組織のもの
    expect([keepsMember(navy, "m1", kyu), keepsMember(yard, "m1", kyu)]).toEqual([false, true]);
    // 木: 〇〇級 は、この組織の件数があるときだけ
    expect(flat(taxonomyTree(TAX, [], { scope: navy }))).toEqual(["船舶［大分類］ 0/0", "  支援船［種別］ 0/0"]);
    // 両方に、または下の組織に紐付いていれば出す
    for (const org of ["ORG-A", "ORG-A1"]) {
      const both = orgScope({ orgs: book.orgs, links: [...book.links, { org, type: "class", item: "C4", start: null, end: null }] }, "ORG-A", TAX)!;
      expect(keepsClass(both, kyu)).toBe(true);
    }
    // 記録: 造船の紐付けの期間（12/1 から）の 〇〇級 だけ除く。日時のない記録は、期間のある紐付けに当たらない
    const db = new Database();
    db.add("D", [col("KIND"), col("OBS_ID"), col("IMAGE_TIME")], [
      ["船舶 > 支援船", "R1", "2026-12-05 10:00:00"], ["船舶 > 支援船 > 〇〇級", "R2", "2026-11-20 10:00:00"], ["船舶 > 支援船 > 〇〇級", "R3", "2026-12-05 10:00:00"],
      ["船舶 > 支援船 > 〇〇級 > 改", "R4", "2026-12-05 10:00:00"], ["船舶 > 支援船 > 〇〇級", "R5", null], [null, "R6", "2026-12-05 10:00:00"],
    ]);
    const cols = { kind: "KIND", member: "", thing: "", record: "", time: "IMAGE_TIME" };
    const day = (ms: number) => new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
    const ids = (where: string) => db.run(`SELECT OBS_ID FROM D WHERE ${where} ORDER BY OBS_ID`).rows.map((r) => r[0]);
    expect(ids(orgWhere(navy, cols, day, TAX))).toEqual(["R1", "R2", "R5"]);
    expect(ids(orgWhere(yard, cols, day, TAX))).toEqual(["R3", "R4"]);
    db.close();
  });

  it("分類の紐付けの条件は、記録ごとにいちばん近い分類の紐付けを探した答えと同じ（組織・期間をいろいろに）", () => {
    let seed = 11;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
    const paths = ["船", "船 > 艦", "船 > 艦 > あ", "船 > 艦 > い", "船 > 艦 > い > 改", "船 > 貨", "機"].map((x) => x.split(" > "));
    const tax = { classes: paths.map((path, i) => ({ id: `K${i}`, path, levels: [], nameLabel: "", order: i })), members: [] } as unknown as TaxonomyMaster;
    const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const at = (d: number) => Date.UTC(2026, 11, d);
    let hits = 0;
    let apart = 0;
    for (let round = 0; round < 60; round++) {
      const orgs = ["A", "B", "C"].map((id, i) => ({ id, name: id, kana: "", aliases: [], parent: i === 1 && rnd(2) ? "A" : "", active: true, order: i }));
      const links = Array.from({ length: 6 }, () => ({
        org: "ABC"[rnd(3)], type: "class", item: `K${rnd(7)}`, start: rnd(3) ? null : at(5 + rnd(6)), end: rnd(3) ? null : at(11 + rnd(6)),
      }));
      const book: OrgBook = { orgs, links };
      const rows = Array.from({ length: 60 }, (_x, i) => ({ id: `R${String(i).padStart(2, "0")}`, path: paths[rnd(7)], t: at(1 + rnd(20)) }));
      const db = new Database();
      db.add("D", [col("KIND"), col("OBS_ID"), col("IMAGE_TIME")], rows.map((r) => [r.path.join(" > "), r.id, `${day(r.t)} 03:00:00`]));
      for (const o of orgs) {
        const ids = new Set([o.id, ...orgs.filter((x) => x.parent === o.id).map((x) => x.id)]);
        const mine = (r: (typeof rows)[number]) => {
          for (let d = r.path.length; d > 0; d--) {
            const k = `K${paths.findIndex((p) => p.join() === r.path.slice(0, d).join())}`;
            const now = links.filter((x) => x.item === k && (x.start === null || r.t >= x.start) && (x.end === null || r.t <= x.end));
            if (now.length) return now.some((x) => ids.has(x.org));
          }
          return false;
        };
        const scope = orgScope(book, o.id, tax)!;
        apart += scope.apart.size;
        const got = db.run(`SELECT OBS_ID FROM D WHERE ${orgWhere(scope, { kind: "KIND", member: "", thing: "", record: "", time: "IMAGE_TIME" }, day, tax)} ORDER BY 1`).rows.map((r) => r[0]);
        expect(got, `${round} 回目 ${o.id}`).toEqual(rows.filter(mine).map((r) => r.id));
        hits += got.length;
      }
      db.close();
    }
    expect(hits).toBeGreaterThan(500);
    expect(apart).toBeGreaterThan(50);
  });

  it("見出しの幅（分類体系の出しうる見出しすべて）", () => {
    expect(levelCaptions(TAX)).toEqual(expect.arrayContaining(["大分類", "種別", "級", "型式", "艦名", "機番", "個体"]));
  });
});

describe("名前で絞り込む（MIKAGE の一覧と同じ）", () => {
  it("幅・大文字小文字・カタカナとひらがなを見ない。言葉のすべてを含むもの、はじめの言葉で始まるものが先", () => {
    expect(foldText("ＡＡ－１０１ サンカク")).toBe("aa-101 さんかく");
    const words = [["だいいちしえんぐん", "1sg"], ["だいにしえんぐん", "2sg"], ["しえんぐんほんぶ"]];
    expect(narrowedAt(words, "シエン")).toEqual([2, 0, 1]);
    expect(narrowedAt(words, "だい sg")).toEqual([0, 1]);
    expect(narrowedAt(words, "")).toEqual([0, 1, 2]);
  });
});
