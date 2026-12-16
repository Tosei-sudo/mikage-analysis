// ダッシュボードの画面: 一覧（自分の・全員の）と、開いたダッシュボード（12 列の格子に並べたパネル、共通の条件、編集）。
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  ArrowLeftIcon, CopyIcon, EllipsisIcon, ExpandIcon, LinkIcon, PencilIcon, PlusIcon, RefreshCwIcon, SettingsIcon, ShrinkIcon, XIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Bar, Note, Notice } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { status } from "../core/esri.js";
import { timeText } from "../core/zone";
import { COLS, KIND_LABEL, PANEL_KINDS, REFRESH_MINUTES, ROW_PX, compact, gridRows, type Panel } from "./model";
import * as st from "./state";
import { ChartBody, MapBody, NumberBody, TableBody, TextBody } from "./Panels";
import { AddDialog, PanelEditor, SettingsDialog } from "./Editor";

const GAP = 8;

function when(ms: number | null): string {
  return ms ? timeText(ms) : "";
}

// ---- 一覧 -----------------------------------------------------------------------------------------

function List() {
  const l = st.listing.value;
  const items = st.listed.value;
  return (
    <div className="dashList mx-auto flex w-full max-w-5xl flex-col gap-3 overflow-auto p-4">
      <Bar>
        <h2 className="mr-2 text-base font-semibold">ダッシュボード</h2>
        <Tabs value={st.listTab.value} onValueChange={(v) => { st.listTab.value = v as "mine" | "all"; }}>
          <TabsList aria-label="一覧">
            <TabsTrigger value="mine" className="px-3">自分の</TabsTrigger>
            <TabsTrigger value="all" className="px-3">全員の</TabsTrigger>
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        <Button variant="outline" size="sm" onClick={() => void st.loadList()} disabled={st.listBusy.value}><RefreshCwIcon className={cn(st.listBusy.value && "animate-spin")} />一覧を更新</Button>
        {l && !l.readOnly && l.ready ? <Button id="dashNew" size="sm" onClick={() => st.create()}><PlusIcon />新しいダッシュボード</Button> : null}
      </Bar>
      {st.listError.value ? <Notice tone="bad">{st.listError.value}</Notice> : null}
      {st.openError.value ? <Notice tone="bad">{st.openError.value}</Notice> : null}
      {l && !l.ready ? <Notice tone="warn">{l.why}</Notice> : null}
      {l?.readOnly && l.ready ? <Notice>設定ファイルを開いて使うときは、共有のダッシュボードの表示のみ（作成・編集は MIKAGE の「統合データ分析（ブラウザ）」から）</Notice> : null}
      {l && l.ready && !items.length ? (
        <Note className="py-6 text-center">{st.listTab.value === "mine" ? "自分のダッシュボードなし。「新しいダッシュボード」か、SQL の結果の「ダッシュボードに追加」で作成" : "ダッシュボードなし"}</Note>
      ) : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
        {items.map((it) => (
          <li key={it.id}>
            <button type="button" className="dashItem flex h-full w-full flex-col gap-1 rounded-lg border bg-card p-3 text-left shadow-xs transition-colors hover:border-primary/50 hover:bg-accent/40"
              onClick={() => void st.open(it.id)}>
              <span className="font-semibold">{it.title}</span>
              {it.description ? <span className="line-clamp-2 text-xs text-muted-foreground">{it.description}</span> : null}
              <span className="mt-auto flex flex-wrap items-center gap-1.5 pt-1 text-xs text-muted-foreground">
                <span>{it.owner || "作成者不明"}</span>
                {it.updated ? <span>· {when(it.updated)}</span> : null}
                {it.mine && !it.shared ? <Badge variant="outline">自分のみ</Badge> : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---- 共通の条件 --------------------------------------------------------------------------------------

function Params() {
  const params = st.params.value;
  const values = st.values.value;
  const [draft, setDraft] = useState<Record<string, string>>({});
  useEffect(() => setDraft({}), [values]);
  if (!params.length) return null;
  const apply = () => {
    if (Object.keys(draft).length) st.setValues(draft);
  };
  return (
    <form className="dashParams flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-muted/40 px-4 py-2" onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <span className="text-xs font-semibold text-muted-foreground">共通の条件</span>
      {params.map(({ name }) => {
        const v = draft[name] ?? values[name] ?? "";
        return (
          <label key={name} className="inline-flex items-center gap-1 text-xs">
            <span className="font-mono text-muted-foreground">:{name}</span>
            <Input className="h-7 w-36 text-xs" value={v} aria-label={`:${name} の値`} onChange={(e) => setDraft({ ...draft, [name]: e.target.value })} onBlur={apply} />
            {values[name] ? <Button type="button" variant="ghost" size="icon-xs" title="値を消す" aria-label={`:${name} の値を消す`} onClick={() => st.setValues({ [name]: "" })}><XIcon /></Button> : null}
          </label>
        );
      })}
      <Button type="submit" variant="outline" size="xs">反映</Button>
    </form>
  );
}

// ---- パネル ----------------------------------------------------------------------------------------

function PanelMenu({ p }: { p: Panel }) {
  const editing = st.editing.value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" aria-label={`パネル「${p.title || KIND_LABEL[p.kind]}」の操作`} onPointerDown={(e) => e.stopPropagation()}><EllipsisIcon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {editing ? <DropdownMenuItem onSelect={() => { st.editorPanel.value = p; }}>編集…</DropdownMenuItem> : null}
        {p.kind !== "text" ? <DropdownMenuItem onSelect={() => st.openInSql(p, editing)}>{editing ? "SQL で開いて編集" : "SQL で開く"}</DropdownMenuItem> : null}
        {p.kind !== "text" ? <DropdownMenuItem onSelect={() => st.schedule([p.id], true)}>実行し直す</DropdownMenuItem> : null}
        {editing ? (
          <>
            <DropdownMenuItem onSelect={() => st.copyPanel(p.id)}>複製</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => st.removePanel(p.id)}>削除</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function PanelBody({ p }: { p: Panel }) {
  if (p.kind === "text") return <TextBody p={p} />;
  const r = st.results.value[p.id];
  if (!p.text.trim()) return <Note className="m-auto">問いなし{st.editing.value ? "（「編集…」で入力）" : ""}</Note>;
  if (!r) return null;
  if (r.state === "many") {
    return (
      <div className="m-auto flex flex-col items-center gap-2 text-center">
        <Note>{r.error}</Note>
        <Button variant="outline" size="xs" onClick={() => st.schedule([p.id], true)}>このまま実行</Button>
      </div>
    );
  }
  if (r.state === "error" && !r.answer) return <Notice tone="bad" className="m-1">{r.error}</Notice>;
  const a = r.answer;
  if (!a) return <div className="m-auto"><Spinner /></div>;
  return (
    <div className="flex h-full min-h-0 flex-col">
      {r.state === "error" ? <Notice tone="bad" className="mb-1">{r.error}</Notice> : null}
      {r.scriptError ? <Note className="pb-1 text-destructive">{r.scriptError}</Note> : null}
      <div className="min-h-0 flex-1">
        {p.kind === "number" ? <NumberBody p={p} a={a} /> : p.kind === "table" ? <TableBody p={p} a={a} /> : p.kind === "chart" ? <ChartBody p={p} a={a} /> : <MapBody p={p} a={a} />}
      </div>
      {a.cut ? <Note className="pt-1">結果が多いため一部のみ</Note> : null}
    </div>
  );
}

function PanelBox({ p, narrow, onGrab }: { p: Panel; narrow: boolean; onGrab: (e: ReactPointerEvent, p: Panel, mode: "move" | "size") => void }) {
  const editing = st.editing.value;
  const r = st.results.value[p.id];
  const style = narrow
    ? { gridColumn: "1 / -1", gridRow: `span ${p.h}` }
    : { gridColumn: `${p.x + 1} / span ${p.w}`, gridRow: `${p.y + 1} / span ${p.h}` };
  return (
    <section aria-label={p.title || KIND_LABEL[p.kind]} data-panel={p.id} data-kind={p.kind}
      className={cn("dashPanel relative flex min-h-0 min-w-0 flex-col rounded-lg border bg-card shadow-xs", editing && "ring-1 ring-primary/20")} style={style}>
      <header className={cn("flex h-8 shrink-0 items-center gap-1.5 px-2.5", editing && "cursor-move touch-none select-none")}
        onPointerDown={editing ? (e) => onGrab(e, p, "move") : undefined}>
        <h3 className="min-w-0 flex-1 overflow-hidden text-sm font-semibold text-ellipsis whitespace-nowrap" title={p.title}>{p.title || (editing ? `（${KIND_LABEL[p.kind]}）` : "")}</h3>
        {p.pick ? <span className="text-[11px] text-muted-foreground" title={`押すと :${p.pick.param} に ${p.pick.column} の値`}>押して絞り込み</span> : null}
        {r?.state === "running" ? <Spinner className="size-3.5" /> : null}
        <PanelMenu p={p} />
      </header>
      <div className="min-h-0 flex-1 px-2.5 pb-2.5">
        <PanelBody p={p} />
      </div>
      {editing && !narrow ? (
        <span role="presentation" title="大きさを変える" className="absolute right-0.5 bottom-0.5 size-3.5 cursor-se-resize touch-none rounded-sm border-r-2 border-b-2 border-primary/60"
          onPointerDown={(e) => onGrab(e, p, "size")} />
      ) : null}
    </section>
  );
}

function Grid() {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  const drag = useRef<{ id: string; mode: "move" | "size"; x0: number; y0: number; box: { x: number; y: number; w: number; h: number } } | null>(null);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    if (box.current) ro.observe(box.current);
    return () => ro.disconnect();
  }, []);
  const panels = st.layout.value.panels;
  const narrow = width < 640;
  const ordered = narrow ? [...panels].sort((a, b) => a.y - b.y || a.x - b.x) : panels;
  const grab = (e: ReactPointerEvent, p: Panel, mode: "move" | "size") => {
    // メニューなど、ポータルの中からの pointerdown も React の上の要素へ届く: 見えている枠の中で押したときだけ
    if (e.button !== 0 || narrow || !(e.currentTarget as HTMLElement).contains(e.target as Node)) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: p.id, mode, x0: e.clientX, y0: e.clientY, box: { x: p.x, y: p.y, w: p.w, h: p.h } };
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const colW = (width + GAP) / COLS;
    const dx = Math.round((e.clientX - d.x0) / colW);
    const dy = Math.round((e.clientY - d.y0) / (ROW_PX + GAP));
    const b = d.mode === "move" ? { ...d.box, x: d.box.x + dx, y: d.box.y + dy } : { ...d.box, w: Math.max(1, d.box.w + dx), h: Math.max(1, d.box.h + dy) };
    st.place(d.id, b);
  };
  const drop = () => {
    if (!drag.current) return;
    drag.current = null;
    const l = st.layout.peek();
    st.layout.value = { ...l, panels: compact(l.panels) };
  };
  const rows = Math.max(gridRows(panels), st.editing.value ? gridRows(panels) + 3 : 1);
  return (
    <div ref={box} className="dashGrid relative grid min-h-0" onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}
      style={{ gridTemplateColumns: narrow ? "minmax(0,1fr)" : `repeat(${COLS}, minmax(0, 1fr))`, gridAutoRows: `${ROW_PX}px`, gap: GAP, minHeight: narrow ? undefined : rows * (ROW_PX + GAP) }}>
      {st.editing.value && !narrow ? (
        <div aria-hidden className="pointer-events-none absolute inset-0 rounded-md"
          style={{ backgroundImage: `linear-gradient(to right, color-mix(in oklab, var(--border) 70%, transparent) 1px, transparent 1px)`, backgroundSize: `${(width + GAP) / COLS}px ${ROW_PX + GAP}px` }} />
      ) : null}
      {ordered.map((p) => <PanelBox key={p.id} p={p} narrow={narrow} onGrab={grab} />)}
    </div>
  );
}

// ---- 上の欄 ----------------------------------------------------------------------------------------

function ShareButton() {
  const [open, setOpen] = useState(false);
  const url = st.shareLink();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      status("共有のリンクをコピー（MIKAGE が動いている PC で開く）");
    } catch {
      setOpen(true);
    }
  };
  if (!url) return null;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Button id="dashShare" variant="outline" size="sm" onClick={() => void copy()} title={`共有のリンク: ${url}`}><LinkIcon />リンクをコピー</Button>
      <DropdownMenuTrigger asChild><span /></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[28rem] p-2">
        <Note className="pb-1">このアドレスをコピー（合言葉なし。MIKAGE が動いている PC で開く）</Note>
        <Input readOnly value={url} onFocus={(e) => e.target.select()} aria-label="共有のリンク" />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Toolbar({ full, toggleFull }: { full: boolean; toggleFull: () => void }) {
  const it = st.item.value!;
  const editing = st.editing.value;
  const ro = st.readOnly.value;
  return (
    <div className="dashBar flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-4 py-2 md:flex-nowrap">
      {full ? null : <Button variant="ghost" size="sm" onClick={() => void st.close()} aria-label="一覧に戻る"><ArrowLeftIcon />一覧</Button>}
      <div className="min-w-0 flex-1">
        <h2 id="dashTitle" className="overflow-hidden text-base font-semibold text-ellipsis whitespace-nowrap">{it.title}{st.dirty.value ? " *" : ""}</h2>
        {it.description ? <div className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{it.description}</div> : null}
      </div>
      {editing ? (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button id="dashAddPanel" variant="outline" size="sm"><PlusIcon />パネルを追加</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {PANEL_KINDS.map(([k, label]) => <DropdownMenuItem key={k} onSelect={() => { st.editorPanel.value = st.blankPanel(k); }}>{label}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" onClick={() => { st.settingsOpen.value = true; }}><SettingsIcon />設定…</Button>
          {it.id ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button variant="outline" size="icon" aria-label="ダッシュボードの操作"><EllipsisIcon /></Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem variant="destructive" onSelect={() => void st.removeNow()}>削除…</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button variant="outline" size="sm" onClick={() => void st.cancelEdit()}>やめる</Button>
          <Button id="dashSave" size="sm" onClick={() => void st.saveNow()}>保存</Button>
        </>
      ) : (
        <>
          {st.lastRun.value ? <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">{when(st.lastRun.value)} 更新</span> : null}
          <label className="inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground" title="この画面を出している間だけ（保存すると、開いたときの既定に）">
            自動更新
            <NativeSelect size="sm" value={String(st.layout.value.refresh)} aria-label="自動更新"
              onChange={(e) => { st.layout.value = { ...st.layout.value, refresh: Number(e.target.value) }; }}>
              {REFRESH_MINUTES.map((m) => <NativeSelectOption key={m} value={String(m)}>{m ? `${m} 分ごと` : "なし"}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          <Button variant="outline" size="sm" onClick={() => st.runAll()}><RefreshCwIcon />更新</Button>
          {it.id ? <ShareButton /> : null}
          {!ro && it.id ? <Button variant="outline" size="sm" onClick={() => void st.duplicate()} title="自分のダッシュボードとして保存"><CopyIcon />複製</Button> : null}
          {st.canEdit.value ? <Button id="dashEdit" variant="outline" size="sm" onClick={() => st.startEdit()}><PencilIcon />編集</Button> : null}
          {!ro && !st.canEdit.value && it.id ? <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground" title="作成者以外は変更不可。「複製」で自分のものに">{it.owner} 作成</span> : null}
        </>
      )}
      <Button variant="ghost" size="icon" onClick={toggleFull} aria-label={full ? "全画面を終了" : "全画面"} title={full ? "全画面を終了（Esc）" : "全画面"}>{full ? <ShrinkIcon /> : <ExpandIcon />}</Button>
    </div>
  );
}

function Board() {
  const root = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.();
  };
  const panels = st.layout.value.panels;
  return (
    <div ref={root} className="dashBoard flex min-h-0 flex-1 flex-col bg-background">
      <Toolbar full={full} toggleFull={toggleFull} />
      <Params />
      {st.problems.value.length ? <Notice tone="warn" className="mx-4 mt-2">{st.problems.value.join("\n")}</Notice> : null}
      <div className="min-h-0 flex-1 overflow-auto p-4">
        {panels.length ? <Grid /> : (
          <Note className="py-10 text-center">
            {st.editing.value ? "「パネルを追加」か、SQL の結果の「ダッシュボードに追加」でパネルを作成" : "パネルなし"}
          </Note>
        )}
      </div>
    </div>
  );
}

export function DashView() {
  const it = st.item.value;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {st.opening.value && !it ? <div className="m-auto"><Spinner /></div> : it ? <Board /> : <List />}
      <PanelEditor />
      <SettingsDialog />
      <AddDialog />
    </div>
  );
}
