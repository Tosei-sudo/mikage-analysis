// 3D マップ（src/map3d）の計算: 形の Z・標高の読み取り・地面の座標・高さの決め方・幕と立体・パネルの決め方。描くところは e2e。
import { describe, expect, it } from "vitest";
import WKT from "ol/format/WKT";
import type SimpleGeometry from "ol/geom/SimpleGeometry";
import { fromLonLat } from "ol/proj";
import { layoutValue, map3dOf, newLayout, panelOf, parseLayout } from "../../src/dash/model";
import { build, geometryOf } from "../../src/map/build";
import type { HeightSpec, LayerSpec } from "../../src/map/spec";
import { WORLD, lineBetween } from "../../src/map/world";
import { Faces, type P3, type Seg, area, cross, curtain, partsOf, split, surface } from "../../src/map3d/forms";
import { frameAt, tileBox, toLocal, toMap } from "../../src/map3d/frame";
import { R, type V3, axesAt, bend, bendOf, horizonAngle, strike, unbend } from "../../src/map3d/globe";
import { CELLS, Heights, demOf, heightIn, lercTop, onGrid, readBsq, sample, zoomFor } from "../../src/map3d/heights";
import { dropOf, riser, risesOf } from "../../src/map3d/rise";
import { parseNote } from "../../src/notes/note";
import { stDistanceKm, stIntersects } from "../../src/sql/geo";
import { esriWkt } from "../../src/sql/esri-read";

const spec = (patch: Partial<LayerSpec>): LayerSpec => ({
  name: "層", draw: "area", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category",
  size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true, ...patch,
});
const data = (columns: string[], rows: unknown[][]) => ({ columns, rows, at: 1, text: "SELECT" });

describe("形の Z", () => {
  it("Esri の形の Z を WKT に。Z のない形・すべて 0 の形（Z を使わないレイヤー）は今までどおり", () => {
    expect(esriWkt({ x: 139, y: 35, z: 120.12345 })).toBe("POINT Z (139 35 120.123)");
    expect(esriWkt({ x: 139, y: 35, z: 0 })).toBe("POINT (139 35)");
    expect(esriWkt({ x: 139, y: 35, z: "NaN" })).toBe("POINT (139 35)");
    expect(esriWkt({ hasZ: true, paths: [[[139, 35, 100], [139.1, 35, 200]]] })).toBe("LINESTRING Z (139 35 100, 139.1 35 200)");
    // 一部の頂点だけ Z がない: 前の頂点の Z
    expect(esriWkt({ paths: [[[139, 35], [139.1, 35, 200], [139.2, 35, null]]] })).toBe("LINESTRING Z (139 35 200, 139.1 35 200, 139.2 35 200)");
    expect(esriWkt({ rings: [[[0, 0, 5], [0, 1, 5], [1, 1, 5], [0, 0, 5]]] })).toBe("POLYGON Z ((0 0 5, 0 1 5, 1 1 5, 0 0 5))");
    expect(esriWkt({ rings: [[[0, 0, 0], [0, 1, 0], [1, 1, 0], [0, 0, 0]]] })).toBe("POLYGON ((0 0, 0 1, 1 1, 0 0))");
  });
  it("平面の地図・SQL の形の計算は、Z があっても同じ答え", () => {
    const [flat, tall] = ["LINESTRING (139 35, 139.1 35.1)", "LINESTRING Z (139 35 100, 139.1 35.1 250.5)"];
    const at = { kind: "wkt" as const, col: "SHAPE" };
    const g = (v: string, z?: boolean) => geometryOf(at, [v], () => 0, undefined, z) as SimpleGeometry;
    expect(g(tall).getFlatCoordinates()).toEqual(g(flat).getFlatCoordinates());
    expect(g(tall).getStride()).toBe(2);
    expect(g(tall, true).getStride()).toBe(3);
    expect(g(tall, true).getCoordinates()).toMatchObject([[expect.any(Number), expect.any(Number), 100], [expect.any(Number), expect.any(Number), 250.5]]);
    expect(stDistanceKm(tall, "POINT (139 36)")).toBe(stDistanceKm(flat, "POINT (139 36)"));
    expect(stIntersects("POLYGON Z ((139 35 9, 140 35 9, 140 36 9, 139 35 9))", "POINT Z (139.6 35.2 1500)")).toBe(1);
  });
  it("日付変更線で切る線は、切れ目の高さも間の値", () => {
    const [a, b] = [[...fromLonLat([179, 0]), 100], [...fromLonLat([-179, 0]), 300]];
    const c = lineBetween(a, b).getCoordinates() as number[][][];
    expect(c).toHaveLength(2);
    expect(c[0][1][2]).toBeCloseTo(200);
    expect(c[1][0][2]).toBeCloseTo(200);
  });
});

