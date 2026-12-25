// 「観測記録の作成」の選ぶ欄（分類の 1 段・活動・確度）: 少なければボタンを並べ、多ければ選ぶ欄に。
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";

/** ボタンで並べる数（これより多ければ選ぶ欄）。 */
const CHIPS = 12;

export function Choices({ label, options, value, set, disabled, className = "" }: {
  label: string; options: string[]; value: string; set: (v: string) => void; disabled?: boolean; className?: string;
}) {
  if (options.length > CHIPS) {
    return (
      <NativeSelect size="sm" className={`max-w-full ${className}`} value={value} aria-label={label} disabled={disabled} onChange={(e) => set(e.target.value)}>
        <NativeSelectOption value="">（{label}を選択）</NativeSelectOption>
        {options.map((o) => <NativeSelectOption key={o} value={o}>{o}</NativeSelectOption>)}
      </NativeSelect>
    );
  }
  return (
    <div role="group" aria-label={label} className={`flex flex-wrap gap-1 ${className}`}>
      {options.map((o) => (
        <Button key={o} type="button" size="xs" variant={o === value ? "default" : "outline"} aria-pressed={o === value} disabled={disabled} onClick={() => set(o)}>{o}</Button>
      ))}
    </div>
  );
}
