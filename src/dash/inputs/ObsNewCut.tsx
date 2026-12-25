// 「観測記録の作成」の切り出し（部品「対象物の流れ」の chip と、その上の印。中心が切り出しの場所）。
import { useEffect, useMemo } from "react";
import { Spinner } from "@/components/ui/spinner";
import { limit, sentCap } from "../../core/limit";
import { mikage } from "../../core/mikage";
import type { ObsState } from "../obs";
import { type Place, outlineOf } from "../recording";
import { type ViewQuery, loadViewState, viewBlob, viewState } from "../views";
import { type Chip, FlowMark, useChips } from "../views/ObsFlow";
import { chipKey } from "../views/obs-flow";

const CHIP_PX = 88;
const blob = (path: string, q?: ViewQuery) => viewBlob("obs_flow", path, { ...q, cap: sentCap(limit.peek()) });
/** 切り出しの画素（画面の細かさに合わせる）。 */
export const cutPx = (): number => Math.round(CHIP_PX * Math.min(2, window.devicePixelRatio || 1));

/** 切り出しを頼む（先に頼むものから。MIKAGE が画像を読めなければ、なし: null）。 */
export function useCuts(queries: ViewQuery[], image: string): ((q: ViewQuery) => Chip | undefined) | null {
  useEffect(() => { if (mikage.views) void loadViewState(); }, []);
  const can = mikage.views && Boolean(viewState.value?.parts.obs_flow?.chips);
  // （useChips は後ろから頼む）
  const chips = useChips(blob, [...queries].reverse().map((q) => ({ key: chipKey(q), q })), can, image);
  return can ? (q) => chips.get(chipKey(q)) : null;
}

/** at: 場所と大きさ、ring: AI の外形（あれば、線と矢印の代わりに）。 */
export function Cut({ chip, at, span, word, state = "在", color, ring = null }: {
  chip: Chip | undefined; at: { lon: number; lat: number; length: number | null; width: number | null; heading: number | null }; span: number; word: string;
  state?: ObsState; color: string; ring?: Place[] | null;
}) {
  const mark = useMemo(() => {
    const per = CHIP_PX / span;
    const o = outlineOf(at);
    const px = (q: Place): [number, number] => [CHIP_PX / 2 + q[0] * per, CHIP_PX / 2 - q[1] * per];
    return { cx: CHIP_PX / 2, cy: CHIP_PX / 2, front: o ? px(o.front) : null, rear: o ? px(o.rear) : null, width: null };
  }, [at, span]);
  const outline = useMemo(() => {
    if (!ring || ring.length < 4) return "";
    const per = CHIP_PX / span;
    const k = 111_320 * Math.cos((at.lat * Math.PI) / 180);
    return ring.map(([x, y]) => `${(CHIP_PX / 2 + (x - at.lon) * k * per).toFixed(1)},${(CHIP_PX / 2 - (y - at.lat) * 111_000 * per).toFixed(1)}`).join(" ");
  }, [ring, at, span]);
  return (
    <figure className="obsNewCut m-0 shrink-0" title={chip?.why || word}>
      <div className="relative overflow-hidden rounded border bg-muted" style={{ width: CHIP_PX, height: CHIP_PX }}>
        {chip?.url ? <img src={chip.url} alt="" draggable={false} className="absolute inset-0 max-w-none" style={{ width: CHIP_PX, height: CHIP_PX }} />
          : <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-[10px] leading-tight text-muted-foreground">{chip?.why ? <span className="line-clamp-4">{chip.why}</span> : <Spinner />}</span>}
        {chip?.url && outline ? (
          <svg className="pointer-events-none absolute inset-0" width={CHIP_PX} height={CHIP_PX} aria-hidden="true">
            <polygon points={outline} fill="none" stroke="#000" strokeOpacity={0.55} strokeWidth={3.5} />
            <polygon points={outline} fill="none" stroke={color} strokeWidth={1.8} />
          </svg>
        ) : chip?.url ? <FlowMark m={mark} size={CHIP_PX} state={state} color={color} /> : null}
      </div>
      <figcaption className="text-center text-[10px] leading-4 text-muted-foreground">{word}</figcaption>
    </figure>
  );
}
