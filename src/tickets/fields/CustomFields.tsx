// プロジェクトごとの項目（設定 FIELD）の入力の並びと、隠す欄・必ず入れる欄。
export function CustomFields(_: {
  project: string; kind: string; state: string; values: Record<string, unknown>;
  /** 変えた項目だけの {ID: 値}。 */
  onChange: (set: Record<string, unknown>) => void; disabled?: boolean;
}) {
  return null;
}
/** 隠す欄か（設定の hidden）。 */
export const isHidden = (_project: string, _field: string): boolean => false;
/** 必ず入れる欄（設定の required。state が "*" なら作るとき）。 */
export const requiredFor = (_project: string, _state: string): string[] => [];
