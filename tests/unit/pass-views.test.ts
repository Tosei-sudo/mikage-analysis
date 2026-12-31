// 表示の部品「衛星パス」の画面に依らないところ（src/dash/pass-views.ts）: 見え方・描く衛星の選び方・地図に重ねる行。
// 軌跡・撮像可能な範囲の計算そのものは tests/compare（MIKAGE と比べる）。
import { describe, expect, it } from "vitest";
import type { SatelliteSpec } from "../../src/orbit/satellites";
import { satelliteTrack } from "../../src/orbit/track";
import { DEFAULT_PASS_OPTS, MAX_PASS_SATS, passColor, passLayer, passOptsOf, passOptsValue, passSats, passSpan } from "../../src/dash/pass-views";

const MIN = 60_000;
const L1 = "1 25544U 98067A   26280.50000000  .00016717  00000-0  10270-3 0  9994";
const L2 = "2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815399432717";
const EPOCH = Date.UTC(2026, 9, 7, 12);

function sat(name: string, more: Partial<SatelliteSpec> = {}): SatelliteSpec {
  return {
    name, id: name, tle1: L1, tle2: L2, maxOffNadir: 30, minOffNadir: 0, swath: 10, length: 10, scenesPerPass: 1, minInterval: 0, maxPerDay: 0, leadTime: 0,
    series: "", lookSide: "both", sar: false, daylight: false, kindName: "光学", source: "カタログ", maxSquint: 0, ...more,
  };
}

describe("見え方", () => {
  it("既定は時点の前後 50 分・時刻の印あり・今に追従。読めない値は既定、既定と同じものは残さない", () => {
    expect(passOptsOf({})).toEqual(DEFAULT_PASS_OPTS);
    expect(passOptsOf({ mode: "x", window: 7, days: 4, maxOffNadir: 99, minSun: 5, ticks: "y", kinds: [1, "", "SAR"], catalog: -1 })).toEqual({ ...DEFAULT_PASS_OPTS, kinds: ["SAR"] });
    const o = passOptsOf({ mode: "range", days: 3, maxOffNadir: 25, minSun: 10, ticks: false, follow: false, satellites: "SAR-Y", catalog: 1 });
    expect(o).toMatchObject({ mode: "range", days: 3, maxOffNadir: 25, minSun: 10, ticks: false, follow: false, satellites: "SAR-Y", catalog: 1 });
    expect(passOptsValue(o)).toEqual({ mode: "range", days: 3, maxOffNadir: 25, minSun: 10, ticks: false, follow: false, satellites: "SAR-Y", catalog: 1 });
    expect(passOptsValue(DEFAULT_PASS_OPTS)).toEqual({});
    expect(passOptsOf({ minSun: 0 }).minSun).toBe(0);
  });

  it("描く期間: 時点はその前後、期間はその時刻から", () => {
    expect(passSpan({ mode: "at", window: 15, days: 1 }, EPOCH)).toEqual([EPOCH - 15 * MIN, EPOCH + 15 * MIN]);
    expect(passSpan({ mode: "range", window: 15, days: 3 }, EPOCH)).toEqual([EPOCH, EPOCH + 3 * 86_400_000]);
  });
});

