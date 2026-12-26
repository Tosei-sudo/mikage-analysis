// 押す所の赤い枠（番号つき）と、実演の指。画面の上に重ねるだけで、押すのをじゃましない。
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { MousePointer2Icon } from "lucide-react";
import { cn } from "@/lib/utils";
import { currentView } from "@/ui/views";
import { hand, now, spot } from "./run";

interface Rect { x: number; y: number; w: number; h: number }

/** el の見えている四角（スクロールする欄の外に出た分を除く。見えていなければ null）。 */
function seen(el: Element): Rect | null {
  if (!el.isConnected) return null;
  const b = el.getBoundingClientRect();
  let [x0, y0, x1, y1] = [b.left, b.top, b.right, b.bottom];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p);
    if (!/auto|scroll|hidden/.test(o.overflowX + o.overflowY)) continue;
    const r = p.getBoundingClientRect();
    [x0, y0, x1, y1] = [Math.max(x0, r.left), Math.max(y0, r.top), Math.min(x1, r.right), Math.min(y1, r.bottom)];
  }
  return x1 - x0 < 3 || y1 - y0 < 3 ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** 枠と中身の間（px）。細いつまみは、見つけやすい大きさに広げる。 */
const PAD = 4;
const LEAST = 22;

export function Spot() {
  const s = spot.value;
  const h = hand.value;
  const [at, setAt] = useState<Rect | null>(null);
  const el = s?.el ?? null;
  // 見える所まで動かす（窓の下の「反映」など）。押す所が変わったときだけ（読んでいる人のスクロールと争わない）
  useEffect(() => {
    if (!el) return;
    el.scrollIntoView({ block: el.getBoundingClientRect().height > innerHeight / 2 ? "nearest" : "center", inline: "nearest", behavior: "auto" });
  }, [el]);
  useEffect(() => {
    if (!el) return setAt(null);
    let raf = 0;
    let was = "";
    const follow = () => {
      const r = seen(el);
      const key = JSON.stringify(r);
      if (key !== was) {
        was = key;
        setAt(r);
      }
      raf = requestAnimationFrame(follow);
    };
    follow();
    return () => cancelAnimationFrame(raf);
  }, [el]);
  if (currentView.value !== "dashboard") return null;
  const step = now.value?.course.steps[now.value.at];
  const [w, hgt] = at ? [Math.max(LEAST, at.w + PAD * 2), Math.max(LEAST, at.h + PAD * 2)] : [0, 0];
  return createPortal(
    <>
      {at && s ? (
        <div id="guideSpot" aria-hidden className="pointer-events-none fixed z-[70] rounded-lg border-3 border-rose-600 shadow-[0_0_0_4px_rgb(225_29_72/0.18)]"
          style={{ left: at.x + at.w / 2 - w / 2, top: at.y + at.h / 2 - hgt / 2, width: w, height: hgt }}>
          {step && step.todo.length > 1 ? (
            <span className="absolute -top-3 -left-3 grid size-6 place-items-center rounded-full bg-rose-600 text-xs font-bold text-white shadow">{s.n}</span>
          ) : null}
        </div>
      ) : null}
      {h ? (
        <div aria-hidden className="guideHand pointer-events-none fixed z-[80] transition-[left,top] duration-500 ease-out" style={{ left: h.x, top: h.y }}>
          {h.down ? <span className="absolute -top-4 -left-4 size-8 animate-ping rounded-full bg-rose-600/50" /> : null}
          <MousePointer2Icon className={cn("size-6 fill-white text-rose-700 drop-shadow transition-transform", h.down && "scale-85")} />
        </div>
      ) : null}
    </>,
    document.body,
  );
}
