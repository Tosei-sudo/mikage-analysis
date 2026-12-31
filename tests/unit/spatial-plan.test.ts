// 位置で結合する SQL（ST_INTERSECTS・ST_NEAR・ST_DISTANCE_KM）の読み方: 先に読んだ形のまわりだけを ArcGIS から読む。答えはいつも、
// 表をすべて読んだときと同じ（src/sql/tree.ts の位置の結合キー・cover.ts・plan.ts・shape-args.ts）。
import { beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import * as cache from "../../src/sql/cache";
import { located, nearMark } from "../../src/sql/aoi";
import { type Box, COVER_MAX, cover, fewer, outline } from "../../src/sql/cover";
import { Database, col, setSqlite } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import { nearShapes, parseShape, shapesIntersect, stDistanceKm, stIntersects, stNear } from "../../src/sql/geo";
import { type LocalReader, describe, prepareReads, readTables, runOn } from "../../src/sql/plan";
import { shapeArgsHeld } from "../../src/sql/shape-args";
import { referenced, wantsShape } from "../../src/sql/text";
import { FakeEsri, FakeLayer, within } from "./helpers/fake-esri";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
});
beforeEach(() => cache.clear());

let seed = 5;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const pick = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)];
const text = (pts: number[][]) => pts.map((p) => `${p[0]} ${p[1]}`).join(", ");
/** くぼみのある面（中心からの距離がまちまちの輪）。 */
const star = (x: number, y: number, r: number, n = 9): number[][] => {
  const pts = Array.from({ length: n }, (_v, k) => { const d = r * (0.25 + 0.75 * rnd()); return [x + d * Math.cos((-2 * Math.PI * k) / n), y + d * Math.sin((-2 * Math.PI * k) / n)]; });
  return [...pts, pts[0]];
};
const box = (w: number, s: number, e: number, n: number) => `POLYGON ((${w} ${s}, ${w} ${n}, ${e} ${n}, ${e} ${s}, ${w} ${s}))`;
/** (x, y) のあたりの形。 */
function wktAt(x: number, y: number, size: number): string {
  switch (Math.floor(rnd() * 6)) {
    case 0: case 1: return `POINT (${x} ${y})`;
    case 2: return `LINESTRING (${text([[x, y], [x + size * (rnd() - 0.5) * 3, y + size * rnd()], [x + size, y - size * rnd()]])})`;
    case 3: return `MULTIPOLYGON (((${text(star(x, y, size))})), ((${text(star(x + 2 * size, y, size / 2))})))`;
    case 4: return `POLYGON ((${text(star(x, y, size))}))`;
    default: return box(x, y, x + size * rnd(), y + size * rnd());
  }
}
const areaOf = (r: number[][]) => r.slice(1).reduce((n, p, i) => n + r[i][0] * p[1] - p[0] * r[i][1], 0) / 2;

