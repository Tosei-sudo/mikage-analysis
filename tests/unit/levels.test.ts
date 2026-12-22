// 背景地図のタイルの「ない」の扱い（map/levels.ts）: ない段・ないタイル・混んでいるサーバー、スタイルが描き始める zoom。
import TileGrid from "ol/tilegrid/TileGrid";
import { describe, expect, it } from "vitest";
import { type Levels, farthest, firstLevel, firstLevelOf, firstZoom, placesAt, readTile } from "../../src/map/levels";

const WORLD = 20037508.342789244;
/** server: ないと分かったタイルは URL で覚えるので、サーバーごとに URL を変える。 */
const levels = (extent?: number[], server = ""): Levels => ({
  grid: new TileGrid({ origin: [-WORLD, WORLD], resolutions: Array.from({ length: 19 }, (_, z) => (2 * WORLD) / 256 / 2 ** z), extent }),
  projection: "EPSG:3857",
  url: ([z, x, y]) => `${z}/${x}/${y}${server}`,
});
/** 段 from から上だけにタイルのあるサーバー（empty: ない段にも中身のないタイルを返す）。 */
const server = (from: number, empty = false) => {
  const asked: string[] = [];
  const load = async (u: string) => {
    asked.push(u);
    if (Number(u.split("/")[0]) >= from) return new Response("tile");
    return empty ? new Response("") : new Response("", { status: 404 });
  };
  return { asked, load };
};

describe("タイルのある最初の段", () => {
  it("段 0 からある地図は 1 枚で分かる。ない段があれば、ある段まで下りる（中身のないタイルもない段とみなす）", async () => {
    const whole = server(0);
    expect(await firstLevel(levels(), 0, 18, whole.load)).toBe(0);
    expect(whole.asked).toEqual(["0/0/0"]);
    expect(await firstLevel(levels(undefined, "?b"), 0, 18, server(2).load)).toBe(2);
    expect(await firstLevel(levels(undefined, "?c"), 0, 18, server(5, true).load)).toBe(5);
    expect(await firstLevel(levels(undefined, "?d"), 4, 16, server(0).load)).toBe(4);
    // どこにもなければ、書いてある段のまま（探し続けない）
    const none = server(99);
    expect(await firstLevel(levels(undefined, "?e"), 0, 18, none.load)).toBe(0);
    expect(none.asked.length).toBeLessThan(40);
  });

  it("範囲の決まった地図は、範囲の中だけを確かめる", () => {
    expect(placesAt(levels(), 5)).toContain("5/28/12");
    // 欧州だけの地図: 日本の所は見ず、範囲の真ん中
    expect(placesAt(levels([0, 5_000_000, 2_000_000, 7_000_000]), 5)).toEqual(["5/16/11"]);
  });

  it("地図ごとに 1 度だけ確かめ、確かめられなかった（届かない）ときは次に確かめ直す", async () => {
    const s = server(2);
    expect(await Promise.all([1, 2, 3].map(() => firstLevelOf("pale", levels(undefined, "?f"), 0, 18, s.load)))).toEqual([2, 2, 2]);
    expect(s.asked.filter((u) => u === "0/0/0?f")).toHaveLength(1);
    expect(await firstLevelOf("down", levels(undefined, "?g"), 0, 18, async () => { throw new TypeError("Failed to fetch"); })).toBe(0);
    expect(await firstLevelOf("down", levels(undefined, "?g"), 0, 18, server(2).load)).toBe(2);
  });
});

it("どこまで引いても描くのは、読むタイルが多すぎないときだけ（細かい段からしかない世界の地図は 3 段先まで）", () => {
  const grid = (extent?: number[]) => new TileGrid({ origin: [-WORLD, WORLD], resolutions: levels().grid.getResolutions(), extent });
  const world = grid([-WORLD, -WORLD, WORLD, WORLD]);
  expect(farthest(world, 5, 100)).toBe(Infinity);
  expect(farthest(world, 6, 100)).toBe(800);
  // 日本だけの地図は、段 8 からでも数百枚
  expect(farthest(grid([13_600_000, 2_700_000, 17_200_000, 5_800_000]), 8, 100)).toBe(Infinity);
  // 範囲の書いていない地図は、世界全体とみなす
  expect(farthest(grid(), 3, world.getResolution(3))).toBe(Infinity);
  expect(farthest(grid(), 7, world.getResolution(7))).toBe(world.getResolution(7) * 8);
});

describe("タイルを読む", () => {
  const answers = (...list: (number | Error)[]) => async () => {
    const a = list.shift()!;
    if (a instanceof Error) throw a;
    return new Response(a === 204 ? null : "x", { status: a });
  };
  it("ないタイルは null、混んでいる・届かないときは読み直し、断られたら読み直さない", async () => {
    for (const code of [404, 410, 204]) expect(await readTile(answers(code), `none-${code}`, [0, 0])).toBeNull();
    // ないと分かったタイルは、しばらく聞き直さない
    expect(await readTile(answers(200), "none-404", [0, 0])).toBeNull();
    expect((await readTile(answers(503, new TypeError("Failed to fetch"), 200), "u", [0, 0]))?.status).toBe(200);
    await expect(readTile(answers(502, 502, 502), "u", [0, 0])).rejects.toThrow("502");
    await expect(readTile(answers(403, 200), "u", [0, 0])).rejects.toThrow("403");
  });

  it("1 つのサーバーには 16 件ずつ、待っているものは新しい順に。ほかのサーバーは待たせない", async () => {
    const asked: string[] = [];
    const waiting: (() => void)[] = [];
    const load = (u: string) => { asked.push(u); return new Promise<Response>((ok) => waiting.push(() => ok(new Response("x")))); };
    const turn = () => new Promise((ok) => setTimeout(ok));
    const all = Array.from({ length: 40 }, (_, i) => readTile(load, `https://a.example.jp/${i}`));
    all.push(readTile(load, "https://b.example.jp/0"));
    await turn();
    expect(asked).toHaveLength(17);
    waiting[0]();
    await turn();
    expect(asked.slice(17)).toEqual(["https://a.example.jp/39"]);
    for (let i = 1; i < 41; i++) { waiting[i](); await turn(); }
    expect((await Promise.all(all)).every((r) => r?.ok)).toBe(true);
    expect(new Set(asked).size).toBe(41);
  });
});

it("スタイルが形を描き始める zoom（背景の色・文字・見えない層は数えない）", () => {
  const layers = [
    { type: "background" }, { type: "symbol", source: "v", minzoom: 0 }, { type: "line", source: "v", minzoom: 6 },
    { type: "fill", source: "v", minzoom: 4 }, { type: "fill", source: "v", minzoom: 1, layout: { visibility: "none" } }, { type: "raster", source: "r", minzoom: 2 },
  ];
  expect(firstZoom({ layers })).toBe(2);
  expect(firstZoom({ layers }, "v")).toBe(4);
  expect(firstZoom({ layers: [{ type: "fill" }, ...layers] })).toBe(0);
  expect(firstZoom({})).toBe(0);
});