describe("描く衛星", () => {
  const all = [
    sat("OPT-X1", { aliases: ["OX1"], series: "OPT-X" }),
    sat("SAR-Y1", { mode: "ストリップマップ", sar: true, kindName: "SAR", series: "SAR-Y" }),
    sat("SAR-Y1", { mode: "スポットライト", sar: true, kindName: "SAR", series: "SAR-Y", primary: false }),
    sat("SAR-Y2", { mode: "スポットライト", sar: true, kindName: "SAR", series: "SAR-Y" }),
    sat("SAR-Y2", { mode: "ストリップマップ", sar: true, kindName: "SAR", series: "SAR-Y" }),
  ];

  it("1 機 1 つ（いつものモード、なければはじめのもの）。種別・衛星名で絞る", () => {
    const one = passSats(all, [], { kinds: [], satellites: "" });
    expect(one.sats.map((s) => `${s.name}/${s.mode ?? ""}`)).toEqual(["OPT-X1/", "SAR-Y1/ストリップマップ", "SAR-Y2/スポットライト"]);
    expect(one).toMatchObject({ more: 0, unknown: [] });
    expect(passSats(all, [], { kinds: ["SAR"], satellites: "" }).sats.map((s) => s.name)).toEqual(["SAR-Y1", "SAR-Y2"]);
    expect(passSats(all, [], { kinds: [], satellites: "opt" }).sats.map((s) => s.name)).toEqual(["OPT-X1"]);
  });

  it("ほかのパネルで選んだ衛星（名前・ID・別名、大文字小文字・記号は問わない）があればそれだけ。ないものは知らせる", () => {
    const r = passSats(all, ["ox1", "SAR Y2", "ない衛星"], { kinds: ["SAR"], satellites: "" });
    expect(r.sats.map((s) => s.name)).toEqual(["OPT-X1", "SAR-Y2"]);
    expect(r.unknown).toEqual(["ない衛星"]);
  });

  it(`多ければはじめの ${MAX_PASS_SATS} 機（残りの数）`, () => {
    const many = Array.from({ length: 13 }, (_, i) => sat(`S${i}`));
    const r = passSats(many, [], { kinds: [], satellites: "" });
    expect(r.sats).toHaveLength(MAX_PASS_SATS);
    expect(r.more).toBe(13 - MAX_PASS_SATS);
  });
});

describe("地図に重ねる行", () => {
  const a = satelliteTrack(sat("A", { maxOffNadir: 30, minOffNadir: 10 }), EPOCH - 50 * MIN, EPOCH + 50 * MIN, { at: EPOCH })!;
  const b = satelliteTrack(sat("B", { mode: "スポットライト", sar: true, kindName: "SAR", maxSquint: 20 }), EPOCH - 50 * MIN, EPOCH + 50 * MIN, { at: EPOCH })!;

  it("衛星ごとの色で、撮像可能な範囲・前後に振って撮れる範囲・地上軌跡・時刻・衛星の位置（行と見た目は同じ数）", () => {
    const l = passLayer([a, b], EPOCH, true);
    expect(l.columns).toEqual(["SHAPE", "種類", "衛星", "時刻"]);
    expect(l.looks).toHaveLength(l.rows.length);
    expect(l.colors).toEqual({ A: passColor(0), "B（スポットライト）": passColor(1) });
    const kinds = (name: string) => new Set(l.rows.filter((r) => r[2] === name).map((r) => r[1]));
    expect(kinds("A")).toEqual(new Set(["撮像可能な範囲", "地上軌跡", "時刻", "衛星の位置"]));
    expect(kinds("B（スポットライト）")).toEqual(new Set(["撮像可能な範囲", "前後に振って撮像可能な範囲", "地上軌跡", "時刻", "衛星の位置"]));
    for (const [i, r] of l.rows.entries()) {
      const shape = String(r[0]);
      if (r[1] === "撮像可能な範囲" || r[1] === "前後に振って撮像可能な範囲") expect(shape).toMatch(/^(MULTI)?POLYGON/);
      if (r[1] === "地上軌跡") expect(shape).toMatch(/^LINESTRING/);
      if (r[1] === "時刻") {
        expect(shape).toMatch(/^POINT/);
        expect(l.looks[i]?.label).toBe(String(r[3]).slice(11, 16));
      }
    }
    const here = l.rows.findIndex((r) => r[1] === "衛星の位置" && r[2] === "A");
    expect(l.looks[here]).toMatchObject({ size: 7, label: "A" });
  });

  it("時刻の印を出さない・期間（時点なし）は衛星の位置なし", () => {
    const l = passLayer([a], null, false);
    expect(new Set(l.rows.map((r) => r[1]))).toEqual(new Set(["撮像可能な範囲", "地上軌跡"]));
  });
});
