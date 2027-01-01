// 「外形の入力」の大きな絵: 切り出しの上に、置いた点・前後を結ぶ線・外形の四角を重ねる。クリックで点、ホイールで拡大・縮小、ドラッグで移動。
import { useEffect, useRef, type PointerEvent, type ReactNode } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import * as m from "./model";
import type { Box, Entry, Look, Pt } from "./model";
import { pics } from "./pictures";
import * as st from "./state";

/** これより動いたら、クリックではなくドラッグ（画素）。 */
const MOVED = 4;
/** 点がこれより近ければ、押し間違い（画素）。 */
const NEAR = 4;
const YELLOW = "#ffd400";
const CYAN = "#00e5ff";
const line = (points: Pt[]): string => points.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ");

/** 置いた点の印（番号と名前。名前は、ほかの点から離れる側に）。 */
function Dot({ at, i, from }: { at: Pt; i: number; from: Pt | null }) {
  const left = from ? at[0] < from[0] : false;
  return (
    <g>
      <circle cx={at[0]} cy={at[1]} r={9} fill={YELLOW} stroke="#1d2433" strokeWidth={2} />
      <text x={at[0]} y={at[1]} dy="0.36em" textAnchor="middle" fontSize={11} fontWeight={700} fill="#1d2433">{i + 1}</text>
      <text x={at[0] + (left ? -15 : 15)} y={at[1]} dy="0.36em" textAnchor={left ? "end" : "start"} fontSize={14} fontWeight={700} fill="#fff" stroke="#1d2433" strokeWidth={3.5} paintOrder="stroke">{m.NAMES[i]}</text>
    </g>
  );
}
/** 外形の四角（ghost: 前回の外形・直す前の外形は破線）。 */
function Outline({ points, px, ghost }: { points: Pt[]; px: (p: Pt) => Pt; ghost?: boolean }) {
  if (points.length < 3) return null;
  const at = line(m.cornersOf(points).map(px));
  return (
    <g className={ghost ? "outlineGhost" : "outlineShape"} fill="none">
      <polygon points={at} stroke="#000" strokeOpacity={0.45} strokeWidth={ghost ? 3 : 5} strokeDasharray={ghost ? "8 6" : undefined} />
      <polygon points={at} fill={ghost ? "none" : CYAN} fillOpacity={0.14} stroke={CYAN} strokeWidth={ghost ? 1.5 : 2.5} strokeDasharray={ghost ? "8 6" : undefined} />
    </g>
  );
}
function Marks({ e, v, b }: { e: Entry; v: Look; b: Box }) {
  const px = (p: Pt): Pt => m.pixelAt(v, b, p);
  const cursor = st.cursor.value;
  const before = st.before.value;
  const live = cursor && e.points.length ? [...e.points, cursor] : e.points;
  const [rear, front] = live;
  const ghost = before ? m.fromBefore(e.r, before) : e.state !== "todo" ? e.shape : null;
  const middle = px([0, 0]);
  return (
    <svg className="pointer-events-none absolute inset-0 size-full" aria-hidden="true">
      {ghost && live.length < 3 ? <Outline points={ghost} px={px} ghost /> : null}
      {live.length > 2 ? <Outline points={live} px={px} /> : null}
      {/* 記録の場所（どれを囲むか） */}
      {e.points.length && !m.isHeld(e) ? null : (
        <g className="outlineHere" stroke="#fff" strokeWidth={2} fill="none">
          <circle cx={middle[0]} cy={middle[1]} r={13} stroke="#000" strokeOpacity={0.5} strokeWidth={4} />
          <circle cx={middle[0]} cy={middle[1]} r={13} />
          <circle cx={middle[0]} cy={middle[1]} r={1.5} fill="#fff" />
        </g>
      )}
      {rear && front ? <line {...{ x1: px(rear)[0], y1: px(rear)[1], x2: px(front)[0], y2: px(front)[1] }} stroke={YELLOW} strokeWidth={2} /> : null}
      {e.points.map((p, i) => <Dot key={i} at={px(p)} i={i} from={i < 2 ? (e.points[1 - i] ? px(e.points[1 - i]) : null) : px(e.points[0])} />)}
    </svg>
  );
}

