// 時空間ホットスポット（Getis-Ord Gi*、FDR で補正）とエマージングホットスポット（Gi* の並びに Mann-Kendall）。
// 格子 × 時間の箱（時空間キューブ）に点を数え、まわりの箱（同じ場所と近い場所、今と前の n 個の時間）と比べる。
// 時間の近さは前だけを見る（ArcGIS Pro の Emerging Hot Spot Analysis と同じ）。場所は一度でも点が入った格子だけ。
import { TooBig, fdrCut, mannKendall, pTwoSided, type Progress } from "./basic";
import type { Ring } from "./geom";

export interface CubeInput {
  x: Float64Array;
  y: Float64Array;
  t: Float64Array;
  /** 重み（なければ件数）。 */
  w: Float64Array | null;
  /** 格子の大きさ（m。六角形は隣の中心までの距離、四角は辺）。 */
  cell: number;
  shape: "hex" | "square";
  /** 時間の幅（ミリ秒）。 */
  step: number;
  /** 時間の区切りの終わり（ミリ秒。最後の箱がここで終わる）。 */
  end: number;
  /** 場所の近さ（m。中心どうしがこれ以内の格子）。 */
  near: number;
  /** 前の何個の時間まで近さに入れるか。 */
  back: number;
}

export interface Cube {
  /** 場所の数 L・時間の数 T。箱は l * T + t。 */
  L: number;
  T: number;
  /** 場所の格子の輪（平面 m）と中心。 */
  rings: Ring[];
  centers: [number, number][];
  /** 時間の箱の始まり（ミリ秒）。 */
  starts: number[];
  value: Float64Array;
  count: Int32Array;
  z: Float64Array;
  p: Float64Array;
  /** −3〜3（負: コールドスポット、正: ホットスポット。3 = 99%・2 = 95%・1 = 90%）。 */
  level: Int8Array;
  /** 場所ごとの近い場所の数（自分を入れる）。 */
  neighbors: number;
  /** 点ごとの場所の番号（入力の点の順。ダッシュボードで格子を押して、その点の行を選ぶ）。 */
  at: Int32Array;
}

const SQ3 = Math.sqrt(3);

/** 六角形（とがった頭）。size = 中心から頂点（隣の中心までは size·√3）。 */
function hexOf(x: number, y: number, size: number): [number, number] {
  const q = ((SQ3 / 3) * x - y / 3) / size;
  const r = ((2 / 3) * y) / size;
  let rx = Math.round(q), ry = Math.round(-q - r), rz = Math.round(r);
  const dx = Math.abs(rx - q), dy = Math.abs(ry - (-q - r)), dz = Math.abs(rz - r);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dy <= dz) rz = -rx - ry;
  return [rx, rz];
}
const hexCenter = (q: number, r: number, size: number): [number, number] => [size * SQ3 * (q + r / 2), size * 1.5 * r];
function hexRing(q: number, r: number, size: number): Ring {
  const [cx, cy] = hexCenter(q, r, size);
  return Array.from({ length: 6 }, (_x, k) => {
    const a = (Math.PI / 180) * (60 * k - 30);
    return [cx + size * Math.cos(a), cy + size * Math.sin(a)] as [number, number];
  });
}

const key = (i: number, j: number) => (i + 1048576) * 2097152 + (j + 1048576);

