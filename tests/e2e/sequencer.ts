// ブラウザのテストを何組かに分けて同時に回すとき（`npm run e2e -- --shard=1/8`。CI）の分け方。
// Vitest の既定はファイルの数だけをそろえるので、重いファイルが 1 組に集まると、その組だけ長くなる。ここでは、かかる秒数の
// 合計がそろうように、重いファイルから順に、いちばん軽い組へ入れる。組の中の順番は、いつもと同じ（既定の並べ方）。
import { basename } from "node:path";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/**
 * 10 秒より長くかかるファイルの秒数（GitHub Actions で測った目安）。ここにないファイルは REST 秒とみなす。
 * 1 つの組だけ長くなってきたら、CI のログの「✓ tests/e2e/….test.ts (… tests) …ms」を見て直す。
 */
const SECONDS: Record<string, number> = {
  "basemap.test.ts": 106, "map3d.test.ts": 73, "chart-more.test.ts": 37, "dashboard.test.ts": 36, "map-speed.test.ts": 34,
  "templates-book.test.ts": 28, "restart.test.ts": 27, "clock.test.ts": 27, "plan-views.test.ts": 24, "inputs-reselect.test.ts": 22,
  "map-aoi.test.ts": 18, "dash-shared.test.ts": 18, "inputs-plan-files.test.ts": 17, "dash-together.test.ts": 14, "moving.test.ts": 13,
  "advanced.test.ts": 12, "feed.test.ts": 12, "in-aoi.test.ts": 11, "etl.test.ts": 11, "map-labels.test.ts": 11, "dash-review.test.ts": 11,
  "page-clock.test.ts": 12, "daylight.test.ts": 14, "direct-zone.test.ts": 10, "classification.test.ts": 10, "parts.test.ts": 15, "reach.test.ts": 25, "tutorial.test.ts": 55,
  "tickets.test.ts": 14, "tickets-more.test.ts": 12, "tickets-level.test.ts": 8, "flow-parts.test.ts": 25, "knowledge.test.ts": 20, "data-manage.test.ts": 15, "data-check.test.ts": 18, "data-relabel.test.ts": 32, "data-relabel-write.test.ts": 14, "data-deleted.test.ts": 9,
};
const REST = 6;

/** 名前の一覧を count 組に分ける（どの組で呼んでも同じ分け方）。 */
export function split(names: string[], count: number, seconds: Record<string, number> = SECONDS): string[][] {
  const cost = (name: string) => seconds[basename(name)] ?? REST;
  const parts = Array.from({ length: count }, () => ({ names: [] as string[], total: 0 }));
  for (const name of [...names].sort((a, b) => cost(b) - cost(a) || (a < b ? -1 : 1))) {
    const least = parts.reduce((a, b) => (b.total < a.total ? b : a));
    least.names.push(name);
    least.total += cost(name);
  }
  return parts.map((p) => p.names);
}

export default class ByTime extends BaseSequencer {
  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const mine = new Set(split(files.map((f) => f.moduleId), count)[index - 1]);
    return files.filter((f) => mine.has(f.moduleId));
  }
}
