// 背景地図のテストのタイルを出す手元のサーバー: 1 色の画像のタイル（/xyz/<色>/）と、ArcGIS の VectorTileServer
// （/arcgis/rest/services/<区切り>/VectorTileServer。M: Web メルカトル、G: 緯度経度）。どちらの陸も LAND の四角だけ。
// 本物のサーバーにあるタイルの欠け（404）: /pale/ は段 2 から（地理院の淡色・写真）、J は陸にかからないタイルがない緯度経度、
// D は段 4 からしかタイルがないのに区切りには段 0 から書いてある、/style.json は段 4 からの読み先（地理院のベクトル）。
import { createServer, type Server } from "node:http";
import { crc32, deflateSync } from "node:zlib";

/** 陸（経度・緯度の 西, 南, 東, 北）と、その色。海はスタイルの背景の色。 */
export const LAND = [120, 20, 150, 50] as const;
export const COLORS = { land: [0, 150, 0], sea: [200, 220, 255], red: [220, 30, 30], blue: [30, 30, 220] } as const;

/** 1 色の PNG（256 画素四方）。 */
export function solidPng([r, g, b]: readonly number[], size = 256): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const [len, crc] = [Buffer.alloc(4), Buffer.alloc(4)];
    len.writeUInt32BE(data.length);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(size, 0);
  head.writeUInt32BE(size, 4);
  head.set([8, 2, 0, 0, 0], 8);
  const line = Buffer.concat([Buffer.from([0]), Buffer.concat(Array.from({ length: size }, () => Buffer.from([r, g, b])))]);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: size }, () => line)))), chunk("IEND", Buffer.alloc(0))]);
}

const varint = (n: number): number[] => { const out: number[] = []; while (n > 127) { out.push((n & 127) | 128); n = Math.floor(n / 128); } out.push(n); return out; };
const field = (no: number, bytes: number[]) => [...varint(no * 8 + 2), ...varint(bytes.length), ...bytes];
const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);

/** 四角 1 つ（タイルの中の座標 0〜4096）だけの層 land のベクトルタイル。 */
function landTile([x0, y0, x1, y1]: number[]): Buffer {
  const [w, h] = [x1 - x0, y1 - y0];
  const geometry = [9, zigzag(x0), zigzag(y0), 26, zigzag(w), 0, 0, zigzag(h), zigzag(-w), 0, 15].flatMap(varint);
  const feature = [...varint(3 * 8), 3, ...field(4, geometry)];
  return Buffer.from(field(3, [...varint(15 * 8), 2, ...field(1, [...Buffer.from("land")]), ...field(2, feature), ...varint(5 * 8), ...varint(4096)]));
}

const MERC = 20037508.342789244;
const mercator = ([lon, lat]: number[]) => [(lon * MERC) / 180, (Math.log(Math.tan(((90 + lat) * Math.PI) / 360)) / Math.PI) * MERC];
interface Scheme { wkid: number; origin: [number, number]; first: number; extent: number[]; land: number[]; from?: number; sparse?: boolean }
const SCHEMES: Record<string, Scheme> = {
  M: { wkid: 102100, origin: [-MERC, MERC], first: (2 * MERC) / 512, extent: [-MERC, -MERC, MERC, MERC], land: [...mercator([LAND[0], LAND[1]]), ...mercator([LAND[2], LAND[3]])] },
  G: { wkid: 4326, origin: [-180, 90], first: 180 / 512, extent: [-180, -90, 180, 90], land: [...LAND] },
};
// ArcGIS Pro が緯度経度の地図に作る区切りは、原点が (-400, 400) のことがある（地図のタイルと境目が合わない）
SCHEMES.J = { ...SCHEMES.G, origin: [-400, 400], first: 1.40625, sparse: true };
// 平面直角座標系 IX 系（原点は ArcGIS Pro が全国の範囲に作る区切りと同じく、ずっと外）。陸は関東のまわりの 2,000 km 四方
SCHEMES.T = { wkid: 6677, origin: [-5_120_900, 9_998_100], first: 39_135.75, extent: [-1_000_000, -1_000_000, 1_000_000, 1_000_000], land: [-1_000_000, -1_000_000, 1_000_000, 1_000_000], sparse: true };
SCHEMES.D = { ...SCHEMES.M, sparse: true, from: 4 };

