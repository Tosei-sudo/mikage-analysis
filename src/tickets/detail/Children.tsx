// 詳細の「サブチケット」: 終わった数の帯、一覧（状態・担当）、題名だけで続けて足す欄。
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { newId, type Whole } from "../api";
import { StateBadge, TargetText, TicketLink } from "../parts";
import { WhoDot } from "../more/parts";
import * as st from "../state";
import { Block, useAct } from "./Block";

export interface PartProps { whole: Whole; reload: () => Promise<void>; may: boolean; adding: boolean; setAdding: (on: boolean) => void }

export function Children({ whole: w, reload, may, adding, setAdding }: PartProps) {
  const r = w.ticket;
  const [title, setTitle] = useState("");
  // 答えが届かず頼み直すときに、2 つにならないように
  const [id, setId] = useState(() => newId("ticket"));
  const act = useAct();
  const list = w.children.map((x) => st.rowOf(x.id) ?? x).sort((a, b) => Number(a.stateClass === "DONE") - Number(b.stateClass === "DONE") || a.rank - b.rank || a.reportedAt - b.reportedAt);
  const done = list.filter((x) => x.stateClass === "DONE").length;
  const add = async () => {
    if (!title.trim()) return;
    const ok = await act.run("サブチケットの登録", () => st.createTicket({ newId: id, project: r.project, set: { title: title.trim(), parent: r.id }, template: "", files: [] }));
    if (!ok) return;
    setTitle("");
    setId(newId("ticket"));
    await reload();
  };
  return (
    <Block title="サブチケット" sub={list.length ? `${done} / ${list.length} 完了` : undefined} add={may ? "サブチケットを追加" : undefined} adding={adding} setAdding={setAdding}>
      {list.length ? (
        <>
          <div role="img" aria-label={`${list.length} 件のうち ${done} 件完了`} className="h-1 overflow-hidden rounded-full bg-muted"><div className="h-full bg-success" style={{ width: `${(done / list.length) * 100}%` }} /></div>
          <ul className="flex flex-col divide-y rounded-md border">
            {list.map((x) => (
              <li key={x.id} className="flex min-w-0 items-center gap-2 px-2 py-1 text-sm">
                <TicketLink row={x} title className="min-w-0 flex-1" />
                {x.due !== null || x.resolveDue !== null || x.closedAt !== null ? <TargetText row={x} className="shrink-0 text-xs" /> : null}
                <StateBadge id={x.state} className="shrink-0 align-middle" />
                <WhoDot user={x.assignee} />
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {adding ? (
        <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <Input autoFocus className="h-8 flex-1" value={title} placeholder="題名を入力して Enter（続けて追加可能）" aria-label="サブチケットの題名" onChange={(e) => setTitle(e.target.value)} />
          <Button type="submit" size="sm" disabled={act.busy || !title.trim()}>{act.busy ? <Spinner /> : null}追加</Button>
          <Button type="button" size="sm" variant="ghost" title="担当・期限なども入力して登録" onClick={() => st.newTicket({ project: r.project, set: { parent: r.id, ...(title.trim() ? { title: title.trim() } : {}) } })}>詳細…</Button>
        </form>
      ) : null}
    </Block>
  );
}
