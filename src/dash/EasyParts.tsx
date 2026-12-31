// かんたんに使う部品: 期間の切り替え・データから提案・条件の組・元の記録の窓。
import { useEffect, useMemo, useState } from "react";
import { BookmarkIcon, CalendarRangeIcon, DownloadIcon, XIcon } from "lucide-react";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { FieldRow, Note, Notice } from "@/components/app";
import { csvText } from "../sql/csv";
import { fileStamp, safeName, saveCsv } from "../export/save";
import { ResultTable } from "../ui/sql/ResultTable";
import { useHalfDay } from "../ui/half-day";
import { KIND_LABEL } from "./model";
import { PERIODS, periodLabel, periodRange } from "./period";
import type { Suggestion } from "./suggest";
import * as st from "./state";
import { dataSource } from "./used";

// ---- 期間の切り替え ------------------------------------------------------------------------------------

/** 上の欄の「期間 すべて・今日・7 日・30 日…・期間を指定」（データのパネルを、データごとの日時の列で絞る）。 */
export function PeriodBar() {
  const v = st.period.value;
  const [lo, setLo] = useState("");
  const [hi, setHi] = useState("");
  const [open, setOpen] = useState(false);
  const { half, box } = useHalfDay();
  useEffect(() => {
    if (!open) return;
    const [a, b] = periodRange(v);
    setLo(a);
    setHi(b);
  }, [open, v]);
  if (!v) return null;
  const custom = !PERIODS.some(([k]) => k === v);
  return (
    <div className="dashPeriod flex flex-wrap items-center gap-1.5 border-b bg-muted/40 px-4 py-1.5" role="group" aria-label="期間">
      <span className="mr-1 text-xs font-semibold text-muted-foreground">期間</span>
      {PERIODS.map(([k, label]) => (
        <Button key={k} size="xs" variant={v === k ? "default" : "outline"} aria-pressed={v === k} onClick={() => st.setPeriod(k)}>{label}</Button>
      ))}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button size="xs" variant={custom ? "default" : "outline"} aria-pressed={custom}><CalendarRangeIcon />{custom ? periodLabel(v) : "期間を指定…"}</Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="flex w-auto flex-col gap-2 p-3" {...box}>
          <div className="flex items-center gap-1.5 text-xs">
            <Input type="date" className="h-7 w-36 text-xs" value={lo} aria-label="期間の開始" onChange={(e) => setLo(e.target.value)} />〜
            <Input type="date" className="h-7 w-36 text-xs" value={hi} aria-label="期間の終了" onChange={(e) => setHi(e.target.value)} />
          </div>
          {half ? <Note className="text-destructive">{half}</Note> : null}
          <Button size="xs" className="self-end" disabled={(!lo && !hi) || Boolean(half)} onClick={() => { st.setPeriod(`${lo}~${hi}`); setOpen(false); }}>この期間</Button>
        </PopoverContent>
      </Popover>
      <Note className="ml-1">データのパネルを、データごとの日時の列で絞り込み</Note>
    </div>
  );
}

// ---- データから提案 ------------------------------------------------------------------------------------

