// 地図: 位置の列の見つけ方・層の形・格子・色・時刻・背景地図の設定。
import { describe, expect, it } from "vitest";
import { FOLLOW_NAME, autoLayer, carrySpec, columnRoles, missingColumns, named, type Followed, type LayerSpec } from "../../src/map/spec";
import { build, centerOf, radiusOf } from "../../src/map/build";
import { binPoints, latOf, mercatorScale } from "../../src/map/grid";
import { CATEGORY_SLOTS, OTHER, SEQUENTIAL, DIVERGING, HOTSPOT, EMERGING, categoryScale, divergingScale, emergingScale, hotspotScale, rgb, valueScale } from "../../src/map/colors";
import { histogram, timeOf, binWidth, DAY } from "../../src/map/time";
import { DEFAULT_BASE_MAPS, baseMapType, baseMapsOf, esriStyle, resolveUrl, rewritePmtiles } from "../../src/map/basemap";
import Polygon from "ol/geom/Polygon";
import { fromLonLat, getTransform, toLonLat, transformExtent } from "ol/proj";
import { tileScheme } from "../../src/map/tile-scheme";
import { tmForward, tmInverse, tmOfWkid, tmOfWkt } from "../../src/map/tm";
import { setZone } from "../../src/core/zone";

const spec = (patch: Partial<LayerSpec>): LayerSpec => ({
  name: "層", draw: "point", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category",
  size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.85, visible: true, ...patch,
});
const data = (columns: string[], rows: unknown[][]) => ({ columns, rows, at: 1, text: "SELECT" });

describe("実行し直した結果に、前の決め方を引き継ぐ", () => {
  const cols = ["KIND", "SCORE", "AT", "SHAPE"];
  const auto = spec({ name: FOLLOW_NAME, time: "AT", color: "KIND" });
  const had = (patch: Partial<LayerSpec> = {}): Followed => ({ spec: { ...auto, ...patch }, base: auto, draw: "point" });

  it("はじめては自動の決め方。変えたものは、列がある限り残す", () => {
    expect(carrySpec(null, auto, cols, true)).toEqual({ spec: auto, base: auto, draw: "point" });
    expect(carrySpec(had({ draw: "heat", weight: "SCORE", opacity: 0.4, name: "船" }), auto, cols, true).spec).toMatchObject({ draw: "heat", weight: "SCORE", opacity: 0.4, name: "船" });
  });

  it("なくなった列だけ自動に戻す。消した時刻・色は、消したまま", () => {
    const now = spec({ name: FOLLOW_NAME, color: "TYPE" });
    expect(carrySpec(had({ size: "SCORE" }), now, ["TYPE", "SHAPE"], true).spec).toMatchObject({ draw: "point", time: "", color: "TYPE", size: "" });
    expect(carrySpec(had({ time: "", color: "" }), auto, cols, true).spec).toMatchObject({ time: "", color: "" });
    // 前は自動で決まらなかった時刻は、列ができたら入れる
    const none = spec({ name: FOLLOW_NAME });
    expect(carrySpec({ spec: none, base: none, draw: "point" }, auto, cols, true).spec).toMatchObject({ time: "AT", color: "KIND" });
  });

  it("位置の列がなくなるか、形の種類が変わったら決め直す（自分で付けた名前は残す）。0 行の結果では決め直さない", () => {
    const lonlat = spec({ name: FOLLOW_NAME, place: { kind: "lonlat", lon: "X", lat: "Y" } });
    expect(carrySpec(had({ draw: "grid", name: "船" }), lonlat, ["X", "Y"], true).spec).toEqual({ ...lonlat, name: "船" });
    const area = spec({ name: FOLLOW_NAME, draw: "area" });
    expect(carrySpec(had(), area, cols, true).spec.draw).toBe("area");
    // 0 行では形の種類が分からない（点とみなされる）: 面のまま。次に行が出たときも面
    const empty = carrySpec({ spec: area, base: area, draw: "area" }, spec({ name: FOLLOW_NAME }), cols, false);
    expect(empty).toMatchObject({ spec: { draw: "area" }, draw: "area" });
    expect(carrySpec(empty, area, cols, true).spec.draw).toBe("area");
  });

  it("変えていなければ、変えていないまま（base と同じ）。仮の名前は、渡すときに題に替える", () => {
    const next = carrySpec(had(), spec({ name: FOLLOW_NAME, color: "TYPE" }), ["TYPE", "SHAPE"], true);
    expect(next.spec).toEqual(next.base);
    expect(named(auto, "船の一覧").name).toBe("船の一覧");
    expect(named(auto, "").name).toBe(FOLLOW_NAME);
    expect(named(spec({ name: "港" }), "船の一覧").name).toBe("港");
  });
});

