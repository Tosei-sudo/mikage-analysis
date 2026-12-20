// 撮像の機会の計算のワーカー（衛星が多い・期間が長いと数秒かかるので、画面が止まらないように）。
// 障害情報は行のまま受け取り、ここで読み直して衛星に付ける（クラスは Worker の間を渡せない）。
import { type PlanResult, planJob } from "./plan-job";
import type { PlanJob } from "./plan-job";

export type PlanRequest = PlanJob & { id: number };
export type PlanAnswer =
  | { id: number; kind: "progress"; value: number }
  | { id: number; kind: "done"; value: PlanResult }
  | { id: number; kind: "error"; error: string };

self.onmessage = (e: MessageEvent<PlanRequest>) => {
  const { id, ...job } = e.data;
  try {
    let last = 0;
    const value = planJob(job, (f) => {
      // 1% ごとに知らせる（送りすぎない）
      if (f - last >= 0.01 || f >= 1) {
        last = f;
        (self as unknown as Worker).postMessage({ id, kind: "progress", value: f } satisfies PlanAnswer);
      }
    });
    (self as unknown as Worker).postMessage({ id, kind: "done", value } satisfies PlanAnswer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, kind: "error", error: (err as Error).message || String(err) } satisfies PlanAnswer);
  }
};
