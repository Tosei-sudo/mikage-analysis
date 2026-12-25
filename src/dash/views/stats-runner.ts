// ダッシュボードのパネルごとの分析のワーカー（地図の画面の src/stats/run.ts は 1 つを使い回すので、パネルどうしで止め合わないように
// パネルごとに持つ）。1 つのパネルでは 1 度に 1 つ: 新しい計算・取消・パネルを閉じたときはワーカーごと止める。
import { workerError } from "../../core/parts";
import StatsWorker from "../../stats/worker?worker";
import type { Answer, Job } from "../../stats/worker";
import { Cancelled } from "../../stats/run";

export { Cancelled };

export class StatsRunner {
  private worker: Worker | null = null;
  private next = 1;
  private current: { id: number; resolve: (v: unknown) => void; reject: (e: Error) => void; progress: (f: number) => void } | null = null;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new StatsWorker();
    w.onmessage = (e: MessageEvent<Answer>) => {
      const a = e.data;
      const c = this.current;
      if (!c || a.id !== c.id) return;
      if (a.kind === "progress") return c.progress(a.value);
      this.current = null;
      if (a.kind === "done") c.resolve(a.value);
      else c.reject(new Error(a.error));
    };
    w.onerror = (e) => {
      const c = this.current;
      this.current = null;
      this.worker?.terminate();
      this.worker = null;
      c?.reject(workerError("分析の処理", e));
    };
    this.worker = w;
    return w;
  }

  /** 1 つ流す（前のものが動いていれば止める）。 */
  run<T>(job: Job, progress: (f: number) => void = () => {}): Promise<T> {
    this.stop();
    const w = this.ensure();
    const id = this.next++;
    return new Promise<T>((resolve, reject) => {
      this.current = { id, resolve: resolve as (v: unknown) => void, reject, progress };
      w.postMessage({ ...job, id });
    });
  }

  get busy(): boolean {
    return this.current !== null;
  }

  /** 取消（ワーカーごと止める。次は作り直す）。 */
  stop(): void {
    if (!this.current) return;
    const c = this.current;
    this.current = null;
    this.worker?.terminate();
    this.worker = null;
    c.reject(new Cancelled());
  }

  /** パネルを閉じた。 */
  dispose(): void {
    this.stop();
    this.worker?.terminate();
    this.worker = null;
  }
}
