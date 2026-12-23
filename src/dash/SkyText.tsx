// 値の文字の中の天気アイコン（CLOUD_ICON の文字）を、段に選んだ絵で出す（「設定…」の「天気アイコン」。絵を選んでいない段は文字のまま）。
import { computed } from "@preact/signals-react";
import { skySplitter, pictureOf } from "../icons/sky";
import { skySteps } from "./state";

const split = computed(() => skySplitter(skySteps.value));

/** 文字の中の、絵で出す所（1 つもなければ null）。 */
export const skyParts = (text: string) => split.value?.(text) ?? null;
/** 絵の幅（文字の大きさの何倍か。下の size-[1.5em]）。 */
export const PIC_EM = 1.5;

export function SkyText({ text }: { text: string }) {
  const parts = skyParts(text);
  if (!parts) return <>{text}</>;
  return (
    <>
      {parts.map((x, i) => (typeof x === "string" ? x
        : <img key={i} className="skyPic inline-block size-[1.5em] align-[-0.4em]" src={pictureOf(x)} alt={x.text} draggable={false} />))}
    </>
  );
}
