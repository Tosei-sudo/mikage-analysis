// 東西に続く地図の座標（src/map/world.ts）と、日付変更線をまたぐ線（src/map/build.ts・src/dash/view-layers.ts）。
import Point from "ol/geom/Point";
import { fromLonLat, toLonLat } from "ol/proj";
import { describe, expect, it } from "vitest";
import { lineWkt } from "../../src/dash/view-layers";
import { build } from "../../src/map/build";
import type { LayerSpec } from "../../src/map/spec";
import { WORLD, copiesOf, extentCopies, lineBetween, lonLatBox, lonLatRings, nearTo, shownWorlds, splitBox, worldOf } from "../../src/map/world";
import { gridPlaces } from "../../src/orbit/cloud-grid";

/** 経度・緯度の範囲 → 地図の範囲（180 を超えてよい）。 */
const ext = (w: number, s: number, e: number, n: number) => [(w / 360) * WORLD, fromLonLat([0, s])[1], (e / 360) * WORLD, fromLonLat([0, n])[1]];
const round = (v: number[]) => v.map((x) => Math.round(x * 1e6) / 1e6);

describe("くり返しの世界の座標", () => {
  it("画面の範囲を経度・緯度に: 西は -180〜180、またぐと東が 180 を超える。何周しても同じ", () => {
    expect(round(lonLatBox(ext(130, 30, 140, 40)))).toEqual([130, 30, 140, 40]);
    expect(round(lonLatBox(ext(170, 20, 200, 40)))).toEqual([170, 20, 200, 40]);
    for (const k of [-3, -1, 1, 2]) {
      expect(round(lonLatBox(ext(130 + 360 * k, 30, 140 + 360 * k, 40)))).toEqual([130, 30, 140, 40]);
      expect(round(lonLatBox(ext(-190 + 360 * k, 20, -160 + 360 * k, 40)))).toEqual([170, 20, 200, 40]);
    }
    expect(round(lonLatBox(ext(-300, 0, 90, 10)))).toEqual([-180, 0, 180, 10]);
  });

  it("範囲を -180〜180 の 1 つか 2 つに分ける", () => {
    expect(splitBox([130, 30, 140, 40])).toEqual([[130, 30, 140, 40]]);
    expect(splitBox([170, 20, 200, 40])).toEqual([[170, 20, 180, 40], [-180, 20, -160, 40]]);
    expect(splitBox([-180, -80, 180, 80])).toEqual([[-180, -80, 180, 80]]);
  });

  it("寄せる先は、今見ている世界にいちばん近いもの", () => {
    const japan = ext(130, 30, 140, 40);
    expect(nearTo(japan, 0)).toEqual(japan);
    expect(worldOf(nearTo(japan, 2 * WORLD + japan[0])[0])).toBe(2);
    // 西経 170 度から見る日本は、西隣の世界のほうが近い
    expect(worldOf(nearTo(japan, ext(-170, 0, 0, 0)[0])[0])).toBe(-1);
  });

  it("囲んだ範囲は、記録のある世界へずらして比べる", () => {
    const tokyo = fromLonLat([139.7, 35.6]);
    const hit = (e: number[]) => extentCopies(e).some((x) => new Point(tokyo).intersectsExtent(x));
    for (const k of [-4, -1, 0, 1, 3]) {
      expect(hit(ext(139 + 360 * k, 35, 141 + 360 * k, 36))).toBe(true);
      expect(hit(ext(141 + 360 * k, 35, 143 + 360 * k, 36))).toBe(false);
    }
    const shape = lineBetween(fromLonLat([170, 0]), fromLonLat([179, 1]));
    shape.translate(5 * WORLD, 0);
    expect(copiesOf(shape).some((g) => Math.abs(toLonLat(g.getExtent())[0] - 170) < 1e-6 && worldOf(g.getExtent()[0]) === 0)).toBe(true);
  });

  it("見えている世界を数える（ヒートマップをくり返して描く）", () => {
    expect(shownWorlds(ext(130, 30, 140, 40))).toEqual([0]);
    expect(shownWorlds(ext(170, 30, 200, 40))).toEqual([0, WORLD]);
    expect(shownWorlds(ext(-200, 30, 200, 40))).toEqual([-WORLD, 0, WORLD]);
  });

  it("描いた輪は -180〜180 の輪に。日付変更線をまたげば 2 つに切る", () => {
    const ring = (w: number, e: number) => [[w, 10], [e, 10], [e, 20], [w, 20], [w, 10]].map(([x, y]) => [(x / 360) * WORLD, fromLonLat([0, y])[1]]);
    expect(lonLatRings(ring(130, 140)).map((r) => r.map(round))).toEqual([[[130, 10], [140, 10], [140, 20], [130, 20]]]);
    expect(lonLatRings(ring(490, 500)).map((r) => r.map(round))).toEqual([[[130, 10], [140, 10], [140, 20], [130, 20]]]);
    const two = lonLatRings(ring(170, 200)).map((r) => r.map(round));
    expect(two).toHaveLength(2);
    expect(two.map((r) => [Math.min(...r.map((p) => p[0])), Math.max(...r.map((p) => p[0]))]).sort((a, b) => a[0] - b[0])).toEqual([[-180, -160], [170, 180]]);
    for (const r of two) expect(r[0]).not.toEqual(r[r.length - 1]);
  });
});

describe("日付変更線をまたぐ線", () => {
  const spec = (draw: string): LayerSpec => ({
    name: "線", draw, place: { kind: "lonlat", lon: "LON", lat: "LAT" }, place2: { kind: "lonlat", lon: "LON2", lat: "LAT2" }, time: "", group: "", color: "", colorMode: "category", size: "", weight: "",
    radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 1, visible: true,
  }) as LayerSpec;

  it("動きの線・2 点を結ぶ線は、近いほうの向きで ±180° で切る（地図の反対側まで横切らない）", () => {
    const track = build(spec("track"), { columns: ["LON", "LAT"], rows: [[179, 10], [-179, 12], [-178, 12]], at: 0, text: "" });
    const lines = track.features.filter((f) => f.get("seg")).map((f) => f.getGeometry()!);
    expect(lines.map((g) => g.getType())).toEqual(["MultiLineString", "LineString"]);
    const parts = (lines[0] as unknown as { getCoordinates(): number[][][] }).getCoordinates().map((p) => p.map((c) => Math.round((c[0] / WORLD) * 360 * 1e6) / 1e6));
    expect(parts).toEqual([[179, 180], [-180, -179]]);
    const pair = build(spec("pair"), { columns: ["LON", "LAT", "LON2", "LAT2"], rows: [[139.7, 35.6, -118.2, 34], [139.7, 35.6, 2.3, 48.9]], at: 0, text: "" });
    expect(pair.features.map((f) => f.getGeometry()!.getType())).toEqual(["MultiLineString", "LineString"]);
  });

  it("衛星の線（WKT）は、切った両側とも ±180° まで届く", () => {
    expect(lineWkt([[170, 0], [-170, 10]])).toBe("MULTILINESTRING ((170 0, 180 5), (-180 5, -170 10))");
    expect(lineWkt([[-170, 0], [170, 10]])).toBe("MULTILINESTRING ((-170 0, -180 5), (180 5, 170 10))");
  });

  it("雲量の予報は、日付変更線をまたぐ範囲でも -180〜180 の経度で聞く", () => {
    expect(gridPlaces({ step: 10, lons: [170, 180, 190], lats: [5] })).toEqual([[170, 5], [180, 5], [-170, 5]]);
  });
});