group("形のまわりの四角", () => {
  it("km 以内にある形は、必ずどれかの四角に触れる", () => {
    let hits = 0;
    for (let i = 0; i < 500; i++) {
      const lat = pick([0, 35, 35, 60, -52, 78]) + rnd() * 4;
      const lon = pick([139, 139, 20, -120, 178.5, -179.5]) + rnd();
      const km = pick([0, 0, 1, 10, 60, 300]);
      const shapes = Array.from({ length: pick([1, 1, 3, 12, 220]) }, () => parseShape(wktAt(lon + (rnd() - 0.5) * 6, lat + (rnd() - 0.5) * 4, pick([0.01, 0.2, 2])))!);
      const points = i % 2 === 0;
      const boxes = cover(shapes, km, points);
      expect(boxes.length).toBeLessThanOrEqual(COVER_MAX);
      const sides = boxes.map((b) => parseShape(box(...b))!);
      for (let k = 0; k < 25; k++) {
        const [x, y] = [Math.max(-180, Math.min(180, lon + (rnd() - 0.5) * (8 + km / 20))), lat + (rnd() - 0.5) * (6 + km / 50)];
        const wkt = points ? `POINT (${x} ${y})` : pick([wktAt(Math.min(x, 178), y, pick([0.05, 1])), box(Math.min(x, 179), Math.min(y, 85), Math.min(x, 179) + 0.4, 89)]);
        const b = parseShape(wkt)!;
        if (b.box[0] < -180 || b.box[2] > 180 || !shapes.some((a) => nearShapes(a, b, km))) continue;
        hits++;
        expect(sides.some((s) => shapesIntersect(s, b)), `${km} km ${wkt}`).toBe(true);
      }
    }
    expect(hits).toBeGreaterThan(1000);
  });

  it("日付変更線を越える形は、線の両側に", () => {
    const over = parseShape(box(179.5, 10, 181, 11))!;
    const boxes = cover([over], 0);
    for (const [wkt, hit] of [["POINT (179.8 10.5)", true], ["POINT (-179.5 10.5)", true], [box(179.9, 10.5, 180.5, 10.6), true], ["POINT (178 10.5)", false]] as const) {
      expect(boxes.some((b) => shapesIntersect(parseShape(box(...b))!, parseShape(wkt)!)), wkt).toBe(hit);
    }
    expect(boxes.every(([w, , e]) => w >= -180 && e <= 180)).toBe(true);
    expect(cover([], 5)).toEqual([]);
  });

  it("細長い形・くぼんだ形は細かく、多い形は広がりの少ない組からまとめる", () => {
    const size = (boxes: Box[]) => boxes.reduce((n, [w, s, e, h]) => n + (e - w) * (h - s), 0);
    // 斜めの線: 外接の四角（100 平方度）でなく、線のまわりだけ
    expect(size(cover([parseShape("LINESTRING (130 30, 140 40)")!], 0))).toBeLessThan(6);
    // 離れた 2 つのまとまりの点 5,000: 間は読まない
    const dots = Array.from({ length: 5000 }, (_v, i) => parseShape(`POINT (${(i % 2 ? 139 : 129) + rnd()} ${(i % 2 ? 35 : 33) + rnd()})`)!);
    const boxes = cover(dots, 1, true);
    expect(boxes.length).toBeLessThanOrEqual(COVER_MAX);
    expect(size(boxes)).toBeLessThan(3);
    expect(fewer([[0, 0, 1, 1], [0.1, 0.1, 1.1, 1.1], [9, 9, 10, 10]], 2)).toEqual([[0, 0, 1.1, 1.1], [9, 9, 10, 10]]);
  });

  it("外形の輪は、四角の並びとちょうど同じ所を囲む（外側は時計回り・穴は反時計回り）", () => {
    for (let i = 0; i < 200; i++) {
      const n = 1 + Math.floor(rnd() * 14);
      const boxes = Array.from({ length: n }, (): Box => { const [w, s] = [Math.floor(rnd() * 8), Math.floor(rnd() * 8)]; return [w, s, w + 1 + Math.floor(rnd() * 3), s + 1 + Math.floor(rnd() * 3)]; });
      const rings = outline(boxes);
      let full = 0;
      for (let x = 0.5; x < 12; x++) {
        for (let y = 0.5; y < 12; y++) {
          const hit = boxes.some(([w, s, e, h]) => w < x && x < e && s < y && y < h);
          full += Number(hit);
          expect(within([x, y], rings)).toBe(hit);
        }
      }
      expect(-rings.reduce((k, r) => k + areaOf(r), 0)).toBeCloseTo(full, 6);
      for (const r of rings) {
        expect(r[0]).toEqual(r[r.length - 1]);
        for (let k = 1; k < r.length; k++) if (r[k][1] === r[k - 1][1]) expect(Math.abs(r[k][0] - r[k - 1][0])).toBeLessThanOrEqual(0.5);
      }
    }
    // 真ん中の空いた並び: 外側と穴
    const ring = outline([[0, 0, 3, 1], [0, 2, 3, 3], [0, 1, 1, 2], [2, 1, 3, 2]]);
    expect(ring.map((r) => Math.sign(areaOf(r))).sort()).toEqual([-1, 1]);
    expect(JSON.parse(located(nearMark([[1, 1, 2, 2]])).geometry).rings).toEqual([[[1, 2], [1.5, 2], [2, 2], [2, 1], [1.5, 1], [1, 1], [1, 2]]]);
  });
});

