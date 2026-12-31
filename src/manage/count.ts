// ☰ メニューの「データ管理」に付ける数: 未確認の「新しく増えた項目」と、途中で止まった変更。
// 画面をまだ開いていなくても付くように、使える人だと分かり、基礎情報を読み終えたら 1 回聞く（画面を開いたあとは state.ts・news.ts が合わせる）。
import { effect, signal } from "@preact/signals-react";
import { inputAsk } from "../dash/input-api";
import { configReady, manageOn } from "../ui/graph/state";
import { tabCount } from "../ui/views";

/** 未確認の新しい項目の数（始めていなければ 0）。 */
export const unseen = signal(0);
/** 途中で止まった変更の数。 */
export const stopped = signal(0);

export async function countUnseen(): Promise<void> {
  try {
    unseen.value = (await inputAsk<{ count: number | null }>("data_manage/news_count")).count ?? 0;
  } catch { /* 数だけの話: 画面を開けば理由が出る */ }
}
effect(() => { if (configReady.value && manageOn.value) void countUnseen(); });
effect(() => {
  const n = unseen.value + stopped.value;
  if ((tabCount.peek().manage ?? 0) !== n) tabCount.value = { ...tabCount.peek(), manage: n };
});
