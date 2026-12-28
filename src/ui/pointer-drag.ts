// つかんで運ぶ（ドラッグ）の、動き・離した・取り消しを受けるところ。押した要素ではなく画面全体（window）で受ける:
// 運んでいる間に描き直しでその要素が消える・並び替わると setPointerCapture が外れ、動きも離したことも要素に届かない。
// 届かないと「つかんだまま」が残り、ボタンを離したあとのマウスに付いて動き、次に押した所へ置いてしまう。
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

export interface DragSteps {
  move: (e: PointerEvent) => void;
  up: (e: PointerEvent) => void;
  /** 取り消し（タッチの中断・離したことがページに届かなかったとき）。 */
  cancel: () => void;
}

/** onPointerDown で呼ぶ関数を返す。そのポインターを離すまで、今の描画の move・up・cancel を呼ぶ。 */
export function usePointerDrag(steps: DragSteps): (e: ReactPointerEvent) => void {
  const now = useRef(steps);
  now.current = steps;
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  return (e) => {
    stop.current?.();
    const id = e.pointerId;
    const end = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      stop.current = null;
    };
    const cancel = (v: PointerEvent) => {
      if (v.pointerId !== id) return;
      end();
      now.current.cancel();
    };
    const move = (v: PointerEvent) => {
      if (v.pointerId !== id) return;
      if (v.buttons) now.current.move(v);
      else cancel(v);
    };
    const up = (v: PointerEvent) => {
      if (v.pointerId !== id) return;
      end();
      now.current.up(v);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    stop.current = end;
  };
}
