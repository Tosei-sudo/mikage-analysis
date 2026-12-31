// 同時の編集: 書いている間に公開されたほかの人の版と、自分の書いているものの違い。公開のときは、上書きするかを選ぶ。
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Note } from "@/components/app";
import { timeText } from "../../core/zone";
import type { Article } from "../api";
import { Diff, type Compared } from "../Diff";
import { textOf } from "../markdown";
import * as st from "../state";
import * as wr from "../writing";

const mine = (): Compared => ({ ...wr.form.peek(), body: textOf(wr.bodyNow()) });

export function ClashDialog() {
  const c = wr.clash.value;
  if (!c) return null;
  const { conflict: x, theirs } = c;
  return (
    <CompareWindow title={`編集中に、${st.nameOf(x.by)} が版 ${x.revision} を公開`} about={`${x.at === null ? "" : timeText(x.at)}${x.note ? `・${x.note}` : ""}。未公開（下書きには保存済み）`} theirs={theirs} revision={x.revision} onClose={() => { wr.clash.value = null; }}
      go={<Button disabled={wr.publishing.value} onClick={() => void wr.publish(true)}>自分の版で上書きして公開</Button>} />
  );
}
/** 一覧の読み直しで気づいた、ほかの人の版との違い（now: 公開中の記事）。 */
export function NewerDialog({ now, onClose }: { now: Article; onClose: () => void }) {
  return <CompareWindow title={`版 ${now.revision} との違い`} about={`${st.nameOf(now.by)}${now.at === null ? "" : `・${timeText(now.at)}`}`} theirs={now} revision={now.revision} onClose={onClose} />;
}

function CompareWindow({ title, about, theirs, revision, onClose, go }: { title: string; about: string; theirs: Compared | null; revision: number; onClose: () => void; go?: React.ReactNode }) {
  const [own, setOwn] = useState<Compared | null>(null);
  useEffect(() => setOwn(mine()), []);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[88vh] flex-col sm:max-w-3xl">
        <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{about}</DialogDescription></DialogHeader>
        <Note>自分の版で公開すると、版 {revision} が次のように変わる（版 {revision} は残り、いつでも元に戻すことが可能）</Note>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">{theirs && own ? <Diff before={theirs} after={own} /> : <Note>版 {revision} の内容は取得不可</Note>}</div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{go ? "編集を続行" : "閉じる"}</Button>{go}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
