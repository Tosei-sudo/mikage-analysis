// 数の多い並びの最小・最大と、並びのつなぎ足し。`Math.min(...list)`・`out.push(...list)` は引数の数だけスタックを使い、12 万個ほどで
// 「Maximum call stack size exceeded」になるので、データの量で長さが決まる並び（表の行・建物の 3D の点など）にはこちらを使う。

/** いちばん小さい値（空なら Infinity）。 */
export function leastOf<T>(list: Iterable<T>, of: (x: T) => number): number {
  let out = Infinity;
  for (const x of list) out = Math.min(out, of(x));
  return out;
}

/** いちばん大きい値（空なら -Infinity）。 */
export function mostOf<T>(list: Iterable<T>, of: (x: T) => number): number {
  let out = -Infinity;
  for (const x of list) out = Math.max(out, of(x));
  return out;
}

/** out の後ろに list をつなぐ。 */
export function pushAll<T>(out: T[], list: Iterable<T>): void {
  for (const x of list) out.push(x);
}