export function SuggestDialog() {
  const open = st.suggestOpen.value;
  const names = st.layout.value.data.map((d) => d.name);
  const [data, setData] = useState("");
  const [on, setOn] = useState<Set<string>>(new Set());
  const loaded = st.dataResults.value[data]?.state === "done";
  const list = useMemo<Suggestion[]>(() => (open && data && loaded ? st.suggestionsFor(data) : []), [open, data, loaded]);
  useEffect(() => { if (open) setData((d) => (names.includes(d) ? d : names[0] ?? "")); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setOn(new Set(list.filter((x) => x.on && !(x.kind === "period" && st.layout.peek().period)).map((x) => x.key))), [list]);
  if (!open) return null;
  const close = () => { st.suggestOpen.value = false; };
  const toggle = (k: string) => {
    const next = new Set(on);
    if (next.has(k)) next.delete(k);
    else next.add(k);
    setOn(next);
  };
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>データから提案</DialogTitle>
          <DialogDescription>データの列（日時・種類・数・位置）から作成可能なパネル。選択して「追加」（SQL は不要。追加後に「編集…」で変更可能）</DialogDescription>
        </DialogHeader>
        {!names.length ? <Notice tone="warn">データなし（上の「データ…」で追加）</Notice> : (
          <div className="flex flex-col gap-2">
            {names.length > 1 ? (
              <FieldRow label="データ">
                <NativeSelect size="sm" value={data} aria-label="提案の元のデータ" onChange={(e) => setData(e.target.value)}>
                  {names.map((n) => <NativeSelectOption key={n} value={n}>{n}</NativeSelectOption>)}
                </NativeSelect>
              </FieldRow>
            ) : null}
            {!loaded ? <Note>データ「{data}」の読み込み待ち</Note> : null}
            <ul className="suggestList flex flex-col gap-1">
              {list.map((x) => {
                const done = x.kind === "period" && Boolean(st.layout.value.period);
                return (
                  <li key={x.key}>
                    <label className={cn("flex cursor-pointer items-start gap-2 rounded-md border p-2 hover:bg-accent/40", done && "opacity-60")}>
                      <Checkbox checked={on.has(x.key)} disabled={done} onCheckedChange={() => toggle(x.key)} aria-label={x.title} className="mt-0.5" />
                      <span className="flex min-w-0 flex-col">
                        <span className="text-sm font-medium">{x.title}<span className="ml-1.5 text-xs font-normal text-muted-foreground">{x.kind === "period" ? "上の欄" : x.kind === "selector" ? "条件（上の欄）" : KIND_LABEL[x.kind]}</span></span>
                        <span className="text-xs text-muted-foreground">{done ? "表示中" : x.why}</span>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={close}>取消</Button>
          <Button id="suggestApply" disabled={!on.size} onClick={() => { st.addSuggestions(data, list.filter((x) => on.has(x.key))); close(); }}>追加（{on.size}）</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- 条件の組 ----------------------------------------------------------------------------------------

/** 上の欄の「条件の組」（当てはめる・名前を付けて残す）。 */
export function BookmarksMenu() {
  const saved = st.layout.value.bookmarks ?? [];
  const session = st.sessionMarks.value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button id="dashMarks" variant="outline" size="sm" title="名前を付けた共通の条件・選択・期間の切り替え"><BookmarkIcon />条件の組</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        {saved.length || session.length ? null : <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">条件の組なし</DropdownMenuLabel>}
        {saved.map((b) => <DropdownMenuItem key={`s:${b.name}`} onSelect={() => st.applyBookmark(b)}>{b.name}</DropdownMenuItem>)}
        {session.length ? (
          <>
            {saved.length ? <DropdownMenuSeparator /> : null}
            <DropdownMenuLabel className="text-xs text-muted-foreground">この画面のみ</DropdownMenuLabel>
            {session.map((b) => <DropdownMenuItem key={`t:${b.name}`} onSelect={() => st.applyBookmark(b)}>{b.name}</DropdownMenuItem>)}
          </>
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => { st.bookmarksOpen.value = true; }}>現在の条件に名前を付ける・整理…</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function BookmarksDialog() {
  const open = st.bookmarksOpen.value;
  const [name, setName] = useState("");
  useEffect(() => { if (open) setName(""); }, [open]);
  if (!open) return null;
  const editing = st.editing.value;
  const saved = st.layout.value.bookmarks ?? [];
  const session = st.sessionMarks.value;
  const close = () => { st.bookmarksOpen.value = false; };
  const now = [
    ...Object.entries(st.values.value).filter(([, v]) => v !== "").map(([k, v]) => `:${k} = ${v}`),
    ...st.selections.value.map((x) => x.label),
    ...(st.period.value && st.period.value !== "all" ? [`期間 ${periodLabel(st.period.value)}`] : []),
  ];
  const add = () => {
    st.addBookmark(name);
    setName("");
  };
  const row = (label: string, onRemove?: () => void) => (
    <li key={label} className="flex items-center gap-1.5 text-sm">
      <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{label}</span>
      {onRemove ? <Button variant="ghost" size="icon-xs" aria-label={`条件の組「${label}」を削除`} onClick={onRemove}><XIcon /></Button> : null}
    </li>
  );
  return (
    <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>条件の組</DialogTitle>
          <DialogDescription>{editing ? "現在の共通の条件・選択・期間に名前を付けて、このダッシュボードに登録（保存すると全員に反映）" : "現在の共通の条件・選択・期間に名前を付ける（この画面を閉じるまで有効。全員への登録は、作成者が編集で実行）"}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          <Note>現在の条件: {now.length ? now.join("・") : "なし（すべて）"}</Note>
          <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (name.trim()) add(); }}>
            <Input className="h-8" value={name} placeholder="名前（例: 横須賀・貨物船・今月）" aria-label="条件の組の名前" onChange={(e) => setName(e.target.value)} autoFocus />
            <Button type="submit" size="sm" disabled={!name.trim()}>名前を付ける</Button>
          </form>
          {saved.length ? (
            <section>
              <h3 className="text-xs font-semibold text-muted-foreground">このダッシュボードの条件の組</h3>
              <ul className="flex flex-col">{saved.map((b) => row(b.name, editing ? () => st.removeBookmark(b.name, false) : undefined))}</ul>
            </section>
          ) : null}
          {session.length ? (
            <section>
              <h3 className="text-xs font-semibold text-muted-foreground">この画面のみ</h3>
              <ul className="flex flex-col">{session.map((b) => row(b.name, () => st.removeBookmark(b.name, true)))}</ul>
            </section>
          ) : null}
        </div>
        <DialogFooter><Button onClick={close}>閉じる</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- 元の記録 ----------------------------------------------------------------------------------------

const cmp = (a: SqlValue, b: SqlValue) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  if (typeof a === "number" && typeof b === "number") return a - b;
  return String(a).localeCompare(String(b), "ja");
};

export function RecordsDialog() {
  const v = st.records.value;
  const a = v?.answer;
  const [sort, setSort] = useState<[number, 1 | -1] | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  useEffect(() => { setSort(null); setSelected(new Set()); }, [v]);
  const view = useMemo(() => {
    const order = a ? a.rows.map((_r, i) => i) : [];
    if (a && sort) order.sort((i, j) => cmp(a.rows[i][sort[0]], a.rows[j][sort[0]]) * sort[1]);
    return order;
  }, [a, sort]);
  if (!v || !a) return null;
  const close = () => { st.records.value = null; };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="dashRecords flex h-[80vh] flex-col sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{v.title}</DialogTitle>
          <DialogDescription>{v.note}{a.cut ? "・結果が多いため一部のみ" : ""}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col">
          <ResultTable columns={a.columns} rows={a.rows} view={view} selected={selected} sort={sort} onSort={setSort}
            onSelect={(rows, add) => setSelected(new Set(add ? [...selected, ...rows] : rows))} />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => saveCsv(`${safeName(v.title)}_${fileStamp()}.csv`, csvText(a.columns, a.rows), dataSource(v.data, a.rows.length))}><DownloadIcon />CSV で保存</Button>
          <Button onClick={close}>閉じる</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
