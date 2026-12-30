// 詳細（右の欄）: 状態と次に進めるボタン・属性・内容・自動で付いた情報・添付・コメントと履歴。どの画面からでも同じものが出る。
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDownIcon, EllipsisIcon, EyeIcon, LinkIcon, PaperclipIcon, PencilIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Picker, type Choice } from "@/components/pick";
import { CommitInput, Note, Notice, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../../core/esri";
import { timeText } from "../../core/zone";
import { copyText } from "../../export/save";
import type { Change, Comment, Context, Row, TicketFile, TicketSet, Whole } from "../api";
import * as api from "../api";
import { CustomFields, isHidden } from "../fields/CustomFields";
import { filesIn } from "../../core/picked-files";
import { attachFiles, isPicture, readFile, saveFile } from "../files";
import { labelsIn } from "../list/filters";
import * as m from "../model";
import { DayInput, OptionBadge, OptionPick, PersonMark, PersonPick, PriorityMark, StateBadge, TargetText, TicketLink, priorityChoices } from "../parts";
import * as st from "../state";
import { TicketText, WriteBox } from "../Text";
import { Fact } from "./Fact";
import { DetailFacts, DetailMenu, DetailSections } from "./More";
import { LevelMark } from "../../app/LevelBand";
import { LevelText } from "../../app/LevelPick";
import { LevelPick, levelOfRow, leveled } from "../levels";

export function Detail() {
  const w = st.whole.value;
  const error = st.wholeError.value;
  if (!w) {
    return (
      <div className="flex h-full flex-col gap-2 p-4">
        <div className="flex justify-end"><CloseButton /></div>
        {error ? <Notice tone="bad" quiet>{error}</Notice> : <Spinner className="m-auto" />}
      </div>
    );
  }
  return <Body key={w.ticket.id} w={w} />;
}

const CloseButton = () => <Button variant="ghost" size="icon-sm" title="詳細を閉じる" aria-label="詳細を閉じる" onClick={() => st.closeTicket()}><XIcon /></Button>;

function Body({ w }: { w: Whole }) {
  const r = w.ticket;
  const save = (set: TicketSet) => st.saveTicket(r.id, set);
  const [over, setOver] = useState(false);
  const attach = async (files: File[]) => {
    if (!files.length) return;
    const got = await attachFiles(r.id, files);
    if (got.length) { status(`添付: ${got.map((f) => f.name).join("、")}`); await st.reloadTicket(); }
  };
  const canAttach = Boolean(st.home.value?.attachments) && w.can.edit;
  return (
    <article aria-label={`チケット ${r.no}`} className={cn("@container flex h-full min-h-0 flex-col", over && "ring-2 ring-primary ring-inset")}
      onDragOver={(e) => { if (canAttach && e.dataTransfer.types.includes("Files")) { e.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); if (canAttach && e.dataTransfer.files.length) { e.preventDefault(); void attach(filesIn(e.dataTransfer)); } }}>
      <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
        <Head w={w} save={save} />
        <Facts w={w} save={save} />
        <Content w={w} save={save} />
        <Extra r={r} same={w.same} />
        <Files w={w} canAttach={canAttach} attach={attach} />
        <DetailSections whole={w} reload={st.reloadTicket} />
        <Story w={w} />
      </div>
      <Write w={w} />
    </article>
  );
}

// ---- 頭 --------------------------------------------------------------------------------------------------

function Head({ w, save }: { w: Whole; save: (set: TicketSet) => void }) {
  const r = w.ticket;
  const [editing, setEditing] = useState(false);
  const kind = st.optionOf(r.kind);
  const others = st.projects.value.filter((p) => p.id !== r.project && p.can.create);
  const moves = st.movesFor(r);
  // 並びで次の状態と、完了（それが次なら 1 つだけ）
  const order = st.optionOf(r.state)?.order ?? 0;
  const next = moves.filter((o) => o.order > order && !o.pauses && o.stateClass !== "DONE")[0];
  const done = moves.find((o) => o.stateClass === "DONE");
  const quick = r.stateClass === "DONE" ? [] : [next, done].filter((o) => o !== undefined);
  const copy = (text: string, what: string) => void copyText(text, { what: "web-tickets", used: null }).then(() => status(`${what}をコピー: ${text}`));
  return (
    <header className="flex flex-col gap-2 border-b pb-3">
      <div className="flex items-center gap-1.5 text-xs">
        <button type="button" className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums hover:text-foreground" title="番号をコピー" onClick={() => copy(r.no, "番号")}>{r.no}</button>
        <span className="overflow-hidden rounded bg-muted px-1.5 py-0.5 text-ellipsis whitespace-nowrap">{st.projectOf(r.project)?.name}</span>
        <LevelMark level={levelOfRow(r)} />
        {r.parent ? <Parent id={r.parent} /> : null}
        <span className="flex-1" />
        <Button variant={r.watching ? "secondary" : "outline"} size="sm" aria-pressed={r.watching} title={w.watchers.length ? `ウォッチ中: ${w.watchers.map(st.nameOf).join("、")}` : "動きがあると通知"} onClick={() => void st.setWatch(r.id, !r.watching)}><EyeIcon />{r.watching ? "ウォッチ中" : "ウォッチ"} {w.watchers.length}</Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label="チケットの操作"><EllipsisIcon /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => copy(`${location.origin}/#tickets/${r.no}`, "リンク")}><LinkIcon />リンクをコピー</DropdownMenuItem>
            {w.can.work && others.length ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger>別のプロジェクトへ移動</DropdownMenuSubTrigger>
                <DropdownMenuSubContent>{others.map((p) => <DropdownMenuItem key={p.id} onSelect={() => save({ project: p.id })}>{p.name}</DropdownMenuItem>)}</DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            {w.same || r.stateClass === "DONE" ? null : <DropdownMenuItem onSelect={() => void sayMe(r.id)}>自分も同じ</DropdownMenuItem>}
            <DetailMenu whole={w} />
          </DropdownMenuContent>
        </DropdownMenu>
        <CloseButton />
      </div>
      {editing ? (
        <Input autoFocus aria-label="題名" defaultValue={r.title} maxLength={200} className="text-base font-semibold" onBlur={(e) => { setEditing(false); const t = e.target.value.trim(); if (t && t !== r.title) save({ title: t }); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) e.currentTarget.blur(); if (e.key === "Escape") { e.currentTarget.value = r.title; e.currentTarget.blur(); } }} />
      ) : (
        <h2 className="group flex items-start gap-1 text-base leading-snug font-semibold">
          <span className="min-w-0 break-words">{r.title}</span>
          {w.can.edit ? <Button variant="ghost" size="icon-xs" className="mt-0.5 opacity-40 group-hover:opacity-100" title="題名を編集" aria-label="題名を編集" onClick={() => setEditing(true)}><PencilIcon /></Button> : null}
        </h2>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <OptionPick project={r.project} type="STATE" label="状態" value={r.state} ids={w.moves} disabled={!w.can.work} onChange={(v) => { if (v !== r.state) save({ state: v }); }}>
          <button type="button" className="inline-flex items-center gap-0.5 rounded hover:opacity-80 disabled:hover:opacity-100"><StateBadge id={r.state} className="px-2.5 py-1 text-sm" />{w.can.work ? <ChevronDownIcon className="size-3.5 text-muted-foreground" /> : null}</button>
        </OptionPick>
        {w.can.work ? quick.map((o) => <Button key={o.id} variant="outline" size="sm" onClick={() => save({ state: o.id })}>{o.name}へ</Button>) : null}
        <span className="flex-1" />
        <OptionPick project={r.project} type="KIND" label="種類" value={r.kind} disabled={!w.can.work} onChange={(v) => { if (v !== r.kind) save({ kind: v }); }}>
          <button type="button" className="rounded hover:opacity-80 disabled:hover:opacity-100">{kind ? <OptionBadge option={kind} /> : "種類なし"}</button>
        </OptionPick>
      </div>
    </header>
  );
}
function Parent({ id }: { id: string }) {
  const p = st.rowOf(id);
  return <span className="flex min-w-0 items-center gap-1 text-muted-foreground">親 {p ? <TicketLink row={p} /> : <button type="button" className="text-primary hover:underline" onClick={() => void st.openTicket(id)}>チケット</button>}</span>;
}

// ---- 属性 -------------------------------------------------------------------------------------------------

const FLAT = "-mx-1.5 max-w-full rounded px-1.5 py-0.5 text-left hover:bg-muted disabled:hover:bg-transparent";
const impactChoices: Choice[] = [{ value: "", label: "なし" }, ...m.IMPACTS.map((v) => ({ value: v, label: m.IMPACT_WORD[v] }))];

/** 初動の目標: 達成したか、残り。 */
function Response({ r }: { r: Row }) {
  if (r.responseDue === null) return <span className="text-muted-foreground">目標なし</span>;
  if (r.respondedAt !== null) {
    const ok = r.respondedAt <= r.responseDue;
    return <span className={ok ? "font-semibold text-success" : "text-warning"}>{ok ? "達成" : "超過"}（{m.spanWord(r.respondedAt - r.reportedAt)}）</span>;
  }
  return <TargetText row={{ ...r, due: null, resolveDue: null }} />;
}

function Facts({ w, save }: { w: Whole; save: (set: TicketSet) => Promise<Row | null> }) {
  const r = w.ticket;
  const work = w.can.work;
  const now = st.now.value;
  const show = (f: string) => !isHidden(r.project, f);
  return (
    <section aria-label="属性" className="grid grid-cols-2 gap-x-4 border-b py-2">
      <Fact label="優先度">
        <Picker label="優先度" choices={priorityChoices} value={[r.priority]} disabled={!work} onChange={([v]) => { if (v !== r.priority) save({ priority: v as Row["priority"] }); }}>
          <button type="button" className={FLAT}><PriorityMark value={r.priority} /></button>
        </Picker>
      </Fact>
      <Fact label="担当">
        <PersonPick value={r.assignee} project={r.project} disabled={!work} onChange={(v) => { if (v !== r.assignee) save({ assignee: v }); }}><button type="button" className={FLAT}><PersonMark user={r.assignee} name /></button></PersonPick>
      </Fact>
      {r.responseDue !== null || r.resolveDue !== null ? <><Fact label="初動"><Response r={r} /></Fact><Fact label="解決"><TargetText row={{ ...r, due: null, respondedAt: r.respondedAt ?? 0 }} /></Fact></> : null}
      {show("due") ? <Fact label="期限"><DayInput label="期限" end value={r.due} disabled={!work} className="h-7 w-full max-w-36 text-xs @max-md:px-1.5" onChange={(v) => save({ due: v })} /></Fact> : null}
      {show("start") ? <Fact label="開始"><DayInput label="開始" value={r.start} disabled={!work} className="h-7 w-full max-w-36 text-xs @max-md:px-1.5" onChange={(v) => save({ start: v })} /></Fact> : null}
      {show("part") ? (
        <Fact label="部品">
          <OptionPick project={r.project} type="PART" label="部品" none="なし" value={r.part} disabled={!work} onChange={(v) => { if (v !== r.part) save({ part: v }); }}><button type="button" className={FLAT}>{st.optionOf(r.part)?.name ?? <span className="text-muted-foreground">なし</span>}</button></OptionPick>
        </Fact>
      ) : null}
      {show("impact") ? (
        <Fact label="影響">
          <Picker label="影響" choices={impactChoices} value={[r.impact]} disabled={!w.can.edit && !work} onChange={([v]) => { if (v !== r.impact) save({ impact: v as Row["impact"] }); }}>
            <button type="button" className={cn(FLAT, r.impact === "STOP" && "font-semibold text-destructive")}>{r.impact ? m.IMPACT_WORD[r.impact] : <span className="text-muted-foreground">なし</span>}</button>
          </Picker>
        </Fact>
      ) : null}
      {leveled.value ? (
        <Fact label="機密区分">
          <LevelPick value={r.level} floor={st.rowOf(r.parent)?.level} project={st.projectOf(r.project)} disabled={!w.can.edit && !work} onChange={(level) => { if (level !== r.level) save({ level }); }}>
            <button type="button" aria-label="機密区分" className={cn(FLAT, "flex")}><LevelText level={levelOfRow(r)} /></button>
          </LevelPick>
        </Fact>
      ) : null}
      <Fact label="報告者" title={timeText(r.reportedAt)}><span className="flex items-center gap-1.5"><PersonMark user={r.reporter} name /><span className="text-xs whitespace-nowrap text-muted-foreground">{m.shortDay(r.reportedAt, now)}</span></span></Fact>
      {r.closedAt !== null ? <Fact label="完了">{m.shortTime(r.closedAt, now)}</Fact> : <Fact label="更新">{m.shortTime(r.activityAt, now)}</Fact>}
      {show("foundVersion") ? <Fact label="発生バージョン"><Version label="発生バージョン" value={r.foundVersion} disabled={!work} onCommit={(v) => save({ foundVersion: v })} /></Fact> : null}
      {show("fixedVersion") ? <Fact label="修正バージョン"><Version label="修正バージョン" value={r.fixedVersion} disabled={!work} onCommit={(v) => save({ fixedVersion: v })} /></Fact> : null}
      {show("labels") ? <Fact label="ラベル" wide><LabelPick value={r.labels} disabled={!work} onChange={(v) => save({ labels: v })} /></Fact> : null}
      <CustomFields project={r.project} kind={r.kind} state={r.state} values={r.custom} disabled={!work} onChange={(custom) => save({ custom })} />
      <DetailFacts whole={w} reload={st.reloadTicket} />
    </section>
  );
}
const Version = ({ value, onCommit, disabled, label }: { value: string; onCommit: (v: string) => void; disabled: boolean; label: string }) => (
  disabled ? <span className={value ? "" : "text-muted-foreground"}>{value || "なし"}</span> : <CommitInput aria-label={label} value={value} maxLength={50} placeholder="なし" className="h-7 text-xs" onCommit={(v) => onCommit(v.trim())} />
);

/** ラベル（使っているものから選ぶか、新しく打つ）。 */
export function LabelPick({ value, onChange, disabled }: { value: string[]; onChange: (v: string[]) => void; disabled?: boolean }) {
  const [text, setText] = useState("");
  const known = labelsIn(st.rows.value);
  const add = () => {
    const t = text.trim().replace(/[,、]/g, "");
    setText("");
    if (t && !value.includes(t)) onChange([...value, t]);
  };
  return (
    <div className="flex flex-wrap items-center gap-1">
      {value.map((x) => (
        <span key={x} className="inline-flex items-center gap-0.5 rounded bg-muted px-1.5 py-0.5 text-xs">{x}
          {disabled ? null : <button type="button" aria-label={`ラベル「${x}」を外す`} className="rounded hover:bg-background" onClick={() => onChange(value.filter((v) => v !== x))}><XIcon className="size-3" /></button>}
        </span>
      ))}
      {disabled ? (value.length ? null : <span className="text-muted-foreground">なし</span>) : (
        <>
          <Input aria-label="ラベルを追加" list="ticketLabels" placeholder="＋ ラベル" maxLength={40} className="h-6 w-24 border-dashed px-1.5 text-xs shadow-none" value={text} onChange={(e) => setText(e.target.value)} onBlur={add} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); add(); } }} />
          <datalist id="ticketLabels">{known.filter((x) => !value.includes(x)).map((x) => <option key={x} value={x} />)}</datalist>
        </>
      )}
    </div>
  );
}