describe("位置の列を見つける", () => {
  it("SHAPE の WKT・経度と緯度・地域の ID・時刻", () => {
    const r = columnRoles(["OBJECTID", "SHAPE", "LON", "LAT", "NAMED_AREA_ID", "IMAGE_TIME", "KIND"], [
      [1, "POINT (139.7 35.6)", 139.7, 35.6, "NA-1", "2026-11-01 09:00:00", "船"],
      [2, "POINT (139.8 35.5)", 139.8, 35.5, "NA-2", "2026-11-02 09:00:00", "車"],
    ]);
    expect(r.wkt).toEqual(["SHAPE"]);
    expect(r.lon).toEqual(["LON"]);
    expect(r.lat).toEqual(["LAT"]);
    expect(r.area).toEqual(["NAMED_AREA_ID"]);
    expect(r.time).toEqual(["IMAGE_TIME"]);
    expect(r.text).toContain("KIND");
  });

  it("0 件の答え・先頭が空の列: 名前と、空でない値で見る（「位置の列なし」と言わない）", () => {
    const none = columnRoles(["OBJECTID", "SHAPE", "KIND"], []);
    expect(none.wkt).toEqual(["SHAPE"]);
    expect(typeof autoLayer("層", ["OBJECTID", "SHAPE", "KIND"], [])).not.toBe("string");
    const late = columnRoles(["SHAPE", "KIND"], [...Array.from({ length: 300 }, () => [null, "船"]), ["POINT (139.7 35.6)", "船"]]);
    expect(late.wkt).toEqual(["SHAPE"]);
  });

  it("面の WKT は面の層、点は点の層で、時刻と種類の色を選ぶ", () => {
    const rows = [["POLYGON ((139 35, 140 35, 140 36, 139 35))", 3, "港"], ["POLYGON ((139 35, 139.5 35, 139.5 35.5, 139 35))", 5, "島"]];
    const a = autoLayer("面", ["SHAPE", "N", "KIND"], rows) as LayerSpec;
    expect(a.draw).toBe("area");
    expect(a.color).toBe("N");
    expect(a.colorMode).toBe("value");
    const p = autoLayer("点", ["SHAPE", "AT", "KIND"], [["POINT (139 35)", "2026-11-01 00:00:00", "船"], ["POINT (139.1 35)", "2026-11-02 00:00:00", "車"]]) as LayerSpec;
    expect(p).toMatchObject({ draw: "point", time: "AT", color: "KIND", colorMode: "category" });
  });

  it("経度・緯度、地域の ID でも作り、位置がなければ理由を返す", () => {
    expect(autoLayer("x", ["経度", "緯度"], [[139.7, 35.6]])).toMatchObject({ place: { kind: "lonlat", lon: "経度", lat: "緯度" } });
    expect(autoLayer("x", ["NAMED_AREA_ID", "N"], [["NA-1", 2]])).toMatchObject({ draw: "area", place: { kind: "area", col: "NAMED_AREA_ID" } });
    expect(autoLayer("x", ["NAME", "N"], [["a", 1]])).toMatch(/位置の列なし/);
  });

  it("使えない列を言う（ノートを別の結果で開いたとき）", () => {
    expect(missingColumns(spec({ time: "AT", color: "KIND" }), ["SHAPE", "AT"])).toEqual(["KIND"]);
    expect(missingColumns(spec({ place: { kind: "lonlat", lon: "X", lat: "Y" } }), ["X", "Y"])).toEqual([]);
  });
});

