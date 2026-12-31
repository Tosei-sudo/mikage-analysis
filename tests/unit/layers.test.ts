// 更新の間隔・読み直す間隔・1 つの地図に複数のレイヤー・衛星の位置（部品とテンプレート）（2026-12-19）。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite, type Column } from "../../src/sql/engine";
import { setZone } from "../../src/core/zone";
import {
  LAYER_SEP, MAX_LAYERS, everyText, isLayerId, layerPanel, layerText, layoutValue, newLayout, ofPanel, parseLayout, sameAnswer, withLayers, type Panel,
} from "../../src/dash/model";
import { Resolver, SAT_KIND_COLORS, TEMPLATES, TLE_OLD_DAYS, satelliteData, satelliteMap, type TableInfo } from "../../src/dash/templates";
import { markColor, ruleLooks } from "../../src/dash/rules";
import { drawAs } from "../../src/map/spec";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("utc");
});

const parse = (panels: unknown[], data: unknown[] = []) => {
  const problems: string[] = [];
  const l = parseLayout({ format: "mikage-dashboard", version: 1, panels, data }, problems);
  return { l, problems };
};

describe("更新の間隔・読み直す間隔", () => {
  it("決まった間隔だけ（パネルは 1・2・5・10・30 秒・1 分、データは 5 秒から）", () => {
    const { l } = parse([
      { id: "a", kind: "table", text: "SELECT 1", tick: 1 },
      { id: "b", kind: "table", text: "SELECT 1", tick: 7 },
      { id: "c", kind: "text", body: "x", tick: 5 }, // 文字のパネルは問いがない
      { id: "d", kind: "selector", tick: 5 },
      { id: "e", kind: "map", text: "SELECT 1", tick: 60 },
    ], [{ name: "D", text: "SELECT 1", reload: 5 }, { name: "E", text: "SELECT 1", reload: 1 }, { name: "F", text: "SELECT 1", reload: 600 }]);
    expect(l.panels.map((p) => p.tick)).toEqual([1, undefined, undefined, undefined, 60]);
    expect(l.data.map((d) => d.reload)).toEqual([5, undefined, 600]);
    expect([0, 1, 30, 60, 300].map(everyText)).toEqual(["なし", "1 秒ごと", "30 秒ごと", "1 分ごと", "5 分ごと"]);
  });

  it("同じ答えか（列と値。新しい行の配列でも中身が同じなら同じ）", () => {
    const a = { columns: ["x", "y"], rows: [[1, "a"], [2, null]] };
    expect(sameAnswer(a, { columns: ["x", "y"], rows: [[1, "a"], [2, null]] })).toBe(true);
    expect(sameAnswer(a, { columns: ["x", "z"], rows: [[1, "a"], [2, null]] })).toBe(false);
    expect(sameAnswer(a, { columns: ["x", "y"], rows: [[1, "a"], [2, 0]] })).toBe(false);
    expect(sameAnswer(a, { columns: ["x", "y"], rows: [[1, "a"]] })).toBe(false);
  });
});

