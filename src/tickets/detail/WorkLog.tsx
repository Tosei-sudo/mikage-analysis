// 詳細の「作業時間」: 見積もりと比べる帯、記録の一覧（日・人・時間・したこと）、記録の追加と削除（書いた本人と管理者）。
import { useState } from "react";
import { XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { newId } from "../api";
import { dayStart, shortDay } from "../model";
import { hoursOf, workNumber } from "../more/days";
import { DayInput, PersonMark } from "../parts";
import * as st from "../state";
import { Block, useAct } from "./Block";
import type { PartProps } from "./Children";

export function WorkLog({ whole: w, reload, may, adding, setAdding }: PartProps) {
  const r = w.ticket;
  const [day, setDay] = useState<number | null>(null);
  const [hours, setHours] = useState("");
  const [note, setNote] = useState("");
  const [id, setId] = useState(() => newId("work"));
  const act = useAct();
  const list = [...w.works].sort((a, b) => b.at - a.at);
  const total = list.reduce((n, x) => n + x.hours, 0);
  const now = st.now.value;
  const amount = hoursOf(hours);
  const add = async () => {
    if (amount === null) return;
    const ok = await act.run("作業時間の記録", () => st.call("work", { newId: id, ticket: r.id, at: day ?? dayStart(Date.now()), hours: Math.round(amount * 100) / 100, ...(note.trim() ? { note: note.trim() } : {}) }));
    if (!ok) return;
    setHours("");
    setNote("");
    setId(newId("work"));
    await reload();
  };
  return (
    <Block title="作業時間" sub={`${workNumber(total)}${r.estimate ? ` / ${workNumber(r.estimate)}` : ""} 時間`} add={may ? "作業時間を記録" : undefined} adding={adding} setAdding={setAdding}>
      {r.estimate ? (
        <div role="img" aria-label={`見積もり ${workNumber(r.estimate)} 時間のうち ${workNumber(total)} 時間`} className="h-1 overflow-hidden rounded-full bg-muted">
          <div className={total > r.estimate ? "h-full bg-warning" : "h-full bg-primary"} style={{ width: `${Math.min(100, (total / r.estimate) * 100)}%` }} />
        </div>
      ) : null}
      {list.length ? (
        <ul className="flex flex-col divide-y rounded-md border text-sm">
          {list.map((x) => (
            <li key={x.id} className="grid min-h-8 grid-cols-[3.5rem_minmax(0,6rem)_4rem_minmax(0,1fr)_1.5rem] items-center gap-2 px-2 py-1">
              <span className="text-muted-foreground tabular-nums">{shortDay(x.at, now)}</span>
              <PersonMark user={x.user} name />
              <span className="text-right tabular-nums">{workNumber(x.hours)} 時間</span>
              <span className="min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap" title={x.note || undefined}>{x.note}</span>
              {x.mine || w.can.manage ? <Button variant="ghost" size="icon-xs" aria-label="この記録を削除" title="この記録を削除" disabled={act.busy} onClick={() => void act.run("作業時間の削除", () => st.call("work_delete", { id: x.id })).then((ok) => { if (ok) void reload(); })}><XIcon /></Button> : <span />}
            </li>
          ))}
        </ul>
      ) : null}
      {adding ? (
        <form className="flex flex-wrap items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <DayInput className="h-8" label="作業した日" value={day ?? dayStart(now)} onChange={(v) => setDay(v)} />
          <Input autoFocus className="h-8 w-24 text-right" value={hours} placeholder="1.5・1:30" aria-label="時間" title="時間（1.5・1:30・90分）" aria-invalid={Boolean(hours.trim()) && amount === null || undefined} onChange={(e) => setHours(e.target.value)} />
          <Input className="h-8 min-w-32 flex-1" value={note} placeholder="したこと" aria-label="したこと" onChange={(e) => setNote(e.target.value)} />
          <Button type="submit" size="sm" disabled={act.busy || amount === null}>{act.busy ? <Spinner /> : null}記録</Button>
        </form>
      ) : null}
    </Block>
  );
}
