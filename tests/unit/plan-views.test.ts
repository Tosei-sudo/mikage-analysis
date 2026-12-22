// 撮像計画の表示の部品（撮像の機会・次に撮れる日）の画面に依らないところ（src/dash/plan-views.ts）と、
// 表示の部品が地図に重ねるもの（src/dash/view-layers.ts）。計算そのものは tests/compare（MIKAGE と比べる）。
import { describe, expect, it } from "vitest";
import type { Opportunity } from "../../src/orbit/access";
import type { SatelliteSpec } from "../../src/orbit/satellites";
import {
  DEFAULT_PLAN_OPTS, coverText, dayTicks, lonLatOfText, nextShots, pickSats, planOptsOf, planOptsValue, rowLabel, sideText, squintText,
  targetOfDrawn, targetOfRow, timelineLanes, waitClassOf, waitOf, waitText,
} from "../../src/dash/plan-views";
import { lineWkt, pointWkt, polygonWkt, setViewLayer, viewLayers, viewMapInputs, viewSpec } from "../../src/dash/view-layers";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

function sat(name: string, more: Partial<SatelliteSpec> = {}): SatelliteSpec {
  return {
    name, id: name, tle1: "", tle2: "", maxOffNadir: 30, minOffNadir: 0, swath: 10, length: 10, scenesPerPass: 1, minInterval: 0, maxPerDay: 0, leadTime: 0,
    series: "", lookSide: "both", sar: false, daylight: true, kindName: "光学", source: "カタログ", maxSquint: 0, ...more,
  };
}

function op(satellite: number, target: number, time: number, more: Partial<Opportunity> = {}): Opportunity {
  return {
    satellite, target, time, offNadir: 10, incidence: 11, elevation: 79, side: "right", ascending: true, sunElevation: 40, range: 600, width: 0, strips: 1,
    length: 0, frames: 1, coverage: 1, window: [time, time], along: [0, 0], tleAge: 1, azimuth: 90, satEcef: [0, 0, 0], orbitRadius: 7000, squint: 0, shift: 0,
    ...more,
  } as Opportunity;
}

