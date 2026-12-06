// 共起パターン。
// (1) 場所（co-location、Huang・Shekhar・Xiong 2004）: 近い（距離 d 以下、時間差 Δt 以下も選べる）種類の組。
//     組の例 = どの 2 つも近い点の集まり（種類ごとに 1 つ）。参加率 = その種類の点のうち例に入る割合、参加指数 = 参加率の最小。
//     有意性は種類の入れ替え（random labelling）。
// (2) まとまり（頻出アイテム集合・相関ルール）: 同じまとまり（画像・地域・日など）に一緒に出る種類の組と「A があれば B も」。
import { Stopped, TooBig, monteCarloP, rng, shuffle, type Progress } from "./basic";
import { pairsWithin } from "./geom";

export interface CoInput {
  x: Float64Array;
  y: Float64Array;
  /** 時刻（ミリ秒。Δt を使わなければ null）。 */
  t: Float64Array | null;
  /** 種類の番号（0〜。数えない点は 255）。 */
  type: Uint8Array;
  names: string[];
  d: number;
  /** 時間差の上限（ミリ秒。null は見ない）。 */
  dt: number | null;
  /** 参加指数のしきい値（0〜1）。 */
  minPI: number;
  maxSize: number;
  nsim: number;
  seed: number;
}

export interface CoPattern {
  types: number[];
  /** 種類ごとの参加率。 */
  pr: number[];
  pi: number;
  /** 例の数。 */
  instances: number;
  /** 入れ替えでの p 値（計算しなかったら null）。 */
  p: number | null;
}

export interface CoResult {
  n: number;
  counts: number[];
  patterns: CoPattern[];
  /** 選んだ組の例（地図に出す）: 組の番号 → 例（点の番号の並び）。多ければ先頭だけ。 */
  examples: number[][][];
  nsim: number;
  note: string;
}

const MAX_INSTANCES = 3_000_000;
const MAX_EXAMPLES = 3000;

/** 近いつながり（違う種類どうし）。nb[i] は番号の昇順。 */
function neighborsOf(inp: CoInput): Int32Array[] {
  const n = inp.x.length;
  const pairs = pairsWithin(inp.x, inp.y, inp.d);
  const deg = new Int32Array(n);
  const ok = (p: number) => {
    const i = pairs.i[p], j = pairs.j[p];
    if (inp.type[i] === 255 || inp.type[j] === 255 || inp.type[i] === inp.type[j]) return false;
    return !(inp.t && inp.dt !== null && Math.abs(inp.t[i] - inp.t[j]) > inp.dt);
  };
  const keep = new Uint8Array(pairs.length);
  for (let p = 0; p < pairs.length; p++) if (ok(p)) {
    keep[p] = 1;
    deg[pairs.i[p]]++;
    deg[pairs.j[p]]++;
  }
  const nb = Array.from({ length: n }, (_x, i) => new Int32Array(deg[i]));
  const fill = new Int32Array(n);
  for (let p = 0; p < pairs.length; p++) if (keep[p]) {
    const i = pairs.i[p], j = pairs.j[p];
    nb[i][fill[i]++] = j;
    nb[j][fill[j]++] = i;
  }
  for (const a of nb) a.sort();
  return nb;
}

const has = (a: Int32Array, v: number) => {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo < a.length && a[lo] === v;
};

/**
 * 組 types（昇順）の例を数え、種類ごとに例に入った点に印。
 * 最初の種類の点から、ほかの種類の近い点を順に足す（どの 2 つも近いことを確かめる）。
 */
function instancesOf(types: number[], nb: Int32Array[], lab: Uint8Array, byType: Int32Array[], keep: number[][] | null, budget: { left: number }): { count: number; part: Uint8Array[] } {
  const k = types.length;
  const part = types.map(() => new Uint8Array(lab.length));
  let count = 0;
  const chosen = new Int32Array(k);
  const rec = (depth: number) => {
    if (depth === k) {
      count++;
      for (let m = 0; m < k; m++) part[m][chosen[m]] = 1;
      if (keep && keep.length < MAX_EXAMPLES) keep.push(Array.from(chosen));
      return;
    }
    if (--budget.left < 0) throw new TooBig(`組の例が多すぎる（${MAX_INSTANCES.toLocaleString("ja-JP")} を超えた）。距離を短くするか、組の大きさを小さくする`);
    const want = types[depth];
    for (const c of nb[chosen[0]]) {
      if (lab[c] !== want) continue;
      let all = true;
      for (let m = 1; m < depth; m++) if (!has(nb[chosen[m]], c)) { all = false; break; }
      if (!all) continue;
      chosen[depth] = c;
      rec(depth + 1);
    }
  };
  for (const i of byType[types[0]]) {
    chosen[0] = i;
    rec(1);
  }
  return { count, part };
}

