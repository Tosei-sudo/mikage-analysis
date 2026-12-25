// 開いたままのページに、使わなくなったものが溜まらない（条件の変わる問い合わせの答え・動く形・作り直した地図のタイル）。
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type VectorTileLayer from "ol/layer/VectorTile";
import Feature from "ol/Feature";
import Point from "ol/geom/Point";
import { get as getProjection } from "ol/proj";
import type VectorTileSource from "ol/source/VectorTile";
import { type BaseMap, sharedBase } from "../../src/map/basemap";
import { obsMarkStyles, type ObsMark } from "../../src/map/obs-marks";
import { autoSpecs } from "../../src/map/spec";
import * as cache from "../../src/sql/cache";
import { SHAPES_CHARS, SHAPES_MAX, shapeOf, shapesHeld } from "../../src/sql/geo";

describe("読んだ答え", () => {
  const url = "https://example.test/arcgis/rest/services/Catalog/FeatureServer/0";
  const rows = (n: number) => Array.from({ length: n }, (_v, i) => ({ attributes: { OBJECTID: i } }));
  beforeEach(cache.clear);
  afterEach(cache.clear);

  it("日ごとに変わる条件で読み直しても、前の日の答えを残さない", () => {
    for (let day = 0; day < 30; day++) {
      const now = day * 86_400;
      const where = `ACQ_TIME >= TIMESTAMP '${day}'`;
      expect(cache.features(url, where, "", null, true, 1, 5, now)).toBeNull();
      // 読み直す前に、もう使えない答えは捨てている
      expect(cache.held().entries).toBe(0);
      cache.keepFeatures(url, where, "", null, true, 1, rows(100), 5, now);
    }
    expect(cache.held()).toEqual({ entries: 1, rows: 100 });
  });

  it("表が変わったら、その表の前の答えをどの条件のものも捨てる。ほかの表の答えと、まだ使える答えは残す", () => {
    cache.keepFeatures(url, "ID IN (1)", "", null, false, 1, rows(2), 5, 0);
    cache.keepFeatures(url, "ID IN (2)", "", null, false, 1, rows(2), 5, 10);
    cache.keepFeatures(`${url}9`, "1=1", "", null, false, 1, rows(3), 5, 10);
    expect(cache.held().entries).toBe(3);
    cache.keepCount(url, "ID IN (3)", "", 2, 5, 5, 20);
    expect(cache.held()).toEqual({ entries: 2, rows: 3 });
    expect(cache.features(`${url}9`, "1=1", "", null, false, 1, 5, 200)![0]).toHaveLength(3);
    expect(cache.count(url, "ID IN (3)", "", 2, 5, 200)).toBe(5);
  });
});

describe("読んだ形", () => {
  it("動く形は溜め続けず、使い続ける形は覚えたまま", () => {
    const still = "POLYGON((0 0, 1 0, 1 1, 0 1, 0 0))";
    const first = shapeOf(still);
    // 長い線（軌道）: 数より先に、文字数の上限に届く
    const path = Array.from({ length: 400 }, (_v, i) => `${i / 10} ${i / 20}`).join(", ");
    const long = Math.ceil(SHAPES_CHARS / path.length);
    expect(long).toBeLessThan(SHAPES_MAX);
    for (let i = 0; i < long * 3; i++) {
      shapeOf(`LINESTRING(${i} 0, ${path})`);
      if (i % 100 === 0) expect(shapeOf(still)).toBe(first);
    }
    expect(shapesHeld()).toBeLessThanOrEqual(long * 2 + 2);
  });
});

describe("使い回す背景地図", () => {
  const base: BaseMap = { id: "v", label: "v", type: "mvt", url: "https://example.test/{z}/{x}/{y}.pbf", attributions: "", maxZoom: 14, style: "" };
  const way = { load: async () => new Response(new ArrayBuffer(0)) };
  type Kept = { sourceTiles_: Record<string, unknown> };

  it("地図を 1 枚捨てたら、ほかの地図が同じ背景地図を使っていても、その地図だけのタイルを残さない", async () => {
    const [a, b] = await Promise.all([sharedBase(base, way), sharedBase(base, way)]);
    const [la, lb] = [a.layer as VectorTileLayer, b.layer as VectorTileLayer];
    const source = la.getSource() as VectorTileSource;
    expect(lb.getSource()).toBe(source);
    const draw = (layer: VectorTileLayer, x: number) => {
      const tile = source.getTile(5, x, 12, 1, getProjection("EPSG:3857")!);
      tile.load();
      layer.getRenderer()!.getTileCache().set(`${x}`, tile);
    };
    draw(la, 10);
    draw(la, 20);
    draw(lb, 20);
    const held = () => Object.keys((source as unknown as Kept).sourceTiles_).length;
    const both = held();
    a.drop();
    expect(held()).toBeGreaterThan(0);
    expect(held()).toBeLessThan(both);
    b.drop();
    expect(held()).toBe(0);
  });
});

describe("地図の印と層", () => {
  it("消失・不在の印の画像は、記録ごとに作らない（OpenLayers は塗りの透明な印ごとに、当たりを調べる canvas をもう 1 枚作る）", () => {
    const images = (["消失", "不在"] as ObsMark["state"][]).flatMap((state) => Array.from({ length: 50 }, (_v, i) => {
      const f = new Feature(new Point([i, 0]));
      f.set("obs", { state, label: "", ends: null, outline: null } satisfies ObsMark);
      return obsMarkStyles(f, "#2a78d6", false, 1, "#000000", 10).map((x) => x.getImage()).filter(Boolean);
    })).flat();
    expect(images.length).toBeGreaterThan(100);
    expect(new Set(images).size).toBeLessThan(10);
  });

  it("描き方を決めていない層は、同じ答え・同じ題なら同じ層（出し直すたびに描き直さない）", () => {
    const answer = () => ({ columns: ["LON", "LAT", "KIND"], rows: [[139, 35, "船舶"], [140, 36, "航空機"]], cut: false, at: 0 });
    const a = answer();
    const specs = autoSpecs("観測記録", a);
    expect(specs).toHaveLength(1);
    expect(autoSpecs("観測記録", a)).toBe(specs);
    expect(autoSpecs("ほかの題", a)).not.toBe(specs);
    expect(autoSpecs("観測記録", answer())).not.toBe(specs);
  });
});
