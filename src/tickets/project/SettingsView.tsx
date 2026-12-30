// 画面「設定」: 左にプロジェクトの一覧と「新しいプロジェクト」、右に選んだプロジェクトの設定。
// 「基本と状態」「種類と部品」は 1 つの下書きにためて保存する。続きのタブ（settings/tabs.tsx）は、それぞれの中で保存する。
import { useEffect, useState, type ReactNode } from "react";
import { signal } from "@preact/signals-react";
import { ArchiveIcon, CopyIcon, GripVerticalIcon, PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Picker } from "@/components/pick";
import { Note, Notice } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../../core/esri";
import { copyText } from "../../export/save";
import type { Color, Option, Project, StateClass, Template } from "../api";
import { call, newId } from "../api";
import * as m from "../model";
import { OptionBadge, PeoplePick, PersonMark, colorOf, colorStyle, teamChoices } from "../parts";
import { SETTING_TABS } from "../settings/tabs";
import { capChoices, capWord, capped } from "../levels";
import { current, findLevel, valueOf } from "../../core/classification";
import * as st from "../state";
import { NOTHING, isDirty, moveBefore, problemOf, withOptions, withSet, type Draft, type ProjectSet } from "./draft";

const making = signal(false);

export function SettingsView() {
  const projects = st.projects.value;
  const archived = (st.home.value?.projects ?? []).filter((p) => p.archived);
  const p = st.projectOf(st.project.value);
  const [old, setOld] = useState(false);
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <nav aria-label="プロジェクト" className="flex w-72 shrink-0 flex-col gap-2 overflow-auto border-r p-3">
        {projects.map((x) => <ProjectCard key={x.id} p={x} on={x.id === p?.id} />)}
        <Button variant="outline" onClick={() => { making.value = true; }}><PlusIcon />新しいプロジェクト</Button>
        <Note>作成は全員が可能。作った人が最初の管理者</Note>
        {archived.length ? <Button variant="ghost" size="sm" aria-expanded={old} className="justify-start font-normal text-muted-foreground" onClick={() => setOld(!old)}><ArchiveIcon />終了したプロジェクト {archived.length}</Button> : null}
        {old ? archived.map((x) => <ProjectCard key={x.id} p={x} on={x.id === p?.id} />) : null}
      </nav>
      {p ? <Editor key={p.id} p={p} /> : <Note className="m-auto p-6">{projects.length ? "左からプロジェクトを選択" : "プロジェクトなし。「新しいプロジェクト」で作成"}</Note>}
      {making.value ? <MakeDialog /> : null}
    </div>
  );
}

const whoWord = (all: boolean, teams: string[]) => (all ? "全員" : `${teams.length} チーム`);

function ProjectCard({ p, on }: { p: Project; on: boolean }) {
  const states = m.optionsOf(st.home.value, p.id, "STATE");
  const open = st.rows.value.filter((r) => r.project === p.id && r.stateClass !== "DONE").length;
  return (
    <button type="button" aria-current={on ? "true" : undefined} onClick={() => void st.show("settings", p.id)} className={cn("projectCard rounded-lg border bg-background p-3 text-left hover:border-primary/60", on && "border-primary bg-accent/40 ring-1 ring-primary", p.archived && "opacity-70")}>
      <span className="flex items-center gap-1.5 text-sm font-semibold"><span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: colorOf(p.color as Color) }} /><span className="overflow-hidden text-ellipsis whitespace-nowrap">{p.name}</span></span>
      <span className="my-1 block text-xs text-muted-foreground">作れる人: {whoWord(p.createAll, p.createTeams)}　未完了 {open} 件{capWord(p) ? `　${capWord(p)}` : ""}</span>
      <span className="flex items-center gap-1">{states.slice(0, 3).map((s) => <OptionBadge key={s.id} option={s} className="max-w-20 text-[11px]" />)}{states.length > 3 ? <span className="text-xs whitespace-nowrap text-muted-foreground">ほか {states.length - 3}</span> : null}</span>
    </button>
  );
}

// ---- 選んだプロジェクト -------------------------------------------------------------------------------------------

