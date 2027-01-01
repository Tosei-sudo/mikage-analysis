// 「外形の入力」の上の欄: 条件（押して選び直すと、すぐ一覧を聞き直す）と、残り・後回し・今日の入力の数。
import { useState, type ReactNode } from "react";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { FieldRow, Note } from "@/components/app";
import { type Choice, PickList } from "@/components/pick";
import { cn } from "@/lib/utils";
import { count, shown } from "../manage/model";
import { dayField, dayValue } from "../tickets/model";
import type { Value, Where } from "./api";
import * as m from "./model";
import * as st from "./state";

/** 条件 1 つ: 名前と今の値。押すと選ぶ欄、× で解除。 */
function Cond({ label, value, clear, wide, children }: { label: string; value: string; clear?: () => void; wide?: boolean; children: ReactNode }) {
  return (
    <Popover>
      <span className={cn("outlineCond inline-flex h-8 max-w-72 items-center overflow-hidden rounded-md border text-sm", clear && "border-primary/25 bg-accent/60")}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`${label}: ${value}`} className="flex h-full min-w-0 items-center gap-1.5 px-2.5 hover:bg-accent focus-visible:-outline-offset-2">
            <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
            <span className={cn("overflow-hidden text-ellipsis whitespace-nowrap", !clear && "text-muted-foreground")}>{value}</span>
          </button>
        </PopoverTrigger>
        {clear ? <button type="button" aria-label={`${label}の条件を解除`} className="grid h-full w-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2" onClick={clear}><XIcon className="size-3.5" /></button> : null}
      </span>
      <PopoverContent align="start" aria-label={`${label}の条件`} className={cn("p-2", wide ? "w-96" : "w-72")}>{children}</PopoverContent>
    </Popover>
  );
}
function Row({ name, rows, note }: { name: string; rows?: number; note?: string }) {
  return (
    <span className="flex items-baseline gap-2" title={name}>
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>
      {note ? <span className="shrink-0 text-xs text-muted-foreground">{note}</span> : null}
      {rows === undefined ? null : <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count(rows)}</span>}
    </span>
  );
}
const ALL = "すべて";
const few = (names: string[]): string => (names.length > 2 ? `${names[0]} ほか ${names.length - 1}` : names.join("・"));

/** 打ち終えていない年（「0002」）。 */
const EARLY = Date.UTC(1900, 0, 1);
function Day({ label, value, end = false, onChange }: { label: string; value: number | null; end?: boolean; onChange: (ms: number | null) => void }) {
  const [text, setText] = useState(dayField(value));
  return (
    <Input type="date" max="9999-12-31" aria-label={label} className="h-8 w-40" value={text} onChange={(e) => {
      setText(e.target.value);
      const at = dayValue(e.target.value, end);
      if (at !== null && at > EARLY) onChange(at);
      else if (!e.target.value && !e.target.validity.badInput) onChange(null);
    }} />
  );
}
const EMPTY: Record<"satellites" | "observers", string> = { satellites: "衛星の記入なし", observers: "記録者の記入なし" };
function Values({ label, of, role }: { label: string; of: Value[] | undefined; role: "satellites" | "observers" }) {
  if (!of) return <Spinner className="m-3" />;
  // 選んでいるものは、もう記録がなくても出す（外せるように）
  const list = [...of, ...st.where.value[role].filter((n) => !of.some((v) => v.name === n)).map((name) => ({ name, rows: 0 }))];
  if (!list.length) return <Note className="p-1">該当なし</Note>;
  return <PickList label={label} multi value={st.where.value[role]} onChange={(v) => st.put({ [role]: v })}
    choices={list.map((v): Choice => ({ value: v.name, label: v.name || EMPTY[role], show: <Row name={v.name || EMPTY[role]} rows={v.rows} /> }))} />;
}
function Kinds() {
  const c = st.choices.value;
  if (!c) return <Spinner className="m-3" />;
  const rows = m.belowToo(c.kinds);
  const names = [...new Set([...rows.keys(), ...st.where.value.kinds])].filter((k) => rows.get(k) || st.where.value.kinds.includes(k));
  if (!names.length) return <Note className="p-1">該当なし</Note>;
  return (
    <>
      <PickList label="分類" multi search value={st.where.value.kinds} onChange={(kinds) => st.put({ kinds })}
        choices={names.map((k): Choice => ({ value: k, label: shown(k), show: <Row name={shown(k)} rows={rows.get(k) ?? 0} /> }))} />
      <Note className="mt-1 border-t px-2 pt-2">選択した分類の下の分類も含む</Note>
    </>
  );
}
function Areas() {
  const c = st.choices.value;
  if (!c) return <Spinner className="m-3" />;
  if (!c.areas.length) return <Note className="p-1">地名・関心地域の登録なし</Note>;
  const now = st.where.value.area;
  return <PickList label="地域" value={now ? [now] : []} onChange={([id]) => st.put({ area: id === now ? "" : id })}
    choices={c.areas.map((a): Choice => ({ value: a.id, label: a.name, words: a.kind, show: <Row name={a.name} note={a.kind} /> }))} />;
}
const daysOf = (w: Where): string => (w.from === null && w.to === null ? ALL : `${dayField(w.from).replaceAll("-", "/")} ～ ${dayField(w.to).replaceAll("-", "/")}`);

