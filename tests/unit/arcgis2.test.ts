// ArcGIS ダッシュボード並みにした回の第 2 弾（操作と見た目）: 重ねたパネル・明るさ・開いたときの案内・説明・行がないとき、
// 共有のリンクの条件の値、地図の決め方（縮尺・寄せる・背景地図）と測る、位置でつなぐ（ST_INTERSECTS）。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, setSqlite } from "../../src/sql/engine";
import { parseShape, shapesIntersect, stIntersects } from "../../src/sql/geo";
import { condsFor, type Selection } from "../../src/dash/link";
import { DataStore } from "../../src/dash/data";
import { compact, docked, fixStacks, freeSpot, layoutValue, newLayout, parseLayout, stackOf, type Panel } from "../../src/dash/model";
import { selectorFromText, selectorKey, selectorText } from "../../src/dash/selector";
import { measureText } from "../../src/dash/values";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const P = (id: string, extra: Partial<Panel> = {}): Panel => ({
  id, kind: "chart", title: id, x: 0, y: 0, w: 4, h: 3, lang: "sql", text: "SELECT 1", chart: null, map: [], number: null, body: "", script: "", pick: null, data: "", link: "filter", build: null, ...extra,
});

describe("重ねたパネル（タブ）", () => {
  it("格子に並べない・重ねる先がなければ外す・重ねたものにさらに重ねない", () => {
    const panels = [P("a"), P("b", { stack: "a" }), P("c", { stack: "b" }), P("d", { stack: "zz" }), P("s", { kind: "selector", dock: "top" }), P("e", { stack: "s" })];
    const fixed = fixStacks(panels);
    expect(fixed.map((p) => p.stack ?? "")).toEqual(["", "a", "", "", "", ""]);
    expect(docked(fixed[1])).toBe(true);
    expect(stackOf(fixed, fixed[0]).map((p) => p.id)).toEqual(["a", "b"]);
    // 重ねたパネルは空きの計算に入らない
    expect(freeSpot([P("a", { w: 12, h: 2 }), P("b", { w: 12, h: 4, stack: "a" })], 12, 1)).toEqual({ x: 0, y: 2 });
    expect(compact([P("a", { y: 5 }), P("b", { y: 0, stack: "a" })]).map((p) => [p.id, p.y])).toEqual([["a", 0], ["b", 0]]);
  });

  it("構成の JSON の行き来（説明・行がないとき・重ねる・明るさ・案内。空は残さない）", () => {
    const l = {
      ...newLayout(), theme: "dark" as const, splash: "はじめに\n見方",
      panels: [P("a", { note: "出どころ", empty: "該当なし" }), P("b", { stack: "a", note: "" }), P("m", { kind: "map", mapOpts: { popup: true, legend: false, scale: true, follow: true, base: "gsi-pale" } })],
    };
    const back = parseLayout(JSON.parse(JSON.stringify(layoutValue(l))));
    expect(back.theme).toBe("dark");
    expect(back.splash).toBe("はじめに\n見方");
    expect(back.panels.find((p) => p.id === "a")).toMatchObject({ note: "出どころ", empty: "該当なし" });
    expect(back.panels.find((p) => p.id === "b")!.stack).toBe("a");
    expect("note" in back.panels.find((p) => p.id === "b")!).toBe(false);
    expect(back.panels.find((p) => p.id === "m")!.mapOpts).toEqual({ popup: true, legend: false, scale: true, follow: true, base: "gsi-pale" });
    const plain = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), theme: "", splash: "  " }))));
    expect("theme" in plain || "splash" in plain).toBe(false);
    expect(parseLayout({ ...layoutValue(newLayout()), theme: "purple" }).theme).toBeUndefined();
  });
});

describe("共有のリンクの条件の値", () => {
  const list = { mode: "list" as const, column: "KIND", param: "", param2: "", style: "checks" as const, multiple: true, values: [], initial: null };
  const date = { ...list, mode: "date" as const, column: "IMAGE_TIME", style: "dropdown" as const, multiple: false };
  const num = { ...date, mode: "number" as const, column: "LENGTH" };

  it("名前は題（なければ列）", () => {
    expect(selectorKey("種類", list)).toBe("種類");
    expect(selectorKey(" ", list)).toBe("KIND");
  });

  it("一覧: , でつなぎ、値の中の , と \\ は \\ を前に。空の値は（空）", () => {
    const v = { list: ["船舶 > 貨物船", "a,b", "c\\d", null] };
    const t = selectorText(list, v);
    expect(t).toBe("船舶 > 貨物船,a\\,b,c\\\\d,（空）");
    expect(selectorFromText(list, t)).toEqual(v);
    expect(selectorFromText({ ...list, multiple: false }, "x,y")).toEqual({ list: ["x"] });
    expect(selectorFromText(list, "")).toBeNull();
  });

  it("範囲: 決まった範囲の名前か 下限~上限（読めない値は捨てる）", () => {
    expect(selectorText(date, { preset: "30d" })).toBe("30d");
    expect(selectorFromText(date, "30d")).toEqual({ preset: "30d" });
    expect(selectorFromText(date, "直近30日")).toEqual({ preset: "30d" });
    expect(selectorText(date, { lo: "2026-12-01" })).toBe("2026-12-01~");
    expect(selectorFromText(date, "2026-12-01~2026-12-31")).toEqual({ lo: "2026-12-01", hi: "2026-12-31" });
    expect(selectorFromText(num, "~200")).toEqual({ hi: "200" });
    expect(selectorFromText(num, "1;DROP~2")).toBeNull();
    expect(selectorFromText(date, "12/01~")).toBeNull();
  });
});

