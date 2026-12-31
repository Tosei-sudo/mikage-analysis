// 詳細の続き: 属性の並び（計画・見積もり・親チケット）、本文とコメントの間（承認・サブチケット・つながり・作業時間）、「…」のメニューの項目。
import { useState, type ReactNode } from "react";
import { ClipboardCopyIcon, ClockIcon, LinkIcon, ListTreeIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CommitInput } from "@/components/app";
import { copyText } from "../../export/save";
import { ask, type Whole } from "../api";
import { fail, say, ticketSource } from "../more/base";
import { workNumber } from "../more/days";
import { TicketPick } from "../more/parts";
import { isHidden } from "../fields/CustomFields";
import { PlanPick, TicketLink } from "../parts";
import * as st from "../state";
import { ApprovalBlock } from "./Approval";
import { Children } from "./Children";
import { Fact } from "./Fact";
import { Links } from "./Links";
import { WorkLog } from "./WorkLog";

export interface MoreProps { whole: Whole; reload: () => Promise<void> }

/** 押すと選べる値（../detail/Detail.tsx のほかの属性と同じ見た目）。 */
const FLAT = "-mx-1.5 block max-w-full overflow-hidden rounded px-1.5 py-0.5 text-left text-ellipsis whitespace-nowrap hover:bg-muted disabled:hover:bg-transparent";
const None = () => <span className="text-muted-foreground">なし</span>;

export function DetailFacts({ whole: w }: MoreProps) {
  const r = w.ticket;
  const off = !w.can.work;
  const save = (set: Parameters<typeof st.saveTicket>[1]) => void st.saveTicket(r.id, set);
  const parent = r.parent ? st.rowOf(r.parent) : undefined;
  const plan = (field: "sprint" | "release", type: "SPRINT" | "RELEASE", label: string) => (isHidden(r.project, field) ? null : (
    <Fact label={label} long>
      <PlanPick label={label} project={r.project} type={type} value={r[field]} disabled={off} onChange={(v) => { if (v !== r[field]) save({ [field]: v }); }}>
        <button type="button" className={FLAT}>{st.planOf(r[field])?.name ?? <None />}</button>
      </PlanPick>
    </Fact>
  ));
  return (
    <>
      {plan("sprint", "SPRINT", "スプリント")}
      {plan("release", "RELEASE", "リリース")}
      {isHidden(r.project, "estimate") ? null : (
        <Fact label="作業時間" long title="記録した時間の合計と、見積もりの時間">
          <span className="flex items-center gap-1.5 tabular-nums">
            <span className={r.estimate !== null && (r.spent ?? 0) > r.estimate ? "font-semibold text-warning" : undefined}>{workNumber(r.spent ?? 0)}</span>
            <span className="text-muted-foreground">/</span>
            <Estimate value={r.estimate} disabled={off} onSave={(estimate) => save({ estimate })} />
            <span className="shrink-0 text-xs text-muted-foreground">時間</span>
          </span>
        </Fact>
      )}
      {r.parent || !off ? (
        <Fact label="親チケット">
          <span className="flex min-w-0 items-center gap-1">
            {r.parent ? (parent ? <TicketLink row={parent} title className="min-w-0" /> : <button type="button" className="text-primary hover:underline" onClick={() => void st.openTicket(r.parent)}>チケット</button>) : off ? <None /> : null}
            {off ? null : r.parent
              ? <Button variant="ghost" size="icon-xs" className="shrink-0" aria-label="親チケットを解除" title="親チケットを解除" onClick={() => save({ parent: "" })}><XIcon /></Button>
              : <ParentPick own={r.id} project={r.project} onPick={(id) => save({ parent: id })} />}
          </span>
        </Fact>
      ) : null}
    </>
  );
}

function Estimate({ value, disabled, onSave }: { value: number | null; disabled: boolean; onSave: (v: number | null) => void }) {
  const [bad, setBad] = useState(false);
  if (disabled) return <span>{value === null ? "なし" : workNumber(value)}</span>;
  return (
    <CommitInput className="h-7 w-14 px-1.5 text-right tabular-nums" inputMode="decimal" aria-label="見積もり（時間）" title="見積もり（時間）" placeholder="なし" aria-invalid={bad || undefined} value={value === null ? "" : String(value)}
      onCommit={(t) => {
        const n = Number(t.normalize("NFKC").replaceAll(",", ""));
        const wrong = Boolean(t.trim()) && !(Number.isFinite(n) && n >= 0);
        setBad(wrong);
        if (!wrong) onSave(t.trim() ? n : null);
      }} />
  );
}

