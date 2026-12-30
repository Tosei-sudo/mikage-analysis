// 画面「一覧」: 左に絞り込み、上に条件の札、下に表（見えている行だけ描く）。行を押すと右に詳細。通知もこの枠で。
import { useEffect, useMemo, useRef, type KeyboardEvent, type ReactNode } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon, DownloadIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Picker } from "@/components/pick";
import { Note } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Row } from "../api";
import { BulkBar } from "../bulk/BulkBar";
import * as m from "../model";
import { NoticesView } from "../notices/NoticesView";
import { OptionPick, PersonMark, PersonPick, PriorityMark, StateBadge, TargetText, priorityChoices } from "../parts";
import { markOfRow } from "../levels";
import { SaveSearch } from "../search/Saved";
import * as st from "../state";
import { LevelMark } from "../../app/LevelBand";
import { saveList } from "./csv";
import { FilterChips } from "./filters";
import { Sidebar } from "./Sidebar";

export function ListView() {
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <Sidebar />
      {st.screen.value === "notices" ? <NoticesView /> : <List />}
    </div>
  );
}

const ROW_H = 54;

function List() {
  const rows = st.shown.value;
  const picked = st.picked.value;
  const ids = useMemo(() => rows.filter((r) => picked.has(r.id)).map((r) => r.id), [rows, picked]);
  return (
    <section aria-label="チケットの一覧" className="@container flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <FilterChips always={["state", "kind", "assignee"]}><SaveSearch /></FilterChips>
        <span className="ml-auto flex items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums" role="status" aria-label="件数">{rows.length.toLocaleString("ja-JP")} 件</span>
          <Button variant="ghost" size="icon-sm" title="最新を取得" aria-label="最新を取得" onClick={() => void st.refresh(false)}><RefreshCwIcon /></Button>
          <Button variant="outline" size="sm" disabled={!rows.length} title="出しているチケットを CSV で保存" aria-label="CSV" onClick={() => saveList(rows)}><DownloadIcon /><span className="@max-2xl:hidden">CSV</span></Button>
        </span>
      </div>
      {ids.length ? <BulkBar ids={ids} onDone={() => { st.picked.value = new Set(); }} /> : null}
      <Table rows={rows} />
      {st.cut.value ? <Note className="border-t px-3 py-1.5">チケットが多いため、新しい 5,000 件のみ表示。ほかは検索で表示</Note> : null}
    </section>
  );
}

/**
 * 列の幅（印・番号・題名・優先度・状態・担当・期限）。詳細を開いて表が狭いとき（48rem 未満）は、題名の幅を残すため、番号は題名の下に出し、担当は出さない。
 */
const GRID = "grid gap-2 px-3 grid-cols-[2rem_minmax(0,1fr)_3.5rem_6rem_6.5rem] @3xl:grid-cols-[2rem_6.25rem_minmax(0,1fr)_4.75rem_8.25rem_3.5rem_8.5rem]";
const WIDE = "@max-3xl:hidden";
const HEADS: [m.SortKey, string, boolean?][] = [["no", "番号", true], ["title", "題名"], ["priority", "優先度"], ["state", "状態"], ["assignee", "担当", true], ["due", "期限・目標"]];