describe("地図: 測る", () => {
  it("長さ・面積の文字", () => {
    expect(measureText("length", 523.4)).toBe("523 m");
    expect(measureText("length", 12345)).toBe("12.35 km");
    expect(measureText("area", 800)).toBe("800 m²");
    expect(measureText("area", 25_000)).toBe("2.5 ha");
    expect(measureText("area", 3_200_000)).toBe("3.2 km²");
  });
});

describe("位置でつなぐ（ST_INTERSECTS）", () => {
  const sq = (x: number, y: number, d: number) => `POLYGON ((${x} ${y}, ${x + d} ${y}, ${x + d} ${y + d}, ${x} ${y + d}, ${x} ${y}))`;

  it("WKT を読む（点・線・面・複数・穴・Z）", () => {
    expect(parseShape("POINT (139.7 35.6)")!.points).toEqual([[139.7, 35.6]]);
    expect(parseShape("POINT Z (1 2 3)")!.points).toEqual([[1, 2]]);
    expect(parseShape("MULTIPOINT ((1 2), (3 4))")!.points.length).toBe(2);
    expect(parseShape("MULTIPOINT (1 2, 3 4)")!.points.length).toBe(2);
    expect(parseShape("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)), ((5 5, 6 5, 6 6, 5 5)))")!.polys.length).toBe(2);
    expect(parseShape("POINT EMPTY")).toBeNull();
    expect(parseShape("CIRCLE (1 2)")).toBeNull();
    expect(parseShape("POLYGON ((0 0, 1 0")).toBeNull();
  });

  it("重なるか（中・外・穴・縁・線の交わり）", () => {
    const hole = parseShape("POLYGON ((0 0, 10 0, 10 10, 0 10, 0 0), (4 4, 6 4, 6 6, 4 6, 4 4))")!;
    expect(shapesIntersect(parseShape("POINT (2 2)")!, hole)).toBe(true);
    expect(shapesIntersect(parseShape("POINT (5 5)")!, hole)).toBe(false);
    expect(shapesIntersect(parseShape("POINT (11 5)")!, hole)).toBe(false);
    expect(shapesIntersect(parseShape("POINT (10 5)")!, hole)).toBe(true);
    expect(shapesIntersect(parseShape("LINESTRING (-5 5, 15 5)")!, hole)).toBe(true);
    expect(shapesIntersect(parseShape("LINESTRING (-5 -5, -1 20)")!, hole)).toBe(false);
    expect(shapesIntersect(parseShape(sq(8, 8, 5))!, hole)).toBe(true);
    expect(shapesIntersect(parseShape(sq(20, 20, 1))!, hole)).toBe(false);
    // 小さな面が大きな面の中（頂点はすべて中）
    expect(shapesIntersect(parseShape(sq(1, 1, 1))!, hole)).toBe(true);
    expect(stIntersects("POINT (1 1)", 5)).toBeNull();
  });

  it("SQL の ST_INTERSECTS と、地域を選ぶとその中の観測記録に絞る", () => {
    const db = new Database();
    expect(db.run(`SELECT ST_INTERSECTS('POINT (1 1)', '${sq(0, 0, 2)}'), ST_INTERSECTS('POINT (3 3)', '${sq(0, 0, 2)}'), ST_INTERSECTS(NULL, 'POINT (1 1)')`, {}).rows[0]).toEqual([1, 0, null]);
    db.close();
    const s = new DataStore();
    s.load("観測", { columns: ["ID", "SHAPE"], rows: [[1, "POINT (1 1)"], [2, "POINT (12 12)"], [3, "POINT (1.5 0.5)"], [4, null]], cut: false });
    s.load("地域", { columns: ["名前", "SHAPE"], rows: [["東", sq(0, 0, 2)], ["西", sq(10, 10, 5)]], cut: false });
    const links = [{ from: "観測", fromColumn: "SHAPE", to: "地域", toColumn: "SHAPE", spatial: true }];
    const pick = (data: string, where: string): Selection => ({ panel: "x", data, dims: [], tuples: [], where, label: "" });
    const ids = (sels: Selection[]) => s.run(`SELECT ID FROM "観測" ORDER BY 1`, {}, (n) => condsFor(n, sels, links, null, (m) => s.table(m))).rows.map((r) => r[0]);
    const names = (sels: Selection[]) => s.run(`SELECT 名前 FROM "地域" ORDER BY 1`, {}, (n) => condsFor(n, sels, links, null, (m) => s.table(m))).rows.map((r) => r[0]);
    expect(ids([pick("地域", `"名前" = '東'`)])).toEqual([1, 3]);
    expect(ids([pick("地域", `"名前" = '西'`)])).toEqual([2]);
    expect(ids([])).toEqual([1, 2, 3, 4]);
    // 反対向き: 観測記録を選ぶと、それが入る地域
    expect(names([pick("観測", `"ID" = 2`)])).toEqual(["西"]);
    s.close();
  });
});
