// 列を選ぶ欄（ダッシュボードの窓）。
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

export function ColumnSelect({ value, columns, onChange, none, label }: { value: string; columns: string[]; onChange: (v: string) => void; none: string; label: string }) {
  const list = value && !columns.includes(value) ? [value, ...columns] : columns;
  return (
    <NativeSelect size="sm" value={value} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{none}</NativeSelectOption>
      {list.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
    </NativeSelect>
  );
}