function indexByType(lab: Uint8Array, kinds: number): Int32Array[] {
  const lists: number[][] = Array.from({ length: kinds }, () => []);
  for (let i = 0; i < lab.length; i++) if (lab[i] !== 255) lists[lab[i]].push(i);
  return lists.map((l) => Int32Array.from(l));
}

function piOf(types: number[], part: Uint8Array[], byType: Int32Array[]): { pr: number[]; pi: number } {
  const pr = types.map((t, m) => {
    let c = 0;
    for (const i of byType[t]) c += part[m][i];
    return byType[t].length ? c / byType[t].length : 0;
  });
  return { pr, pi: pr.length ? Math.min(...pr) : 0 };
}

export function coLocation(inp: CoInput, progress: Progress = () => {}, stopped: () => boolean = () => false): CoResult {
  const kinds = inp.names.length;
  if (kinds < 2) throw new TooBig("種類が 2 つ以上要る");
  if (kinds > 254) throw new TooBig("種類が多すぎる（254 まで）");
  const nb = neighborsOf(inp);
  const byType = indexByType(inp.type, kinds);
  const counts = byType.map((l) => l.length);
  const budget = { left: MAX_INSTANCES };
  const found: { types: number[]; pr: number[]; pi: number; instances: number }[] = [];
  // 大きさ 2 から。参加指数は組を大きくすると下がる（または同じ）ので、しきい値を超えた組だけを広げる
  let level: number[][] = [];
  for (let a = 0; a < kinds; a++) for (let b = a + 1; b < kinds; b++) if (counts[a] && counts[b]) level.push([a, b]);
  let size = 2;
  while (level.length && size <= inp.maxSize) {
    if (stopped()) throw new Stopped();
    const ok: number[][] = [];
    for (const types of level) {
      const r = instancesOf(types, nb, inp.type, byType, null, budget);
      const { pr, pi } = piOf(types, r.part, byType);
      if (r.count && pi >= inp.minPI) {
        found.push({ types, pr, pi, instances: r.count });
        ok.push(types);
      }
    }
    progress(Math.min(0.5, size / (inp.maxSize * 2)));
    // 次の大きさの候補（Apriori: 小さい組がみなしきい値を超えたものだけ）
    const okKeys = new Set(ok.map((t) => t.join(",")));
    const next: number[][] = [];
    for (let i = 0; i < ok.length; i++) for (let j = i + 1; j < ok.length; j++) {
      const a = ok[i], b = ok[j];
      if (a.slice(0, -1).join(",") !== b.slice(0, -1).join(",")) continue;
      const c = [...a, b[b.length - 1]].sort((p, q) => p - q);
      if (c.every((_v, k) => okKeys.has(c.filter((_w, m) => m !== k).join(",")))) next.push(c);
    }
    level = next;
    size++;
  }
  found.sort((a, b) => b.pi - a.pi || b.types.length - a.types.length);
  // 入れ替えで p 値（例の数が多すぎなければ）
  let note = "";
  const ps = new Float64Array(found.length);
  let simulated = 0;
  const totalInst = found.reduce((s, f) => s + f.instances, 0);
  if (inp.nsim > 0 && found.length) {
    if (totalInst * inp.nsim > 50_000_000) note = "組の例が多いので、p 値は出していない（距離を短くするか、範囲を絞ると出る）";
    else {
      const rnd = rng(inp.seed);
      const perm = inp.type.slice();
      const idx: number[] = [];
      for (let i = 0; i < perm.length; i++) if (perm[i] !== 255) idx.push(i);
      const vals = Uint8Array.from(idx, (i) => perm[i]);
      for (let s = 0; s < inp.nsim; s++) {
        if (stopped()) throw new Stopped();
        shuffle(vals, rnd);
        idx.forEach((i, k) => { perm[i] = vals[k]; });
        const bt = indexByType(perm, kinds);
        const b2 = { left: MAX_INSTANCES * 4 };
        found.forEach((f, k) => {
          const r = instancesOf(f.types, nb, perm, bt, null, b2);
          if (piOf(f.types, r.part, bt).pi >= f.pi - 1e-12) ps[k]++;
        });
        simulated++;
        progress(0.5 + (0.5 * (s + 1)) / inp.nsim);
      }
    }
  }
  const examples = found.map((f) => {
    const keep: number[][] = [];
    instancesOf(f.types, nb, inp.type, byType, keep, { left: MAX_INSTANCES });
    return keep;
  });
  return {
    n: inp.x.length, counts,
    patterns: found.map((f, k) => ({ ...f, p: simulated ? monteCarloP(ps[k], simulated) : null })),
    examples, nsim: simulated, note,
  };
}

