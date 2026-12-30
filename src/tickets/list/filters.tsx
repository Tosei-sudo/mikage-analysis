// 絞り込みの条件: 札（「状態: 未完了 ×」）と、項目ごとの候補。一覧とかんばんで使う。
import { useMemo, useState, type ReactNode } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { PickList, type Choice } from "@/components/pick";
import { cn } from "@/lib/utils";
import type { Option, Plan, Row } from "../api";
import * as m from "../model";
import { OptionBadge, personChoices, priorityChoices } from "../parts";
import * as st from "../state";

const special = (field: string): Choice[] => (m.SPECIAL[field] ?? []).map(([value, label]) => ({ value, label }));

/** 項目の候補（すべてのプロジェクトを見ているときは、プロジェクトの名前でまとめる）。 */
export function choicesFor(field: string, project: string, rows: Row[]): Choice[] {
  const home = st.home.value;
  const list = project ? [project] : st.projects.value.map((p) => p.id);
  const group = (id: string) => (project ? undefined : st.projectOf(id)?.name);
  const options = (type: Option["type"]) => list.flatMap((p) => m.optionsOf(home, p, type).map((o) => ({ value: o.id, label: o.name, show: <OptionBadge option={o} />, group: group(p), words: group(p) })));
  const plans = (type: Plan["type"]) => list.flatMap((p) => (home?.plans ?? []).filter((x) => x.project === p && x.type === type).map((x) => ({ value: x.id, label: x.name, group: group(p) })));
  const people = () => personChoices(st.people.value, project);
  switch (field) {
    case "state": return [...special(field), ...options("STATE")];
    case "kind": return options("KIND");
    case "part": return [...special(field), ...options("PART")];
    case "assignee": case "reporter": return [...special(field), ...people()];
    case "priority": return priorityChoices;
    case "impact": return m.IMPACTS.map((v) => ({ value: v, label: m.IMPACT_WORD[v] }));
    case "label": return [...special(field), ...labelsIn(rows).map((v) => ({ value: v, label: v }))];
    case "sprint": return [...special(field), ...plans("SPRINT")];
    case "release": return [...special(field), ...plans("RELEASE")];
    default: return special(field);
  }
}
/** 使っているラベル（多い順）。 */
export function labelsIn(rows: Row[]): string[] {
  const n = new Map<string, number>();
  for (const r of rows) for (const x of r.labels) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).map(([x]) => x);
}

/** 条件の値の言葉。 */
export function wordOf(field: string, v: string): string {
  const s = m.SPECIAL[field]?.find(([k]) => k === v)?.[1];
  if (s) return s;
  switch (field) {
    case "state": case "kind": case "part": return st.optionOf(v)?.name ?? "（不明）";
    case "assignee": case "reporter": return st.nameOf(v);
    case "priority": return m.PRIORITY_WORD[v as Row["priority"]] ?? v;
    case "impact": return m.IMPACT_WORD[v as "STOP"] ?? v;
    case "sprint": case "release": return st.planOf(v)?.name ?? "（不明）";
    default: return v;
  }
}

function Chip({ field, start, onEmpty }: { field: string; start?: boolean; onEmpty: () => void }) {
  const [open, setOpen] = useState(Boolean(start));
  const values = st.filterNow.value[field] ?? [];
  const rows = st.inProject.value;
  const project = st.project.value;
  const choices = useMemo(() => (open ? choicesFor(field, project, rows) : []), [open, field, project, rows]);
  const label = m.FIELD_WORD[field];
  const words = values.map((v) => wordOf(field, v));
  return (
    <span className={cn("filterChip inline-flex h-7 items-center rounded-full border bg-background text-xs", values.length && "border-primary/50 bg-accent")}>
      <Popover open={open} onOpenChange={(v) => { setOpen(v); if (!v && !values.length) onEmpty(); }}>
        <PopoverTrigger asChild>
          <button type="button" aria-label={`条件: ${label}`} className={cn("h-full max-w-64 overflow-hidden rounded-full pl-3 text-ellipsis whitespace-nowrap", values.length ? "pr-1" : "pr-3")} title={words.join("・")}>
            {label}: {words.length ? words.join("・") : "すべて"}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-64 p-1.5">
          <PickList label={label} multi choices={choices} value={values} onChange={(v) => st.setFilter(field, v)} />
        </PopoverContent>
      </Popover>
      {values.length ? <button type="button" aria-label={`条件「${label}」を解除`} title="解除" className="mr-1.5 rounded-full p-0.5 hover:bg-background" onClick={() => { st.setFilter(field, []); onEmpty(); }}><XIcon className="size-3" /></button> : null}
    </span>
  );
}

/** 条件の札の並び。always: いつも出す項目。hide: 札にしない項目（効いていないもの）。 */
export function FilterChips({ always, hide = [], children }: { always: string[]; hide?: string[]; children?: ReactNode }) {
  const [added, setAdded] = useState<string[]>([]);
  const now = st.filterNow.value;
  const shown = [...always, ...Object.keys(m.FIELD_WORD).filter((f) => !always.includes(f) && ((now[f]?.length && !hide.includes(f)) || added.includes(f)))];
  const rest = Object.keys(m.FIELD_WORD).filter((f) => !shown.includes(f));
  return (
    <div role="group" aria-label="条件" className="flex flex-wrap items-center gap-1.5">
      {shown.map((f) => <Chip key={f} field={f} start={added.at(-1) === f && !now[f]?.length} onEmpty={() => setAdded((v) => v.filter((x) => x !== f))} />)}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="outline" size="sm" aria-label="条件" title="条件を追加" className="rounded-full font-normal"><PlusIcon /><span className="@max-2xl:hidden">条件</span></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="start" onCloseAutoFocus={(e) => e.preventDefault()}>
          {rest.map((f) => <DropdownMenuItem key={f} onSelect={() => setAdded((v) => [...v.filter((x) => x !== f), f])}>{m.FIELD_WORD[f]}</DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
      {children}
    </div>
  );
}