describe("対象", () => {
  it("経度・緯度の文字: 「経度, 緯度」・逆に書いたもの・北緯東経の書き方", () => {
    expect(lonLatOfText("139.7, 35.3")).toEqual([139.7, 35.3]);
    expect(lonLatOfText("139.7 35.3")).toEqual([139.7, 35.3]);
    expect(lonLatOfText("139.7、35.3")).toEqual([139.7, 35.3]);
    expect(lonLatOfText("35.3, 139.7")).toEqual([139.7, 35.3]);
    expect(lonLatOfText("-70.5, -33.4")).toEqual([-70.5, -33.4]);
    expect(lonLatOfText("35.3N 139.7E")).toEqual([139.7, 35.3]);
    expect(lonLatOfText("33.4S, 70.5W")).toEqual([-70.5, -33.4]);
    expect(lonLatOfText("35.3北 139.7東")).toEqual([139.7, 35.3]);
    expect(lonLatOfText("")).toBeNull();
    expect(lonLatOfText("東京")).toBeNull();
    expect(lonLatOfText("200, 100")).toBeNull();
  });

  it("行 → 対象: SHAPE の WKT（多角形は中の点・面のセル）、なければ経度・緯度の列。位置なしは null", () => {
    const area = targetOfRow({ NAMED_AREA_ID: "NA-1", NAME: "横須賀", SHAPE: "POLYGON ((139.6 35.2, 139.8 35.2, 139.8 35.4, 139.6 35.4, 139.6 35.2))" }, "横須賀");
    expect(area?.label).toBe("横須賀");
    expect(area?.center[0]).toBeCloseTo(139.7, 6);
    expect(area?.center[1]).toBeCloseTo(35.3, 6);
    expect(area?.cells?.length).toBeGreaterThan(10);
    // 凹んだ形: 中の点は形の中
    const bent = targetOfRow({ SHAPE: "POLYGON ((0 0, 10 0, 10 10, 9 10, 9 1, 1 1, 1 10, 0 10, 0 0))" }, "U");
    const [x, y] = bent!.center;
    expect(x <= 1 || x >= 9 || y <= 1).toBe(true);
    const pt = targetOfRow({ SHAPE: "POINT (139.7 35.3)" }, "点");
    expect(pt).toMatchObject({ label: "点", center: [139.7, 35.3], cells: null });
    expect(targetOfRow({ LON: 139.7, LAT: "35.3" }, "列")).toMatchObject({ center: [139.7, 35.3] });
    expect(targetOfRow({ 経度: 139.7, 緯度: 35.3 }, "列")).toMatchObject({ center: [139.7, 35.3] });
    expect(targetOfRow({ NAME: "位置なし" }, "x")).toBeNull();
    expect(targetOfRow({ LON: 500, LAT: 35 }, "x")).toBeNull();
  });

  it("行の名前: 名前らしい列（ID と違えば ID を添える）、なければ ID", () => {
    expect(rowLabel({ NAMED_AREA_ID: "NA-1", NAME: "横須賀" }, "NA-1")).toBe("横須賀（NA-1）");
    expect(rowLabel({ NAMED_AREA_ID: "NA-1", AREA_NAME: "NA-1" }, "NA-1")).toBe("NA-1");
    expect(rowLabel({ NAMED_AREA_ID: "NA-1" }, "NA-1")).toBe("NA-1");
  });

  it("地図で置いた点・描いた範囲 → 対象", () => {
    expect(targetOfDrawn({ kind: "point", point: [139.7, 35.3] } as never, "地点")).toEqual({ label: "地点", center: [139.7, 35.3], points: [], cells: null });
    const t = targetOfDrawn({ kind: "polygon", rings: [[[139.6, 35.2], [139.8, 35.2], [139.8, 35.4], [139.6, 35.4]]] } as never, "範囲");
    expect(t?.center[0]).toBeCloseTo(139.7, 6);
    expect(t?.cells?.length).toBeGreaterThan(10);
    expect(targetOfDrawn(null, "x")).toBeNull();
    expect(targetOfDrawn({ kind: "polygon", rings: [[[0, 0], [1, 1]]] } as never, "x")).toBeNull();
  });
});

describe("見え方", () => {
  it("読めない値は既定。既定と同じものは書かない", () => {
    expect(planOptsOf({})).toEqual(DEFAULT_PLAN_OPTS);
    expect(planOptsOf({}, { days: 7 }).days).toBe(7);
    const o = planOptsOf({ days: 4, kinds: ["SAR", 3, ""], maxOffNadir: 200, minSun: -40, cloudMax: 50, daylight: "x", map: false });
    expect(o).toMatchObject({ days: 3, kinds: ["SAR"], maxOffNadir: null, minSun: 10, cloudMax: 50, daylight: "optical", map: false });
    expect(planOptsOf({ maxOffNadir: 25, daylight: "none" })).toMatchObject({ maxOffNadir: 25, daylight: "none" });
    expect(planOptsValue({ ...DEFAULT_PLAN_OPTS, days: 7, kinds: ["光学"] })).toEqual({ days: 7, kinds: ["光学"] });
    expect(planOptsValue({ ...DEFAULT_PLAN_OPTS, days: 7 }, { days: 7 })).toEqual({});
    expect(planOptsOf(planOptsValue({ ...DEFAULT_PLAN_OPTS, cloudMax: 60 }))).toEqual({ ...DEFAULT_PLAN_OPTS, cloudMax: 60 });
  });

  it("衛星を絞る: 種別・衛星名・シリーズ・別名（前の一致。記号・大小は見ない）", () => {
    const sats = [
      sat("WorldView-3", { series: "WorldView" }), sat("ASNARO-2", { sar: true, kindName: "SAR", aliases: ["ASNARO2"] }),
      sat("ICEYE-X27", { sar: true, kindName: "SAR", mode: "スポットライト" }),
    ];
    expect(pickSats(sats, { kinds: [], satellites: "" })).toHaveLength(3);
    expect(pickSats(sats, { kinds: ["SAR"], satellites: "" }).map((s) => s.name)).toEqual(["ASNARO-2", "ICEYE-X27"]);
    expect(pickSats(sats, { kinds: [], satellites: "worldview" }).map((s) => s.name)).toEqual(["WorldView-3"]);
    expect(pickSats(sats, { kinds: [], satellites: "asnaro2, iceye" }).map((s) => s.name)).toEqual(["ASNARO-2", "ICEYE-X27"]);
    expect(pickSats(sats, { kinds: ["光学"], satellites: "ICEYE" })).toEqual([]);
  });
});

