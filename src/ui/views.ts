// 画面の切り替え（main.ts が入れる。部品から main.ts を読まないため）。
export type View = "graph" | "sql" | "map" | "feed";
export const views = {
  show: (_v: View): void => {},
  current: "graph" as View,
};
