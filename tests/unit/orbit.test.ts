// 衛星の今の位置（2026-12-19）: TLE から SGP4・SQL の関数 SAT_POINT など。
import { beforeAll, describe, expect, it } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { setZone } from "../../src/core/zone";
import { epochMs, lineWkt, positionAt, satrecOf, trackAt, trackBetween } from "../../src/orbit/sat";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("utc");
});

// MIKAGE の mikage/tests/test_plan.py と同じ ISS に似た軌道（51.6°、約 420 km。元期 2026-10-07 12:00 UTC）
const L1 = "1 25544U 98067A   26280.50000000  .00016717  00000-0  10270-3 0  9994";
const L2 = "2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815399432717";
const EPOCH = Date.UTC(2026, 9, 7, 12);
const deg = (r: number) => (r * 180) / Math.PI;

describe("TLE から位置", () => {
  it("元期を読む（1 行目の YYDDD.DDDDDDDD）", () => {
    expect(epochMs(L1)).toBe(EPOCH);
    expect(epochMs("1 25544U 98067A   99001.00000000 x")).toBe(Date.UTC(1999, 0, 1));
    expect(epochMs("2 25544 …")).toBeNull();
    expect(epochMs(null)).toBeNull();
  });

  it("MIKAGE（Python の sgp4）と同じ真下の点・高度（1 時間後・2 時間後・1 日後）", () => {
    const rec = satrecOf(L1, L2)!;
    // MIKAGE の orbit.eci_to_geodetic（ラジアン）で計算した値
    const want: [number, number, number, number][] = [
      [3_600_000, 0.2604386321027796, -0.4297614974764039, 428.5821941024651],
      [7_200_000, -2.544471980748912, -0.286258888101259, 419.9848078831101],
      [86_400_000, -0.5389559876972374, -0.8898527565771585, 438.3991500068378],
    ];
    for (const [dt, lon, lat, h] of want) {
      const p = positionAt(rec, EPOCH + dt)!;
      expect(p.lon).toBeCloseTo(deg(lon), 3);
      expect(p.lat).toBeCloseTo(deg(lat), 3);
      expect(p.altKm).toBeCloseTo(h, 2);
    }
  });

  it("読めない TLE は null（同じ 2 行は覚えておく）", () => {
    expect(satrecOf("", L2)).toBeNull();
    expect(satrecOf("1 abc", "2 def")).toBeNull();
    expect(satrecOf(L1, L2)).toBe(satrecOf(` ${L1} `, L2));
  });

  it("地上軌跡: 前後の分、経度 ±180 度で分けて端の点を補う", () => {
    const rec = satrecOf(L1, L2)!;
    // 前後 15 分・30 秒ごと = 61 点（分けたところは 2 点増える）
    const parts = trackAt(rec, EPOCH + 3_600_000, 15);
    expect(parts.flat().length).toBe(61);
    // 1 周（約 93 分）より長ければ、どこかで ±180 度をまたぐ
    const long = trackAt(rec, EPOCH + 3_600_000, 60);
    expect(long.length).toBeGreaterThan(1);
    for (let i = 0; i + 1 < long.length; i++) {
      const end = long[i][long[i].length - 1];
      const start = long[i + 1][0];
      expect(Math.abs(end[0])).toBe(180);
      expect(start[0]).toBe(-end[0]);
      expect(start[1]).toBe(end[1]);
    }
    for (const l of long) for (let i = 1; i < l.length; i++) expect(Math.abs(l[i][0] - l[i - 1][0])).toBeLessThan(180);
    expect(lineWkt(long)!.startsWith("MULTILINESTRING ((")).toBe(true);
    expect(lineWkt([[[1, 2], [3, 4]]])).toBe("LINESTRING (1 2, 3 4)");
    expect(lineWkt([])).toBeNull();
    expect(trackAt(rec, EPOCH, 0)).toEqual([]);
  });
});