export function Conditions() {
  const w = st.where.value;
  const c = st.choices.value;
  const [points, days] = [w.points, [w.from, w.to]];
  const unread = st.unread.value;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 border-b px-3 py-2">
      <div role="group" aria-label="条件" className="flex flex-wrap items-center gap-1.5">
        <Cond label="対象" value={points.map((n) => `${n} 点`).join("・")} clear={points.length < 2 ? () => st.put({ points: [1, 2] }) : undefined}>
          <PickList label="対象" multi value={points.map(String)} onChange={(v) => { if (v.length) st.put({ points: v.map(Number).sort() }); }}
            choices={m.POINTS.map(([n, label]) => ({ value: String(n), label }))} />
        </Cond>
        <Cond wide label="分類" value={few(w.kinds.map(shown)) || ALL} clear={w.kinds.length ? () => st.put({ kinds: [] }) : undefined}><Kinds /></Cond>
        <Cond label="撮像日" value={daysOf(w)} clear={days.some((d) => d !== null) ? () => st.put({ from: null, to: null }) : undefined}>
          <FieldRow label="開始" labelWidth="3.5rem"><Day label="撮像日の開始" value={w.from} onChange={(from) => st.put({ from })} /></FieldRow>
          <FieldRow label="終了" labelWidth="3.5rem"><Day label="撮像日の終了" end value={w.to} onChange={(to) => st.put({ to })} /></FieldRow>
        </Cond>
        <Cond label="衛星" value={few(w.satellites.map((n) => n || EMPTY.satellites)) || ALL} clear={w.satellites.length ? () => st.put({ satellites: [] }) : undefined}><Values label="衛星" role="satellites" of={c?.satellites} /></Cond>
        <Cond wide label="地域" value={w.area ? c?.areas.find((a) => a.id === w.area)?.name ?? "…" : ALL} clear={w.area ? () => st.put({ area: "" }) : undefined}><Areas /></Cond>
        <Cond label="記録者" value={few(w.observers.map((n) => n || EMPTY.observers)) || ALL} clear={w.observers.length ? () => st.put({ observers: [] }) : undefined}><Values label="記録者" role="observers" of={c?.observers} /></Cond>
        <Button variant="ghost" size="icon-sm" title="一覧を更新" aria-label="一覧を更新" onClick={st.refresh}><RefreshCwIcon className={cn(st.listing.value && "animate-spin")} /></Button>
      </div>
      <div className="outlineCounts ml-auto flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground tabular-nums">
        {unread.length ? <Popover>
          <PopoverTrigger asChild><Button variant="link" size="sm" className="outlineUnread h-auto p-0 text-sm text-warning">画像なし {count(unread.length)} 件</Button></PopoverTrigger>
          <PopoverContent align="end" aria-label="画像を読み込めない記録" className="w-96 p-3">
            <p className="text-sm">この PC で画像を読み込めないため、自動で飛ばした記録</p>
            <ul className="my-2 max-h-48 overflow-auto text-xs text-muted-foreground">
              {[...new Map(unread.map((e) => [e.r.imageId, e])).values()].slice(0, 30).map((e) => <li key={e.n} className="py-0.5 [overflow-wrap:anywhere]"><b>{e.r.imageName || e.r.imageId}</b>: {e.why}</li>)}
            </ul>
            <Button variant="outline" size="sm" onClick={st.retryImages}>もう一度読み込む</Button>
          </PopoverContent>
        </Popover> : null}
        {st.off.value ? <span className="outlineOff">後回し {count(st.off.value)} 件<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={() => void st.recall()}>戻す</Button></span> : null}
        <span className="outlineLeft">残り <b className="text-base text-foreground">{count(Math.max(0, st.total.value))}</b> 件</span>
        <span className="outlineToday">今日の入力 <b className="text-base text-foreground">{count(st.today.value)}</b> 件</span>
      </div>
    </div>
  );
}
