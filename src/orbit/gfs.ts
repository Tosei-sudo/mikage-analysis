// NOAA の数値予報 GFS の全雲量を、公開の置き場（AWS の noaa-gfs-bdp-pds。だれでも読める）からページが直接読む。
// 予報の元の格子（全球 0.25°、1440 × 721）を 1 時刻ずつ: 目次（.idx）で全雲量の所を引き、そこだけ（約 0.8 MB）を読んで GRIB2 をほどく。
// 送るのは予報の回と時刻だけ（地図の範囲や場所は送らない）。この置き場の URL はここにだけ書く（tests/unit/readonly.test.ts）。DOM なし。
import type { RasterGrid } from "../map/raster";

export const GFS_LABEL = "NOAA GFS";
const URL_ROOT = "https://noaa-gfs-bdp-pds.s3.amazonaws.com";
const HOUR = 3600_000;
const DAY = 24 * HOUR;
/** 予報の回の間隔（00・06・12・18 UTC）。 */
const CYCLE = 6 * HOUR;
/** 予報の届く先（時間）。1 時間ごとに出るのは HOURLY まで、その先は 3 時間ごと。 */
export const LAST_HOUR = 384;
const HOURLY = 120;
/** いちばん新しい回を探してさかのぼる数。回は作り始めから約 5 時間半で出そろうので、READY より新しい回は聞かない。 */
const CYCLES_BACK = 8;
const READY = 4.5 * HOUR;
/** 応答を待つ長さ（ms）。 */
const WAIT_LIST = 20_000;
const WAIT_DATA = 90_000;

/** 格子の形（升の左上の角から。GRIB の並び: 北極の行から、経度 0° の列から東へ）。 */
export const GFS_GRID: RasterGrid = { width: 1440, height: 721, west: -0.125, north: 90.125, dx: 0.25, dy: -0.25 };

/** 置き場のファイルを読む（range は [始まり, 終わり]（終わりも含む。なければ末尾まで）。まだなければ null）。 */
export type GfsAsk = (path: string, range?: [number, number | null]) => Promise<Uint8Array | null>;

/** 1 時刻の予報: 作った回（ms）と、そこから何時間後か。 */
export interface GfsFrame {
  time: number;
  run: number;
  hour: number;
}

const p2 = (n: number) => String(n).padStart(2, "0");

export function gfsPath(run: number, hour: number): string {
  const d = new Date(run);
  const hh = p2(d.getUTCHours());
  return `/gfs.${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}/${hh}/atmos/gfs.t${hh}z.pgrb2.0p25.f${String(hour).padStart(3, "0")}`;
}

