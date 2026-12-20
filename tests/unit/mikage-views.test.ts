// MIKAGE の見せ方の部品: 衛星の状況（障害情報の読み方・状態・直近の画像の数）と、画像のカード（カードの鍵・カタログの名前・MIKAGE に渡す形）。
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { beforeAll, describe, expect, it } from "vitest";
import { Database, setSqlite, type Column, type ColumnType } from "../../src/sql/engine";
import { setZone, valueText } from "../../src/core/zone";
import { MIKAGE_VIEWS, PANEL_KINDS, parseLayout } from "../../src/dash/model";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { impactSql, satStatusData, satStatusPanel, shotsOf, shotsSql, tally, whenText } from "../../src/dash/satstatus";
import { CARD_LIMIT, cardColumns, cardRows, catalogLabel, catalogOfText, imageCardsPanel, imageData, type CatalogTable } from "../../src/dash/image-cards";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("utc");
});

const cols = (spec: [string, ColumnType?][]): Column[] => spec.map(([name, type]) => ({ name, type: type ?? "TEXT" }));
const OLD = "2020-01-01 00:00:00";
const LATER = "2099-01-01 00:00:00";

function db(): Database {
  const d = new Database();
  d.add("TBL_SATELLITE", cols([["SAT_NAME"], ["NORAD_ID"], ["SERIES"], ["SENSOR_TYPE"], ["SAT_SYSTEM"]]), [
    ["OPT-1", "40001", "WV", "光学", "SYS-O"],
    ["OPT-2", "40002", "OPT", "光学", "SYS-O"],
    ["SAR-1", "40003", "SARX", "SAR", "SYS-S"],
    ["SAR-2", "40004", "SARX", "SAR", "SYS-A"],
    ["IR-1", "40005", "IRS", "赤外", "SYS-I"],
    ["OPT-3", "40006", "OPT3", "光学", "SYS-O"],
  ]);
  d.add("TBL_SATELLITE_ALIAS", cols([["SAT_NAME"], ["ALIAS"]]), [["OPT-1", "WV-0、WV-1"]]);
  d.add("TBL_SATELLITE_OUTAGE", cols([
    ["SAT_NAME"], ["SYSTEM_NAME"], ["SENSOR"], ["SENSOR_MODE"], ["OUTAGE_REASON"], ["START_TIME"], ["EXPECTED_END"], ["RECOVERED_AT"],
    ["STOP_IMAGING", "INTEGER"], ["NO_ASC_RIGHT", "INTEGER"], ["NO_ASC_LEFT", "INTEGER"], ["NO_DESC_RIGHT", "INTEGER"], ["NO_DESC_LEFT", "INTEGER"],
    ["LIMIT_OFF_NADIR", "REAL"], ["LIMIT_PER_DAY", "INTEGER"], ["NO_NIGHT", "INTEGER"], ["LIMIT_ORDERS_PER_DAY", "INTEGER"], ["OTHER_IMPACT"],
  ]), [
    // 別名（全角）で: 撮像停止、復旧見込みはこれから
    ["ｗｖ－１", null, null, null, "姿勢制御の不具合", OLD, LATER, null, 1, 0, 0, 0, 0, null, null, 0, null, null],
    // 方向・角度の制限、復旧見込みを過ぎた（見込み超過）
    ["SAR-1", null, null, null, "電源", OLD, "2020-06-01 00:00:00", null, 0, 0, 1, 0, 1, 20, null, 1, null, "画質低下"],
    // これからの撮像停止（障害予定）
    ["40005", null, null, null, "保守", LATER, null, null, 1, 0, 0, 0, 0, null, null, 0, null, null],
    // システムの受付停止（そのシステムの衛星すべて）
    [null, "sys-a", null, null, "システム更新", OLD, null, null, 1, 0, 0, 0, 0, null, null, 0, 3, null],
    // シリーズの 1 つのセンサーだけ撮像停止（制限あり、復旧見込みは未定）
    ["OPT", null, "パンクロ", null, "", OLD, null, null, 1, 0, 0, 0, 0, null, 2, 0, null, null],
    // 復旧した障害（数えない）
    ["OPT-3", null, null, null, "古い障害", OLD, null, "2020-02-01 00:00:00", 1, 0, 0, 0, 0, null, null, 0, null, null],
  ]);
  return d;
}

