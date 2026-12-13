// K 関数（Ripley）と クロス K 関数。端の補正は「境界から r より内側の点だけを中心にする」（reduced sample・border）。
// L(r) − r で出す（0 より上: その距離で偶然より多い、下: 少ない）。
// 有意性: クロスは種類の入れ替え（random labelling）、1 種類は範囲の中に一様にばらまいた点（CSR）の包絡線。
import { Stopped, TooBig, rng, shuffle, type Progress } from "./basic";
import { lowerBound, pairsWithin, upperBound, type Win } from "./geom";

export interface KInput {
  x: Float64Array;
  y: Float64Array;
  /** 0 = A、1 = B（1 種類のときは A だけ）、それ以外は数えない。 */
  type: Uint8Array;
  /** "cross": A のまわりの B、"uni": A のまわりの A。 */
  mode: "cross" | "uni";
  /** 距離の並び（m、昇順、0 より大きい）。 */
  rs: number[];
  nsim: number;
  seed: number;
}

export interface KResult {
  r: number[];
  k: number[];
  /** L(r) − r。 */
  l: number[];
  /** 包絡線（L(r) − r の最小・最大）。 */
  lo: number[];
  hi: number[];
  nA: number;
  nB: number;
  area: number;
  nsim: number;
  /** 偶然より多い（集まる）・少ない（離れる）距離の範囲 [始め, 終わり]（m）。 */
  above: [number, number][];
  below: [number, number][];
}

/** 距離の並びのはじめの決め方: 範囲の短い辺の 1/4 までを n 等分。 */
export function defaultRs(win: Win, n = 40, rmax?: number): number[] {
  const [a, b, c, d] = win.bbox;
  const top = rmax && rmax > 0 ? rmax : Math.min(c - a, d - b) / 4;
  return Array.from({ length: n }, (_x, i) => (top * (i + 1)) / n);
}

/** 点ごとの「使える距離の数」: 境界までの距離 b に対して r ≤ b の r の数。 */
function eligible(win: Win, x: Float64Array, y: Float64Array, rs: number[]): Int32Array {
  const rmax = rs[rs.length - 1];
  const e = new Int32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const b = win.edgeDistance(x[i], y[i], rmax);
    e[i] = b === Infinity ? rs.length : upperBound(rs, b);
  }
  return e;
}

/**
 * 1 回分の K: 組（i<j、距離の目盛り bin）と、点の種類 lab（0=A, 1=B）から。
 * K(r_m) = 面積 / 相手の数 × Σ_{A の中心 i, b_i ≥ r_m} #{相手 j, d ≤ r_m} / #{A の中心 i, b_i ≥ r_m}
 */
function kOnce(pi: Int32Array, pj: Int32Array, bin: Uint16Array, e: Int32Array, lab: Uint8Array, m: number, area: number, mode: "cross" | "uni", nA: number, nB: number): Float64Array {
  const num = new Float64Array(m + 1);
  const den = new Float64Array(m + 1);
  const want = mode === "cross" ? 1 : 0;
  for (let p = 0; p < pi.length; p++) {
    const i = pi[p], j = pj[p], k = bin[p];
    if (lab[i] === 0 && lab[j] === want && k < e[i]) {
      num[k]++;
      num[e[i]]--;
    }
    if (lab[j] === 0 && lab[i] === want && k < e[j]) {
      num[k]++;
      num[e[j]]--;
    }
  }
  for (let i = 0; i < lab.length; i++) if (lab[i] === 0 && e[i] > 0) {
    den[0]++;
    den[e[i]]--;
  }
  const others = mode === "cross" ? nB : nA - 1;
  const out = new Float64Array(m);
  let a = 0, b = 0;
  for (let k = 0; k < m; k++) {
    a += num[k];
    b += den[k];
    out[k] = b > 0 && others > 0 ? ((area / others) * a) / b : NaN;
  }
  return out;
}

