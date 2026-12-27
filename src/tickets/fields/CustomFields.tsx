// プロジェクトの独自の項目（設定「項目」）の入力。詳細・登録の窓・テンプレートの、2 列の格子に並べる。変えた項目だけを onChange に渡す。
import { useState } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { CommitInput } from "@/components/app";
import { Fact } from "../detail/Fact";
import { oneSetting } from "../more/base";
import { DayInput, PersonPick, Picker } from "../parts";
import { type Field, type Fields, customKey, fieldsFor, readFields } from "../settings/model";

const settingOf = (project: string): Fields => {
  const s = oneSetting(project, "FIELD");
  return readFields(s?.active === false ? {} : s?.body);
};
/** 設定で使わないことにした項目か（影響・見積もりなど）。 */
export const isHidden = (project: string, field: string): boolean => settingOf(project).hidden.includes(field);
/** その状態に入るときに要る項目（"*" は作るとき）。独自の項目は custom:<ID>。 */
export const requiredFor = (project: string, state: string): string[] => settingOf(project).required[state] ?? [];

export function CustomFields({ project, kind, state, values, onChange, disabled }: {
  project: string; kind: string; state: string; values: Record<string, unknown>; onChange: (part: Record<string, unknown>) => void; disabled?: boolean;
}) {
  const setting = settingOf(project);
  const need = setting.required[state] ?? [];
  return fieldsFor(setting, kind).map((f) => (
    <Fact key={f.id} wide={f.type === "long" || f.type === "multi"} title={f.help || undefined}
      label={<>{f.name}{need.includes(customKey(f.id)) ? <span className="ml-1 text-destructive" title="必須">*</span> : null}</>}>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 py-0.5"><One field={f} value={values[f.id]} disabled={disabled} onChange={(v) => onChange({ [f.id]: v })} /></div>
    </Fact>
  ));
}

function One({ field: f, value, onChange, disabled }: { field: Field; value: unknown; onChange: (v: unknown) => void; disabled?: boolean }) {
  const [wrong, setWrong] = useState(false);
  const text = typeof value === "string" || typeof value === "number" ? String(value) : "";
  switch (f.type) {
    case "long": return <Long key={text} label={f.name} value={text} disabled={disabled} onChange={onChange} />;
    case "number": return (
      <>
        <CommitInput className="h-8 w-28 text-right tabular-nums" inputMode="decimal" aria-label={f.name} aria-invalid={wrong || undefined} disabled={disabled} value={text}
          onCommit={(t) => { const n = Number(t.normalize("NFKC").replaceAll(",", "")); const bad = Boolean(t.trim()) && !Number.isFinite(n); setWrong(bad); if (!bad) onChange(t.trim() ? n : null); }} />
        {wrong ? <span className="text-xs text-destructive">数で入力</span> : null}
      </>
    );
    case "date": return <DayInput label={f.name} disabled={disabled} value={typeof value === "number" ? value : null} onChange={onChange} />;
    case "choice": return (
      <NativeSelect size="sm" aria-label={f.name} disabled={disabled} value={text} onChange={(e) => onChange(e.target.value || null)}>
        <NativeSelectOption value="">なし</NativeSelectOption>
        {[...new Set([...(f.choices ?? []), ...(text ? [text] : [])])].map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
      </NativeSelect>
    );
    case "multi": {
      const now = Array.isArray(value) ? value.map(String) : [];
      return <Picker size="sm" multi label={f.name} disabled={disabled} choices={[...new Set([...(f.choices ?? []), ...now])].map((c) => ({ value: c, label: c }))} value={now} onChange={(v) => onChange(v.length ? v : null)} />;
    }
    case "check": return <Checkbox aria-label={f.name} disabled={disabled} checked={value === true} onCheckedChange={(v) => onChange(v === true ? true : null)} />;
    case "person": return <PersonPick size="sm" label={f.name} disabled={disabled} value={text} onChange={(v) => onChange(v || null)} />;
    default: return <CommitInput className="h-8 min-w-0 flex-1" maxLength={500} aria-label={f.name} disabled={disabled} value={text} onCommit={(t) => onChange(t.trim() || null)} />;
  }
}

/** 複数行の文字（ほかへ移ったときに渡す）。 */
function Long({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: unknown) => void; disabled?: boolean }) {
  const [text, setText] = useState(value);
  return <Textarea className="min-h-16 text-sm" maxLength={4000} aria-label={label} disabled={disabled} value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { if (text !== value) onChange(text.trim() ? text : null); }} />;
}
