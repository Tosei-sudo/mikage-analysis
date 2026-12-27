// 日照域（src/orbit/daylight.ts）: 太陽高度・昼夜の境目の線・塗り分け・SQL の関数 SUN_ELEVATION・地図の設定の保存。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { MAP_OPTS, layoutValue, parseLayout } from "../../src/dash/model";
import { cellAtMap, latOf, lonOf, paintImage, recordOf } from "../../src/map/raster";
import { sunImage, sunLine, sunVector } from "../../src/orbit/daylight";
import { sunElevation } from "../../src/orbit/earth";
import { setZone } from "../../src/core/zone";
import { Database, asOf, setSqlite } from "../../src/sql/engine";

const HALF = 20037508.342789244;
const at = (text: string) => Date.parse(text);
/** PyEphem 4 で計算した太陽高度（大気の屈折なし、太陽の中心）。 */
const EPHEM: [string, number, number, number][] = [
  ["2026-12-28T03:00:00Z", 139.7, 35.7, 30.869], ["2026-12-28T07:30:00Z", 139.7, 35.7, 0.1055], ["2026-06-21T03:00:00Z", 139.7, 35.7, 77.1922],
  ["2027-03-20T12:00:00Z", 0, 0, 88.1126], ["2028-09-01T21:15:00Z", -74, 40.7, 24.1046], ["2029-12-21T12:00:00Z", 25, 70, -5.1872], ["2030-06-21T00:00:00Z", 18, -34, -71.3651],
];

describe("太陽高度", () => {
  it("PyEphem と 0.02° まで同じ", () => {
    for (const [t, lon, lat, want] of EPHEM) expect(Math.abs(sunElevation([lon, lat], at(t)) - want), `${t} ${lon} ${lat}`).toBeLessThan(0.02);
  });

  it("線の上は、どこもその太陽高度。閉じた輪", () => {
    for (const ms of [at("2026-12-28T07:10:00Z"), at("2027-03-20T12:00:00Z"), at("2027-06-21T00:00:00Z")]) {
      for (const h of [0, 10, 60]) {
        const line = sunLine(ms, h, 90);
        expect(line[0]).toEqual(line[90]);
        for (const p of line) expect(sunElevation(p, ms)).toBeCloseTo(h, 6);
      }
    }
  });
});

describe("塗り分け", () => {
  const ms = at("2026-12-28T07:10:00Z");
  const [w, h] = [72, 60];
  const box = [-HALF, -HALF, HALF, HALF];
  /** 画素の不透明度と、真ん中の太陽高度。 */
  const cells = (min: number) => {
    const px = paintImage(sunImage(ms, min), box, w, h);
    return Array.from({ length: w * h }, (_x, k) => {
      const x = -HALF + (2 * HALF * ((k % w) + 0.5)) / w;
      const y = HALF - (2 * HALF * (Math.floor(k / w) + 0.5)) / h;
      return { a: px[k * 4 + 3], sun: sunElevation([lonOf(x), latOf(y)], ms) };
    });
  };

  it("下限から上は透明、0° までは薄く、夜は低いほど濃く（−12° から下は同じ）", () => {
    const all = cells(10);
    expect(new Set(all.filter((c) => c.sun >= 10).map((c) => c.a))).toEqual(new Set([0]));
    const low = new Set(all.filter((c) => c.sun >= 0 && c.sun < 10).map((c) => c.a));
    expect(low.size).toBe(1);
    const dusk = all.filter((c) => c.sun < 0 && c.sun > -12).sort((a, b) => b.sun - a.sun).map((c) => c.a);
    expect(dusk).toEqual([...dusk].sort((a, b) => a - b));
    expect(dusk[0]).toBeGreaterThan([...low][0]);
    const night = new Set(all.filter((c) => c.sun <= -12).map((c) => c.a));
    expect(night.size).toBe(1);
    expect([...night][0]).toBeGreaterThanOrEqual(dusk[dusk.length - 1]);
  });

  it("下限が 0° なら、昼は透明・夜だけ塗る", () => {
    for (const c of cells(0)) expect(c.a > 0).toBe(c.sun < 0);
  });

  it("日付変更線の先も続き、押しても升はない", () => {
    const image = sunImage(ms, 10);
    const here = paintImage(image, [-HALF, 0, 0, HALF], 20, 20);
    expect(paintImage(image, [HALF, 0, 2 * HALF, HALF], 20, 20)).toEqual(here);
    expect(cellAtMap(image, 0, 0)).toBe(-1);
    // 線の行は、ほかの形と同じに読める
    expect(recordOf({ data: { columns: ["線"], rows: [["昼夜の境目"]] }, raster: image }, 0)).toEqual({ columns: ["線"], row: ["昼夜の境目"] });
  });
});

