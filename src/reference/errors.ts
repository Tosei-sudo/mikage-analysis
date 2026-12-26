// エラーの文 → リファレンスの項目（DOM なし。本文を読む前に「直し方」を出すかを決めるので、本文とは別のファイル）。

/** エラーの文 → 項目の id（[1] に語があれば、その語の項目を先に）。 */
export const ERRORS: [RegExp, string][] = [
  [/no such function: (\S+)/, "err_function"],
  [/wrong number of arguments to function (\w+)/, "err_args"],
  [/該当する表なし: ([^\s（]+)/, "err_table"],
  [/該当する列なし: (\S+)/, "err_column"],
  [/ambiguous column name/, "err_ambiguous"],
  [/misuse of (?:aggregate|window|aliased)/, "err_aggregate"],
  [/HAVING clause on a non-aggregate|GROUP BY clause is required before HAVING/, "err_having"],
  [/do not have the same number of result columns/, "err_union"],
  [/(?:ORDER|GROUP) BY term out of range/, "err_order"],
  [/row value misused|sub-select returns/, "err_subselect"],
  [/incomplete input/, "err_incomplete"],
  [/unrecognized token/, "err_token"],
  [/malformed JSON/, "err_json"],
  [/near "([^"]+)": syntax error/, "err_syntax"],
  [/値が未入力/, "err_value"],
  [/一度に実行可能な文は 1 つ/, "err_one"],
  [/読み取り（SELECT）以外|結果を返す SELECT 文/, "err_readonly"],
  [/件数が上限/, "err_limit"],
  [/AOI (?:が見つからない|の形を読めず|に形なし)/, "in_aoi"],
];

/** 直し方の項目があるか。 */
export const hasFix = (message: string): boolean => ERRORS.some(([re]) => re.test(message));
