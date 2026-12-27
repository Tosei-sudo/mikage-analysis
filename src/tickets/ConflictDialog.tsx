// 窓: 同時に直したとき（同じ項目がぶつかったら、相手の値を見せて、どちらを残すかを選ぶ）と、確かめる窓（st.sure）。
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { shortTime } from "./model";
import * as st from "./state";

export function ConflictDialog() {
  const c = st.clash.value;
  if (!c) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) c.answer(false); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{c.ticket.no} の同じ項目を、ほかの人が変更済み</DialogTitle>
          <DialogDescription>まだ保存していない。残すほうを選択</DialogDescription>
        </DialogHeader>
        <table className="w-full table-fixed border-collapse text-sm">
          <thead><tr className="border-b text-left text-xs text-muted-foreground"><th className="w-24 py-1 font-medium">項目</th><th className="py-1 font-medium">相手の値</th><th className="py-1 font-medium">自分の値</th></tr></thead>
          <tbody>
            {c.list.map((x) => (
              <tr key={x.field} className="border-b align-top">
                <td className="py-1.5 pr-2">{x.label}</td>
                <td className="max-h-40 py-1.5 pr-2 break-words whitespace-pre-wrap">{x.theirs || "（なし）"}<div className="text-xs text-muted-foreground">{st.nameOf(x.by)}・{shortTime(x.at, st.now.value)}</div></td>
                <td className="py-1.5 break-words whitespace-pre-wrap">{x.mine || "（なし）"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <DialogFooter>
          <Button variant="outline" onClick={() => c.answer(false)}>相手の値を残す</Button>
          <Button onClick={() => c.answer(true)}>自分の値で上書き</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function AskDialog() {
  const a = st.asking.value;
  if (!a) return null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) a.answer(false); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{a.title}</DialogTitle>
          <DialogDescription>{a.text}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={() => a.answer(false)}>キャンセル</Button>
          <Button variant={a.bad ? "destructive" : "default"} onClick={() => a.answer(true)}>{a.go}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
