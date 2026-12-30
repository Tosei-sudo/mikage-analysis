// 書く画面の写真の並び: 絵と説明の欄、並べ替え・外す、貼り付けと観測記録からの追加。送っている間・失敗もその写真に出す。
import { useEffect, useRef, useState } from "react";
import { NodeViewWrapper, type ReactNodeViewProps } from "@tiptap/react";
import { ArrowLeftIcon, ArrowRightIcon, ImagePlusIcon, SatelliteIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { figureLine, Photo } from "../Blocks";
import type { Shot } from "../markdown";
import * as st from "../state";
import * as wr from "../writing";
import { picking } from "./picking";

const BOX = "flex min-h-28 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-input px-2 py-4 text-center text-xs text-muted-foreground hover:bg-accent";

export function FiguresView({ node, updateAttributes, selected, getPos, editor }: ReactNodeViewProps) {
  const items = node.attrs.items as Shot[];
  const now = useRef(items);
  now.current = items;
  const put = (next: Shot[]) => updateAttributes({ items: next });
  const swap = (i: number, k: number) => { const next = [...items]; [next[i], next[k]] = [next[k], next[i]]; put(next); };
  const home = st.home.value;
  const add = (ids: string[]) => put([...now.current, ...ids.map((id) => ({ id, caption: "" }))]);
  return (
    <NodeViewWrapper contentEditable={false} aria-label="写真" className={cn("not-first:mt-3 grid grid-cols-[repeat(auto-fill,minmax(12.5rem,1fr))] items-start gap-3 rounded-md p-1", selected && "ring-2 ring-ring/60")}>
      {items.map((x, i) => (
        <Card key={x.id} shot={x} onCaption={(caption) => put(now.current.map((y) => (y.id === x.id ? { ...y, caption } : y)))} onRemove={() => put(items.filter((y) => y.id !== x.id))}
          onLeft={i ? () => swap(i, i - 1) : undefined} onRight={i < items.length - 1 ? () => swap(i, i + 1) : undefined} />
      ))}
      {home?.attachments ? (
        <button type="button" className={BOX} onClick={() => { const at = getPos(); if (at !== undefined) editor.commands.setNodeSelection(at); picking.file(add); }}>
          <ImagePlusIcon className="size-5" />写真を追加<span>（Ctrl+V・ドラッグでも）</span>
        </button>
      ) : null}
      {home?.attachments && home.records ? <button type="button" className={BOX} onClick={() => picking.records(add)}><SatelliteIcon className="size-5" />観測記録から選択</button> : null}
    </NodeViewWrapper>
  );
}

function Card({ shot, onCaption, onRemove, onLeft, onRight }: { shot: Shot; onCaption: (v: string) => void; onRemove: () => void; onLeft?: () => void; onRight?: () => void }) {
  const pic = wr.pics.value.get(shot.id);
  // 変換中（日本語の入力の途中）に書き直さないよう、欄の文字は手元に持つ
  const [text, setText] = useState(shot.caption);
  const [typing, setTyping] = useState(false);
  useEffect(() => { if (!typing) setText(shot.caption); }, [shot.caption]); // eslint-disable-line react-hooks/exhaustive-deps
  const tool = (label: string, icon: React.ReactNode, onClick?: () => void) => (onClick ? <Button variant="secondary" size="icon-xs" title={label} aria-label={label} onClick={onClick}>{icon}</Button> : null);
  return (
    <figure className="group/card min-w-0">
      <div className="relative overflow-hidden rounded-md border">
        {pic?.how === "failed" && !pic.figure ? (
          <div className="flex min-h-28 flex-col items-center justify-center gap-2 bg-destructive/10 p-2 text-center text-xs text-destructive"><span>送信に失敗: {pic.why}</span><Button variant="outline" size="xs" onClick={pic.again}>もう一度</Button></div>
        ) : pic?.how === "sending" && !pic.local ? <div className="grid min-h-28 place-items-center bg-muted text-xs text-muted-foreground">画像を切り抜き中</div>
          : <Photo id={shot.id} alt={shot.caption || "写真"} again={pic?.figure?.id} className={cn("max-h-64", pic?.how === "sending" && "opacity-50")} />}
        {pic?.how === "sending" ? <span className="absolute bottom-1 left-1 inline-flex items-center gap-1 rounded bg-background/90 px-1.5 py-0.5 text-[11px]"><Spinner className="size-3" />{pic.local ? "送信中" : "作成中"}</span> : null}
        <div className="absolute top-1 right-1 flex gap-1 opacity-60 group-hover/card:opacity-100 focus-within:opacity-100">
          {tool("前へ移動", <ArrowLeftIcon />, onLeft)}{tool("後ろへ移動", <ArrowRightIcon />, onRight)}{tool("写真を外す", <XIcon />, onRemove)}
        </div>
      </div>
      <Input aria-label="写真の説明" placeholder="説明（どこを見るか）" className="mt-1 h-7 text-xs" maxLength={400} value={text} onCompositionStart={() => setTyping(true)}
        onCompositionEnd={(e) => { setTyping(false); onCaption(e.currentTarget.value); }} onChange={(e) => { setText(e.target.value); if (!(e.nativeEvent as InputEvent).isComposing) onCaption(e.target.value); }}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.preventDefault(); }} />
      <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground">{figureLine(pic?.figure)}</div>
    </figure>
  );
}
