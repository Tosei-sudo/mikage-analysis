// メインのスレッドから分析のワーカーを使う（1 度に 1 つ。「取消」でワーカーを止め、次は作り直す）。
import StatsWorker from "./worker?worker&inline";
import type { Answer, Job } from "./worker";

export class Cancelled extends Error {
  constructor() {
    super("取消");
  }
}

let worker: Worker | null = null;
let next = 1;
let current: { id: number; resolve: (v: unknown) => void; reject: (e: Error) => void; progress: (f: number) => void } | null = null;

function ensure(): Worker {
  if (worker) return worker;
  const w = new StatsWorker();
  w.onmessage = (e: MessageEvent<Answer>) => {
    const a = e.data;
    if (!current || a.id !== current.id) return;
    if (a.kind === "progress") return current.progress(a.value);
    const c = current;
    current = null;
    if (a.kind === "done") c.resolve(a.value);
    else c.reject(new Error(a.error));
  };
  w.onerror = (e) => {
    const c = current;
    current = null;
    worker?.terminate();
    worker = null;
    c?.reject(new Error(`分析のワーカーが止まった: ${e.message || "原因不明（メモリが足りないかもしれない）"}`));
  };
  worker = w;
  return w;
}

/** 分析を 1 つ流す（前のものが動いていれば止める）。 */
export function runJob<T>(job: Job, progress: (f: number) => void = () => {}): Promise<T> {
  stopJob();
  const w = ensure();
  const id = next++;
  return new Promise<T>((resolve, reject) => {
    current = { id, resolve: resolve as (v: unknown) => void, reject, progress };
    w.postMessage({ ...job, id });
  });
}

/** 取消（ワーカーごと止める）。 */
export function stopJob(): void {
  if (!current) return;
  const c = current;
  current = null;
  worker?.terminate();
  worker = null;
  c.reject(new Cancelled());
}

export const busy = () => current !== null;
