// 表示の部品「雲量マップ」の画面に依らないところ（src/orbit/cloud-grid.ts・src/dash/cloud-views.ts・src/dash/cloud-source.ts）:
// 点の格子・色・時刻の文・予報の読み方・読んだ格子の覚え方・文字。点の格子と段・予報からの差の文は tests/compare で MIKAGE と比べる。
// 画像の塗り方は raster.test.ts、NOAA の GFS は gfs.test.ts、予報ファイルは MIKAGE（mikage/tests/test_dash_views_cloud_map.py）。
import { describe, expect, it } from "vitest";
import type { LonLatBox } from "../../src/map/world";
import { cloudTimeText, gridPlaces, leadText, mapGrid, nearestIndex, styleColor, styleCss } from "../../src/orbit/cloud-grid";
import { FrameStore, fileSource, pointSource } from "../../src/dash/cloud-source";
import {
  type CloudSource, DEFAULT_CLOUD_OPTS, cloudOptsOf, cloudOptsValue, coverByte, frameText, legendGradient, legendItems, movedAway, rasterColors, sourceText,
  statusText, wayOf,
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
    // モノクロ: 晴れは黒（下の地図が透ける）、雲は白
    expect([0, 50, 100].map((v) => styleColor("mono", v))).toEqual([[0, 0, 0, 140], [141, 141, 141, 168], [255, 255, 255, 210]]);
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
  it("既定はモノクロ・過去分なし・再生しない。読めない値は既定、既定と同じものは残さない", () => {
    expect(cloudOptsOf({})).toEqual(DEFAULT_CLOUD_OPTS);
    expect(cloudOptsOf({ style: "white", past: 200, play: true })).toEqual({ style: "white", past: 92, play: true });
    expect(cloudOptsOf({ style: "color" }).style).toBe("color");
    expect(cloudOptsOf({ style: "toString" }).style).toBe("mono");
    expect(cloudOptsOf({ style: "red", past: -3.5, play: "y" })).toEqual({ ...DEFAULT_CLOUD_OPTS, past: 0 });
    expect(cloudOptsValue(DEFAULT_CLOUD_OPTS)).toEqual({});
    expect(cloudOptsValue({ ...DEFAULT_CLOUD_OPTS, past: 3 })).toEqual({ past: 3 });
  });
});

