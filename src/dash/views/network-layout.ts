// 表示の部品「ネットワーク図」の配置（パネルごと）。ネットワーク図の画面と同じ計算（graph/layout-core.ts・layout-worker.ts）を、
// パネルごとのワーカーで回す（画面のネットワーク図の配置は 1 つだけなので、それとは別）。ワーカーが作れないときは画面のスレッドで少しずつ。
import LayoutWorker from "../../graph/layout-worker?worker";
import { layoutStep, type LayoutState } from "../../graph/layout-core";

export const ALPHA_MIN = 0.002;
const DECAY = 1 - Math.pow(ALPHA_MIN, 1 / 300);
const PULL = 0.012;

export interface NetLink { s: number; t: number; dist: number; strength: number; bias: number }

export class NetLayout {
  /** 点の位置（届くたびに書き換える）。 */
  x: Float64Array = new Float64Array(0);
  y: Float64Array = new Float64Array(0);
  running = false;
  alpha = 0;
  /** 位置が届いたとき。 */
  onPos: (() => void) | null = null;
  private worker: Worker | null = null;
  private failed = false;
  private gen = 0;
  private local: LayoutState | null = null;
  /** ワーカーに渡したはじめの様子（ワーカーが動きだすまで。スクリプトが読めずに止まったら、これを画面のスレッドで進める）。 */
  private sent: LayoutState | null = null;
  private fixed = new Uint8Array(0);
  private timer = 0;

  private ensure(): Worker | null {
    if (this.worker || this.failed) return this.worker;
    try {
      const w = new LayoutWorker();
      w.onmessage = (e: MessageEvent) => {
        const m = e.data as { type: string; gen: number; x: Float64Array; y: Float64Array; alpha: number; done: boolean };
        if (m.type !== "pos" || m.gen !== this.gen) return;
        this.sent = null;
        this.apply(m.x, m.y, m.alpha, m.done);
      };
      w.onerror = () => {
        this.failed = true;
        w.terminate();
        this.worker = null;
        this.local = this.sent;
        this.sent = null;
        this.pump();
      };
      this.worker = w;
    } catch {
      this.failed = true;
    }
    return this.worker;
  }

  private apply(x: Float64Array, y: Float64Array, alpha: number, done: boolean): void {
    const n = Math.min(this.x.length, x.length);
    for (let i = 0; i < n; i++) {
      if (this.fixed[i]) continue;
      this.x[i] = x[i];
      this.y[i] = y[i];
    }
    this.alpha = alpha;
    this.running = !done;
    this.onPos?.();
  }

  /** 点（重さ w・位置 x/y。NaN は新しい点）と線で計算し直す。 */
  start(x: Float64Array, y: Float64Array, w: Float64Array, links: NetLink[], alpha: number): void {
    this.gen++;
    const n = x.length;
    this.x = x;
    this.y = y;
    this.fixed = new Uint8Array(n);
    const st: LayoutState = {
      n,
      x: x.slice(), y: y.slice(), vx: new Float64Array(n), vy: new Float64Array(n), w: w.slice(), fixed: new Uint8Array(n),
      ls: new Int32Array(links.length), lt: new Int32Array(links.length),
      dist: new Float64Array(links.length), strength: new Float64Array(links.length), bias: new Float64Array(links.length),
      pull: PULL, alpha, target: 0, alphaMin: ALPHA_MIN, decay: DECAY, calm: 0, ticks: 0,
    };
    links.forEach((l, i) => { st.ls[i] = l.s; st.lt[i] = l.t; st.dist[i] = l.dist; st.strength[i] = l.strength; st.bias[i] = l.bias; });
    this.running = alpha > ALPHA_MIN && n > 0;
    this.alpha = alpha;
    const wk = n > 0 ? this.ensure() : null;
    if (wk) {
      this.local = null;
      this.sent = st;
      wk.postMessage({ type: "init", gen: this.gen, state: st });
    } else {
      this.local = n > 0 ? st : null;
      this.pump();
    }
  }

  /** 点をつかんで動かす（離すまで、その位置に止める）。 */
  fix(i: number, x: number, y: number): void {
    this.fixed[i] = 1;
    this.x[i] = x;
    this.y[i] = y;
    this.heat(0.25, 0.25);
    if (this.local) {
      this.local.fixed[i] = 1; this.local.x[i] = x; this.local.y[i] = y; this.local.vx[i] = 0; this.local.vy[i] = 0;
    } else this.worker?.postMessage({ type: "fix", gen: this.gen, i, x, y });
  }

  release(i: number): void {
    this.fixed[i] = 0;
    this.heat(0.05, 0);
    if (this.local) this.local.fixed[i] = 0;
    else this.worker?.postMessage({ type: "release", gen: this.gen, i });
  }

  /** 配置をまた動かす。target は動かし続ける強さ（ドラッグ中 0.25、離したら 0）。 */
  heat(alpha: number, target = 0): void {
    this.running = true;
    this.alpha = Math.max(this.alpha, alpha);
    if (this.local) {
      this.local.alpha = Math.max(this.local.alpha, alpha);
      this.local.target = target;
      this.local.calm = 0;
      this.pump();
    } else this.worker?.postMessage({ type: "heat", gen: this.gen, alpha, target });
  }

  /** ワーカーがないとき: 画面のスレッドで 1 コマ 8 ms まで。 */
  private pump(): void {
    if (this.timer || !this.local) return;
    const tick = () => {
      this.timer = 0;
      const st = this.local;
      if (!st || !this.running) return;
      const t0 = performance.now();
      let more = true;
      while (more && performance.now() - t0 < 8) more = layoutStep(st);
      this.apply(st.x, st.y, st.alpha, !more);
      if (more) this.timer = requestAnimationFrame(tick);
    };
    this.timer = requestAnimationFrame(tick);
  }

  dispose(): void {
    this.gen++;
    if (this.timer) cancelAnimationFrame(this.timer);
    this.timer = 0;
    this.local = null;
    this.worker?.postMessage({ type: "stop" });
    this.worker?.terminate();
    this.worker = null;
    this.onPos = null;
  }
}
