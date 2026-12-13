// ノックス検定とマンテル検定: 近い場所で近い時期に起きた組が偶然より多いか。どちらも時刻の入れ替えで p 値。
import { Stopped, TooBig, monteCarloP, rng, shuffle, type Progress } from "./basic";
import { lowerBound, pairsWithin } from "./geom";

export interface KnoxInput {
  x: Float64Array;
  y: Float64Array;
  /** 時刻（ミリ秒）。 */
  t: Float64Array;
  /** 場所の近さ（m、昇順）。 */
  ds: number[];
  /** 時間の近さ（ミリ秒、昇順）。 */
  dt: number[];
  nsim: number;
  seed: number;
}

export interface KnoxCell {
  ds: number;
  dt: number;
  /** 場所も時間も近い組の数。 */
  observed: number;
  /** 期待数（場所の近い組の数 × 時間の近い組の数 / 組の総数）。 */
  expected: number;
  ratio: number;
  p: number;
}

export interface KnoxResult {
  n: number;
  pairs: number;
  cells: KnoxCell[];
  nsim: number;
}

export function knox(inp: KnoxInput, progress: Progress = () => {}, stopped: () => boolean = () => false): KnoxResult {
  const n = inp.x.length;
  if (n < 3) throw new TooBig("点が 3 つ以上必要");
  const { ds, dt } = inp;
  const A = ds.length, B = dt.length;
  const pairs = pairsWithin(inp.x, inp.y, ds[A - 1]);
  const sb = new Uint16Array(pairs.length);
  for (let p = 0; p < pairs.length; p++) sb[p] = lowerBound(ds, pairs.d[p]);
  const count = (tt: Float64Array): Float64Array => {
    const c = new Float64Array(A * B);
    for (let p = 0; p < pairs.length; p++) {
      const g = Math.abs(tt[pairs.i[p]] - tt[pairs.j[p]]);
      const b = lowerBound(dt, g);
      if (b < B) c[sb[p] * B + b]++;
    }
    // 累積（場所も時間も「以下」）
    for (let a = 0; a < A; a++) for (let b = 1; b < B; b++) c[a * B + b] += c[a * B + b - 1];
    for (let a = 1; a < A; a++) for (let b = 0; b < B; b++) c[a * B + b] += c[(a - 1) * B + b];
    return c;
  };
  const obs = count(inp.t);
  // 場所の近い組の数 S[a]・時間の近い組の数 T[b]（全部の組から）
  const S = new Float64Array(A);
  for (let p = 0; p < pairs.length; p++) S[sb[p]]++;
  for (let a = 1; a < A; a++) S[a] += S[a - 1];
  const ts = Float64Array.from(inp.t).sort();
  const T = new Float64Array(B);
  for (let b = 0; b < B; b++) {
    let c = 0;
    let j = 0;
    for (let i = 0; i < n; i++) {
      if (j < i + 1) j = i + 1;
      while (j < n && ts[j] - ts[i] <= dt[b]) j++;
      c += j - i - 1;
    }
    T[b] = c;
  }
  const N = (n * (n - 1)) / 2;
  const ge = new Float64Array(A * B);
  const rnd = rng(inp.seed);
  const perm = Float64Array.from(inp.t);
  for (let s = 0; s < inp.nsim; s++) {
    if (stopped()) throw new Stopped();
    shuffle(perm, rnd);
    const c = count(perm);
    for (let k = 0; k < A * B; k++) if (c[k] >= obs[k]) ge[k]++;
    progress((s + 1) / inp.nsim);
  }
  const cells: KnoxCell[] = [];
  for (let a = 0; a < A; a++) for (let b = 0; b < B; b++) {
    const k = a * B + b;
    const expected = (S[a] * T[b]) / N;
    cells.push({ ds: ds[a], dt: dt[b], observed: obs[k], expected, ratio: expected > 0 ? obs[k] / expected : NaN, p: monteCarloP(ge[k], inp.nsim) });
  }
  return { n, pairs: N, cells, nsim: inp.nsim };
}

export interface MantelInput {
  x: Float64Array;
  y: Float64Array;
  t: Float64Array;
  nsim: number;
  seed: number;
  /** これより多ければ抜き出す。 */
  maxN: number;
}

export interface MantelResult {
  n: number;
  /** 抜き出す前の数（抜き出さなければ n と同じ）。 */
  total: number;
  r: number;
  p: number;
  nsim: number;
  /** 散布図のための組（場所の距離 km・時間の差 日）。 */
  sample: [number, number][];
}

/** マンテル検定: 場所の距離と時間の差（日）の相関（ピアソン）。p は相関が観測以上になる割合（正の相関を見る片側）。 */
export function mantel(inp: MantelInput, progress: Progress = () => {}, stopped: () => boolean = () => false): MantelResult {
  const total = inp.x.length;
  const rnd = rng(inp.seed);
  let idx = Int32Array.from({ length: total }, (_x, i) => i);
  if (total > inp.maxN) idx = shuffle(idx, rnd).slice(0, inp.maxN).sort();
  const n = idx.length;
  if (n < 4) throw new TooBig("点が 4 つ以上必要");
  const x = Float64Array.from(idx, (i) => inp.x[i]);
  const y = Float64Array.from(idx, (i) => inp.y[i]);
  const t = Float64Array.from(idx, (i) => inp.t[i] / 86400000);
  const M = (n * (n - 1)) / 2;
  const dsp = new Float32Array(M);
  let k = 0, ss = 0, ss2 = 0, st = 0, st2 = 0, sst = 0;
  for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) {
    const d = Math.hypot(x[i] - x[j], y[i] - y[j]);
    const g = Math.abs(t[i] - t[j]);
    dsp[k++] = d;
    ss += d;
    ss2 += d * d;
    st += g;
    st2 += g * g;
    sst += d * g;
  }
  const den = Math.sqrt(M * ss2 - ss * ss) * Math.sqrt(M * st2 - st * st);
  if (!(den > 0)) throw new TooBig("場所か時刻がすべて同じため、相関を計算できない");
  const corr = (cross: number) => (M * cross - ss * st) / den;
  const r = corr(sst);
  const perm = t.slice();
  let ge = 0;
  for (let s = 0; s < inp.nsim; s++) {
    if (stopped()) throw new Stopped();
    shuffle(perm, rnd);
    let c = 0;
    let q = 0;
    for (let i = 0; i < n - 1; i++) {
      const ti = perm[i];
      for (let j = i + 1; j < n; j++) c += dsp[q++] * Math.abs(ti - perm[j]);
    }
    if (corr(c) >= r - 1e-12) ge++;
    progress((s + 1) / inp.nsim);
  }
  const sample: [number, number][] = [];
  const want = Math.min(M, 2000);
  for (let s = 0; s < want; s++) {
    let i = Math.floor(rnd() * n), j = Math.floor(rnd() * n);
    if (i === j) j = (j + 1) % n;
    if (i > j) [i, j] = [j, i];
    sample.push([Math.hypot(x[i] - x[j], y[i] - y[j]) / 1000, Math.abs(t[i] - t[j])]);
  }
  return { n, total, r, p: monteCarloP(ge, inp.nsim), nsim: inp.nsim, sample };
}
