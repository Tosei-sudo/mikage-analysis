// 画面の切り替え（main.ts が動きを入れる。部品から main.ts を読まないため）。
import { signal } from "@preact/signals-react";

export type View = "graph" | "sql" | "map" | "feed" | "dashboard" | "etl" | "logs";
/** いま出している画面（App が読む）。 */
export const currentView = signal<View>("graph");
export const views = {
  /** 画面を切り替える。 */
  show: (_v: View): void => {},
  /** 切り替えた画面を出し終えたとき（大きさの測り直しなど）。 */
  shown: (_v: View): void => {},
  get current(): View { return currentView.peek(); },
};
