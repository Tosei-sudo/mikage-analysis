// 地点の雲量の予報（SQL の CLOUD_COVER）: 時刻・日付の決め方、読んでいない予報を待って計算し直すこと、格子・点の予報からの読み方。
import sqlite3InitModule from "@sqlite.org/sqlite-wasm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { gridForecast, placeForecast } from "../../src/dash/cloud-points";
import { FrameStore } from "../../src/dash/cloud-source";
import type { CloudSource } from "../../src/dash/cloud-views";
import { cloudCover, cloudMisses, daytimeOf, forgetClouds, onCloudsRead, setCloudOpener, usesClouds, withClouds } from "../../src/orbit/cloud-point";
import { Database, setSqlite } from "../../src/sql/engine";

const HOUR = 3600_000;
const T0 = Date.UTC(2026, 11, 22, 0);
const at = (h: number) => T0 + h * HOUR;

/** 4 × 2 の格子（90° きざみ）。値は 時刻の番号 × 10 + 升の番号。 */
function source(hours: number[], read?: (i: number) => Promise<Uint8Array>): CloudSource {
  return {
    label: "試し", file: "", whole: true, box: null, grid: { width: 4, height: 2, west: -180, north: 90, dx: 90, dy: -90 },
    times: hours.map(at), issued: hours.map(() => T0), key: (i) => `t:${i}`,
    read: read ?? (async (i) => Uint8Array.from({ length: 8 }, (_x, k) => (k === 7 ? 255 : i * 10 + k))),
  };
}
const open = (s: CloudSource, store = new FrameStore(1e6)) => setCloudOpener(async () => gridForecast(s, store));

beforeAll(async () => { setSqlite(await sqlite3InitModule()); });
beforeEach(() => vi.useFakeTimers({ now: at(1), toFake: ["Date"] }));
afterEach(() => {
  setCloudOpener(null);
  vi.useRealTimers();
});