function ParentPick({ own, project, onPick }: { own: string; project: string; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><button type="button" aria-label="親チケットを選択" className={FLAT}><None /></button></PopoverTrigger>
      <PopoverContent align="start" className="w-80 overflow-visible p-2">
        <TicketPick label="親チケット" project={project} except={new Set([own])} placeholder="親にするチケットの番号か題名" onPick={(x) => { setOpen(false); onPick(x.id); }} />
      </PopoverContent>
    </Popover>
  );
}

type Adding = "" | "child" | "link" | "work";

export function DetailSections({ whole: w, reload }: MoreProps) {
  const r = w.ticket;
  const [adding, setAdding] = useState<{ id: string; what: Adding }>({ id: r.id, what: "" });
  // 別のチケットに移ったら、足しかけの欄は閉じる
  const now = adding.id === r.id ? adding.what : "";
  const set = (what: Adding) => setAdding({ id: r.id, what });
  const own = r.reporter.toUpperCase() === st.me().toUpperCase();
  const may = {
    child: st.projectOf(r.project)?.can.create === true,
    link: w.can.work || own,
    work: w.can.work && !isHidden(r.project, "estimate"),
  };
  const has = { child: w.children.length > 0, link: w.links.length > 0, work: w.works.length > 0 };
  const shown = (k: "child" | "link" | "work") => has[k] || now === k;
  const add = (k: "child" | "link" | "work", label: string, icon: ReactNode) => (may[k] && !shown(k)
    ? <Button key={k} variant="outline" size="xs" onClick={() => set(k)}>{icon}{label}</Button> : null);
  const buttons = [add("child", "サブチケット", <ListTreeIcon />), add("link", "つながり", <LinkIcon />), add("work", "作業時間", <ClockIcon />)].filter(Boolean);
  return (
    <div className="flex flex-col gap-4 pb-4 empty:hidden">
      <ApprovalBlock key={`a${r.id}`} whole={w} reload={reload} />
      {shown("child") ? <Children key={`c${r.id}`} whole={w} reload={reload} may={may.child} adding={now === "child"} setAdding={(on) => set(on ? "child" : "")} /> : null}
      {shown("link") ? <Links key={`l${r.id}`} whole={w} reload={reload} may={may.link} adding={now === "link"} setAdding={(on) => set(on ? "link" : "")} /> : null}
      {shown("work") ? <WorkLog key={`w${r.id}`} whole={w} reload={reload} may={may.work} adding={now === "work"} setAdding={(on) => set(on ? "work" : "")} /> : null}
      {buttons.length ? <div className="flex flex-wrap items-center gap-1.5"><span className="text-xs text-muted-foreground">追加</span>{buttons}</div> : null}
    </div>
  );
}

/** DropdownMenuItem を並べて返す。 */
export function DetailMenu({ whole: w }: { whole: Whole }) {
  const r = w.ticket;
  const brief = async () => {
    try {
      const v = await st.call<{ name: string; text: string; level?: string }>(ask("brief", { ticket: r.id }));
      await copyText(v.text, ticketSource(1, v.level));
      say(`${r.no} の修正の依頼文をコピー（Claude Code などに貼り付け）`);
    } catch (e) {
      fail("修正の依頼文のコピー", e);
    }
  };
  return (
    <>
      <DropdownMenuItem title="起きている事象・環境・エラー・コメントを、修正の担当者や Claude Code に渡す文にしてコピー" onSelect={() => void brief()}><ClipboardCopyIcon />修正の依頼文をコピー</DropdownMenuItem>
      {st.projectOf(r.project)?.can.create ? <DropdownMenuItem onSelect={() => st.newTicket({ project: r.project, set: { parent: r.id } })}><PlusIcon />サブチケットを登録…</DropdownMenuItem> : null}
    </>
  );
}