// ---- まとまり（頻出アイテム集合と相関ルール） ----------------------------------------------------------

export interface ItemInput {
  /** まとまりごとの種類（番号）。 */
  baskets: number[][];
  names: string[];
  /** 支持度の下限（0〜1）。 */
  minSupport: number;
  /** 確信度の下限（0〜1）。 */
  minConfidence: number;
  maxSize: number;
}

export interface ItemSet { items: number[]; count: number; support: number }
export interface Rule { from: number[]; to: number[]; support: number; confidence: number; lift: number; count: number }
export interface ItemResult { baskets: number; sets: ItemSet[]; rules: Rule[]; itemCounts: number[] }

/** Apriori。まとまりの数が多くても、種類が少なければ速い。 */
export function itemSets(inp: ItemInput): ItemResult {
  const N = inp.baskets.length;
  if (!N) throw new TooBig("まとまりがない");
  const minCount = Math.max(1, Math.ceil(inp.minSupport * N));
  const baskets = inp.baskets.map((b) => [...new Set(b)].sort((x, y) => x - y));
  const countOf = new Map<string, number>();
  const itemCounts = new Array<number>(inp.names.length).fill(0);
  for (const b of baskets) for (const i of b) itemCounts[i]++;
  let level = itemCounts.map((c, i) => (c >= minCount ? [i] : null)).filter((x): x is number[] => x !== null);
  for (const s of level) countOf.set(s.join(","), itemCounts[s[0]]);
  const sets: ItemSet[] = level.map((s) => ({ items: s, count: itemCounts[s[0]], support: itemCounts[s[0]] / N }));
  for (let size = 2; size <= inp.maxSize && level.length > 1; size++) {
    const okKeys = new Set(level.map((s) => s.join(",")));
    const cands: number[][] = [];
    for (let i = 0; i < level.length; i++) for (let j = i + 1; j < level.length; j++) {
      const a = level[i], b = level[j];
      if (a.slice(0, -1).join(",") !== b.slice(0, -1).join(",")) continue;
      const c = [...a, b[b.length - 1]].sort((p, q) => p - q);
      if (c.every((_v, k) => okKeys.has(c.filter((_w, m) => m !== k).join(",")))) cands.push(c);
    }
    if (cands.length > 200_000) throw new TooBig("組の候補が多すぎる。支持度の下限を上げる");
    const cnt = new Map<string, number>(cands.map((c) => [c.join(","), 0]));
    for (const b of baskets) {
      if (b.length < size) continue;
      const inB = new Set(b);
      for (const c of cands) if (c.every((v) => inB.has(v))) {
        const k = c.join(",");
        cnt.set(k, cnt.get(k)! + 1);
      }
    }
    level = cands.filter((c) => cnt.get(c.join(","))! >= minCount);
    for (const s of level) {
      const c = cnt.get(s.join(","))!;
      countOf.set(s.join(","), c);
      sets.push({ items: s, count: c, support: c / N });
    }
  }
  const rules: Rule[] = [];
  for (const s of sets) {
    if (s.items.length < 2) continue;
    const k = s.items.length;
    // 前の部分 → 残り（空でない真部分集合ぜんぶ）
    for (let mask = 1; mask < (1 << k) - 1; mask++) {
      const from = s.items.filter((_v, i) => mask & (1 << i));
      const to = s.items.filter((_v, i) => !(mask & (1 << i)));
      const cf = countOf.get(from.join(","));
      const ct = countOf.get(to.join(","));
      if (!cf || !ct) continue;
      const confidence = s.count / cf;
      if (confidence < inp.minConfidence) continue;
      rules.push({ from, to, support: s.support, confidence, lift: confidence / (ct / N), count: s.count });
    }
  }
  sets.sort((a, b) => b.items.length - a.items.length || b.support - a.support);
  rules.sort((a, b) => b.lift - a.lift || b.confidence - a.confidence);
  return { baskets: N, sets, rules: rules.slice(0, 1000), itemCounts };
}