describe("1 つの地図に複数のレイヤー", () => {
  const MAP = {
    id: "m~1", kind: "map", text: "SELECT * FROM D", data: "D",
    layers: [
      { id: "a", title: "今の位置", data: "D", tick: 1 },
      { id: "a", lang: "sparql", text: "SELECT ?s WHERE {}", tick: 2 }, // 同じ id は付け直す
      { id: "bad id!", text: "SELECT 2", link: "none", hidden: true, tick: 3 },
      { title: "問いなし" },
    ],
  };
  it("読み込み: id・元・言語・連動（既定は強調）・間隔・出さない。問いのないレイヤーは落として知らせる", () => {
    const { l, problems } = parse([MAP], [{ name: "D", text: "SELECT 1" }]);
    const p = l.panels[0];
    expect(p.id).toBe("m_1"); // レイヤーの区切り（~）は id に使わない
    expect(p.layers!.map((x) => [x.id, x.data, x.lang, x.link, x.tick, x.hidden])).toEqual([
      ["a", "D", "sql", "highlight", 1, undefined],
      ["ax", "", "sparql", "highlight", 2, undefined],
      ["l3", "", "sql", "none", undefined, true],
    ]);
    expect(problems).toEqual(["レイヤー「問いなし」に問いなし"]);
    // 保存の形を通っても同じ
    const again = parseLayout(layoutValue({ ...newLayout(), data: l.data, panels: l.panels }), []);
    expect(again.panels[0].layers).toEqual(p.layers);
  });

  it("地図でないパネルのレイヤーは読まない・上限は 8 つ", () => {
    const many = Array.from({ length: 12 }, (_x, i) => ({ id: `x${i}`, text: `SELECT ${i}` }));
    const { l } = parse([{ id: "t", kind: "table", text: "SELECT 1", layers: many }, { id: "m", kind: "map", text: "SELECT 1", layers: many }]);
    expect(l.panels[0].layers).toBeUndefined();
    expect(l.panels[1].layers).toHaveLength(MAX_LAYERS);
  });

  it("レイヤーはパネルとして問う（<地図>~<レイヤー>、地図のすぐ後。データの問いが空なら記録をそのまま）", () => {
    const { l } = parse([MAP, { id: "t", kind: "table", text: "SELECT 1" }], [{ name: "D", text: "SELECT 1" }]);
    const all = withLayers(l.panels);
    expect(all.map((p) => p.id)).toEqual(["m_1", `m_1${LAYER_SEP}a`, `m_1${LAYER_SEP}ax`, `m_1${LAYER_SEP}l3`, "t"]);
    const lp = layerPanel(l.panels[0], l.panels[0].layers![0]);
    expect(lp).toMatchObject({ kind: "map", data: "D", text: 'SELECT * FROM "D"', host: "m_1", tick: 1, link: "highlight" });
    expect(layerText({ ...l.panels[0].layers![0], text: "SELECT 9" })).toBe("SELECT 9");
    expect(isLayerId(lp.id)).toBe(true);
    expect(ofPanel(lp.id, "m_1")).toBe(true);
    expect(ofPanel("m_10", "m_1")).toBe(false);
  });

  it("描き方を変える: 位置はそのまま。線（動き）は値がくり返す列でまとめる", () => {
    const columns = ["ID", "種類", "経度", "緯度"];
    const rows = [["A", "船", 139, 35], ["A", "船", 139.1, 35.1], ["B", "船", 140, 36], ["B", "船", 140.1, 36.1]];
    const track = drawAs("track", undefined, "動き", columns, rows);
    expect(track).toMatchObject({ draw: "track", group: "ID", place: { kind: "lonlat", lon: "経度", lat: "緯度" } });
    const heat = drawAs("heat", track as never, "動き", columns, rows);
    expect(heat).toMatchObject({ draw: "heat", group: "ID" });
    expect(drawAs("point", undefined, "x", ["名前"], [["a"]])).toMatch(/位置の列なし/);
  });
});

// ---- 衛星の位置 ---------------------------------------------------------------------------------------

// MIKAGE の mikage/tests/test_plan.py と同じ ISS に似た軌道（元期 2026-10-07 12:00 UTC）
const L1 = "1 25544U 98067A   26280.50000000  .00016717  00000-0  10270-3 0  9994";
const L2 = "2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815399432717";
const TEXT = "TEXT" as const;
const cols = (names: string[]): Column[] => names.map((name) => ({ name, type: TEXT }));

function catalog(): Database {
  const d = new Database();
  d.add("TBL_SATELLITE", cols(["SAT_NAME", "SERIES", "SENSOR_TYPE", "SAT_SYSTEM", "TLE_LINE1", "TLE_LINE2"]), [
    ["OPT-1", "OPT", "光学", "SYS-O", L1, L2],
    ["SAR-1", "SAR", "SAR（X バンド）", "SYS-S", L1, L2],
    ["IR-1", "IR", "赤外", "SYS-I", L1, L2],
    ["OPT-2", "OPT", "Optical", "SYS-A", L1, L2],
    ["OPT-3", "OPT", "", "SYS-O", L1, L2],
    ["TLE なし", "OPT", "光学", "SYS-O", null, null],
  ]);
  d.add("TBL_SATELLITE_OUTAGE", cols(["SAT_NAME", "SYSTEM_NAME", "START_TIME", "EXPECTED_END", "RECOVERED_AT"]), [
    ["ＳＡＲ－１", null, "2020-01-01 00:00:00", null, null], // 発生中（全角でも同じ衛星）
    ["IR-1", null, "2099-01-01 00:00:00", null, null], // 予定
    [null, "sys-a", null, null, null], // システムの障害（そのシステムの衛星すべて）
    ["OPT-3", null, "2020-01-01 00:00:00", null, "2020-02-01 00:00:00"], // 復旧済み
  ]);
  return d;
}

