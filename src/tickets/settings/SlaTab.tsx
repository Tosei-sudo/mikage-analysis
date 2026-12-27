// 設定「目標の時間」（SLA）: 営業時間と、優先度ごとの初動・解決の目標。計算は MIKAGE（報告から数え、「目標の時間を止める」状態の間は進まない）。
import { useState } from "react";
import { Input } from "@/components/ui/input";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { CommitInput, FieldRow, Note } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Priority, Project } from "../api";
import { PRIORITIES, PRIORITY_WORD, dayField, dayValue } from "../model";
import { minutesWord, shortDay, weekdayText } from "../more/days";
import { Chip } from "../more/parts";
import { DayInput, PriorityMark } from "../parts";
import { Part, SettingForm, useSetting } from "./draft";
import { DAYS, type Sla, type Target, minutesOf, readSla, slaProblem, workDays } from "./model";

export function SlaTab({ project }: { project: Project }) {
  const draft = useSetting(project, "SLA", readSla);
  const v = draft.value;
  const hours = (part: Partial<Sla["hours"]>) => draft.set({ ...v, hours: { ...v.hours, ...part } });
  const target = (p: Priority, part: Partial<Target>) => {
    const next = { ...(v.targets[p] ?? { response: null, resolve: null }), ...part };
    const targets = { ...v.targets, [p]: next };
    if (next.response === null && next.resolve === null) delete targets[p];
    draft.set({ ...v, targets });
  };
  return (
    <SettingForm project={project} draft={draft} problem={slaProblem(v)} about="報告から初動（担当が動き始めるまで）と解決（完了まで）の目標。営業時間だけで数え、過ぎると一覧とレポートに出る">
      <Part title="優先度ごとの目標" about="空欄は目標なし">
        <table className="w-full max-w-2xl border-collapse text-sm">
          <thead><tr className="bg-muted text-xs text-muted-foreground">{["優先度", "初動", "解決"].map((t) => <th key={t} className="border px-3 py-1.5 text-left font-semibold">{t}</th>)}</tr></thead>
          <tbody>
            {PRIORITIES.map((p) => (
              <tr key={p}>
                <td className="border px-3 py-1.5"><PriorityMark value={p} /></td>
                <td className="border px-3 py-1.5"><Hours label={`${PRIORITY_WORD[p]}の初動の目標（時間）`} minutes={v.targets[p]?.response ?? null} sla={v} onChange={(response) => target(p, { response })} /></td>
                <td className="border px-3 py-1.5"><Hours label={`${PRIORITY_WORD[p]}の解決の目標（時間）`} minutes={v.targets[p]?.resolve ?? null} sla={v} onChange={(resolve) => target(p, { resolve })} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Part>
      <Part title="営業時間">
        <div className="flex flex-col gap-1">
          <FieldRow label="時間">
            <Input type="time" className="h-8 w-28" aria-label="営業時間の始まり" value={v.hours.from} onChange={(e) => { if (e.target.value) hours({ from: e.target.value }); }} />
            <span className="text-xs text-muted-foreground">〜</span>
            <Input type="time" className="h-8 w-28" aria-label="営業時間の終わり" value={v.hours.to} onChange={(e) => { if (e.target.value) hours({ to: e.target.value }); }} />
          </FieldRow>
          <FieldRow label="営業日">
            <ToggleGroup type="multiple" variant="outline" size="sm" aria-label="営業日" value={v.hours.days.map(String)} onValueChange={(d) => hours({ days: d.map(Number).sort((a, b) => a - b) })}>
              {DAYS.map(([n, w]) => <ToggleGroupItem key={n} value={String(n)} className="px-3 text-xs">{w}</ToggleGroupItem>)}
            </ToggleGroup>
          </FieldRow>
          <FieldRow label="休業日" note="祝日・年末年始など。営業時間として数えない">
            {v.hours.holidays.map((d) => { const at = dayValue(d, false)!; return <Chip key={d} tone="muted" label={d} onRemove={() => hours({ holidays: v.hours.holidays.filter((x) => x !== d) })}>{shortDay(at)}（{weekdayText(at)}）</Chip>; })}
            <AddHoliday onAdd={(d) => { if (!v.hours.holidays.includes(d)) hours({ holidays: [...v.hours.holidays, d].sort() }); }} />
          </FieldRow>
        </div>
      </Part>
    </SettingForm>
  );
}

/** 選ぶ（Enter・ほかの欄へ移る）と足し、欄は空に戻す。 */
function AddHoliday({ onAdd }: { onAdd: (day: string) => void }) {
  const [n, setN] = useState(0);
  return (
    <span onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}>
      <DayInput key={n} label="休業日を追加" className="h-7 w-36 text-xs" value={null} onChange={(ms) => { if (ms !== null) { onAdd(dayField(ms)); setN(n + 1); } }} />
    </span>
  );
}

/** 時間の欄（分で持つ）。右に、分・営業日での言い方。 */
function Hours({ label, minutes, sla, onChange }: { label: string; minutes: number | null; sla: Sla; onChange: (minutes: number | null) => void }) {
  const [wrong, setWrong] = useState(false);
  const days = workDays(minutes, sla.hours);
  return (
    <span className="flex items-center gap-2">
      <CommitInput className={cn("h-8 w-20 text-right tabular-nums", wrong && "border-destructive")} inputMode="decimal" aria-label={label} aria-invalid={wrong || undefined} placeholder="なし" value={minutes === null ? "" : Math.round((minutes / 60) * 100) / 100}
        onCommit={(text) => { const m = minutesOf(text); setWrong(m === undefined); if (m !== undefined) onChange(m); }} />
      <span className="text-xs text-muted-foreground">時間</span>
      {wrong ? <Note className="text-destructive">0 より大きい数</Note> : minutes !== null && (minutes < 60 || days) ? <Note>{days || minutesWord(minutes)}</Note> : null}
    </span>
  );
}