function Prompt({ e }: { e: Entry }) {
  const slip = st.slip.value;
  const i = Math.min(e.points.length, 2);
  const held = m.isHeld(e);
  const note = i < 2 ? "" : e.state === "todo" ? "クリックすると保存して次へ" : "記録済み。クリックすると直して次へ";
  return (
    <div role="status" className={cn("outlinePrompt pointer-events-none absolute top-3 left-1/2 flex max-w-[92%] -translate-x-1/2 items-baseline gap-3 rounded-lg bg-[#1d2433]/90 px-4 py-2 whitespace-nowrap text-white shadow-md", (slip || held) && "bg-[#8a4b00]/95")}>
      {slip ? <b className="text-sm">{slip}</b> : held ? <><b className="text-base">元の点が外形の外</b><span className="text-xs text-white/90">Enter で記録、Esc で囲み直し</span></> : <><b className="text-base">{m.NAMES[i]}をクリック</b>{note ? <span className="text-xs text-white/80">{note}</span> : null}</>}
    </div>
  );
}

export function Stage({ empty }: { empty: ReactNode }) {
  const at = useRef<HTMLDivElement>(null);
  const held = useRef<{ x: number; y: number; look: Look; moved: boolean } | null>(null);
  const e = st.now.value;
  const v = st.look.value;
  const b = st.box.value;
  const pic = e ? pics.value.get(`${e.n}`) : undefined;

  useEffect(() => {
    const el = at.current!;
    const size = () => { const [w, h] = [el.clientWidth, el.clientHeight]; if (w && h) st.box.value = { w, h }; };
    const ro = new ResizeObserver(size);
    ro.observe(el);
    size();
    // （React の onWheel は、ページのスクロール・拡大を止められない）
    const wheel = (x: WheelEvent) => {
      x.preventDefault();
      const look = st.look.peek();
      if (!look) return;
      const r = el.getBoundingClientRect();
      const turn = x.deltaMode ? x.deltaY * 30 : x.deltaY;
      st.lookAt(m.zoomed(look, st.box.peek(), x.clientX - r.left, x.clientY - r.top, Math.exp(Math.max(-240, Math.min(240, turn)) * 0.0018)));
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => { ro.disconnect(); el.removeEventListener("wheel", wheel); };
  }, []);

  const place = (x: PointerEvent): Pt => { const r = at.current!.getBoundingClientRect(); return [x.clientX - r.left, x.clientY - r.top]; };
  const per = v ? m.spanOf(v, b) / (b.w || 1) : 1;
  return (
    <div ref={at} role="application" aria-label="画像" data-record={e?.r.id} data-ready={Boolean(pic)} className={cn("outlineStage relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden bg-[#11151d] select-none", e && "cursor-crosshair")}
      onPointerDown={(x) => {
        if (x.button || !v || !pic) return;
        x.currentTarget.setPointerCapture(x.pointerId);
        const [px, py] = place(x);
        held.current = { x: px, y: py, look: v, moved: false };
      }}
      onPointerMove={(x) => {
        const [px, py] = place(x);
        const h = held.current;
        if (h && (h.moved || Math.hypot(px - h.x, py - h.y) > MOVED)) {
          h.moved = true;
          st.lookAt(m.dragged(h.look, b, px - h.x, py - h.y));
        } else if (v) st.cursor.value = m.placeAt(v, b, px, py);
      }}
      onPointerUp={(x) => {
        const h = held.current;
        held.current = null;
        if (h && !h.moved && v) { const [px, py] = place(x); st.press(m.placeAt(v, b, px, py), NEAR * per); }
      }}
      onPointerCancel={() => { held.current = null; }}
      onPointerLeave={() => { st.cursor.value = null; }}
      onContextMenu={(x) => x.preventDefault()}>
      {e && v && b.w ? (
        <>
          {pic ? (
            <img key={pic.url} src={pic.url} alt="" decoding="sync" draggable={false} className="absolute max-w-none" style={{
              left: b.w / 2 + (pic.seen.x - pic.seen.w / 2 - v.x) / per, top: b.h / 2 - (pic.seen.y + pic.seen.h / 2 - v.y) / per, width: pic.seen.w / per, height: pic.seen.h / per,
            }} />
          ) : <span className="absolute inset-0 grid place-items-center text-white/70"><Spinner className="size-6" /></span>}
          <Marks e={e} v={v} b={b} />
          <Prompt e={e} />
        </>
      ) : <div className="absolute inset-0 grid place-items-center overflow-auto bg-page p-4">{empty}</div>}
    </div>
  );
}