describe("機会の言い方（MIKAGE の撮像計画の一覧と同じ）", () => {
  it("方向・前後の傾き・被覆", () => {
    expect(sideText(op(0, 0, 0, { side: "left", ascending: false }))).toBe("左・南行");
    expect(sideText(op(0, 0, 0))).toBe("右・北行");
    expect(squintText(op(0, 0, 0, { squint: 12.4 }), sat("a"))).toBe("—");
    expect(squintText(op(0, 0, 0, { squint: 12.4 }), sat("a", { maxSquint: 20 }))).toBe("前 12°");
    expect(squintText(op(0, 0, 0, { squint: -3.6 }), sat("a", { maxSquint: 20 }))).toBe("後 4°");
    expect(squintText(op(0, 0, 0, { squint: 0.2 }), sat("a", { maxSquint: 20 }))).toBe("0°");
    expect(coverText(op(0, 0, 0))).toBe("1 シーン");
    expect(coverText(op(0, 0, 0, { width: 12.3 }))).toBe("1 シーン（幅 12 km）");
    expect(coverText(op(0, 0, 0, { width: 30, strips: 2, frames: 3 }))).toBe("6 シーン（横 2 × パス方向 3）");
    expect(coverText(op(0, 0, 0, { cells: new Float32Array(4), coverage: 0.42 }))).toBe("42%");
    expect(coverText(op(0, 0, 0, { cells: new Float32Array(4), coverage: 0.999 }))).toBe("全域");
  });

  it("待ち時間の言い方と段", () => {
    expect(waitText(25 * 60_000)).toBe("あと 25 分");
    expect(waitText(5 * HOUR + 10 * 60_000)).toBe("あと 5 時間");
    expect(waitText(2 * DAY + 3 * HOUR)).toBe("あと 2 日 3 時間");
    expect(waitText(DAY + 23.7 * HOUR)).toBe("あと 2 日");
    expect(waitText(3 * DAY)).toBe("あと 3 日");
    expect(waitClassOf(null)).toBe("期間内なし");
    expect(waitClassOf(DAY)).toBe("24 時間以内");
    expect(waitClassOf(DAY + 1)).toBe("3 日以内");
    expect(waitClassOf(3 * DAY + 1)).toBe("それより先");
  });
});

describe("次に撮れる日", () => {
  const sats = [sat("OPT-1"), sat("SAR-1", { sar: true, kindName: "SAR" })];
  const now = 1_000 * DAY;

  it("対象ごとに次の光学・SAR（今より後）。光学は雲の多い回を見送り、その数を数える", () => {
    const ops = [
      op(0, 0, now - HOUR),
      op(0, 0, now + 2 * HOUR, { cloud: 80 }),
      op(1, 0, now + 5 * HOUR),
      op(0, 0, now + 6 * HOUR, { cloud: 60 }),
      op(0, 0, now + 30 * HOUR, { cloud: 20 }),
      op(0, 0, now + 40 * HOUR, { cloud: 90 }),
      op(1, 0, now + 50 * HOUR),
      op(0, 1, now + 3 * HOUR, { cloud: null }),
    ];
    const [a, b, c] = nextShots(ops, sats, 3, now, 30);
    expect(a.optical).toMatchObject({ time: now + 30 * HOUR, satellite: "OPT-1", index: 4, cloud: 20 });
    expect(a.sar).toMatchObject({ time: now + 5 * HOUR, satellite: "SAR-1", index: 2 });
    expect(a.cloudy).toBe(2);
    expect(a.count).toEqual({ optical: 4, sar: 2 });
    // 雲量の分からない回は撮れるとみなす
    expect(b.optical).toMatchObject({ time: now + 3 * HOUR, cloud: null });
    expect(b.sar).toBeNull();
    expect(c).toMatchObject({ optical: null, sar: null, cloudy: 0 });
    expect(waitOf(a, "any", now)).toBe(5 * HOUR);
    expect(waitOf(a, "optical", now)).toBe(30 * HOUR);
    expect(waitOf(b, "sar", now)).toBeNull();
    expect(waitOf(c, "any", now)).toBeNull();
    // 雲量の上限を上げると早い回で撮れる
    expect(nextShots(ops, sats, 1, now, 85)[0]).toMatchObject({ optical: { time: now + 2 * HOUR }, cloudy: 0 });
  });
});

