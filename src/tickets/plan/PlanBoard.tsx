// スプリント・リリースの計画。左に「計画なし」（まだ入っていない未完了）、右に計画ごとのまとまり。
// チケットはドラッグで入れる・並べ替える（キーボードでは、行の「…」から）。選んだいくつかは、まとめて同じ計画へ。
import { useMemo, useState, type DragEvent, type ReactNode } from "react";
import { ChevronRightIcon, EllipsisIcon, FileTextIcon, FlagIcon, PlayIcon, PlusIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Check, CommitInput, Note } from "@/components/app";
import { cn } from "@/lib/utils";
import { later } from "@/ui/later";
import type { Plan, Row, TicketSet } from "../api";
import { dayStart, foldText, wordsOf } from "../model";
import { fail, plansNow, refusedWords, saveMany, say } from "../more/base";
import { hoursNumber, spanWord } from "../more/days";
import { PriorityDot, WhoDot } from "../more/parts";
import { StateBadge } from "../parts";
import { call, mayWork, now, openTicket, optionOf, projectOf, projects, reloadHome, rows, saveTicket, show } from "../state";
import { DeletePlanDialog, FinishDialog, NotesDialog, PlanDialog } from "./PlanDialogs";
import { PLAN_WORD, STATUS_WORD, type PlanType, daysLeft, planField, planOf, plansOf, rankAt, rowsIn, totalOf } from "./plans";

const Burndown = later(() => import("../report/Burndown").then((m) => m.Burndown));

/** ドラッグしているチケットの印（ほかのドラッグは受けない）。 */
const DRAG = "application/x-mikage-ticket";
type Asked = { kind: "new" } | { kind: "edit" | "finish" | "notes" | "delete"; plan: Plan };