// ---- 内容 -------------------------------------------------------------------------------------------------

function Content({ w, save }: { w: Whole; save: (set: TicketSet) => void }) {
  const r = w.ticket;
  const [text, setText] = useState<string | null>(null);
  if (text !== null) {
    const done = () => { if (text !== r.body) save({ body: text }); setText(null); };
    return (
      <section aria-label="内容" className="flex flex-col gap-1.5 py-3">
        <WriteBox label="内容" autoFocus rows={6} value={text} onChange={setText} onSend={done} />
        <div className="flex justify-end gap-1.5"><Button variant="outline" size="sm" onClick={() => setText(null)}>取消</Button><Button size="sm" onClick={done}>保存</Button></div>
      </section>
    );
  }
  return (
    <section aria-label="内容" className="group relative py-3">
      {r.body ? <TicketText text={r.body} className="pr-7" /> : <span className="text-sm text-muted-foreground">内容なし</span>}
      {w.can.edit ? <Button variant="ghost" size="icon-xs" className="absolute top-3 right-0 opacity-40 group-hover:opacity-100" title="内容を編集" aria-label="内容を編集" onClick={() => setText(r.body)}><PencilIcon /></Button> : null}
    </section>
  );
}

const Head2 = ({ children, actions }: { children: ReactNode; actions?: ReactNode }) => <div className="mb-1.5 flex min-h-6 items-center gap-2"><h3 className="text-xs font-semibold">{children}</h3><span className="flex-1" />{actions}</div>;

