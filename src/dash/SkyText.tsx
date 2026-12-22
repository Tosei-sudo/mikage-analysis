// 値の文字の中の天気アイコン（CLOUD_ICON の文字）を、段に選んだ絵で出す（「設定…」の「天気アイコン」。絵を選んでいない段は文字のまま）。
import { computed } from "@preact/signals-react";
import { skySplitter, pictureOf } from "../icons/sky";
import { skySteps } from "./state";

const split = computed(() => skySplitter(skySteps.value));

export function SkyText({ text }: { text: string }) {
  const parts = split.value?.(text);
  if (!parts) return <>{text}</>;
  return (
    <>
      {parts.map((x, i) => (typeof x === "string" ? x
        : <img key={i} className="skyPic inline-block size-[1.5em] align-[-0.4em]" src={pictureOf(x)} alt={x.text} draggable={false} />))}
    </>
  );
}
