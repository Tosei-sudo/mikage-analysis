// 記事を読む窓: 書いている間に近い記事を読む・ダッシュボードの「観測記録の作成」から見分け方を読む。
import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Problem } from "@/components/app";
import type { Whole } from "./api";
import { ask, call } from "./api";
import { Body } from "./Blocks";

/** 記事 1 つ（写真・諸元も読む）。 */
export function ReadOne({ id, onArticle }: { id: string; onArticle: (id: string) => void }) {
  const [got, setGot] = useState<{ id: string; w: Whole | null; error: string }>({ id: "", w: null, error: "" });
  useEffect(() => {
    let on = true;
    call<Whole>(ask("article", { id })).then((w) => { if (on) setGot({ id, w, error: "" }); }, (e: Error) => { if (on) setGot({ id, w: null, error: e.message }); });
    return () => { on = false; };
  }, [id]);
  const figures = useMemo(() => new Map((got.w?.figures ?? []).map((f) => [f.id, f])), [got.w]);
  if (got.id !== id) return <Spinner className="m-6" />;
  const now = got.w?.article ?? got.w?.mine ?? got.w?.waiting[0];
  if (!now) return <Problem>{got.error || "記事なし"}</Problem>;
  return (
    <article aria-label={now.title}>
      <h2 className="mb-2 text-xl leading-tight font-bold break-words">{now.title}</h2>
      <Body text={now.body ?? ""} summary={now.summary} specs={got.w!.specs} around={{ figures, onArticle }} />
    </article>
  );
}

export function ArticleDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const [now, setNow] = useState(id);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] flex-col sm:max-w-3xl">
        <DialogHeader><DialogTitle className="text-sm text-muted-foreground">記事</DialogTitle><DialogDescription className="sr-only">記事 {now}</DialogDescription></DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1"><ReadOne id={now} onArticle={setNow} /></div>
        <DialogFooter><Button variant="outline" onClick={onClose}>閉じる</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
