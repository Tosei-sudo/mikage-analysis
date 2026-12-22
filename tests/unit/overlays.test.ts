// MIKAGE の重ねるレイヤー（2026-12-20）: MIKAGE の表のテンプレートの SQL と色、ArcGIS Web マップの読み方（URL・レイヤー・レンダラー）。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { Resolver, type TableInfo } from "../../src/dash/templates";
import { BUILDING_COLORS, EVENT_COLORS, OVERLAYS, REVIEW_COLORS, overlayLayer, overlayOf, reliabilityColors } from "../../src/dash/overlays";
import { configPortals, lookOf, portalRoot, webMapItemUrl, webMapLayers, webMapOverlay, webMapTableName } from "../../src/dash/webmap";
import { layoutValue, newLayout, parseLayout, webMapsOf } from "../../src/dash/model";
import { presetRange } from "../../src/dash/selector";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const T = (kind: string, roles: Record<string, string> = {}): TableInfo => ({ name: kind, kind, roles, columns: [] });
const SQ = "POLYGON ((139.7 35.3, 139.71 35.3, 139.71 35.31, 139.7 35.31, 139.7 35.3))";

describe("MIKAGE の表のテンプレート", () => {
  const r = new Resolver(OVERLAYS.map((o) => T(o.table)));

  it("どの表も SQL と描き方が作れる（形は SHAPE の WKT、色は MIKAGE と同じ）", () => {
    for (const o of OVERLAYS) {
      const m = overlayOf(o.id, r);
      expect(m, o.id).not.toBeNull();
      expect(m!.title).toBe(o.label);
      expect(m!.text, o.id).toContain('"SHAPE"');
      expect(m!.spec.place).toEqual({ kind: "wkt", col: "SHAPE" });
      expect(m!.spec.colorMode).toBe("category");
    }
    expect(overlayOf("review", r)!.spec.icons?.["不可"]).toEqual({ color: REVIEW_COLORS["不可"] });
    expect(overlayOf("building", r)!.spec.icons?.["建設中"]).toEqual({ color: BUILDING_COLORS["建設中"] });
    expect(overlayOf("event", r)!.spec.icons?.["対応中"]).toEqual({ color: EVENT_COLORS["対応中"] });
    expect(overlayOf("reference", r)!.spec.draw).toBe("point");
    // 表がなければ作らない
    expect(overlayOf("review", new Resolver([]))).toBeNull();
    expect(overlayOf("nothing", r)).toBeNull();
    expect(overlayLayer("x", overlayOf("event", r)!)).toMatchObject({ id: "x", title: "イベントの範囲", data: "", lang: "sql", link: "none" });
  });

  it("画像の評価は地名ごとの最後の評価（SQLite で実行）", () => {
    const db = new Database();
    db.add("TBL_IMAGE_REVIEW", ["NAMED_AREA_ID", "NAMED_AREA_NAME", "RATING", "IMAGE_NAME", "IMAGE_TIME", "REVIEWED_AT", "SATELLITE", "VISIBLE_PCT", "REASONS", "REVIEWED_BY", "SHAPE"].map((c) => col(c)), [
      ["NA-1", "横須賀港", "可", "a", "2026-12-01 00:00:00", "2026-12-01 01:00:00", "OPT-X1", 90, "", "u", SQ],
      ["NA-1", "横須賀港", "不可", "b", "2026-12-05 00:00:00", "2026-12-05 01:00:00", "OPT-X1", 10, "雲", "u", SQ],
      [null, "東京港", "一部", "c", "2026-12-03 00:00:00", "2026-12-03 01:00:00", "OPT-X2", 50, "霞", "u", SQ],
    ]);
    const rr = new Resolver([{ name: "TBL_IMAGE_REVIEW", kind: "TBL_IMAGE_REVIEW", roles: {}, columns: [] }]);
    const review = db.run(overlayOf("review", rr)!.text);
    const at = (name: string) => review.columns.indexOf(name);
    expect(review.rows.map((x) => [x[at("地名")], x[at("評価")], x[at("画像")]]).sort()).toEqual([["東京港", "一部", "c"], ["横須賀港", "不可", "b"]]);
    expect(review.columns).toContain("SHAPE");
    db.close();
  });

  it("確度の色は A〜F・1〜6・高中低の順に濃い青から", () => {
    const c = reliabilityColors(["C", "A", "B", "", "そのほか"]);
    expect(Object.keys(c)).toEqual(["A", "B", "C", "そのほか"]);
    expect(c.A).toBe("#0d47a1");
    expect(reliabilityColors(["低", "高"])).toEqual({ 高: "#0d47a1", 低: "#1565c0" });
  });
});

