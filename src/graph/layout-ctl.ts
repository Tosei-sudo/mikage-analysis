// 配置の計算をワーカーに任せる（試作 A・B）。位置は届いたら図の点（S.pos の物）に写す。
// ワーカーが作れないときは、画面のスレッドで 1 コマ 8 ms まで計算する。
import LayoutWorker from "./layout-worker?worker&inline";
import { CALM_TICKS, layoutStep, type LayoutState } from "./layout-core";

export interface SimNode { x: number; y: number; vx: number; vy: number; fx: number | null; fy: number | null; r: number; w: number }
export interface SimLink { s: number; t: number; dist: number; strength: number; bias: number }

export const ALPHA_MIN = 0.002;
const DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);

/** 今の様子（画面側が読む）。 */
export const lay = {
  running: false,
  alpha: 0,
  ticks: 0,
  /** 位置が届くたびに増える。 */
  version: 0,
  /** 計算を始めた時刻と、止まった時刻（測るため）。 */
  startedAt: 0,
  doneAt: 0,
  onPos: null as null | (() => void),
};

let worker: Worker | null = null;
let failed = false;
let gen = 0;
let nodes: SimNode[] = [];
let local: LayoutState | null = null;

function ensure(): Worker | null {
  if (worker || failed) return worker;
  try {
    worker = new LayoutWorker();
    worker.onmessage = (e: MessageEvent) => {
      const m = e.data as { type: string; gen: number; x: Float64Array; y: Float64Array; alpha: number; done: boolean; ticks: number };
      if (m.type !== "pos" || m.gen !== gen) return;
      apply(m.x, m.y, m.alpha, m.done, m.ticks);
    };
    worker.onerror = () => { failed = true; worker?.terminate(); worker = null; };
  } catch {
    failed = true;
    worker = null;
  }
  return worker;
}

function apply(x: Float64Array, y: Float64Array, alpha: number, done: boolean, ticks: number): void {
  const n = Math.min(nodes.length, x.length);
  for (let i = 0; i < n; i++) {
    const p = nodes[i];
    if (p.fx !== null && p.fy !== null) { p.x = p.fx; p.y = p.fy; continue; }
    p.x = x[i]; p.y = y[i];
  }
  lay.alpha = alpha;
  lay.ticks = ticks;
  lay.version++;
  if (done && lay.running) { lay.running = false; lay.doneAt = performance.now(); }
  else if (!done) lay.running = true;
  lay.onPos?.();
}

/** 新しい点と線で計算し直す（いまの位置から）。 */
export function startLayout(ns: SimNode[], links: SimLink[], pull: number, alpha: number): void {
  nodes = ns;
  gen++;
  const n = ns.length;
  const st: LayoutState = {
    n,
    x: new Float64Array(n), y: new Float64Array(n), vx: new Float64Array(n), vy: new Float64Array(n),
    w: new Float64Array(n), fixed: new Uint8Array(n),
    ls: new Int32Array(links.length), lt: new Int32Array(links.length),
    dist: new Float64Array(links.length), strength: new Float64Array(links.length), bias: new Float64Array(links.length),
    pull, alpha, target: 0, alphaMin: ALPHA_MIN, decay: DECAY, calm: 0, ticks: 0,
  };
  ns.forEach((p, i) => {
    st.x[i] = p.fx ?? p.x; st.y[i] = p.fy ?? p.y; st.w[i] = p.w;
    st.fixed[i] = p.fx !== null ? 1 : 0;
  });
  links.forEach((l, i) => { st.ls[i] = l.s; st.lt[i] = l.t; st.dist[i] = l.dist; st.strength[i] = l.strength; st.bias[i] = l.bias; });
  lay.running = alpha > ALPHA_MIN;
  lay.alpha = alpha;
  lay.ticks = 0;
  lay.startedAt = performance.now();
  lay.doneAt = 0;
  const w = ensure();
  if (w) { local = null; w.postMessage({ type: "init", gen, state: st }); }
  else local = st;
}

/** 点をつかんで動かす（離すまで、その位置に止める）。 */
export function fixNode(i: number, x: number, y: number): void {
  heat(0.25, 0.25);
  if (local) { local.fixed[i] = 1; local.x[i] = x; local.y[i] = y; local.vx[i] = 0; local.vy[i] = 0; }
  else worker?.postMessage({ type: "fix", gen, i, x, y });
}
export function releaseNode(i: number): void {
  if (local) local.fixed[i] = 0;
  else worker?.postMessage({ type: "release", gen, i });
}
/** 配置をまた動かす（alpha）。target は動かし続ける強さ（ドラッグ中 0.25、離したら 0）。 */
export function heat(alpha: number, target = 0): void {
  lay.running = true;
  lay.alpha = Math.max(lay.alpha, alpha);
  if (local) { local.alpha = Math.max(local.alpha, alpha); local.target = target; local.calm = 0; }
  else worker?.postMessage({ type: "heat", gen, alpha, target });
}
export function stopLayout(): void {
  gen++;
  lay.running = false;
  local = null;
  worker?.postMessage({ type: "stop" });
}

/** ワーカーがないときだけ、画面のスレッドで少し進める（1 コマに 8 ms まで）。 */
export function pumpLocal(): void {
  if (!local || !lay.running) return;
  const t0 = performance.now();
  let more = true;
  while (more && performance.now() - t0 < 8) more = layoutStep(local);
  apply(local.x, local.y, local.alpha, !more, local.ticks);
}

/** 測るときだけ: ワーカーの計算を何倍遅くするか（CPU を遅くしたまねは画面のスレッドにしか効かないため）。 */
export function slowWorker(times: number): void { ensure()?.postMessage({ type: "slow", times }); }
export const usingWorker = () => Boolean(worker) && !failed;
export { CALM_TICKS };