const service = (s: Scheme) => ({
  tiles: ["tile/{z}/{y}/{x}.pbf"], ...(s.from ? {} : { minLOD: 0 }), maxLOD: 10,
  tileInfo: { rows: 512, cols: 512, origin: { x: s.origin[0], y: s.origin[1] }, spatialReference: { wkid: s.wkid }, lods: Array.from({ length: 11 }, (_, level) => ({ level, resolution: s.first / 2 ** level })) },
  fullExtent: { xmin: s.extent[0], ymin: s.extent[1], xmax: s.extent[2], ymax: s.extent[3], spatialReference: { wkid: s.wkid } },
});
const css = (c: readonly number[]) => `rgb(${c.join(",")})`;
const STYLE = {
  version: 8, sources: { esri: { type: "vector", url: "../../" } },
  // Esri のスタイルは、どの層にも minzoom がある
  layers: [
    { id: "sea", type: "background", paint: { "background-color": css(COLORS.sea) } },
    { id: "land", type: "fill", source: "esri", "source-layer": "land", minzoom: 0, paint: { "fill-color": css(COLORS.land), "fill-antialias": false } },
  ],
};

function vector(s: Scheme, z: number, x: number, y: number): Buffer {
  const span = (s.first / 2 ** z) * 512;
  const [left, top] = [s.origin[0] + x * span, s.origin[1] - y * span];
  const at = (v: number) => Math.round(Math.max(-256, Math.min(4096 + 256, v)));
  const box = [at(((s.land[0] - left) / span) * 4096), at(((top - s.land[3]) / span) * 4096), at(((s.land[2] - left) / span) * 4096), at(((top - s.land[1]) / span) * 4096)];
  return box[0] < box[2] && box[1] < box[3] ? landTile(box) : Buffer.alloc(0);
}

/** サーバーを立てる（ポートは空いている所）。baseMaps は設定ファイルにそのまま入れる一覧。 */
export async function startTiles(): Promise<{ server: Server; asked: string[]; baseMaps: { id: string; label: string; url: string }[] }> {
  const asked: string[] = [];
  const png = { red: solidPng(COLORS.red), blue: solidPng(COLORS.blue) };
  let at = "";
  const server = createServer((req, res) => {
    const path = (req.url ?? "").split("?")[0];
    asked.push(path);
    const send = (type: string, body: Buffer | string) => { res.writeHead(200, { "Content-Type": type, "Access-Control-Allow-Origin": "*" }); res.end(body); };
    const none = () => { res.writeHead(404, { "Access-Control-Allow-Origin": "*" }); res.end(); };
    const xyz = /^\/xyz\/(red|blue)\//.exec(path);
    const pale = /^\/pale\/(\d+)\//.exec(path);
    const vts = /^\/arcgis\/rest\/services\/(M|G|J|D|T)\/VectorTileServer(?:\/(resources\/styles\/root\.json|tile\/(\d+)\/(\d+)\/(\d+)\.pbf))?$/.exec(path);
    if (xyz) send("image/png", png[xyz[1] as "red" | "blue"]);
    else if (pale && Number(pale[1]) >= 2) send("image/png", png.red);
    else if (vts?.[3]) {
      const s = SCHEMES[vts[1]];
      const body = Number(vts[3]) < (s.from ?? 0) ? Buffer.alloc(0) : vector(s, Number(vts[3]), Number(vts[5]), Number(vts[4]));
      if (body.length || !s.sparse) send("application/x-protobuf", body);
      else none();
    } else if (path === "/style.json") send("application/json", JSON.stringify({
      ...STYLE, sources: { esri: { type: "vector", minzoom: 4, maxzoom: 10, tiles: [`${at}/arcgis/rest/services/D/VectorTileServer/tile/{z}/{y}/{x}.pbf`] } },
      // 地理院のベクトルと同じく、海の色は zoom 4 から
      layers: [{ ...STYLE.layers[0], paint: { "background-color": ["step", ["zoom"], "rgb(255,255,255)", 4, css(COLORS.sea)] } }, STYLE.layers[1]],
    }));
    else if (vts) send("application/json", JSON.stringify(vts[2] ? STYLE : service(SCHEMES[vts[1]])));
    else none();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return {
    server, asked,
    baseMaps: [
      { id: "red", label: "赤", url: `${at}/xyz/red/{z}/{x}/{y}.png` }, { id: "blue", label: "青", url: `${at}/xyz/blue/{z}/{x}/{y}.png` },
      { id: "M", label: "ベクトル（Web メルカトル）", url: `${at}/arcgis/rest/services/M/VectorTileServer` }, { id: "G", label: "ベクトル（緯度経度）", url: `${at}/arcgis/rest/services/G/VectorTileServer` },
      { id: "pale", label: "段 2 からの画像", url: `${at}/pale/{z}/{x}/{y}.png` }, { id: "J", label: "欠けのあるベクトル（緯度経度）", url: `${at}/arcgis/rest/services/J/VectorTileServer` },
      { id: "T", label: "平面直角座標系のベクトル", url: `${at}/arcgis/rest/services/T/VectorTileServer` },
      { id: "D", label: "段 4 からのベクトル", url: `${at}/arcgis/rest/services/D/VectorTileServer` }, { id: "S", label: "段 4 からのスタイル", url: `${at}/style.json` },
    ],
  };
}