async function sayMe(ticket: string): Promise<void> {
  try {
    await api.call("same", { ticket });
    await st.reloadTicket();
  } catch (e) {
    status((e as Error).message, "bad");
  }
}

/** 自動で付いた情報（エラー・画像・版・監査ログ）と「自分も同じ」。 */
function Extra({ r, same }: { r: Whole["ticket"]; same: boolean }) {
  const c: Context = r.context ?? {};
  const [log, setLog] = useState(false);
  const has = Object.values(c).some((v) => (Array.isArray(v) ? v.length : v)) || Boolean(r.errorCode);
  if (!has && !r.sameCount) return null;
  const error = [r.errorCode && !c.error?.includes(r.errorCode) ? r.errorCode : "", c.error].filter(Boolean).join(" ");
  return (
    <section aria-label="自動で付いた情報" className="pb-3">
      <Head2 actions={<span className="flex items-center gap-2 text-xs text-muted-foreground">{r.sameCount ? `${has ? "同じ報告: " : ""}${r.sameCount} 人` : ""}{same || r.stateClass === "DONE" ? (same ? "（自分も）" : null) : <Button variant="outline" size="xs" title="同じことが起きている人の数に加え、動きを通知で受け取る" onClick={() => void sayMe(r.id)}>自分も同じ</Button>}</span>}>{has ? "自動で付いた情報" : "同じ報告"}</Head2>
      {has ? <div className="flex flex-col gap-0.5 rounded-md border bg-muted/50 px-3 py-2 text-xs leading-relaxed">
        {error || c.detail ? <div className="break-words"><b className="text-destructive">{error}</b> {c.detail}</div> : null}
        {c.image || c.screen ? <div>{[c.image ? `画像 ${c.image.name || c.image.id}` : "", c.screen ? `画面 ${c.screen}` : ""].filter(Boolean).join("　")}</div> : null}
        {c.version || c.qgis || c.os ? <div className="text-muted-foreground">{[c.version ? `MIKAGE ${c.version}` : "", c.qgis ? `QGIS ${c.qgis}` : "", c.os].filter(Boolean).join("・")}</div> : null}
        {c.log?.length ? (
          <>
            <button type="button" aria-expanded={log} className="w-fit text-primary hover:underline" onClick={() => setLog(!log)}>監査ログ: 直前の {c.log.length} 行{log ? "を閉じる" : ""}</button>
            {log ? <pre className="max-h-56 overflow-auto rounded bg-background p-2 text-[11px] leading-normal">{c.log.join("\n")}</pre> : null}
          </>
        ) : null}
      </div> : null}
    </section>
  );
}