describe("CLOUD_COVER", () => {
  it("いちばん近い時刻の、その地点の升の値（形は範囲の中心、日時なしは今、予報の外・値なし・読めない引数は NULL）", async () => {
    open(source([0, 3, 6]));
    const ask = (...args: unknown[]) => withClouds(() => cloudCover(at(1), ...args));
    expect(await ask(139, 35)).toBe(3); // 0 時・右上の升
    expect(await ask(139, 35, "2026-12-22 11:00:00")).toBe(13); // 日本時間 11 時 = 2 時（UTC）→ 3 時
    expect(await ask("POLYGON((100 10, 120 10, 120 20, 100 20, 100 10))", at(6))).toBe(23);
    expect(await ask("POINT(-170 -10)", at(0))).toBe(4);
    expect(await ask(139, -35, at(0))).toBeNull(); // 値なし
    expect(await ask(139, 35, at(8))).toBeNull(); // 予報の外
    expect(await ask(139, 35, null)).toBeNull();
    expect(await ask(139, 35, "あした")).toBeNull();
    expect(await ask(null, 35, at(0))).toBeNull();
    expect(await ask("東京", at(0))).toBeNull();
    expect(await ask(139)).toBeNull();
  });

  it("日付だけは、その地点の日中（9・12・15 時）の平均（時差は経度から 3 時間きざみ）", async () => {
    expect(daytimeOf("2026-12-22", 139).map((t) => (t - T0) / HOUR)).toEqual([0, 3, 6]);
    expect(daytimeOf("2026-12-22", 2).map((t) => (t - T0) / HOUR)).toEqual([9, 12, 15]);
    expect(daytimeOf("2026-12-22", -120).map((t) => (t - T0) / HOUR)).toEqual([18, 21, 24]);
    open(source([0, 3, 6]));
    expect(await withClouds(() => cloudCover(at(1), 139, 35, "2026-12-22"))).toBe(13);
    expect(await withClouds(() => cloudCover(at(1), 139, 35, "2026-12-30"))).toBeNull();
  });

  it("使う時刻だけを 1 度ずつ読み、値を覚える（格子を忘れても読み直さない）", async () => {
    const read = vi.fn(async (i: number) => new Uint8Array(8).fill(i));
    open(source([0, 3, 6, 9], read), new FrameStore(1));
    const run = () => [cloudCover(at(1), 139, 35, "2026-12-22"), cloudCover(at(1), 120, 35, "2026-12-22"), cloudCover(at(1), 139, 35, at(0))];
    expect(await withClouds(run)).toEqual([1, 1, 0]);
    expect(read.mock.calls.map(([i]) => i)).toEqual([0, 1, 2]);
    const before = cloudMisses();
    expect(run()).toEqual([1, 1, 0]);
    expect(cloudMisses()).toBe(before);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("待てない所: 読む前は NULL で、読み終えたら知らせる。読めない時刻・予報は NULL のまま理由を知らせ、しばらく読み直さない", async () => {
    const said: string[] = [];
    const stop = onCloudsRead((p) => said.push(p));
    try {
      const read = vi.fn(async () => { throw new Error("届かない"); });
      open(source([0], read));
      expect(cloudCover(at(0), 139, 35)).toBeNull();
      await vi.waitFor(() => expect(said).toEqual([""])); // 時刻の並びを読んだ
      expect(cloudCover(at(0), 139, 35)).toBeNull();
      await vi.waitFor(() => expect(said).toEqual(["", "届かない"]));
      const n = cloudMisses();
      expect(cloudCover(at(0), 139, 35)).toBeNull();
      expect(cloudMisses()).toBe(n);
      expect(read).toHaveBeenCalledTimes(1);

      const opener = vi.fn(async () => { throw new Error("使わない設定"); });
      setCloudOpener(opener);
      expect(await withClouds(() => cloudCover(at(0), 139, 35))).toBeNull();
      expect(await withClouds(() => cloudCover(at(0), 139, 35))).toBeNull();
      expect(opener).toHaveBeenCalledTimes(1);
      expect(said.at(-1)).toBe("使わない設定");
      vi.setSystemTime(at(2));
      expect(await withClouds(() => cloudCover(at(0), 139, 35))).toBeNull();
      expect(opener).toHaveBeenCalledTimes(2);
    } finally {
      stop();
    }
  });

  it("1 時間たったら新しい予報を開き直す（それまでの答えを出しながら）", async () => {
    let turn = 0;
    const opener = vi.fn(async () => { turn++; const k = turn; return gridForecast({ ...source([0, 3], async () => new Uint8Array(8).fill(k)), key: (i) => `${k}:${i}` }, new FrameStore(1e6)); });
    setCloudOpener(opener);
    const ask = () => cloudCover(at(0), 139, 35, at(0));
    expect(await withClouds(ask)).toBe(1);
    vi.setSystemTime(at(3));
    const told = new Promise<void>((done) => { const stop = onCloudsRead(() => { stop(); done(); }); });
    expect(ask()).toBe(1);
    await told;
    expect(await withClouds(ask)).toBe(2);
    expect(opener).toHaveBeenCalledTimes(2);
    forgetClouds();
    expect(await withClouds(ask)).toBe(3);
  });

  it("予報サービスには、使う地点だけを聞く", async () => {
    const asked: string[] = [];
    const ask = async (url: string) => {
      asked.push(new URL(url).searchParams.get("latitude")!);
      return [35, 36].slice(0, asked.at(-1)!.split(",").length).map((_v, k) => ({ hourly: { time: [T0 / 1000, T0 / 1000 + 3600], cloud_cover: [10 + k, 20.4 + k] } }));
    };
    setCloudOpener(async () => placeForecast({ url: "https://weather.example.lan/v1/forecast", label: "組織", file: "", folder: "" }, ask, at(1), 1));
    const run = () => [cloudCover(at(1), 139, 35), cloudCover(at(1), 139, 36, at(0)), cloudCover(at(1), 139.01, 35.01, at(0)), cloudCover(at(1), 139, 35, at(5))];
    expect(await withClouds(run)).toEqual([20, 11, 10, null]);
    expect(asked).toEqual(["35.00,36.00"]);
  });

  it("SQL から（経度・緯度、形状、日付の計算、CLOUD_ICON と組み合わせて）", async () => {
    open(source([0, 3, 6, 24, 27, 30]));
    const db = new Database();
    try {
      db.add("P", [{ name: "N", type: "TEXT" }, { name: "SHAPE", type: "TEXT" }], [["a", "POINT(139 35)"], ["b", null]]);
      const sql = `SELECT N, CLOUD_COVER(SHAPE, DATE('2026-12-22', '+1 day')) AS c, cloud_icon(CLOUD_COVER(SHAPE, '2026-12-22')) AS i, CLOUD_COVER(139, 35) IS NULL AS now FROM P`;
      expect(usesClouds(sql)).toBe(true);
      expect((await withClouds(() => db.run(sql))).rows).toEqual([["a", 43, "☀️", 0], ["b", null, null, 0]]);
    } finally {
      db.close();
    }
  });
});
