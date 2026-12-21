// 衛星の見える範囲 SAT_REACH（2026-12-22）: 衛星カタログを名前で引き、MIKAGE の衛星パスと同じ撮像可能な範囲を、時点はその瞬間、
// 期間はその間の合計で。帯・前後に傾けた範囲の計算そのものは tests/compare（衛星パス）で MIKAGE と比べている。
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { Database, col, setSqlite } from "../../src/sql/engine";
import { setZone } from "../../src/core/zone";
import { stIntersects } from "../../src/sql/geo";
import type { SatelliteSpec } from "../../src/orbit/satellites";
import { positionAt, satrecOf } from "../../src/orbit/sat";
import {
  onReachLoaded, reachAt, reachDuring, reachReady, reachSatellite, satReach, setReachLoader, setReachSatellites, unionWkt, usesReach,
} from "../../src/orbit/reach";

beforeAll(async () => {
  setSqlite(await sqlite3InitModule());
  setZone("utc");
});
afterEach(() => {
  vi.restoreAllMocks();
  setReachLoader(null);
  setReachSatellites([]);
});

// MIKAGE の mikage/tests/test_plan.py と同じ ISS に似た軌道（51.6°、約 420 km。元期 2026-10-07 12:00 UTC）
const L1 = "1 25544U 98067A   26280.50000000  .00016717  00000-0  10270-3 0  9994";
const L2 = "2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815399432717";
const EPOCH = Date.UTC(2026, 9, 7, 12);
const MIN = 60_000;
const DAY = 86_400_000;

function sat(name: string, more: Partial<SatelliteSpec> = {}): SatelliteSpec {
  return {
    name, id: name, tle1: L1, tle2: L2, maxOffNadir: 30, minOffNadir: 0, swath: 10, length: 10, scenesPerPass: 1, minInterval: 0, maxPerDay: 0, leadTime: 0,
    series: "", lookSide: "both", sar: false, daylight: false, kindName: "光学", source: "カタログ", maxSquint: 0, ...more,
  };
}

const nadir = (ms: number) => {
  const p = positionAt(satrecOf(L1, L2)!, ms)!;
  return `POINT (${p.lon} ${p.lat})`;
};
/** WKT の座標（すべて）。 */
const coords = (w: string) => [...w.matchAll(/(-?\d+(?:\.\d+)?) (-?\d+(?:\.\d+)?)/g)].map((m) => [Number(m[1]), Number(m[2])]);
/** 2 点の大円の距離（km）。 */
function km(a: number[], b: number[]): number {
  const r = Math.PI / 180;
  const c = Math.sin(a[1] * r) * Math.sin(b[1] * r) + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.cos((a[0] - b[0]) * r);
  return 6371 * Math.acos(Math.min(1, Math.max(-1, c)));
}

describe("衛星を名前で引く", () => {
  const all = [
    sat("OPT-X1", { aliases: ["OX1"] }),
    sat("SAR-Y1", { mode: "ストリップマップ", sar: true, lookSide: "right", minOffNadir: 20, maxOffNadir: 45, primary: true }),
    sat("SAR-Y1", { mode: "スポットライト", sar: true, lookSide: "right", minOffNadir: 15, maxOffNadir: 35, primary: false }),
  ];

  it("衛星名・ID・別名（大文字小文字・記号は問わない）はいつものモード、「衛星名（モード）」はそのモード。ないものは null", () => {
    setReachSatellites(all);
    expect(reachSatellite("opt x1")?.name).toBe("OPT-X1");
    expect(reachSatellite("ox1")?.name).toBe("OPT-X1");
    expect(reachSatellite("SAR-Y1")?.mode).toBe("ストリップマップ");
    expect(reachSatellite("SAR-Y1（スポットライト）")?.mode).toBe("スポットライト");
    expect(reachSatellite("ない衛星")).toBeNull();
    expect(reachSatellite(null)).toBeNull();
  });

  it("文が SAT_REACH を使うときだけ衛星カタログを読む（5 分は読み直さない）。読めたら知らせる", async () => {
    const load = vi.fn(async () => all);
    const heard = vi.fn();
    const off = onReachLoaded(heard);
    setReachLoader(load);
    setReachSatellites([], 0);
    await reachReady("SELECT SAT_POINT(a, b) FROM t");
    expect(load).not.toHaveBeenCalled();
    await reachReady(`SELECT sat_reach ("衛星") FROM t`);
    await reachReady("SELECT SAT_REACH(x) FROM t");
    expect(load).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(reachSatellite("OX1")?.name).toBe("OPT-X1");
    off();
    expect(usesReach("SAT_REACHED(x)")).toBe(false);
  });

  it("読む前に関数を使うと読み始め、そのときは NULL", async () => {
    let done!: () => void;
    const loaded = new Promise<void>((r) => { done = r; });
    setReachSatellites([], 0);
    setReachLoader(async () => all);
    const off = onReachLoaded(() => done());
    expect(satReach(EPOCH, "OPT-X1")).toBeNull();
    await loaded;
    expect(satReach(EPOCH, "OPT-X1")).toMatch(/^LINESTRING /);
    off();
  });
});

