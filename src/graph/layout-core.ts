// ネットワーク図の配置の 1 回分（ワーカーと単体テストで使う。DOM なし）。
// graph.js の tick() と同じ力: 線のばね（長さ dist・強さ strength・偏り bias）、Barnes-Hut の反発（重さ w）、中心への引き（pull）。
// 点の動きが小さいまま続いたら（図の大きさの 1 万分の 1 より小さい＝全体を表示して 0.1 px ほど）、300 回を待たずに止める。

export interface LayoutState {
  n: number;
  x: Float64Array; y: Float64Array; vx: Float64Array; vy: Float64Array;
  /** 反発の重さ。 */
  w: Float64Array;
  /** 1 = 動かさない（ドラッグした点）。 */
  fixed: Uint8Array;
  ls: Int32Array; lt: Int32Array; dist: Float64Array; strength: Float64Array; bias: Float64Array;
  pull: number;
  alpha: number; target: number; alphaMin: number; decay: number;
  /** 動きが小さかった回数（続いたら止める）。 */
  calm: number;
  ticks: number;
}

export const THETA2 = 0.81, DIST_MIN2 = 4, DIST_MAX2 = 1400 * 1400;
/** 1 点あたりの 1 回の動きが、図の幅・高さの CALM_REL 倍より小さい回が CALM_TICKS 回続いたら止める。 */
export const CALM_REL = 1e-4, CALM_TICKS = 12;

// 四分木（配列）。毎回作り直す。
let cap = 0;
let cx0 = new Float64Array(0), cy0 = new Float64Array(0), cs = new Float64Array(0);
let cm = new Float64Array(0), ccx = new Float64Array(0), ccy = new Float64Array(0);
let child = new Int32Array(0), cpt = new Int32Array(0);
let next = new Int32Array(0);
let used = 0;
let stack = new Int32Array(256);

function grow(n: number): void {
  const c = Math.max(n, cap * 2, 64);
  const f = (a: Float64Array) => { const b = new Float64Array(c); b.set(a.subarray(0, Math.min(a.length, c))); return b; };
  cx0 = f(cx0); cy0 = f(cy0); cs = f(cs); cm = f(cm); ccx = f(ccx); ccy = f(ccy);
  const c4 = new Int32Array(c * 4); c4.set(child.subarray(0, Math.min(child.length, c * 4))); child = c4;
  const p = new Int32Array(c); p.set(cpt.subarray(0, Math.min(cpt.length, c))); cpt = p;
  cap = c;
}
function cell(x: number, y: number, s: number): number {
  if (used >= cap) grow(used + 1);
  const c = used++;
  cx0[c] = x; cy0[c] = y; cs[c] = s; cm[c] = 0; ccx[c] = 0; ccy[c] = 0;
  child[c * 4] = child[c * 4 + 1] = child[c * 4 + 2] = child[c * 4 + 3] = -1;
  cpt[c] = -1;
  return c;
}
const quadrant = (c: number, px: number, py: number) => { const h = cs[c] / 2; return (py >= cy0[c] + h ? 2 : 0) + (px >= cx0[c] + h ? 1 : 0); };
function kid(c: number, k: number): number {
  let d = child[c * 4 + k];
  if (d < 0) { const h = cs[c] / 2; d = cell(cx0[c] + (k & 1) * h, cy0[c] + (k >> 1) * h, h); child[c * 4 + k] = d; }
  return d;
}
function insert(st: LayoutState, i: number): void {
  const px = st.x[i], py = st.y[i];
  let c = 0, depth = 0;
  for (;;) {
    const p = cpt[c];
    if (p === -2) { c = kid(c, quadrant(c, px, py)); depth++; continue; }
    if (p === -1) { cpt[c] = i; next[i] = -1; return; }
    if (depth >= 32) { next[i] = p; cpt[c] = i; return; }
    // 葉を分ける（入っている 1 点を下へ）
    cpt[c] = -2;
    const k = kid(c, quadrant(c, st.x[p], st.y[p]));
    cpt[k] = p; next[p] = -1;
  }
}

