// 地図の設定の読み方: 背景地図（src/map/basemap.ts の baseMapsOf・baseMapType・resolveUrl・rewritePmtiles）と標高（src/map3d/heights.ts の
// demOf）を、MIKAGE（core/basemaps.py・core/geo_fix.py）と比べる。値の組み合わせは乱数で作る。
// 比べないもの（今ある違い）: style: null（ページだけ「URL で指定」と言う）・文字でない defaultBaseMap（MIKAGE だけ「baseMaps になし」と言う）・
// ? の付いた標高サービスの URL（ページは ? から後ろを落とす）。
// 標高の値の読み方（exportImage の bsq・LERC）は比べない: MIKAGE は GeoTIFF を GDAL で読み、同じ形のものがない（tests/unit/map3d.test.ts で見る）。
import { beforeAll, describe, expect, it } from "vitest";
import { type BaseMap, baseMapType, baseMapsOf, resolveUrl, rewritePmtiles } from "../../src/map/basemap";
import { type DemConfig, demOf } from "../../src/map3d/heights";
import { mikageDir, runPython } from "./py";
import { rng } from "./request-run";

type Rng = ReturnType<typeof rng>;
interface Py {
  maps: { list: BaseMap[]; initial: string; problems: string[] }[]; types: string[]; resolved: string[];
  tiles: ({ tiles?: string; pmtiles?: string; tilejson?: string } | null)[]; dems: (Omit<DemConfig, "token"> | null)[];
}

const URLS = [
  "https://x.jp/{z}/{x}/{y}.png", "http://x.jp/t/{z}/{x}/{y}.pbf", "https://x.jp/{z}/{x}/{y}.MVT?key=1", "//x.jp/{z}/{x}/{y}.jpg#a", "https://x.jp/style.json", "./style.json", "../maps/{z}/{x}/{y}.png",
  "/base/std.json?v=2", "https://gis.jp/arcgis/rest/services/A/VectorTileServer", "https://gis.jp/arcgis/rest/services/A/vectortileserver/?f=json", "https://gis.jp/VectorTileServer/tile/{z}/{y}/{x}.pbf",
  "https://x.jp/a.json?u=/VectorTileServer",
];
const BAD_URLS = ["", "x.jp/{z}/{x}/{y}.png", "ftp://x.jp/a", "HTTPS://x.jp/style.json", " https://x.jp/", 3, null, undefined];

/** 項目をときどき抜いて、ときどき読めない値にする。 */
const some = (r: Rng, given: Record<string, () => unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(given).filter(() => r.chance(0.7)).map(([k, f]) => [k, f()]));
const entry = (r: Rng): unknown => r.chance(0.06) ? r.pick([null, "osm", 3, []]) : {
  ...some(r, {
    label: () => r.pick(["地図", "", 5, null]), type: () => r.pick(["xyz", "mvt", "style", "esri", null, "", "wms", 4]), attributions: () => r.pick(["© x", "", null, 1]),
    style: () => r.pick(["https://x.jp/s.json", "./s.json", "s.json", "", 3]), maxZoom: () => r.pick([0, 5, 22, 30, 31, -1, 4.5, "12", true, null]),
  }),
  id: r.chance(0.92) ? r.pick(["a", "b", "c", "d", "osm"]) : r.pick(["", null, 3]), url: r.chance(0.85) ? r.pick(URLS) : r.pick(BAD_URLS),
};
const settings = (r: Rng): Record<string, unknown> => ({
  ...(r.chance(0.9) ? { baseMaps: r.chance(0.05) ? r.pick([null, "osm", {}]) : Array.from({ length: r.int(0, 6) }, () => entry(r)) } : {}),
  ...(r.chance(0.7) ? { defaultBaseMap: r.pick(["a", "b", "osm", "gsi-std", "", "ない", null]) } : {}),
});

