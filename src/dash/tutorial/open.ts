// チュートリアルの窓と案内を出しているか（DashView.tsx が読む。中身ははじめて開くときに読む）。
import { signal } from "@preact/signals-react";

/** コースを選ぶ窓。 */
export const coursesOpen = signal(false);
/** 案内中（右の欄を出している）。 */
export const guiding = signal(false);