function Editor({ p }: { p: Project }) {
  const [tab, setTab] = useState("base");
  const [d, setD] = useState<Draft>(NOTHING);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const manage = p.can.manage;
  const now = (["STATE", "KIND", "PART"] as const).flatMap((t) => m.optionsOf(st.home.value, p.id, t));
  const dirty = isDirty(d);
  const why = dirty ? problemOf(p, d) : "";
  useEffect(() => st.guard(async () => {
    if (!dirty) return true;
    const go = await st.sure("プロジェクトの設定", `「${p.name}」に保存していない変更あり。破棄する`, "破棄", true);
    if (go) setD(NOTHING);
    return go;
  }), [dirty, p.name]);
  const save = async (part?: ProjectSet) => {
    const next = part ? { ...NOTHING, set: part } : d;
    setBusy(true);
    setError("");
    try {
      const set = { ...next.set, ...(next.set.name === undefined ? {} : { name: next.set.name.trim() }) };
      await call("project_save", { id: p.id, revision: p.revision, set, ...(next.options ? { options: next.options.map((o) => ({ ...o, name: o.name.trim() })), moves: next.moves } : {}) });
      await Promise.all([st.reloadHome(), st.refresh()]);
      // 保存を待つ間に変えた分は残す
      setD((x) => (x === d ? NOTHING : x));
      status(`プロジェクト「${set.name ?? p.name}」を保存`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const tabs: { id: string; label: string }[] = [{ id: "base", label: "基本と状態" }, { id: "kinds", label: "種類と部品" }, ...SETTING_TABS];
  const Extra = SETTING_TABS.find((t) => t.id === tab)?.Body;
  const own = !Extra;
  const props: Part = { p, d, set: (part) => setD((x) => withSet(x, p, part)), options: d.options ?? now, setOptions: (next, moves) => setD((x) => withOptions({ ...x, moves: moves ?? x.moves }, now, next)), manage };
  return (
    <section aria-label={`${m.spaced(p.name)}の設定`} className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 px-6 pt-4">
        <h2 className="text-lg font-semibold">{m.spaced(p.name)}の設定</h2>
        <button type="button" className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground" title="プロジェクト ID をコピー（設定ファイルの tickets.feedbackProject に入れると、「不具合・要望の連絡」の送り先になる）"
          onClick={() => void copyText(p.id, { what: "web-tickets", used: null }).then(() => status(`プロジェクト ID をコピー: ${p.id}`))}><CopyIcon className="size-3" />プロジェクト ID {p.id}</button>
        {st.home.value?.feedbackProject === p.id ? <span className="rounded bg-accent px-1.5 py-0.5 text-xs">「不具合・要望の連絡」の送り先</span> : null}
        {p.archived ? <span className="rounded bg-muted px-1.5 py-0.5 text-xs">終了</span> : null}
        <span className="flex-1" />
        {manage && own ? <><Button variant="outline" disabled={!dirty || busy} onClick={() => { setD(NOTHING); setError(""); }}>キャンセル</Button><Button disabled={!dirty || busy || Boolean(why)} title={why || undefined} onClick={() => void save()}>{busy ? <Spinner /> : null}保存</Button></> : null}
      </div>
      <div role="tablist" aria-label="設定" className="mx-6 mt-2 flex flex-wrap gap-1 border-b">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={t.id === tab} className={cn("-mb-px border-b-2 border-transparent px-2.5 py-2 text-sm text-muted-foreground hover:text-foreground", t.id === tab && "border-primary font-semibold text-primary")}
            // 自分の 2 つのタブの間は、同じ下書きのまま
            onClick={() => void (async () => { if (own && ["base", "kinds"].includes(t.id) ? true : await st.leaving.ask()) setTab(t.id); })()}>{t.label}</button>
        ))}
      </div>
      <div className="min-h-0 flex-1 overflow-auto px-6 py-4">
        {manage ? null : <Notice quiet className="mb-3">設定の変更は管理者のみ可能（管理者: {p.managers.map(st.nameOf).join("、")}）</Notice>}
        {own && (error || why) ? <Notice tone={error ? "bad" : "warn"} quiet className="mb-3">{error || why}</Notice> : null}
        {Extra ? <Extra key={tab} project={p} /> : tab === "base" ? <Base {...props} archive={() => void archive()} /> : <Kinds {...props} />}
      </div>
    </section>
  );
  async function archive() {
    if (p.archived) return save({ archived: false });
    if (dirty) return status("先に、変更を保存するかキャンセル", "warn");
    if (await st.sure("プロジェクトを終了", `「${p.name}」を一覧・かんばん・登録の選択肢から外す。チケットは残り、いつでも再開可能`, "終了")) await save({ archived: true });
  }
}