const SERVICES = ["https://gis.jp/arcgis/rest/services/DEM/ImageServer", "http://gis.jp/DEM/imageserver///", " https://gis.jp/DEM/ImageServer/ ", "https://gis.jp/DEM/MapServer", "https://gis.jp/DEM", "", null];
const rule = (r: Rng) => r.pick([{ rasterFunction: "Hillshade", rasterFunctionArguments: { 方位: 315, list: [1, 2.5, null] } }, '{"rasterFunction":"A"}', "", null, {}, { a: true }]);
const dem = (r: Rng): unknown => r.chance(0.3) ? r.pick([null, "", 3, [], "D:\\dem\\dem10b.tif", "/data/dem.tif", ...SERVICES]) : some(r, {
  url: () => r.pick(SERVICES), file: () => r.pick(["D:\\dem\\dem10b.tif", " /data/dem.tif ", "", null]), renderingRule: () => rule(r), mosaicRule: () => rule(r), geoidHeight: () => r.pick([0, 36.7, "x"]),
});
/** JSON の文字は中身で比べる（MIKAGE は「, 」「: 」と空ける）。 */
const same = (d: Omit<DemConfig, "token"> | null) => d && { ...d, renderingRule: value(d.renderingRule), mosaicRule: value(d.mosaicRule) };
const value = (text: string): unknown => { try { return JSON.parse(text); } catch { return text; } };

describe.skipIf(!mikageDir())("地図の設定（MIKAGE と同じ答え）", () => {
  const r = rng(77);
  const maps: Record<string, unknown>[] = [{}, ...Array.from({ length: 600 }, () => settings(r))];
  const relative = URLS.flatMap((u) => ["https://x.jp/mikage/config.json", "http://x.jp/", "https://x.jp/a/b/"].map((b) => [u, b] as const));
  const sources = ["pmtiles://https://cyberjapandata.gsi.go.jp/xyz/optimal_bvmap-v1/optimal_bvmap-v1.pmtiles", "pmtiles://https://x.jp/a.pmtiles", "https://x.jp/{z}/{x}/{y}.pbf"]
    .flatMap((u) => [{ url: u }, { tiles: [u] }, { tiles: [`${u}/{z}/{x}/{y}`] }]);
  const dems = Array.from({ length: 400 }, () => dem(r));
  let py: Py;
  beforeAll(() => { py = runPython<Py>("map_settings_py.py", { maps, urls: URLS, relative, sources, dems })!; });

  it("baseMaps・defaultBaseMap: 一覧・はじめの地図・読めなかった理由（設定ファイルに書いていないときの一覧も）", () => {
    const seen = new Set<string>();
    maps.forEach((m, i) => {
      const problems: string[] = [];
      const got = baseMapsOf(m, problems);
      expect({ ...got, problems }, JSON.stringify(m)).toEqual(py.maps[i]);
      for (const p of problems) seen.add(p.replace(/[\d「].*?(?=\]|」|$)/, ""));
    });
    expect(seen.size).toBeGreaterThan(5);
    expect(URLS.map(baseMapType)).toEqual(py.types);
  });

  it("相対の URL・PMTiles の読み先", () => {
    relative.forEach(([u, b], i) => expect(resolveUrl(u, b), `${u} ${b}`).toBe(py.resolved[i]));
    sources.forEach((s, i) => {
      const style = { sources: { v: { type: "vector", ...structuredClone(s) } as Record<string, unknown> } };
      const missing = rewritePmtiles(style);
      const { tiles, pmtiles, tilejson } = py.tiles[i]!, at = JSON.stringify(s);
      expect(missing, at).toEqual(pmtiles ? [pmtiles] : []);
      if (!pmtiles) expect([(style.sources.v.tiles as string[] | undefined)?.[0], style.sources.v.url], at).toEqual([tiles, tilejson]);
    });
  });

  it("dem: 標高サービス・ファイル・ラスター関数", () => {
    dems.forEach((d, i) => {
      const got = demOf({ dem: d });
      const { token: _token, ...rest } = got ?? ({} as DemConfig);
      expect(same(got && rest), JSON.stringify(d)).toEqual(same(py.dems[i]));
    });
    expect(py.dems.filter((d) => d?.url).length).toBeGreaterThan(50);
    expect(py.dems.filter((d) => d?.file && !d.url).length).toBeGreaterThan(50);
  });
});
