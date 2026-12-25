// ダッシュボードの窓（ダイアログ）を開いているか。窓の中身ははじめて開くときに読む（DashView.tsx の later）ので、開く側はこれだけを読む。
import { signal } from "@preact/signals-react";

/** 言葉で作る。 */
export const wordsOpen = signal(false);
/** 指標。 */
export const metricsOpen = signal(false);
/** 知らせ（しきい値）。 */
export const alertsOpen = signal(false);
/** どう見せたい？ */
export const proposeOpen = signal(false);
/** 観測報告の作成。 */
export const reportOpen = signal(false);
/** カレンダーを追加。 */
export const calendarAddOpen = signal(false);
/** MIKAGE の重ねるレイヤーを追加。 */
export const overlayAddOpen = signal(false);
