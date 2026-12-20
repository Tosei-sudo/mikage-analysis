// 表示の部品「画像を見る」の計算: 補正の組み立て（プリセット・DRA・スライダー）、はじめの補正、影から高さ（楕円体の距離・
// 吸着・見せ方）、スペクトル（線・CSV・値・目盛り）、見え方、タイルの最大ズーム、部品の一覧の 1 行。
import { describe, expect, it } from "vitest";
import { fromLonLat, toLonLat } from "ol/proj";
import {
  IMAGE_OPTS, SLIDERS, addLine, axisRange, defaultBands, firstOps, formatMetres, formatValue, geodesicMetres, hasDra, heightFromShadow, imageOpts,
  maxZoomFor, measureShadow, openedText, optsOf, pointStats, setOp, setSlider, shadowAzimuth, sliderValue, snapToShadow, sourceKey, sourceOf,
  spectrumCsv, sunText, withDra, MAX_LINES, LINE_COLORS, type Opened, type Preset, type SpectrumLine,
} from "../../src/dash/views/image-view";
import { viewPart } from "../../src/dash/views";

const opened = (o: Partial<Opened> = {}): Opened => ({
  handle: "h", name: "a.tif", image: "IMG1", catalog: "モック", files: ["a.tif"], file: 0, bands: ["1 Red", "2 Green", "3 Blue"], types: ["Byte", "Byte", "Byte"],
  eight: true, complex: "", placed: "geotransform", size: [1200, 800], footprint: null, box: [139, 35, 140, 36], resolution: 0.5, time: null, sun: null,
  look: { bands: [0, 1, 2], ops: null, noData: [], from: "" }, ...o,
});
const presets: Preset[] = [
  { id: "auto", label: "自動", ops: [{ op: "levels", inBlack: 0, inWhite: 1 }] },
  { id: "vivid", label: "鮮やか", ops: [{ op: "saturation", amount: 0.3 }] },
];

describe("補正", () => {
  it("段を変える・足す（最初の同じ段だけ。MIKAGE の Pipeline.set と同じ）", () => {
    const ops = [{ op: "contrast", amount: 0.1 }, { op: "contrast", amount: 0.2 }];
    expect(setOp(ops, "contrast", { amount: 0.5 })).toEqual([{ op: "contrast", amount: 0.5 }, { op: "contrast", amount: 0.2 }]);
    expect(setOp([], "gamma", { gamma: 1.2 })).toEqual([{ op: "gamma", gamma: 1.2 }]);
  });
  it("スライダー: 値は段から（なければ既定）、既定に戻せば段を外す", () => {
    expect(sliderValue([], "gamma")).toBe(1);
    expect(sliderValue([{ op: "gamma", gamma: 1.4 }], "gamma")).toBe(1.4);
    expect(setSlider([{ op: "autoStretch" }], "brightness", 0.2)).toEqual([{ op: "autoStretch" }, { op: "brightness", amount: 0.2 }]);
    expect(setSlider([{ op: "brightness", amount: 0.2 }], "brightness", 0)).toEqual([]);
    expect(setSlider([{ op: "sharpen", amount: 0.5, radius: 2 }], "sharpen", 1)).toEqual([{ op: "sharpen", amount: 1, radius: 2 }]);
    expect(SLIDERS.map((s) => s.label)).toEqual(["明るさ", "コントラスト", "ガンマ", "彩度", "シャープ"]);
  });
  it("DRA は先頭の 1 段（付ける・外す・あるか）", () => {
    const ops = [{ op: "saturation", amount: 0.3 }];
    expect(withDra(ops, true)).toEqual([{ op: "autoStretch" }, ...ops]);
    expect(withDra(withDra(ops, true), true)).toEqual([{ op: "autoStretch" }, ...ops]);
    expect(withDra(withDra(ops, true), false)).toEqual(ops);
    expect(hasDra(withDra(ops, true))).toBe(true);
  });
  it("見せるバンドの既定（3 つ以上はカラー、それ未満は 1 つを白黒）", () => {
    expect(defaultBands(4)).toEqual([0, 1, 2]);
    expect(defaultBands(1)).toEqual([0]);
    expect(defaultBands(2)).toEqual([0]);
  });
  it("はじめの補正: QGIS のレイヤーの補正・画像ルールが先、なければパネルのプリセットと DRA", () => {
    expect(firstOps(opened(), presets, IMAGE_OPTS)).toEqual({ ops: [{ op: "autoStretch" }, ...presets[0].ops], preset: "auto" });
    expect(firstOps(opened(), presets, { ...IMAGE_OPTS, preset: "vivid", dra: false })).toEqual({ ops: presets[1].ops, preset: "vivid" });
    expect(firstOps(opened(), presets, { ...IMAGE_OPTS, preset: "" })).toEqual({ ops: [{ op: "autoStretch" }], preset: "" });
    const layer = opened({ look: { bands: [0], ops: [{ op: "gamma", gamma: 2 }], noData: [], from: "layer" } });
    expect(firstOps(layer, presets, IMAGE_OPTS)).toEqual({ ops: [{ op: "gamma", gamma: 2 }], preset: "~layer" });
    const rule = opened({ look: { bands: [0], ops: [], noData: [], from: "rule", rule: "SAR" } });
    expect(firstOps(rule, presets, IMAGE_OPTS)).toEqual({ ops: [], preset: "~rule" });
  });
});

