// 空間 ETL の右の欄で使う入力の部品（ラベルつきの 1 行・候補つきの文字・選ぶ欄・ボタンで選ぶ・列のチェックの一覧）。
import { useId, type ReactNode } from "react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Checkbox } from "@/components/ui/checkbox";
import { CommitInput, Note } from "@/components/app";
import { cn } from "@/lib/utils";
import type { FieldInfo } from "./model";

/** 見出しと入力（縦に並べる。右の欄は狭いので）。 */
export function Row({ label, children, note, className }: { label: ReactNode; children?: ReactNode; note?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-1 py-1", className)}>
      <div className="text-xs text-muted-foreground">{label}</div>
      {children}
      {note ? <Note>{note}</Note> : null}
    </div>
  );
}

/** 打ち終えたら渡す文字（候補 options は datalist。自由に書ける）。 */
export function Text({ value, onCommit, options, placeholder, mono, label, className }: {
  value: string | number | undefined; onCommit: (v: string) => void; options?: { value: string; label?: string }[]; placeholder?: string;
  mono?: boolean; label?: string; className?: string;
}) {
  const id = useId();
  return (
    <>
      <CommitInput aria-label={label} value={value ?? ""} onCommit={onCommit} placeholder={placeholder} list={options?.length ? id : undefined}
        className={cn("h-8 text-sm", mono && "font-mono text-xs", className)} />
      {options?.length ? (
        <datalist id={id}>{options.map((o) => <option key={o.value} value={o.value}>{o.label ?? ""}</option>)}</datalist>
      ) : null}
    </>
  );
}

/** 選ぶ欄。 */
export function Select({ value, onChange, options, label, className, empty }: {
  value: string; onChange: (v: string) => void; options: [string, string][]; label?: string; className?: string; empty?: string;
}) {
  const known = options.some(([k]) => k === value);
  return (
    <NativeSelect aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn("h-8 w-full text-sm", className)}>
      {empty !== undefined ? <NativeSelectOption value="">{empty}</NativeSelectOption> : null}
      {!known && value ? <NativeSelectOption value={value}>{value}</NativeSelectOption> : null}
      {options.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
    </NativeSelect>
  );
}

/** ボタンで 1 つ選ぶ（2〜5 つのとき）。 */
export function Choice({ value, onChange, options, label }: { value: string; onChange: (v: string) => void; options: [string, string][]; label: string }) {
  return (
    <ToggleGroup type="single" size="sm" variant="outline" value={value} aria-label={label} className="w-full"
      onValueChange={(v) => { if (v) onChange(v); }}>
      {options.map(([k, l]) => <ToggleGroupItem key={k} value={k} className="flex-1 text-xs">{l}</ToggleGroupItem>)}
    </ToggleGroup>
  );
}

/** チェックボックスと名前。 */
export function Tick({ checked, onChange, children, title }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; title?: string }) {
  return (
    <label title={title} className="inline-flex cursor-pointer items-center gap-1.5 text-sm select-none">
      <Checkbox checked={checked} onCheckedChange={(v) => onChange(v === true)} />
      {children}
    </label>
  );
}

/** 列の表示名（別名があれば添える）。 */
export const fieldText = (f: FieldInfo) => (f.alias && f.alias !== f.name ? `${f.name}（${f.alias}）` : f.name);

/** 列の名前の候補（datalist 用）。 */
export const fieldOptions = (fields: FieldInfo[]) => fields.map((f) => ({ value: f.name, label: f.alias && f.alias !== f.name ? f.alias : f.type }));

/** 列を選ぶ（候補から。候補がなければ書く）。 */
export function FieldSelect({ value, onChange, fields, label, empty }: { value: string; onChange: (v: string) => void; fields: FieldInfo[]; label: string; empty?: string }) {
  if (!fields.length) return <Text value={value} onCommit={onChange} label={label} placeholder="列の名前" mono />;
  return <Select value={value} onChange={onChange} options={fields.map((f) => [f.name, fieldText(f)])} label={label} empty={empty ?? "（選ぶ）"} />;
}

/** 列の名前の並び（チェックで選ぶ。候補にない名前も残す）。 */
export function FieldChecks({ value, onChange, fields, label, extra }: {
  value: string[]; onChange: (v: string[]) => void; fields: FieldInfo[]; label: string; extra?: FieldInfo[];
}) {
  const all = [...(extra ?? []), ...fields];
  const names = new Set(all.map((f) => f.name));
  const unknown = value.filter((v) => !names.has(v));
  if (!all.length) {
    return <Text value={value.join(", ")} onCommit={(t) => onChange(t.split(/[,、\s]+/).map((x) => x.trim()).filter(Boolean))} label={label}
      placeholder="列の名前（, 区切り）" mono />;
  }
  return (
    <div role="group" aria-label={label} className="flex max-h-48 flex-col gap-1 overflow-auto rounded-md border px-2 py-1.5">
      {[...unknown.map((n) => ({ name: n } as FieldInfo)), ...all].map((f) => (
        <Tick key={f.name} checked={value.includes(f.name)} onChange={(on) => onChange(on ? [...value, f.name] : value.filter((x) => x !== f.name))}>
          <span className="font-mono text-xs">{f.name}</span>
          {f.alias && f.alias !== f.name ? <span className="text-xs text-muted-foreground">{f.alias}</span> : null}
        </Tick>
      ))}
    </div>
  );
}

/** 並び（上・下・消す）の行のボタン。 */
export function RowButtons({ i, n, onMove, onRemove }: { i: number; n: number; onMove: (from: number, to: number) => void; onRemove: () => void }) {
  return (
    <span className="ml-auto flex shrink-0 items-center">
      <Button variant="ghost" size="icon-xs" title="上へ" aria-label="上へ" disabled={i === 0} onClick={() => onMove(i, i - 1)}><ArrowUpIcon /></Button>
      <Button variant="ghost" size="icon-xs" title="下へ" aria-label="下へ" disabled={i === n - 1} onClick={() => onMove(i, i + 1)}><ArrowDownIcon /></Button>
      <Button variant="ghost" size="icon-xs" title="除く" aria-label="除く" onClick={onRemove}><XIcon /></Button>
    </span>
  );
}

export function AddButton({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return <Button variant="outline" size="xs" className="self-start" onClick={onClick} disabled={disabled}><PlusIcon />{children}</Button>;
}

/** 並びの中の 1 つを動かした並び。 */
export function moved<T>(list: T[], from: number, to: number): T[] {
  const out = [...list];
  const [x] = out.splice(from, 1);
  out.splice(to, 0, x);
  return out;
}

/** 実行時の値を差し込むボタン（押すと {名前} を足す）。 */
export function ParamChips({ names, onPick }: { names: string[]; onPick: (text: string) => void }) {
  if (!names.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-1">
      <span className="text-[11px] text-muted-foreground">差し込む:</span>
      {[...names, "now"].map((n) => (
        <button key={n} type="button" className="rounded border bg-muted px-1.5 font-mono text-[11px] hover:bg-accent" title={n === "now" ? "実行した時刻" : `実行時の値「${n}」`}
          onClick={() => onPick(`{${n}}`)}>{`{${n}}`}</button>
      ))}
    </div>
  );
}
