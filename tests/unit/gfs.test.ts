// NOAA の GFS を直接読むところ（src/orbit/gfs.ts）: 予報の回・時刻の並び・目次・GRIB2 のほどき方。
// ほどいた値は、実際の GFS（2026-12-22 06 UTC の回）で GDAL と同じになることも確かめてある。
import { describe, expect, it } from "vitest";
import { cellAt } from "../../src/map/raster";
import { gfsSource } from "../../src/dash/cloud-source";
import { frameText, statusText } from "../../src/dash/cloud-views";
import { GFS_GRID, type GfsAsk, cloudRange, decodeCover, gfsFrames, gfsPath, latestRun, readGfs } from "../../src/orbit/gfs";
import { encodeGfs, gfsCell, gfsIndex } from "../gfs-grib";

const H = 3600_000;
const RUN = Date.UTC(2026, 11, 22, 6);
const text = (s: string) => new TextEncoder().encode(s);

describe("予報の回と時刻", () => {
  it("置き場の名前（回の日付・時・何時間後か）", () => {
    expect(gfsPath(RUN, 6)).toBe("/gfs.20261222/06/atmos/gfs.t06z.pgrb2.0p25.f006");
    expect(gfsPath(RUN, 384)).toMatch(/f384$/);
  });

  it("最後の時刻まで出そろった、いちばん新しい回", async () => {
    const asked: string[] = [];
    const ask: GfsAsk = async (path) => { asked.push(path); return path.startsWith("/gfs.20261222/06/") ? text("x") : null; };
    // 18 時の回はまだ作り始めたばかりなので聞かない
    expect(await latestRun(ask, Date.UTC(2026, 11, 22, 19, 30))).toBe(RUN);
    expect(asked).toEqual(["12", "06"].map((h) => `/gfs.20261222/${h}/atmos/gfs.t${h}z.pgrb2.0p25.f384.idx`));
    await expect(latestRun(async () => null, RUN)).rejects.toThrow("新しい予報なし");
  });

  it("今日の 0 時（UTC）から。回より前は近い回の予報、回からは 120 時間先まで 1 時間ごと・384 時間先まで 3 時間ごと", () => {
    const f = gfsFrames(RUN, RUN + 7 * H, 0);
    expect(f[0]).toEqual({ time: RUN - 6 * H, run: RUN - 6 * H, hour: 0 });
    expect(f[5]).toEqual({ time: RUN - H, run: RUN - 6 * H, hour: 5 });
    expect(f[6]).toEqual({ time: RUN, run: RUN, hour: 0 });
    expect(f[126]).toEqual({ time: RUN + 120 * H, run: RUN, hour: 120 });
    expect(f[127]).toEqual({ time: RUN + 123 * H, run: RUN, hour: 123 });
    expect(f.at(-1)).toEqual({ time: RUN + 384 * H, run: RUN, hour: 384 });
    expect(f).toHaveLength(6 + 209);
    const past = gfsFrames(RUN, RUN + 7 * H, 3);
    expect(past[0].time).toBe(Date.UTC(2026, 11, 19));
    expect(past).toHaveLength(72 + 6 + 209);
    // 日が変わった直後（最新の回は前の日）
    expect(gfsFrames(RUN, RUN + 19 * H, 0)[0]).toEqual({ time: RUN, run: RUN, hour: 0 });
    for (const x of [past, f]) expect(x.every((v, i) => !i || v.time > x[i - 1].time)).toBe(true);
  });
});

describe("目次と中身", () => {
  it("大気全体の、その時刻の雲量だけ（層ごと・期間の平均は除く。順が逆でも、最後の行でも）", () => {
    expect(cloudRange(gfsIndex(6, 500, 90))).toEqual([500, 589]);
    expect(cloudRange(gfsIndex(0, 500, 90))).toEqual([500, 589]);
    expect(cloudRange("1:0:d=1:TCDC:entire atmosphere:0-6 hour ave fcst:\n2:70:d=1:TCDC:entire atmosphere:6 hour fcst:\n")).toEqual([70, null]);
    expect(() => cloudRange("1:0:d=1:PRMSL:mean sea level:anl:\n")).toThrow("全雲量なし");
  });

  const values = Uint8Array.from({ length: 1440 * 721 }, (_, i) => (i * 37 + Math.floor(i / 1440) * 11) % 101);
  it("GRIB2 をほどく（差分なし・1 階・2 階）", () => {
    for (const order of [0, 1, 2]) expect(Buffer.compare(decodeCover(encodeGfs(values, { order })), values), String(order)).toBe(0);
    const flat = new Uint8Array(1440 * 721).fill(100);
    expect(Buffer.compare(decodeCover(encodeGfs(flat, { decimal: 0 })), flat)).toBe(0);
  });

  it("違う形・途中までなら理由（間違った絵を出さない）", () => {
    const d = encodeGfs(values);
    expect(() => decodeCover(text("<html>not found at all</html>"))).toThrow("GRIB2 ではない");
    expect(() => decodeCover(d.slice(0, 5000))).toThrow("データが途中で終了");
    expect(() => decodeCover(encodeGfs(values, { scan: 64 }))).toThrow("格子");
    expect(() => decodeCover(encodeGfs(values, { bitmap: 0 }))).toThrow("欠損値の表");
  });

  it("1 時刻: 目次 → その所だけ。升は経度・緯度の場所どおり", async () => {
    const at = gfsCell(139.75, 35.5);
    const cover = new Uint8Array(1440 * 721);
    cover[at] = 73;
    const body = encodeGfs(cover);
    const asked: unknown[] = [];
    const ask: GfsAsk = async (path, range) => {
      asked.push([path.slice(-8), range]);
      return path.endsWith(".idx") ? text(gfsIndex(6, 4000, body.length)) : body;
    };
    const source = await gfsSource(ask, RUN + 8 * H, 0);
    const i = source.times.indexOf(RUN + 6 * H);
    asked.length = 0;
    const got = await source.read(i);
    expect(asked).toEqual([["f006.idx", undefined], ["p25.f006", [4000, 4000 + body.length - 1]]]);
    expect(got[cellAt({ ...GFS_GRID, values: got, colors: new Uint8Array(1024), name: "" }, 139.75, 35.5)]).toBe(73);
    expect(got.reduce((n, v) => n + v, 0)).toBe(73);
    expect(source.key(i)).toBe((await gfsSource(ask, RUN + 8.5 * H, 0)).key(i));
    expect(statusText(source)).toMatch(/^NOAA GFS: 1440 × 721 升（0\.25° 間隔）・\d+ 時刻・予報の作成 \d{4}-\d{2}-\d{2} \d{2}:00 UTC$/);
    expect(frameText(source, i)).toMatch(/・予報 \+\d+ h$/);
    await expect(readGfs(async () => null, { time: 0, run: RUN, hour: 0 })).rejects.toThrow("その時刻の予報なし");
  });
});
