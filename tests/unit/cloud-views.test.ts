// 表示の部品「雲量マップ」の画面に依らないところ（src/orbit/cloud-grid.ts・src/dash/cloud-views.ts）: 格子・色・時刻の文・
// 予報を 1 つの形に・1 時刻の地図の行・文字。格子と段・予報からの差の文は tests/compare で MIKAGE と比べる。
// 予報ファイルの格子は MIKAGE が読む（QGIS_SKYWATCH の mikage/tests/test_dash_views_cloud_map.py）。
import { describe, expect, it } from "vitest";
import { cloudTimeText, gridPlaces, leadText, mapGrid, nearestIndex, styleColor, styleCss } from "../../src/orbit/cloud-grid";
import type { CloudForecasts } from "../../src/orbit/weather";
import {
  DEFAULT_CLOUD_OPTS, type CloudMapData, cellRows, cloudOptsOf, cloudOptsValue, dataOfForecasts, dataOfWindow, frameText, legendGradient, legendItems, movedAway,
  sourceText, statusText,
} from "../../src/dash/cloud-views";

const H = 3600000;
const T0 = Date.UTC(2026, 10, 8, 6);

describe("格子・色・時刻", () => {
  it("地図の範囲を 1 辺 20 点までの 0.25° の倍数の間隔に（北の行から・行の中は西から）", () => {
    const g = mapGrid(139, 35, 141, 36.5);
    expect(g.step).toBe(0.25);
    expect(g.lons[0]).toBe(139);
    expect(g.lons.at(-1)).toBe(141);
    expect(g.lats[0]).toBe(36.5);
    expect(g.lats.at(-1)).toBe(35);
    const world = mapGrid(-180, -90, 180, 90);
    expect(world.step).toBe(18);
    expect(world.lons.length).toBeLessThanOrEqual(21);
    expect(gridPlaces({ step: 1, lons: [1, 2], lats: [5, 4] })).toEqual([[1, 5], [2, 5], [1, 4], [2, 4]]);
  });

  it("色は段の間をつなぎ、外は端の段（MIKAGE の色の帯と同じ）", () => {
    expect(styleColor("color", 0)).toEqual([0x2b, 0x8a, 0x3e, 70]);
    expect(styleColor("color", 100)).toEqual([0xe0, 0x31, 0x31, 195]);
    expect(styleColor("color", 120)).toEqual([0xe0, 0x31, 0x31, 195]);
    expect(styleColor("color", -5)).toEqual([0x2b, 0x8a, 0x3e, 70]);
    expect(styleColor("white", 10)).toEqual([255, 255, 255, 20]);
    expect(styleColor("color", 45)).toEqual([Math.round((0x94 + 0xfa) / 2), Math.round((0xd8 + 0xb0) / 2), Math.round((0x2d + 0x05) / 2), Math.round((160 + 175) / 2)]);
    expect(styleCss("white", 0)).toBe("rgba(255,255,255,0)");
    expect(legendItems("white")).toEqual([["rgba(255,255,255,0)", "雲量 0 %"], ["rgba(255,255,255,0.157)", "雲量 20 %"], ["rgba(248,249,250,0.588)", "雲量 60 %"], ["rgba(233,236,239,0.922)", "雲量 100 %"]]);
    expect(legendGradient("color")).toMatch(/^linear-gradient\(to right, rgba\(43,138,62,0\.275\) 0%, .* 100%\)$/);
  });

  it("時刻は UTC と日本時間（日が違えば月日も）。予報からの差は時間で、作った時刻がなければ書かない", () => {
    expect(cloudTimeText(T0, "jst")).toBe("2026-11-08 06:00 UTC（日本時間 15:00）");
    expect(cloudTimeText(T0 + 12 * H, "jst")).toBe("2026-11-08 18:00 UTC（日本時間 11-09 03:00）");
    expect(cloudTimeText(T0, "utc")).toBe("2026-11-08 06:00 UTC");
    expect(leadText(T0 + 6 * H, T0)).toBe("予報 +6 h");
    expect(leadText(T0 - 3 * H, T0)).toBe("予報 −3 h");
    expect(leadText(T0, NaN)).toBe("");
    expect(nearestIndex([T0, T0 + H, T0 + 2 * H], T0 + 1.4 * H)).toBe(1);
    expect(nearestIndex([T0, T0 + H], T0 + 0.5 * H)).toBe(0);
    expect(nearestIndex([], T0)).toBe(0);
  });
});

describe("見え方", () => {
  it("既定は色分け・過去分なし・再生しない。読めない値は既定、既定と同じものは残さない", () => {
    expect(cloudOptsOf({})).toEqual(DEFAULT_CLOUD_OPTS);
    expect(cloudOptsOf({ style: "white", past: 200, play: true })).toEqual({ style: "white", past: 92, play: true });
    expect(cloudOptsOf({ style: "red", past: -3.5, play: "y" })).toEqual({ ...DEFAULT_CLOUD_OPTS, past: 0 });
    expect(cloudOptsValue(DEFAULT_CLOUD_OPTS)).toEqual({});
    expect(cloudOptsValue({ ...DEFAULT_CLOUD_OPTS, past: 3 })).toEqual({ past: 3 });
  });
});

