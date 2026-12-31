// 「組み立て」の右の欄の部品: 列を選ぶ・条件の行・まとめる列・集計・つなぐ列など（Settings.tsx と SettingsMore.tsx で共通）。
import type { ReactNode } from "react";
import { PlusIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, FieldRow, Note } from "@/components/app";
import { AGGREGATES, type Figure, JOIN_TYPES } from "../../../sql/builder";
import { TIME_BINS, type TimeBin } from "../../../sql/bins";
import type { Column } from "../../../sql/engine";
import { type Grouped, type Joining, type Key, type Kind, type NodeOf, OPS, type Op, type Picked, type Rule, pickedOf } from "../../../sql/flow";
import * as fs from "./state";

/** 部品 1 つの設定の欄に渡すもの。from: その口の入力の列。 */
export interface BodyProps<K extends Kind> { n: NodeOf<K>; set: (change: Partial<Omit<NodeOf<K>, "kind" | "id">>) => void; from: (port: string) => Column[] }
export type Bodies<K extends Kind> = { [P in K]: (p: BodyProps<P>) => ReactNode };

export const small = "h-7 text-xs";
export const at = <T,>(list: T[], i: number, change: Partial<T>): T[] => list.map((x, k) => (k === i ? { ...x, ...change } : x));
export const without = <T,>(list: T[], i: number): T[] => list.filter((_x, k) => k !== i);

/** 列を選ぶ欄（日本語の名前も）。 */
export function ColumnSelect({ value, onChange, cols, empty = "（列を選択）", label = "列", className }: { value: string; onChange: (v: string) => void; cols: Column[]; empty?: string; label?: string; className?: string }) {
  return (
    <NativeSelect size="sm" containerClassName={className ?? "min-w-0 flex-1"} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{empty}</NativeSelectOption>
      {value && !cols.some((c) => c.name === value) ? <NativeSelectOption value={value}>{value}（入力になし）</NativeSelectOption> : null}
      {cols.map((c) => <NativeSelectOption key={c.name} value={c.name}>{c.alias && c.alias !== c.name ? `${c.name}（${c.alias}）` : c.name}</NativeSelectOption>)}
    </NativeSelect>
  );
}
/** 「＋ …を追加」の欄（選ぶと足す）。 */
export const AddColumn = ({ cols, label, onAdd }: { cols: Column[]; label: string; onAdd: (name: string) => void }) =>
  <ColumnSelect cols={cols} value="" empty={`＋ ${label}`} label={label} className="w-full" onChange={(v) => v && onAdd(v)} />;