describe("標高", () => {
  it("設定ファイルの dem（MIKAGE のクイック幾何補正と同じ決まり）", () => {
    const url = "https://gis.example.jp/arcgis/rest/services/DEM/ImageServer";
    expect(demOf({ dem: url })).toMatchObject({ url, file: "", renderingRule: '{"rasterFunction":"None"}' });
    expect(demOf({ dem: { url: `${url}/?f=json`, geoidHeight: 37, renderingRule: "", mosaicRule: { ascending: true } } })).toMatchObject({ url, renderingRule: "", mosaicRule: '{"ascending":true}' });
    expect(demOf({ dem: "C:\\dem.tif" })).toMatchObject({ url: "", file: "C:\\dem.tif" });
    expect(demOf({ dem: "https://gis.example.jp/arcgis/rest/services/DEM/MapServer" })).toBeNull();
    for (const v of [undefined, null, {}, { dem: null }, { dem: 3 }]) expect(demOf(v as Record<string, unknown>)).toBeNull();
  });
  it("exportImage（bsq）: 値の並びと、値のある画素の印。値なしは 0", () => {
    const v = Float32Array.from([1, 2, 3, -9999, 5, -3.4e38, 7, 8, 9]);
    const buf = new Uint8Array(36 + 2);
    buf.set(new Uint8Array(v.buffer));
    buf.set([0b10111111, 0b10000000], 36);
    expect([...readBsq(buf.buffer, 3)]).toEqual([1, 0, 3, 0, 5, 0, 7, 8, 9]);
    expect([...readBsq(v.buffer as ArrayBuffer, 3)]).toEqual([1, 2, 3, 0, 5, 0, 7, 8, 9]);
    expect(() => readBsq(new ArrayBuffer(8), 3)).toThrow("標高の応答のサイズが不一致");
  });
  it("LERC のタイルで読むのは、Web メルカトルの普通の区切りのキャッシュだけ", () => {
    const lods = [0, 1, 2].map((level) => ({ level, resolution: WORLD / 256 / 2 ** level }));
    const info = { singleFusedMapCache: true, spatialReference: { wkid: 102100, latestWkid: 3857 }, tileInfo: { format: "LERC", rows: 256, cols: 256, origin: { x: -WORLD / 2, y: WORLD / 2 }, lods } };
    expect(lercTop(info)).toBe(2);
    expect(lercTop({ ...info, singleFusedMapCache: false })).toBeNull();
    expect(lercTop({ ...info, tileInfo: { ...info.tileInfo, format: "JPEG" } })).toBeNull();
    expect(lercTop({ ...info, tileInfo: { ...info.tileInfo, cols: 512 } })).toBeNull();
    expect(lercTop({ ...info, tileInfo: { ...info.tileInfo, spatialReference: { wkid: 4326 } } })).toBeNull();
  });
  it("格子: 256 四方のタイルは縁を延ばす・間は線形に・画素の大きさから段", () => {
    const v = Float32Array.from({ length: 256 * 256 }, (_x, i) => i % 256);
    const g = onGrid(v, 256, 256);
    expect([g[0], g[255], g[256]]).toEqual([0, 255, 255]);
    expect(sample(Float32Array.from([0, 10, 20, 30]), 2, 0.5, 0.5)).toBe(15);
    expect(zoomFor(WORLD / CELLS)).toBe(0);
    expect(zoomFor(30)).toBe(13);
    expect(zoomFor(0.5)).toBe(15);
  });
  it("地面のタイルは、読んだ 1 枚から切り出す（読める段より細かい所は間の値、同じ 1 枚は 1 度だけ読む）", async () => {
    const asked: string[] = [];
    // 西から東へ、世界の幅で 0〜1024 m
    const h = new Heights({ maxZ: 2, credit: "", read: async (z, x, y) => {
      asked.push(`${z}/${x}/${y}`);
      return Float32Array.from({ length: 257 * 257 }, (_v, i) => ((x + (i % 257) / 256) / 2 ** z) * 1024);
    } });
    expect([...(await h.grid(3, 4, 0, 65)).slice(0, 65)]).toEqual(Array.from({ length: 65 }, (_x, i) => 512 + 2 * i));
    const deep = await h.grid(5, 17, 0, 65);
    expect(deep[0]).toBe(544);
    expect(deep[64]).toBe(576);
    expect(asked).toEqual(["1/1/0", "2/2/0"]);
  });
  it("続けて読めなければ、それ以上は聞かずに平らな地面", async () => {
    let n = 0;
    const said: string[] = [];
    const h = new Heights({ maxZ: 10, credit: "", read: async () => { n++; throw new Error("届かない"); } }, (s) => said.push(s));
    for (let i = 0; i < 4; i++) expect(Math.max(...(await h.grid(8, i * 8, 0, 65)))).toBe(0);
    expect(n).toBe(4);
    expect(said[0]).toBe("標高の取得に失敗: 届かない");
  });
  it("地面の高さは、描いている三角形の上の値", () => {
    const h = new Float32Array(65 * 65);
    [h[0], h[1], h[65], h[66]] = [0, 10, 20, 100];
    expect(heightIn(h, 0.5, 0)).toBe(5);
    expect(heightIn(h, 0.5, 0.5)).toBe(15);
    expect(heightIn(h, 1, 1)).toBe(100);
  });
});

