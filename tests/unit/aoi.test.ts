// 地図の見えている範囲（AOI）で絞る: 位置の列、範囲に入る記録、置き場の条件、つなぐ列の先の位置。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { setSqlite } from "../../src/sql/engine";
import { atOf, inside, splitBox, spotsOf } from "../../src/dash/aoi";
import { DataStore } from "../../src/dash/data";
import { type DataLink, nearestLinked } from "../../src/dash/link";
import { layoutValue, newLayout, parseLayout } from "../../src/dash/model";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

describe("位置の列", () => {
  it("形状 → 経度と緯度 → 地域の順。なければ null", () => {
    expect(atOf(["ID", "LON", "LAT", "SHAPE"], [[1, 139, 35, "POINT (139 35)"]])).toEqual({ kind: "wkt", col: "SHAPE" });
    expect(atOf(["ID", "LON", "LAT"], [[1, 139, 35]])).toEqual({ kind: "lonlat", lon: "LON", lat: "LAT" });
    expect(atOf(["ID", "NAMED_AREA_ID"], [[1, "A1"]])).toEqual({ kind: "area", col: "NAMED_AREA_ID" });
    expect(atOf(["ID", "評価"], [[1, "可"]])).toBeNull();
  });

  it("地域の列は、形が半分も見つからなければ位置とみなさない", () => {
    const at = { kind: "area", col: "PLACE_NAME" } as const;
    const areas = (k: string) => (k === "東京湾" ? "POLYGON ((139 35, 140 35, 140 36, 139 36, 139 35))" : null);
    expect(spotsOf(at, [["東京湾"], ["不明"], [null]], areas)).not.toBeNull();
    expect(spotsOf(at, [["東京湾"], ["甲"], ["乙"]], areas)).toBeNull();
    expect(spotsOf(at, [["東京湾"]], null)).toBeNull();
  });
});

describe("範囲に入る記録", () => {
  const wkt = (...w: (string | null)[]) => spotsOf({ kind: "wkt", col: "SHAPE" }, w.map((x) => [x]))!;

  it("点: 端の上も入る。位置のない記録は入らない", () => {
    const s = spotsOf({ kind: "lonlat", lon: "LON", lat: "LAT" }, [[139.5, 35.5], [140, 36], [141, 35.5], [null, 35.5]])!;
    expect(inside(s, [[139, 35, 140, 36]])).toEqual([1, 2]);
  });

  it("面: 少しでも重なれば入る。外接の四角だけが重なるものは入らない。範囲をすっぽり含む面も入る", () => {
    const s = wkt("POLYGON ((139.9 35.9, 141 35.9, 141 37, 139.9 37, 139.9 35.9))", "POLYGON ((139 37, 141 35, 141 37, 139 37))",
      "POLYGON ((130 30, 150 30, 150 40, 130 40, 130 30))", null);
    expect(inside(s, [[139, 35, 139.95, 35.95]])).toEqual([1, 3]);
  });

  it("見えている範囲を経度 -180〜180 の四角に分ける", () => {
    expect(splitBox([139, 35, 140, 36])).toEqual([[139, 35, 140, 36]]);
    expect(splitBox([170, 20, 200, 40])).toEqual([[170, 20, 180, 40], [-180, 20, -160, 40]]);
    expect(splitBox([-180, -60, 180, 60])).toEqual([[-180, -60, 180, 60]]);
    expect(splitBox([100, -60, 500, 60])).toEqual([[-180, -60, 180, 60]]);
  });

  it("日付変更線: 2 つの四角・経度が 180 を超えて入っている形", () => {
    const s = wkt("POINT (179 10)", "POINT (-179 10)", "POINT (0 10)", "POLYGON ((179 9, 182 9, 182 11, 179 11, 179 9))", "POINT (181 10)");
    expect(inside(s, [[178, 0, 180, 20], [-180, 0, -178, 20]])).toEqual([1, 2, 4, 5]);
    expect(inside(s, [[-179.5, 0, -178.5, 20]])).toEqual([2, 4, 5]);
  });
});

