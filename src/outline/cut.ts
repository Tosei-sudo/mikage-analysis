// 切り出しの画素（画面の細かさに合わせる。MIKAGE が 1 回に切り出すのは 2048 画素まで）。
import type { Box } from "./model";

const MOST = 2048;
export function cutPx(b: Box): [number, number] {
  const fine = Math.min(window.devicePixelRatio || 1, MOST / Math.max(b.w, b.h, 1));
  return [Math.max(32, Math.round(b.w * fine)), Math.max(32, Math.round(b.h * fine))];
}