describe("座標", () => {
  it("真ん中のまわりは実際の m", () => {
    const [x, y] = fromLonLat([139, 35]) as [number, number];
    const f = frameAt(x, y);
    const [e] = toLocal(f, ...(fromLonLat([140, 35]) as [number, number]));
    expect(e / 91_190).toBeCloseTo(1, 2);
    expect(toMap(f, ...toLocal(f, x + 500, y - 700))).toEqual([expect.closeTo(x + 500, 5), expect.closeTo(y - 700, 5)]);
    expect(tileBox(1, 1, 0)).toEqual([0, 0, WORLD / 2, WORLD / 2]);
  });
});

describe("地球の丸み", () => {
  const k = Math.PI / 180;
  /** 地球の中心から見た位置（m）。 */
  const ecef = (lon: number, lat: number, z: number): V3 => [Math.cos(lat * k) * Math.cos(lon * k), Math.cos(lat * k) * Math.sin(lon * k), Math.sin(lat * k)].map((v) => v * (R + z)) as V3;
  const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const [lon0, lat0] = [138, 35];
  const f = frameAt(...(fromLonLat([lon0, lat0]) as [number, number]));
  const b = bendOf(f);
  /** 真ん中の東・北・上の向き。 */
  const own: V3[] = [[-Math.sin(lon0 * k), Math.cos(lon0 * k), 0], [-Math.sin(lat0 * k) * Math.cos(lon0 * k), -Math.sin(lat0 * k) * Math.sin(lon0 * k), Math.cos(lat0 * k)], ecef(lon0, lat0, 1 - R)];
  const flat = (lon: number, lat: number) => toLocal(f, ...(fromLonLat([lon, lat]) as [number, number]));
  const places = [-170, -60, 0, 100, 137.999, 138, 138.5, 179].flatMap((lon) => [-84, -50, 0, 34.9999, 35, 36, 80].flatMap((lat) => [0, 3000, 600_000].map((z) => [lon, lat, z])));

  it("平らな座標 → 球の上は、地球の中心から計算した位置と同じ（遠くも近くも 1 mm まで）。戻しても同じ", () => {
    const from = ecef(lon0, lat0, 0);
    for (const [lon, lat, z] of places) {
      const [x, y] = flat(lon, lat);
      const at = ecef(lon, lat, z).map((v, i) => v - from[i]) as V3;
      const got = bend(b, x, y, z);
      own.forEach((axis, i) => expect(Math.abs(got[i] - dot(at, axis))).toBeLessThan(1e-3));
      const back = unbend(b, got);
      // 経度は、ひと回り違ってもよい
      const turns = (back[0] - x) / (WORLD * f.k);
      expect(Math.abs(turns - Math.round(turns)) * WORLD * f.k).toBeLessThan(1e-3);
      expect(Math.abs(back[1] - y)).toBeLessThan(1e-3);
      expect(Math.abs(back[2] - z)).toBeLessThan(1e-3);
    }
  });
  it("その場の東・北・上の向き", () => {
    for (const [lon, lat] of places) {
      const { east, north, up } = axesAt(b, ...flat(lon, lat));
      const want: V3[] = [[-Math.sin(lon * k), Math.cos(lon * k), 0], [-Math.sin(lat * k) * Math.cos(lon * k), -Math.sin(lat * k) * Math.sin(lon * k), Math.cos(lat * k)], ecef(lon, lat, 1 - R)];
      [east, north, up].forEach((v, i) => own.forEach((axis, j) => expect(v[j]).toBeCloseTo(dot(want[i], axis), 9)));
    }
  });
  it("視線が海面に当たる所と、水平線までの角度", () => {
    expect(strike([0, 0, 1000], [0, 0, -1], 0)).toBeCloseTo(1000);
    expect(strike([0, 0, 1000], [0, 0, -1], 200)).toBeCloseTo(800);
    expect(strike([0, 0, 1000], [0, 0, 1], 0)).toBeNull();
    expect(strike([0, 0, 2e7], [1, 0, 0], 0)).toBeNull();
    // 高さ 100 m からの水平線は約 36 km
    expect((horizonAngle(100) * R) / 1000).toBeCloseTo(35.7, 0);
  });
  it("広い面は、辺の長さの上限まで分ける。となりの三角形と頂点が合う（隙間なし）", () => {
    const out = new Faces();
    surface(out, [[[0, 0, 0], [900, 0, 0], [900, 700, 90], [0, 700, 0], [0, 0, 0]]], 1, 1, 7, 250);
    let area2 = 0;
    const edges = new Map<string, number>();
    for (let i = 0; i < out.at.length; i += 9) {
      const p = [0, 3, 6].map((j) => out.at.slice(i + j, i + j + 3));
      area2 += Math.abs((p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]));
      p.forEach((a, j) => {
        const c = p[(j + 1) % 3];
        expect(Math.hypot(a[0] - c[0], a[1] - c[1])).toBeLessThanOrEqual(250);
        const key = [a, c].map((q) => q.join()).sort().join("|");
        edges.set(key, (edges.get(key) ?? 0) + 1);
      });
    }
    expect(area2 / 2).toBeCloseTo(900 * 700);
    // 1 つの三角形にしかない辺は、面の縁だけ
    for (const [key, n] of edges) {
      if (n === 2) continue;
      const [a, c] = key.split("|").map((q) => q.split(",").map(Number));
      expect((a[0] === c[0] && (a[0] === 0 || a[0] === 900)) || (a[1] === c[1] && (a[1] === 0 || a[1] === 700))).toBe(true);
    }
    expect(new Set(out.owner)).toEqual(new Set([7]));
  });
});