describe("影から高さ", () => {
  it("楕円体の上の距離（Vincenty。Flinders Peak → Buninyong 54,972.271 m）", () => {
    const flinders: [number, number] = [144 + 25 / 60 + 29.5244 / 3600, -(37 + 57 / 60 + 3.7203 / 3600)];
    const buninyong: [number, number] = [143 + 55 / 60 + 35.3839 / 3600, -(37 + 39 / 60 + 10.1561 / 3600)];
    expect(geodesicMetres(flinders, buninyong)).toBeCloseTo(54972.271, 2);
    expect(geodesicMetres([139.7, 35.7], [139.7, 35.7])).toBe(0);
    // 東京で 0.001° 北 ≒ 110.9 m
    expect(geodesicMetres([139.7, 35.7], [139.7, 35.701])).toBeCloseTo(110.93, 1);
  });
  it("高さ = 影の長さ × tan(太陽高度)、影の向きは太陽と反対", () => {
    expect(heightFromShadow(10, 45)).toBeCloseTo(10, 9);
    expect(heightFromShadow(20, 30)).toBeCloseTo(11.547, 3);
    expect(shadowAzimuth(150)).toBe(330);
    expect(shadowAzimuth(270)).toBe(90);
  });
  it("影の先を影の向きの半直線に吸着（根元より後ろには戻らない）", () => {
    // 太陽が南（180°）→ 影は北
    expect(snapToShadow([0, 0], 0, [3, 10])).toEqual([0, 10]);
    const back = snapToShadow([0, 0], 0, [3, -10]);
    expect(back[0]).toBeCloseTo(0, 9);
    expect(back[1]).toBeCloseTo(0, 9);
    const east = snapToShadow([100, 100], 90, [110, 120]);
    expect(east[0]).toBeCloseTo(110, 9);
    expect(east[1]).toBeCloseTo(100, 9);
    // 地図（Web メルカトル）で吸着した先は、経緯度でも影の向き
    const foot = fromLonLat([139.7, 35.7]);
    const tip = toLonLat(snapToShadow([foot[0], foot[1]], 330, [foot[0] - 30, foot[1] + 40]));
    expect(tip[1]).toBeGreaterThan(35.7);
    expect(tip[0]).toBeLessThan(139.7);
  });
  it("測った影 1 つ・長さの見せ方・太陽の出どころ", () => {
    const s = measureShadow(1, [139.7, 35.7], [139.7, 35.7001], { elevation: 45, azimuth: 180, origin: "metadata" });
    expect(s.shadow).toBeCloseTo(11.09, 1);
    expect(s.height).toBeCloseTo(s.shadow, 9);
    expect(formatMetres(12.345)).toBe("12.3 m");
    expect(formatMetres(1234.5)).toBe("1.235 km");
    expect(formatMetres(123456)).toBe("123.5 km");
    expect(sunText({ elevation: 41.23, azimuth: 152.04, origin: "metadata", item: "SUN_ELEVATION" }, null, String)).toBe("太陽高度 41.2°・方位 152.0°（画像のメタデータ SUN_ELEVATION）");
    expect(sunText({ elevation: 30, azimuth: null, origin: "time" }, 5, (ms) => `t${ms}`)).toBe("太陽高度 30.0°（撮像日時 t5 と位置から計算）");
    expect(sunText({ elevation: 30, azimuth: null, origin: "manual" }, null, String)).toBe("太陽高度 30.0°（入力）");
    expect(sunText(null, null, String)).toContain("太陽高度が不明");
  });
});