describe("層の形", () => {
  it("点: 読めない位置は数え、面は代表の点にする", () => {
    const b = build(spec({}), data(["SHAPE"], [["POINT (139.7 35.6)"], ["POLYGON ((139 35, 140 35, 140 36, 139 36, 139 35))"], ["壊れた"], [null]]));
    expect(b.features).toHaveLength(2);
    expect(b.skipped).toBe(2);
    expect(b.features[1].getGeometry()!.getType()).toBe("Point");
    const [lon, lat] = toLonLat((b.features[0].getGeometry() as never as { getCoordinates: () => number[] }).getCoordinates());
    expect(lon).toBeCloseTo(139.7, 6);
    expect(lat).toBeCloseTo(35.6, 6);
  });

  it("線（動き）: 個体ごとに時刻の順につなぎ、間が空いたところは点線", () => {
    const rows: unknown[][] = [];
    const t = (h: number) => `2026-11-01 ${String(h).padStart(2, "0")}:00:00`;
    for (const h of [3, 0, 1, 2, 20]) rows.push(["A", 139 + h * 0.01, 35, t(h)]);
    rows.push(["B", 140, 35, t(5)], ["B", 140.1, 35, t(6)]);
    const b = build(spec({ draw: "track", place: { kind: "lonlat", lon: "X", lat: "Y" }, time: "AT", group: "ID" }), data(["ID", "X", "Y", "AT"], rows));
    const segs = b.features.filter((f) => f.get("seg"));
    expect(segs).toHaveLength(5); // A: 4, B: 1
    expect(segs.filter((f) => f.get("gap"))).toHaveLength(1); // 3 時 → 20 時
    expect(b.features.filter((f) => f.get("vertex"))).toHaveLength(7);
    const first = segs[0];
    expect(first.get("t0")).toBe(timeOf(t(0)));
    expect(first.get("t")).toBe(timeOf(t(1)));
    expect(b.timeRange).toEqual([timeOf(t(0)), timeOf(t(20))]);
  });

  it("線（2 点）とヒートマップ・格子の点", () => {
    const rows = [["POINT (139 35)", "POINT (140 36)", 2], ["POINT (139 35)", null, 1]];
    const pair = build(spec({ draw: "pair", place2: { kind: "wkt", col: "TO" } }), data(["SHAPE", "TO", "W"], rows));
    expect(pair.features).toHaveLength(1);
    expect(pair.skipped).toBe(1);
    const heat = build(spec({ draw: "heat", weight: "W" }), data(["SHAPE", "TO", "W"], rows));
    expect(heat.points.map((p) => p[3])).toEqual([2, 1]);
  });

  it("地域の ID: 読んだ地域の形を使う", () => {
    const g = new Polygon([[fromLonLat([139, 35]), fromLonLat([140, 35]), fromLonLat([140, 36]), fromLonLat([139, 35])]]);
    const b = build(spec({ draw: "area", place: { kind: "area", col: "AREA" } }), data(["AREA"], [["NA-1"], ["NA-9"], ["地域:NA-1"]]), new Map([["NA-1", g]]));
    expect(b.features).toHaveLength(2);
    expect(b.skipped).toBe(1);
    expect(b.features[0].getGeometry()).not.toBe(g); // 写しを使う（地域の形は層どうしで共有）
  });

  it("大きさの列で半径を変える", () => {
    expect(radiusOf(null, [0, 10])).toBe(5);
    expect(radiusOf(0, [0, 10])).toBe(3);
    expect(radiusOf(10, [0, 10])).toBe(14);
    expect(radiusOf(5, [5, 5])).toBe(7);
  });

  it("代表の点: 面は内側", () => {
    const u = new Polygon([[[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10], [0, 0]]]);
    const [x, y] = centerOf(u);
    expect(u.intersectsCoordinate([x, y])).toBe(true);
  });
});

