// チュートリアルの手順の形。コースの中身は course1.ts〜、進めるのは run.ts。DOM なし。

/** 次にする操作（赤い枠で囲む所と、「実演」での操作）。画面の今の様子から毎回決め直す（窓を閉じた・別の所を押したあとも案内が続くように）。 */
export interface Act {
  /** タスクの何番目か（1 から）。 */
  n: number;
  /** 赤い枠で囲む所。 */
  el: Element;
  /** 実演の操作。 */
  run: () => void | Promise<void>;
  /** 実演の指し先（画面の座標。なしは el の真ん中。グラフの棒など）。 */
  point?: () => { x: number; y: number } | null;
}

export interface Step {
  title: string;
  /** タスク（番号つき。**太字**）。 */
  todo: string[];
  /** 考え方（段落ごと）。 */
  why: string[];
  /** 補足（見出しと文）。 */
  more?: [string, string];
  /** できたあとに出す、分かったこと（段落ごと。1 つ目は「タスク完了」に続ける）。 */
  learned?: string[];
  /** コースの要点（最後の手順。箇条書き）。 */
  points?: string[];
  /** 腕試し: 赤い枠を出さない（「ヒント」で出す）。hint はヒントの文。 */
  hint?: string;
  /** この手順のはじめに画面を作り直す（なしは前の手順の続き）。 */
  board?: () => void;
  /** 前の手順の選択を残して始める。 */
  keep?: boolean;
  /** この手順に入ったとき（はじめの様子を覚える）。 */
  begin?: () => void;
  /** 次にする操作。 */
  next?: () => Act | null;
  /** できたか（なしは読むだけの手順）。 */
  done?: () => boolean;
  /** 違う所を押したときなどの助け（"" はなし）。 */
  wrong?: () => string;
  /** できた形にする（「とばす」「戻る」「続きから」で、画面を作り直すとき）。 */
  apply?: () => void;
  /** 一覧の画面でする手順（ダッシュボードを開いていなくても、案内を続ける）。 */
  home?: boolean;
  /** とばせない（次の手順の元になる・本物の保存）。 */
  must?: boolean;
  /** 自分で押すだけの手順（実演なし。本物の保存）。 */
  own?: boolean;
}

export interface Course {
  id: string;
  /** コースの番号（1 から）。 */
  no: number;
  title: string;
  /** コースを選ぶ窓の 1 行。 */
  hint: string;
  /** 練習用のデータで作る（保存しても MIKAGE に書かない）。false は本物の記録で、画面は作り直さない。 */
  practice: boolean;
  /** 始められない理由（"" は始められる。なしはいつでも）。 */
  why?: () => string;
  /** 本物の記録のコースで、途中の画面が残っているか（なければ「続きから」は作るところから）。 */
  held?: () => boolean;
  steps: Step[];
}
