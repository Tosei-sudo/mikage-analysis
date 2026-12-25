// メインのスレッドから上限シミュレーションの計算を流す（部品のパネルごとにワーカーを 1 つ。同じパネルの次の計算はワーカーごと
// 止め、次は作り直す）。ワーカーのない所（単体テスト）では、その場で計算する。src/orbit/run.ts と同じ作り。
import { workerError } from "../core/parts";
import LimitWorker from "./limit-worker?worker";
import { type LimitAnswer, type LimitJob, limitJob } from "./limit-job";
import type { LimitReply } from "./limit-worker";
import { Stopped } from "../request/read";

interface Running {
  worker: Worker;
  id: number;
  reject: (e: Error) => void;
}
const running = new Map<string, Running>();
let next = 1;

/** owner（パネル）の計算を 1 つ流す（前のものが動いていれば止める: Stopped）。 */
export function runLimitJob(owner: string, job: LimitJob): Promise<LimitAnswer> {
  stopLimitJob(owner);
  if (typeof Worker === "undefined") return Promise.resolve(limitJob(job));
  const worker = new LimitWorker();
  const id = next++;
  return new Promise<LimitAnswer>((resolve, reject) => {
    running.set(owner, { worker, id, reject });
    const end = () => {
      if (running.get(owner)?.id === id) running.delete(owner);
      worker.terminate();
    };
    worker.onmessage = (e: MessageEvent<LimitReply>) => {
      const a = e.data;
      if (a.id !== id) return;
      end();
      if (a.kind === "done") resolve(a.value);
      else reject(new Error(a.error));
    };
    worker.onerror = (e) => {
      end();
      reject(workerError("試算", e));
    };
    worker.postMessage({ ...job, id });
  });
}

/** owner の計算を止める（動いていなければ何もしない）。 */
export function stopLimitJob(owner: string): void {
  const r = running.get(owner);
  if (!r) return;
  running.delete(owner);
  r.worker.terminate();
  r.reject(new Stopped());
}
