// 3D マップのテストの標高を出す手元のサーバー: ArcGIS のイメージサービス 3 つ（どちらも同じ形の山 1 つと、まわりは海抜 0 m）。
// D: exportImage で読む（format=bsq）。L: キャッシュされた標高サービス（tile/{z}/{y}/{x} の LERC）。X: D と同じで、CORS の許可なし。
import { createServer, type Server } from "node:http";

/** 山: 頂の経度・緯度、高さ（m）、ふもとまでの半径（m。円すい）。 */
export const PEAK = { lon: 138.7274, lat: 35.3606, height: 3000, radius: 15_000 } as const;
const MERC = 20037508.342789244;
const R = 6378137;
const SIDE = 257;

/** 経度・緯度の標高（m）。 */
export function heightAt(lon: number, lat: number): number {
  const k = Math.PI / 180;
  const d = Math.hypot((lon - PEAK.lon) * k * Math.cos(PEAK.lat * k), (lat - PEAK.lat) * k) * R;
  return Math.max(0, PEAK.height * (1 - d / PEAK.radius));
}
const lonLat = (x: number, y: number): [number, number] => [(x / MERC) * 180, (Math.atan(Math.exp((y / MERC) * Math.PI)) * 360) / Math.PI - 90];

/** 格子の点の値（左上の点から。dx は点の間隔）。 */
function grid(west: number, north: number, dx: number): Float32Array {
  const out = new Float32Array(SIDE * SIDE);
  for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) out[j * SIDE + i] = heightAt(...lonLat(west + i * dx, north - j * dx));
  return out;
}

/** 圧縮しない LERC（Lerc2 の版 2、値をそのまま）。 */
export function lercOf(v: Float32Array, side = SIDE): Buffer {
  const [lo, hi] = [v.reduce((a, b) => Math.min(a, b), Infinity), v.reduce((a, b) => Math.max(a, b), -Infinity)];
  const head = Buffer.alloc(62);
  head.write("Lerc2 ", 0, "latin1");
  [2, side, side, side * side, 8].forEach((n, i) => head.writeInt32LE(n, 6 + i * 4));
  const body = lo === hi ? Buffer.alloc(0) : Buffer.concat([Buffer.from([1]), Buffer.from(v.buffer, v.byteOffset, v.byteLength)]);
  head.writeInt32LE(head.length + body.length, 26);
  head.writeInt32LE(6, 30);
  [0, lo, hi].forEach((n, i) => head.writeDoubleLE(n, 34 + i * 8));
  // 終わりの 4 バイトは、値のない画素の印の長さ（0 = すべて値あり）
  return Buffer.concat([head, body]);
}

const LODS = Array.from({ length: 14 }, (_x, level) => ({ level, resolution: (2 * MERC) / 256 / 2 ** level, scale: 1 }));
const info = (cached: boolean) => ({
  name: "DEM", copyrightText: "手元の標高", pixelSizeX: 30, pixelSizeY: 30, bandCount: 1, pixelType: "F32", spatialReference: { wkid: 102100, latestWkid: 3857 }, singleFusedMapCache: cached,
  ...(cached ? { tileInfo: { rows: 256, cols: 256, format: "LERC", origin: { x: -MERC, y: MERC }, spatialReference: { wkid: 102100, latestWkid: 3857 }, lods: LODS } } : {}),
});

/** サーバーを立てる（ポートは空いている所）。asked は届いた要求の道。 */
export async function startHeights(): Promise<{ server: Server; asked: string[]; url: (kind: "D" | "L" | "X") => string }> {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://x");
    asked.push(u.pathname);
    const m = /^\/arcgis\/rest\/services\/(D|L|X)\/ImageServer(?:\/(exportImage|tile\/(\d+)\/(\d+)\/(\d+)))?$/.exec(u.pathname);
    const send = (status: number, type: string, body: Buffer | string) => {
      res.writeHead(status, { "Content-Type": type, ...(m?.[1] === "X" ? {} : { "Access-Control-Allow-Origin": "*" }) });
      res.end(body);
    };
    if (!m) return send(404, "text/plain", "");
    if (!m[2]) return send(200, "application/json", JSON.stringify(info(m[1] === "L")));
    if (m[2] === "exportImage") {
      const q = u.searchParams;
      const [w, s, e, n] = (q.get("bbox") ?? "").split(",").map(Number);
      if (q.get("format") !== "bsq" || q.get("size") !== `${SIDE},${SIDE}` || q.get("imageSR") !== "3857") return send(200, "application/json", JSON.stringify({ error: { code: 400, message: "テストのサーバーにない読み方" } }));
      const dx = (e - w) / SIDE;
      if (Math.abs((n - s) / SIDE - dx) > 1e-6 * Math.abs(dx)) return send(500, "text/plain", "");
      const v = grid(w + dx / 2, n - dx / 2, dx);
      return send(200, "application/octet-stream", Buffer.concat([Buffer.from(v.buffer), Buffer.alloc(Math.ceil((SIDE * SIDE) / 8), 255)]));
    }
    const [z, y, x] = [Number(m[3]), Number(m[4]), Number(m[5])];
    const dx = LODS[z]?.resolution;
    if (!dx) return send(404, "text/plain", "");
    send(200, "application/octet-stream", lercOf(grid(-MERC + x * 256 * dx, MERC - y * 256 * dx, dx)));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const at = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return { server, asked, url: (kind) => `${at}/arcgis/rest/services/${kind}/ImageServer` };
}