export function PlanBoard({ project, type, tabs }: { project: string; type: PlanType; tabs: ReactNode }) {
  const [word, setWord] = useState("");
  const [withDone, setWithDone] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState<Asked | null>(null);
  const [busy, setBusy] = useState(false);
  const all = rows.value;
  const can = projectOf(project)?.can;
  const manage = Boolean(can?.work || can?.manage);
  const list = plansOf(plansNow(), project, type, withDone);
  const words = wordsOf(word);
  const hit = (r: Row) => { const text = foldText(`${r.no} ${r.title} ${r.labels.join(" ")} ${optionOf(r.kind)?.name ?? ""} ${optionOf(r.part)?.name ?? ""}`); return words.every((w) => text.includes(w)); };
  const ended = plansOf(plansNow(), project, type).length - plansOf(plansNow(), project, type, false).length;

  /** 計画へ入れる（index は、入れる先の並びの何番目か。なければ最後）。 */
  const move = async (ids: string[], plan: string, index?: number) => {
    const moving = ids.map((id) => all.find((r) => r.id === id)).filter((r): r is Row => Boolean(r && mayWork(r)));
    if (!moving.length || busy) return;
    setBusy(true);
    try {
      if (moving.length > 1) {
        const v = await saveMany(moving.map((r) => r.id), { [planField(type)]: plan });
        if (v.refused.length) fail("移動", refusedWords(v.refused));
        setPicked(new Set());
        return;
      }
      const row = moving[0];
      const target = rowsIn(all, project, type, plan);
      const from = target.findIndex((r) => r.id === row.id);
      const rest = target.filter((r) => r.id !== row.id);
      let at = index ?? rest.length;
      if (from >= 0 && index !== undefined && index > from) at--;
      if (from >= 0 && at === from) return;
      const { rank, others } = rankAt(rest, at);
      const set: TicketSet = { ...(planOf(row, type) === plan ? {} : { [planField(type)]: plan }), rank };
      if (!(await saveTicket(row.id, set))) return;
      for (const o of others) await saveTicket(o.id, { rank: o.rank });
    } catch (e) {
      fail("移動", e);
    } finally {
      setBusy(false);
    }
  };
  const begin = async (p: Plan) => {
    try {
      await call("plan_save", { id: p.id, project: p.project, set: { status: "ACTIVE", ...(p.start === null ? { start: dayStart(now.value) } : {}) } });
      await reloadHome();
      say(`${p.name}を開始`);
    } catch (e) {
      fail("開始", e);
    }
  };

  if (!project) return <><Bar tabs={tabs} /><ChooseProject type={type} /></>;
  const lane = (plan: Plan | null) => {
    const own = rowsIn(all, project, type, plan?.id ?? "");
    return (
      <Lane key={plan?.id ?? ""} plan={plan} type={type} rows={own} shown={words.length ? own.filter(hit) : own} sorted={!words.length} manage={manage} picked={picked} plans={list}
        onPick={(id, on) => { const next = new Set(picked); if (on) next.add(id); else next.delete(id); setPicked(next); }}
        onDrop={(ids, at) => void move(ids, plan?.id ?? "", at)} onMove={(ids, to, at) => void move(ids, to, at)} onBegin={begin} ask={setAsked} />
    );
  };
  return (
    <>
      <Bar tabs={tabs}>
        <Input className="h-7 w-52 text-xs" value={word} placeholder="番号・題名・ラベルで絞り込み" aria-label="番号・題名・ラベルで絞り込み" onChange={(e) => setWord(e.target.value)} />
        {ended ? <Check className="text-xs" checked={withDone} onChange={setWithDone}>終了した{PLAN_WORD[type]}も表示（{ended}）</Check> : null}
        <span className="flex-1" />
        {picked.size ? (
          <span className="flex items-center gap-1.5 text-xs">
            <b>{picked.size} 件を選択</b>
            <MoveMenu label="移動先" plans={list} onMove={(to) => void move([...picked], to)} />
            <Button variant="ghost" size="xs" onClick={() => setPicked(new Set())}>解除</Button>
          </span>
        ) : null}
        {manage ? <Button size="sm" onClick={() => setAsked({ kind: "new" })}><PlusIcon />新しい{PLAN_WORD[type]}</Button> : null}
      </Bar>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(20rem,2fr)_minmax(0,3fr)] bg-page">
        <div className="min-h-0 overflow-auto border-r p-3">{lane(null)}</div>
        <div className="flex min-h-0 flex-col gap-3 overflow-auto p-3" aria-label={`${PLAN_WORD[type]}の一覧`}>
          {list.map(lane)}
          {list.length ? null : (
            <div className="m-auto flex max-w-sm flex-col items-center gap-2 text-center">
              <FlagIcon className="size-6 text-muted-foreground" />
              <Note>{type === "SPRINT" ? "スプリントなし。期間を決めて作成し、左のチケットをドラッグで追加" : "リリースなし。公開日を決めて作成し、左のチケットをドラッグで追加"}</Note>
              {manage ? <Button size="sm" variant="outline" onClick={() => setAsked({ kind: "new" })}><PlusIcon />新しい{PLAN_WORD[type]}</Button> : null}
            </div>
          )}
        </div>
      </div>
      {asked?.kind === "new" ? <PlanDialog project={project} type={type} onClose={() => setAsked(null)} /> : null}
      {asked?.kind === "edit" ? <PlanDialog project={project} type={type} plan={asked.plan} onClose={() => setAsked(null)} /> : null}
      {asked?.kind === "finish" ? <FinishDialog plan={asked.plan} onClose={() => setAsked(null)} /> : null}
      {asked?.kind === "notes" ? <NotesDialog plan={asked.plan} onClose={() => setAsked(null)} /> : null}
      {asked?.kind === "delete" ? <DeletePlanDialog plan={asked.plan} onClose={() => setAsked(null)} /> : null}
    </>
  );
}

