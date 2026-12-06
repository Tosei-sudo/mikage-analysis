// 格子で集計（六角形か四角）。座標は Web メルカトル（m）。セルの大きさは地面の km で、データのまん中の緯度で直す。
export type Agg = "count" | "sum" | "mean";

export interface Cell {
  key: string;
  /** 輪（Web メルカトル）。 */
  ring: [number, number][];
  /** 入った点の行の番号。 */
  rows: number[];
  count: number;
  sum: number;
  value: number;
}

const R = 6378137;
/** 緯度（度）での Web メルカトルの 1 m の大きさ（地面の 1 m がメルカトルで何 m か）。 */
export const mercatorScale = (latDeg: number) => 1 / Math.cos((Math.max(-85, Math.min(85, latDeg)) * Math.PI) / 180);
/** Web メルカトルの y → 緯度（度）。 */
export const latOf = (y: number) => (Math.atan(Math.sinh(y / R)) * 180) / Math.PI;

/**
 * 点を格子に入れる。points は [x, y, 行の番号, 重み]（重みは足す列の値。件数なら 1）。
 * size は地面の km（点の緯度のまん中で直す）。
 */
export function binPoints(points: [number, number, number, number][], sizeKm: number, shape: "hex" | "square", agg: Agg): Cell[] {
  if (!points.length || !(sizeKm > 0)) return [];
  const ys = points.map((p) => p[1]).sort((a, b) => a - b);
  const size = sizeKm * 1000 * mercatorScale(latOf(ys[Math.floor(ys.length / 2)]));
  const cells = new Map<string, Cell>();
  const add = (key: string, ring: () => [number, number][], p: [number, number, number, number]) => {
    let c = cells.get(key);
    if (!c) cells.set(key, (c = { key, ring: ring(), rows: [], count: 0, sum: 0, value: 0 }));
    c.rows.push(p[2]);
    c.count++;
    c.sum += Number.isFinite(p[3]) ? p[3] : 0;
  };
  if (shape === "square") {
    for (const p of points) {
      const i = Math.floor(p[0] / size);
      const j = Math.floor(p[1] / size);
      add(`${i},${j}`, () => [[i * size, j * size], [(i + 1) * size, j * size], [(i + 1) * size, (j + 1) * size], [i * size, (j + 1) * size], [i * size, j * size]], p);
    }
  } else {
    // とがった頂が上の六角形（size は向かい合う辺の間の幅）
    const r = size / Math.sqrt(3);
    for (const p of points) {
      const q = ((Math.sqrt(3) / 3) * p[0] - p[1] / 3) / r;
      const s = ((2 / 3) * p[1]) / r;
      const [qi, ri] = hexRound(q, s);
      const cx = r * Math.sqrt(3) * (qi + ri / 2);
      const cy = r * 1.5 * ri;
      add(`${qi},${ri}`, () => {
        const ring: [number, number][] = [];
        for (let k = 0; k < 6; k++) {
          const a = (Math.PI / 180) * (60 * k - 30);
          ring.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
        }
        ring.push(ring[0]);
        return ring;
      }, p);
    }
  }
  const out = [...cells.values()];
  for (const c of out) c.value = agg === "count" ? c.count : agg === "sum" ? c.sum : c.sum / c.count;
  return out;
}

/** 六角形の座標（軸座標）の丸め。 */
function hexRound(q: number, r: number): [number, number] {
  const s = -q - r;
  let rq = Math.round(q);
  let rr = Math.round(r);
  const rs = Math.round(s);
  const dq = Math.abs(rq - q);
  const dr = Math.abs(rr - r);
  const ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq, rr];
}
