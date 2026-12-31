// 登録の窓（newTicket() で開く）: 種類・題名・内容・属性・添付。題名の近い未完了のチケットを出し、二重の登録を防ぐ。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { PaperclipIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Picker } from "@/components/pick";
import { Check, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../core/esri";
import type { Impact, Priority, Row, Setting, TicketSet } from "./api";
import { ask } from "./api";
import { LabelPick } from "./detail/Detail";
import { CustomFields, isHidden, requiredFor } from "./fields/CustomFields";
import { FromText, FromTextButton, YELLOW } from "./from-text/FromText";
import { type DraftField, moved, touched } from "./from-text/draft";
import { filesIn } from "../core/picked-files";
import { attachFiles, refusedFile } from "./files";
import * as m from "./model";
import { DayInput, OptionPick, PastDue, PersonPick, StateBadge, colorStyle, priorityChoices } from "./parts";
import { unfinishedDay } from "../ui/half-day";
import * as st from "./state";
import { LevelPick, capOf, leveled } from "./levels";
import { current, findLevel } from "../core/classification";
import { WriteBox } from "./Text";

export function NewTicketDialog() {
  const d = st.creating.value;
  if (!d) return null;
  return <Form key={d.newId} d={d} />;
}

const choice = (type: "STATE" | "KIND" | "PART") => (project: string, id: string): boolean => !m.optionsOf(st.home.peek(), project, type).some((o) => o.id === id);
const plan = (_project: string, id: string): boolean => !st.planOf(id);
/** 項目 → その値が、もうプロジェクトの設定にないか。 */
const GONE: Record<string, ((project: string, id: string) => boolean) | undefined> = { state: choice("STATE"), kind: choice("KIND"), part: choice("PART"), sprint: plan, release: plan };

const EMPTY = (v: unknown): boolean => v === undefined || v === null || v === "" || (Array.isArray(v) && !v.length);

function Form({ d }: { d: st.Draft }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const fields = useRef<HTMLDivElement>(null);
  const change = (part: Partial<st.Draft>) => { st.creating.value = { ...st.creating.peek()!, ...part }; };
  const set = (part: TicketSet) => { const now = st.creating.peek()!; change({ set: { ...now.set, ...part }, pasted: touched(now.pasted, part) }); };
  const yellow = (f: DraftField) => (d.pasted?.put.includes(f) ? YELLOW : "");
  const home = st.home.value;
  const s = d.set;
  const kinds = m.optionsOf(home, d.project, "KIND");
  const kind = s.kind ?? kinds[0]?.id ?? "";
  const work = Boolean(st.projectOf(d.project)?.can.work);
  const start = m.optionsOf(home, d.project, "STATE")[0]?.id ?? "";
  const templates = (home?.settings ?? []).filter((x) => x.type === "TEMPLATE" && x.active && x.project === d.project).sort((a, b) => a.order - b.order);
  const must = requiredFor(d.project, "*");
  const show = (f: string) => !isHidden(d.project, f);
  const missing = !s.title?.trim() || must.some((f) => (f.startsWith("custom:") ? EMPTY((s.custom ?? {})[f.slice(7)]) : EMPTY((s as Record<string, unknown>)[f])));
  const label = (f: string, word: string) => <>{word}{must.includes(f) ? <span className="ml-1 text-destructive" title="必須">*</span> : null}</>;

  const project = (id: string) => {
    if (id === d.project) return;
    // 種類・部品・プロジェクトの項目は、プロジェクトごと
    const { kind: _k, part: _p, custom: _c, state: _s, sprint: _sp, release: _r, parent: _pa, level, ...rest } = s;
    // 機密区分は、移した先の上限まで
    const top = capOf(st.projectOf(id));
    const fits = level && (!top || (findLevel(current.peek(), level)?.rank ?? Infinity) <= top.rank);
    const next = { ...rest, ...(fits ? { level } : {}) };
    change({ project: id, set: next, pasted: moved(d.pasted, next), template: "" });
  };
  const template = (t: Setting | undefined) => {
    const body = (t?.body ?? {}) as { set?: TicketSet };
    // テンプレートのあとで設定から消した種類・部品などは入れない（入れると、選び直すまで作れない）
    const put = Object.fromEntries(Object.entries(body.set ?? {}).filter(([k, v]) => EMPTY(v) || !GONE[k]?.(d.project, String(v))));
    const typed = Object.fromEntries(Object.entries(s).filter(([, v]) => !EMPTY(v)));
    change({ template: t?.id ?? "", set: { ...put, ...typed } });
  };
  const addFiles = (files: File[]) => {
    const why = files.map(refusedFile).filter(Boolean);
    if (why.length) setError(why.join("、"));
    change({ files: [...st.creating.peek()!.files, ...files.filter((f) => !refusedFile(f))] });
  };
  const send = async () => {
    if (busy || missing) return;
    const half = unfinishedDay(fields.current);
    if (half) { setError(half); return; }
    setBusy(true);
    setError("");
    try {
      const r = await st.createTicket({ ...d, set: { ...s, title: s.title!.trim(), ...(kind ? { kind } : {}) } });
      const got = d.files.length ? await attachFiles(r.id, d.files) : [];
      st.closeNew(true);
      if (got.length === d.files.length) status(`${r.no} を作成: ${r.title}`);
      if (d.again) st.newTicket({ project: d.project, again: true, set: { kind, ...(s.assignee ? { assignee: s.assignee } : {}), ...(s.labels?.length ? { labels: s.labels } : {}) } });
      else void st.openTicket(r.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) st.closeNew(); }}>
      <DialogContent className="flex max-h-[94vh] flex-col gap-3 sm:max-w-3xl" onDragOver={(e) => { if (home?.attachments && e.dataTransfer.types.includes("Files")) e.preventDefault(); }}
        onDrop={(e) => { if (home?.attachments && e.dataTransfer.files.length) { e.preventDefault(); addFiles(filesIn(e.dataTransfer)); } }}>
        <DialogHeader>
          <DialogTitle>新規チケット</DialogTitle>
          <DialogDescription className="sr-only">チケットの登録</DialogDescription>
        </DialogHeader>
        <div ref={fields} className="@container -m-1 flex min-h-0 flex-col gap-3 overflow-auto p-1">
          {st.resumed.value ? <Notice quiet>入力途中の続き <Button variant="link" size="xs" onClick={() => { st.closeNew(true); st.newTicket(); }}>最初から入力</Button></Notice> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Picker label="プロジェクト" className="max-w-64 font-semibold" value={[d.project]} choices={st.makeable.value.map((p) => ({ value: p.id, label: p.name }))} onChange={([p]) => project(p)} />
            <div role="radiogroup" aria-label="種類" className="flex flex-wrap gap-1">
              {kinds.map((o) => (
                <button key={o.id} type="button" role="radio" aria-checked={o.id === kind} onClick={() => set({ kind: o.id })} className={cn("rounded-md border px-2.5 py-1 text-sm", o.id === kind ? cn("border-primary font-semibold ring-1 ring-primary", yellow("kind") && "ring-3 ring-[#facc15]/70") : "opacity-70 hover:opacity-100")} style={colorStyle(o.color)}>{o.name}</button>
              ))}
            </div>
            {templates.length ? <Picker label="テンプレート" value={[d.template]} choices={[{ value: "", label: "テンプレートなし" }, ...templates.map((t) => ({ value: t.id, label: t.name }))]} onChange={([id]) => template(templates.find((t) => t.id === id))} /> : null}
            <FromTextButton />
          </div>
          <FromText d={d} change={change} kinds={kinds} />
          {s.parent ? <Parent id={s.parent} onRemove={() => set({ parent: "" })} /> : null}
          <Labeled className={yellow("title")} label={<>題名<span className="ml-1 text-destructive" title="必須">*</span></>}><Input autoFocus aria-label="題名" maxLength={200} value={s.title ?? ""} onChange={(e) => set({ title: e.target.value })} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void send(); }} /></Labeled>
          <Similar project={d.project} title={s.title ?? ""} code={s.errorCode ?? ""} />
          <Labeled className={yellow("body")} label={label("body", "内容")}><WriteBox label="内容" rows={5} value={s.body ?? ""} onChange={(body) => set({ body })} onSend={() => void send()} onFiles={home?.attachments ? addFiles : undefined} placeholder="@ で相手に通知。画像の貼り付けも可能" /></Labeled>
          <div className="grid grid-cols-3 gap-x-4 gap-y-2.5">
            <Labeled className={yellow("priority")} label={label("priority", "優先度")}><Picker label="優先度" className="w-full" disabled={!work} choices={priorityChoices} value={[s.priority ?? "MIDDLE"]} onChange={([v]) => set({ priority: v as Priority })} /></Labeled>
            <Labeled className={yellow("assignee")} label={label("assignee", "担当")}><PersonPick className="w-full" project={d.project} disabled={!work} value={s.assignee ?? ""} onChange={(assignee) => set({ assignee })} /></Labeled>
            {show("due") ? <Labeled className={yellow("due")} label={label("due", "期限")}><DayInput label="期限" end className="w-full" disabled={!work} value={s.due ?? null} onChange={(due) => set({ due })} /><PastDue due={s.due} /></Labeled> : null}
            {show("impact") ? <Labeled label={label("impact", "影響")}><Picker label="影響" className="w-full" choices={[{ value: "", label: "なし" }, ...m.IMPACTS.map((v) => ({ value: v, label: m.IMPACT_WORD[v] }))]} value={[s.impact ?? ""]} onChange={([v]) => set({ impact: v as Impact })} /></Labeled> : null}
            {show("part") && m.optionsOf(home, d.project, "PART").length ? <Labeled className={yellow("part")} label={label("part", "部品")}><OptionPick project={d.project} type="PART" label="部品" none="なし" className="w-full" value={s.part ?? ""} onChange={(part) => set({ part })} /></Labeled> : null}
            {leveled.value ? <Labeled className={yellow("level")} label={label("level", "機密区分")}><LevelPick className="w-full" value={s.level ?? ""} floor={s.parent ? st.rowOf(s.parent)?.level : ""} project={st.projectOf(d.project)} onChange={(level) => set({ level })} /></Labeled> : null}
            {show("start") && work ? <Labeled label={label("start", "開始")}><DayInput label="開始" className="w-full" value={s.start ?? null} onChange={(v) => set({ start: v })} /></Labeled> : null}
            {show("labels") ? <Labeled wide label={label("labels", "ラベル")}><div className="flex min-h-9 items-center"><LabelPick value={s.labels ?? []} onChange={(labels) => set({ labels })} /></div></Labeled> : null}
          </div>
          <div className="grid grid-cols-2 gap-x-4 empty:hidden"><CustomFields project={d.project} kind={kind} state={start} values={s.custom ?? {}} onChange={(part) => set({ custom: { ...st.creating.peek()!.set.custom, ...part } })} /></div>
          {home?.attachments ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {d.files.map((f, i) => <span key={i} className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs">{f.name}<span className="text-muted-foreground">{m.sizeWord(f.size)}</span><button type="button" aria-label={`${f.name} を除外`} onClick={() => change({ files: d.files.filter((x) => x !== f) })}><XIcon className="size-3" /></button></span>)}
              <Button variant="outline" size="sm" onClick={() => input.current?.click()}><PaperclipIcon />ファイルを添付</Button>
              <input ref={input} type="file" multiple className="hidden" aria-label="添付するファイル" onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; addFiles(list); }} />
            </div>
          ) : null}
          {d.template ? <Children t={templates.find((t) => t.id === d.template)} /> : null}
          {error ? <Notice tone="bad" quiet>{error}</Notice> : null}
        </div>
        <DialogFooter className="items-center">
          <Check checked={Boolean(d.again)} onChange={(again) => change({ again })} className="mr-auto">続けて作成</Check>
          <Button variant="outline" disabled={busy} title="入力途中の内容は、ページを閉じるまで保持" onClick={() => st.closeNew()}>閉じる</Button>
          <Button disabled={busy || missing || !d.project} title={missing ? "必須（*）の欄を入力" : "Ctrl+Enter でも作成"} onClick={() => void send()}>{busy ? <Spinner /> : null}作成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