describe("スペクトル", () => {
  const point = (v: (number | null)[]) => ({ label: "点", where: [139, 35], bands: pointStats(v), pixels: 1 });
  it("線を足す（番号は続き・色は順に・8 本まで、古いものから消す）", () => {
    let lines: SpectrumLine[] = [];
    for (let i = 0; i < MAX_LINES + 2; i++) lines = addLine(lines, point([i]));
    expect(lines).toHaveLength(MAX_LINES);
    expect(lines[0].n).toBe(3);
    expect(lines.at(-1)?.n).toBe(10);
    expect(lines.at(-1)?.color).toBe(LINE_COLORS[(10 - 1) % LINE_COLORS.length]);
  });
  it("CSV: バンドごとの行・線ごとの列（範囲は最小・最大・標準偏差も。値のないバンドは空）", () => {
    const lines = addLine(addLine([], point([10, null, 0.000012345])), {
      label: "範囲, 3 画素", where: [139, 35, 140, 36], pixels: 3,
      bands: [{ mean: 2, min: 1, max: 3, std: 0.816496580927726, count: 3 }, { mean: 5.5, min: 5, max: 6, std: 0.5, count: 2 }, { mean: null, min: null, max: null, std: null, count: 0 }],
    });
    expect(spectrumCsv(lines, ["1 Red", "2 Green", "3 \"NIR\""])).toBe([
      "band,1 点,\"2 範囲, 3 画素\",\"2 範囲, 3 画素 min\",\"2 範囲, 3 画素 max\",\"2 範囲, 3 画素 std\"",
      "1 Red,10,2,1,3,0.8164966",
      "2 Green,,5.5,5,6,0.5",
      "\"3 \"\"NIR\"\"\",1.2345e-5,,,,",
      "",
    ].join("\n"));
    // 数は Python の f"{v:.7g}" と同じ（MIKAGE のスペクトルの CSV）
    const one = (v: number) => spectrumCsv(addLine([], point([v])), ["b"]).split("\n")[1].split(",")[1];
    expect([12345678, 1234567, 0.0001, 0.00001, -2.5, 100, 1 / 3].map(one)).toEqual(["1.234568e+7", "1234567", "0.0001", "1e-5", "-2.5", "100", "0.3333333"]);
  });
  it("値の見せ方と軸（丸い刻み・同じ値だけなら広げる・描くものがなければ null）", () => {
    expect(formatValue(null)).toBe("—");
    expect(formatValue(0)).toBe("0");
    expect(formatValue(0.25)).toBe("0.25");
    expect(formatValue(123.456)).toBe("123.46");
    expect(formatValue(4321.6)).toBe("4322");
    expect(formatValue(0.0012)).toBe("1.20e-3");
    expect(formatValue(1234567)).toBe("1.23e+6");
    expect(axisRange([])).toBeNull();
    expect(axisRange(addLine([], point([null])))).toBeNull();
    expect(axisRange(addLine([], point([12, 87, 230])))).toEqual([0, 250, 50]);
    const flat = axisRange(addLine([], point([100, 100])));
    expect(flat && flat[0] < 100 && flat[1] > 100).toBe(true);
  });
});

describe("見え方・画像", () => {
  it("見え方は既定の値を書かない（読み直せば同じ）", () => {
    expect(imageOpts({})).toEqual(IMAGE_OPTS);
    expect(optsOf(IMAGE_OPTS)).toEqual({});
    const o = { preset: "vivid", dra: false, base: "-" };
    expect(optsOf(o)).toEqual(o);
    expect(imageOpts(optsOf(o))).toEqual(o);
    expect(imageOpts({ preset: 3, dra: "yes" })).toEqual(IMAGE_OPTS);
  });
  it("画像の選び方の値（画像 ID・QGIS のレイヤー）", () => {
    expect(sourceKey({ kind: "image", id: "A:1" })).toBe("image:A:1");
    expect(sourceOf("image:A:1")).toEqual({ kind: "image", id: "A:1" });
    expect(sourceOf("layer:abc_123")).toEqual({ kind: "layer", id: "abc_123" });
    expect(sourceOf("")).toBeNull();
    expect(sourceKey(null)).toBe("");
  });
  it("タイルの最大ズーム（画素の半分まで。不明は 22）と画像の説明", () => {
    expect(maxZoomFor(null, 35)).toBe(22);
    expect(maxZoomFor(0.5, 0)).toBe(20);
    expect(maxZoomFor(10, 35)).toBe(15);
    expect(maxZoomFor(0.01, 0)).toBe(24);
    expect(openedText(opened({ time: 0, placed: "gcps", complex: "dB" }), () => "2026-12-20 10:00")).toBe("a.tif・撮像 2026-12-20 10:00・約 0.50 m/画素・1,200×800・位置 GCP・複素数（dB）");
  });
  it("部品の一覧の 1 行（画像と地図・MIKAGE に聞く・画像は選ばなくても QGIS の画像で出せる）", () => {
    const p = viewPart("image_view");
    expect(p?.group).toBe("image");
    expect(p?.mikage).toBe(true);
    expect(p?.target?.kind).toBe("TBL_IMAGE_CATALOG");
    expect(p?.target?.optional).toBe(true);
  });
});