describe("その瞬間に見える範囲", () => {
  it("左右とも見られて最小の角度がない衛星は、真下をまたぐ真横の線 1 本（端は最大のオフナディア角）", () => {
    const w = reachAt(sat("OPT-X1"), EPOCH)!;
    expect(w).toMatch(/^LINESTRING \(/);
    const pts = coords(w);
    const here = coords(nadir(EPOCH))[0];
    // 真ん中の点は真下（球で求めた地上の点なので数 km の差）、両端は真下から同じくらい（高度 420 km・30° で約 240 km）
    expect(km(pts[8], here)).toBeLessThan(5);
    const [a, b] = [km(pts[0], here), km(pts[pts.length - 1], here)];
    expect(a).toBeGreaterThan(200);
    expect(a).toBeLessThan(280);
    expect(Math.abs(a - b)).toBeLessThan(5);
  });

  it("片側だけ見る衛星は最小〜最大の線（真下を含まない）。左右とも見られて最小があれば 2 本", () => {
    const right = reachAt(sat("SAR-Y1", { lookSide: "right", minOffNadir: 20, maxOffNadir: 45, sar: true }), EPOCH)!;
    expect(right).toMatch(/^LINESTRING \(/);
    const here = coords(nadir(EPOCH))[0];
    const near = Math.min(...coords(right).map((p) => km(p, here)));
    expect(near).toBeGreaterThan(130);
    const both = reachAt(sat("SAR-Y2", { lookSide: "both", minOffNadir: 20, maxOffNadir: 45, sar: true }), EPOCH)!;
    expect(both).toMatch(/^MULTILINESTRING \(\(/);
    expect(stIntersects(both, nadir(EPOCH))).toBe(0);
  });

  it("前後に傾けられる衛星は面（真下を含む）", () => {
    const w = reachAt(sat("AGILE", { maxSquint: 20 }), EPOCH)!;
    expect(w).toMatch(/^POLYGON \(\(/);
    expect(stIntersects(w, nadir(EPOCH))).toBe(1);
    expect(stIntersects(w, nadir(EPOCH + 30 * MIN))).toBe(0);
  });

  it("日中だけ撮る衛星は真下が暗ければなし（衛星の太陽高度の下限、なければ 10°）。SAR はいつでも", () => {
    // 2026-10-07 12:00 UTC の真下は南大西洋の夜（太陽高度は負）
    const at = EPOCH;
    expect(reachAt(sat("OPT", { daylight: true }), at)).toBeNull();
    expect(reachAt(sat("SAR", { daylight: false, sar: true }), at)).not.toBeNull();
    // 昼の真下を探して: 下限 10° を超えれば見える、下限を 90° にすると見えない
    let day = at;
    while (reachAt(sat("OPT", { daylight: true }), day) === null && day < at + DAY) day += MIN;
    expect(day).toBeLessThan(at + DAY);
    expect(reachAt(sat("OPT", { daylight: true, minSunElevation: 90 }), day)).toBeNull();
  });
});

describe("その間に見える範囲の合計", () => {
  it("帯を 1 つの面に（重なりは 1 つに）。期間の中の真下は含み、外は含まない", () => {
    const s = sat("OPT-X1");
    const w = reachDuring(s, EPOCH, EPOCH + 3 * 3600_000)!;
    expect(w).toMatch(/^(MULTI)?POLYGON \(\(/);
    for (const m of [10, 45, 90, 150]) expect(stIntersects(w, nadir(EPOCH + m * MIN))).toBe(1);
    expect(stIntersects(w, nadir(EPOCH + 4 * 3600_000))).toBe(0);
    // 経度はどれも ±180° の中（日付変更線で切る）
    for (const [lon] of coords(w)) expect(Math.abs(lon)).toBeLessThanOrEqual(180);
  });

  it("前後に傾けられる衛星は、始めと終わりで前後にも広がる", () => {
    const plain = reachDuring(sat("A"), EPOCH, EPOCH + 20 * MIN)!;
    const agile = reachDuring(sat("B", { maxSquint: 20 }), EPOCH, EPOCH + 20 * MIN)!;
    // 20° 傾けると前後に約 150 km（約 20 秒の分）: 終わりの 10 秒後の真下
    const ahead = nadir(EPOCH + 20 * MIN + 10_000);
    expect(stIntersects(plain, ahead)).toBe(0);
    expect(stIntersects(agile, ahead)).toBe(1);
  });

  it("日中だけ撮る衛星は撮れるところだけ。終わりが始めより前なら NULL", () => {
    const s = sat("OPT", { daylight: true });
    const w = reachDuring(s, EPOCH, EPOCH + DAY)!;
    expect(stIntersects(w, nadir(EPOCH))).toBe(0);
    expect(reachDuring(s, EPOCH, EPOCH)).toBeNull();
  });

  it("重なった輪は 1 つに", () => {
    const sq = (x: number): [number, number][] => [[x, 0], [x + 2, 0], [x + 2, 2], [x, 2], [x, 0]];
    expect(unionWkt([sq(0), sq(1)])).toBe("POLYGON ((0 0, 3 0, 3 2, 0 2, 0 0))");
    expect(unionWkt([sq(0), sq(5)])).toMatch(/^MULTIPOLYGON \(\(\(/);
    expect(unionWkt([])).toBeNull();
  });
});

describe("SQL の関数 SAT_REACH", () => {
  const db = () => {
    const d = new Database();
    d.add("衛星", [col("衛星")], [["OPT-X1"], ["ない衛星"], [null]]);
    return d;
  };

  it("衛星名だけは今、時刻はその瞬間、始めと終わりはその間（日付だけの終わりはその日の終わりまで）", () => {
    // 「今」は決めた時刻で（衛星が経度 180 度の上に来る時刻に流すと、線が 2 本になって落ちていた）
    const NOW = EPOCH + 5 * MIN;
    vi.spyOn(Date, "now").mockReturnValue(NOW);
    setReachSatellites([sat("OPT-X1")]);
    const d = db();
    const r = d.run(`SELECT SAT_REACH("衛星") AS 今, SAT_REACH("衛星", '2026-10-07 12:00:00') AS 時点, SAT_REACH("衛星", NULL) AS 今2,
      SAT_REACH("衛星", '2026-10-07 12:00:00', '2026-10-07 13:00:00') AS 期間, SAT_REACH("衛星", '2026-10-07', '2026-10-07') AS 日 FROM "衛星"`);
    const [now, at, now2, span, day] = r.rows[0] as string[];
    expect(now).toBe(reachAt(sat("OPT-X1"), NOW));
    expect(now2).toBe(now);
    expect(at).toBe(reachAt(sat("OPT-X1"), EPOCH));
    expect(span).toBe(reachDuring(sat("OPT-X1"), EPOCH, EPOCH + 60 * MIN));
    expect(stIntersects(day, nadir(Date.UTC(2026, 9, 7, 23, 30)))).toBe(1);
    // 衛星カタログにない・名前なしは NULL
    expect(r.rows[1]).toEqual([null, null, null, null, null]);
    expect(r.rows[2]).toEqual([null, null, null, null, null]);
    d.close();
  });

  it("前の分・後の分（今から 60 分・その時刻の前後・分 1 つは前後同じ・前後 0 はその瞬間）", () => {
    setReachSatellites([sat("OPT-X1")]);
    const d = db();
    const T = "'2026-10-07 12:00:00'";
    const r = d.run(`SELECT SAT_REACH("衛星", 0, 60, ${T}), SAT_REACH("衛星", 30, 10, ${T}), SAT_REACH("衛星", 20, ${T}), SAT_REACH("衛星", 0, 0, ${T}),
      SAT_REACH("衛星", 0, 60), SAT_REACH("衛星", 60, 0, ${T}) FROM "衛星" WHERE "衛星" = 'OPT-X1'`);
    const [ahead, around, same, instant, now, back] = r.rows[0] as string[];
    expect(ahead).toBe(reachDuring(sat("OPT-X1"), EPOCH, EPOCH + 60 * MIN));
    expect(around).toBe(reachDuring(sat("OPT-X1"), EPOCH - 30 * MIN, EPOCH + 10 * MIN));
    expect(same).toBe(reachDuring(sat("OPT-X1"), EPOCH - 20 * MIN, EPOCH + 20 * MIN));
    expect(instant).toBe(reachAt(sat("OPT-X1"), EPOCH));
    expect(now).toMatch(/POLYGON/);
    expect(back).toBe(reachDuring(sat("OPT-X1"), EPOCH - 60 * MIN, EPOCH));
    // 終わりが始めより前・分のあとに分でないものは NULL
    expect(d.run(`SELECT SAT_REACH("衛星", -30, 10, ${T}), SAT_REACH("衛星", ${T}, 10) FROM "衛星" WHERE "衛星" = 'OPT-X1'`).rows[0]).toEqual([null, null]);
    expect(() => d.run(`SELECT SAT_REACH("衛星", 0, 10081) FROM "衛星"`)).toThrow(/SAT_REACH の期間は 7 日まで/);
    d.close();
  });

  it(`期間が 7 日より長ければ誤り`, () => {
    setReachSatellites([sat("OPT-X1")]);
    const d = db();
    expect(() => d.run(`SELECT SAT_REACH("衛星", '2026-10-01', '2026-10-08') FROM "衛星"`)).toThrow(/SAT_REACH の期間は 7 日まで/);
    expect(d.run(`SELECT SAT_REACH("衛星", '2026-10-01', '2026-10-07') FROM "衛星" WHERE "衛星" = 'OPT-X1'`).rows[0][0]).toMatch(/POLYGON/);
    d.close();
  });
});