group("形の関数", () => {
  it("SQLite のメモリからじかに読んでも、文字に直して比べた答えと同じ", () => {
    const d = new Database();
    const shapes = Array.from({ length: 160 }, (_v, i) => (i % 19 === 0 ? null : i % 23 === 0 ? pick(["", "x", "POINT EMPTY", "形"]) : wktAt(139 + rnd() * 2, 35 + rnd() * 2, pick([0.02, 0.4]))));
    // 同じ長さで、終わりだけ・真ん中だけ違う形
    const long = text(star(139.5, 35.5, 0.3, 60));
    shapes.push(`POLYGON ((${long}))`, `POLYGON ((${long})) `, `POLYGON ((${long.slice(0, 700)}${Number(long[700]) >= 0 ? (Number(long[700]) + 1) % 10 : long[700]}${long.slice(701)}))`);
    d.add("T", [col("ID", "INTEGER"), col("S")], shapes.map((s, i) => [i, s]));
    const got = d.run("SELECT a.ID, b.ID, ST_INTERSECTS(a.S, b.S), ST_NEAR(a.S, b.S, 20), ST_DISTANCE_KM(a.S, b.S), ST_NEAR(b.S, a.S, '5'), ST_NEAR(a.S, b.S, 'x') FROM T a, T b").rows;
    expect(got.length).toBe(shapes.length ** 2);
    for (const [i, j, cross, near, km, five, none] of got) {
      const [a, b] = [shapes[i as number], shapes[j as number]];
      expect([cross, near, km, five, none]).toEqual([stIntersects(a, b), stNear(a, b, 20), stDistanceKm(a, b), stNear(b, a, 5), null]);
    }
    expect(d.run("SELECT ST_INTERSECTS(1, 2), ST_NEAR(NULL, 'POINT (1 1)', 3), ST_NEAR('POINT (1 1)', 'POINT (1 1)', NULL), ST_INTERSECTS('POINT (' || 1 || ' 2)', 'POINT (1 2)'), ST_NEAR('POINT (1 1)', 'POINT (1 1)', 3)").rows).toEqual([[null, null, null, 1, 1]]);
    // 動く形を何度問い直しても、溜め続けない
    d.run("WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 30000) SELECT SUM(ST_NEAR('POINT (' || (i / 1000.0) || ' 3)', 'POINT (1 1)', 5)) FROM n");
    expect(shapeArgsHeld()).toBeLessThan(20_001);
    d.close();
  });
});

// ---- 読み込み ------------------------------------------------------------------------------------

const S = "esriFieldTypeString";
const N = "esriFieldTypeInteger";
const url = (name: string) => `https://example.com/arcgis/rest/services/${name}/FeatureServer/0`;
const TABLES = ["OBS", "AREA", "IMG", "NOTE"].map((name): Table => ({ name, title: name, kind: name, url: url(name), where: null, roles: {}, spatial: null, columns: [] }));

const rings = (wkt: string) => parseShape(wkt)!.polys.map((p) => (areaOf(p[0]) > 0 ? [...p[0]].reverse() : p[0]));
/** 記録 700（点）、地域 620（くぼんだ面）、画像 640（四角）、メモ 90（位置なし）。1 ページは 40 行。part: そのうちの割合。 */
function server(part = 1): FakeEsri {
  seed = 77;
  const esri = new FakeEsri(true);
  const at = () => (rnd() < 0.5 ? [139 + rnd() * 1.5, 35 + rnd()] : [130 + rnd() * 14, 31 + rnd() * 12]);
  const obs = esri.addLayer(url("OBS"), new FakeLayer({ OBS_ID: S, KIND: S, N, IMAGE_ID: S }, 40));
  for (let i = 0; i < 700 * part; i++) { const [x, y] = at(); obs.add({ OBS_ID: `o${i}`, KIND: "abcde"[i % 5], N: i % 50, IMAGE_ID: `i${i % 640}` }, i % 29 ? { x, y } : null); }
  const area = esri.addLayer(url("AREA"), new FakeLayer({ AREA_ID: S, NAME: S, USE: S, M: N }, 40, true, "OBJECTID", "esriGeometryPolygon"));
  for (let i = 0; i < 620 * part; i++) { const [x, y] = at(); area.add({ AREA_ID: `a${i}`, NAME: `地域${i}`, USE: i % 40 === 0 ? "関心" : "地名", M: i % 31 }, i % 37 ? { rings: rings(`POLYGON ((${text(star(x, y, 0.05 + rnd() * 0.3))}))`) } : null); }
  const img = esri.addLayer(url("IMG"), new FakeLayer({ IMAGE_ID: S, SAT: S, D: N }, 40, true, "OBJECTID", "esriGeometryPolygon"));
  for (let i = 0; i < 640 * part; i++) { const [x, y] = at(); img.add({ IMAGE_ID: `i${i}`, SAT: "PQR"[i % 3], D: i % 60 }, { rings: rings(box(x, y, x + 0.1 + rnd() * 0.4, y + 0.1 + rnd() * 0.3)) }); }
  const note = esri.addLayer(url("NOTE"), new FakeLayer({ OBS_ID: S, TEXT: S }, 40, true, "OBJECTID", ""));
  for (let i = 0; i < 90 * part; i++) note.add({ OBS_ID: `o${i * 7}`, TEXT: `t${i % 7}` });
  return esri;
}

