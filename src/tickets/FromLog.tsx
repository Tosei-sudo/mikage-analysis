// ログ分析の「選んだ失敗」から起票: 同じエラーのチケットがあれば先に見せ、なければ登録の窓を開く（初めの値は from-log.ts）。
import { useEffect, useRef, useState } from "react";
import { TicketPlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Failure, Group } from "../logs/match";
import { views } from "../ui/views";
import { ask, type Row } from "./api";
import { fail } from "./more/base";
import { StateBadge } from "./parts";
import { logCode, logKey, ticketOfFailure } from "./from-log";
import * as st from "./state";

export function FromLog({ failure: f, group: g }: { failure: Failure; group: Group | null }) {
  const [busy, setBusy] = useState(false);
  const [same, setSame] = useState<Row[] | null>(null);
  const key = f.line.key;
  const now = useRef(key);
  now.current = key;
  useEffect(() => setSame(null), [key]);

  const home = async () => {
    if (!st.home.peek()) await st.open();
    if (!st.home.peek()) throw new Error(st.problem.peek() || "チケットの取得に失敗");
    return st.home.peek()!;
  };
  const make = async () => {
    const h = await home();
    const project = [h.feedbackProject, st.project.peek()].find((p) => st.makeable.peek().some((x) => x.id === p)) ?? st.makeable.peek()[0]?.id;
    if (!project) throw new Error("チケットを作成できるプロジェクトなし");
    st.newTicket({ project, set: ticketOfFailure(f, g, h, project) });
    views.show("tickets");
  };
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch (e) {
      fail("チケットの作成", e);
    } finally {
      setBusy(false);
    }
  };
  const start = () => act(async () => {
    await home();
    const code = logCode(f);
    let rows = (await st.call<{ rows: Row[] }>(ask("similar", { key: logKey(f) }))).rows;
    if (!rows.length && code) rows = (await st.call<{ rows: Row[] }>(ask("similar", { code }))).rows;
    if (now.current !== key) return;
    if (rows.length) setSame(rows);
    else await make();
  });
  return (
    <>
      {same ? null : <Button variant="outline" size="sm" disabled={busy} title="この失敗の内容を入力した状態で、チケットの登録画面を開く" onClick={() => void start()}>{busy ? <Spinner /> : <TicketPlusIcon />}チケットを作成…</Button>}
      {same ? (
        <div role="group" aria-label="同じエラーのチケット" className="flex w-full flex-col gap-1 rounded-md border px-2 py-1.5 text-xs">
          <div className="font-semibold">同じエラーのチケットあり</div>
          {same.map((r) => (
            <button key={r.id} type="button" className="flex min-w-0 items-center gap-2 text-left hover:underline" title={r.title} onClick={() => { views.show("tickets"); void st.openTicket(r.id); }}>
              <span className="shrink-0 text-primary">{r.no}</span><span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{r.title}</span><StateBadge id={r.state} className="shrink-0 align-middle" />
            </button>
          ))}
          <div><Button variant="outline" size="xs" className="mt-1" disabled={busy} onClick={() => void act(make)}>{busy ? <Spinner /> : <TicketPlusIcon />}新しく作成…</Button></div>
        </div>
      ) : null}
    </>
  );
}