const Labeled = ({ label, children, wide, className }: { label: ReactNode; children: ReactNode; wide?: boolean; className?: string }) => <div className={cn("flex min-w-0 flex-col gap-1", wide && "col-span-2", className)}><span className="text-xs text-muted-foreground">{label}</span>{children}</div>;

function Children({ t }: { t: Setting | undefined }) {
  const list = (t?.body as { children?: { title: string }[] } | undefined)?.children ?? [];
  return list.length ? <div className="rounded-md border bg-muted/50 px-3 py-2 text-xs"><b>サブチケットも作成（{list.length} 件）</b><ul className="mt-1 list-disc pl-4">{list.map((c, i) => <li key={i}>{c.title}</li>)}</ul></div> : null;
}

function Parent({ id, onRemove }: { id: string; onRemove: () => void }) {
  const p = st.rowOf(id) ?? (st.whole.value?.ticket.id === id ? st.whole.value.ticket : undefined);
  return <div className="flex w-fit max-w-full items-center gap-1.5 rounded bg-muted px-2 py-1 text-sm"><span className="text-xs text-muted-foreground">親チケット</span><span className="overflow-hidden text-ellipsis whitespace-nowrap">{p ? `${p.no} ${p.title}` : "選択済み"}</span><button type="button" aria-label="親チケットを解除" onClick={onRemove}><XIcon className="size-3" /></button></div>;
}