const uses = (sql: string): [Table, LocalReader | null][] => {
  const names = referenced(sql, TABLES.map((t) => t.name));
  return TABLES.filter((t) => names.includes(t.name)).map((t) => [{ ...t }, null]);
};
type Values = Record<string, unknown>;
async function ask(esri: FakeEsri, sql: string, values: Values = {}, fresh = true, cacheMinutes = 0) {
  if (fresh) cache.clear();
  esri.asked = [];
  const client = esri.client();
  const reading = await prepareReads(client, uses(sql), sql, { values, shape: wantsShape(sql), countAll: true, cacheMinutes });
  const reads = await readTables(client, reading, { limit: 100_000, cacheMinutes });
  return {
    reading, answer: runOn(reads, sql, values).rows, rows: Object.fromEntries(reads.map((r) => [r.table.name, r.rows.length])), notes: Object.fromEntries(reads.map((r) => [r.table.name, r.note])),
    sent: esri.asked.reduce((n, [u, f]) => n + (u.endsWith("/query") && f.returnCountOnly !== "true" ? esri.answer(u, f).features?.length ?? 0 : 0), 0),
  };
}
const read = new WeakMap<FakeEsri, Awaited<ReturnType<typeof readTables>>>();
/** 表をすべて読んだ答え。 */
async function whole(esri: FakeEsri, sql: string, values: Values = {}) {
  let all = read.get(esri);
  if (!all) read.set(esri, (all = (await Promise.all(TABLES.map(async (t) => {
    const client = esri.client();
    const reading = await prepareReads(client, [[{ ...t }, null]], `SELECT ${t.name === "NOTE" ? "*" : "*, SHAPE"} FROM ${t.name}`, { shape: true });
    return readTables(client, reading, { limit: 100_000 });
  }))).flat()));
  return runOn(all, sql, values).rows;
}