/** 置き場に聞く（途中で切れたら 1 回だけ聞き直す）。 */
export const askGfs: GfsAsk = async (path, range) => {
  const once = async (): Promise<Uint8Array | null> => {
    const r = await fetch(URL_ROOT + path, {
      credentials: "omit", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(range ? WAIT_DATA : WAIT_LIST),
      ...(range ? { headers: { Range: `bytes=${range[0]}-${range[1] ?? ""}` } } : {}),
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`NOAA の応答 ${r.status}`);
    if (range && r.status !== 206) throw new Error("NOAA が範囲を指定した読み取りに未対応");
    return new Uint8Array(await r.arrayBuffer());
  };
  try {
    return await once();
  } catch (e) {
    // 通信の失敗（TypeError）だけ聞き直す。時間切れと応答の誤りはそのまま
    if (!(e instanceof TypeError)) throw e;
    return once();
  }
};

/** 出そろっている、いちばん新しい予報の回（ms）。最後の時刻の目次があるかで決める。 */
export async function latestRun(ask: GfsAsk, now: number): Promise<number> {
  const top = Math.floor((now - READY) / CYCLE) * CYCLE;
  for (let i = 0; i < CYCLES_BACK; i++) if (await ask(`${gfsPath(top - i * CYCLE, LAST_HOUR)}.idx`)) return top - i * CYCLE;
  throw new Error("NOAA GFS の新しい予報なし");
}

/** その時刻にいちばん近い回の、はじめの 6 時間の予報（回が出そろった過ぎた時刻に）。 */
const pastFrame = (t: number): GfsFrame => {
  const cycle = Math.floor(t / CYCLE) * CYCLE;
  return { time: t, run: cycle, hour: (t - cycle) / HOUR };
};

/** 過ぎた日（ms を含む UTC の日）の 1 時間ごと。前の回の予報は置き場に残っている（2021 年から）。 */
export const gfsDay = (ms: number): GfsFrame[] => Array.from({ length: 25 }, (_x, h) => pastFrame(Math.floor(ms / DAY) * DAY + h * HOUR));

/** 出す時刻の並び: 今日の 0 時（UTC）の past 日前から、run の回の予報の終わりまで。run より前は、その時刻に近い回の予報から。 */
export function gfsFrames(run: number, now: number, past: number): GfsFrame[] {
  const out: GfsFrame[] = [];
  for (let t = Math.min(run, Math.floor(now / DAY) * DAY - past * DAY); t < run; t += HOUR) out.push(pastFrame(t));
  for (let h = 0; h <= LAST_HOUR; h += h < HOURLY ? 1 : 3) out.push({ time: run + h * HOUR, run, hour: h });
  return out;
}

/** 目次から、その時刻の全雲量（大気全体。期間の平均ではないもの）の所。 */
export function cloudRange(index: string): [number, number | null] {
  const lines = index.split("\n");
  const at = lines.findIndex((l) => /:TCDC:entire atmosphere:(anl|\d+ hour fcst):/.test(l));
  const start = (l: string | undefined) => Number.parseInt((l ?? "").split(":")[1] ?? "", 10);
  const from = start(lines[at]);
  if (!Number.isFinite(from)) throw new Error("NOAA GFS の目次に全雲量なし");
  const next = start(lines[at + 1]);
  return [from, Number.isFinite(next) ? next - 1 : null];
}

/** 1 時刻の雲量（GFS_GRID の升ごとの 0〜100、値なしは 255）。 */
export async function readGfs(ask: GfsAsk, frame: GfsFrame): Promise<Uint8Array> {
  const path = gfsPath(frame.run, frame.hour);
  const index = await ask(`${path}.idx`);
  const data = index && (await ask(path, cloudRange(new TextDecoder().decode(index))));
  if (!data) throw new Error("NOAA GFS のその時刻の予報なし");
  return decodeCover(data);
}

const FORM = "NOAA GFS の雲量の形式が不一致";

/** GRIB2 の 1 通（複雑な詰め方＋空間の差分: テンプレート 5.3・5.2）→ 0〜100 の整数。違う形なら理由を投げる。 */
export function decodeCover(d: Uint8Array): Uint8Array {
  const v = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const bad = (what: string): never => { throw new Error(`${FORM}（${what}）`); };
  if (d.length < 20 || v.getUint32(0) !== 0x47524942 || d[7] !== 2) bad("GRIB2 ではない");
  const at: number[] = [];
  for (let p = 16; p + 5 <= d.length && v.getUint32(p) !== 0x37373737;) {
    const n = v.getUint32(p);
    if (n < 5 || p + n > d.length) bad("データが途中で終了");
    at[d[p + 4]] = p;
    p += n;
  }
  const [grid, rep, bits, body] = [at[3], at[5], at[6], at[7]];
  if (grid === undefined || rep === undefined || bits === undefined || body === undefined) return bad("節の不足");
  const { width, height } = GFS_GRID;
  const total = width * height;
  // 格子: 緯度経度、90°N・0°E から東へ、北の行から
  if (v.getUint16(grid + 12) !== 0 || v.getUint32(grid + 30) !== width || v.getUint32(grid + 34) !== height || v.getInt32(grid + 46) !== 90_000_000
    || v.getInt32(grid + 50) !== 0 || d[grid + 71] !== 0) bad("格子");
  const template = v.getUint16(rep + 9);
  if ((template !== 3 && template !== 2) || v.getUint32(rep + 5) !== total) bad(`圧縮方式 5.${template}`);
  if (d[bits + 5] !== 255) bad("欠損値の表");
  const signed = (x: number) => (x & 0x8000 ? -(x & 0x7fff) : x);
  const q = rep + 11;
  const [ref, binary, decimal] = [v.getFloat32(q), 2 ** signed(v.getUint16(q + 4)), 10 ** -signed(v.getUint16(q + 6))];
  if (d[q + 11] !== 0) bad("欠損値の指定方法");
  const groups = v.getUint32(q + 20);
  if (groups < 1 || groups > total) bad("組の数");
  const [refWidth, bitsWidth, refLength, stepLength, lastLength, bitsLength] = [d[q + 24], d[q + 25], v.getUint32(q + 26), d[q + 30], v.getUint32(q + 31), d[q + 35]];
  const order = template === 3 ? d[q + 36] : 0;
  const extra = template === 3 ? d[q + 37] : 0;
  if (order > 2 || (order && (extra < 1 || extra > 4))) bad("差分");

  let p = body + 5;
  const whole = (n: number, sign: boolean): number => {
    const minus = sign && d[p] & 0x80;
    let x = sign ? d[p] & 0x7f : d[p];
    for (let i = 1; i < n; i++) x = x * 256 + d[p + i];
    p += n;
    return minus ? -x : x;
  };
  const first = Array.from({ length: order }, () => whole(extra, true));
  const least = order ? whole(extra, true) : 0;
  let bit = p * 8;
  const read = (n: number): number => {
    let x = 0;
    for (let left = n; left > 0;) {
      const b = bit & 7;
      const take = Math.min(8 - b, left);
      x = x * (1 << take) + ((d[bit >> 3] >> (8 - b - take)) & ((1 << take) - 1));
      bit += take;
      left -= take;
    }
    return x;
  };
  const row = (n: number, base: number, by: number): Uint32Array => {
    const out = new Uint32Array(groups);
    for (let i = 0; i < groups; i++) out[i] = base + by * (n ? read(n) : 0);
    bit = (bit + 7) & ~7;
    return out;
  };
  const refs = row(d[q + 8], 0, 1);
  const widths = row(bitsWidth, refWidth, 1);
  const lengths = row(bitsLength, refLength, stepLength);
  lengths[groups - 1] = lastLength;
  if (lengths.reduce((n, x) => n + x, 0) !== total) bad("組の長さ");
  const x = new Int32Array(total);
  let k = 0;
  for (let i = 0; i < groups; i++) for (let n = lengths[i], w = widths[i], r = refs[i]; n > 0; n--) x[k++] = w ? r + read(w) : r;
  if (bit > (body + v.getUint32(body)) * 8) bad("データが途中で終了");
  for (let i = 0; i < order; i++) x[i] = first[i];
  if (order === 1) for (let i = 1; i < total; i++) x[i] += least + x[i - 1];
  if (order === 2) for (let i = 2; i < total; i++) x[i] += least + 2 * x[i - 1] - x[i - 2];
  const out = new Uint8Array(total);
  for (let i = 0; i < total; i++) out[i] = Math.max(0, Math.min(100, Math.round((ref + x[i] * binary) * decimal)));
  return out;
}