// ---- 添付 -------------------------------------------------------------------------------------------------

export function FileChip({ ticket, file, onRemove }: { ticket: string; file: TicketFile; onRemove?: () => void }) {
  const [shown, setShown] = useState<string | null>(null);
  const open = async () => {
    if (!isPicture(file)) return void await saveFile(ticket, file);
    try {
      setShown(URL.createObjectURL((await readFile(ticket, file.id)).blob));
    } catch (e) {
      status(`${file.name} の取得に失敗: ${(e as Error).message}`, "bad");
    }
  };
  const close = () => {
    if (shown) URL.revokeObjectURL(shown);
    setShown(null);
  };
  return (
    <span className="fileChip inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs">
      <button type="button" className="flex min-w-0 items-center gap-1 hover:underline" title={isPicture(file) ? "表示" : "保存"} onClick={() => void open()}><PaperclipIcon className="size-3 shrink-0" /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{file.name}</span><span className="shrink-0 text-muted-foreground">{m.sizeWord(file.size)}</span></button>
      {onRemove ? <button type="button" aria-label={`${file.name} を削除`} title="削除" className="rounded hover:bg-background" onClick={onRemove}><XIcon className="size-3" /></button> : null}
      {shown ? (
        <Dialog open onOpenChange={(v) => { if (!v) close(); }}>
          <DialogContent className="max-h-[92vh] overflow-auto sm:max-w-[92vw]">
            <DialogTitle className="text-sm">{file.name}</DialogTitle>
            <DialogDescription className="sr-only">添付の画像</DialogDescription>
            <img src={shown} alt={file.name} className="mx-auto max-h-[78vh] max-w-full object-contain" />
            <div className="flex justify-end"><Button variant="outline" size="sm" onClick={() => void saveFile(ticket, file)}>保存</Button></div>
          </DialogContent>
        </Dialog>
      ) : null}
    </span>
  );
}