describe("SQL の関数", () => {
  const db = () => {
    const d = new Database();
    d.add("TBL_SATELLITE", [col("SAT_NAME"), col("TLE_LINE1"), col("TLE_LINE2")], [["ISS", L1, L2], ["読めない", "x", "y"], ["空", null, null]]);
    return d;
  };

  it("SAT_POINT・SAT_LAT・SAT_LON・SAT_ALT_KM（日時を入れるとその時点。時刻の表示の時刻）", () => {
    const d = db();
    const r = d.run(`SELECT SAT_NAME, SAT_POINT(TLE_LINE1, TLE_LINE2, '2026-10-07 13:00:00') AS SHAPE, SAT_LAT(TLE_LINE1, TLE_LINE2, '2026-10-07 13:00:00') AS 緯度,
      SAT_LON(TLE_LINE1, TLE_LINE2, '2026-10-07 13:00:00') AS 経度, SAT_ALT_KM(TLE_LINE1, TLE_LINE2, '2026-10-07 13:00:00') AS 高度 FROM TBL_SATELLITE`);
    const [name, shape, lat, lon, alt] = r.rows[0] as [string, string, number, number, number];
    expect(name).toBe("ISS");
    expect(lat).toBeCloseTo(deg(-0.4297614974764039), 3);
    expect(lon).toBeCloseTo(deg(0.2604386321027796), 3);
    expect(alt).toBeCloseTo(428.58, 1);
    expect(shape).toMatch(/^POINT \(14\.9\d+ -24\.6\d+\)$/);
    // 読めない・空の TLE は NULL
    expect(r.rows[1].slice(1)).toEqual([null, null, null, null]);
    expect(r.rows[2].slice(1)).toEqual([null, null, null, null]);
    // 日本時間で入れた日時は 9 時間前の UTC
    setZone("jst");
    const j = d.run(`SELECT SAT_LAT(TLE_LINE1, TLE_LINE2, '2026-10-07 22:00:00') FROM TBL_SATELLITE WHERE SAT_NAME = 'ISS'`);
    expect(j.rows[0][0]).toBeCloseTo(lat, 6);
    setZone("utc");
    d.close();
  });

  it("日時なしは今の位置。1 つの文の中は同じ時刻（NOW() も）", () => {
    const d = db();
    const r = d.run(`SELECT SAT_LON(TLE_LINE1, TLE_LINE2) AS a, NOW() AS n FROM (SELECT * FROM TBL_SATELLITE, (SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3)) WHERE SAT_NAME = 'ISS'`);
    expect(r.rows.length).toBe(3);
    expect(new Set(r.rows.map((x) => x[0])).size).toBe(1);
    expect(new Set(r.rows.map((x) => x[1])).size).toBe(1);
    const now = d.run(`SELECT SAT_LON(TLE_LINE1, TLE_LINE2) FROM TBL_SATELLITE WHERE SAT_NAME = 'ISS'`).rows[0][0] as number;
    const at = positionAt(satrecOf(L1, L2)!, Date.now())!;
    expect(Math.abs(now - at.lon)).toBeLessThan(1);
    d.close();
  });

  it("SAT_TRACK（既定 15 分、分・日時）と SAT_EPOCH", () => {
    const d = db();
    const r = d.run(`SELECT SAT_TRACK(TLE_LINE1, TLE_LINE2, 15, '2026-10-07 13:00:00'), SAT_TRACK(TLE_LINE1, TLE_LINE2), SAT_EPOCH(TLE_LINE1) FROM TBL_SATELLITE WHERE SAT_NAME = 'ISS'`);
    const [track, now, epoch] = r.rows[0] as [string, string, string];
    expect(track).toMatch(/^(MULTI)?LINESTRING /);
    expect(now).toMatch(/^(MULTI)?LINESTRING /);
    expect(epoch).toBe("2026-10-07 12:00:00");
    expect(d.run(`SELECT SAT_TRACK(TLE_LINE1, TLE_LINE2, 0) FROM TBL_SATELLITE WHERE SAT_NAME = 'ISS'`).rows[0][0]).toBeNull();
    d.close();
  });

  it("SAT_TRACK の前の分・後の分（前 0 は今から）、始めと終わりの日時、合わせて 24 時間まで", () => {
    const d = db();
    const T = "'2026-10-07 13:00:00'";
    const at = EPOCH + 3_600_000;
    const one = (expr: string) => d.run(`SELECT ${expr} FROM TBL_SATELLITE WHERE SAT_NAME = 'ISS'`).rows[0][0];
    const rec = satrecOf(L1, L2)!;
    // 後ろだけ 60 分: その時刻の位置から 60 分後まで
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 0, 60, ${T})`)).toBe(lineWkt(trackBetween(rec, at, at + 3_600_000)));
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, ${T}, '2026-10-07 14:00:00')`)).toBe(lineWkt(trackBetween(rec, at, at + 3_600_000)));
    // 前 30 分・後 10 分
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 30, 10, ${T})`)).toBe(lineWkt(trackBetween(rec, at - 1_800_000, at + 600_000)));
    // 分 1 つは前後同じ、日時だけは前後 15 分
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 15, 15, ${T})`)).toBe(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 15, ${T})`));
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, ${T})`)).toBe(lineWkt(trackAt(rec, at, 15)));
    // 今から（日時なし）: 前 0 の線は今の位置から
    const now = one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 0, 60)`) as string;
    const lon = one(`SAT_LON(TLE_LINE1, TLE_LINE2)`) as number;
    expect(Math.abs(Number(/\(+(-?[\d.]+) /.exec(now)![1]) - lon)).toBeLessThan(0.01);
    // 終わりが始めより前は NULL、合わせて 24 時間より長いと誤り
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, -30, 10, ${T})`)).toBeNull();
    expect(one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 720, 720, ${T})`)).toMatch(/^MULTILINESTRING /);
    expect(() => one(`SAT_TRACK(TLE_LINE1, TLE_LINE2, 720, 721, ${T})`)).toThrow(/SAT_TRACK の長さは 24 時間まで/);
    d.close();
  });
});
