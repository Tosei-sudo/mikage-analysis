// 「変更の記録」: 分類の統合・名前の変更・移動の一覧。途中のものは「続きから」、終わったものは「元に戻す…」。行を押すと中身。
import { Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Note, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Change } from "./api";
import * as m from "./model";
import { Outcome, StateBadge, Turned } from "./parts";
import * as st from "./state";

/** 一覧に出る数（MIKAGE の決まり）。 */
const MOST = 500;

export function ChangesPage() {
  const list = st.home.value!.changes;
  return (
    <section aria-label="変更の記録" className="min-w-0 flex-1 overflow-auto bg-background px-6 py-4">
      <h2 className="mb-3 text-lg font-semibold">変更の記録</h2>
      {list.length ? (
        <Table className="manageChanges">
          <TableHeader>
            <TableRow>
              <TableHead>日時</TableHead><TableHead>したこと</TableHead><TableHead>内容</TableHead><TableHead>理由</TableHead>
              <TableHead className="text-right">書き換え</TableHead><TableHead>した人</TableHead><TableHead>状態</TableHead><TableHead><span className="sr-only">操作</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>{list.map((c) => <Row key={c.id} c={c} />)}</TableBody>
        </Table>
      ) : <Note>変更の記録なし。分類の統合・名前の変更・移動をすると、ここに残る</Note>}
      {list.length >= MOST ? <Note className="mt-2">新しい {MOST} 件まで</Note> : null}
      <DetailDialog />
    </section>
  );
}

function Row({ c }: { c: Change }) {
  const half = m.isHalf(c);
  return (
    <TableRow className={cn("align-top", half && "bg-accent")}>
      <TableCell className="text-muted-foreground tabular-nums">{m.when(c.at, Date.now())}</TableCell>
      <TableCell>{m.kindWord(c)}</TableCell>
      <TableCell className="min-w-56 whitespace-normal"><button type="button" title="中身を表示" className="cursor-pointer text-left hover:underline" onClick={() => void st.openChange(c.id)}><Turned c={c} /></button></TableCell>
      <TableCell className="min-w-40 break-words whitespace-normal text-muted-foreground">{c.reason}</TableCell>
      <TableCell className="text-right tabular-nums">{half ? m.progressOf(c).text : `${m.count(c.rows)} 件`}</TableCell>
      <TableCell>{st.nameOf(c.by)}</TableCell>
      <TableCell><StateBadge c={c} /></TableCell>
      <TableCell className="py-1 text-right"><Acts c={c} /></TableCell>
    </TableRow>
  );
}
function Acts({ c }: { c: Change }) {
  const busy = st.busy.value;
  return (
    <span className="inline-flex gap-1.5">
      {c.can.resume ? <Button size="sm" disabled={busy} onClick={() => void st.resume(c.id)}>続きから</Button> : null}
      {c.can.undo ? <Button variant="outline" size="sm" disabled={busy} onClick={() => { st.undoing.value = c; }}><Undo2Icon />元に戻す…</Button> : null}
    </span>
  );
}

function DetailDialog() {
  const id = st.looking.value;
  if (!id) return null;
  const c = st.home.value!.changes.find((x) => x.id === id);
  const d = st.detail.value;
  const now = Date.now();
  return (
    <Dialog open onOpenChange={(open) => { if (!open) st.looking.value = ""; }}>
      <DialogContent className="@container flex max-h-[85vh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{c ? m.kindWord(c) : "変更の中身"}</DialogTitle>
          {c ? <DialogDescription asChild><div className="text-foreground">{c.before.map(m.shown).join("・")} → {m.shown(c.after)}</div></DialogDescription> : null}
        </DialogHeader>
        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
          {c ? (
            <dl className="grid grid-cols-[6rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">状態</dt><dd><StateBadge c={c} />{c.problem ? <span className="ml-2 text-warning">{c.problem}</span> : null}</dd>
              <dt className="text-muted-foreground">した人</dt><dd>{st.nameOf(c.by)}　{m.when(c.at, now)}{c.doneAt ? ` 〜 ${m.when(c.doneAt, now)}` : ""}</dd>
              {c.undoneBy ? <><dt className="text-muted-foreground">元に戻した人</dt><dd>{st.nameOf(c.undoneBy)}　{m.when(c.undoneAt, now)}</dd></> : null}
              {c.reason ? <><dt className="text-muted-foreground">理由</dt><dd className="break-words whitespace-pre-wrap">{c.reason}</dd></> : null}
            </dl>
          ) : null}
          {st.detailError.value ? <Problem>中身の取得に失敗: {st.detailError.value}</Problem> : d ? <Outcome d={d} /> : <Spinner />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