function Files({ w, canAttach, attach }: { w: Whole; canAttach: boolean; attach: (files: File[]) => Promise<void> }) {
  const input = useRef<HTMLInputElement>(null);
  const id = w.ticket.id;
  if (!w.files.length && !canAttach) return null;
  const remove = async (f: TicketFile) => {
    try {
      await api.call("detach", { ticket: id, id: f.id });
      status(`添付を削除: ${f.name}`);
      await st.reloadTicket();
    } catch (e) {
      status(`${f.name} の削除に失敗: ${(e as Error).message}`, "bad");
    }
  };
  return (
    <section aria-label="添付" className="flex flex-wrap items-center gap-1.5 pb-3">
      {w.files.map((f) => <FileChip key={f.id} ticket={id} file={f} onRemove={w.can.edit ? () => void remove(f) : undefined} />)}
      {canAttach ? <Button variant="ghost" size="xs" title="ファイルを選択（ここへのドロップ、コメントの欄への画像の貼り付けも可能）" onClick={() => input.current?.click()}><PaperclipIcon />添付…</Button> : null}
      <input ref={input} type="file" multiple className="hidden" aria-label="添付するファイル" onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; void attach(list); }} />
    </section>
  );
}

// ---- コメントと履歴 -----------------------------------------------------------------------------------------

