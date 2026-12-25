// メインのスレッドから分析のワーカーを使う（1 度に 1 つ。「取消」でワーカーを止め、次は作り直す）。
import { workerError } from "../core/parts";
import StatsWorker from "./worker?worker";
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
    c?.reject(workerError("分析の処理", e));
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