/** 題名の近い（か、同じエラーの）未完了のチケット。 */
function Similar({ project, title, code }: { project: string; title: string; code: string }) {
  const [rows, setRows] = useState<Row[]>([]);
  useEffect(() => {
    const t = title.trim();
    if (t.length < 4 && !code) { setRows([]); return; }
    let on = true;
    const timer = setTimeout(() => {
      st.call<{ rows: Row[] }>(ask("similar", { project, title: t, code })).then((v) => { if (on) setRows(v.rows); }).catch(() => { if (on) setRows([]); });
    }, 500);
    return () => { on = false; clearTimeout(timer); };
  }, [project, title, code]);
  if (!rows.length) return null;
  return (
    <div role="region" aria-label="近いチケット" className="rounded-md border bg-accent/40 px-3 py-2 text-sm">
      <div className="mb-1 text-xs font-semibold">近いチケットあり。同じ内容の場合は、新しく作成せずに開く</div>
      {rows.map((r) => (
        <button key={r.id} type="button" className="flex w-full items-center gap-2 rounded px-1 py-0.5 text-left hover:bg-background" onClick={() => { st.closeNew(); void st.openTicket(r.id); }}>
          <span className="text-primary tabular-nums">{r.no}</span><span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{r.title}</span><StateBadge id={r.state} />
        </button>
      ))}
    </div>
  );
}