describe("置き場を範囲で絞る", () => {
  const count = (store: DataStore, name: string) => store.run(`SELECT COUNT(*) FROM "${name}"`, {}, (n) => [store.aoiCond(n)].filter(Boolean)).rows[0][0];

  it("範囲に入る記録だけ。1 件もなければ 0 件（全件に戻らない）、外せば全件", () => {
    const store = new DataStore();
    store.load("観測", { columns: ["ID", "LON", "LAT"], rows: [[1, 139.5, 35.5], [2, 139.6, 35.6], [3, 135, 34]], cut: false });
    store.load("評価", { columns: ["ID", "評価"], rows: [[1, "可"]], cut: false });
    expect(store.aoiCond("観測")).toBe("");
    expect(store.setAoi([[139, 35, 140, 36]])).toBe(true);
    expect(count(store, "観測")).toBe(2);
    expect(store.aoiCond("評価")).toBe("");
    // 入る記録が同じなら変わらない
    expect(store.setAoi([[139.1, 35.1, 140, 36]])).toBe(false);
    expect(store.setAoi([[0, 0, 1, 1]])).toBe(true);
    expect(count(store, "観測")).toBe(0);
    // 読み直したデータも今の範囲で
    store.setAoi([[134, 33, 136, 35]]);
    store.load("観測", { columns: ["ID", "LON", "LAT"], rows: [[4, 135, 34], [5, 135.5, 34.5], [6, 0, 0]], cut: false });
    expect(count(store, "観測")).toBe(2);
    expect(store.setAoi(null)).toBe(true);
    expect(count(store, "観測")).toBe(3);
    store.drop("観測");
    store.close();
  });

  it("地域の ID だけのデータは、地域の形が届いてから", () => {
    const store = new DataStore();
    store.load("評価", { columns: ["ID", "NAMED_AREA_ID"], rows: [[1, "A1"], [2, "A2"]], cut: false });
    expect(store.needsAreas()).toBe(true);
    expect(store.setAoi([[139, 35, 140, 36]])).toBe(false);
    const areas = (k: string) => (k === "A1" ? "POINT (139.5 35.5)" : k === "A2" ? "POINT (100 10)" : null);
    expect(store.setAoi([[139, 35, 140, 36]], areas)).toBe(true);
    expect(count(store, "評価")).toBe(1);
    store.close();
  });
});

describe("位置のないデータ", () => {
  const link = (from: string, to: string, column = "ID", spatial = false): DataLink => ({ from, fromColumn: column, to, toColumn: column, ...(spatial ? { spatial } : {}) });

  it("つなぐ列で一番近い、位置のあるデータ", () => {
    const links = [link("評価", "履歴"), link("履歴", "画像"), link("評価", "衛星", "SAT_NAME"), link("画像", "観測")];
    const has = (...n: string[]) => (x: string) => n.includes(x);
    expect(nearestLinked("評価", links, has("画像", "観測"))).toBe("画像");
    expect(nearestLinked("評価", links, has("観測"))).toBe("観測");
    expect(nearestLinked("評価", links, has("評価"))).toBe("");
    expect(nearestLinked("天気", links, has("画像"))).toBe("");
  });
});

describe("構成", () => {
  it("「はじめから表示範囲で絞り込む」を保存する", () => {
    const raw = JSON.parse(JSON.stringify(layoutValue(newLayout())));
    const l = parseLayout({ ...raw, panels: [{ id: "m", kind: "map", title: "地図", x: 0, y: 0, w: 6, h: 6, text: "SELECT 1", mapOpts: { popup: true, legend: false, extent: true } }] });
    expect(l.panels[0].mapOpts?.extent).toBe(true);
    expect(parseLayout(JSON.parse(JSON.stringify(layoutValue(l)))).panels[0].mapOpts?.extent).toBe(true);
  });
});
