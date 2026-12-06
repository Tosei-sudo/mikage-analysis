// 空間・時空間の分析のワーカー（重い計算で画面が止まらないように。「取消」はワーカーごと止める）。
import { Stopped, TooBig } from "./basic";
import { Win, type Ring } from "./geom";
import { kFunction, type KInput } from "./kfunc";
import { knox, mantel, type KnoxInput, type MantelInput } from "./knox";
import { emerging, hotSpots, type CubeInput } from "./hotspot";
import { coLocation, itemSets, type CoInput, type ItemInput } from "./colocation";

export type Job =
  | { op: "k"; win: Ring[]; input: KInput }
  | { op: "knox"; input: KnoxInput }
  | { op: "mantel"; input: MantelInput }
  | { op: "hotspot"; input: CubeInput; emerging: boolean }
  | { op: "coloc"; input: CoInput }
  | { op: "items"; input: ItemInput };

export type Request = Job & { id: number };
export type Answer =
  | { id: number; kind: "progress"; value: number }
  | { id: number; kind: "done"; value: unknown }
  | { id: number; kind: "error"; error: string; big: boolean };

function run(job: Job, progress: (f: number) => void): unknown {
  switch (job.op) {
    case "k": return kFunction(new Win(job.win), job.input, progress);
    case "knox": return knox(job.input, progress);
    case "mantel": return mantel(job.input, progress);
    case "hotspot": {
      const cube = hotSpots(job.input, progress);
      return { cube, emerging: job.emerging ? emerging(cube) : null };
    }
    case "coloc": return coLocation(job.input, progress);
    case "items": return itemSets(job.input);
  }
}

const post = (a: Answer) => (self as unknown as Worker).postMessage(a);

self.onmessage = (e: MessageEvent<Request>) => {
  const { id } = e.data;
  let last = 0;
  try {
    const value = run(e.data, (f) => {
      const now = Date.now();
      if (now - last < 150 && f < 1) return;
      last = now;
      post({ id, kind: "progress", value: f });
    });
    post({ id, kind: "done", value });
  } catch (err) {
    post({ id, kind: "error", error: err instanceof Error ? err.message : String(err), big: err instanceof TooBig || err instanceof Stopped });
  }
};
