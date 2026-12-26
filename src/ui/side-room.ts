// 画面の右の欄（チュートリアル・リファレンス）の幅。窓は、欄を除いた幅の真ん中に出す（styles.css の [data-guiding] と --guide-w）。
import { useLayoutEffect } from "react";

/** 右の欄の中で押したところ。窓は「外を押した」をクリックのあとに調べるので、押すと画面から消えるボタンも、ここで覚えておく。 */
const pressed = new WeakSet<EventTarget>();
if (typeof document !== "undefined") {
  document.addEventListener("pointerdown", (e) => { if (e.target && (e.target as Element).closest?.("[data-keep-dialog]")) pressed.add(e.target); }, true);
}
/** 右の欄（data-keep-dialog）の中か。ここを押しても・ここで Esc を押しても、窓は閉じない。 */
export const inSidePane = (t: EventTarget | null): boolean => Boolean(t && (pressed.has(t) || (t as Element).closest?.("[data-keep-dialog]")));

const rooms = new Map<string, number>();
function apply(): void {
  const el = document.documentElement;
  const total = [...rooms.values()].reduce((a, b) => a + b, 0);
  if (total) {
    el.dataset.guiding = "";
    el.style.setProperty("--guide-w", `${total}px`);
  } else {
    delete el.dataset.guiding;
    el.style.removeProperty("--guide-w");
  }
}

/** この欄を出している間、右に px の幅を取る。 */
export function useSideRoom(name: string, px: number): void {
  useLayoutEffect(() => {
    rooms.set(name, px);
    apply();
    return () => {
      rooms.delete(name);
      apply();
    };
  }, [name, px]);
}