function Table({ rows }: { rows: Row[] }) {
  const box = useRef<HTMLDivElement>(null);
  const sort = st.sort.value;
  const opened = st.opened.value;
  const picked = st.picked.value;
  const subs = useChildren();
  const virtual = useVirtualizer({ count: rows.length, getScrollElement: () => box.current, estimateSize: () => ROW_H, overscan: 10 });
  const at = rows.findIndex((r) => r.id === opened);
  useEffect(() => { if (at >= 0) virtual.scrollToIndex(at, { align: "auto" }); }, [opened]);
  const allPicked = rows.length > 0 && rows.every((r) => picked.has(r.id));
  const setSort = (key: m.SortKey) => {
    st.sort.value = sort.key === key ? { key, desc: !sort.desc } : { key, desc: false };
    st.keepPrefs();
  };
  const last = useRef("");
  const pick = (r: Row, on: boolean, range: boolean) => {
    const next = new Set(picked);
    const from = range ? rows.findIndex((x) => x.id === last.current) : -1;
    const to = rows.indexOf(r);
    for (const x of from >= 0 ? rows.slice(Math.min(from, to), Math.max(from, to) + 1) : [r]) if (on) next.add(x.id); else next.delete(x.id);
    last.current = r.id;
    st.picked.value = next;
  };
  const keys = (e: KeyboardEvent) => {
    if (e.target !== e.currentTarget || !rows.length) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const i = at < 0 ? 0 : Math.max(0, Math.min(rows.length - 1, at + (e.key === "ArrowDown" ? 1 : -1)));
      void st.openTicket(rows[i].id);
    } else if (e.key === "Escape") st.closeTicket();
  };
  return (
    <div role="table" aria-label="チケット" aria-rowcount={rows.length} className="@container flex min-h-0 flex-1 flex-col text-sm">
      <div role="row" className={cn(GRID, "shrink-0 items-center border-b bg-muted/60 text-xs font-semibold text-muted-foreground")}>
        <span role="columnheader" className="py-2"><Checkbox aria-label="すべて選択" checked={allPicked ? true : picked.size ? "indeterminate" : false} onCheckedChange={(v) => { st.picked.value = v === true ? new Set(rows.map((r) => r.id)) : new Set(); }} /></span>
        {HEADS.map(([key, label, wide]) => (
          <span key={key} role="columnheader" className={cn(wide && WIDE)} aria-sort={sort.key === key ? (sort.desc ? "descending" : "ascending") : "none"}>
            <button type="button" className={cn("inline-flex items-center gap-1 py-2 hover:text-foreground", sort.key === key && "text-foreground")} title={`${label}で並べ替え`} onClick={() => setSort(key)}>
              {label}{sort.key === key ? sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" /> : null}
            </button>
          </span>
        ))}
      </div>
      <div ref={box} tabIndex={0} aria-label="チケットの行（上下のキーで移動）" onKeyDown={keys} className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:ring-inset">
        {rows.length ? (
          <div className="relative" style={{ height: virtual.getTotalSize() }}>
            {virtual.getVirtualItems().map((v) => {
              const r = rows[v.index];
              return <Line key={r.id} row={r} top={v.start} on={r.id === opened} picked={picked.has(r.id)} subs={subs.get(r.id)} onPick={(x, range) => pick(r, x, range)} />;
            })}
          </div>
        ) : <NoRows />}
      </div>
    </div>
  );
}

/** 出すチケットがないとき（一覧とかんばん）: 理由と、次にできること。 */
export function NoRows() {
  const others = st.elsewhere.value;
  const asked = Boolean(st.query.value.trim());
  const tight = asked ? Object.keys(st.filterNow.value).length > 0 : !m.sameFilter(st.filter.value, m.OPEN_ONLY);
  const text = asked ? "該当するチケットなし。言葉か条件を変更" : st.inProject.value.length ? "条件に合うチケットなし。条件を変更" : "チケットなし。「新規チケット」で作成";
  return (
    <div className="flex flex-col items-center gap-2 p-10 text-sm text-muted-foreground">
      {text}
      {others ? <Button variant="outline" size="sm" title="「すべてのプロジェクト」に切り替え" onClick={() => void st.show(st.screen.peek(), "")}>ほかのプロジェクトに {others.toLocaleString("ja-JP")} 件</Button> : null}
      {tight ? <Button variant="outline" size="sm" onClick={st.resetFilter}>{asked ? "条件を外して検索" : "条件を標準に戻す"}</Button> : null}
    </div>
  );
}

/** 親チケット → サブチケットの数と、終わった数。 */
export function useChildren(): Map<string, { all: number; done: number }> {
  const rows = st.rows.value;
  return useMemo(() => {
    const out = new Map<string, { all: number; done: number }>();
    for (const r of rows) {
      if (!r.parent) continue;
      const n = out.get(r.parent) ?? { all: 0, done: 0 };
      n.all++;
      if (r.stateClass === "DONE") n.done++;
      out.set(r.parent, n);
    }
    return out;
  }, [rows]);
}

/** 題名の下の小さな行。 */
export function subLine(r: Row, subs: { all: number; done: number } | undefined, project: boolean): string[] {
  const wait = r.blocked && r.stateClass !== "DONE" ? r.blockedBy.map((id) => st.rowOf(id)).filter((x): x is Row => Boolean(x && x.stateClass !== "DONE")).map((x) => x.no) : [];
  return [
    [project ? st.projectOf(r.project)?.name : "", st.optionOf(r.kind)?.name, st.optionOf(r.part)?.name, r.errorCode].filter(Boolean).join("・"),
    subs ? `サブ ${subs.done}/${subs.all}` : "",
    r.blocked && r.stateClass !== "DONE" ? (wait.length ? `${wait.join("・")} が先` : "先のチケット待ち") : "",
    m.APPROVAL_WORD[r.approval],
    r.sameCount ? `同じ報告 ${r.sameCount}` : "",
  ].filter(Boolean);
}