const ID = "6d1c0f3e2b8a4c7e9f0a1b2c3d4e5f60";
const PORTAL = "https://gis.example.jp/portal";
const ITEM = `${PORTAL}/sharing/rest/content/items/${ID}`;

describe("Web マップの読み方（MIKAGE の core/webmap.py と同じ）", () => {
  it("アイテムのページ・Map Viewer・REST・ID だけ → アイテムの URL", () => {
    expect(webMapItemUrl(`${PORTAL}/home/item.html?id=${ID}`, [])).toBe(ITEM);
    expect(webMapItemUrl(`${PORTAL}/apps/mapviewer/index.html?webmap=${ID.toUpperCase()}`, [])).toBe(ITEM);
    expect(webMapItemUrl(`${PORTAL}/home/webmap/viewer.html?webmap=${ID}`, [])).toBe(ITEM);
    expect(webMapItemUrl(`${ITEM}/data?f=json`, [])).toBe(ITEM);
    expect(webMapItemUrl(`HTTPS://GIS.example.jp/portal/sharing/rest/content/items/${ID}`, [])).toBe(ITEM);
    expect(webMapItemUrl(` ${ID} `, [`${PORTAL}/home/`])).toBe(ITEM);
    expect(webMapItemUrl(ID, [])).toBeNull();
    for (const no of ["", "abc", `${PORTAL}/home/item.html?id=xyz`, `ftp://gis.example.jp/home/item.html?id=${ID}`, `${PORTAL}/other?webmap=${ID}`]) {
      expect(webMapItemUrl(no, [PORTAL]), no).toBeNull();
    }
    expect(portalRoot(`${PORTAL}/sharing/rest/content`)).toBe(PORTAL);
    expect(configPortals({ arcgisPortals: [{ url: `${PORTAL}/` }, "https://b.example.jp/portal"], signIn: [{ method: "iwa", portal: PORTAL }] }))
      .toEqual([PORTAL, "https://b.example.jp/portal"]);
    expect(configPortals(null)).toEqual([]);
  });

  const SMS = (rgba: number[]) => ({ type: "esriSMS", color: rgba, size: 8 });
  const DATA = {
    operationalLayers: [
      { title: "港湾施設", url: "https://h.example.jp/server/rest/services/Harbor/FeatureServer/0?token=x", layerType: "ArcGISFeatureLayer",
        layerDefinition: { drawingInfo: { renderer: { type: "uniqueValue", field1: "KIND", uniqueValueInfos: [
          { value: "岸壁", symbol: SMS([37, 99, 235, 255]) }, { value: "灯台", symbol: SMS([234, 88, 12, 255]) }] } } } },
      { title: "区域", layerType: "GroupLayer", opacity: 0.5, layers: [
        { title: "港の区域", url: "https://h.example.jp/server/rest/services/Harbor/FeatureServer/1/", layerType: "ArcGISFeatureLayer", opacity: 0.8,
          layerDefinition: { definitionExpression: "ACTIVE = 1", drawingInfo: { renderer: { type: "simple", symbol: {
            type: "esriSFS", color: [22, 163, 74, 90], outline: { color: [22, 163, 74, 255] } } } } } }] },
      { title: "地名", url: "https://h.example.jp/server/rest/services/Places/FeatureServer/0", visibility: false },
      { title: "陰影", url: "https://h.example.jp/server/rest/services/Hillshade/MapServer", layerType: "ArcGISTiledMapServiceLayer" },
      { title: "地物", featureCollection: { layers: [] } },
    ],
  };

  it("重ねられるのはフィーチャのレイヤー（グループの中も）。上から地図の上の順", () => {
    const ls = webMapLayers(DATA);
    expect(ls.map((l) => [l.title, l.why === ""])).toEqual([["地物", false], ["陰影", false], ["地名", true], ["区域 / 港の区域", true], ["港湾施設", true]]);
    const zones = ls[3];
    expect(zones).toMatchObject({ url: "https://h.example.jp/server/rest/services/Harbor/FeatureServer/1", where: "ACTIVE = 1", visible: true });
    expect(zones.look).toMatchObject({ draw: "area", column: "", colors: { "": "#16a34a" } });
    expect(zones.look.opacity).toBeCloseTo((90 / 255) * 0.5 * 0.8, 2);
    expect(ls[2].visible).toBe(false);
    expect(ls[0].why).toContain("保存した地物");
    expect(ls[1].why).toContain("重ねられない種類");
    expect(ls[4].look).toMatchObject({ draw: "point", column: "KIND", colors: { 岸壁: "#2563eb", 灯台: "#ea580c" }, opacity: 1 });
    expect(webMapLayers(null)).toEqual([]);
    expect(lookOf(undefined)).toMatchObject({ draw: "point", column: "", colors: { "": "#4363d8" } });
    expect(lookOf({ type: "classBreaks", field: "N", classBreakInfos: [{ symbol: { type: "esriSFS", color: [255, 0, 0, 255] } }] }).draw).toBe("area");
  });

  it("重ねるレイヤーの問い: 色分けの列はそのまま、1 色は列「種類」に題名（SQLite で実行）", () => {
    const [, , , zones, facilities] = webMapLayers(DATA);
    expect(webMapTableName(zones.title)).toBe("WM_港の区域");
    const f = webMapOverlay(facilities, "WM_港湾施設");
    expect(f.text).toBe('SELECT * FROM "WM_港湾施設"');
    expect(f.spec).toMatchObject({ draw: "point", color: "KIND", icons: { 岸壁: { color: "#2563eb" } } });
    const z = webMapOverlay(zones, "WM_港の区域");
    expect(z.title).toBe("港の区域");
    expect(z.spec).toMatchObject({ draw: "area", color: "種類", icons: { 港の区域: { color: "#16a34a" } } });
    const db = new Database();
    db.add("WM_港の区域", [col("NAME"), col("SHAPE")], [["第1区", SQ]]);
    const r = db.run(z.text);
    expect(r.columns).toEqual(["NAME", "SHAPE", "種類"]);
    expect(r.rows[0][2]).toBe("港の区域");
    db.close();
  });

  it("ダッシュボードに覚える Web マップ（アイテムの URL だけ、重ならず、8 つまで）", () => {
    const got = webMapsOf([{ url: `${ITEM}/`, title: "港" }, { url: ITEM.toUpperCase().replace("HTTPS", "https"), title: "重なり" },
      { url: `${ITEM}/data`, title: "データ" }, { url: "https://evil.example/x", title: "x" }, "x", { url: `${PORTAL}/sharing/rest/content/items/${"1".repeat(32)}` }]);
    expect(got).toEqual([{ url: ITEM, title: "港" }, { url: `${PORTAL}/sharing/rest/content/items/${"1".repeat(32)}`, title: "Web マップ" }]);
    const problems: string[] = [];
    const l = parseLayout(layoutValue({ ...newLayout(), webMaps: [{ url: ITEM, title: "港" }] }), problems);
    expect(problems).toEqual([]);
    expect(l.webMaps).toEqual([{ url: ITEM, title: "港" }]);
    expect(parseLayout(layoutValue(newLayout()), []).webMaps).toBeUndefined();
  });
});

