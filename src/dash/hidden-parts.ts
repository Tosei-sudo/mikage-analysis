// 隠し部品（ルーレット・あみだくじ）を足すときの分。本体（RoulettePanel.tsx・AmidaPanel.tsx）は、使うときに読む。
import { signal } from "@preact/signals-react";
import { newAmida } from "./amida";
import type { Panel } from "./model";
import { newRoulette } from "./roulette";
import * as st from "./state";

/** 隠しコマンドで隠し部品（ルーレット・あみだくじ）を「パネルを追加」に出した（ページを開いている間だけ。ブラウザには残さない）。 */
export const secretShown = signal(false);

/** 新しいルーレットのパネル（候補は手で書く）。 */
export function blankRoulette(): Panel {
  const p = st.blankPanel("roulette");
  return { ...p, title: "ルーレット", data: "", text: "", build: null, link: "filter", roulette: newRoulette() };
}

/** 新しいあみだくじのパネル（参加者は手で書く）。 */
export function blankAmida(): Panel {
  const p = st.blankPanel("amida");
  return { ...p, title: "あみだくじ", data: "", text: "", build: null, link: "filter", amida: newAmida() };
}