/** 押しても行を開かない欄。 */
const Hold = ({ children, className }: { children: ReactNode; className?: string }) => <span role="cell" className={cn("min-w-0", className)} onClick={(e) => e.stopPropagation()}>{children}</span>;

function Line({ row: r, top, on, picked, subs, onPick }: { row: Row; top: number; on: boolean; picked: boolean; subs?: { all: number; done: number }; onPick: (on: boolean, range: boolean) => void }) {
  const work = st.mayWork(r);
  const hit = st.query.value.trim() && st.found.value.q === st.query.value.trim() ? st.found.value.hits.get(r.id) : undefined;
  const range = useRef(false);
  const unread = r.unread ? <span className="size-1.5 shrink-0 rounded-full bg-primary" title="未読" aria-label="未読" role="img" /> : null;
  const flat = "rounded px-1 py-0.5 text-left hover:bg-muted disabled:hover:bg-transparent";
  return (
    <div role="row" data-ticket={r.no} aria-selected={on} onClick={() => void st.openTicket(r.id)}
      className={cn(GRID, "ticketRow absolute inset-x-0 cursor-pointer items-center border-b", on ? "bg-accent" : picked ? "bg-accent/50" : "hover:bg-muted/50", r.stateClass === "DONE" && "text-muted-foreground")}
      style={{ height: ROW_H, transform: `translateY(${top}px)` }}>
      <Hold><span onClickCapture={(e) => { range.current = e.shiftKey; }}><Checkbox aria-label={`${r.no} を選択`} checked={picked} onCheckedChange={(v) => onPick(v === true, range.current)} /></span></Hold>
      <span role="cell" className={cn(WIDE, "flex items-center gap-1 text-[13px] text-muted-foreground tabular-nums")}>{unread}{r.no}</span>
      <span role="cell" className="min-w-0">
        <span className="flex items-center gap-1.5">
          <span className={cn("min-w-0 overflow-hidden text-ellipsis whitespace-nowrap", r.unread ? "font-semibold" : "font-medium")} title={r.title}>{r.title}</span>
          <LevelMark level={markOfRow(r)} />
        </span>
        <span className="flex gap-3 overflow-hidden text-xs whitespace-nowrap text-muted-foreground">
          <span className="flex shrink-0 items-center gap-1 tabular-nums @3xl:hidden">{unread}{r.no}</span>
          {hit && hit.where !== "title" ? <span className="overflow-hidden text-ellipsis" title={hit.text}>{hit.where === "body" ? "内容" : "コメント"}: {hit.text}</span>
            : <>{subLine(r, subs, !st.project.value).map((x, i) => <span key={i} className={i ? "shrink-0" : "min-w-20 overflow-hidden text-ellipsis"}>{x}</span>)}{r.labels.map((x) => <span key={x} className="shrink-0 rounded bg-muted px-1.5 text-[11px]">{x}</span>)}</>}
        </span>
      </span>
      <Hold>
        <Picker label="優先度" choices={priorityChoices} value={[r.priority]} disabled={!work} onChange={([v]) => void st.saveTicket(r.id, { priority: v as Row["priority"] })}>
          <button type="button" className={flat}><PriorityMark value={r.priority} /></button>
        </Picker>
      </Hold>
      <Hold>
        <OptionPick project={r.project} type="STATE" label="状態" value={r.state} ids={st.movesFor(r).map((o) => o.id)} disabled={!work} onChange={(v) => { if (v !== r.state) void st.saveTicket(r.id, { state: v }); }}>
          <button type="button" className="flex max-w-full rounded hover:opacity-80 disabled:hover:opacity-100"><StateBadge id={r.state} /></button>
        </OptionPick>
      </Hold>
      <Hold className={WIDE}>
        <PersonPick value={r.assignee} project={r.project} disabled={!work} onChange={(v) => { if (v !== r.assignee) void st.saveTicket(r.id, { assignee: v }); }}>
          <button type="button" className={cn(flat, "text-xs")}><PersonMark user={r.assignee} /></button>
        </PersonPick>
      </Hold>
      <span role="cell" className="overflow-hidden text-[13px] text-ellipsis"><TargetText row={r} /></span>
    </div>
  );
}