interface Part {
  p: Project; d: Draft; set: (part: ProjectSet) => void; options: Option[]; setOptions: (next: Option[], moves?: Record<string, string>) => void; manage: boolean;
}

function Field({ label, children, note }: { label: string; children: ReactNode; note?: string }) {
  return (
    <div className="grid grid-cols-[9rem_minmax(0,1fr)] items-start gap-x-4 py-2">
      <span className="pt-1.5 text-sm font-semibold">{label}</span>
      <div className="flex min-h-8 min-w-0 flex-wrap items-center gap-2 text-sm">{children}{note ? <span className="text-xs text-muted-foreground">{note}</span> : null}</div>
    </div>
  );
}
const Tag = ({ children, onRemove, label }: { children: ReactNode; onRemove?: () => void; label: string }) => (
  <span className="inline-flex h-8 items-center gap-1 rounded bg-accent px-2 text-sm">{children}{onRemove ? <button type="button" aria-label={`${label} を外す`} className="rounded hover:bg-background" onClick={onRemove}><XIcon className="size-3.5" /></button> : null}</span>
);
const Radio = ({ value, children, id }: { value: string; children: ReactNode; id: string }) => <label className="inline-flex items-center gap-1.5" htmlFor={id}><RadioGroupItem value={value} id={id} />{children}</label>;

function Teams({ id, all, teams, onChange, disabled, label }: { id: string; all: boolean; teams: string[]; onChange: (all: boolean, teams: string[]) => void; disabled: boolean; label: string }) {
  const choices = teamChoices(st.home.value?.teams ?? []);
  return (
    <>
      <RadioGroup aria-label={label} className="flex w-auto items-center gap-4" value={all ? "all" : "teams"} disabled={disabled} onValueChange={(v) => onChange(v === "all", teams)}>
        <Radio id={`${id}All`} value="all">全員</Radio><Radio id={`${id}Teams`} value="teams">選んだチーム</Radio>
      </RadioGroup>
      {all ? null : <>
        {teams.map((t) => { const name = choices.find((c) => c.value === t)?.label ?? t; return <Tag key={t} label={name} onRemove={disabled ? undefined : () => onChange(false, teams.filter((x) => x !== t))}>{name}</Tag>; })}
        {disabled ? null : <Picker label={`${label}のチーム`} multi choices={choices} value={teams} onChange={(v) => onChange(false, v)}><Button variant="outline" size="sm"><PlusIcon />チーム</Button></Picker>}
      </>}
    </>
  );
}

function ColorPick({ value, onChange, disabled, children, label }: { value: Color; onChange: (c: Color) => void; disabled?: boolean; children?: ReactNode; label: string }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>{children ?? <button type="button" aria-label={label} title={label} className="size-6 shrink-0 rounded border" style={{ backgroundColor: colorOf(value) }} />}</PopoverTrigger>
      <PopoverContent align="start" className="flex w-auto gap-1 p-2">
        {m.COLORS.map(([c, name]) => <button key={c} type="button" aria-label={name} title={name} aria-pressed={c === value} className={cn("grid size-7 place-items-center rounded border text-xs font-semibold", c === value && "ring-2 ring-primary")} style={colorStyle(c)} onClick={() => { onChange(c); setOpen(false); }}>あ</button>)}
      </PopoverContent>
    </Popover>
  );
}

/** 上限の値を、選択肢の値に（名前で入っていても符号に）。 */
const capValue = (v: string): string => { const x = findLevel(current.value, v); return x ? valueOf(x) : v; };