describe("画像・判読の鮮度（テンプレート）", () => {
  it("地名ごとに最後の画像・最後の判読からの日数と古さ（SQLite で実行）", async () => {
    const { TEMPLATES } = await import("../../src/dash/templates");
    const t = TEMPLATES.find((x) => x.id === "freshness")!;
    const r = new Resolver(["TBL_NAMED_AREA", "TBL_IMAGE_CATALOG", "TBL_IMAGE_DONE"].map((k) => T(k)));
    const m = t.make(r);
    expect(m.period).toBe("90d");
    expect(presetRange("90d", Date.UTC(2026, 11, 20, 3))).toEqual(["2026-09-22", "2026-12-20"]);
    expect(m.data.map((d) => [d.name, d.time])).toEqual([["地名", "-"], ["画像", "ACQUIRED_AT"], ["判読済み", "DONE_AT"]]);
    const day = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 19).replace("T", " ");
    const box = (x: number) => `POLYGON ((${x} 35, ${x + 0.1} 35, ${x + 0.1} 35.1, ${x} 35.1, ${x} 35))`;
    const db = new Database();
    db.add("地名", ["OBJECTID", "NAMED_AREA_ID", "NAME", "KIND", "SHAPE"].map((c) => col(c)), [
      [1, "NA-1", "新しい港", "港", box(139)], [2, "NA-2", "古い港", "港", box(140)], [3, "NA-3", "見ていない湾", "海域", box(141)]]);
    db.add("画像", ["OBJECTID", "IMAGE_ID", "ACQUIRED_AT", "SENSOR", "SHAPE"].map((c) => col(c)), [
      [1, "I1", day(2), "OPT", box(139.05)], [2, "I2", day(40), "SAR", box(140.05)], [3, "I3", day(10), "SAR", box(139.02)]]);
    db.add("判読済み", ["IMAGE_ID", "DONE_AT", "DONE_USER"].map((c) => col(c)), [["I3", day(9), "u"], ["I2", day(35), "u"]]);
    const table = m.panels.find((p) => p.kind === "table")!;
    const res = db.run(table.text);
    expect(res.columns).toEqual(["地名", "種類", "最後の画像", "画像からの日数", "最後の判読", "判読からの日数", "判読の鮮度"]);
    expect(table.rules!.map((x) => [x.column, x.value, x.background])).toEqual([["判読の鮮度", "期間の中になし", "#fee2e2"], ["判読の鮮度", "90 日より前", "#fee2e2"], ["判読の鮮度", "90 日以内", "#fef3c7"]]);
    // 判読が古い順（判読なしが先）
    expect(res.rows.map((x) => [x[0], x[3], x[5]])).toEqual([["見ていない湾", null, null], ["古い港", 40, 35], ["新しい港", 2, 9]]);
    const map = m.panels.find((p) => p.title === "判読の鮮度")!;
    const shown = db.run(map.text);
    const at = (n: string) => shown.columns.indexOf(n);
    expect(shown.rows.map((x) => [x[at("NAME")], x[at("画像の鮮度")], x[at("判読の鮮度")]]).sort()).toEqual([
      ["古い港", "90 日以内", "90 日以内"], ["新しい港", "7 日以内", "30 日以内"], ["見ていない湾", "期間の中になし", "期間の中になし"]]);
    expect(map.map[0]).toMatchObject({ color: "判読の鮮度", icons: { 期間の中になし: { color: "#6b7280" } } });
    const stale = m.panels.find((p) => p.title === "判読が 30 日以上ない地名")!;
    expect(db.run(stale.text).rows[0][0]).toBe(2);
    db.close();
    // 判読済みの表がなければ画像だけ
    const only = t.make(new Resolver(["TBL_NAMED_AREA", "TBL_IMAGE_CATALOG"].map((k) => T(k))));
    expect(only.panels.map((p) => p.title)).toEqual(["地名の種類", "画像が 30 日以上ない地名", "画像の鮮度", "しばらく見ていない地名（古い順）"]);
  });
});