const long = (s: string) => s.length > 40 || s.includes("\n");

/** 変えたことの文（「佐藤が状態を「新規」から「対応中」に変更」）。 */
function changeText(c: Change): string {
  const who = m.spaced(st.nameOf(c.actor));
  const [x] = c.changes;
  const note = c.note ? `: ${c.note}` : "";
  const lines = c.changes.map((y) => (y.field === "data" ? `${y.label}${y.to ? `「${y.to}」` : ""}` : long(y.from) || long(y.to) ? `${y.label}を変更` : y.from && y.to ? `${y.label}を「${y.from}」から「${y.to}」に変更` : y.to ? `${y.label}を「${y.to}」に` : `${y.label}「${y.from}」を解除`)).join("、");
  switch (c.action) {
    case "CREATE": return `${who}が作成${c.changes.length ? `（${c.changes.map((y) => `${y.label}: ${y.to}`).join("、")}）` : ""}${note}`;
    case "ATTACH": return x ? `${who}が「${x.to || x.from}」を${x.to ? "添付" : "削除"}` : `${who}が添付${note}`;
    case "LINK": return x ? `${who}がつながりを${x.to ? "追加" : "解除"}: ${x.label} ${x.to || x.from}` : `${who}がつながりを変更${note}`;
    case "REQUEST": return `${who}が承認を申請${note}`;
    case "APPROVE": return `${who}が承認${note}`;
    case "RETURN": return `${who}が差し戻し${note}`;
    case "SAME": return `${who}も同じ${note}`;
    // 自動化: 何があったか・何を変えたかと、自動化の名前（人の操作ではない）
    case "AUTO": return lines && c.note ? `${lines}（${c.note}）` : lines || c.note || "自動化";
    default: return `${who}が${lines || "変更"}${note}`;
  }
}