describe("格子", () => {
  it("同じ格子の点をまとめ、件数・合計・平均", () => {
    const at = (lon: number, lat: number) => fromLonLat([lon, lat]) as [number, number];
    const pts: [number, number, number, number][] = [
      [...at(139.7, 35.6), 0, 2], [...at(139.7001, 35.6001), 1, 4], [...at(140.5, 36.5), 2, 10],
    ];
    for (const shape of ["hex", "square"] as const) {
      const count = binPoints(pts, 1, shape, "count");
      expect(count).toHaveLength(2);
      expect(count.map((c) => c.value).sort()).toEqual([1, 2]);
      const both = count.find((c) => c.count === 2)!;
      expect(both.rows.sort()).toEqual([0, 1]);
      expect(binPoints(pts, 1, shape, "sum").map((c) => c.value).sort((a, b) => a - b)).toEqual([6, 10]);
      expect(binPoints(pts, 1, shape, "mean").map((c) => c.value).sort((a, b) => a - b)).toEqual([3, 10]);
      expect(both.ring.length).toBe(shape === "hex" ? 7 : 5);
    }
  });

  it("点は自分の六角形の中に入る", () => {
    for (let i = 0; i < 200; i++) {
      const p = fromLonLat([139 + Math.random(), 35 + Math.random()]) as [number, number];
      const [cell] = binPoints([[p[0], p[1], i, 1]], 2, "hex", "count");
      expect(new Polygon([cell.ring]).intersectsCoordinate(p)).toBe(true);
    }
  });

  it("セルの大きさは地面の km（緯度で直す）", () => {
    expect(mercatorScale(0)).toBeCloseTo(1);
    expect(mercatorScale(60)).toBeCloseTo(2);
    expect(latOf(fromLonLat([0, 35])[1])).toBeCloseTo(35);
    const y = fromLonLat([0, 60])[1];
    const [cell] = binPoints([[0, y, 0, 1]], 1, "square", "count");
    expect(cell.ring[1][0] - cell.ring[0][0]).toBeCloseTo(2000, 0);
  });

  it("大きさが 0 や点なしは空", () => {
    expect(binPoints([], 1, "hex", "count")).toEqual([]);
    expect(binPoints([[0, 0, 0, 1]], 0, "hex", "count")).toEqual([]);
  });
});

describe("色", () => {
  it("種類: 多い順の 3 つに色、ほかはその他（灰色）", () => {
    const vals = ["a", "a", "a", "b", "b", "c", "d", null];
    const s = categoryScale(vals);
    expect(CATEGORY_SLOTS).toBe(3);
    expect(s.legend.map(([, t]) => t)).toEqual(["a", "b", "c", "その他（1 種類）・値なし"]);
    expect(s.color(null)).toBe(OTHER);
    expect(categoryScale(["x", "y"]).legend.map(([, t]) => t)).toEqual(["x", "y"]);
    expect(s.color("d")).toBe(OTHER);
    expect(s.color("a")).not.toBe(s.color("b"));
  });

  it("値: 5 段、整数なら区切りも整数", () => {
    const s = valueScale(Array.from({ length: 100 }, (_x, i) => i + 1));
    expect(s.legend).toHaveLength(5);
    expect(s.color(1)).toBe(SEQUENTIAL[0]);
    expect(s.color(100)).toBe(SEQUENTIAL[4]);
    expect(s.legend[0][1]).toMatch(/^1 〜 \d+$/);
    const small = valueScale([1, 1, 2, 3]);
    expect(small.legend.every(([, t]) => !t.includes("."))).toBe(true);
    expect(small.color(1)).toBe(SEQUENTIAL[0]);
    expect(small.color(3)).toBe(SEQUENTIAL[4]);
    expect(valueScale([5, 5]).legend).toEqual([[SEQUENTIAL[2], "5"]]);
    expect(valueScale(["x"]).color("x")).toBe(OTHER);
  });

  it("正負: 0 のまわりは灰色、向きで青と赤", () => {
    const s = divergingScale([-10, -5, 0, 5, 10]);
    expect(s.color(0)).toBe(DIVERGING[2]);
    expect(s.color(-10)).toBe(DIVERGING[0]);
    expect(s.color(10)).toBe(DIVERGING[4]);
    expect(s.color(4)).toBe(DIVERGING[3]);
  });

  it("色の値（短い 16 進も）", () => {
    expect(rgb("#fff")).toEqual([255, 255, 255]);
    expect(rgb("#257de0")).toEqual([0x25, 0x7d, 0xe0]);
    expect(rgb("rgba(1, 2, 3, 0.5)")).toEqual([1, 2, 3]);
  });
});