function Bar({ tabs, children }: { tabs: ReactNode; children?: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2" role="toolbar" aria-label="計画">{tabs}{children}</div>;
}

/** 「すべてのプロジェクト」のとき: 計画はプロジェクトごとなので、選んでもらう。 */
function ChooseProject({ type }: { type: PlanType }) {
  const own = projects.value;
  return (
    <div className="m-auto flex max-w-lg flex-col items-center gap-3 p-6 text-center">
      <Note>{own.length ? `${PLAN_WORD[type]}はプロジェクトごと。プロジェクトを選択` : "プロジェクトなし。「設定」で作成"}</Note>
      <div className="flex flex-wrap justify-center gap-2">{own.map((p) => <Button key={p.id} variant="outline" onClick={() => void show("plan", p.id)}>{p.name}</Button>)}</div>
    </div>
  );
}

function MoveMenu({ label, plans: list, onMove }: { label: string; plans: Plan[]; onMove: (plan: string) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild><Button variant="outline" size="xs">{label}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end">{moveItems(list, onMove)}</DropdownMenuContent>
    </DropdownMenu>
  );
}
const moveItems = (list: Plan[], onMove: (plan: string) => void, now?: string) => [
  ...list.filter((p) => p.status !== "DONE" && p.id !== now).map((p) => <DropdownMenuItem key={p.id} onSelect={() => onMove(p.id)}>{p.name}</DropdownMenuItem>),
  now === "" ? null : <DropdownMenuItem key="" onSelect={() => onMove("")}>計画なし</DropdownMenuItem>,
];

// ---- 計画のまとまり -------------------------------------------------------------------------------------------

function Lane({ plan, type, rows: own, shown, sorted, manage, picked, plans: list, onPick, onDrop, onMove, onBegin, ask }: {
  plan: Plan | null; type: PlanType; rows: Row[]; shown: Row[]; sorted: boolean; manage: boolean; picked: ReadonlySet<string>; plans: Plan[];
  onPick: (id: string, on: boolean) => void; onDrop: (ids: string[], at?: number) => void; onMove: (ids: string[], plan: string, at?: number) => void; onBegin: (p: Plan) => void; ask: (a: Asked) => void;
}) {
  const [open, setOpen] = useState(plan?.status !== "DONE");
  const [chart, setChart] = useState(false);
  // 入れる位置（行の前。shown の番号）。null はドラッグしていない
  const [over, setOver] = useState<number | null>(null);
  const t = useMemo(() => totalOf(own), [own]);
  const closed = plan?.status === "DONE";
  const title = plan?.name ?? "計画なし";
  const left = plan?.status === "ACTIVE" ? daysLeft(plan, now.value) : null;
  const takes = (e: DragEvent) => !closed && e.dataTransfer.types.includes(DRAG);
  const place = (e: DragEvent, at: number) => {
    if (!takes(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    setOver(at);
  };
  const drop = (e: DragEvent) => {
    if (!takes(e)) return;
    e.preventDefault();
    e.stopPropagation();
    const ids = e.dataTransfer.getData(DRAG).split(" ").filter(Boolean);
    // 絞っているときは、間の見えないチケットがあるので位置は決めず最後へ
    onDrop(ids, sorted && over !== null && over < shown.length ? over : undefined);
    setOver(null);
  };
  return (
    <section aria-label={title} className={cn("rounded-lg border bg-background", over !== null && "border-primary ring-2 ring-primary/20")} onDragEnter={(e) => place(e, shown.length)} onDragOver={(e) => place(e, shown.length)}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null); }} onDrop={drop}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-2">
        <Button variant="ghost" size="icon-xs" aria-expanded={open} aria-label={open ? "閉じる" : "開く"} onClick={() => setOpen(!open)}><ChevronRightIcon className={cn("transition-transform", open && "rotate-90")} /></Button>
        <h3 className="text-sm font-semibold">{title}</h3>
        {plan ? <span className={cn("rounded px-1.5 py-0.5 text-xs", plan.status === "ACTIVE" ? "bg-accent text-primary" : "bg-muted text-muted-foreground")}>{STATUS_WORD[plan.status]}</span> : null}
        {plan ? <span className="text-xs text-muted-foreground tabular-nums">{spanWord(plan.start, plan.end)}{left !== null ? (left > 0 ? `・残り ${left} 日` : "") : ""}</span> : null}
        {left !== null && left <= 0 ? <span className="text-xs font-medium text-destructive">終了日を {1 - left} 日超過</span> : null}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" title={t.unsized ? `見積もりのないチケット: ${t.unsized} 件` : undefined}>
          {t.count} 件・見積もり <b className="font-semibold text-foreground">{hoursNumber(t.hours)}</b> 時間{t.unsized ? `（${t.unsized} 件は見積もりなし）` : ""}
        </span>
        {plan?.status === "PLANNED" && manage ? <Button size="xs" variant="outline" onClick={() => onBegin(plan)}><PlayIcon />開始</Button> : null}
        {plan?.status === "ACTIVE" && manage ? <Button size="xs" variant="outline" onClick={() => ask({ kind: "finish", plan })}>{type === "SPRINT" ? "終了…" : "公開済みに変更…"}</Button> : null}
        {plan ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`${title}の操作`}><EllipsisIcon /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {type === "RELEASE" ? <DropdownMenuItem onSelect={() => ask({ kind: "notes", plan })}><FileTextIcon />リリースノート</DropdownMenuItem> : null}
              <DropdownMenuItem onSelect={() => { setChart(!chart); setOpen(true); }}>残りの推移を{chart ? "非表示" : "表示"}</DropdownMenuItem>
              {manage ? <><DropdownMenuSeparator /><DropdownMenuItem onSelect={() => ask({ kind: "edit", plan })}>編集…</DropdownMenuItem></> : null}
              {manage && plan.status !== "ACTIVE" ? <DropdownMenuItem onSelect={() => onBegin(plan)}>{plan.status === "DONE" ? "進行中に戻す" : "開始"}</DropdownMenuItem> : null}
              {manage ? <DropdownMenuItem variant="destructive" onSelect={() => ask({ kind: "delete", plan })}>削除…</DropdownMenuItem> : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </header>
      {plan ? <Progress done={t.done} doing={t.doing} count={t.count} /> : null}
      {plan?.goal && open ? <p className="border-t px-3 py-1.5 text-xs whitespace-pre-wrap"><span className="mr-2 text-muted-foreground">ねらい</span>{plan.goal}</p> : null}
      {plan && chart && open ? <div className="border-t p-3"><Burndown plan={plan} /></div> : null}
      {open ? (
        <ul className="border-t" aria-label={`${title}のチケット`}>
          {shown.map((r, i) => (
            <Item key={r.id} row={r} type={type} line={over === i ? "above" : over === shown.length && i === shown.length - 1 ? "below" : null} picked={picked} onPick={onPick} plans={list}
              onOver={(e, after) => place(e, after ? i + 1 : i)}
              menu={<>
                {sorted && i > 0 ? <DropdownMenuItem onSelect={() => onMove([r.id], plan?.id ?? "", i - 1)}>上へ</DropdownMenuItem> : null}
                {sorted && i < shown.length - 1 ? <DropdownMenuItem onSelect={() => onMove([r.id], plan?.id ?? "", i + 2)}>下へ</DropdownMenuItem> : null}
                <DropdownMenuLabel>移動先</DropdownMenuLabel>
                {moveItems(list, (to) => onMove([r.id], to), plan?.id ?? "")}
              </>} />
          ))}
          {shown.length ? null : <li className="px-3 py-4 text-center"><Note>{own.length ? "絞り込みに該当するチケットなし" : plan ? (closed ? "チケットなし" : "ここへチケットをドラッグ") : "計画に含まれていない未完了のチケットなし"}</Note></li>}
        </ul>
      ) : null}
    </section>
  );
}

/** 完了・進行中の割合の細い棒。 */
export function Progress({ done, doing, count }: { done: number; doing: number; count: number }) {
  const pct = (n: number) => `${count ? (n / count) * 100 : 0}%`;
  return (
    <div className="mx-3 mb-2 flex h-1.5 gap-0.5 overflow-hidden rounded-full bg-muted" role="img" aria-label={`完了 ${done} 件・進行中 ${doing} 件・合計 ${count} 件`} title={`完了 ${done} 件・進行中 ${doing} 件・未着手 ${count - done - doing} 件`}>
      {done ? <span className="h-full bg-success" style={{ width: pct(done) }} /> : null}
      {doing ? <span className="h-full bg-primary/60" style={{ width: pct(doing) }} /> : null}
    </div>
  );
}

function Item({ row: r, line, picked, onPick, onOver, menu }: {
  row: Row; type: PlanType; line: "above" | "below" | null; picked: ReadonlySet<string>; plans: Plan[]; onPick: (id: string, on: boolean) => void; onOver: (e: DragEvent, after: boolean) => void; menu: ReactNode;
}) {
  const works = mayWork(r);
  const on = picked.has(r.id);
  const onRow = (e: DragEvent) => { const b = e.currentTarget.getBoundingClientRect(); onOver(e, e.clientY > b.top + b.height / 2); };
  return (
    <li className={cn("group relative flex items-center gap-2 border-b px-2 py-1.5 text-sm last:border-b-0 hover:bg-muted/50", works && "cursor-grab", on && "bg-accent")} draggable={works} data-ticket={r.no}
      onDragStart={(e) => { e.dataTransfer.setData(DRAG, (on ? [...picked] : [r.id]).join(" ")); e.dataTransfer.setData("text/plain", `${r.no} ${r.title}`); e.dataTransfer.effectAllowed = "move"; }}
      onDragEnter={onRow} onDragOver={onRow}>
      {line ? <span className={cn("pointer-events-none absolute inset-x-0 z-10 h-0.5 bg-primary", line === "above" ? "-top-px" : "-bottom-px")} /> : null}
      <Checkbox className={cn("opacity-0 group-hover:opacity-100 focus-visible:opacity-100", (on || picked.size > 0) && "opacity-100", !works && "invisible")} checked={on} aria-label={`${r.no}を選択`} onCheckedChange={(v) => onPick(r.id, v === true)} />
      <PriorityDot value={r.priority} />
      <button type="button" className="flex min-w-0 flex-1 items-baseline gap-2 text-left" onClick={() => void openTicket(r.id)}>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{r.no}</span>
        <span className={cn("overflow-hidden text-ellipsis whitespace-nowrap hover:underline", r.stateClass === "DONE" && "text-muted-foreground line-through")} title={r.title}>{r.title}</span>
      </button>
      {r.blocked ? <span className="shrink-0 text-xs text-warning" title="先に終わらせるチケットが未完了">待ち</span> : null}
      <StateBadge id={r.state} />
      <Estimate row={r} can={works} />
      <WhoDot user={r.assignee} />
      {works ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-xs" aria-label={`${r.no}の操作`} className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"><EllipsisIcon /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">{menu}</DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}

/** 見積もり（時間）。その場で直せる。 */
function Estimate({ row: r, can }: { row: Row; can: boolean }) {
  if (!can) return <span className="w-12 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{r.estimate === null ? "—" : `${hoursNumber(r.estimate)}h`}</span>;
  return (
    <CommitInput className="h-6 w-12 shrink-0 px-1 text-right text-xs tabular-nums" inputMode="decimal" aria-label={`${r.no}の見積もり（時間）`} title="見積もり（時間）" placeholder="時間" value={r.estimate ?? ""}
      onCommit={(text) => {
        const n = text.trim() === "" ? null : Number(text.normalize("NFKC"));
        if (n !== null && (!Number.isFinite(n) || n < 0)) return say("見積もりは 0 以上の数（時間）");
        if (n !== r.estimate) void saveTicket(r.id, { estimate: n });
      }} />
  );
}