function Base({ p, d, set, options, setOptions, manage, archive }: Part & { archive: () => void }) {
  const v = { ...p, ...d.set };
  return (
    <div className="flex max-w-5xl flex-col">
      <Field label="名前"><Input aria-label="プロジェクトの名前" className="max-w-sm" maxLength={100} disabled={!manage} value={v.name} onChange={(e) => set({ name: e.target.value })} /><ColorPick label="プロジェクトの色" value={v.color as Color} disabled={!manage} onChange={(color) => set({ color })} /></Field>
      <Field label="説明"><Textarea aria-label="説明" rows={2} className="min-h-0 max-w-2xl" maxLength={2000} disabled={!manage} value={v.description} onChange={(e) => set({ description: e.target.value })} /></Field>
      <Field label="チケットを作れる人" note={v.createAll ? undefined : "下のチームの人も含む"}><Teams id="create" label="チケットを作れる人" all={v.createAll} teams={v.createTeams} disabled={!manage} onChange={(createAll, createTeams) => set({ createAll, createTeams })} /></Field>
      <Field label="進める人" note="状態・担当・優先度の変更"><Teams id="work" label="進める人" all={v.workAll} teams={v.workTeams} disabled={!manage} onChange={(workAll, workTeams) => set({ workAll, workTeams })} /></Field>
      <Field label="見られる人">
        <RadioGroup aria-label="見られる人" className="flex w-auto items-center gap-4" value={v.viewMode} disabled={!manage} onValueChange={(x) => set({ viewMode: x as Project["viewMode"] })}>
          <Radio id="viewAll" value="ALL">全員</Radio><Radio id="viewMembers" value="MEMBERS">進める人と、報告した本人・担当・ウォッチしている人</Radio>
        </RadioGroup>
      </Field>
      {capped.value ? (
        <Field label="機密区分の上限" note={v.maxLevel ? "これを超えるチケットの登録・移動と、これを超える印の付いた添付は不可" : "どの区分のチケットも登録可能"}>
          <NativeSelect aria-label="機密区分の上限" disabled={!manage} value={capValue(v.maxLevel)} onChange={(e) => set({ maxLevel: e.target.value })}>
            <NativeSelectOption value="">なし</NativeSelectOption>
            {capChoices().map((x) => <NativeSelectOption key={x.name} value={valueOf(x)}>{x.name}まで</NativeSelectOption>)}
            {v.maxLevel && !findLevel(current.value, v.maxLevel) ? <NativeSelectOption value={v.maxLevel}>{v.maxLevel}（設定ファイルの一覧になし）</NativeSelectOption> : null}
          </NativeSelect>
        </Field>
      ) : null}
      <Field label="管理者" note="この設定の変更">
        {v.managers.map((u) => <Tag key={u} label={st.nameOf(u)} onRemove={manage && v.managers.length > 1 ? () => set({ managers: v.managers.filter((x) => x !== u) }) : undefined}><PersonMark user={u} name /></Tag>)}
        {manage ? <PeoplePick label="管理者" value={v.managers} onChange={(managers) => set({ managers })}><Button variant="outline" size="sm"><PlusIcon />人</Button></PeoplePick> : null}
      </Field>
      <h3 className="mt-5 mb-2 text-sm font-semibold">状態のリスト</h3>
      <States p={p} d={d} options={options} setOptions={setOptions} manage={manage} set={set} />
      {manage ? (
        <div className="mt-8 flex items-center gap-3 border-t pt-4">
          <Button variant="outline" size="sm" onClick={archive}><ArchiveIcon />{p.archived ? "プロジェクトを再開" : "プロジェクトを終了"}</Button>
          <Note>{p.archived ? "一覧・かんばん・登録の選択肢に戻す" : "一覧・かんばん・登録の選択肢から外す。チケットは残る"}</Note>
        </div>
      ) : null}
    </div>
  );
}

/** ドラッグの並べ替え（つまみを持つ行。上下のキーでも）。 */
function useSort(list: Option[], onSort: (next: Option[]) => void) {
  const [drag, setDrag] = useState<{ id: string; before: string } | null>(null);
  const place = (y: number, box: HTMLElement): string => [...box.querySelectorAll<HTMLElement>("[data-option]")].find((el) => { const b = el.getBoundingClientRect(); return y < b.top + b.height / 2; })?.dataset.option ?? "";
  const grip = (o: Option) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => { e.currentTarget.setPointerCapture(e.pointerId); setDrag({ id: o.id, before: o.id }); },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => { if (drag) setDrag({ id: drag.id, before: place(e.clientY, e.currentTarget.closest<HTMLElement>("[data-sort]")!) }); },
    onPointerUp: () => { if (drag) onSort(moveBefore(list, drag.id, drag.before)); setDrag(null); },
    onPointerCancel: () => setDrag(null),
    onKeyDown: (e: React.KeyboardEvent) => {
      const i = list.findIndex((x) => x.id === o.id);
      if (e.key === "ArrowUp" && i > 0) { e.preventDefault(); onSort(moveBefore(list, o.id, list[i - 1].id)); }
      if (e.key === "ArrowDown" && i < list.length - 1) { e.preventDefault(); onSort(moveBefore(list, o.id, list[i + 2]?.id ?? "")); }
    },
  });
  /** 行の見た目（持っている行は薄く、入る所の上に線）。 */
  const look = (o: Option | null) => cn(drag && o && drag.id === o.id && "opacity-40", drag && drag.before === (o?.id ?? "") && drag.id !== o?.id && "border-t-2 border-t-primary");
  return { grip, look };
}
const Grip = ({ label, ...props }: { label: string } & React.ComponentProps<"button">) => <button type="button" aria-label={`${label} を並べ替え`} title="ドラッグか上下のキーで並べ替え" className="cursor-grab touch-none rounded p-1 text-muted-foreground hover:bg-muted" {...props}><GripVerticalIcon className="size-4" /></button>;

