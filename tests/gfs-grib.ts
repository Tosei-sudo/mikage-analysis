// テスト用の NOAA GFS: 雲量の格子（1440 × 721）を、置き場と同じ GRIB2（複雑な詰め方＋空間の差分）と目次（.idx）にする。
const WIDTH = 1440;
const HEIGHT = 721;
const TOTAL = WIDTH * HEIGHT;

/** 経度・緯度の 0.25° の升の番号（北極の行から、経度 0° から東へ）。 */
export const gfsCell = (lon: number, lat: number): number => Math.round((90 - lat) * 4) * WIDTH + (((Math.round(lon * 4) % WIDTH) + WIDTH) % WIDTH);

const section = (no: number, size: number, fill: (v: DataView, d: Uint8Array) => void): Uint8Array => {
  const d = new Uint8Array(size);
  const v = new DataView(d.buffer);
  v.setUint32(0, size);
  d[4] = no;
  fill(v, d);
  return d;
};

/** order: 差分の階数（0 は差分なし = テンプレート 5.2）。decimal: 10 の何乗倍の整数で持つか（GFS の雲量は 1）。 */
export function encodeGfs(values: ArrayLike<number>, { order = 2, decimal = 1, scan = 0, bitmap = 255 } = {}): Uint8Array {
  const x = Array.from({ length: TOTAL }, (_, i) => values[i] * 10 ** decimal);
  const y = x.map((v, i) => (i < order || !order ? v : order === 1 ? v - x[i - 1] : v - 2 * x[i - 1] + x[i - 2]));
  let least = 0;
  if (order) {
    least = y.slice(order).reduce((a, b) => Math.min(a, b), Infinity);
    for (let i = 0; i < TOTAL; i++) y[i] = i < order ? 0 : y[i] - least;
  }
  // 組の長さは 20〜27 をくり返し、最後の組が残り
  const lengths: number[] = [];
  for (let left = TOTAL; left > 0;) {
    const n = Math.min(left, 20 + (lengths.length % 8));
    lengths.push(n);
    left -= n;
  }
  const refs: number[] = [];
  const widths: number[] = [];
  const bits = (n: number) => (n ? 32 - Math.clz32(n) : 0);
  let k = 0;
  for (const n of lengths) {
    const g = y.slice(k, k + n);
    const lo = Math.min(...g);
    refs.push(lo);
    widths.push(bits(Math.max(...g) - lo));
    k += n;
  }
  const most = (a: number[]) => a.reduce((m, v) => Math.max(m, v), 0);
  const refBits = bits(most(refs));
  const widthBits = bits(most(widths));
  const out: number[] = [];
  const whole = (v: number, n: number) => {
    const m = Math.abs(v);
    for (let i = n - 1; i >= 0; i--) out.push(((m >> (8 * i)) & 255) | (i === n - 1 && v < 0 ? 128 : 0));
  };
  if (order) {
    for (let i = 0; i < order; i++) whole(x[i], 2);
    whole(least, 2);
  }
  let [byte, used] = [0, 0];
  const put = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) {
      byte = (byte << 1) | ((v >> i) & 1);
      if (++used === 8) {
        out.push(byte);
        [byte, used] = [0, 0];
      }
    }
  };
  const align = () => { while (used) put(0, 1); };
  for (const v of refs) put(v, refBits);
  align();
  for (const v of widths) put(v, widthBits);
  align();
  for (const v of lengths) put(Math.max(0, v - 20), 3);
  align();
  k = 0;
  lengths.forEach((n, i) => { for (let j = 0; j < n; j++) put(y[k++] - refs[i], widths[i]); });
  align();
  const parts = [
    section(1, 21, () => undefined),
    section(3, 72, (v, d) => {
      v.setUint32(6, TOTAL);
      v.setUint32(30, WIDTH);
      v.setUint32(34, HEIGHT);
      v.setInt32(46, 90_000_000);
      d[71] = scan;
    }),
    section(4, 34, () => undefined),
    section(5, order ? 49 : 47, (v, d) => {
      v.setUint32(5, TOTAL);
      v.setUint16(9, order ? 3 : 2);
      v.setUint16(17, decimal);
      d[19] = refBits;
      v.setUint32(31, lengths.length);
      d[36] = widthBits;
      v.setUint32(37, 20);
      d[41] = 1;
      v.setUint32(42, lengths[lengths.length - 1]);
      d[46] = 3;
      if (order) [d[47], d[48]] = [order, 2];
    }),
    section(6, 6, (_, d) => { d[5] = bitmap; }),
    section(7, 5 + out.length, (_, d) => d.set(out, 5)),
  ];
  const size = 16 + parts.reduce((n, s) => n + s.length, 0) + 4;
  const d = new Uint8Array(size);
  d.set([0x47, 0x52, 0x49, 0x42, 0, 0, 0, 2]);
  new DataView(d.buffer).setUint32(12, size);
  let p = 16;
  for (const s of parts) {
    d.set(s, p);
    p += s.length;
  }
  d.set([0x37, 0x37, 0x37, 0x37], p);
  return d;
}

/** 目次: 雲量（その時刻）の前後に、ほかの値と期間の平均の雲量を置く。at は雲量の始まり、size は長さ。 */
export function gfsIndex(hour: number, at: number, size: number): string {
  const when = hour ? `${hour} hour fcst` : "anl";
  return ["1:0:d=2026122206:PRMSL:mean sea level:" + when, `2:${at - 10}:d=2026122206:TCDC:low cloud layer:${when}`, `3:${at}:d=2026122206:TCDC:entire atmosphere:${when}`,
    `4:${at + size}:d=2026122206:TCDC:entire atmosphere:0-6 hour ave fcst`].map((l) => `${l}:\n`).join("");
}