describe("SQL の関数 SUN_ELEVATION", () => {
  let db: Database;
  beforeAll(async () => {
    setSqlite(await sqlite3InitModule());
    setZone("Asia/Tokyo");
    db = new Database();
  });
  const one = (expr: string) => db.run(`SELECT ${expr}`, {}).rows[0][0];

  it("形・経度と緯度、日時。日時は画面の時刻", () => {
    const noon = sunElevation([139.7, 35.7], at("2026-12-28T03:00:00Z"));
    expect(one("SUN_ELEVATION(139.7, 35.7, '2026-12-28 12:00:00')")).toBeCloseTo(noon, 2);
    expect(one("SUN_ELEVATION('POINT (139.7 35.7)', '2026-12-28 12:00:00')")).toBeCloseTo(noon, 2);
    // 面は範囲の真ん中
    expect(one("SUN_ELEVATION('POLYGON ((139 35, 140.4 35, 140.4 36.4, 139 36.4, 139 35))', '2026-12-28 12:00:00')")).toBeCloseTo(noon, 2);
    expect(one("SUN_ELEVATION(139.7, 35.7, '2026-12-28 00:00:00')")).toBeLessThan(-70);
  });

  it("日付だけなら、その日の南中", () => {
    const max = Math.max(...Array.from({ length: 1440 }, (_x, i) => sunElevation([139.7, 35.7], at("2026-12-27T15:00:00Z") + i * 60_000)));
    expect(one("SUN_ELEVATION(139.7, 35.7, '2026-12-28')")).toBeCloseTo(max, 1);
    // 極夜は、いちばん高くても負
    expect(one("SUN_ELEVATION(25, 75, '2026-12-22')")).toBeLessThan(0);
    // 太陽の真下を越える緯度（南から北へ）でも 90 を超えない
    expect(one("SUN_ELEVATION(0, 10, '2026-06-21')")).toBeCloseTo(90 - (23.43 - 10), 1);
  });

  it("日時を省くと今（ページの時刻に連動していれば、その時刻）", () => {
    const ms = at("2026-12-28T03:00:00Z");
    expect(asOf(ms, () => one("SUN_ELEVATION(139.7, 35.7)"))).toBeCloseTo(sunElevation([139.7, 35.7], ms), 2);
    expect(one("SUN_ELEVATION('POINT (139.7 35.7)')")).toBeCloseTo(sunElevation([139.7, 35.7], Date.now()), 1);
  });

  it("場所・日時が空か読めなければ NULL", () => {
    for (const x of ["NULL", "NULL, '2026-12-28'", "139.7, 35.7, NULL", "139.7, NULL, '2026-12-28'", "139.7, 95", "'なし', '2026-12-28'", "139.7, 35.7, '未定'"]) expect(one(`SUN_ELEVATION(${x})`), x).toBeNull();
  });
});

describe("地図の設定", () => {
  const saved = (sun: unknown, kind = "map") => {
    const l = parseLayout({ format: "mikage-dashboard", version: 1, panels: [{ id: "m", kind, title: "地図", x: 0, y: 0, w: 6, h: 6, text: "SELECT 1", mapOpts: { ...MAP_OPTS, sun } }] });
    return parseLayout(JSON.parse(JSON.stringify(layoutValue(l)))).panels[0].mapOpts;
  };
  it("太陽高度の下限を残す（0〜60°。外れた値は重ねない）", () => {
    expect([saved(10), saved(0, "map3d"), saved(60)].map((o) => o?.sun)).toEqual([10, 0, 60]);
    for (const x of [-1, 61, "10", null, undefined]) expect(saved(x)).toEqual(MAP_OPTS);
  });

  it("太陽の向きは長さ 1", () => {
    expect(Math.hypot(...sunVector(at("2026-12-28T07:10:00Z")))).toBeCloseTo(1, 12);
  });
});