function ChangeLine({ c }: { c: Change }) {
  const [full, setFull] = useState(false);
  const more = c.changes.filter((x) => x.field !== "data" && (long(x.from) || long(x.to)));
  return (
    <li className="storyChange pl-7 text-xs leading-relaxed text-muted-foreground">
      <span title={timeText(c.at)}>{m.shortTime(c.at, st.now.value)}</span>　{changeText(c)}
      {more.length ? <button type="button" className="ml-1 text-primary hover:underline" onClick={() => setFull(!full)}>{full ? "閉じる" : "前後を表示"}</button> : null}
      {full ? more.map((x) => <div key={x.field} className="mt-1 grid grid-cols-2 gap-2 rounded border p-2 break-words whitespace-pre-wrap"><div className="line-through opacity-70">{x.from || "（なし）"}</div><div>{x.to || "（なし）"}</div></div>) : null}
    </li>
  );
}

function CommentItem({ c, w }: { c: Comment; w: Whole }) {
  const [text, setText] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const files = c.files.map((id) => w.files.find((f) => f.id === id)).filter((f): f is TicketFile => Boolean(f));
  const send = async (path: "comment_edit" | "comment_delete", body: object) => {
    try {
      await api.call(path, { id: c.id, ...body });
      setText(null);
      await st.reloadTicket();
    } catch (e) {
      status((e as Error).message, "bad");
    }
  };
  return (
    <li className="ticketComment group grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2">
      <PersonMark user={c.author} className="mt-0.5" />
      <div className="min-w-0">
        <div className="flex items-center gap-2 text-sm"><b>{st.nameOf(c.author)}</b><span className="text-xs text-muted-foreground" title={timeText(c.at)}>{m.shortTime(c.at, st.now.value)}{c.editedAt ? "（編集済み）" : ""}</span>
          <span className={cn("ml-auto flex gap-1", !sure && "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100")}>
            {c.mine && text === null ? <Button variant="ghost" size="xs" onClick={() => setText(c.body)}>編集</Button> : null}
            {c.canDelete ? sure ? <><Button variant="destructive" size="xs" onClick={() => void send("comment_delete", {})}>削除を実行</Button><Button variant="ghost" size="xs" onClick={() => setSure(false)}>取消</Button></> : <Button variant="ghost" size="xs" onClick={() => setSure(true)}>削除</Button> : null}
          </span>
        </div>
        {text === null ? <TicketText text={c.body} /> : (
          <div className="flex flex-col gap-1.5">
            <WriteBox label="コメントを編集" autoFocus value={text} onChange={setText} onSend={() => { if (text.trim()) void send("comment_edit", { body: text }); }} />
            <div className="flex justify-end gap-1.5"><Button variant="outline" size="xs" onClick={() => setText(null)}>取消</Button><Button size="xs" disabled={!text.trim()} onClick={() => void send("comment_edit", { body: text })}>保存</Button></div>
          </div>
        )}
        {files.length ? <div className="mt-1 flex flex-wrap gap-1">{files.map((f) => <FileChip key={f.id} ticket={w.ticket.id} file={f} />)}</div> : null}
      </div>
    </li>
  );
}