describe("高さの決め方", () => {
  const rise = (height: HeightSpec | undefined, columns: string[], rows: unknown[][], patch: Partial<LayerSpec> = {}) => {
    const s = spec({ ...patch, ...(height ? { height } : {}) });
    const d = data(columns, rows);
    const up = riser(s, d);
    return build(s, d, undefined, true).features.map((f) => up(f));
  };
  const LINE = "LINESTRING Z (139 35 100, 139.1 35 200)";
  const AREA = "POLYGON ((139 35, 139.1 35, 139.1 35.1, 139 35))";

  it("決めていなければ形の Z（海抜）。Z がなければ地面に貼る", () => {
    expect(rise(undefined, ["SHAPE"], [[LINE], [AREA], ["LINESTRING Z (139 35 0, 139.1 35 0)"]])).toEqual([{ base: "sea", drop: "wall", fade: 0.4, z: [100, 200], thick: null }, null, null]);
    expect(rise({ from: "none", base: "sea" }, ["SHAPE"], [[LINE]])).toEqual([null]);
  });
  it("補正・単位・基準・下ろし方", () => {
    expect(rise({ from: "z", base: "ground", add: -37, drop: "none", fade: 0.8 }, ["SHAPE"], [[LINE]])[0]).toEqual({ base: "ground", drop: "none", fade: 0.8, z: [63, 163], thick: null });
    expect(rise({ from: "z", base: "sea", unit: "ft" }, ["SHAPE"], [[LINE]])[0]!.z[0]).toBeCloseTo(30.48);
  });
  it("列の値: 点は 1 つの高さ、面は下限〜上限の立体。値のない行は貼る", () => {
    expect(rise({ from: "column", col: "高度", base: "sea" }, ["SHAPE", "高度"], [["POINT (139 35)", "1500"], ["POINT (139 35)", null]], { draw: "point" })).toEqual([{ base: "sea", drop: "posts", fade: 0.4, z: [1500], thick: null }, null]);
    const air: HeightSpec = { from: "column", col: "下限", top: "上限", base: "sea" };
    const got = rise(air, ["SHAPE", "下限", "上限"], [[AREA, 100, 300], [AREA, 300, 100], [AREA, null, 300], [AREA, 100, null]]);
    expect(got.map((r) => [r!.z[0], r!.thick])).toEqual([[100, 200], [100, 200], [0, 300], [100, null]]);
  });
  it("形の Z と厚みの列: Z を底にした立体", () => {
    const r = rise({ from: "z", top: "高さ", base: "sea" }, ["SHAPE", "高さ"], [["POLYGON Z ((139 35 10, 139.1 35 10, 139.1 35.1 20, 139 35 10))", 5]])[0]!;
    expect([r.z, r.thick, r.drop]).toEqual([[10, 10, 20, 10], 5, "none"]);
  });
  it("線（動き）は、前の位置の高さから次の位置の高さへ", () => {
    const r = rise({ from: "column", col: "高度", base: "sea" }, ["LON", "LAT", "T", "高度"], [[139, 35, "2026-01-01 00:00", 100], [139.1, 35, "2026-01-01 01:00", 300]],
      { draw: "track", place: { kind: "lonlat", lon: "LON", lat: "LAT" }, time: "T" }).filter(Boolean);
    expect(r[0]!.z).toEqual([100, 300]);
  });
  it("「地面まで下ろす」の既定と、その形で選べないもの", () => {
    expect([dropOf("line", undefined), dropOf("point", undefined), dropOf("area", undefined)]).toEqual(["wall", "posts", "none"]);
    expect([dropOf("line", "posts"), dropOf("point", "wall"), dropOf("area", "posts"), dropOf("line", "none")]).toEqual(["posts", "posts", "wall", "none"]);
  });
  it("設定の欄を出す形: 格子・ヒートマップ・サムネイルはなし、形のままは中身から", () => {
    expect(risesOf(spec({ draw: "grid" }), ["SHAPE"], [[AREA]])).toEqual([]);
    expect(risesOf(spec({}), ["SHAPE"], [[AREA], [LINE]])).toEqual(["area", "line"]);
    expect(risesOf(spec({ draw: "obs" }), ["SHAPE"], [])).toEqual(["point"]);
  });
});