const COLS = "2rem minmax(12rem,1.4fr) 8rem 7rem 8rem 5rem 2.5rem";
const CLASS_COLOR: Record<StateClass, Color> = { TODO: "gray", DOING: "blue", DONE: "green" };

function States({ options, setOptions, manage, d }: Part) {
  const list = options.filter((o) => o.type === "STATE");
  const rest = options.filter((o) => o.type !== "STATE");
  const change = (next: Option[], moves?: Record<string, string>) => setOptions([...next, ...rest], moves);
  const patch = (id: string, part: Partial<Option>) => change(list.map((o) => (o.id === id ? { ...o, ...part } : o)));
  const { grip, look } = useSort(list, change);
  const [removing, setRemoving] = useState<Option | null>(null);
  const count = (id: string) => st.rows.value.filter((r) => r.state === id).length;
  const now = m.optionsOf(st.home.value, st.project.value, "STATE");
  /** 足す所は、完了の状態の前。 */
  const add = () => {
    const at = list.findIndex((o) => o.stateClass === "DONE");
    change(list.toSpliced(at < 0 ? list.length : at, 0, { id: newId("option"), project: st.project.value, type: "STATE", name: "", color: "gray", order: 0, active: true, stateClass: "DOING", limit: null, pauses: false }));
  };
  return (
    <>
      <div role="table" aria-label="状態のリスト" data-sort className="rounded-md border text-sm">
        <div role="row" className="grid items-center gap-2 border-b bg-muted/60 px-2 py-2 text-xs font-semibold text-muted-foreground" style={{ gridTemplateColumns: COLS }}>
          <span /><span role="columnheader">名前と色</span><span role="columnheader">区分</span><span role="columnheader" title="かんばんの列に入れておく件数の目安。達すると列の色が変わる">件数の上限</span><span role="columnheader" title="「目標の時間」を数えるか">目標の時間</span><span role="columnheader">チケット</span><span />
        </div>
        {list.map((o) => (
          <div key={o.id} role="row" data-option={o.id} className={cn("stateRow grid items-center gap-2 border-b px-2 py-1.5 last:border-b-0", look(o))} style={{ gridTemplateColumns: COLS }}>
            {manage ? <Grip label={o.name} {...grip(o)} /> : <span />}
            <span role="cell" className="flex items-center gap-1.5"><ColorPick label={`${o.name || "状態"} の色`} value={o.color} disabled={!manage} onChange={(color) => patch(o.id, { color })} />
              {manage ? <Input aria-label="状態の名前" autoFocus={!o.name} className="h-8 max-w-56 border-transparent font-semibold shadow-none hover:border-input" style={colorStyle(o.color)} maxLength={40} value={o.name} onChange={(e) => patch(o.id, { name: e.target.value })} /> : <OptionBadge option={o} />}</span>
            <span role="cell"><NativeSelect aria-label={`${o.name} の区分`} size="sm" disabled={!manage} value={o.stateClass} style={{ color: `color-mix(in srgb, ${colorOf(CLASS_COLOR[o.stateClass ?? "TODO"])} 70%, var(--foreground))` }} onChange={(e) => patch(o.id, { stateClass: e.target.value as StateClass, ...(e.target.value === "DOING" ? {} : { pauses: false }), ...(e.target.value === "DONE" ? { limit: null } : {}) })}>{m.CLASSES.map((c) => <NativeSelectOption key={c} value={c}>{m.CLASS_WORD[c]}</NativeSelectOption>)}</NativeSelect></span>
            <span role="cell">{o.stateClass === "DONE" ? <span className="text-muted-foreground">なし</span> : <Input type="number" min={1} max={999} aria-label={`${o.name} の件数の上限`} placeholder="なし" className="h-8 w-20" disabled={!manage} value={o.limit ?? ""} onChange={(e) => { const n = Math.floor(Number(e.target.value)); patch(o.id, { limit: e.target.value && n > 0 ? n : null }); }} />}</span>
            <span role="cell">{o.stateClass === "DONE" ? <span className="text-muted-foreground">終わり</span> : <NativeSelect aria-label={`${o.name} の目標の時間`} size="sm" disabled={!manage} value={o.pauses ? "stop" : "go"} onChange={(e) => patch(o.id, { pauses: e.target.value === "stop" })}><NativeSelectOption value="go">進む</NativeSelectOption><NativeSelectOption value="stop">止める</NativeSelectOption></NativeSelect>}</span>
            <span role="cell" className="text-muted-foreground tabular-nums">{count(o.id)}</span>
            {manage ? <Button variant="ghost" size="icon-sm" title="削除" aria-label={`状態「${o.name}」を削除`} onClick={() => { if (now.some((x) => x.id === o.id)) setRemoving(o); else change(list.filter((x) => x.id !== o.id)); }}><Trash2Icon /></Button> : null}
          </div>
        ))}
        <div className={cn("h-0", look(null))} />
      </div>
      {manage ? <div className="mt-2 flex items-center gap-3"><Button variant="outline" size="sm" onClick={add}><PlusIcon />状態</Button><Note>ドラッグで並べ替え。チケットのある状態を消すときは、移す先を選択</Note></div> : null}
      {Object.keys(d.moves).length ? <Note className="mt-2">保存すると移動: {Object.entries(d.moves).map(([a, b]) => `「${st.optionOf(a)?.name}」のチケット → 「${st.optionOf(b)?.name}」`).join("、")}</Note> : null}
      {removing ? <RemoveState o={removing} left={now.filter((x) => x.id !== removing.id && list.some((y) => y.id === x.id))} count={count(removing.id)} onClose={() => setRemoving(null)}
        onRemove={(to) => {
          // 前に消した状態の移し先が、いま消す状態なら、続けて移す
          const moves = Object.fromEntries(Object.entries(d.moves).map(([a, b]) => [a, b === removing.id ? to : b]));
          change(list.filter((x) => x.id !== removing.id), { ...moves, [removing.id]: to });
          setRemoving(null);
        }} /> : null}
    </>
  );
}

