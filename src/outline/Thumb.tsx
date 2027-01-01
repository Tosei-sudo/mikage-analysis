// 小さな絵と、その上の外形（下の帯・前回の外形）。絵は大きな絵と同じものを使う。
import { Spinner } from "@/components/ui/spinner";
import * as m from "./model";
import type { Pt } from "./model";
import { pics } from "./pictures";

/** 真ん中に外形（なければ記録の場所）を置いて、そのまわりを見せる。 */
export function Thumb({ id, points, wide }: { id: string; points: Pt[]; wide: number }) {
  const pic = pics.value.get(id);
  if (!pic) return <span className="grid size-full place-items-center bg-muted"><Spinner className="size-4 text-muted-foreground" /></span>;
  const corners = points.length === 3 ? m.cornersOf(points) : [];
  const [rear, front] = points;
  const [x, y] = rear && front ? [(rear[0] + front[0]) / 2, (rear[1] + front[1]) / 2] : [pic.seen.x, pic.seen.y];
  return (
    <svg viewBox={`${x - wide / 2} ${-y - wide / 2} ${wide} ${wide}`} preserveAspectRatio="xMidYMid slice" className="size-full bg-muted" aria-hidden="true">
      <image href={pic.url} x={pic.seen.x - pic.seen.w / 2} y={-pic.seen.y - pic.seen.h / 2} width={pic.seen.w} height={pic.seen.h} preserveAspectRatio="none" />
      {corners.length ? <polygon points={corners.map(([e, n]) => `${e.toFixed(2)},${(-n).toFixed(2)}`).join(" ")} fill="none" stroke="#00e5ff" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
    </svg>
  );
}