describe("幕と立体", () => {
  const span = (at: number[], k: number) => { const v = at.filter((_x, i) => i % 3 === k); return [Math.min(...v), Math.max(...v)]; };
  const ring: P3[] = [[0, 0, 50], [10, 0, 50], [10, 10, 50], [0, 10, 50], [0, 0, 50]];

  it("幕は線から下端まで（同じ場所の上下は幕なし）", () => {
    const f = new Faces();
    curtain(f, [[0, 0, 100], [10, 0, 200], [10, 0, 300]], () => 5, 0.4, 7);
    expect(f.at).toHaveLength(18);
    expect(span(f.at, 2)).toEqual([5, 200]);
    expect(new Set(f.owner)).toEqual(new Set([7]));
  });
  it("面: 浮いた面・立体・地面まで。穴は開いたまま", () => {
    const hole: P3[] = [[4, 4, 50], [4, 6, 50], [6, 6, 50], [6, 4, 50], [4, 4, 50]];
    const flat = new Faces();
    surface(flat, [ring, hole], 1, 0.4, 0);
    let size = 0;
    for (let i = 0; i < flat.at.length; i += 9) size += Math.abs((flat.at[i + 3] - flat.at[i]) * (flat.at[i + 7] - flat.at[i + 1]) - (flat.at[i + 6] - flat.at[i]) * (flat.at[i + 4] - flat.at[i + 1])) / 2;
    expect(size).toBeCloseTo(96);
    const [solid, edges]: [Faces, Seg[]] = [new Faces(), []];
    area(solid, edges, [ring], { thick: 20, bottom: null, fade: 0.4, owner: 0 });
    expect(span(solid.at, 2)).toEqual([50, 70]);
    expect(edges.filter((e) => e.role === "edge")).toHaveLength(4);
    const down = new Faces();
    area(down, [], [ring], { thick: null, bottom: () => 3, fade: 0.4, owner: 0 });
    expect(span(down.at, 2)).toEqual([3, 50]);
  });
  it("立った面（壁）も三角形に", () => {
    const f = new Faces();
    surface(f, [[[0, 0, 0], [10, 0, 0], [10, 0, 8], [0, 0, 8], [0, 0, 0]]], 1, 1, 0);
    expect(f.at).toHaveLength(18);
  });
  it("地面からの高さの線は、短い区切りに", () => {
    const s = split([[0, 0, 0], [100, 0, 50]], 25);
    expect(s).toHaveLength(5);
    expect(s[2]).toEqual([50, 0, 25]);
    expect(split([[0, 0, 0], [1e6, 0, 0]], 1).length).toBeLessThanOrEqual(401);
  });
  it("視線が当たる三角形までの距離", () => {
    const t = [0, 0, 5, 10, 0, 5, 0, 10, 5];
    expect(cross([1, 1, 20], [0, 0, -1], t, 0)).toBe(15);
    expect(cross([9, 9, 20], [0, 0, -1], t, 0)).toBe(Infinity);
    expect(cross([1, 1, 20], [0, 0, 1], t, 0)).toBe(Infinity);
  });
  it("形の部分ごとの輪（高さは座標の順）", () => {
    const g = new WKT().readGeometry("MULTIPOLYGON (((0 0, 1 0, 1 1, 0 0)), ((5 5, 6 5, 6 6, 5 5)))") as SimpleGeometry;
    const got = partsOf(g, [1, 2, 3, 4, 5, 6, 7, 8], (x, y) => [x, y]);
    expect(got.map((p) => p[0].map((v) => v[2]))).toEqual([[1, 2, 3, 4], [5, 6, 7, 8]]);
  });
});