/** 決まった中から選ぶ欄。 */
export function Choose<T extends string>({ label, value, set, options, className }: { label: string; value: T; set: (v: T) => void; options: readonly (readonly [T, string])[]; className?: string }) {
  return (
    <NativeSelect size="sm" containerClassName={className} aria-label={label} value={value} onChange={(e) => set(e.target.value as T)}>
      {options.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
    </NativeSelect>
  );
}
export const NumberInput = ({ label, value, set, className = "w-20", placeholder, step = "any" }: { label: string; value: string; set: (v: string) => void; className?: string; placeholder?: string; step?: string }) =>
  <Input type="number" min={0} step={step} className={`${small} ${className}`} aria-label={label} placeholder={placeholder} value={value} onChange={(e) => set(e.target.value)} />;
export const Drop = ({ onClick, title = "削除" }: { onClick: () => void; title?: string }) => <Button variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" title={title} aria-label={title} onClick={onClick}><XIcon /></Button>;
export const Add = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => <Button variant="outline" size="xs" className="self-start" onClick={onClick}><PlusIcon />{children}</Button>;
export const Head = ({ children }: { children: ReactNode }) => <div className="mt-1 text-xs font-semibold text-muted-foreground">{children}</div>;
export const PairsNote = () => <Note>左の行 × 右の行が数百万組になると計算に数秒かかり、その間は画面が停止。「絞り込み」で行数を減らす</Note>;

/** 並べた列（外す・足す）。 */
export function ColumnList({ cols, value, set, label }: { cols: Column[]; value: string[]; set: (v: string[]) => void; label: string }) {
  return (
    <>
      {value.map((x, i) => <div key={x} className="flex items-center gap-1"><span className="flex-1 font-mono text-xs">{x}</span><Drop onClick={() => set(without(value, i))} /></div>)}
      <AddColumn cols={cols.filter((x) => !value.includes(x.name))} label={label} onAdd={(v) => set([...value, v])} />
    </>
  );
}

export const BinSelect = ({ value, set }: { value: TimeBin; set: (v: TimeBin) => void }) => <Choose label="まとめ方" value={value} set={set} options={TIME_BINS} />;
/** まとめる列（日時なら、まとめ方も）。 */
export function GroupRows({ cols, value, set, label = "まとめる列を追加" }: { cols: Column[]; value: Grouped[]; set: (v: Grouped[]) => void; label?: string }) {
  return (
    <>
      {value.map((g, i) => (
        <div key={i} className="flex items-center gap-1">
          <ColumnSelect cols={cols} value={g.column} onChange={(v) => set(v ? at(value, i, { column: v, bin: "" }) : without(value, i))} />
          {cols.find((x) => x.name === g.column)?.date ? <BinSelect value={g.bin} set={(bin) => set(at(value, i, { bin }))} /> : null}
          <Drop onClick={() => set(without(value, i))} />
        </div>
      ))}
      <AddColumn cols={cols} label={label} onAdd={(v) => set([...value, { column: v, bin: "" }])} />
    </>
  );
}

const FUNCTIONS = Object.entries(AGGREGATES).map(([k, [l]]) => [k, l] as const);
/** 集計 1 つ（方法と列）。 */
export function FigureRow({ f, cols, set, drop }: { f: Figure; cols: Column[]; set: (x: Partial<Figure>) => void; drop?: () => void }) {
  return (
    <div className="flex items-center gap-1">
      <Choose label="集計の方法" value={f.function} set={(v) => set({ function: v })} options={FUNCTIONS} />
      {f.function !== "count" ? <ColumnSelect cols={cols} value={f.column} onChange={(v) => set({ column: v })} /> : <span className="flex-1" />}
      {drop ? <Drop onClick={drop} /> : null}
    </div>
  );
}
export function FigureRows({ cols, value, set, label = "集計を追加" }: { cols: Column[]; value: Figure[]; set: (v: Figure[]) => void; label?: string }) {
  return (
    <>
      {value.map((f, i) => <FigureRow key={i} f={f} cols={cols} set={(x) => set(at(value, i, x))} drop={() => set(without(value, i))} />)}
      <Add onClick={() => set([...value, { function: "count", column: "", name: "" }])}>{label}</Add>
    </>
  );
}

/** つなぐ列（左 ＝ 右）。least: いつも出しておく行の数。 */
export function KeyRows({ value, set, from, least = 1 }: { value: Key[]; set: (v: Key[]) => void; from: (port: string) => Column[]; least?: number }) {
  const list = value.length >= least ? value : [{ left: "", right: "" }];
  return (
    <>
      {list.map((k, i) => (
        <div key={i} className="flex items-center gap-1">
          <ColumnSelect cols={from("left")} label="左の列" value={k.left} onChange={(v) => set(at(list, i, { left: v }))} />
          <span className="text-xs">＝</span>
          <ColumnSelect cols={from("right")} label="右の列" value={k.right} onChange={(v) => set(at(list, i, { right: v }))} />
          {list.length > least ? <Drop onClick={() => set(without(list, i))} /> : null}
        </div>
      ))}
      <Add onClick={() => set([...value, { left: "", right: "" }])}>結合する列を追加</Add>
    </>
  );
}

const TYPES = Object.entries(JOIN_TYPES).map(([k, [l]]) => [k, l.replace(/（.*$/, "")] as [Joining["type"], string]);
/** 結合の残り: 行の残し方と、右から付ける列。 */
export function Rest({ n, set, right }: { n: Joining; set: (change: { type?: Joining["type"]; columns?: Picked[] }) => void; right: Column[] }) {
  const now = pickedOf(fs.ctx.value, n);
  return (
    <>
      <FieldRow label="残す行"><Choose label="残す行" value={n.type} set={(type) => set({ type })} options={TYPES} /></FieldRow>
      <Head>右から付ける列（{now.length}/{right.length}）</Head>
      <PickColumns cols={right} value={now.map((p) => ({ name: p.name, ...(p.as !== p.name ? { as: p.as } : {}) }))} set={(v) => set({ columns: v })} />
    </>
  );
}

/** 列のチェックと、結果での名前。 */
export function PickColumns({ cols, value, set }: { cols: Column[]; value: Picked[]; set: (v: Picked[]) => void }) {
  if (!cols.length) return <Note>線を接続すると、列を選択可能</Note>;
  return (
    <>
      <div className="flex gap-1.5"><Button variant="ghost" size="xs" onClick={() => set(cols.map((x) => ({ name: x.name })))}>すべて</Button><Button variant="ghost" size="xs" onClick={() => set([])}>なし</Button></div>
      <ul className="flex flex-col gap-0.5">
        {cols.map((x) => {
          const p = value.find((v) => v.name === x.name);
          // min-h-6: 名前の欄が出ても行の高さは同じ（続けて印を付けるとき、下の列がずれて別の列を押さない）
          return (
            <li key={x.name} className="flex min-h-6 items-center gap-1.5">
              <Check checked={Boolean(p)} className="min-w-0 flex-1 text-xs" onChange={(on) => set(on ? cols.flatMap((y) => (y.name === x.name ? [{ name: y.name }] : value.filter((v) => v.name === y.name))) : value.filter((v) => v.name !== x.name))}>
                <span className="overflow-hidden font-mono text-ellipsis whitespace-nowrap" title={x.alias}>{x.name}</span>
              </Check>
              {p ? <Input className="h-6 w-28 px-1.5 text-xs" aria-label={`${x.name} の結果での名前`} placeholder={x.alias || "名前"} value={p.as ?? ""} onChange={(e) => set(value.map((v) => (v.name === x.name ? { name: v.name, ...(e.target.value ? { as: e.target.value } : {}) } : v)))} /> : null}
            </li>
          );
        })}
      </ul>
    </>
  );
}

/** 条件の値の欄（比べ方と、列が日時かによる）。 */
function RuleValue({ r, date, set }: { r: Rule; date: boolean; set: (x: Partial<Rule>) => void }) {
  if (r.op === "empty" || r.op === "filled") return null;
  const type = date && !r.value.startsWith(":") ? "date" : "text";
  const own = r.op === "recent" ? "number" : r.op === "in" || r.op === "contains" || r.op === "starts" ? "text" : type;
  return (
    <>
      <Input className={small} aria-label="値" type={own} value={r.value} placeholder={r.op === "in" ? "、で区切る" : "値か :名前"} onChange={(e) => set({ value: e.target.value })} />
      {r.op === "between" ? <><span className="text-xs">〜</span><Input className={small} aria-label="値（終了）" type={type} value={r.value2 ?? ""} onChange={(e) => set({ value2: e.target.value })} /></> : null}
      {r.op === "recent" ? <span className="text-xs">日</span> : null}
    </>
  );
}
/** 条件の行。children: 下の段（「区分を付ける」の名前）。 */
export function RuleRow({ r, cols, set, drop, children }: { r: Rule; cols: Column[]; set: (x: Partial<Rule>) => void; drop: () => void; children?: ReactNode }) {
  const date = Boolean(cols.find((x) => x.name === r.column)?.date);
  return (
    <div className="rule flex flex-col gap-1 rounded-md border p-1.5">
      <div className="flex items-center gap-1">
        <ColumnSelect cols={cols} value={r.column} onChange={(v) => set({ column: v, ...(cols.find((x) => x.name === v)?.date && r.op === "eq" ? { op: "recent" as Op, value: "30" } : {}) })} />
        <Drop onClick={drop} title="この条件を削除" />
      </div>
      <div className="flex items-center gap-1">
        <Choose label="比較方法" value={r.op} set={(op) => set({ op })} options={OPS.filter(([k]) => k !== "recent" || date || r.op === "recent")} />
        <RuleValue r={r} date={date} set={set} />
      </div>
      {children}
    </div>
  );
}
