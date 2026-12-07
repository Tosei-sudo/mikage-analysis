// ネットワーク図の配置（力学モデル）を、画面とは別のスレッドで計算する。
// 計算は graph.js の tick() と同じ（線のばね・Barnes-Hut の反発・中心への引き）。型付き配列と、毎回作り直す配列の四分木で速くした。
import { layoutStep, type LayoutState } from "./layout-core";

type In =
  | { type: "init"; gen: number; state: LayoutState }
  | { type: "fix"; gen: number; i: number; x: number; y: number }
  | { type: "release"; gen: number; i: number }
  | { type: "heat"; gen: number; alpha: number; target: number }
  | { type: "stop" }
  | { type: "slow"; times: number };

let st: LayoutState | null = null;
let gen = 0;
/** 測るときだけ: CPU を何倍遅くしたように動かすか（1 回の計算のあと、その分待つ）。 */
let slow = 1;
let timer: ReturnType<typeof setTimeout> | null = null;

const ctx = self as unknown as { postMessage(m: unknown, t?: Transferable[]): void; onmessage: ((e: MessageEvent<In>) => void) | null };

function send(done: boolean): void {
  if (!st) return;
  const x = st.x.slice(), y = st.y.slice();
  ctx.postMessage({ type: "pos", gen, x, y, alpha: st.alpha, done, ticks: st.ticks }, [x.buffer, y.buffer]);
}

/** 1 回に 12 ms まで計算して位置を送り、次に回す（メッセージを受け取れるように）。 */
function run(): void {
  timer = null;
  if (!st) return;
  const t0 = performance.now();
  let done = false;
  while (performance.now() - t0 < 12 * slow) {
    const t = performance.now();
    done = !layoutStep(st);
    if (slow > 1) { const until = performance.now() + (performance.now() - t) * (slow - 1); while (performance.now() < until) { /* 遅い CPU のまね */ } }
    if (done) break;
  }
  send(done);
  if (!done) timer = setTimeout(run, 0);
}
const kick = () => { if (!timer) timer = setTimeout(run, 0); };

ctx.onmessage = (e) => {
  const m = e.data;
  if (m.type === "stop") { st = null; return; }
  if (m.type === "slow") { slow = Math.max(1, m.times); return; }
  if (m.type === "init") { st = m.state; gen = m.gen; kick(); return; }
  if (!st || m.gen !== gen) return;
  if (m.type === "fix") { st.fixed[m.i] = 1; st.x[m.i] = m.x; st.y[m.i] = m.y; st.vx[m.i] = 0; st.vy[m.i] = 0; }
  else if (m.type === "release") st.fixed[m.i] = 0;
  else if (m.type === "heat") { st.alpha = Math.max(st.alpha, m.alpha); st.target = m.target; st.calm = 0; }
  kick();
};