/** 時空間キューブを作り、Gi* を出す。 */
export function hotSpots(inp: CubeInput, progress: Progress = () => {}): Cube {
  const n = inp.x.length;
  if (!n) throw new TooBig("点なし");
  if (!(inp.cell > 0) || !(inp.step > 0)) throw new TooBig("格子の大きさと時間の幅は 0 より大きい値で入力");
  let tmin = Infinity;
  for (let i = 0; i < n; i++) tmin = Math.min(tmin, inp.t[i]);
  const T = Math.max(1, Math.ceil((inp.end - tmin) / inp.step));
  if (T > 2000) throw new TooBig(`時間の区切りが ${T.toLocaleString("ja-JP")} 個。時間の幅の拡大`);
  const starts = Array.from({ length: T }, (_x, k) => inp.end - (T - k) * inp.step);
  const size = inp.shape === "hex" ? inp.cell / SQ3 : inp.cell;
  const locs = new Map<number, number>();
  const cellIJ: [number, number][] = [];
  const at = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const [a, b] = inp.shape === "hex" ? hexOf(inp.x[i], inp.y[i], size) : [Math.floor(inp.x[i] / size), Math.floor(inp.y[i] / size)];
    const k = key(a, b);
    let l = locs.get(k);
    if (l === undefined) {
      l = cellIJ.length;
      locs.set(k, l);
      cellIJ.push([a, b]);
    }
    at[i] = l;
  }
  const L = cellIJ.length;
  if (L * T > 5_000_000) throw new TooBig(`箱が ${(L * T).toLocaleString("ja-JP")} 個。格子か時間の幅の拡大`);
  const value = new Float64Array(L * T);
  const count = new Int32Array(L * T);
  for (let i = 0; i < n; i++) {
    const tb = Math.min(T - 1, Math.max(0, Math.floor((inp.t[i] - starts[0]) / inp.step)));
    const b = at[i] * T + tb;
    value[b] += inp.w ? inp.w[i] : 1;
    count[b]++;
  }
  const centers = cellIJ.map(([a, b]) => (inp.shape === "hex" ? hexCenter(a, b, size) : [(a + 0.5) * size, (b + 0.5) * size] as [number, number]));
  const rings = cellIJ.map(([a, b]) => (inp.shape === "hex" ? hexRing(a, b, size) : [[a * size, b * size], [(a + 1) * size, b * size], [(a + 1) * size, (b + 1) * size], [a * size, (b + 1) * size]] as Ring));
  // 近い場所（中心どうしの距離が near 以内。自分を入れる）
  const reach = Math.ceil(inp.near / inp.cell) + 1;
  const near: number[][] = centers.map(() => []);
  const tol = inp.near * (1 + 1e-9);
  cellIJ.forEach(([a, b], l) => {
    for (let da = -reach; da <= reach; da++) for (let db = -reach; db <= reach; db++) {
      const o = locs.get(key(a + da, b + db));
      if (o === undefined) continue;
      if (o === l || Math.hypot(centers[o][0] - centers[l][0], centers[o][1] - centers[l][1]) <= tol) near[l].push(o);
    }
  });
  const N = L * T;
  let sum = 0, sum2 = 0;
  for (let b = 0; b < N; b++) {
    sum += value[b];
    sum2 += value[b] * value[b];
  }
  const mean = sum / N;
  const sd = Math.sqrt(Math.max(0, sum2 / N - mean * mean));
  const z = new Float64Array(N);
  const p = new Float64Array(N).fill(1);
  let nb = 0;
  for (let l = 0; l < L; l++) {
    nb += near[l].length;
    for (let t = 0; t < T; t++) {
      let s = 0;
      let w = 0;
      for (let u = Math.max(0, t - inp.back); u <= t; u++) for (const o of near[l]) {
        s += value[o * T + u];
        w++;
      }
      const den = sd * Math.sqrt((N * w - w * w) / (N - 1));
      const g = den > 0 ? (s - mean * w) / den : 0;
      z[l * T + t] = g;
      p[l * T + t] = pTwoSided(g);
    }
    if (l % 256 === 0) progress(l / L);
  }
  const cuts = [0.1, 0.05, 0.01].map((a) => fdrCut(p, a));
  const level = new Int8Array(N);
  for (let b = 0; b < N; b++) {
    const lv = p[b] <= cuts[2] ? 3 : p[b] <= cuts[1] ? 2 : p[b] <= cuts[0] ? 1 : 0;
    level[b] = z[b] > 0 ? lv : -lv;
  }
  progress(1);
  return { L, T, rings, centers, starts, value, count, z, p, level, neighbors: L ? nb / L : 0, at };
}

export const HOT_LABEL: Record<number, string> = {
  3: "ホットスポット（99%）", 2: "ホットスポット（95%）", 1: "ホットスポット（90%）", 0: "有意でない",
  [-1]: "コールドスポット（90%）", [-2]: "コールドスポット（95%）", [-3]: "コールドスポット（99%）",
};

