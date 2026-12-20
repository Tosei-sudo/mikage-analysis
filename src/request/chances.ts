// 残りの撮像機会（MIKAGE の mikage/core/request/chances.py。改修案 4）: 期間内1回の依頼が、計画する日のあとに何回撮れるか。
// 軌道（パス）から数えるところは、軌道での割り当てを移すときに足す。ここは数えた結果（Chances）の読み方と言い方。DOM なし。
import { dayParts, pyRound } from "./py";

/** 先を見る日数（requestStores[].lookAheadDays）の既定と最大。 */
export const LOOK_AHEAD_DAYS = 7;
export const MOST_DAYS = 16;
/** 日のあとの機会がこれ以下（期限が見る日の中）なら、その日が機会。 */
export const SCARCE = 1;
/** 光学の依頼がもっと晴れる後のパスに譲る、その日の雲量（%）。 */
export const YIELD_FROM = 30;
/** 譲るには、後のパスが何段（10 % ずつ）晴れているか。 */
export const YIELD_TENTHS = 3;
/** 譲るのに残っている機会（期限が見る日より後でなければ）。 */
export const YIELD_CHANCES = 2;

/** 計画する日とそのあとの機会。 */
export interface Chances {
  today: number;
  left: number;
  until: string;
  whole: boolean;
  /** いちばん晴れる後のパスの (日, 雲量)。YIELD_TENTHS 段より晴れていなければ null。 */
  clearer: [string, number] | null;
}

export const scarceOf = (c: Chances): boolean => c.whole && c.today > 0 && c.left <= SCARCE;

/** その日が cloud の光学の依頼が、後の晴れるパスに譲るか。 */
export const yields = (c: Chances, cloud: number | null): boolean =>
  c.clearer !== null && cloud !== null && cloud >= YIELD_FROM && (c.left >= YIELD_CHANCES || !c.whole);

const short = (d: string) => {
  const [, m, day] = dayParts(d);
  return `${m}/${day}`;
};

/** 「残りの撮像機会 1 回（11/14 まで）」。 */
export const scarceText = (c: Chances): string => `残りの撮像機会 ${c.left} 回（${short(c.until)} まで）`;

/** 「11/14 のほうが晴れる見込み（雲 10%）」。 */
export const clearerText = (c: Chances): string => `${short(c.clearer![0])} のほうが晴れる見込み（雲 ${pyRound(c.clearer![1])}%）`;