describe("時間軸", () => {
  it("1 行 1 衛星（モードはまとめる）、名前の順。同じパスのモード違いは 1 本", () => {
    const sats = [
      sat("SAR-Y2", { sar: true, mode: "ストリップマップ" }), sat("SAR-Y2", { sar: true, mode: "スポットライト" }), sat("OPT-X10"), sat("OPT-X2"),
    ];
    const ops = [op(2, 0, 50_000), op(0, 0, 1_000_000), op(1, 0, 1_000_500), op(3, 0, 10), op(0, 1, 1_000_000), op(0, 0, 9_000_000)];
    const lanes = timelineLanes(ops, sats);
    expect(lanes.map((l) => l.label)).toEqual(["OPT-X2", "OPT-X10", "SAR-Y2"]);
    expect(lanes[2].bars).toEqual([[1, 2], [4], [5]]);
    expect(lanes[0].bars).toEqual([[3]]);
  });

  it("日の区切り（表示の時間帯の 0 時）", () => {
    const start = Date.UTC(2026, 11, 20, 1, 0);
    const ticks = dayTicks(start, start + 3 * DAY, 9 * HOUR);
    expect(ticks).toHaveLength(3);
    expect(ticks[0].x).toBeCloseTo((Date.UTC(2026, 11, 20, 15, 0) - start) / (3 * DAY), 9);
  });
});

describe("地図に重ねるもの", () => {
  it("線は日付変更線で切る・多角形は経度を連続に・点", () => {
    expect(lineWkt([[170, 0], [179, 1]])).toBe("LINESTRING (170 0, 179 1)");
    expect(lineWkt([[170, 0], [179, 1], [-179, 2], [-170, 3]])).toBe("MULTILINESTRING ((170 0, 179 1, 180 1.5), (-180 1.5, -179 2, -170 3))");
    expect(lineWkt([[0, 0]])).toBeNull();
    expect(polygonWkt([[[179, 0], [-179, 0], [-179, 1], [179, 1]]])).toMatch(/^POLYGON \(\(179 0, 181 0, 181 1, 179 1, 179 0\)\)$|^POLYGON \(\(179 0, -179 0/);
    expect(polygonWkt([[[0, 0], [1, 0]]])).toBeNull();
    expect(pointWkt([139.123456789, 35.1])).toBe("POINT (139.123457 35.1)");
  });

  it("部品ごとに 1 つ置き、null で外す", () => {
    setViewLayer("a", { title: "撮像の機会", specs: [viewSpec("撮像の機会", { color: "種類" })], columns: ["SHAPE", "種類"], rows: [["POINT (0 0)", "撮像範囲"]] });
    setViewLayer("b", { title: "次に撮れる日", specs: [viewSpec("次に撮れる日")], columns: ["SHAPE"], rows: [], selected: new Set([0]) });
    const inputs = viewMapInputs(viewLayers.value);
    expect(inputs.map((x) => [x.key, x.title])).toEqual([["view:a", "撮像の機会"], ["view:b", "次に撮れる日"]]);
    expect(inputs[0].specs[0]).toMatchObject({ draw: "area", place: { kind: "wkt", col: "SHAPE" }, color: "種類", visible: true });
    expect([...inputs[1].selected]).toEqual([0]);
    setViewLayer("a", null);
    setViewLayer("x", null);
    expect(viewMapInputs(viewLayers.value).map((x) => x.key)).toEqual(["view:b"]);
    setViewLayer("b", null);
    expect(viewMapInputs(viewLayers.value)).toEqual([]);
  });
});
