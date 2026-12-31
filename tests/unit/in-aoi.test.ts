// SQL の IN_AOI（src/sql/aoi.ts）: AOI の並びの読み方、重なり・まわり n km、AOI のまわりだけを ArcGIS から読むこと（答えは全部読んだときと同じ）。
import { afterEach, beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import * as cache from "../../src/sql/cache";
import { aoiBoxes, aoiLists, aoiMark, aoiParams, aoiReady, inAoi, located, mergeBoxes, setAoiFinder, setAoiLoader, splitAoi } from "../../src/sql/aoi";
import { AnalysisError, setSqlite } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import { parseShape, shapesIntersect } from "../../src/sql/geo";
import { type LocalReader, describe, prepareReads, readTables, runOn } from "../../src/sql/plan";
import { referenced, wantsShape } from "../../src/sql/text";
import { FakeEsri, FakeLayer } from "./helpers/fake-esri";

const box = (w: number, s: number, e: number, n: number) => `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
const AREAS: Record<string, string[]> = {
  横須賀港: [box(139.6, 35.2, 139.7, 35.35)], "NA-000101": [box(139.6, 35.2, 139.7, 35.35)], 舞鶴港: [box(135.3, 35.45, 135.4, 35.55)],
  "A,B": [box(10, 10, 11, 11)], 太平洋の端: [box(179.5, 10, 180.5, 11)], "個人:見張り場所": ["POINT (139.65 35.0)"], 形なし: [],
};

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});
beforeEach(() => {
  cache.clear();
  setAoiFinder((x) => (AREAS[x] ? { label: x, wkts: AREAS[x] } : ""));
});
afterEach(() => {
  setAoiFinder(null);
  setAoiLoader(null);
});

group("IN_AOI の値", () => {
  it("the list of areas", () => {
    expect(splitAoi("横須賀港, 舞鶴港、個人:見張り場所,,")).toEqual(["横須賀港", "舞鶴港", "個人:見張り場所"]);
    expect(splitAoi(`${box(1, 2, 3, 4)}, 横須賀港`)).toEqual([box(1, 2, 3, 4), "横須賀港"]);
  });

  it("overlap, around n km, no place, no list", () => {
    const [near, far] = ["POINT (139.65 35.3)", "POINT (139.65 35.36)"];
    expect(inAoi(near, "横須賀港")).toBe(1);
    expect(inAoi(far, "横須賀港")).toBe(0);
    expect(inAoi(far, "横須賀港", 2)).toBe(1); // 0.01 度 = 1.1 km
    expect(inAoi(far, "横須賀港", "1")).toBe(0);
    expect(inAoi(far, "舞鶴港, 横須賀港", "2")).toBe(1);
    expect(inAoi("POLYGON ((139 35, 139.6 35, 139.6 35.2, 139 35.2, 139 35))", "横須賀港")).toBe(1); // 角で触れる
    expect(inAoi(null, "横須賀港")).toBeNull();
    expect(inAoi("x", "横須賀港")).toBeNull();
    // 空の並びは指定なし。NULL の並びは答えなし
    expect(inAoi(null, " ")).toBe(1);
    expect(inAoi(near, null)).toBeNull();
    // 経度・緯度
    expect(inAoi(139.65, 35.3, "横須賀港")).toBe(1);
    expect(inAoi(139.65, 35.36, "横須賀港", 2)).toBe(1);
    expect(inAoi(139.65, 35.36, "横須賀港", null)).toBe(0);
    expect(inAoi(null, null, "横須賀港", 2)).toBeNull();
    // 描いた形・地点のまわり
    expect(inAoi(near, box(139, 35, 140, 36))).toBe(1);
    expect(inAoi("POINT (139.65 35.01)", "個人:見張り場所")).toBe(0);
    expect(inAoi("POINT (139.65 35.01)", "個人:見張り場所", 1.2)).toBe(1);
    // 「,」の入った名前・日付変更線
    expect(inAoi("POINT (10.5 10.5)", "A,B")).toBe(1);
    expect(inAoi("POINT (-179.7 10.5)", "太平洋の端")).toBe(1);
    expect(inAoi("POINT (179.7 10.5)", "太平洋の端")).toBe(1);
  });

  it("a name not found is an error, not an empty answer", () => {
    expect(() => inAoi("POINT (0 0)", "横須賀")).toThrow("該当する AOI なし: 横須賀");
    expect(() => inAoi("POINT (0 0)", "形なし")).toThrow("AOI に形なし: 形なし");
    expect(() => inAoi("POINT (0 0)", "横須賀港", "近く")).toThrow("IN_AOI の km");
    expect(() => inAoi("POINT (0 0)", "POLYGON ((1 2, 3")).toThrow("形の読み込みに失敗");
  });

  it("the areas a statement names, read before it runs", async () => {
    const sql = "SELECT * FROM T a WHERE IN_AOI(a.SHAPE, :AOI, :km) AND in_aoi(LON, LAT, '横須賀港, it''s') OR IN_AOI(SHAPE, a.NAME) OR IN_AOI(LON, LAT, :B, 2)";
    expect(aoiParams(sql)).toEqual({ list: ["AOI", "B"], km: ["km"] });
    expect(aoiLists(sql, { AOI: " 舞鶴港 ", B: "" })).toEqual({ lists: ["舞鶴港", "横須賀港, it's"], open: true });
    expect(aoiParams("SELECT 'IN_AOI(SHAPE, :x)' -- IN_AOI(SHAPE, :y)")).toEqual({ list: [], km: [] });
    let read = 0;
    setAoiLoader(async () => void read++);
    await aoiReady("SELECT 1");
    await aoiReady("SELECT * FROM T WHERE IN_AOI(SHAPE, :a)", { a: "" });
    await aoiReady(`SELECT * FROM T WHERE IN_AOI(SHAPE, '${box(1, 2, 3, 4)}')`);
    expect(read).toBe(0);
    await aoiReady("SELECT * FROM T WHERE IN_AOI(SHAPE, :a)", { a: "横須賀港" });
    await aoiReady("SELECT * FROM T WHERE IN_AOI(SHAPE, NAME)");
    expect(read).toBe(2);
  });
});

group("AOI を囲む四角", () => {
  it("boxes that touch become one, too many become larger ones", () => {
    expect(mergeBoxes([[0, 0, 1, 1], [5, 5, 6, 6], [1, 1, 2, 2], [2, 0, 3, 3]])).toEqual([[0, 0, 3, 3], [5, 5, 6, 6]]);
    const many = Array.from({ length: 900 }, (_v, i): [number, number, number, number] => [i % 30, Math.floor(i / 30), (i % 30) + 0.1, Math.floor(i / 30) + 0.1]);
    const few = mergeBoxes(many, 40);
    expect(few.length).toBeLessThanOrEqual(40);
    expect(many.every((b) => few.some((x) => x[0] <= b[0] && x[1] <= b[1] && x[2] >= b[2] && x[3] >= b[3]))).toBe(true);
    // 日付変更線をまたぐ AOI は、両側の四角に
    expect(aoiBoxes("太平洋の端", 0).map((b) => b.map((v) => Number(v.toFixed(1))))).toEqual([[179.5, 10, 180, 11], [-180, 10, -179.5, 11]]);
  });

  it("a mark in the condition becomes the geometry of the question", () => {
    const a = aoiMark([[1, 1, 2, 2]]);
    const b = aoiMark([[1.5, 1.5, 3, 3], [8, 8, 9, 9]]);
    const rings = (where: string, points = true) => {
      const q = located(where, points);
      return [q.where, q.geometry ? JSON.parse(q.geometry).rings.map((r: number[][]) => [Math.min(...r.map((p) => p[0])), Math.min(...r.map((p) => p[1])), Math.max(...r.map((p) => p[0])), Math.max(...r.map((p) => p[1]))]) : null];
    };
    expect(located("KIND = 'x'")).toEqual({ where: "KIND = 'x'" });
    expect(rings(a)).toEqual(["1=1", [[1, 1, 2, 2]]]);
    expect(rings(`(KIND = 'x') AND (${a}) AND N BETWEEN 1 AND 2`)).toEqual(["(KIND = 'x') AND (1=1) AND N BETWEEN 1 AND 2", [[1, 1, 2, 2]]]);
    expect(rings(`(${a}) AND (${b})`)).toEqual(["(1=1) AND (1=1)", [[1.5, 1.5, 2, 2]]]);
    expect(rings(`((${a} AND N = 1) OR (${b}))`)).toEqual(["((1=1 AND N = 1) OR (1=1))", [[1, 1, 3, 3], [8, 8, 9, 9]]]);
    // 面・線の行は、離れた 2 か所の両方に触れることがある: 狭いほうだけで絞る
    expect(rings(`(${a}) AND (${b})`, false)).toEqual(["(1=1) AND (1=1)", [[1, 1, 2, 2]]]);
    // OR のもう片方に位置の条件がない: 位置では絞れない
    expect(rings(`(${a} OR N = 1) AND M = 2`)).toEqual(["(1=1 OR N = 1) AND M = 2", null]);
    expect(rings(`(${a}) AND (${aoiMark([[5, 5, 6, 6]])})`)).toEqual(["1=0", null]);
    expect(rings(`(${a}) AND (${aoiMark([[5, 5, 5.5, 5.5]])})`, false)).toEqual(["(1=1) AND (1=1)", [[5, 5, 5.5, 5.5]]]);
    expect(located(a)).toMatchObject({ geometryType: "esriGeometryPolygon", spatialRel: "esriSpatialRelIntersects", inSR: "4326" });
    // 値の中の同じ文字は変えない
    expect(rings(`(${a}) AND NAME = 'MIKAGE_AOI(''1 1 2 2'')'`)[0]).toBe("(1=1) AND NAME = 'MIKAGE_AOI(''1 1 2 2'')'");
  });
});

// ---- 読み込み ------------------------------------------------------------------------------------

const [OBS, IMG] = ["https://example.com/arcgis/rest/services/Obs/FeatureServer/0", "https://example.com/arcgis/rest/services/Images/FeatureServer/0"];
const table = (name: string, url: string): Table => ({ name, title: name, kind: name, url, where: null, roles: {}, spatial: null, columns: [] });
const TABLES = [table("OBS", OBS), table("IMG", IMG), table("NOTE", OBS.replace("Obs", "Note"))];

/** 記録 400（点。日本のまわり）、画像 60（面）、メモ 80（位置なし）。 */
function server(): FakeEsri {
  const esri = new FakeEsri(true);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const obs = esri.addLayer(OBS, new FakeLayer({ OBS_ID: "esriFieldTypeString", KIND: "esriFieldTypeString", IMAGE_ID: "esriFieldTypeString", N: "esriFieldTypeInteger", LON: "esriFieldTypeDouble", LAT: "esriFieldTypeDouble" }, 50));
  for (let i = 0; i < 400; i++) {
    const [x, y] = i % 4 === 0 ? [139.55 + rnd() * 0.2, 35.15 + rnd() * 0.25] : [130 + rnd() * 15, 31 + rnd() * 12];
    obs.add({ OBS_ID: `o${i}`, KIND: "abc"[i % 3], IMAGE_ID: `i${i % 60}`, N: i % 10, LON: i % 17 ? x : null, LAT: i % 17 ? y : null }, i % 23 ? { x, y } : null);
  }
  const img = esri.addLayer(IMG, new FakeLayer({ IMAGE_ID: "esriFieldTypeString", SAT: "esriFieldTypeString" }, 50, true, "OBJECTID", "esriGeometryPolygon"));
  for (let i = 0; i < 60; i++) {
    const [x, y, d] = [i % 3 === 0 ? 139.4 + rnd() * 0.4 : 131 + rnd() * 12, i % 3 === 0 ? 35 + rnd() * 0.5 : 32 + rnd() * 9, 0.05 + rnd() * 0.3];
    img.add({ IMAGE_ID: `i${i}`, SAT: "PQ"[i % 2] }, { rings: [[[x, y], [x, y + d], [x + d, y + d], [x + d, y], [x, y]]] });
  }
  const note = esri.addLayer(TABLES[2].url, new FakeLayer({ OBS_ID: "esriFieldTypeString", TEXT: "esriFieldTypeString" }, 50, true, "OBJECTID", undefined as unknown as string));
  note.geometry = undefined as unknown as string;
  for (let i = 0; i < 80; i++) note.add({ OBS_ID: `o${i * 5}`, TEXT: `t${i % 7}` });
  return esri;
}

const uses = (sql: string): [Table, LocalReader | null][] => {
  const names = referenced(sql, TABLES.map((t) => t.name));
  return TABLES.filter((t) => names.includes(t.name)).map((t) => [{ ...t }, null]);
};

async function ask(esri: FakeEsri, sql: string, values: Record<string, unknown> = {}) {
  cache.clear();
  esri.asked = [];
  const client = esri.client();
  const reading = await prepareReads(client, uses(sql), sql, { values, shape: wantsShape(sql), countAll: true });
  const reads = await readTables(client, reading, { limit: 100_000 });
  return { reading, reads, answer: runOn(reads, sql, values), rows: Object.fromEntries(reads.map((r) => [r.table.name, r.rows.length])) };
}

/** 表をすべて読んだ答え。 */
async function whole(esri: FakeEsri, sql: string, values: Record<string, unknown> = {}) {
  const client = esri.client();
  const plain = uses(sql);
  const all = await Promise.all(plain.map(async ([t]) => {
    const q = `SELECT ${t.name === "NOTE" ? "*" : "*, SHAPE"} FROM ${t.name}`;
    const reading = await prepareReads(client, [[t, null]], q, { shape: true });
    return (await readTables(client, reading, { limit: 100_000 }))[0];
  }));
  return runOn(all, sql, values);
}

const GOOD: [sql: string, values?: Record<string, unknown>][] = [
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, '横須賀港')"],
  ["SELECT KIND, COUNT(*) FROM OBS WHERE IN_AOI(SHAPE, '横須賀港, 舞鶴港', 3) AND N > 2 GROUP BY 1 ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, :AOI, :km) = 1 ORDER BY 1", { AOI: "横須賀港", km: "5" }],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(LON, LAT, '横須賀港、舞鶴港', 1) AND KIND = 'a' ORDER BY 1"],
  ["SELECT o.OBS_ID, i.SAT FROM OBS o JOIN IMG i ON i.IMAGE_ID = o.IMAGE_ID WHERE IN_AOI(i.SHAPE, 'NA-000101') ORDER BY 1"],
  ["SELECT n.TEXT, COUNT(*) FROM NOTE n JOIN OBS o ON o.OBS_ID = n.OBS_ID WHERE IN_AOI(o.SHAPE, '横須賀港', 1) GROUP BY 1 ORDER BY 1"],
  ["WITH p AS (SELECT * FROM OBS WHERE N < 8) SELECT p.OBS_ID FROM p WHERE IN_AOI(p.SHAPE, '横須賀港') ORDER BY 1"],
  ["SELECT OBS_ID FROM (SELECT OBS_ID, SHAPE AS S, KIND FROM OBS) q WHERE IN_AOI(q.S, '舞鶴港', 40) AND KIND <> 'b' ORDER BY 1"],
  ["SELECT * FROM (SELECT OBS_ID AS ID, SHAPE AS S FROM OBS UNION ALL SELECT IMAGE_ID, SHAPE FROM IMG) WHERE IN_AOI(S, '横須賀港') ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE (IN_AOI(SHAPE, '横須賀港') AND KIND = 'a') OR IN_AOI(SHAPE, '舞鶴港', 20) ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, '横須賀港') AND IN_AOI(SHAPE, 'POLYGON ((139.6 35.2, 139.65 35.2, 139.65 35.3, 139.6 35.2))') ORDER BY 1"],
  ["SELECT o.OBS_ID, n.TEXT FROM OBS o LEFT JOIN NOTE n ON n.OBS_ID = o.OBS_ID WHERE IN_AOI(o.SHAPE, '横須賀港') ORDER BY 1, 2"],
  ["SELECT i.IMAGE_ID, COUNT(o.OBS_ID) FROM IMG i LEFT JOIN OBS o ON o.IMAGE_ID = i.IMAGE_ID AND IN_AOI(o.SHAPE, '横須賀港') GROUP BY 1 ORDER BY 1"],
  ["SELECT TEXT FROM NOTE WHERE OBS_ID IN (SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, '横須賀港')) ORDER BY 1"],
];
/** 離れた 2 つの AOI の両方に重なる画像（重なる所はない）。 */
const BOTH = "SELECT IMAGE_ID FROM IMG WHERE IN_AOI(SHAPE, '横須賀港') AND IN_AOI(SHAPE, 'POLYGON ((139.72 35.2, 139.75 35.2, 139.75 35.4, 139.72 35.2))') ORDER BY 1";
/** 位置では絞れない（答えは同じ）。 */
const PLAIN: [sql: string, values?: Record<string, unknown>][] = [
  ["SELECT OBS_ID FROM OBS WHERE NOT IN_AOI(SHAPE, '横須賀港') ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, '横須賀港') = 0 ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, '横須賀港') OR N = 3 ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, :AOI, :km) ORDER BY 1", { AOI: "", km: "" }],
  ["SELECT o.OBS_ID FROM OBS o LEFT JOIN IMG i ON i.IMAGE_ID = o.IMAGE_ID AND i.SAT = 'P' WHERE IN_AOI(i.SHAPE, :AOI) ORDER BY 1", { AOI: "" }],
  ["SELECT OBS_ID, IN_AOI(SHAPE, '横須賀港') AS I FROM OBS ORDER BY 1"],
  ["SELECT KIND, SUM(IN_AOI(SHAPE, '横須賀港', 2)) FROM OBS GROUP BY 1 ORDER BY 1"],
  ["SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, CASE WHEN N > 5 THEN '横須賀港' ELSE '舞鶴港' END) ORDER BY 1"],
];

group("AOI のまわりだけを読む", () => {
  it("the same answer as reading everything, with fewer rows", async () => {
    const esri = server();
    for (const [sql, values] of GOOD) {
      const got = await ask(esri, sql, values);
      const all = await whole(esri, sql, values);
      expect(got.answer.rows, sql).toEqual(all.rows);
      expect(all.rows.length, sql).toBeGreaterThan(0);
      const read = Object.values(got.rows).reduce((a, b) => a + b, 0);
      expect(read, sql).toBeLessThan(sql.includes("LEFT JOIN OBS") ? 200 : 170);
      if (!sql.includes("LON")) expect(esri.asked.some(([, f]) => f.geometry), sql).toBe(true);
      // 印のままサーバーへ送らない
      expect(esri.asked.some(([, f]) => JSON.stringify(f).includes("MIKAGE_AOI")), sql).toBe(false);
    }
    const both = await ask(esri, BOTH);
    expect(both.answer.rows).toEqual((await whole(esri, BOTH)).rows);
    expect(both.answer.rows.length).toBeGreaterThan(0);
    for (const [sql, values] of PLAIN) {
      const got = await ask(esri, sql, values);
      expect(got.answer.rows, sql).toEqual((await whole(esri, sql, values)).rows);
      expect(got.answer.rows.length, sql).toBeGreaterThan(0);
      expect(esri.asked.some(([, f]) => f.geometry), sql).toBe(false);
    }
  }, 60_000);

  it("a layer without paging, a server that refuses the geometry", async () => {
    const sql = "SELECT OBS_ID FROM OBS WHERE IN_AOI(SHAPE, '横須賀港') AND N > 1 ORDER BY 1";
    const esri = server();
    const want = (await ask(esri, sql)).answer.rows;
    esri.layers.get(OBS)!.pagination = false;
    const ids = await ask(esri, sql);
    expect(ids.answer.rows).toEqual(want);
    expect(ids.rows.OBS).toBeLessThan(120);
    esri.noGeometry = true;
    const all = await ask(esri, sql);
    expect(all.answer.rows).toEqual(want);
    expect(all.rows.OBS).toBe(400);
  });

  it("the plan in words, and a wrong name before anything is read", async () => {
    const esri = server();
    const { reading } = await ask(esri, "SELECT * FROM OBS WHERE IN_AOI(SHAPE, '横須賀港, 舞鶴港') AND N = 1 AND NOT IN_AOI(SHAPE, '個人:見張り場所', 1)");
    const words = describe(reading);
    expect(words).toContain("サーバーへ送る WHERE: (SHAPE が AOI を囲む四角（経度 139.60〜139.70・緯度 35.20〜35.35 ほか 1 か所）に重なる) AND (N = 1)");
    expect(words).toContain("NOT の中の IN_AOI");
    esri.asked = [];
    const sql = "SELECT * FROM OBS WHERE IN_AOI(SHAPE, '横須賀')";
    await expect(prepareReads(esri.client(), uses(sql), sql, { shape: true })).rejects.toThrow(new AnalysisError("該当する AOI なし: 横須賀"));
    expect(esri.asked).toEqual([]);
  });

  it("the rows within n km are always inside the boxes", () => {
    let seed = 11;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    for (let i = 0; i < 400; i++) {
      const [x, y, w, h, km] = [rnd() * 358 - 179, rnd() * 150 - 75, rnd() * 2, rnd() * 2, i % 3 ? rnd() * 80 : 0];
      const list = i % 2 ? box(x, y, x + w, y + h) : `LINESTRING (${x} ${y}, ${x + w} ${y + h})`;
      const boxes = aoiBoxes(list, km).map((b) => parseShape(box(...b))!);
      for (let k = 0; k < 20; k++) {
        const p: [number, number] = [Math.max(-180, Math.min(180, x + (rnd() - 0.3) * 4)), y + (rnd() - 0.3) * 4];
        const wkt = k % 2 ? `POINT (${p[0]} ${p[1]})` : box(p[0], p[1], Math.min(180, p[0] + 0.5), p[1] + 0.3);
        if (inAoi(wkt, list, km)) expect(boxes.some((b) => shapesIntersect(b, parseShape(wkt)!)), `${list} ${km} ${wkt}`).toBe(true);
      }
    }
  });
});
