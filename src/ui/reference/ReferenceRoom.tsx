// リファレンスの欄の置き場（SQL の画面とダッシュボードの右端）。中身は、はじめて開くときに読む。
import { later } from "../later";
import { referenceOpen } from "./open";

const ReferencePane = later(() => import("./ReferencePane").then((m) => m.ReferencePane), () => referenceOpen.value);

/**
 * on: この画面を出しているか。入れ物はいつも置く: 窓（Dialog）は、開くときに aria-live のない所をすべて読み上げから外すため、
 * 窓を開いたあとに出した欄も読み上げに残るように（aria-live="off" は、変わっても読み上げない印）。
 */
export function ReferenceRoom({ on }: { on: boolean }) {
  return <div aria-live="off" className="refRoom contents">{on && referenceOpen.value ? <ReferencePane /> : null}</div>;
}