const lMinusR = (k: ArrayLike<number>, rs: number[]) => Array.from(rs, (r, i) => (Number.isFinite(k[i]) ? Math.sqrt(Math.max(0, k[i]) / Math.PI) - r : NaN));

/** 包絡線の外の距離の範囲。 */
export function outside(rs: number[], l: number[], lo: number[], hi: number[]): { above: [number, number][]; below: [number, number][] } {
  const runs = (test: (i: number) => boolean) => {
    const out: [number, number][] = [];
    for (let i = 0; i < rs.length; i++) {
      if (!test(i)) continue;
      if (out.length && out[out.length - 1][1] === rs[i - 1]) out[out.length - 1][1] = rs[i];
      else out.push([rs[i], rs[i]]);
    }
    return out;
  };
  return { above: runs((i) => l[i] > hi[i]), below: runs((i) => l[i] < lo[i]) };
}

export function kFunction(win: Win, inp: KInput, progress: Progress = () => {}, stopped: () => boolean = () => false): KResult {
  const rs = inp.rs;
  if (!rs.length) throw new TooBig("距離がない");
  const rmax = rs[rs.length - 1];
  // A（と B）の点だけ（点は範囲の中にあるとする。凸包の辺の上の点も入れるため、ここでは内外を見ない）
  const keep: number[] = [];
  for (let i = 0; i < inp.x.length; i++) {
    const t = inp.type[i];
    if (t === 0 || (inp.mode === "cross" && t === 1)) keep.push(i);
  }
  const x = Float64Array.from(keep, (i) => inp.x[i]);
  const y = Float64Array.from(keep, (i) => inp.y[i]);
  const lab = Uint8Array.from(keep, (i) => inp.type[i]);
  let nA = 0, nB = 0;
  for (const t of lab) t === 0 ? nA++ : nB++;
  if (nA < 2 || (inp.mode === "cross" && nB < 1)) throw new TooBig(inp.mode === "cross" ? "範囲の中に A と B の点が必要（A は 2 つ以上）" : "範囲の中に点が 2 つ以上必要");
  const m = rs.length;
  const binOf = (pairs: { d: Float64Array; length: number }) => {
    const bin = new Uint16Array(pairs.length);
    for (let p = 0; p < pairs.length; p++) bin[p] = lowerBound(rs, pairs.d[p]);
    return bin;
  };
  const pairs = pairsWithin(x, y, rmax);
  const e = eligible(win, x, y, rs);
  const bin = binOf(pairs);
  const k = kOnce(pairs.i, pairs.j, bin, e, lab, m, win.area, inp.mode, nA, nB);
  const l = lMinusR(k, rs);
  const lo = new Array<number>(m).fill(Infinity);
  const hi = new Array<number>(m).fill(-Infinity);
  const rnd = rng(inp.seed);
  const perm = lab.slice();
  for (let s = 0; s < inp.nsim; s++) {
    if (stopped()) throw new Stopped();
    let ls: number[];
    if (inp.mode === "cross") {
      shuffle(perm, rnd);
      ls = lMinusR(kOnce(pairs.i, pairs.j, bin, e, perm, m, win.area, "cross", nA, nB), rs);
    } else {
      const sim = win.randomPoints(nA, rnd);
      const sp = pairsWithin(sim.x, sim.y, rmax);
      ls = lMinusR(kOnce(sp.i, sp.j, binOf(sp), eligible(win, sim.x, sim.y, rs), new Uint8Array(nA), m, win.area, "uni", nA, 0), rs);
    }
    for (let i = 0; i < m; i++) if (Number.isFinite(ls[i])) {
      lo[i] = Math.min(lo[i], ls[i]);
      hi[i] = Math.max(hi[i], ls[i]);
    }
    progress((s + 1) / inp.nsim);
  }
  for (let i = 0; i < m; i++) if (lo[i] > hi[i]) [lo[i], hi[i]] = [NaN, NaN];
  return { r: rs, k: Array.from(k), l, lo, hi, nA, nB, area: win.area, nsim: inp.nsim, ...outside(rs, l, lo, hi) };
}