function RemoveState({ o, left, count, onRemove, onClose }: { o: Option; left: Option[]; count: number; onRemove: (to: string) => void; onClose: () => void }) {
  const [to, setTo] = useState(left.find((x) => x.stateClass === o.stateClass)?.id ?? left[0]?.id ?? "");
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>状態「{o.name}」を削除</DialogTitle><DialogDescription>この状態のチケット（一覧に {count} 件。90 日より前に終わったものも含む）を、選んだ状態へ移す。「保存」を押すまでは変わらない</DialogDescription></DialogHeader>
        <div className="flex items-center gap-2 text-sm">移す先<NativeSelect aria-label="移す先の状態" value={to} onChange={(e) => setTo(e.target.value)}>{left.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.name}</NativeSelectOption>)}</NativeSelect></div>
        <DialogFooter><Button variant="outline" onClick={onClose}>キャンセル</Button><Button variant="destructive" disabled={!to} onClick={() => onRemove(to)}>削除</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---- 種類と部品 ---------------------------------------------------------------------------------------------------

function Kinds(props: Part) {
  return (
    <div className="grid max-w-4xl grid-cols-2 gap-8">
      <Choices {...props} type="KIND" word="種類" note="チケットの分類（不具合・要望・作業など）。登録の窓に並ぶ" />
      <Choices {...props} type="PART" word="部品" note="どこの話か（画面・機能・担当の範囲など）。使わなければ空のまま" />
    </div>
  );
}
function Choices({ options, setOptions, manage, type, word, note }: Part & { type: "KIND" | "PART"; word: string; note: string }) {
  const list = options.filter((o) => o.type === type);
  const change = (next: Option[]) => setOptions(["STATE", "KIND", "PART"].flatMap((t) => (t === type ? next : options.filter((o) => o.type === t))));
  const patch = (id: string, part: Partial<Option>) => change(list.map((o) => (o.id === id ? { ...o, ...part } : o)));
  const { grip, look } = useSort(list, change);
  const count = (id: string) => st.rows.value.filter((r) => (type === "KIND" ? r.kind : r.part) === id).length;
  return (
    <div>
      <h3 className="text-sm font-semibold">{word}</h3>
      <Note className="mb-2">{note}</Note>
      <div role="table" aria-label={word} data-sort className="rounded-md border text-sm">
        {list.map((o) => (
          <div key={o.id} role="row" data-option={o.id} className={cn("grid grid-cols-[2rem_1.75rem_minmax(0,1fr)_3.5rem_2.25rem] items-center gap-1.5 border-b px-2 py-1.5 last:border-b-0", look(o))}>
            {manage ? <Grip label={o.name} {...grip(o)} /> : <span />}
            <ColorPick label={`${o.name || word} の色`} value={o.color} disabled={!manage} onChange={(color) => patch(o.id, { color })} />
            <Input aria-label={`${word}の名前`} autoFocus={manage && !o.name} className="h-8 border-transparent shadow-none hover:border-input" maxLength={40} disabled={!manage} value={o.name} onChange={(e) => patch(o.id, { name: e.target.value })} />
            <span className="text-right text-xs text-muted-foreground tabular-nums">{count(o.id)} 件</span>
            {manage ? <Button variant="ghost" size="icon-sm" title="一覧から外す（付けてあるチケットには名前が残る）" aria-label={`${word}「${o.name}」を削除`} onClick={() => change(list.filter((x) => x.id !== o.id))}><Trash2Icon /></Button> : null}
          </div>
        ))}
        <div className={cn("h-0", look(null))} />
        {list.length ? null : <Note className="p-3">{word}なし</Note>}
      </div>
      {manage ? <Button variant="outline" size="sm" className="mt-2" onClick={() => change([...list, { id: newId("option"), project: st.project.value, type, name: "", color: "gray", order: 0, active: true }])}><PlusIcon />{word}</Button> : null}
    </div>
  );
}

