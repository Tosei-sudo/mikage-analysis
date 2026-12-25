// メインのスレッドから撮像の機会の計算を流す（部品のパネルごとにワーカーを 1 つ。同じパネルの次の計算・「取消」は
// ワーカーごと止め、次は作り直す）。ワーカーのない所（単体テスト）では、その場で計算する。
import { workerError } from "../core/parts";
import PlanWorker from "./plan-worker?worker";
import { type PlanJob, type PlanResult, planJob } from "./plan-job";
import type { PlanAnswer } from "./plan-worker";

export class PlanCancelled extends Error {
  constructor() {
    super("取消");
  }
}

interface Running {
  worker: Worker;
  id: number;
  reject: (e: Error) => void;
}
const running = new Map<string, Running>();
let next = 1;

/** owner（パネル）の計算を 1 つ流す（前のものが動いていれば止める）。progress は 0〜1。 */
export function runPlan(owner: string, job: PlanJob, progress: (f: number) => void = () => {}): Promise<PlanResult> {
  stopPlan(owner);
  if (typeof Worker === "undefined") return Promise.resolve(planJob(job, progress));
  const worker = new PlanWorker();
  const id = next++;
  return new Promise<PlanResult>((resolve, reject) => {
    running.set(owner, { worker, id, reject });
    const end = () => {
      if (running.get(owner)?.id === id) running.delete(owner);
      worker.terminate();
    };
    worker.onmessage = (e: MessageEvent<PlanAnswer>) => {
      const a = e.data;
      if (a.id !== id) return;
      if (a.kind === "progress") return progress(a.value);
      end();
      if (a.kind === "done") resolve(a.value);
      else reject(new Error(a.error));
    };
    worker.onerror = (e) => {
      end();
      reject(workerError("撮像の機会の計算", e));
    };
    worker.postMessage({ ...job, id });
  });
}

/** owner の計算を止める（動いていなければ何もしない）。 */
export function stopPlan(owner: string): void {
  const r = running.get(owner);
  if (!r) return;
  running.delete(owner);
  r.worker.terminate();
  r.reject(new PlanCancelled());
}

export const planRunning = (owner: string): boolean => running.has(owner);