describe("時刻", () => {
  it("結果の日時の文字（時刻の表示の時刻: 日本時間・UTC）・ISO・エポック", () => {
    expect(timeOf("2026-11-01 09:30:00")).toBe(Date.UTC(2026, 10, 1, 0, 30));
    expect(timeOf("2026-11-01")).toBe(Date.UTC(2026, 9, 31, 15));
    setZone("utc");
    expect(timeOf("2026-11-01 09:30:00")).toBe(Date.UTC(2026, 10, 1, 9, 30));
    setZone("jst");
    expect(timeOf("2026-11-01T00:00:00Z")).toBe(Date.UTC(2026, 10, 1));
    expect(timeOf(1793404800000)).toBe(1793404800000);
    expect(timeOf(1793404800)).toBe(1793404800000);
    expect(timeOf("きのう")).toBeNull();
    expect(timeOf(null)).toBeNull();
  });

  it("帯の度数", () => {
    expect(binWidth(30 * DAY)).toBe(DAY / 2);
    expect(binWidth(90 * DAY)).toBe(2 * DAY);
    expect(binWidth(1000)).toBe(60000);
    const lo = new Date(2026, 10, 1).getTime();
    const h = histogram([lo, lo + 1000, lo + 2 * DAY], lo, lo + 2 * DAY);
    expect(h.width).toBeLessThanOrEqual(DAY);
    expect(h.counts.reduce((a, b) => a + b)).toBe(3);
  });
});

describe("背景地図（MIKAGE の baseMaps・defaultBaseMap と同じ）", () => {
  it("書かなければ決まった一覧で、はじめはなし", () => {
    expect(baseMapsOf({})).toEqual({ list: DEFAULT_BASE_MAPS, initial: "" });
    expect(baseMapsOf(null).list.map((b) => b.id)).toEqual(["gsi-std", "gsi-pale", "gsi-photo", "gsi-vector", "osm", "esri-osm"]);
  });

  it("種類は URL から、読めないものは理由とともに外す", () => {
    const problems: string[] = [];
    const { list, initial } = baseMapsOf({
      baseMaps: [
        { id: "a", url: "https://t/{z}/{x}/{y}.png" },
        { id: "b", label: "ベクトル", url: "https://t/{z}/{x}/{y}.pbf" },
        { id: "c", url: "https://s/style.json" },
        { id: "d", url: "https://s/arcgis/rest/services/X/VectorTileServer", style: "https://s/root.json", maxZoom: 20 },
        { id: "a", url: "https://dup" },
        { id: "e", url: "ftp://x" },
        { id: "f", url: "https://x", type: "wms" },
        "x",
      ],
      defaultBaseMap: "c",
    }, problems);
    expect(list.map((b) => [b.id, b.type, b.maxZoom])).toEqual([["a", "xyz", 18], ["b", "mvt", 14], ["c", "style", 18], ["d", "esri", 20]]);
    expect(list[3].style).toBe("https://s/root.json");
    expect(initial).toBe("c");
    expect(problems).toHaveLength(4);
    expect(baseMapsOf({ baseMaps: [], defaultBaseMap: "zz" }, problems).initial).toBe("");
    expect(baseMapType("https://s/VectorTileServer/")).toBe("esri");
  });

  it("相対 URL はページを http で開いたときだけ", () => {
    expect(resolveUrl("./tiles/{z}/{x}/{y}.png", "http://127.0.0.1:8000/analysis/index.html?t=1")).toBe("http://127.0.0.1:8000/analysis/tiles/{z}/{x}/{y}.png");
    expect(resolveUrl("./tiles/a.png", "file:///C:/x/index.html")).toBeNull();
    expect(resolveUrl("//host/a", "file:///x")).toBe("https://host/a");
  });

  it("地理院の PMTiles は {z}/{x}/{y} のタイルに、知らない PMTiles は読めないと言う", () => {
    const style = { sources: { v: { type: "vector", url: "pmtiles://https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles" }, w: { type: "vector", url: "pmtiles://https://x/a.pmtiles" } } } as never;
    expect(rewritePmtiles(style)).toEqual(["https://x/a.pmtiles"]);
    expect((style as { sources: Record<string, { tiles?: string[]; url?: string }> }).sources.v).toEqual({ type: "vector", tiles: ["https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/{z}/{x}/{y}.pbf"] });
  });

  it("ArcGIS のスタイルの読み先をサーバーのタイルに", () => {
    const s = esriStyle({ sources: { esri: { type: "vector", url: "../../" } } }, { tiles: ["tile/{z}/{y}/{x}.pbf"], tileInfo: { lods: new Array(16) } }, "https://s/arcgis/rest/services/X/VectorTileServer");
    expect(s.sources!.esri).toEqual({ type: "vector", tiles: ["https://s/arcgis/rest/services/X/VectorTileServer/tile/{z}/{y}/{x}.pbf"], maxzoom: 15 });
  });
});

