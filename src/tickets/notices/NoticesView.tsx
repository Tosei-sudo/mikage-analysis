// 自分あての通知（30 日分）。押すとチケットを開く（開くと既読）。
import { CheckCheckIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Notice } from "../api";
import * as m from "../model";
import { PersonMark } from "../parts";
import * as st from "../state";

const KIND: Record<Notice["kind"], string> = { ASSIGN: "担当になった", MENTION: "指名", COMMENT: "コメント", STATE: "状態の変更", APPROVAL: "承認", CREATE: "新しいチケット", CHANGE: "変更", DUE: "期限", RULE: "知らせ" };

export function NoticesView() {
  const list = st.notices.value;
  const now = st.now.value;
  const unread = st.noticesUnread.value;
  return (
    <section aria-label="通知" className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex items-center gap-2 border-b px-3 py-2">
        <h2 className="text-sm font-semibold">通知</h2>
        <span className="text-xs text-muted-foreground">自分の担当・報告・ウォッチ中のチケットと、自分あての知らせ。直近 30 日</span>
        <span className="flex-1" />
        <Button variant="outline" size="sm" disabled={!unread} onClick={() => void st.readAllNotices()}><CheckCheckIcon />すべて既読</Button>
      </div>
      <ul className="min-h-0 flex-1 overflow-auto">
        {list.map((n) => (
          <li key={n.id}>
            <button type="button" className={cn("noticeRow flex w-full items-start gap-3 border-b px-4 py-2.5 text-left text-sm hover:bg-muted/50", st.whole.value?.ticket.id === n.ticket && "bg-accent")} onClick={() => void st.openTicket(n.ticket)}>
              <span className={cn("mt-1.5 size-2 shrink-0 rounded-full", n.unread ? "bg-primary" : "invisible")} role={n.unread ? "img" : undefined} aria-label={n.unread ? "未読" : undefined} />
              <span className="w-24 shrink-0 text-xs leading-5 text-muted-foreground tabular-nums">{m.shortTime(n.at, now)}</span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2">
                  <span className={cn("shrink-0 rounded bg-muted px-1.5 text-xs leading-5", n.kind === "DUE" && "bg-destructive/10 font-semibold text-destructive")}>{KIND[n.kind]}</span>
                  <span className="shrink-0 text-xs text-muted-foreground">{n.no}</span>
                  <span className={cn("overflow-hidden text-ellipsis whitespace-nowrap", n.unread && "font-semibold")}>{n.title}</span>
                </span>
                <span className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">{n.by ? <PersonMark user={n.by} name className="shrink-0" /> : null}<span className="overflow-hidden text-ellipsis whitespace-nowrap">{n.text}</span></span>
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{st.projectOf(n.project)?.name}</span>
            </button>
          </li>
        ))}
        {list.length ? null : <li className="p-10 text-center text-sm text-muted-foreground">通知なし</li>}
      </ul>
    </section>
  );
}
