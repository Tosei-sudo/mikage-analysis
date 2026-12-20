// 表示の部品「天空図」の画面に依らないところ（src/dash/sky-views.ts）: 見え方・一覧に出す回・見出しの文・図の座標。
// 窓と撮像機会は MIKAGE が計算する（QGIS_SKYWATCH の mikage/tests/test_dash_views_sky.py）。
import { describe, expect, it } from "vitest";
import {
  DEFAULT_SKY_OPTS, type SkyPass, angleText, satelliteNames, shownPasses, skyOptsOf, skyOptsValue, skySummary, skyXY, wayText, windowPath,
} from "../../src/dash/sky-views";

function pass(more: Partial<SkyPass> = {}): SkyPass {
  return {
    time: 0, satellite: "OPT-X1", name: "OPT-X1", mode: "", sar: false, azimuth: 90, elevation: 45, incidence: 40, offNadir: 38, side: "right",
    ascending: false, inside: true, edge: false, depth: "0.0〜2.4 m", sun: "中まで", overlap: "", squint: "—", swung: false, ...more,
  };
}

describe("見え方", () => {
  it("既定は今から 7 日・窓に入る回だけ。読めない値は既定、既定と同じものは残さない。上限は MIKAGE の値", () => {
    expect(skyOptsOf({})).toEqual(DEFAULT_SKY_OPTS);
    expect(skyOptsOf({ days: 15, kinds: ["SAR", 3, ""], outside: "y" })).toEqual({ ...DEFAULT_SKY_OPTS, kinds: ["SAR"] });
    expect(skyOptsOf({ days: 2.5 }).days).toBe(7);
    expect(skyOptsOf({ days: 10 }, 5).days).toBe(5);
    const o = skyOptsOf({ days: 14, satellites: "SAR-Y1", outside: true, sunInside: true });
    expect(skyOptsValue(o)).toEqual({ days: 14, satellites: "SAR-Y1", outside: true, sunInside: true });
    expect(skyOptsValue(DEFAULT_SKY_OPTS)).toEqual({});
    expect(satelliteNames("SAR-Y1, OPT-X2、SAR-Y1\n ")).toEqual(["SAR-Y1", "OPT-X2"]);
  });
});

describe("一覧と見出し", () => {
  const passes = [
    pass({ time: 1 }), pass({ time: 2, inside: false, depth: "" }), pass({ time: 3, sun: "日陰" }),
    pass({ time: 4, satellite: "SAR-Y1（スポットライト）", sar: true, sun: "", overlap: "屋根", squint: "前 8.2°", swung: true }),
  ];

  it("窓に入る回だけ（窓の外も・中まで日が差す回だけ）", () => {
    expect(shownPasses(passes, { outside: false, sunInside: false }).map((p) => p.time)).toEqual([1, 3, 4]);
    expect(shownPasses(passes, { outside: true, sunInside: false }).map((p) => p.time)).toEqual([1, 2, 3, 4]);
    expect(shownPasses(passes, { outside: false, sunInside: true }).map((p) => p.time)).toEqual([1, 4]);
  });

  it("見通しのドックと同じ見出し（前後に振った回・除いた回・重なり・問題）", () => {
    expect(skySummary({ passes, problems: [] }, { sunInside: true }, "期間")).toBe(
      "撮像機会 4 回のうち、窓に入るのは 3 回（期間）。うち 1 回は前後に振って窓に入れる。中まで日が差さない 1 回は除外。SAR の 1 回は点と同じ距離に建物の面が重なる（「重なり」の列）",
    );
    // 窓に入らない、前後に振れる衛星もない: 理由を添える
    expect(skySummary({ passes: [pass({ inside: false })], problems: ["障害"] }, { sunInside: false }, "期間")).toBe(
      "撮像機会 1 回のうち、窓に入るのは 0 回（期間）。真横でしか撮らない衛星では、開口部の向きによっては窓に入らない（前後に振れる衛星なら入ることがある）。障害",
    );
    expect(wayText(pass({ ascending: true, side: "left" }))).toBe("昇交・左");
    expect(angleText(pass({ incidence: 34.25, edge: true }))).toBe("34.3°（縁）");
  });
});

describe("図", () => {
  it("上が北・時計回り、外周が地平線・中心が真上", () => {
    const near = (p: [number, number], q: [number, number]) => { expect(p[0]).toBeCloseTo(q[0], 6); expect(p[1]).toBeCloseTo(q[1], 6); };
    near(skyXY(100, 90, 0, 0), [100, 10]);
    near(skyXY(100, 90, 90, 0), [190, 100]);
    near(skyXY(100, 90, 180, 45), [100, 145]);
    near(skyXY(100, 90, 270, 90), [100, 100]);
    near(skyXY(100, 90, 0, -5), [100, 10]);
  });

  it("窓は方位 1° ごとの四角", () => {
    const d = windowPath([[90, 30, 60], [91, 30, 60]], 100, 90);
    expect(d.match(/M/g)).toHaveLength(2);
    expect(d.startsWith("M")).toBe(true);
    expect(windowPath([], 100, 90)).toBe("");
  });
});
