// 地図に重ねる格子の画像（ラスター）: 経度・緯度の等間隔の格子に、1 升 1 バイトの値（255 は値なし）。元の格子のまま持ち、
// 見えている範囲だけを画素の色にする（Web メルカトル。升が画素より大きければ升のまま、小さければ画素の中の平均）。
// 東西はどこまでも続く。2D の地図の層は raster-layer.ts、3D マップの地面には drape.ts が描く。DOM なし（単体テストが読む）。

/** 格子の形（GDAL の GeoTransform と同じ決め方）。 */
export interface RasterGrid {
  width: number;
  height: number;
  /** 左上の角の経度・緯度。 */
  west: number;
  north: number;
  /** 升の大きさ（度。北が上なら dy は負）。 */
  dx: number;
  dy: number;
}

export interface Raster extends RasterGrid {
  /** 升の値（上の行から、行の中は左から。255 は値なし）。 */
  values: Uint8Array;
  /** 値（0〜255）→ 色（r, g, b, 不透明度を 256 組。255 は透明に）。 */
  colors: Uint8Array;
  /** 値の名前（吹き出し・押したときの表: 「雲量（%）」）。 */
  name: string;
}

/** 画素ごとに自分で色を決める画像（日照域。orbit/daylight.ts）。升がないので、押しても・かざしても何も出ない。 */
export interface Painted {
  paint(box: readonly number[], w: number, h: number): Uint8ClampedArray<ArrayBuffer>;
}
/** 地図の地面に敷く画像。 */
export type MapImage = Raster | Painted;
const isPainted = (r: MapImage): r is Painted => "paint" in r;

export const NO_VALUE = 255;
const HALF = 20037508.342789244;
/** Web メルカトルの y・x → 緯度・経度（度）。 */
export const latOf = (y: number) => (Math.atan(Math.sinh((y / HALF) * Math.PI)) * 180) / Math.PI;
export const lonOf = (x: number) => (x / HALF) * 180;

/** 列の番号（東西にくり返す。格子の外は -1）。 */
function wrapped(c: number, g: RasterGrid): number {
  const round = 360 / Math.abs(g.dx);
  const k = Math.floor(c - Math.floor(c / round) * round);
  return k < g.width ? k : -1;
}

/** 経度・緯度の升の番号（行 × 幅 + 列。東西にくり返す）。格子の外は -1。 */
export function gridCell(g: RasterGrid, lon: number, lat: number): number {
  const c = wrapped(Math.floor((lon - g.west) / g.dx), g);
  const row = Math.floor((lat - g.north) / g.dy);
  return c < 0 || row < 0 || row >= g.height ? -1 : row * g.width + c;
}

/** 経度・緯度の、値のある升の番号（なければ -1）。 */
export function cellAt(r: Raster, lon: number, lat: number): number {
  const i = gridCell(r, lon, lat);
  return i < 0 || r.values[i] === NO_VALUE ? -1 : i;
}

/** Web メルカトルの点の升（なければ -1）。 */
export const cellAtMap = (r: MapImage, x: number, y: number): number => (isPainted(r) ? -1 : cellAt(r, lonOf(x), latOf(y)));

/** 升の表（値と、升の真ん中の経度・緯度）。 */
export function cellRow(r: Raster, cell: number): { columns: string[]; row: unknown[] } | null {
  const v = r.values[cell];
  if (v === undefined || v === NO_VALUE) return null;
  const round = (x: number) => Math.round(x * 1e6) / 1e6;
  const lon = r.west + ((cell % r.width) + 0.5) * r.dx;
  return { columns: [r.name, "経度", "緯度"], row: [v, round(lon - Math.floor((lon + 180) / 360) * 360), round(r.north + (Math.floor(cell / r.width) + 0.5) * r.dy)] };
}

/** 画素の並び（0〜n）→ 升の始まりと数。at(i) は画素の縁の、升の単位の位置。升が画素より小さければ、真ん中が画素に入る升すべて。 */
function spans(n: number, at: (i: number) => number): { from: Int32Array; count: Int32Array } {
  const from = new Int32Array(n);
  const count = new Int32Array(n);
  let a = at(0);
  for (let i = 0; i < n; i++) {
    const b = at(i + 1);
    const [lo, hi] = a < b ? [a, b] : [b, a];
    const [c0, c1] = [Math.ceil(lo - 0.5), Math.ceil(hi - 0.5)];
    if (hi - lo > 1 && c1 > c0) [from[i], count[i]] = [c0, c1 - c0];
    else [from[i], count[i]] = [Math.floor((lo + hi) / 2), 1];
    a = b;
  }
  return { from, count };
}

/** 範囲（Web メルカトルの [西, 南, 東, 北]。±180° を超えてよい）を w × h の画素に塗る（RGBA。値なし・格子の外は透明）。 */
export function paintRaster(r: Raster, box: readonly number[], w: number, h: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint32Array(w * h);
  const [x0, y0, x1, y1] = box;
  const xs = spans(w, (i) => (lonOf(x0 + ((x1 - x0) * i) / w) - r.west) / r.dx);
  const ys = spans(h, (i) => (latOf(y1 - ((y1 - y0) * i) / h) - r.north) / r.dy);
  const table = new Uint32Array(r.colors.slice(0, 1024).buffer);
  const { width, height, values } = r;
  // 1 升だけの列の番号（格子の外は -1）。平均する列はその都度
  const single = Int32Array.from(xs.from, (c) => wrapped(c, r));
  const most = xs.count.reduce((m, n) => Math.max(m, n), 1);
  for (let j = 0, k = 0; j < h; j++) {
    const [r0, rn] = [ys.from[j], ys.count[j]];
    if (r0 + rn <= 0 || r0 >= height) {
      k += w;
      continue;
    }
    if (rn === 1 && most === 1) {
      const start = r0 * width;
      for (let i = 0; i < w; i++, k++) if (single[i] >= 0) out[k] = table[values[start + single[i]]];
      continue;
    }
    for (let i = 0; i < w; i++, k++) {
      let [sum, n] = [0, 0];
      for (let c = xs.from[i], end = c + xs.count[i]; c < end; c++) {
        const col = xs.count[i] === 1 ? single[i] : wrapped(c, r);
        if (col < 0) continue;
        for (let row = Math.max(0, r0), last = Math.min(height, r0 + rn); row < last; row++) {
          const v = values[row * width + col];
          if (v === NO_VALUE) continue;
          sum += v;
          n++;
        }
      }
      if (n) out[k] = table[Math.round(sum / n)];
    }
  }
  return new Uint8ClampedArray(out.buffer);
}

/** 画像を w × h の画素に塗る（範囲は paintRaster と同じ）。 */
export const paintImage = (r: MapImage, box: readonly number[], w: number, h: number): Uint8ClampedArray<ArrayBuffer> => (isPainted(r) ? r.paint(box, w, h) : paintRaster(r, box, w, h));

/** 組の記録（格子の画像は升、ほかは行）の列と値（なければ null）。 */
export function recordOf(input: { data: { columns: string[]; rows: unknown[][] }; raster?: MapImage }, row: number): { columns: string[]; row: unknown[] } | null {
  if (input.raster && !isPainted(input.raster)) return cellRow(input.raster, row);
  const { columns, rows } = input.data;
  return rows[row] ? { columns, row: rows[row] } : null;
}
