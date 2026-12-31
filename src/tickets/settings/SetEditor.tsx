// 新しいチケットに入れておく値（テンプレート・繰り返し）と、自動化の条件・動作の値を選ぶ欄。
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { type Choice } from "@/components/pick";
import { CommitInput, FieldRow } from "@/components/app";
import type { Priority } from "../api";
import { CLASSES, CLASS_WORD, IMPACTS, IMPACT_WORD, PRIORITIES, PRIORITY_WORD } from "../model";
import { oneSetting, optionsOf } from "../more/base";
import { ChipList } from "../more/parts";
import { OptionPick, PersonPick, PlanPick, optionChoice, priorityChoices } from "../parts";
import * as st from "../state";
import { CustomFields } from "../fields/CustomFields";
import { type Child, type Pick, RULE_FIELDS, fieldsFor, readFields } from "./model";

type Values = Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** 値の選択肢（決まった一覧から選ぶ項目）。 */
export function valueChoices(project: string, pick: Pick): Choice[] {
  switch (pick) {
    case "kind": return optionsOf(project, "KIND").map(optionChoice);
    case "state": return optionsOf(project, "STATE").map(optionChoice);
    case "part": return optionsOf(project, "PART").map(optionChoice);
    case "priority": return priorityChoices;
    case "impact": return IMPACTS.map((i) => ({ value: i, label: IMPACT_WORD[i] }));
    case "class": return CLASSES.map((c) => ({ value: c, label: CLASS_WORD[c] }));
    case "person": return st.people.value.map((p) => ({ value: p.user, label: p.name, words: p.user }));
    case "sprint": case "release": return (st.home.value?.plans ?? []).filter((p) => p.project === project && p.type === pick.toUpperCase() && p.status !== "DONE").map((p) => ({ value: p.id, label: p.name }));
    default: return [];
  }
}
/** 値の言葉（決まりの文に出す）。 */
export function valueWords(field: string, value: unknown): string {
  const v = text(value) || (value === null || value === undefined ? "" : String(value));
  if (field === "team") return st.home.value?.teams.find((t) => t.id === v)?.name ?? "（削除済みのチーム）";
  const pick = RULE_FIELDS.find((f) => f.field === field)?.pick;
  if (pick === "kind" || pick === "state" || pick === "part") return st.optionOf(v)?.name ?? "（削除済みの選択肢）";
  if (pick === "priority") return PRIORITY_WORD[v as Priority] ?? v;
  if (pick === "impact") return IMPACT_WORD[v as keyof typeof IMPACT_WORD] ?? v;
  if (pick === "class") return CLASS_WORD[v as keyof typeof CLASS_WORD] ?? v;
  if (pick === "person") return st.nameOf(v);
  if (pick === "sprint" || pick === "release") return st.planOf(v)?.name ?? "（削除済みの計画）";
  return v;
}