const HERE = "POLYGON ((139.2 35.2, 139.2 35.5, 139.6 35.5, 139.2 35.2))";
/** SQL と、読む行の数の上限（表ごと）。 */
const GOOD: [sql: string, most: Record<string, number>, values?: Values][] = [
  // 名前で選んだ地域に重なる画像（順は書いた順によらない）
  ["SELECT i.IMAGE_ID FROM IMG i JOIN AREA a ON ST_INTERSECTS(i.SHAPE, a.SHAPE) WHERE a.NAME = '地域7' ORDER BY 1", { AREA: 1, IMG: 85 }],
  ["SELECT i.IMAGE_ID FROM AREA a, IMG i WHERE a.NAME = '地域7' AND ST_INTERSECTS(a.SHAPE, i.SHAPE) = 1 ORDER BY 1", { AREA: 1, IMG: 85 }],
  ["SELECT a.NAME, COUNT(*) FROM AREA a JOIN OBS o ON ST_INTERSECTS(a.SHAPE, o.SHAPE) WHERE a.USE = '関心' GROUP BY 1 ORDER BY 1", { AREA: 16, OBS: 70 }],
  // LEFT JOIN: 右だけ絞る
  ["SELECT a.NAME, COUNT(o.OBS_ID) FROM AREA a LEFT JOIN OBS o ON ST_INTERSECTS(a.SHAPE, o.SHAPE) AND o.KIND <> 'b' WHERE a.USE = '関心' GROUP BY 1 ORDER BY 1", { AREA: 16, OBS: 70 }],
  // n km 以内・距離の列
  ["SELECT o.OBS_ID, a.AREA_ID, ROUND(ST_DISTANCE_KM(o.SHAPE, a.SHAPE), 1) FROM OBS o JOIN AREA a ON ST_NEAR(o.SHAPE, a.SHAPE, 10) WHERE o.N = 3 ORDER BY 1, 2", { OBS: 14, AREA: 145 }],
  ["SELECT o.OBS_ID, a.AREA_ID FROM OBS o JOIN AREA a ON ST_DISTANCE_KM(o.SHAPE, a.SHAPE) <= 10 WHERE o.N = 3 ORDER BY 1, 2", { OBS: 14, AREA: 145 }],
  ["SELECT o.OBS_ID, a.AREA_ID FROM OBS o JOIN AREA a ON :km > ST_DISTANCE_KM(o.SHAPE, a.SHAPE) WHERE o.N = 3 ORDER BY 1, 2", { OBS: 14, AREA: 145 }, { km: 10 }],
  ["SELECT o.OBS_ID, a.AREA_ID FROM OBS o JOIN AREA a ON ST_NEAR(o.SHAPE, a.SHAPE, :km) WHERE o.N = 3 ORDER BY 1, 2", { OBS: 14, AREA: 145 }, { km: "10" }],
  // 決まった形・描いた形
  ["SELECT IMAGE_ID FROM IMG WHERE ST_NEAR(SHAPE, 'POINT (139.7 35.3)', 8) ORDER BY 1", { IMG: 55 }],
  ["SELECT OBS_ID FROM OBS WHERE ST_INTERSECTS(:here, SHAPE) AND N < 40 ORDER BY 1", { OBS: 10 }, { here: HERE }],
  ["SELECT OBS_ID FROM OBS WHERE ST_DISTANCE_KM(SHAPE, 'POINT (139.7 35.3)') < 20 AND (ST_INTERSECTS(SHAPE, 'POINT (0 0)') OR ST_NEAR(SHAPE, 'POINT (139.6 35.4)', 10)) ORDER BY 1", { OBS: 15 }],
  // いちばん近い 1 件（「組み立て」の形）
  [`WITH n1 AS (SELECT * FROM OBS WHERE N = 3), n2 AS (SELECT * FROM AREA),
    n3 AS (SELECT a.*, b.NAME, ROUND(ST_DISTANCE_KM(a.SHAPE, b.SHAPE), 1) AS 距離km FROM n1 AS a LEFT JOIN n2 AS b ON b.AREA_ID = (SELECT x.AREA_ID FROM n2 AS x WHERE ST_NEAR(a.SHAPE, x.SHAPE, 5) ORDER BY ST_DISTANCE_KM(a.SHAPE, x.SHAPE), x.AREA_ID LIMIT 1))
    SELECT * FROM n3`, { OBS: 14, AREA: 85 }],
  // WITH・副問い合わせ・名前を変えた列を通って
  ["WITH p AS (SELECT OBS_ID AS ID, SHAPE AS S FROM OBS WHERE N = 4), q AS (SELECT * FROM (SELECT IMAGE_ID, SHAPE AS G, SAT FROM IMG) WHERE SAT = 'P') SELECT p.ID, q.IMAGE_ID FROM p JOIN q ON ST_INTERSECTS(p.S, q.G) ORDER BY 1, 2", { OBS: 14, IMG: 15 }],
  ["SELECT IMAGE_ID FROM IMG i WHERE EXISTS (SELECT 1 FROM OBS o WHERE o.N = 5 AND ST_INTERSECTS(o.SHAPE, i.SHAPE)) ORDER BY 1", { OBS: 14, IMG: 120 }],
  ["SELECT IMAGE_ID FROM IMG i WHERE i.D = 5 AND NOT EXISTS (SELECT 1 FROM OBS o WHERE ST_INTERSECTS(o.SHAPE, i.SHAPE)) ORDER BY 1", { IMG: 11, OBS: 70 }],
  ["SELECT i.IMAGE_ID, (SELECT COUNT(*) FROM OBS o WHERE ST_INTERSECTS(i.SHAPE, o.SHAPE)) FROM IMG i WHERE i.D = 5 ORDER BY 1", { IMG: 11, OBS: 70 }],
  // 副問い合わせの形と比べる
  ["SELECT OBS_ID FROM OBS WHERE ST_INTERSECTS(SHAPE, (SELECT SHAPE FROM AREA WHERE NAME = '地域7')) ORDER BY 1", { AREA: 1, OBS: 10 }],
  // 3 つの表・ほかの結合キーといっしょに
  ["SELECT a.NAME, o.OBS_ID, n.TEXT FROM AREA a JOIN OBS o ON ST_INTERSECTS(a.SHAPE, o.SHAPE) JOIN NOTE n ON n.OBS_ID = o.OBS_ID WHERE a.USE = '関心' ORDER BY 1, 2, 3", { AREA: 16, OBS: 70, NOTE: 10 }],
  ["SELECT i.IMAGE_ID, o.OBS_ID, a.AREA_ID FROM AREA a JOIN IMG i ON ST_INTERSECTS(a.SHAPE, i.SHAPE) JOIN OBS o ON ST_NEAR(o.SHAPE, i.SHAPE, 2) WHERE a.NAME IN ('地域7', '地域9') ORDER BY 1, 2, 3", { AREA: 2, IMG: 85, OBS: 180 }],
  ["SELECT i.IMAGE_ID FROM IMG i JOIN AREA a ON ST_INTERSECTS(i.SHAPE, a.SHAPE) JOIN AREA b ON ST_INTERSECTS(i.SHAPE, b.SHAPE) WHERE a.NAME = '地域7' AND b.USE = '関心' ORDER BY 1", { AREA: 17, IMG: 85 }],
  // 何も合わない側があれば、もう片方は読まない
  ["SELECT * FROM AREA a JOIN OBS o ON ST_INTERSECTS(a.SHAPE, o.SHAPE) WHERE a.NAME = 'なし'", { AREA: 0, OBS: 0 }],
];
/** 絞れない側・絞れない書き方（答えは同じ）: 表と、読む行の数。 */
const PLAIN: [sql: string, rows: Record<string, number>, values?: Values][] = [
  ["SELECT o.OBS_ID, a.NAME FROM OBS o LEFT JOIN AREA a ON ST_INTERSECTS(o.SHAPE, a.SHAPE) AND a.USE = '関心' ORDER BY 1, 2", { OBS: 700 }],
  ["SELECT o.OBS_ID FROM OBS o JOIN AREA a ON NOT ST_INTERSECTS(o.SHAPE, a.SHAPE) WHERE a.NAME = '地域7' ORDER BY 1", { OBS: 700 }],
  ["SELECT o.OBS_ID FROM OBS o JOIN AREA a ON ST_INTERSECTS(o.SHAPE, a.SHAPE) = 0 WHERE a.NAME = '地域7' ORDER BY 1", { OBS: 700 }],
  ["SELECT o.OBS_ID FROM OBS o JOIN AREA a ON ST_INTERSECTS(o.SHAPE, a.SHAPE) OR o.N = 3 WHERE a.NAME = '地域7' ORDER BY 1", { OBS: 700 }],
  ["SELECT o.OBS_ID FROM OBS o JOIN AREA a ON ST_DISTANCE_KM(o.SHAPE, a.SHAPE) > 300 WHERE a.NAME = '地域7' ORDER BY 1", { OBS: 700 }],
  ["SELECT o.OBS_ID, a.M FROM OBS o JOIN AREA a ON ST_NEAR(o.SHAPE, a.SHAPE, a.M) WHERE a.USE = '関心' ORDER BY 1, 2", { OBS: 700 }],
  ["SELECT OBS_ID FROM OBS WHERE NOT ST_NEAR(SHAPE, 'POINT (139.7 35.3)', 100) ORDER BY 1", { OBS: 700 }],
  // 文字の値との比較は、どの距離でも真（SQLite の決まり）
  ["SELECT COUNT(*) FROM OBS WHERE ST_DISTANCE_KM(SHAPE, 'POINT (139.7 35.3)') <= :km", { OBS: 700 }, { km: "10" }],
];