function Story({ w }: { w: Whole }) {
  const [only, setOnly] = useState(false);
  const items = [...w.comments.map((c) => ({ at: c.at, key: c.id, c, h: null })), ...(only ? [] : w.changes.map((h) => ({ at: h.at, key: h.id, c: null, h })))].sort((a, b) => a.at - b.at);
  return (
    <section aria-label="コメントと履歴" className="border-t py-3">
      <Head2 actions={<Button variant="ghost" size="xs" aria-pressed={only} onClick={() => setOnly(!only)}>{only ? "履歴も表示" : "コメントのみ"}</Button>}>コメントと履歴</Head2>
      <ol className="flex flex-col gap-2.5">{items.map((x) => (x.c ? <CommentItem key={x.key} c={x.c} w={w} /> : <ChangeLine key={x.key} c={x.h!} />))}</ol>
      {items.length ? null : <Note>コメントなし</Note>}
    </section>
  );
}

/** 書きかけのコメント（ほかのチケットを開いても残す。ページを閉じるまで）。 */
const drafts = new Map<string, { text: string; files: File[]; newId: string }>();

function Write({ w }: { w: Whole }) {
  const id = w.ticket.id;
  const [d, setD] = useState(() => drafts.get(id) ?? { text: "", files: [], newId: api.newId("comment") });
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState("");
  useEffect(() => { if (d.text || d.files.length) drafts.set(id, d); else drafts.delete(id); }, [d, id]);
  const canFile = Boolean(st.home.value?.attachments);
  const input = useRef<HTMLInputElement>(null);
  const addFiles = (files: File[]) => setD((x) => ({ ...x, files: [...x.files, ...files] }));
  const send = async () => {
    if (busy || (!d.text.trim() && !d.files.length)) return;
    setBusy(true);
    setWhy("");
    try {
      const files = await attachFiles(id, d.files);
      if (d.files.length && files.length < d.files.length && !d.text.trim() && !files.length) return;
      await api.call("comment", { newId: d.newId, ticket: id, body: d.text.trim() || "（添付）", files: files.map((f) => f.id) });
      setD({ text: "", files: [], newId: api.newId("comment") });
      await st.reloadTicket();
    } catch (e) {
      // 右下の知らせは「送信」に重なる（押し直せない）ので、欄の上に出す
      setWhy(`コメントの送信に失敗: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="shrink-0 border-t bg-background px-4 py-2.5">
      {why ? <Problem className="mb-1.5">{why}</Problem> : null}
      {d.files.length ? <div className="mb-1.5 flex flex-wrap gap-1">{d.files.map((f, i) => <span key={i} className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-xs">{f.name}<button type="button" aria-label={`${f.name} を外す`} onClick={() => setD((x) => ({ ...x, files: x.files.filter((y) => y !== f) }))}><XIcon className="size-3" /></button></span>)}</div> : null}
      <div className="flex items-end gap-1.5">
        <WriteBox label="コメント" rows={1} className="flex-1" placeholder="コメント（@ で知らせる）" value={d.text} disabled={busy} onChange={(text) => setD((x) => ({ ...x, text }))} onSend={() => void send()} onFiles={canFile ? addFiles : undefined} />
        {canFile ? <Button variant="ghost" size="icon" title="ファイルを付ける" aria-label="コメントにファイルを付ける" onClick={() => input.current?.click()}><PaperclipIcon /></Button> : null}
        <input ref={input} type="file" multiple className="hidden" aria-label="コメントに付けるファイル" onChange={(e) => { const list = [...(e.target.files ?? [])]; e.target.value = ""; addFiles(list); }} />
        <Button disabled={busy || (!d.text.trim() && !d.files.length)} title="Ctrl+Enter でも送信" onClick={() => void send()}>{busy ? <Spinner /> : null}送信</Button>
      </div>
    </div>
  );
}

