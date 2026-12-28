// 日付の欄の打ちかけ（「2026/--/01」）と、数の欄の読めない文字（「-」「1e」）。ブラウザはどちらも値を空として渡すので、
// そのまま使うと「日付なし」「上限なし」に化ける。
import { useState, type SyntheticEvent } from "react";

export const dayHalf = (label: string) => `${label}が入力途中。最後まで入力か消去`;

/** 中の打ちかけの欄（日付・数）。 */
export const halfFields = (root: ParentNode | null | undefined, which = "input") => [...(root?.querySelectorAll<HTMLInputElement>(which) ?? [])].filter((x) => x.validity.badInput);

/** 中の日付の欄に打ちかけのものがあれば、その知らせ（欄に聞く。`form` で送るときはブラウザが止める）。 */
export function unfinishedDay(root: ParentNode | null | undefined): string {
  const [el] = halfFields(root, "input[type=date]");
  return el ? dayHalf(el.getAttribute("aria-label") ?? "日付") : "";
}

/** 打ちかけの欄を空に戻す（値はもともと空なので、React は書き直さない）。 */
export function clearHalf(root: ParentNode | null | undefined): void {
  for (const el of halfFields(root)) el.value = "";
}

/** 日付の欄を囲む要素に `box` を付けると、打ちかけの間 `half` に知らせが入る（空の欄に打ちかけたときは、離れたときに）。 */
export function useHalfDay(): { half: string; box: { onChange: (e: SyntheticEvent<HTMLElement>) => void; onBlur: (e: SyntheticEvent<HTMLElement>) => void } } {
  const [half, setHalf] = useState("");
  const check = (e: SyntheticEvent<HTMLElement>) => setHalf(unfinishedDay(e.currentTarget));
  return { half, box: { onChange: check, onBlur: check } };
}