describe("衛星の位置（データ「衛星」・地図・テンプレート）", () => {
  // 列は作る前に確かめてある（learnColumns）。NORAD 番号の列はない
  const all: TableInfo[] = [
    { name: "TBL_SATELLITE", kind: "TBL_SATELLITE", roles: {}, columns: cols(["SAT_NAME", "SERIES", "SENSOR_TYPE", "SAT_SYSTEM", "TLE_LINE1", "TLE_LINE2"]) },
    { name: "TBL_SATELLITE_OUTAGE", kind: "TBL_SATELLITE_OUTAGE", roles: {}, columns: cols(["SAT_NAME", "SYSTEM_NAME", "START_TIME", "EXPECTED_END", "RECOVERED_AT"]) },
  ];

  it("データ「衛星」: TLE のある衛星、種別（光学・SAR・IR）、障害・障害予定", () => {
    const d = satelliteData(new Resolver(all));
    expect(d).toMatchObject({ name: "衛星", key: "衛星", time: "-", reload: 300 });
    const a = catalog().run(d.text, {});
    expect(a.columns).toEqual(["衛星", "シリーズ", "種別", "障害", "TLE1", "TLE2"]);
    const by = Object.fromEntries(a.rows.map((r) => [r[0], [r[2], r[3]]]));
    expect(by).toEqual({
      "OPT-1": ["光学", null], "SAR-1": ["SAR", "障害"], "IR-1": ["IR", "障害予定"], "OPT-2": ["光学", "障害"], "OPT-3": ["光学", null],
    });
    // 障害情報の表がなければ障害は空
    const none = satelliteData(new Resolver([all[0]]));
    expect(none.text).not.toContain("TBL_SATELLITE_OUTAGE");
    expect(catalog().run(none.text, {}).rows.every((r) => r[3] === null)).toBe(true);
  });

  it("データ「衛星」: 衛星カタログにない列（システム名・シリーズ・種別）は使わない。別名（並び）・NORAD 番号・シリーズでも当てる（衛星の状況と同じ）", () => {
    const d = new Database();
    d.add("TBL_SATELLITE", cols(["SAT_NAME", "NORAD_ID", "TLE_LINE1", "TLE_LINE2"]), [["OPT-1", "40001", L1, L2], ["OPT-2", "40002", L1, L2], ["OPT-3", "40003", L1, L2]]);
    d.add("TBL_SATELLITE_ALIAS", cols(["SAT_NAME", "ALIAS"]), [["OPT-1", "OX1, OPTX-01"]]);
    d.add("TBL_SATELLITE_OUTAGE", cols(["SAT_NAME", "SYSTEM_NAME", "START_TIME", "RECOVERED_AT"]), [
      ["optx-01", null, "2020-01-01 00:00:00", null], // 別名
      ["40002", null, "2099-01-01 00:00:00", null], // NORAD 番号・予定
      [null, "SYS-A", null, null], // システムの行（衛星カタログにシステム名の列がない: 当てない）
    ]);
    const known: TableInfo[] = [
      { name: "TBL_SATELLITE", kind: "TBL_SATELLITE", roles: {}, columns: cols(["SAT_NAME", "NORAD_ID", "TLE_LINE1", "TLE_LINE2"]) },
      { name: "TBL_SATELLITE_ALIAS", kind: "TBL_SATELLITE_ALIAS", roles: {}, columns: cols(["SAT_NAME", "ALIAS"]) },
      { name: "TBL_SATELLITE_OUTAGE", kind: "TBL_SATELLITE_OUTAGE", roles: {}, columns: cols(["SAT_NAME", "SYSTEM_NAME", "START_TIME", "RECOVERED_AT"]) },
    ];
    const text = satelliteData(new Resolver(known)).text;
    expect(text).not.toMatch(/SAT_SYSTEM|"SERIES"|SENSOR_TYPE|EXPECTED_END/);
    const a = d.run(text, {});
    expect(a.rows.map((r) => [r[0], r[1], r[2], r[3]])).toEqual([["OPT-1", null, "光学", "障害"], ["OPT-2", null, "光学", "障害予定"], ["OPT-3", null, "光学", null]]);
  });

  it("地図: 軌跡（10 秒ごと）の上に見える範囲（今から 90 分・今）・今の位置（1 秒ごと）、種別の色、障害は赤・TLE が古いものは橙", () => {
    const src = catalog().run(satelliteData(new Resolver(all)).text, {});
    const db = new Database();
    db.add("衛星", cols(src.columns), src.rows);
    const p = satelliteMap("m1", "衛星", [0, 0, 8, 8]);
    expect(p).toMatchObject({ kind: "map", data: "衛星", link: "filter", tick: 10 });
    expect(p.map[0]).toMatchObject({ draw: "area", color: "種別" });
    expect(p.map[0].icons!["SAR"]).toEqual({ color: SAT_KIND_COLORS.SAR });
    const track = db.run(p.text, {});
    expect(track.rows).toHaveLength(5);
    expect(String(track.rows[0][track.columns.indexOf("SHAPE")])).toMatch(/^(MULTI)?LINESTRING \(/);

    // 今から 90 分に見える範囲（SAT_REACH、1 分ごと）・今見える範囲（1 秒ごと）の上に今の位置
    expect(p.layers!.map((l) => [l.id, l.tick])).toEqual([["reach90", 60], ["reach", 1], ["now", 1]]);
    const [ahead, reach] = p.layers!;
    for (const l of [ahead, reach]) {
      expect(l).toMatchObject({ data: "衛星", link: "filter" });
      expect(l.map[0]).toMatchObject({ draw: "area", color: "種別" });
    }
    expect(ahead.text).toContain(`SAT_REACH("衛星", 0, 90) AS "SHAPE"`);
    expect(reach.text).toContain(`SAT_REACH("衛星") AS "SHAPE"`);
    const now = p.layers![2];
    expect(now).toMatchObject({ id: "now", data: "衛星", tick: 1, link: "filter" });
    expect(now.map[0]).toMatchObject({ draw: "point", icons: { 光学: { glyph: "satellite" } } });
    const a = db.run(now.text, {});
    const at = (c: string) => a.columns.indexOf(c);
    for (const r of a.rows) {
      expect(String(r[at("SHAPE")])).toMatch(/^POINT \(/);
      expect(Math.abs(Number(r[at("緯度")]))).toBeLessThanOrEqual(52);
      expect(Number(r[at("高度（km）")])).toBeGreaterThan(300);
      expect(r[at("TLE の元期")]).toBe("2026-10-07 12:00:00");
    }
    // 色のルール: 障害は赤、TLE が 14 日より古いものは橙（この TLE は 2026-10 の元期）
    expect(Number(a.rows[0][at("TLE の経過日数")])).toBeGreaterThanOrEqual(TLE_OLD_DAYS);
    const looks = ruleLooks(p.rules, a.columns, a.rows as never)!;
    const color = (name: string) => markColor(looks[a.rows.findIndex((r) => r[0] === name)]);
    expect(color("SAR-1")).toBe("#dc2626");
    expect(color("OPT-1")).toBe("#f59e0b");
  });

  it("テンプレート「衛星の今の位置」: 衛星の条件・地図（今見える範囲と今の位置だけ）・3D マップ（先 60 分の軌道）・一覧。保存の形を通る", () => {
    const t = TEMPLATES.find((x) => x.id === "satellites")!;
    expect(t.needs).toEqual(["TBL_SATELLITE"]);
    const m = t.make(new Resolver(all));
    const problems: string[] = [];
    const l = parseLayout(layoutValue({ ...newLayout(), data: m.data, links: m.links, panels: m.panels }), problems);
    expect(problems).toEqual([]);
    const [sel, map, orbit, table] = l.panels as Panel[];
    expect(sel.selector).toMatchObject({ mode: "satellite", column: "衛星" });
    expect([map.tick, map.map[0].name, map.layers!.map((x) => [x.id, x.tick])]).toEqual([1, "現在見える範囲", [["now", 1]]]);
    // 世界全体の表示では今見える範囲が短い線なので、隠さないよう、今の位置は絵の印ではなく小さな点と衛星名に
    const now = map.layers![0].map[0];
    expect([now.label?.text, now.icons?.SAR]).toEqual(["{衛星}", { color: expect.any(String) }]);
    expect(map.text).toContain(`SAT_REACH("衛星") AS "SHAPE"`);
    // どちらにも日照域（太陽高度 10° 以上）を敷く
    expect([map.mapOpts?.sun, orbit.mapOpts?.sun]).toEqual([10, 10]);
    expect(orbit).toMatchObject({ kind: "map3d", tick: 60, link: "filter", map3d: { flat: true, view: { el: 90 } } });
    // 地球のまわりの高さなので、強調はしない
    expect(orbit.map3d!.up).toBeUndefined();
    expect(orbit.map[0].height).toMatchObject({ from: "column", col: "高度（m）", base: "sea", drop: "none" });
    expect(orbit.layers!.map((x) => [x.id, x.tick, x.map[0].height?.drop])).toEqual([["now", 1, "posts"]]);
    expect(table).toMatchObject({ kind: "table", tick: 1, link: "filter" });
    const src = catalog().run(m.data[0].text, {});
    const db = new Database();
    db.add("衛星", cols(src.columns), src.rows);
    for (const text of [orbit.text, orbit.layers![0].text]) {
      const o = db.run(text, {});
      expect(o.rows).toHaveLength(5);
      expect(Number(o.rows[0][o.columns.indexOf("高度（m）")])).toBeGreaterThan(300_000);
    }
    const a = db.run(table.text, {});
    expect(a.columns).toEqual(["衛星", "シリーズ", "種別", "緯度", "経度", "高度（km）", "TLE の元期", "TLE の経過日数", "障害"]);
    expect(ruleLooks(table.rules, a.columns, a.rows as never)!.every((x) => x?.background)).toBe(true);
  });
});