/** 自動化の値の欄（1 つ。none があれば「空にする」も）。 */
export function ValuePick({ project, pick, value, onChange, label, none }: { project: string; pick: Pick; value: string; onChange: (v: string) => void; label: string; none?: string }) {
  if (pick === "person") return <PersonPick size="sm" className="min-w-32" label={label} project={project} value={value} none={none ?? "選択"} onChange={onChange} />;
  if (pick === "text") return <Input className="h-8 w-44 text-sm" aria-label={label} value={value} maxLength={200} onChange={(e) => onChange(e.target.value)} />;
  const list = valueChoices(project, pick);
  return (
    <NativeSelect size="sm" aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none ?? "選択"}</NativeSelectOption>
      {value && !list.some((c) => c.value === value) ? <NativeSelectOption value={value}>{valueWords(pick, value)}</NativeSelectOption> : null}
      {list.map((c) => <NativeSelectOption key={c.value} value={c.value}>{c.label}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** 新しいチケットに入れておく値。空の項目は持たない。 */
export function SetEditor({ project, value, onChange, titleHint }: { project: string; value: Values; onChange: (v: Values) => void; titleHint?: string }) {
  const put = (key: string, v: unknown) => {
    const next = { ...value, [key]: v };
    if (v === "" || v === null || v === undefined || (Array.isArray(v) && !v.length)) delete next[key];
    onChange(next);
  };
  const custom = (value.custom && typeof value.custom === "object" ? value.custom : {}) as Values;
  const kind = text(value.kind);
  const fields = fieldsFor(readFields(oneSetting(project, "FIELD")?.body), kind);
  return (
    <div className="flex flex-col gap-1">
      <FieldRow as="label" label="題名"><Input value={text(value.title)} maxLength={255} placeholder={titleHint} onChange={(e) => put("title", e.target.value)} /></FieldRow>
      <FieldRow as="label" label="内容" className="items-start"><Textarea className="min-h-24 text-sm" value={text(value.body)} onChange={(e) => put("body", e.target.value)} /></FieldRow>
      <div className="grid grid-cols-2 gap-x-6">
        <FieldRow label="種類"><OptionPick size="sm" className="w-full" project={project} type="KIND" label="種類" none="なし" value={kind} onChange={(v) => put("kind", v)} /></FieldRow>
        <FieldRow label="優先度">
          <NativeSelect size="sm" aria-label="優先度" value={text(value.priority)} onChange={(e) => put("priority", e.target.value)}>
            <NativeSelectOption value="">なし（中）</NativeSelectOption>{PRIORITIES.map((p) => <NativeSelectOption key={p} value={p}>{PRIORITY_WORD[p]}</NativeSelectOption>)}
          </NativeSelect>
        </FieldRow>
        <FieldRow label="担当"><PersonPick size="sm" className="w-full" project={project} value={text(value.assignee)} onChange={(v) => put("assignee", v)} /></FieldRow>
        <FieldRow label="部品"><OptionPick size="sm" className="w-full" project={project} type="PART" label="部品" none="なし" value={text(value.part)} onChange={(v) => put("part", v)} /></FieldRow>
        <FieldRow label="見積もり"><CommitInput className="h-8 w-20 text-right" inputMode="decimal" aria-label="見積もり（時間）" value={typeof value.estimate === "number" ? value.estimate : ""}
          onCommit={(t) => { const n = Number(t.normalize("NFKC")); if (!t.trim() || (Number.isFinite(n) && n >= 0)) put("estimate", t.trim() ? n : null); }} /><span className="text-xs text-muted-foreground">時間</span></FieldRow>
        <FieldRow label="スプリント"><PlanPick size="sm" className="w-full" project={project} type="SPRINT" label="スプリント" value={text(value.sprint)} onChange={(v) => put("sprint", v)} /></FieldRow>
      </div>
      <FieldRow label="ラベル"><Labels value={texts(value.labels)} project={project} onChange={(v) => put("labels", v)} /></FieldRow>
      {fields.length ? <div className="@container"><div className="grid grid-cols-2 gap-x-4"><CustomFields project={project} kind={kind} state="" values={custom} onChange={(part) => { const next = Object.fromEntries(Object.entries({ ...custom, ...part }).filter(([, v]) => v !== null && v !== "" && v !== undefined)); put("custom", Object.keys(next).length ? next : null); }} /></div></div> : null}
    </div>
  );
}

/** ラベル: 使っているものから選ぶか、入れて Enter。 */
export function Labels({ value, project, onChange, label = "ラベル" }: { value: string[]; project: string; onChange: (v: string[]) => void; label?: string }) {
  const used = [...new Set(st.rows.value.filter((r) => !project || r.project === project).flatMap((r) => r.labels))].sort((a, b) => a.localeCompare(b, "ja"));
  return (
    <>
      <ChipList label={label} values={value} choices={[...new Set([...used, ...value])].map((l) => ({ value: l, label: l }))} onChange={onChange} />
      <Input className="h-6 w-32 text-xs" maxLength={64} placeholder="新しいラベル" aria-label={`新しい${label}`} onBlur={(e) => { const t = e.target.value.trim(); e.target.value = ""; if (t && !value.includes(t)) onChange([...value, t]); }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const t = e.currentTarget.value.trim();
          e.currentTarget.value = "";
          if (t && !value.includes(t)) onChange([...value, t]);
        }} />
    </>
  );
}

/** いっしょに作るサブチケット（題名と担当）。 */
export function Children({ project, value, onChange }: { project: string; value: Child[]; onChange: (v: Child[]) => void }) {
  const put = (i: number, part: Partial<Child>) => onChange(value.map((c, j) => (j === i ? { ...c, ...part } : c)));
  return (
    <FieldRow label="サブチケット" className="items-start">
      <div className="flex w-full flex-col gap-1.5">
        {value.map((c, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <Input autoFocus={!c.title && i === value.length - 1} className="h-8 min-w-0 flex-1" maxLength={255} placeholder="題名" aria-label={`サブチケット ${i + 1} の題名`} value={c.title} onChange={(e) => put(i, { title: e.target.value })}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); if (c.title.trim()) onChange([...value, { title: "" }]); } }} />
            <PersonPick size="sm" className="w-36" label={`サブチケット ${i + 1} の担当`} none="担当なし" project={project} value={text(c.assignee)} onChange={(v) => { const { assignee: _old, ...rest } = c; onChange(value.map((x, j) => (j === i ? { ...rest, ...(v ? { assignee: v } : {}) } : x))); }} />
            <Button type="button" variant="ghost" size="icon-sm" aria-label={`サブチケット ${i + 1} を削除`} title="削除" onClick={() => onChange(value.filter((_, j) => j !== i))}><XIcon /></Button>
          </div>
        ))}
        <Button type="button" variant="outline" size="xs" className="self-start" onClick={() => onChange([...value, { title: "" }])}><PlusIcon />サブチケット</Button>
      </div>
    </FieldRow>
  );
}
/** 題名のない行を除いた形（保存するとき）。 */
export const keptChildren = (list: Child[]): Child[] => list.filter((c) => c.title.trim()).map((c) => ({ ...c, title: c.title.trim() }));