describe("ArcGIS のベクトルタイルの区切り方（社内のサーバーは Web メルカトルとは限らない）", () => {
  const lods = (res0: number, n: number) => Array.from({ length: n }, (_, i) => ({ level: i, resolution: res0 / 2 ** i }));

  it("Web メルカトル: Esri の標準の区切り。タイルは maxLOD まで、スタイルの zoom は 24 段まで", () => {
    const s = tileScheme({
      maxzoom: 22, minLOD: 0, maxLOD: 16,
      tileInfo: { rows: 512, origin: { x: -20037508.342787, y: 20037508.342787 }, spatialReference: { wkid: 102100, latestWkid: 3857 }, lods: lods(78271.516964, 23) },
    });
    expect(s.projection).toBe("EPSG:3857");
    expect(s.resolutions).toHaveLength(17);
    expect(s.styleResolutions[0]).toBeCloseTo(78271.516964, 5);
    expect(s.styleResolutions.length).toBeGreaterThanOrEqual(25);
    // tileInfo がなければ標準
    expect(tileScheme({}).projection).toBe("EPSG:3857");
  });

  it("緯度経度（JGD2011）: タイルは緯度経度のまま読み、スタイルの zoom は段の番号", () => {
    const s = tileScheme({
      tileInfo: { rows: 512, origin: { x: -180, y: 90 }, spatialReference: { wkid: 6668 }, lods: lods(0.703125, 18) },
      fullExtent: { xmin: 122, ymin: 20, xmax: 154, ymax: 46, spatialReference: { wkid: 6668 } },
    });
    // 緯度・経度のままだが、極の先（正方形の大きいタイルがはみ出す所）でも座標が数のまま
    const there = getTransform(s.projection, "EPSG:3857")!;
    expect(there([139.7, 35.6])).toEqual(fromLonLat([139.7, 35.6]));
    expect(there([-180, -270, 180, 90]).every(Number.isFinite)).toBe(true);
    const whole = transformExtent([-180, -270, 180, 90], s.projection, "EPSG:3857", 32);
    expect(whole[1]).toBeLessThan(-20037508);
    expect(whole[3]).toBeGreaterThan(20037508);
    expect(s.origin).toEqual([-180, 90]);
    expect(s.extent).toEqual([122, 20, 154, 46]);
    expect(s.styleResolutions[3]).toBeCloseTo((0.703125 / 8) * 111319.49079327357, 3);
  });

  it("平面直角座標系（IX 系）: 原点は東京のあたり、地図の Web メルカトルへ移せる", () => {
    const s = tileScheme({ tileInfo: { rows: 512, origin: { x: -200000, y: 200000 }, spatialReference: { wkid: 6677 }, lods: lods(400000 / 512, 14) } });
    expect(s.projection).toMatch(/^MIKAGE-TM:/);
    const [x, y] = getTransform(s.projection, "EPSG:3857")!([0, 0]);
    const [lon, lat] = toLonLat([x, y]);
    expect(lon).toBeCloseTo(139 + 5 / 6, 9);
    expect(lat).toBeCloseTo(36, 9);
    // 世界全体のタイル・範囲のずっと外まであるタイルも、座標系の範囲（日本のあたり）を含む四角に写る
    const all = transformExtent([-20037508, -20037508, 20037508, 20037508], "EPSG:3857", s.projection);
    expect(all[0]).toBeLessThan(-1_500_000);
    expect(all[2]).toBeGreaterThan(1_500_000);
    const far = transformExtent([-5_120_900, -10_000_000, 15_000_000, 9_998_100], s.projection, "EPSG:3857", 32);
    const japan = [...fromLonLat([125, 25]), ...fromLonLat([153, 46])];
    expect(far[0] <= japan[0] && far[1] <= japan[1] && far[2] >= japan[2] && far[3] >= japan[3]).toBe(true);
    // 1 m は Web メルカトルでは 1 / cos(36°) m ほど
    expect(s.styleResolutions[0] / s.resolutions[0]).toBeCloseTo(1 / Math.cos((36 * Math.PI) / 180), 6);
  });

  it("対応しない座標系（旧日本測地系）はずれた地図を出さずに止める", () => {
    expect(() => tileScheme({ tileInfo: { origin: { x: 0, y: 0 }, spatialReference: { wkid: 30169 }, lods: lods(100, 3) } })).toThrow("wkid 30169");
  });

  it("横メルカトルの計算は PROJ と 0.1 mm まで合う（平面直角座標系・UTM）", () => {
    // pyproj 3.8（JGD2011 → 各座標系、x = 東・y = 北）で出した値
    const cases: [number, number, number, number, number][] = [
      [6677, 139.7671, 35.6812, -5995.1852, -35367.2301],
      [6677, 140.0879, 36.1038, 22920.2841, 11546.4958],
      [6669, 130.4017, 33.5902, 83694.2347, 65816.7469],
      [6680, 141.3544, 43.0618, -72947.7694, -103837.2003],
      [6684, 127.6809, 26.2124, 367976.696, 28755.0547],
      [6691, 141.3544, 43.0618, 528857.6052, 4767738.5562],
      [32654, 139.7671, 35.6812, 388433.3746, 3949290.0135],
    ];
    for (const [wkid, lon, lat, x, y] of cases) {
      const p = tmOfWkid(wkid)!;
      const [ex, ey] = tmForward(p, [lon, lat]);
      expect(Math.abs(ex - x)).toBeLessThan(1e-4);
      expect(Math.abs(ey - y)).toBeLessThan(1e-4);
      const [blon, blat] = tmInverse(p, [ex, ey]);
      expect(blon).toBeCloseTo(lon, 10);
      expect(blat).toBeCloseTo(lat, 10);
    }
  });

  it("Esri の WKT の横メルカトルを読む（GRS80・m のみ）", () => {
    const wkt =
      'PROJCS["JGD_2011_Japan_Zone_9",GEOGCS["GCS_JGD_2011",DATUM["D_JGD_2011",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",0.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",139.8333333333333],PARAMETER["Scale_Factor",0.9999],PARAMETER["Latitude_Of_Origin",36.0],UNIT["Meter",1.0]]';
    expect(tmOfWkt(wkt)).toEqual({ lat0: 36, lon0: 139.8333333333333, k0: 0.9999, fe: 0, fn: 0 });
    expect(tmOfWkt(wkt.replace("6378137.0,298.257222101", "6377397.155,299.1528128"))).toBeNull();
    expect(tmOfWkt(wkt.replace('UNIT["Meter",1.0]', 'UNIT["Foot_US",0.3048006096012192]'))).toBeNull();
  });
});

describe("分析の答えの層の色", () => {
  it("ホットスポットの段: 出てくる段だけ強い順に凡例", () => {
    const s = hotspotScale([3, 0, -2, 3, null]);
    expect(s.legend.map(([, t]) => t)).toEqual(["ホットスポット 99%", "有意でない", "コールドスポット 95%"]);
    expect(s.color(3)).toBe(HOTSPOT[3]);
    expect(s.color(-2)).toBe(HOTSPOT[-2]);
    expect(s.color(null)).toBe(OTHER);
  });

  it("エマージングの種類: 決まった順と数", () => {
    const s = emergingScale(["傾向なし", "新しいホットスポット", "傾向なし", "強まるコールドスポット"]);
    expect(s.legend.map(([, t]) => t)).toEqual(["新しいホットスポット（1）", "強まるコールドスポット（1）", "傾向なし（2）"]);
    expect(s.color("新しいホットスポット")).toBe(new Map(EMERGING).get("新しいホットスポット"));
  });
});
