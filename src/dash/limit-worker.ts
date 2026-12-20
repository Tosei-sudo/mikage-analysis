// 上限シミュレーション・撮れそうにない依頼の計算のワーカー（limit-job.ts。画面が止まらないように）。
import { type LimitAnswer, type LimitJob, limitJob } from "./limit-job";

export type LimitRequest = LimitJob & { id: number };
export type LimitReply = { id: number; kind: "done"; value: LimitAnswer } | { id: number; kind: "error"; error: string };

self.onmessage = (e: MessageEvent<LimitRequest>) => {
  const { id, ...job } = e.data;
  try {
    (self as unknown as Worker).postMessage({ id, kind: "done", value: limitJob(job) } satisfies LimitReply);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, kind: "error", error: (err as Error).message || String(err) } satisfies LimitReply);
  }
};
