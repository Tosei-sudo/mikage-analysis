// 「記録の付け直し」の条件の札: 押すと、その場で選び直す。「＋ 条件」で足す。変えると、すぐ下の一覧を聞き直す。
import { type ReactNode, useState } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Check, FieldRow, Note, Notice, Problem } from "@/components/app";
import { type Choice, PickList } from "@/components/pick";
import { dayField, dayValue } from "../tickets/model";
import * as ms from "./merges";
import * as m from "./model";
import type { Value } from "./relabel-api";
import * as rm from "./relabel-model";
import * as r from "./relabel";
import * as st from "./state";

export function Conditions() {
  const c = r.conds.value;
  const editing = r.editing.value;
  // （SQL の結果は、SQL の画面から渡す）
  const left = rm.KEYS.filter((k) => k !== "records" && !rm.has(c, k) && k !== editing);
  const { error, again } = r.options;
  return (
    <div role="group" aria-label="条件" className="flex flex-wrap items-center gap-1.5 border-b px-3 py-2">
      <Tabs value={r.what.value} onValueChange={(v) => r.turnTo(v as rm.What)} className="mr-1.5">
        <TabsList aria-label="付け直す対象">{(Object.keys(rm.KIND_OF) as rm.What[]).map((k) => <TabsTrigger key={k} value={k}>{rm.KIND_OF[k].label}</TabsTrigger>)}</TabsList>
      </Tabs>
      {rm.KEYS.filter((k) => rm.has(c, k) || k === editing).map((k) => <Tag key={k} k={k} />)}
      {left.length ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="sm"><PlusIcon />条件</Button></DropdownMenuTrigger>
          {/* 閉じたあとのフォーカスは、開いた札の中へ */}
          <DropdownMenuContent align="start" onCloseAutoFocus={(e) => { if (r.editing.peek()) e.preventDefault(); }}>
            {left.map((k) => <DropdownMenuItem key={k} onSelect={() => r.edit(k)}>{rm.LABEL[k]}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {r.wrong.value ? <Notice tone="warn" className="w-full">{r.wrong.value}</Notice> : null}
      {error.value ? <Problem className="w-full">条件の候補の取得に失敗: {error.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={again}>再試行</Button></Problem> : null}
    </div>
  );
}

const WIDE = new Set<rm.Key>(["classes", "areas"]);
function Tag({ k }: { k: rm.Key }) {
  const c = r.conds.value;
  const on = rm.has(c, k);
  const label = rm.LABEL[k];
  const Editor = EDITORS[k];
  return (
    <Popover open={r.editing.value === k} onOpenChange={(open) => r.edit(open ? k : "")}>
      <span className="condTag inline-flex h-8 max-w-full items-center overflow-hidden rounded-md border border-primary/25 bg-accent/60 text-sm">
        <PopoverTrigger asChild>
          <button type="button" className="flex min-w-0 items-baseline gap-1.5 py-1 pr-1.5 pl-2.5 hover:underline focus-visible:-outline-offset-2">
            <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
            <span className="overflow-hidden text-ellipsis whitespace-nowrap">{on ? rm.wordsOfCond(c, k, st.tree.value) : "…"}</span>
          </button>
        </PopoverTrigger>
        <button type="button" aria-label={`${label}の条件を解除`} className="grid h-full w-6 shrink-0 place-items-center text-muted-foreground hover:text-foreground focus-visible:-outline-offset-2" onClick={() => r.drop(k)}><XIcon className="size-3.5" /></button>
      </span>
      <PopoverContent align="start" aria-label={`${label}の条件`} className={WIDE.has(k) ? "w-96 p-2" : "w-72 p-2"}><Editor /></PopoverContent>
    </Popover>
  );
}

// ---- 札の中身 --------------------------------------------------------------------------------------------------

/** 候補の 1 行: 名前（道筋は薄く）と、その記録の数。 */
function Row({ name, rows, note }: { name: string; rows?: number; note?: string }) {
  const at = name.lastIndexOf(" › ") + 1;
  return (
    <span className="flex items-baseline gap-2" title={name}>
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{at ? <span className="text-xs text-muted-foreground">{name.slice(0, at + 2)}</span> : null}{at ? name.slice(at + 2) : name}</span>
      {note ? <span className="shrink-0 text-xs text-muted-foreground">{note}</span> : null}
      {rows === undefined ? null : <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{m.count(rows)}</span>}
    </span>
  );
}

function Classes() {
  const c = r.conds.value;
  // 記録の数は、下の分類も合わせるかに合わせる
  const rows = new Map(st.home.value!.classes.map((x) => [x.id, c.below ? x.below : x.rows]));
  const choices: Choice[] = r.classList.value.map((n) => ({ value: n.id, label: n.say, words: n.aliases.join(" "), show: <Row name={n.say} rows={rows.get(n.id)} /> }));
  return (
    <>
      <PickList label="分類" multi search choices={choices} value={c.classes} onChange={(classes) => r.put({ classes })} />
      <Check checked={c.below} onChange={(below) => r.put({ below })} className="mt-1 w-full border-t px-2 pt-2">選択した分類の下の分類も含む</Check>
    </>
  );
}

function Activities() {
  const { value, error, again } = ms.wordList;
  if (error.value && !value.value) return <Problem>活動の取得に失敗: {error.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={again}>再試行</Button></Problem>;
  if (!value.value) return <Spinner className="m-3" />;
  const words = m.wordsIn(value.value.activities, "");
  const used = words.filter((w) => w.rows);
  const list = (used.length ? used : words).sort((a, b) => b.rows - a.rows).map((w): Choice => ({ value: w.id, label: w.name, show: <Row name={w.name} rows={w.rows} /> }));
  return <PickList label="活動" multi choices={[{ value: "", label: rm.EMPTY.activities! }, ...list]} value={r.conds.value.activities} onChange={(activities) => r.put({ activities })} />;
}

/** 打ち終えていない年（「0002」）。 */
const EARLY = Date.UTC(1900, 0, 1);
/** 日付の欄（正しい日付になったら、すぐ使う。打ちかけの間は前のまま）。 */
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
function Time() {
  const c = r.conds.value;
  return (
    <>
      <FieldRow label="開始" labelWidth="3.5rem"><Day label="撮像日時の開始" value={c.from} onChange={(from) => r.put({ from })} /></FieldRow>
      <FieldRow label="終了" labelWidth="3.5rem"><Day label="撮像日時の終了" end value={c.to} onChange={(to) => r.put({ to })} /></FieldRow>
      <Note className="px-0.5 pt-1">撮像日時のない記録は、記録日時で絞り込み</Note>
    </>
  );
}

function Metres({ label, value, onChange }: { label: string; value: number | null; onChange: (v: number | null) => void }) {
  const [text, setText] = useState(value === null ? "" : String(value));
  return (
    <Input type="number" min={0} step="any" aria-label={label} className="h-8 w-28" value={text} onChange={(e) => {
      setText(e.target.value);
      if (!e.target.validity.badInput) onChange(e.target.value ? Math.max(0, Number(e.target.value)) : null);
    }} />
  );
}
function Length() {
  const c = r.conds.value;
  return (
    <>
      <FieldRow label="以上" labelWidth="3.5rem"><Metres label="長さの下限（m）" value={c.min} onChange={(min) => r.put({ min })} />m</FieldRow>
      <FieldRow label="以下" labelWidth="3.5rem"><Metres label="長さの上限（m）" value={c.max} onChange={(max) => r.put({ max })} />m</FieldRow>
    </>
  );
}

function Words() {
  return (
    <>
      <Input autoFocus aria-label="文字の条件" placeholder="対象物の名前・備考" value={r.conds.value.text} maxLength={200}
        onChange={(e) => r.put({ text: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) r.edit(""); }} />
      <Note className="px-0.5 pt-1">空白で区切ると、すべての語を含むもの</Note>
    </>
  );
}

function Areas() {
  const { value } = r.options;
  if (!value.value) return <Spinner className="m-3" />;
  const choices = [...r.areas.value].map(([key, a]): Choice => ({ value: key, label: a.name, words: a.kind, show: <Row name={a.name} note={a.kind} /> }));
  if (!choices.length) return <Note className="p-1">地名・関心地域の登録なし</Note>;
  return <PickList label="地域" multi choices={choices} value={r.conds.value.areas} onChange={(areas) => r.put({ areas })} />;
}

/** 記録に書いてある値から選ぶ（衛星・記録者・確度）。 */
function valuesOf(k: "satellites" | "observers" | "confidences"): () => ReactNode {
  return function Values() {
    const v = r.options.value.value;
    if (!v) return <Spinner className="m-3" />;
    const choices = v[k].map((x: Value): Choice => { const name = x.name || rm.EMPTY[k]!; return { value: x.name, label: name, show: <Row name={name} rows={x.rows} /> }; });
    if (!choices.length) return <Note className="p-1">{v.why ? `${rm.LABEL[k]}の一覧なし: ${v.why}` : `${rm.LABEL[k]}を記入した記録なし`}</Note>;
    return <PickList label={rm.LABEL[k]} multi choices={choices} value={r.conds.value[k]} onChange={(list) => r.put({ [k]: list })} />;
  };
}

function Handed() {
  return <Note className="p-1">「SQL・地図」の結果から渡した記録 {m.count(r.conds.value.records.length)} 件。他の条件を追加すると、この中から絞り込み。ページを再読み込みすると、この条件は解除</Note>;
}

const EDITORS: Record<rm.Key, () => ReactNode> = {
  records: Handed,
  classes: Classes, activities: Activities, time: Time, areas: Areas, length: Length, text: Words,
  satellites: valuesOf("satellites"), observers: valuesOf("observers"), confidences: valuesOf("confidences"),
};