// ---- 新しいプロジェクト ----------------------------------------------------------------------------------------------

function MakeDialog() {
  const templates = st.home.value?.templates ?? [];
  const [t, setT] = useState<Template["id"]>(templates[0]?.id ?? "EMPTY");
  const [name, setName] = useState("");
  const [about, setAbout] = useState("");
  const [id] = useState(() => newId("project"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { making.value = false; };
  const send = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const color: Color = ({ DEV: "blue", WORK: "teal", AI: "purple", EMPTY: "gray" } as const)[t];
      const v = await call<{ project: Project }>("project_save", { newId: id, template: t, set: { name: name.trim(), description: about.trim(), color } });
      await st.reloadHome();
      close();
      status(`プロジェクト「${v.project.name}」を作成`);
      await st.show("settings", v.project.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) close(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader><DialogTitle>新しいプロジェクト</DialogTitle><DialogDescription>作った人が管理者になる。作れる人・状態・種類は、作成のあとに変更可能</DialogDescription></DialogHeader>
        <Input autoFocus aria-label="プロジェクトの名前" placeholder="名前" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) void send(); }} />
        <Textarea aria-label="説明" placeholder="説明（省略可）" rows={2} className="min-h-0" maxLength={2000} value={about} onChange={(e) => setAbout(e.target.value)} />
        <div role="radiogroup" aria-label="テンプレート" className="grid grid-cols-2 gap-2">
          {templates.map((x) => (
            <button key={x.id} type="button" role="radio" aria-checked={x.id === t} onClick={() => setT(x.id)} className={cn("flex flex-col items-start rounded-lg border p-3 text-left hover:border-primary/60", x.id === t && "border-primary bg-accent/40 ring-1 ring-primary")}>
              <span className="text-sm font-semibold">{x.name}</span>
              <span className="mb-1.5 block text-xs text-muted-foreground">{x.about}</span>
              <span className="flex flex-wrap gap-1">{x.options.filter((o) => o.type === "STATE").map((o) => <OptionBadge key={o.id || o.name} option={o} className="text-[11px]" />)}</span>
            </button>
          ))}
        </div>
        {error ? <Notice tone="bad" quiet>{error}</Notice> : null}
        <DialogFooter><Button variant="outline" disabled={busy} onClick={close}>キャンセル</Button><Button disabled={!name.trim() || busy} onClick={() => void send()}>{busy ? <Spinner /> : null}作成</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
