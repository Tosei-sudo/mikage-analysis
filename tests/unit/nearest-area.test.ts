// 左の「例」の「最寄りの関心地域」（builder.ts の nearestArea）: 総当たりと同じ答えになるか、列の名前、サーバーへ送る条件。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { examples } from "../../src/sql/builder";
import { Database, col, setSqlite } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import { stDistanceKm } from "../../src/sql/geo";
import { esriText, planOf } from "../../src/sql/plan";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});

const OBS = { id: "OBS_ID", kind: "KIND", imageTime: "IMAGE_TIME", deleted: "DELETED_AT" };
const AREA = { id: "NAMED_AREA_ID", name: "NAME", use: "AREA_USE", active: "ACTIVE" };
const table = (kind: string, title: string, roles: Record<string, string>): Table => ({ name: kind, title, kind, url: "", where: null, roles, spatial: null, columns: [] });
const of = (obs: Record<string, string> = OBS, area: Record<string, string> = AREA) =>
  examples([table("TBL_OBSERVATION", "観測記録", obs), table("TBL_NAMED_AREA", "地名のポリゴン", area)]).filter((x) => x.name.includes("最寄り"));
const box = (w: number, s: number, e: number, n: number) => `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;

type Row = (string | number | null)[];
function db(records: (d: Database) => Row[], areas: Row[]): Database {
  const d = new Database();
  d.add("TBL_OBSERVATION", [col("OBS_ID"), col("KIND"), col("IMAGE_TIME"), col("DELETED_AT"), col("SHAPE")], records(d));
  d.add("TBL_NAMED_AREA", [col("NAMED_AREA_ID"), col("NAME"), col("AREA_USE"), col("ACTIVE", "INTEGER"), col("SHAPE")], areas);
  return d;
}
const daysAgo = (d: Database, n: number) => String(d.run(`SELECT DATETIME(NOW(), '-${n} days')`).rows[0][0]);

describe("例: 最寄りの関心地域", () => {
  it("いちばん近い関心地域を 1 件ずつ。入れ子は内側、10 km より遠い・位置のない記録は空", () => {
    const [x] = of();
    expect(x.name).toBe("観測記録: 最寄りの関心地域（直近 30 日・10 km 以内）");
    const d = db((t) => [
      ["中", "船舶", daysAgo(t, 1), null, "POINT (139.65 35.28)"],
      ["入れ子", "船舶", daysAgo(t, 1), null, "POINT (139.665 35.265)"],
      ["近く", "船舶", daysAgo(t, 1), null, "POINT (139.75 35.28)"],
      ["遠い", "船舶", daysAgo(t, 1), null, "POINT (141 36)"],
      ["位置なし", "船舶", daysAgo(t, 1), null, null],
      ["削除済み", "船舶", daysAgo(t, 1), daysAgo(t, 0), "POINT (139.65 35.28)"],
      ["古い", "船舶", daysAgo(t, 40), null, "POINT (139.65 35.28)"],
    ], [
      ["NA-1", "東京湾", "地名", null, box(139.6, 35.2, 140, 35.65)],
      ["NA-2", "横須賀港", "関心地域", null, box(139.64, 35.26, 139.69, 35.31)],
      ["NA-3", "岸壁", "両方", 1, box(139.66, 35.262, 139.67, 35.27)],
      ["NA-4", "使わない地域", "関心地域", 0, box(139.74, 35.27, 139.76, 35.29)],
      ["NA-5", "用途なし", null, 1, box(140.9, 35.9, 141.1, 36.1)],
    ]);
    const r = d.run(`${x.sql}\nORDER BY OBS_ID`);
    expect(r.columns).toEqual(["OBS_ID", "KIND", "IMAGE_TIME", "NAMED_AREA_ID", "関心地域", "距離km", "SHAPE"]);
    const got = Object.fromEntries(r.rows.map((v) => [v[0], [v[3], v[4], v[5]]]));
    expect(got).toEqual({
      中: ["NA-2", "横須賀港", 0], 入れ子: ["NA-3", "岸壁", 0], 近く: ["NA-2", "横須賀港", expect.closeTo(5.5, 0)], 遠い: [null, null, null], 位置なし: [null, null, null],
    });
  });

  it("緯度で先に外しても、総当たりで測った答えと同じ（どの緯度・日付変更線の近くでも）", () => {
    let seed = 11;
    const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const areas: Row[] = [];
    const points: string[] = [];
    for (const [lon, lat] of [[139.7, 35.3], [20, 69], [-70, -53], [179.6, 10], [-179.7, 10]]) {
      for (let i = 0; i < 12; i++) {
        const [w, s] = [lon + next() * 0.4 - 0.2, lat + next() * 0.4 - 0.2];
        areas.push([`NA-${String(areas.length).padStart(3, "0")}`, `地域${areas.length}`, "関心地域", 1, box(w, s, w + next() * 0.1, s + next() * 0.1)]);
      }
      for (let i = 0; i < 40; i++) points.push(`POINT (${lon + next() * 0.8 - 0.4} ${lat + next() * 0.8 - 0.4})`);
    }
    const d = db((t) => points.map((p, i) => [`R-${i}`, "船舶", daysAgo(t, 1), null, p]), areas);
    const got = new Map(d.run(of()[0].sql).rows.map((v) => [v[0], v]));
    expect(got.size).toBe(points.length);
    let linked = 0;
    for (const [i, p] of points.entries()) {
      const all = areas.map((a) => ({ id: a[0], km: stDistanceKm(p, a[4])! }));
      const best = Math.min(...all.map((a) => a.km));
      const v = got.get(`R-${i}`)!;
      if (best > 10) { expect(v[3], p).toBeNull(); continue; }
      linked++;
      expect(all.find((a) => a.id === v[3])!.km, p).toBe(best);
      expect(v[5]).toBeCloseTo(best, 1);
    }
    expect(linked).toBeGreaterThan(80);
    expect(linked).toBeLessThan(points.length);
  });

  it("関心地域・有効・削除していない・直近 30 日の条件は、サーバーへ送る", () => {
    const plan = planOf(of()[0].sql, {}, new Map([["tbl_observation", ["TBL_OBSERVATION", null]], ["tbl_named_area", ["TBL_NAMED_AREA", null]]]))!;
    const types = new Map<string, [string, string]>([["image_time", ["IMAGE_TIME", "esriFieldTypeDate"]], ["deleted_at", ["DELETED_AT", "esriFieldTypeDate"]],
      ["area_use", ["AREA_USE", "esriFieldTypeString"]], ["active", ["ACTIVE", "esriFieldTypeSmallInteger"]]]);
    const sent = [...plan.parts.values()].flat().map((p) => esriText(p, types)[0]).join("\n");
    expect(sent).toMatch(/IMAGE_TIME >= TIMESTAMP '/);
    expect(sent).toMatch(/DELETED_AT IS NULL/);
    expect(sent).toMatch(/AREA_USE IN \('関心地域', ?'両方'\)/);
    expect(sent).toMatch(/ACTIVE IS NULL OR ACTIVE <> 0/);
  });

  it("列は設定ファイルの名前で。要る列がなければ出さず、なくてもよい列は抜く", () => {
    const [x] = of({ id: "記録番号", imageTime: "撮像" }, { id: "番号", name: "名" });
    const d = new Database();
    d.add("TBL_OBSERVATION", [col("記録番号"), col("撮像"), col("SHAPE")], [["R", daysAgo(d, 1), "POINT (0 0)"]]);
    d.add("TBL_NAMED_AREA", [col("番号"), col("名"), col("SHAPE")], [["N", "地域", box(-1, -1, 1, 1)]]);
    const r = d.run(x.sql);
    expect(r.columns).toEqual(["記録番号", "撮像", "番号", "関心地域", "距離km", "SHAPE"]);
    expect(r.rows[0].slice(2, 5)).toEqual(["N", "地域", 0]);
    expect(of({ id: "OBS_ID" })).toEqual([]);
    expect(of(OBS, { id: "NAMED_AREA_ID" })).toEqual([]);
    expect(examples([table("TBL_OBSERVATION", "観測記録", OBS)]).filter((y) => y.name.includes("最寄り"))).toEqual([]);
  });
});
