// 実行した問い（SQL・SPARQL）の履歴の中身: まとめ方・上限・検索（画面なし）。結果の行は入れない。
export interface HistoryItem {
  lang: "sql" | "sparql";
  text: string;
  /** :名前 の値（SQL）。 */
  values: Record<string, string>;
  /** 問いに出る表の読み込み条件（表の名前 → Esri の WHERE）。 */
  conditions: Record<string, string>;
  /** 最後に実行した時刻（ms）。 */
  at: number;
  seconds: number;
  /** 結果の行数（失敗は null）。 */
  rows: number | null;
  /** 失敗の理由（成功は ""）。 */
  error: string;
  /** 実行した回数。 */
  times: number;
  pinned: boolean;
}

/** 固定していないものの上限。 */
export const MAX_ITEMS = 300;

const sorted = (r: Record<string, string>) => Object.entries(r).filter(([, v]) => v !== "").sort(([a], [b]) => (a < b ? -1 : 1));
/** 同じ問いか（文・値・読み込み条件が同じもの）。 */
export const keyOf = (x: Pick<HistoryItem, "lang" | "text" | "values" | "conditions">): string =>
  JSON.stringify([x.lang, x.text.trim(), sorted(x.values), sorted(x.conditions)]);

/** 題（始めのコメントの 1 行。なければ ""）。 */
export function titleOf(text: string): string {
  const m = /^\s*(?:--|#)\s*(.+)$/m.exec(text);
  return m && !text.slice(0, m.index).trim() ? m[1].trim().slice(0, 80) : "";
}
