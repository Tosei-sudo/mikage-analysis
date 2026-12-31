// ダッシュボードの「観測記録の作成」の横に出す、見分け方の窓: 画像とフォームを見ながら読めるように、うしろの画面はそのまま使える。
import { useState } from "react";
import { ExternalLinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { Near } from "./api";
import { ReadOne } from "./ArticleDialog";
import * as m from "./model";
import { KindBadge } from "./parts";

const whyOf = (a: Near): string => (a.why === "BOTH" ? "比較する記事" : a.why === "ABOVE" ? `上の分類: ${m.lastOf(a.about)}` : m.lastOf(a.about));

/** articles: 近い順の記事。left: 画面の左に出す（フォームが右にあるとき）。 */
export function GuideWindow({ articles, left, onClose }: { articles: Near[]; left: boolean; onClose: () => void }) {
  const [id, setId] = useState(articles[0].id);
  return (
    <Dialog open modal={false} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent onInteractOutside={(e) => e.preventDefault()} className={cn("top-16 bottom-4 flex w-[30rem] translate-x-0 translate-y-0 flex-col gap-2 p-4 shadow-xl sm:max-w-[45vw]", left ? "left-4" : "right-4 left-auto")}>
        <DialogTitle className="text-sm">見分け方</DialogTitle>
        <DialogDescription className="sr-only">選択した分類の記事</DialogDescription>
        {articles.length > 1 ? (
          <ul aria-label="近い記事" className="max-h-36 shrink-0 overflow-y-auto rounded-md border">
            {articles.map((a) => (
              <li key={a.id}>
                <button type="button" aria-pressed={a.id === id} className={cn("flex w-full items-center gap-2 px-2 py-1 text-left text-sm hover:bg-accent", a.id === id && "bg-accent font-semibold")} onClick={() => setId(a.id)}>
                  <KindBadge kind={a.kind} /><span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{a.title}</span><span className="shrink-0 text-xs font-normal text-muted-foreground">{whyOf(a)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="min-h-0 flex-1 overflow-y-auto pr-1"><ReadOne id={id} onArticle={setId} /></div>
        <div className="flex justify-end gap-2 border-t pt-2">
          <Button asChild variant="outline" size="sm"><a href={`#knowledge/${id}`} target="_blank" rel="noopener" title="新しいタブで開く（入力はそのまま）"><ExternalLinkIcon />ナレッジで開く</a></Button>
          <Button size="sm" variant="outline" onClick={onClose}>閉じる</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