describe("予報を格子に", () => {
  const box: LonLatBox = [139.5, 35.5, 139.75, 35.75];
  const service = { url: "https://weather.example/v1/forecast", label: "庁内の予報", file: "", folder: "" };

  it("予報サービス: 範囲を点の格子で聞き、時刻は全部の点を合わせ、その時刻の値がない点は値なし", async () => {
    const urls: string[] = [];
    const ask = async (url: string) => {
      urls.push(url);
      const u = new URL(url);
      const lons = u.searchParams.get("longitude")!.split(",");
      return u.searchParams.get("latitude")!.split(",").map((lat, i) => (lat === "35.75" && lons[i] === "139.50" ? { hourly: { time: [T0 / 1000, T0 / 1000 + 3600], cloud_cover: [10, 20.5] } }
        : lat === "35.50" && lons[i] === "139.75" ? { hourly: { time: [T0 / 1000 + 3600, T0 / 1000 + 7200], cloud_cover: [null, 130] } } : {}));
    };
    const s = await pointSource(service, box, ask, () => false, 0);
    expect(urls).toHaveLength(1);
    expect(s.times).toEqual([T0, T0 + H, T0 + 2 * H]);
    expect(s.grid).toEqual({ width: 2, height: 2, west: 139.375, north: 35.875, dx: 0.25, dy: -0.25 });
    expect(await Promise.all([0, 1, 2].map(async (i) => [...await s.read(i)]))).toEqual([[10, 255, 255, 255], [20, 255, 255, 255], [255, 255, 255, 100]]);
    expect(s).toMatchObject({ whole: false, box });
    expect(statusText(s)).toBe("庁内の予報: 2 × 2 点（0.25° 間隔）・3 時刻");
    expect(frameText(s, 0)).toBe("2026-11-08 06:00 UTC（日本時間 15:00）");
  });

  it("予報ファイル: MIKAGE の窓口の形のまま、1 時刻の全体を。形・大きさが違えば理由", async () => {
    const info = { label: "GFS", file: "gfs_tcdc_2026110800.tif", version: "gfs_tcdc_2026110800.tif@7", issued: T0, times: [T0, T0 + 3 * H], west: 119.875, north: 50.125, dx: 0.25, dy: -0.25, width: 3, height: 2 };
    const asked: unknown[] = [];
    const s = await fileSource(async () => info, async (q) => { asked.push(q); return new Uint8Array(6).fill(40); });
    expect(s).toMatchObject({ whole: true, box: null, file: info.file, issued: [T0, T0] });
    expect(await s.read(1)).toEqual(new Uint8Array(6).fill(40));
    expect(asked).toEqual([{ version: info.version, time: T0 + 3 * H }]);
    expect(statusText(s)).toBe("GFS（gfs_tcdc_2026110800.tif）: 3 × 2 升（0.25° 間隔）・2 時刻・予報の作成 2026-11-08 06:00 UTC");
    expect(frameText(s, 1)).toBe("2026-11-08 09:00 UTC（日本時間 18:00）・予報 +3 h");
    expect(frameText(s, 9)).toBe("");
    expect(statusText({ ...s, grid: { ...s.grid, dx: 0.0625, dy: -0.05 } })).toContain("（0.0625 × 0.05° 間隔）");
    expect(Number.isNaN((await fileSource(async () => ({ ...info, issued: null }), s.read as never)).issued[0])).toBe(true);
    await expect(fileSource(async () => ({ ...info, width: "3" }), s.read as never)).rejects.toThrow(/形式が異なる/);
    await expect(fileSource(async () => null, s.read as never)).rejects.toThrow(/形式が異なる/);
    await expect((await fileSource(async () => info, async () => new Uint8Array(5))).read(0)).rejects.toThrow(/大きさが異なる/);
  });

  it("読んだ格子は覚えておく: 同じ時刻は 1 度だけ読み、量を超えたら古く使ったものから忘れる。失敗は覚えない", async () => {
    let fail = false;
    const reads: number[] = [];
    const source = { key: (i: number) => `k${i}`, read: async (i: number) => { reads.push(i); if (fail) throw new Error("x"); return new Uint8Array(10).fill(i); } } as unknown as CloudSource;
    const store = new FrameStore(25);
    await Promise.all([store.load(source, 0), store.load(source, 0)]);
    await store.load(source, 1);
    expect(reads).toEqual([0, 1]);
    expect(store.peek(source, 0)?.[0]).toBe(0);
    await store.load(source, 2);
    expect([0, 1, 2].map((i) => store.peek(source, i) !== null)).toEqual([true, false, true]);
    fail = true;
    await expect(store.load(source, 1)).rejects.toThrow("x");
    fail = false;
    expect((await store.load(source, 1))[0]).toBe(1);
    // 1 枚で量を超えても、読んだものは返す
    expect((await new FrameStore(5).load(source, 3)).length).toBe(10);
  });

  it("画像の色: 値ごとの塗り方の色、値なしは透明", () => {
    const c = rasterColors("color");
    expect([...c.slice(0, 4)]).toEqual(styleColor("color", 0));
    expect([...c.slice(45 * 4, 45 * 4 + 4)]).toEqual(styleColor("color", 45));
    expect([...c.slice(255 * 4)]).toEqual([0, 0, 0, 0]);
    expect([NaN, null, undefined, -3, 20.5, 130].map(coverByte)).toEqual([255, 255, 255, 0, 20, 100]);
  });
});

describe("文字", () => {
  it("予報の元: 既定のサービスは NOAA の GFS を元の格子で、組織のサービスは点で。予報ファイルは MIKAGE から開いたときだけ", () => {
    const open = { url: "https://api.open-meteo.com/v1/forecast", label: "Open-Meteo", file: "", folder: "" };
    const own = { ...open, url: "https://weather.example/v1/forecast", label: "庁内の予報" };
    const file = { url: "", label: "GFS", file: "", folder: "D:/gfs" };
    expect([open, own, file, { ...open, url: "https://notopen-meteo.com/x" }].map(wayOf)).toEqual(["gfs", "points", "file", "points"]);
    expect(sourceText(null, false)).toBe("雲量予報は使用しない（組織の設定）");
    expect(sourceText(open, false)).toBe("NOAA GFS（予報の元の格子 0.25° のまま、世界全体）");
    expect(sourceText(open, false, "points")).toBe("Open-Meteo（地図の表示範囲を最大 20 × 20 点で取得）");
    expect(sourceText(own, false)).toBe("庁内の予報（地図の表示範囲を最大 20 × 20 点で取得）");
    expect(sourceText(file, true)).toBe("GFS: 予報ファイル（MIKAGE が読み込み。元の格子のまま、ファイル全体）");
    expect(sourceText(file, false)).toMatch(/MIKAGE から開いたときのみ/);
  });

  it("地図の範囲が取った範囲から外れたか（半分以上はみ出す・大きさが 4 倍以上違う）", () => {
    const got: LonLatBox = [139, 35, 141, 37];
    expect(movedAway(got, null)).toBe(false);
    expect(movedAway(got, [139.2, 35.2, 140.8, 36.8])).toBe(false);
    expect(movedAway(got, [140.5, 35, 142.5, 37])).toBe(true);
    expect(movedAway(got, [139.8, 35.8, 140.2, 36.2])).toBe(true);
    expect(movedAway(got, [130, 30, 150, 45])).toBe(true);
  });
});
