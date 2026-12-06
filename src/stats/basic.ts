// 空間・時空間の分析の道具: 種を決めた乱数・正規分布の p 値・FDR（Benjamini-Hochberg）・Mann-Kendall の傾向検定。

/** 種を決めた乱数（mulberry32）。同じ種なら同じ並び。0 以上 1 未満。 */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 並びをその場で混ぜる（Fisher-Yates）。 */
export function shuffle<T extends { length: number; [i: number]: number }>(a: T, rnd: () => number): T {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    const x = a[i];
    a[i] = a[j];
    a[j] = x;
  }
  return a;
}

/** 相補誤差関数（どこでも相対誤差 1.2e-7 より小さい。Numerical Recipes の erfcc）。 */
export function erfc(x: number): number {
  const z = Math.abs(x);
  const t = 1 / (1 + 0.5 * z);
  const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? r : 2 - r;
}

/** z 値の両側の p 値。 */
export const pTwoSided = (z: number): number => (Number.isFinite(z) ? Math.min(1, erfc(Math.abs(z) / Math.SQRT2)) : 1);

/**
 * FDR（Benjamini-Hochberg）: 有意水準 alpha で有意になる p 値の上限（どれも有意でなければ -1）。
 * p ≤ この値の検定が有意。
 */
export function fdrCut(ps: ArrayLike<number>, alpha: number): number {
  const s = Float64Array.from(ps).sort();
  const m = s.length;
  let cut = -1;
  for (let k = 0; k < m; k++) if (s[k] <= ((k + 1) * alpha) / m) cut = s[k];
  return cut;
}

export interface Trend {
  /** Mann-Kendall の S。 */
  s: number;
  z: number;
  p: number;
}

/** Mann-Kendall の傾向検定（同じ値の組の補正つき。数が 3 より少なければ傾向なし）。 */
export function mannKendall(xs: ArrayLike<number>): Trend {
  const n = xs.length;
  if (n < 3) return { s: 0, z: 0, p: 1 };
  let s = 0;
  for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) s += Math.sign(xs[j] - xs[i]);
  // 同じ値のまとまりの補正
  const ties = new Map<number, number>();
  for (let i = 0; i < n; i++) ties.set(xs[i], (ties.get(xs[i]) ?? 0) + 1);
  let tie = 0;
  for (const t of ties.values()) if (t > 1) tie += t * (t - 1) * (2 * t + 5);
  const v = (n * (n - 1) * (2 * n + 5) - tie) / 18;
  if (v <= 0) return { s, z: 0, p: 1 };
  const z = s > 0 ? (s - 1) / Math.sqrt(v) : s < 0 ? (s + 1) / Math.sqrt(v) : 0;
  return { s, z, p: pTwoSided(z) };
}

/** モンテカルロの p 値（観測と同じかそれより極端なシミュレーションの数 + 1）/（回数 + 1）。 */
export const monteCarloP = (atLeast: number, nsim: number): number => (atLeast + 1) / (nsim + 1);

/** 止めたいとき（取消）に投げる。 */
export class Stopped extends Error {
  constructor() {
    super("取消");
  }
}

/** 重すぎる計算を止める（言葉は使う人に出す）。 */
export class TooBig extends Error {}

/** 進み具合の知らせ（0〜1）。 */
export type Progress = (f: number) => void;