// 列を聞いた表（ない列は問いに入れない）。衛星カタログ・対応表は列をまだ聞いていない（あるとみなす）
const OUTAGE_COLUMNS = ["SAT_NAME", "SYSTEM_NAME", "SENSOR", "SENSOR_MODE", "OUTAGE_REASON", "START_TIME", "EXPECTED_END", "RECOVERED_AT", "STOP_IMAGING", "NO_ASC_RIGHT",
  "NO_ASC_LEFT", "NO_DESC_RIGHT", "NO_DESC_LEFT", "LIMIT_OFF_NADIR", "LIMIT_PER_DAY", "NO_NIGHT", "LIMIT_ORDERS_PER_DAY", "OTHER_IMPACT"];
const all: TableInfo[] = [
  { name: "TBL_SATELLITE", kind: "TBL_SATELLITE", roles: {}, columns: [] },
  { name: "TBL_SATELLITE_ALIAS", kind: "TBL_SATELLITE_ALIAS", roles: {}, columns: [] },
  { name: "TBL_SATELLITE_OUTAGE", kind: "TBL_SATELLITE_OUTAGE", roles: {}, columns: OUTAGE_COLUMNS.map((name) => ({ name })) },
];

describe("衛星の状況", () => {
  it("データ: 衛星 × 復旧していない障害（衛星名・別名・NORAD 番号・シリーズ・システムで当てる）", () => {
    const d = satStatusData(new Resolver(all));
    expect(d).toMatchObject({ name: "衛星の状況", key: "衛星", time: "-", reload: 60 });
    const a = db().run(d.text, {});
    expect(a.columns).toEqual(["衛星", "シリーズ", "種別", "システム", "障害", "障害の始め", "復旧見込み", "復旧日時", "撮像停止", "理由", "影響"]);
    const by = (name: string) => a.rows.filter((r) => r[0] === name).map((r) => Object.fromEntries(a.columns.map((c, i) => [c, r[i]])));
    expect(by("OPT-1")).toHaveLength(1);
    expect(by("OPT-1")[0]).toMatchObject({ 種別: "光学", 障害: 1, 撮像停止: 1, 理由: "姿勢制御の不具合", 影響: "撮像停止" });
    expect(by("SAR-1")[0].影響).toBe("使用不可の方向: 昇交左・降交左、オフナディア角 20° まで、夜間は撮像不可、画質低下");
    expect(by("IR-1")[0]).toMatchObject({ 種別: "IR", 障害の始め: LATER, 撮像停止: 1 });
    expect(by("SAR-2")[0]).toMatchObject({ 撮像停止: 1, 影響: "システム sys-a: 受付停止、1 日 3 件まで" });
    expect(by("OPT-2")[0]).toMatchObject({ 撮像停止: 0, 影響: "パンクロ: 撮像停止、1 日 2 回まで" });
    // 復旧した障害は行にしない（障害なしの 1 行）
    expect(by("OPT-3")).toEqual([expect.objectContaining({ 障害: 0, 影響: null })]);
  });

  it("パネル: 撮像停止・制限あり・稼働、理由・影響・復旧見込み（未定・見込み超過）、障害予定", () => {
    const src = db().run(satStatusData(new Resolver(all)).text, {});
    const d = new Database();
    d.add("衛星の状況", cols(src.columns.map((c) => [c, ["障害", "撮像停止"].includes(c) ? "INTEGER" : "TEXT"])), src.rows);
    const p = satStatusPanel("s1", "衛星の状況", [0, 0, 6, 7]);
    expect(p).toMatchObject({ kind: "satStatus", data: "衛星の状況", link: "filter", tick: 60, build: null });
    const a = d.run(p.text, {});
    const row = (name: string) => Object.fromEntries(a.columns.map((c, i) => [c, a.rows.find((r) => r[0] === name)![i]]));
    // 並び: 光学・SAR・IR、シリーズ、衛星
    expect(a.rows.map((r) => r[0])).toEqual(["OPT-2", "OPT-3", "OPT-1", "SAR-1", "SAR-2", "IR-1"]);
    expect(row("OPT-1")).toMatchObject({ 状態: "撮像停止", 理由: "姿勢制御の不具合", 影響: "撮像停止", 復旧見込み: LATER, 見込み超過: 0, 障害予定: null });
    expect(row("SAR-1")).toMatchObject({ 状態: "制限あり", 復旧見込み: "2020-06-01 00:00:00", 見込み超過: 1 });
    expect(row("SAR-2")).toMatchObject({ 状態: "撮像停止", 理由: "システム更新", 復旧見込み: null });
    expect(row("OPT-2")).toMatchObject({ 状態: "制限あり", 理由: null, 復旧見込み: null });
    expect(row("IR-1")).toMatchObject({ 状態: "稼働", 障害予定: LATER, 予定の内容: "保守、撮像停止" });
    expect(row("OPT-3")).toMatchObject({ 状態: "稼働", 理由: null, 影響: null, 障害予定: null });
  });

  it("障害情報の表がない・列が足りないとき", () => {
    const d = satStatusData(new Resolver([all[0]]));
    expect(d.text).not.toContain("TBL_SATELLITE_OUTAGE");
    const a = db().run(d.text, {});
    expect(a.rows.every((r) => r[4] === 0 && r[10] === null)).toBe(true);
    // 列のない影響は言わない（列を聞いた表で、撮像停止の列だけ）
    const only = impactSql((role) => (role === "stop" ? "o.S" : role === "satellite" ? "o.N" : null));
    expect(only).toContain("撮像停止");
    expect(only).not.toContain("オフナディア角");
    expect(impactSql(() => null)).toBe("'影響の指定なし'");
  });

  it("直近の画像の数: 30 日の画像をサーバーで絞って読み、センサーの名前（別名も）で数える", () => {
    const now = Date.parse("2026-12-19T00:00:00Z");
    const r = new Resolver([{ name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", roles: {}, columns: [] }]);
    expect(shotsSql(r, "TBL_IMAGE_CATALOG", now)).toBe(`SELECT "SENSOR" AS "センサー", "IMAGE_ID" AS "画像", "ACQUIRED_AT" AS "撮像日時" FROM TBL_IMAGE_CATALOG WHERE "ACQUIRED_AT" >= '2026-11-19 00:00:00'`);
    const counts = tally([
      ["OPT-1", "a", "2026-12-18 10:00:00"],
      ["ＯＰＴ－１", "a", "2026-12-18 10:00:00"], // 同じ画像（別のカタログ）
      ["WV-1", "b", "2026-12-01 09:00:00"],
      ["OPT-1", "c", "2026-11-01 00:00:00"], // 30 日より前
      ["SAR-1", "d", "2026-12-15 00:00:00"],
      [null, "e", "2026-12-15 00:00:00"],
    ], now);
    expect(shotsOf(["OPT-1", "WV-1", "opt-1"], counts)).toEqual({ recent: 1, month: 2, last: "2026-12-18 10:00:00" });
    expect(shotsOf(["SAR-1"], counts)).toEqual({ recent: 1, month: 1, last: "2026-12-15 00:00:00" });
    expect(shotsOf(["IR-1"], counts)).toEqual({ recent: 0, month: 0, last: null });
    expect(whenText("2026-12-20 18:05:00", now)).toBe("12/20 18:05");
    expect(whenText("2027-01-02 03:04:05", now)).toBe("2027/1/2 03:04");
  });

  it("ダッシュボードに残る（種類 satStatus・imageCards）。「パネルを追加」の一覧には出さない", () => {
    const problems: string[] = [];
    const l = parseLayout({ format: "mikage-dashboard", version: 1, data: [{ name: "D", text: "SELECT 1" }], panels: [
      satStatusPanel("s1", "D", [0, 0, 6, 7]),
      { id: "c1", kind: "imageCards", data: "D", text: "SELECT * FROM D" },
    ] }, problems);
    expect(problems).toEqual([]);
    expect(l.panels.map((p) => [p.kind, p.tick])).toEqual([["satStatus", 60], ["imageCards", undefined]]);
    expect(PANEL_KINDS.filter(([k]) => MIKAGE_VIEWS.has(k)).map(([, label]) => label)).toEqual(["衛星の状況（MIKAGE）", "画像のカード（MIKAGE）", "入力（MIKAGE）", "表示（MIKAGE）", "基礎情報のカード（MIKAGE）"]);
  });
});

describe("画像のカード", () => {
  const tables: CatalogTable[] = [
    { name: "TBL_IMAGE_CATALOG", kind: "TBL_IMAGE_CATALOG", url: "http://h/arcgis/rest/services/Catalog/FeatureServer/0/", roles: {}, at: "imageCatalogs[0].url" },
    { name: "TBL_IMAGE_CATALOG_2", kind: "TBL_IMAGE_CATALOG", url: "http://h/arcgis/rest/services/Catalog/FeatureServer/1", roles: { id: "SCENE_ID" }, at: "imageCatalogs[1].url" },
    { name: "TBL_OBSERVATION", kind: "TBL_OBSERVATION", url: "http://h/o", roles: {} },
  ];

  it("データが読むカタログと、MIKAGE がそのカタログを呼ぶ名前（なければ「カタログ n」）", () => {
    expect(catalogOfText(`SELECT * FROM tbl_image_catalog_2 WHERE 1`, tables)?.name).toBe("TBL_IMAGE_CATALOG_2");
    expect(catalogOfText(`SELECT * FROM TBL_OBSERVATION`, tables)?.name).toBe("TBL_IMAGE_CATALOG");
    expect(catalogOfText("", tables.slice(2))).toBeNull();
    expect(catalogLabel(tables[0], [{ url: "http://h/arcgis/rest/services/Catalog/FeatureServer/0", label: "本番カタログ" }])).toBe("本番カタログ");
    expect(catalogLabel(tables[1], [{ url: tables[1].url, label: "", at: "imageCatalogs[1].url" }])).toBe("カタログ 2");
    expect(cardColumns(tables[1])).toEqual({ id: "SCENE_ID", acquired: "ACQUIRED_AT", sensor: "SENSOR", angle: "OFF_NADIR" });
  });

  it("データとパネル: 画像カタログのすべての列、新しい順に 200 枚まで", () => {
    expect(imageData(tables[0])).toEqual({ name: "画像", lang: "sql", text: "SELECT * FROM TBL_IMAGE_CATALOG", key: "IMAGE_ID", time: "ACQUIRED_AT" });
    const p = imageCardsPanel("c1", "画像", tables[0], [0, 0, 8, 8]);
    expect(p).toMatchObject({ kind: "imageCards", data: "画像", link: "filter", build: null });
    expect(p.text).toBe(`SELECT * FROM "画像" ORDER BY "ACQUIRED_AT" DESC LIMIT ${CARD_LIMIT}`);
  });

  it("答えの行をカードに: 鍵は新着画像と同じ（画像 ID、なければカタログとオブジェクト ID）、MIKAGE に渡す版", () => {
    const columns = ["OBJECTID", "IMAGE_ID", "ACQUIRED_AT", "SENSOR", "OFF_NADIR"];
    const rows = [
      [11, " ABC-1 ", "2026-12-18 01:02:03", "OPT-1", 12.34],
      [12, "abc-1", "2026-12-18 01:02:03", "OPT-1", 12.34], // 同じ画像 ID（全角半角・大文字小文字を問わない）は 1 枚
      [13, null, "2026-12-17 00:00:00", "SAR-1", null],
      [null, "X", "2026-12-16 00:00:00", "SAR-1", null], // オブジェクト ID がない行はカードにしない
    ];
    const cards = cardRows(columns, rows, cardColumns(tables[0]), "本番カタログ", tables[0].url);
    expect(cards.map((c) => [c.row, c.key, c.id, c.angle])).toEqual([
      [0, "id:abc-1", "ABC-1", "12.3°"],
      [2, "oid:http://h/arcgis/rest/services/catalog/featureserver/0#13", "（画像 ID なし: 13）", ""],
    ]);
    expect(cards[0].found).toMatchObject({ key: "id:abc-1", id: "ABC-1", catalogs: "本番カタログ", sensor: "OPT-1", versions: [{ catalog: "本番カタログ", oid: 11 }] });
    expect(cards[0].found.acquired).toBe(Date.parse("2026-12-18T01:02:03Z"));
    expect(cards[0].found.stamp).toMatch(/^[0-9a-z]+-[0-9a-z]+$/);
    // 「カタログ」の列があれば、その名前（複数のカタログをまとめたデータ）
    const many = cardRows([...columns, "カタログ"], [[21, "Z", "2026-12-18 00:00:00", "S", null, "別のカタログ"]], cardColumns(tables[0]), "本番カタログ", tables[0].url);
    expect(many[0].found.versions).toEqual([{ catalog: "別のカタログ", oid: 21 }]);
    expect(valueText(Date.parse("2026-12-18T01:02:03Z"))).toBe("2026-12-18 01:02:03");
  });
});