describe("パネルの決め方", () => {
  const view = { lon: 138.7, lat: 35.3, dist: 5000, az: 20, el: 30 };
  it("範囲の外の値は既定に", () => {
    expect(map3dOf({ up: 3, buildings: true, view })).toEqual({ up: 3, buildings: true, view });
    expect(map3dOf({ up: 9, buildings: 1, flat: "x", view: { ...view, el: 120 } })).toEqual({});
    expect(map3dOf(null)).toEqual({});
  });
  it("保存して開いても残る（地図のパネルには付かない）", () => {
    const height: HeightSpec = { from: "column", col: "下限", top: "上限", base: "ground", add: 5, drop: "wall", fade: 0.6 };
    const p = panelOf({ id: "m", kind: "map3d", title: "3D", x: 0, y: 0, w: 6, h: 6, lang: "sql", text: "SELECT 1", map: [spec({ height })], mapOpts: { popup: true, legend: true, base: "gsi" }, map3d: { up: 2, view } }, 0)!;
    expect(p).toMatchObject({ kind: "map3d", map3d: { up: 2, view }, mapOpts: { base: "gsi" } });
    expect(p.map[0].height).toEqual(height);
    const again = parseLayout(JSON.parse(JSON.stringify(layoutValue({ ...newLayout(), panels: [p] }))));
    expect(again.panels[0]).toMatchObject({ kind: "map3d", map3d: { up: 2, view } });
    expect(again.panels[0].map[0].height).toEqual(height);
    expect(panelOf({ id: "m", kind: "map", map3d: { up: 2 } }, 0)!.map3d).toBeUndefined();
  });
  it("高さの決め方は、分析ノートの層にも残る。おかしな値は落とす", () => {
    const note = (height: unknown) => parseNote(JSON.stringify({ format: "mikage-analysis-note", version: 1, entries: [{ lang: "sql", text: "SELECT 1", map: [{ ...spec({}), height }] }] })).entries[0].map![0].height;
    expect(note({ from: "z", base: "sea", add: -37 })).toEqual({ from: "z", base: "sea", add: -37 });
    expect(note({ from: "x" })).toBeUndefined();
    expect(note({ from: "z", base: "sky", fade: 3, drop: "up" })).toEqual({ from: "z", base: "sea" });
  });
});
