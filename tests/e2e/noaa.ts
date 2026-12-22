// 模擬の NOAA GFS（tests/gfs-grib.ts）: 雲量の置き場への要求を page.route で返す。出そろったいちばん新しい回は、はじめに聞く回
// （作り始めから 4 時間半）の 1 つ前。
import type { Page } from "playwright";
import { expect } from "vitest";
import { encodeGfs, gfsIndex } from "../gfs-grib";

export const HOUR = 3600_000;
const CORS = { "access-control-allow-origin": "*" };

export interface Noaa {
  /** 出そろったいちばん新しい回（作り始め）。 */
  run: number;
  /** 聞かれた所（回・何時間後・目次か中身か）。 */
  asked: { run: number; hour: number; index: boolean }[];
  /** 届くか（false は、つながらない）。 */
  up: boolean;
}

/** coverAt(時刻, 升の番号) = 雲量（%）。keyOf: 同じ格子になる時刻をまとめる（作るのは 1 度）。 */
export async function mockNoaa(page: Page, coverAt: (time: number, cell: number) => number, keyOf: (time: number) => number = (t) => t): Promise<Noaa> {
  const it: Noaa = { run: Math.floor((Date.now() - 4.5 * HOUR) / (6 * HOUR)) * 6 * HOUR - 6 * HOUR, asked: [], up: true };
  const bodies = new Map<number, Uint8Array>();
  const bodyOf = (time: number) => {
    const key = keyOf(time);
    if (!bodies.has(key)) bodies.set(key, encodeGfs(Uint8Array.from({ length: 1440 * 721 }, (_, i) => coverAt(time, i))));
    return bodies.get(key)!;
  };
  await page.route("https://noaa-gfs-bdp-pds.s3.amazonaws.com/**", async (route) => {
    if (!it.up) return route.abort();
    const m = route.request().url().match(/gfs\.(\d{4})(\d\d)(\d\d)\/(\d\d)\/atmos\/gfs\.t\d\dz\.pgrb2\.0p25\.f(\d{3})(\.idx)?$/)!;
    const [at, hour, index] = [Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]), +m[5], Boolean(m[6])];
    it.asked.push({ run: at, hour, index });
    if (at > it.run) return route.fulfill({ status: 404, headers: CORS, body: "" });
    const body = bodyOf(at + hour * HOUR);
    if (index) return route.fulfill({ status: 200, headers: CORS, body: gfsIndex(hour, 4000, body.length) });
    expect(route.request().headers().range).toBe(`bytes=4000-${4000 + body.length - 1}`);
    return route.fulfill({ status: 206, headers: { ...CORS, "content-range": `bytes 4000-${4000 + body.length - 1}/9999999` }, body: Buffer.from(body) });
  });
  return it;
}
