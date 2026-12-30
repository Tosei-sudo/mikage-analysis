// 記事 1 件ごとの機密区分。下限（載せた写真の区分）を守るのは MIKAGE。設定ファイルに classification がないか、表に列がなければ何も出ない。
import { computed } from "@preact/signals-react";
import { type Marking, current, highest, levelNamed, levelOfValue, levelOfValues, markingValue } from "../core/classification";
import * as st from "./state";

export const TABLE = "TBL_KNOWLEDGE";
/** 記事に 1 件ごとの区分があるか。 */
export const leveled = computed(() => Boolean(current.value.levels.length && st.home.value?.levels));
/** 記事の区分（付いていなければ表の区分）。 */
export const levelOf = (a: { level: string }): Marking | null => (leveled.value ? levelOfValue(TABLE, a.level) : null);
export const levelOfAll = (list: Iterable<{ level: string }>): Marking | null => (leveled.value ? levelOfValues(TABLE, new Set([...list].map((a) => a.level))) : null);
/** いちばん高い区分を、窓口に渡す形で（写真の下限）。 */
export function floorOf(levels: string[]): string {
  const top = highest(levels.map((x) => levelNamed(current.value, x)));
  return top ? markingValue(top) : "";
}