describe("予報を格子に", () => {
  const grid = { step: 0.25, lons: [139.5, 139.75], lats: [35.75, 35.5] };
  const box: CloudMapData["box"] = [139.5, 35.5, 139.75, 35.75];

  it("サービスの升ごとの予報: 時刻は全部の升を合わせ、その時刻の値がない升は空", () => {
    const f: CloudForecasts = new Map([
      ["35.75,139.5", { times: [T0, T0 + H], cover: [10, 20.4] }],
      ["35.5,139.75", { times: [T0 + H, T0 + 2 * H], cover: [NaN, 80] }],
    ]);
    f.issued = T0 - 6 * H;
    const d = dataOfForecasts(grid, f, "Open-Meteo", box);
    expect(d.times).toEqual([T0, T0 + H, T0 + 2 * H]);
    expect(d.cover).toEqual([[10, 20.4, null], [null, null, null], [null, null, null], [null, null, 80]]);
    expect(d.issued).toBe(T0 - 6 * H);
    expect(statusText(d)).toBe("Open-Meteo: 2 × 2 点（0.25° 間隔）・3 時刻・予報の作成 2026-11-08 00:00 UTC");
    expect(frameText(d, 1)).toBe("2026-11-08 07:00 UTC（日本時間 16:00）・予報 +7 h");
    expect(frameText(d, 9)).toBe("");
  });

  it("1 時刻の行: 値のある升だけを面に（0〜100 の整数・偶数へ丸め）、塗りは見た目の色", () => {
    const d = dataOfForecasts(grid, new Map([["35.75,139.5", { times: [T0], cover: [20.5] }], ["35.5,139.5", { times: [T0], cover: [130] }]]), "x", box);
    const c = cellRows(d, 0, "color");
    expect(c.columns).toEqual(["SHAPE", "雲量（%）", "経度", "緯度"]);
    expect(c.rows).toEqual([
      ["POLYGON ((139.375 35.625, 139.625 35.625, 139.625 35.875, 139.375 35.875, 139.375 35.625))", 20, 139.5, 35.75],
      ["POLYGON ((139.375 35.375, 139.625 35.375, 139.625 35.625, 139.375 35.625, 139.375 35.375))", 100, 139.5, 35.5],
    ]);
    expect(c.fills).toEqual([styleCss("color", 20), styleCss("color", 100)]);
    // 極の升は 90° で切る
    const pole = cellRows({ ...d, lats: [90, 89.75], cover: [[50], [null], [null], [null]] }, 0, "white");
    expect(pole.rows[0][0]).toBe("POLYGON ((139.375 89.875, 139.625 89.875, 139.625 90, 139.375 90, 139.375 89.875))");
  });

  it("MIKAGE の窓口の答え（予報ファイル）: そのまま。形が違えば理由", () => {
    const a = { label: "GFS", file: "gfs_tcdc_2026110800.tif", step: 0.25, lons: grid.lons, lats: grid.lats, issued: T0, times: [T0, T0 + 3 * H],
      cover: [[10, null], [20, 30], [null, null], [40, 50]] };
    const d = dataOfWindow(a, box);
    expect(d.cover).toEqual(a.cover);
    expect(d.file).toBe("gfs_tcdc_2026110800.tif");
    expect(statusText(d)).toBe("GFS（gfs_tcdc_2026110800.tif）: 2 × 2 点（0.25° 間隔）・2 時刻・予報の作成 2026-11-08 06:00 UTC");
    expect(Number.isNaN(dataOfWindow({ ...a, issued: null }, box).issued)).toBe(true);
    expect(() => dataOfWindow({ ...a, cover: [[1]] }, box)).toThrow(/形が違う/);
    expect(() => dataOfWindow(null, box)).toThrow(/形が違う/);
  });
});

describe("文字", () => {
  it("予報の元（MIKAGE のドックと同じ言い方。予報ファイルは MIKAGE から開いたときだけ）", () => {
    expect(sourceText(null, false)).toBe("雲量予報は使わない（組織の設定）");
    expect(sourceText({ url: "https://api.open-meteo.com/v1/forecast", label: "Open-Meteo", file: "", folder: "" }, false)).toBe("Open-Meteo（地図の表示範囲を最大 20 × 20 点で取得）");
    expect(sourceText({ url: "", label: "GFS", file: "", folder: "D:/gfs" }, true)).toMatch(/^GFS: 予報ファイル（MIKAGE が読む/);
    expect(sourceText({ url: "", label: "GFS", file: "", folder: "D:/gfs" }, false)).toMatch(/MIKAGE から開いたときだけ/);
  });

  it("地図の範囲が取った範囲から外れたか（半分以上はみ出す・大きさが 4 倍以上違う）", () => {
    const got: CloudMapData["box"] = [139, 35, 141, 37];
    expect(movedAway(got, null)).toBe(false);
    expect(movedAway(got, [139.2, 35.2, 140.8, 36.8])).toBe(false);
    expect(movedAway(got, [140.5, 35, 142.5, 37])).toBe(true);
    expect(movedAway(got, [139.8, 35.8, 140.2, 36.2])).toBe(true);
    expect(movedAway(got, [130, 30, 150, 45])).toBe(true);
  });
});