group("位置で結合する SQL の読み込み", () => {
  it("答えは全部読んだときと同じで、読む行は少ない", async () => {
    const esri = server();
    for (const [sql, most, values] of GOOD) {
      const got = await ask(esri, sql, values);
      const want = await whole(esri, sql, values);
      expect(got.answer, sql).toEqual(want);
      if (!sql.includes("なし")) expect(want.length, sql).toBeGreaterThan(0);
      for (const [name, n] of Object.entries(most)) expect(got.rows[name], `${name} ${sql}`).toBeLessThanOrEqual(n);
      // 同じ行を 2 度読まない・印のままサーバーへ送らない
      expect(got.sent, sql).toBe(Object.values(got.rows).reduce((a, b) => a + b, 0));
      expect(JSON.stringify(esri.asked), sql).not.toContain("MIKAGE_NEAR");
    }
    for (const [sql, rows, values] of PLAIN) {
      const got = await ask(esri, sql, values);
      expect(got.answer, sql).toEqual(await whole(esri, sql, values));
      expect(got.answer.length, sql).toBeGreaterThan(0);
      expect(got.rows, sql).toMatchObject(rows);
    }
  }, 60_000);

  it("でたらめに組み立てた SQL でも、答えは全部読んだときと同じ", async () => {
    const esri = server(0.3);
    const random = (() => { let k = 4242; return () => (k = (k * 48271) % 2147483647) / 2147483647; })();
    const one = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
    const near = (a: string, b: string) => one([
      `ST_INTERSECTS(${a}, ${b})`, `ST_INTERSECTS(${b}, ${a}) = 1`, `ST_NEAR(${a}, ${b}, ${one([0, 1, 5, 30])})`, `ST_DISTANCE_KM(${b}, ${a}) ${one(["<", "<="])} ${one([0, 3, 25])}`,
      `${one([2, 12])} >= ST_DISTANCE_KM(${a}, ${b})`, `ST_NEAR(${a}, ${b}, :km)`, `NOT ST_INTERSECTS(${a}, ${b})`, `(ST_NEAR(${a}, ${b}, 4) OR ${a.split(".")[0]}.OBJECTID < 9)`,
      `(ST_NEAR(${a}, ${b}, 4) AND ST_NEAR(${b}, 'POINT (139.7 35.4)', 60))`,
    ]);
    const some = { OBS: (a: string) => one([`${a}.N = 3`, `${a}.N < 2`, `${a}.KIND = 'a' AND ${a}.N < 9`]), AREA: (a: string) => one([`${a}.USE = '関心'`, `${a}.NAME = '地域9'`, `${a}.M = 4`]), IMG: (a: string) => one([`${a}.D = 3`, `${a}.D < 2`, `${a}.IMAGE_ID = 'i12'`]) };
    const names = ["OBS", "AREA", "IMG"] as const;
    let [less, filled] = [0, 0];
    for (let i = 0; i < 160; i++) {
      const [x, y, z] = [one(names), one(names), one(names)];
      const from = one([
        () => `SELECT a.OBJECTID, b.OBJECTID FROM ${x} a ${one(["JOIN", "JOIN", "LEFT JOIN"])} ${y} b ON ${near("a.SHAPE", "b.SHAPE")} WHERE ${some[x]("a")}`,
        () => `SELECT a.OBJECTID, b.OBJECTID FROM ${x} a, ${y} b WHERE ${near("a.SHAPE", "b.SHAPE")} AND ${some[y]("b")} AND ${one(["1 = 1", some[x]("a")])}`,
        () => `SELECT a.OBJECTID, b.OBJECTID FROM ${x} a LEFT JOIN ${y} b ON ${near("a.SHAPE", "b.SHAPE")} AND ${some[y]("b")} WHERE ${some[x]("a")}`,
        () => `SELECT a.OBJECTID, 0 FROM ${x} a WHERE ${one([some[x]("a"), "1 = 1"])} AND ${one(["EXISTS", "EXISTS", "NOT EXISTS"])} (SELECT 1 FROM ${y} b WHERE ${some[y]("b")} AND ${near("a.SHAPE", "b.SHAPE")})`,
        () => `SELECT a.OBJECTID, (SELECT b.OBJECTID FROM ${y} b WHERE ${near("a.SHAPE", "b.SHAPE")} ORDER BY ST_DISTANCE_KM(a.SHAPE, b.SHAPE), 1 LIMIT 1) FROM ${x} a WHERE ${some[x]("a")}`,
        () => `WITH p AS (SELECT OBJECTID AS ID, SHAPE AS G FROM ${x} WHERE ${some[x](x)}), q AS (SELECT OBJECTID AS ID, SHAPE AS G FROM ${y} UNION ALL SELECT -OBJECTID, SHAPE FROM ${z} WHERE ${some[z](z)}) SELECT p.ID, q.ID FROM p ${one(["JOIN", "LEFT JOIN"])} q ON ${near("p.G", "q.G").replace("p.OBJECTID", "p.ID")}`,
        () => `SELECT a.OBJECTID, c.OBJECTID FROM ${x} a JOIN ${y} b ON ${near("a.SHAPE", "b.SHAPE")} ${one(["JOIN", "LEFT JOIN"])} ${z} c ON ${near("b.SHAPE", "c.SHAPE")} AND ${some[z]("c")} WHERE ${some[x]("a")} AND ${some[y]("b")}`,
      ])();
      const sql = `SELECT DISTINCT * FROM (${from}) ORDER BY 1, 2`;
      const values = { km: one(["7", 7, "", "0"]) };
      const got = await ask(esri, sql, values);
      const want = await whole(esri, sql, values);
      expect(got.answer, `${JSON.stringify(values)} ${sql}`).toEqual(want);
      filled += Number(want.length > 0);
      less += Number(got.sent < 180);
    }
    expect(filled).toBeGreaterThan(90);
    expect(less).toBeGreaterThan(90);
  }, 60_000);

  it("位置の条件を断るサーバー・ページ送りのないレイヤーでも、答えは同じ", async () => {
    const esri = server();
    const [byName, , , , near] = GOOD;
    esri.noGeometry = true;
    const got = await ask(esri, byName[0]);
    expect(got.answer).toEqual(await whole(esri, byName[0]));
    expect(got.rows).toEqual({ AREA: 1, IMG: 640 });
    expect(got.notes.IMG).toContain("サーバーが位置の条件を拒否したため、位置では絞り込まずに読み込み");
    // 位置のほかの条件は、断られても効いたまま
    const kept = await ask(esri, `${byName[0].replace(" ORDER", " AND i.SAT = 'P' ORDER")}`);
    expect(kept.rows.IMG).toBe(214);
    esri.noGeometry = false;
    for (const layer of esri.layers.values()) layer.pagination = false;
    for (const [sql] of [byName, near]) expect((await ask(esri, sql)).answer).toEqual(await whole(esri, sql));
  });

  it("同じ問いは覚えた答えから。値を変えたら、その位置を読む", async () => {
    const esri = server();
    const sql = "SELECT i.IMAGE_ID FROM IMG i JOIN AREA a ON ST_INTERSECTS(i.SHAPE, a.SHAPE) WHERE a.NAME = :name ORDER BY 1";
    for (const [name, asks] of [["地域7", true], ["地域7", false], ["地域9", true], ["地域7", false]] as const) {
      const got = await ask(esri, sql, { name }, false, 5);
      expect(got.answer, name).toEqual(await whole(esri, sql, { name }));
      expect(got.sent > 0, name).toBe(asks);
    }
  });

  it("位置を使わない SQL は、位置の条件を送らない", async () => {
    const esri = server();
    await ask(esri, "SELECT o.OBS_ID, n.TEXT FROM OBS o JOIN NOTE n ON n.OBS_ID = o.OBS_ID WHERE o.N = 3");
    expect(esri.asked.every(([, form]) => form.geometry === undefined)).toBe(true);
  });

  it("読み込み計画と注記に、位置で絞ったことを書く", async () => {
    const esri = server();
    const sql = "SELECT i.IMAGE_ID, ST_DISTANCE_KM(i.SHAPE, a.SHAPE) FROM IMG i JOIN AREA a ON ST_NEAR(i.SHAPE, a.SHAPE, 10) WHERE a.NAME = '地域7'";
    const got = await ask(esri, sql);
    const text = describe(got.reading);
    expect(text).toContain("位置の結合キー: 先に読み込む AREA の SHAPE から 10 km 以内のみを読み込み");
    expect(text).not.toContain("MIKAGE_NEAR");
    expect(got.notes.IMG).toMatch(/位置の範囲 \d+ か所/);
    const fixed = await ask(esri, "SELECT IMAGE_ID FROM IMG WHERE ST_NEAR(SHAPE, 'POINT (139.7 35.3)', 8)");
    expect(describe(fixed.reading)).toContain("SHAPE が形の周囲を囲む四角（");
  });
});