/** 1 回動かす。続けるなら true。 */
export function layoutStep(st: LayoutState): boolean {
  const { n, x, y, vx, vy, w, fixed } = st;
  const alpha = st.alpha;
  if (!n) { st.alpha = 0; return false; }
  // 線のばね
  for (let l = 0; l < st.ls.length; l++) {
    const s = st.ls[l], t = st.lt[l];
    let dx = x[t] + vx[t] - x[s] - vx[s], dy = y[t] + vy[t] - y[s] - vy[s];
    const d = Math.sqrt(dx * dx + dy * dy) || 1e-6;
    const k = (d - st.dist[l]) / d * alpha * st.strength[l];
    dx *= k; dy *= k;
    const b = st.bias[l];
    vx[t] -= dx * b; vy[t] -= dy * b;
    vx[s] += dx * (1 - b); vy[s] += dy * (1 - b);
  }
  // 反発（Barnes-Hut）
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < n; i++) { const a = x[i], b = y[i]; if (a < x0) x0 = a; if (b < y0) y0 = b; if (a > x1) x1 = a; if (b > y1) y1 = b; }
  if (next.length < n) next = new Int32Array(Math.max(n, next.length * 2));
  used = 0;
  cell(x0, y0, Math.max(x1 - x0, y1 - y0) + 1);
  for (let i = 0; i < n; i++) insert(st, i);
  for (let c = used - 1; c >= 0; c--) {
    let m = 0, sx = 0, sy = 0;
    if (cpt[c] >= 0) for (let j = cpt[c]; j >= 0; j = next[j]) { m += w[j]; sx += x[j] * w[j]; sy += y[j] * w[j]; }
    else for (let k = 0; k < 4; k++) { const d = child[c * 4 + k]; if (d >= 0 && cm[d]) { m += cm[d]; sx += ccx[d] * cm[d]; sy += ccy[d] * cm[d]; } }
    cm[c] = m; ccx[c] = m ? sx / m : 0; ccy[c] = m ? sy / m : 0;
  }
  for (let i = 0; i < n; i++) {
    const px = x[i], py = y[i];
    let fx = 0, fy = 0;
    let sp = 0;
    stack[sp++] = 0;
    while (sp) {
      const c = stack[--sp];
      if (!cm[c]) continue;
      if (cpt[c] >= 0) {
        for (let j = cpt[c]; j >= 0; j = next[j]) {
          if (j === i) continue;
          let ex = x[j] - px, ey = y[j] - py, d = ex * ex + ey * ey;
          if (d === 0) { ex = (Math.random() - 0.5) * 1e-3; ey = (Math.random() - 0.5) * 1e-3; d = ex * ex + ey * ey; }
          if (d > DIST_MAX2) continue;
          if (d < DIST_MIN2) d = Math.sqrt(DIST_MIN2 * d);
          const f = w[j] * alpha / d;
          fx -= ex * f; fy -= ey * f;
        }
        continue;
      }
      const dx = ccx[c] - px, dy = ccy[c] - py;
      let l = dx * dx + dy * dy;
      if ((cs[c] * cs[c]) / THETA2 < l) {
        if (l < DIST_MAX2) {
          if (l < DIST_MIN2) l = Math.sqrt(DIST_MIN2 * l);
          const f = cm[c] * alpha / l;
          fx -= dx * f; fy -= dy * f;
        }
        continue;
      }
      if (sp + 4 > stack.length) { const b = new Int32Array(stack.length * 2); b.set(stack); stack = b; }
      for (let k = 0; k < 4; k++) { const d = child[c * 4 + k]; if (d >= 0) stack[sp++] = d; }
    }
    vx[i] += fx; vy[i] += fy;
  }
  // 中心への引きと、動かす
  let move = 0;
  for (let i = 0; i < n; i++) {
    vx[i] -= x[i] * st.pull * alpha; vy[i] -= y[i] * st.pull * alpha;
    if (fixed[i]) { vx[i] = 0; vy[i] = 0; continue; }
    vx[i] *= 0.6; vy[i] *= 0.6;
    x[i] += vx[i]; y[i] += vy[i];
    move += Math.abs(vx[i]) + Math.abs(vy[i]);
  }
  st.ticks++;
  st.alpha += (st.target - st.alpha) * st.decay;
  if (st.target <= 0 && move / n < CALM_REL * Math.max(x1 - x0, y1 - y0)) st.calm++;
  else st.calm = 0;
  if (st.calm >= CALM_TICKS) st.alpha = 0;
  return st.alpha > st.alphaMin || st.target > 0;
}
