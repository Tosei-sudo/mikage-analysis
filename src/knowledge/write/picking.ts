// 写真を足す入口（ツールバー・写真の並びの枠から）: ファイルを選ぶ窓と、観測記録から選ぶ窓。開くのは WriteView。
import { signal } from "@preact/signals-react";

type Add = (ids: string[]) => void;
/** 観測記録から選ぶ窓（選んだ写真の ID を渡す先）。null は閉じている。 */
export const recordsFor = signal<Add | null>(null);
export const picking = {
  /** ファイルを選ぶ（WriteView が中身を入れる）。 */
  file: (_add: Add): void => {},
  records: (add: Add): void => { recordsFor.value = add; },
};