/** エマージングホットスポットの種類（ArcGIS Pro と同じ 8 種類 × ホット・コールド + 傾向なし）。 */
export const PATTERNS = ["新しい", "連続する", "強まる", "持続する", "弱まる", "散発する", "振動する", "過去の"] as const;
export type Pattern = (typeof PATTERNS)[number];
export const patternName = (p: Pattern | null, hot: boolean) => (p ? `${p}${hot ? "ホットスポット" : "コールドスポット"}` : "傾向なし");

/**
 * 場所の並び（+1 ホット・−1 コールド・0）と、傾向（Mann-Kendall の z・p）から種類を決める。
 * - 新しい: 最後だけホット（前にホットなし）
 * - 連続する: 最後に 2 つ以上続くホット。その前にホットなし。ホットは 90% 未満
 * - 強まる・持続する・弱まる: 90% 以上がホットで最後もホット。傾向が有意に上がる・なし・下がる
 * - 散発する: 最後がホット、前にも途切れたホット、コールドなし、90% 未満
 * - 振動する: 最後がホット、前にコールドあり、90% 未満（「新しい」「連続する」より先に見る）
 * - 過去の: 最後はホットでない、90% 以上がホット
 * コールドは符号を反対にして同じ。最後がホットならホットの種類、コールドならコールドの種類を見る。
 */
export function classify(series: ArrayLike<number>, trendZ: number, trendP: number, alpha = 0.05): { pattern: Pattern | null; hot: boolean } {
  const T = series.length;
  if (!T) return { pattern: null, hot: true };
  const last = Math.sign(series[T - 1]);
  const judge = (sgn: 1 | -1): Pattern | null => {
    const s = Array.from(series, (v) => Math.sign(v) * sgn);
    const hot = s.filter((v) => v > 0).length;
    const cold = s.filter((v) => v < 0).length;
    const share = hot / T;
    if (s[T - 1] <= 0) return share >= 0.9 ? "過去の" : null;
    if (share >= 0.9) {
      const rising = trendP <= alpha && trendZ * sgn > 0;
      const falling = trendP <= alpha && trendZ * sgn < 0;
      return rising ? "強まる" : falling ? "弱まる" : "持続する";
    }
    let run = 0;
    while (run < T && s[T - 1 - run] > 0) run++;
    const before = s.slice(0, T - run);
    if (cold > 0) return "振動する";
    if (!before.some((v) => v > 0)) return run >= 2 ? "連続する" : "新しい";
    return "散発する";
  };
  if (last > 0) return { pattern: judge(1), hot: true };
  if (last < 0) return { pattern: judge(-1), hot: false };
  const h = judge(1);
  if (h) return { pattern: h, hot: true };
  return { pattern: judge(-1), hot: false };
}

export interface Emerging {
  pattern: (Pattern | null)[];
  hot: boolean[];
  trendZ: Float64Array;
  trendP: Float64Array;
  hotSteps: Int32Array;
  coldSteps: Int32Array;
}

/** エマージングホットスポット: 場所ごとに Gi* の z の並びに Mann-Kendall、種類を決める。 */
export function emerging(c: Cube, alpha = 0.05): Emerging {
  const out: Emerging = {
    pattern: [], hot: [], trendZ: new Float64Array(c.L), trendP: new Float64Array(c.L), hotSteps: new Int32Array(c.L), coldSteps: new Int32Array(c.L),
  };
  for (let l = 0; l < c.L; l++) {
    const zs = c.z.subarray(l * c.T, (l + 1) * c.T);
    const lv = c.level.subarray(l * c.T, (l + 1) * c.T);
    const tr = mannKendall(zs);
    const k = classify(lv, tr.z, tr.p, alpha);
    out.pattern.push(k.pattern);
    out.hot.push(k.hot);
    out.trendZ[l] = tr.z;
    out.trendP[l] = tr.p;
    for (const v of lv) v > 0 ? out.hotSteps[l]++ : v < 0 ? out.coldSteps[l]++ : 0;
  }
  return out;
}
