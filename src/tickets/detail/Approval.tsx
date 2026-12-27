// 詳細の「承認」: 今の承認の状態、承認した人、申請・承認・差し戻し（理由は必須）。決めるのは MIKAGE（設定「承認」）。
import { useState } from "react";
import { BadgeCheckIcon, CheckIcon, SendIcon, Undo2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import type { Whole } from "../api";
import { APPROVAL_WORD, shortTime } from "../model";
import { oneSetting } from "../more/base";
import { PersonMark } from "../parts";
import { bodyOf, readApproval } from "../settings/model";
import * as st from "../state";
import { Block, useAct } from "./Block";

const TONE = { "": "", NEEDED: "text-muted-foreground", WAITING: "text-warning", APPROVED: "text-success", RETURNED: "text-destructive" };

export function ApprovalBlock({ whole: w }: { whole: Whole; reload: () => Promise<void> }) {
  const r = w.ticket;
  const [asking, setAsking] = useState<"" | "request" | "approve" | "return">("");
  const [note, setNote] = useState("");
  const act = useAct();
  if (!r.approval) return null;
  const setting = readApproval(bodyOf(oneSetting(r.project, "APPROVAL")));
  const states = setting.states.map((s) => st.optionOf(s)?.name).filter(Boolean);
  const last = [...w.changes].sort((a, b) => b.at - a.at).find((c) => c.action === "REQUEST" || c.action === "RETURN");
  const back = r.approval === "RETURNED" && last?.action === "RETURN" ? last : undefined;
  const asked = r.approval === "WAITING" && last?.action === "REQUEST" ? last : undefined;
  const who = [...setting.users.map(st.nameOf), ...setting.teams.map((t) => st.home.value?.teams.find((x) => x.id === t)?.name ?? "")].filter(Boolean);
  const send = async (action: "request" | "approve" | "return") => {
    const ok = await act.run({ request: "承認の申請", approve: "承認", return: "差し戻し" }[action], async () => {
      const v = await st.call<{ ticket: Whole["ticket"] }>("approval", { ticket: r.id, action, ...(note.trim() ? { note: note.trim() } : {}) });
      st.putRows([v.ticket]);
    });
    if (ok) { setAsking(""); setNote(""); }
    await st.reloadTicket();
  };
  const mine = w.approvals.some((a) => a.user.toUpperCase() === st.me().toUpperCase());
  return (
    <Block title="承認" sub={states.length ? `「${states.join("」「")}」に進む前に必要` : undefined}>
      <div className="flex flex-col gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className={cn("inline-flex items-center gap-1 font-semibold", TONE[r.approval])}>{r.approval === "APPROVED" ? <BadgeCheckIcon className="size-4" /> : null}{APPROVAL_WORD[r.approval]}{r.approval === "WAITING" && setting.count > 1 ? `（${w.approvals.length} / ${setting.count} 人）` : ""}</span>
          {r.approval === "NEEDED" || r.approval === "WAITING" ? <span className="text-xs text-muted-foreground">承認する人: {who.length ? who.join("・") : "プロジェクトの管理者"}</span> : null}
          {asked ? <span className="text-xs text-muted-foreground">{st.nameOf(asked.actor)}が申請・{shortTime(asked.at, st.now.value)}</span> : null}
        </div>
        {asked?.note ? <p className="text-xs whitespace-pre-wrap">{asked.note}</p> : null}
        {back ? <p className="whitespace-pre-wrap"><span className="text-xs text-muted-foreground">{st.nameOf(back.actor)}・{shortTime(back.at, st.now.value)}　</span>{back.note}</p> : null}
        {w.approvals.map((a) => (
          <div key={a.user} className="flex flex-wrap items-center gap-2 text-xs">
            <CheckIcon className="size-3.5 text-success" /><PersonMark user={a.user} name /><span className="text-muted-foreground">{shortTime(a.at, st.now.value)}</span>{a.note ? <span>{a.note}</span> : null}
          </div>
        ))}
        {asking ? (
          <div className="flex flex-col gap-1.5">
            <Textarea autoFocus rows={2} value={note} aria-label={asking === "return" ? "差し戻す理由" : "ひとこと"} placeholder={asking === "return" ? "差し戻す理由（必須）" : "ひとこと（なくてもよい）"} onChange={(e) => setNote(e.target.value)} />
            <div className="flex gap-1.5">
              <Button size="sm" variant={asking === "return" ? "destructive" : "default"} disabled={act.busy || (asking === "return" && !note.trim())} onClick={() => void send(asking)}>{act.busy ? <Spinner /> : null}{{ request: "申請", approve: "承認", return: "差し戻し" }[asking]}</Button>
              <Button size="sm" variant="ghost" disabled={act.busy} onClick={() => { setAsking(""); setNote(""); }}>取消</Button>
            </div>
          </div>
        ) : w.can.request || w.can.approve ? (
          <div className="flex flex-wrap items-center gap-1.5">
            {w.can.request ? <Button size="sm" onClick={() => setAsking("request")}><SendIcon />{r.approval === "RETURNED" ? "もう一度申請…" : "承認を申請…"}</Button> : null}
            {w.can.approve && !mine ? <Button size="sm" onClick={() => setAsking("approve")}><CheckIcon />承認…</Button> : null}
            {w.can.approve ? <Button size="sm" variant="outline" onClick={() => setAsking("return")}><Undo2Icon />差し戻し…</Button> : null}
          </div>
        ) : null}
      </div>
    </Block>
  );
}
