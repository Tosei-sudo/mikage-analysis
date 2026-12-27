// 「組み立て」の右の欄: 選んだ部品の設定。
import type { ReactNode } from "react";
import { PlusIcon, Trash2Icon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { Check, FieldRow, Note } from "@/components/app";
import { AGGREGATES, JOIN_TYPES } from "../../../sql/builder";
import { TIME_BINS, type TimeBin } from "../../../sql/bins";
import type { Column } from "../../../sql/engine";
import { type FlowNode, KINDS, type NodeOf, OPS, type Op, type Picked, type Rule, columnsAt, pickedOf } from "../../../sql/flow";
import { AoiPicker } from "../../aoi/AoiField";
import { sqlField } from "../../reference/open";
import * as fs from "./state";

const small = "h-7 text-xs";
/** 列を選ぶ欄（日本語の名前も）。 */
function ColumnSelect({ value, onChange, cols, empty = "（列を選択）", label = "列", className }: { value: string; onChange: (v: string) => void; cols: Column[]; empty?: string; label?: string; className?: string }) {
  return (
    <NativeSelect size="sm" containerClassName={className ?? "min-w-0 flex-1"} aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">{empty}</NativeSelectOption>
      {value && !cols.some((c) => c.name === value) ? <NativeSelectOption value={value}>{value}（入力にない）</NativeSelectOption> : null}
      {cols.map((c) => <NativeSelectOption key={c.name} value={c.name}>{c.alias && c.alias !== c.name ? `${c.name}（${c.alias}）` : c.name}</NativeSelectOption>)}
    </NativeSelect>
  );
}
const Drop = ({ onClick, title = "削除" }: { onClick: () => void; title?: string }) => <Button variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" title={title} aria-label={title} onClick={onClick}><XIcon /></Button>;
const Add = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => <Button variant="outline" size="xs" className="self-start" onClick={onClick}><PlusIcon />{children}</Button>;
const Head = ({ children }: { children: ReactNode }) => <div className="mt-1 text-xs font-semibold text-muted-foreground">{children}</div>;

const at = <T,>(list: T[], i: number, change: Partial<T>): T[] => list.map((x, k) => (k === i ? { ...x, ...change } : x));
const without = <T,>(list: T[], i: number): T[] => list.filter((_x, k) => k !== i);

export function Settings() {
  const n = fs.flow.value.nodes.find((x) => x.id === fs.picked.value);
  if (!n) return <Note className="py-2">部品を押すと、ここで設定できる。線は、右の口から次の部品の左の口へドラッグ（Delete で消す）</Note>;
  const c = fs.ctx.value;
  const from = (port: string) => { const l = fs.flow.value.links.find((x) => x.to === n.id && x.port === port); return l ? columnsAt(c, l.from) : []; };
  const set = (change: Record<string, unknown>) => fs.patch(n.id, change);
  return (
    <div className="flex flex-col gap-1.5" key={n.id}>
      <div className="flex items-center gap-1.5">
        <Input className={small} aria-label="部品の名前" value={n.label ?? ""} placeholder={c.names.get(n.id)} title="部品の名前（SQL の WITH の名前にもなる）" onChange={(e) => set({ label: e.target.value })} />
        <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" title="この部品を削除" aria-label="この部品を削除" onClick={() => fs.remove([n.id])}><Trash2Icon /></Button>
      </div>
      {KINDS[n.kind].hint ? <Note>{KINDS[n.kind].hint}</Note> : null}
      <Body n={n} set={set} from={from} />
    </div>
  );
}

function Body({ n, set, from }: { n: FlowNode; set: (change: Record<string, unknown>) => void; from: (port: string) => Column[] }) {
  const c = fs.ctx.value;
  const cols = from("in");
  switch (n.kind) {
    case "table": return (
      <>
        <Note className="font-mono">{n.table}</Note>
        <Head>列（{columnsAt(c, n.id).length}）</Head>
        <ul className="font-mono text-xs">{columnsAt(c, n.id).map((x) => <li key={x.name}>{x.name} <small className="text-muted-foreground">{[x.alias, x.date ? "日時" : ""].filter(Boolean).join("・")}</small></li>)}</ul>
      </>
    );
    case "filter": return (
      <>
        {n.rules.map((r, i) => <RuleRow key={i} r={r} cols={cols} set={(x) => set({ rules: at(n.rules, i, x) })} drop={() => set({ rules: without(n.rules, i) })} />)}
        <div className="flex items-center gap-2">
          <Add onClick={() => set({ rules: [...n.rules, { column: "", op: "eq", value: "" }] })}>条件を追加</Add>
          {n.rules.length > 1 ? (
            <NativeSelect size="sm" aria-label="条件のつなぎ方" value={n.any ? "any" : "all"} onChange={(e) => set({ any: e.target.value === "any" })}>
              <NativeSelectOption value="all">すべてに合う</NativeSelectOption><NativeSelectOption value="any">どれかに合う</NativeSelectOption>
            </NativeSelect>
          ) : null}
        </div>
        <Head>SQL で書く条件</Head>
        <Textarea className="min-h-8 font-mono text-xs" aria-label="SQL で書く条件" value={n.sql} placeholder="例: HOUR(IMAGE_TIME) < 6" {...sqlField("絞り込みの条件", "sql", "expr")} onChange={(e) => set({ sql: e.target.value })} />
      </>
    );
    case "aoi": return <div className="flex flex-wrap items-center gap-1.5"><AoiPicker items={n.items} km={n.km} onItems={(items) => set({ items })} onKm={(km) => set({ km })} /></div>;
    case "columns": return <PickColumns cols={cols} value={n.columns ?? cols.map((x) => ({ name: x.name }))} set={(v) => set({ columns: v })} />;
    case "calc": return (
      <>
        {n.columns.map((x, i) => (
          <div key={i} className="flex flex-col gap-1 rounded-md border p-1.5">
            <div className="flex items-center gap-1"><Input className={small} aria-label="列の名前" placeholder="列の名前" value={x.name} onChange={(e) => set({ columns: at(n.columns, i, { name: e.target.value }) })} />
              <Drop onClick={() => set({ columns: without(n.columns, i) })} /></div>
            <Textarea className="min-h-8 font-mono text-xs" aria-label="式" placeholder="例: DAYS_BETWEEN(IMAGE_TIME, NOW())" value={x.expr} {...sqlField("計算する列の式", "sql", "expr")} onChange={(e) => set({ columns: at(n.columns, i, { expr: e.target.value }) })} />
            <ColumnSelect cols={cols} value="" empty="＋ 列を式に入れる" className="w-full" onChange={(v) => v && set({ columns: at(n.columns, i, { expr: `${x.expr}${x.expr && !/[(\s,]$/.test(x.expr) ? " " : ""}${v}` }) })} />
          </div>
        ))}
        <Add onClick={() => set({ columns: [...n.columns, { name: "", expr: "" }] })}>列を追加</Add>
      </>
    );
    case "group": return (
      <>
        <Head>まとめる列</Head>
        {n.group.map((g, i) => (
          <div key={i} className="flex items-center gap-1">
            <ColumnSelect cols={cols} value={g.column} onChange={(v) => set({ group: v ? at(n.group, i, { column: v, bin: "" }) : without(n.group, i) })} />
            {cols.find((x) => x.name === g.column)?.date ? (
              <NativeSelect size="sm" aria-label="まとめ方" value={g.bin} onChange={(e) => set({ group: at(n.group, i, { bin: e.target.value as TimeBin }) })}>
                {TIME_BINS.map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
              </NativeSelect>
            ) : null}
            <Drop onClick={() => set({ group: without(n.group, i) })} />
          </div>
        ))}
        <ColumnSelect cols={cols} value="" empty="＋ まとめる列を追加" label="まとめる列を追加" className="w-full" onChange={(v) => v && set({ group: [...n.group, { column: v, bin: "" }] })} />
        <Head>集計</Head>
        {n.figures.map((f, i) => (
          <div key={i} className="flex items-center gap-1">
            <NativeSelect size="sm" aria-label="集計の方法" value={f.function} onChange={(e) => set({ figures: at(n.figures, i, { function: e.target.value }) })}>
              {Object.entries(AGGREGATES).map(([k, [l]]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
            </NativeSelect>
            {f.function !== "count" ? <ColumnSelect cols={cols} value={f.column} onChange={(v) => set({ figures: at(n.figures, i, { column: v }) })} /> : <span className="flex-1" />}
            <Drop onClick={() => set({ figures: without(n.figures, i) })} />
          </div>
        ))}
        <Add onClick={() => set({ figures: [...n.figures, { function: "count", column: "", name: "" }] })}>集計を追加</Add>
      </>
    );
    case "sort": return (
      <>
        {n.keys.map((k, i) => (
          <div key={i} className="flex items-center gap-1">
            <ColumnSelect cols={cols} value={k.column} onChange={(v) => set({ keys: at(n.keys, i, { column: v }) })} />
            <NativeSelect size="sm" aria-label="順番" value={k.desc ? "desc" : "asc"} onChange={(e) => set({ keys: at(n.keys, i, { desc: e.target.value === "desc" }) })}>
              <NativeSelectOption value="asc">小さい・古い順</NativeSelectOption><NativeSelectOption value="desc">大きい・新しい順</NativeSelectOption>
            </NativeSelect>
            <Drop onClick={() => set({ keys: without(n.keys, i) })} />
          </div>
        ))}
        <ColumnSelect cols={cols} value="" empty="＋ 並べ替える列を追加" label="並べ替える列を追加" className="w-full" onChange={(v) => v && set({ keys: [...n.keys, { column: v, desc: true }] })} />
        <FieldRow label="上位"><Input type="number" min={0} className={`${small} w-24`} aria-label="上位の件数" value={n.limit || ""} placeholder="すべて" onChange={(e) => set({ limit: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} /><span className="text-xs">件</span></FieldRow>
      </>
    );
    case "distinct": return (
      <>
        <Head>同じかを見る列（なければすべての列）</Head>
        {n.columns.map((x, i) => <div key={i} className="flex items-center gap-1"><span className="flex-1 font-mono text-xs">{x}</span><Drop onClick={() => set({ columns: without(n.columns, i) })} /></div>)}
        <ColumnSelect cols={cols.filter((x) => !n.columns.includes(x.name))} value="" empty="＋ 列を追加" label="同じかを見る列を追加" className="w-full" onChange={(v) => v && set({ columns: [...n.columns, v] })} />
        {n.columns.length ? (
          <><Head>残す行</Head><div className="flex items-center gap-1">
            <ColumnSelect cols={cols} value={n.order} label="残す行を決める列" empty="（どれか 1 つ）" onChange={(v) => set({ order: v })} />
            {n.order ? <NativeSelect size="sm" aria-label="残す順" value={n.desc ? "desc" : "asc"} onChange={(e) => set({ desc: e.target.value === "desc" })}>
              <NativeSelectOption value="desc">が最大・最新</NativeSelectOption><NativeSelectOption value="asc">が最小・最古</NativeSelectOption></NativeSelect> : null}
          </div></>
        ) : null}
      </>
    );
    case "join": return (
      <>
        <Head>つなぐ列（左 ＝ 右）</Head>
        {(n.keys.length ? n.keys : [{ left: "", right: "" }]).map((k, i, all) => (
          <div key={i} className="flex items-center gap-1">
            <ColumnSelect cols={from("left")} label="左の列" value={k.left} onChange={(v) => set({ keys: at(all, i, { left: v }) })} />
            <span className="text-xs">＝</span>
            <ColumnSelect cols={from("right")} label="右の列" value={k.right} onChange={(v) => set({ keys: at(all, i, { right: v }) })} />
            {all.length > 1 ? <Drop onClick={() => set({ keys: without(all, i) })} /> : null}
          </div>
        ))}
        <Add onClick={() => set({ keys: [...n.keys, { left: "", right: "" }] })}>つなぐ列を追加</Add>
        <Rest n={n} set={set} right={from("right")} />
      </>
    );
    case "near": return (
      <>
        <FieldRow label="結び方">
          <NativeSelect size="sm" aria-label="位置の結び方" value={n.relation} onChange={(e) => set({ relation: e.target.value })}>
            <NativeSelectOption value="intersects">重なる（中にある）</NativeSelectOption><NativeSelectOption value="near">近くにあるものすべて</NativeSelectOption><NativeSelectOption value="nearest">最寄りの 1 つ</NativeSelectOption>
          </NativeSelect>
        </FieldRow>
        {n.relation !== "intersects" ? <FieldRow label="遠さ"><Input type="number" min={0} step="any" className={`${small} w-20`} aria-label="遠さ（km）" value={n.km} onChange={(e) => set({ km: e.target.value })} /><span className="text-xs">km まで</span></FieldRow> : null}
        <Note>先に行の少ない側を読み、その形のまわりだけをもう片方から読む。左の行 × 右の行が数百万組になると計算に数秒かかり、その間は画面が止まる。「絞り込み」で行を減らす</Note>
        <Rest n={n} set={set} right={from("right")} />
      </>
    );
    case "union": return <Note>名前の同じ列を 1 つの列にする。片方にしかない列は、もう片方では空</Note>;
  }
}

/** 結合の残り: 行の残し方と、右から付ける列。 */
function Rest({ n, set, right }: { n: NodeOf<"join"> | NodeOf<"near">; set: (change: Record<string, unknown>) => void; right: Column[] }) {
  const now = pickedOf(fs.ctx.value, n);
  return (
    <>
      <FieldRow label="残す行">
        <NativeSelect size="sm" aria-label="残す行" value={n.type} onChange={(e) => set({ type: e.target.value })}>
          {Object.entries(JOIN_TYPES).map(([k, [l]]) => <NativeSelectOption key={k} value={k}>{l.replace(/（.*$/, "")}</NativeSelectOption>)}
        </NativeSelect>
      </FieldRow>
      <Head>右から付ける列（{now.length}/{right.length}）</Head>
      <PickColumns cols={right} value={now.map((p) => ({ name: p.name, ...(p.as !== p.name ? { as: p.as } : {}) }))} set={(v) => set({ columns: v })} />
    </>
  );
}

/** 列のチェックと、結果での名前。 */
function PickColumns({ cols, value, set }: { cols: Column[]; value: Picked[]; set: (v: Picked[]) => void }) {
  if (!cols.length) return <Note>線をつなぐと、列を選べる</Note>;
  return (
    <>
      <div className="flex gap-1.5"><Button variant="ghost" size="xs" onClick={() => set(cols.map((x) => ({ name: x.name })))}>すべて</Button><Button variant="ghost" size="xs" onClick={() => set([])}>なし</Button></div>
      <ul className="flex flex-col gap-0.5">
        {cols.map((x) => {
          const p = value.find((v) => v.name === x.name);
          return (
            <li key={x.name} className="flex items-center gap-1.5">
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

function RuleRow({ r, cols, set, drop }: { r: Rule; cols: Column[]; set: (x: Partial<Rule>) => void; drop: () => void }) {
  const c = cols.find((x) => x.name === r.column);
  const type = c?.date && !r.value.startsWith(":") ? "date" : "text";
  return (
    <div className="rule flex flex-col gap-1 rounded-md border p-1.5">
      <div className="flex items-center gap-1">
        <ColumnSelect cols={cols} value={r.column} onChange={(v) => { const d = cols.find((x) => x.name === v)?.date; set({ column: v, ...(d && r.op === "eq" ? { op: "recent" as Op, value: "30" } : {}) }); }} />
        <Drop onClick={drop} title="この条件を削除" />
      </div>
      <div className="flex items-center gap-1">
        <NativeSelect size="sm" aria-label="比べ方" value={r.op} onChange={(e) => set({ op: e.target.value as Op })}>
          {OPS.filter(([k]) => k !== "recent" || c?.date || r.op === "recent").map(([k, l]) => <NativeSelectOption key={k} value={k}>{l}</NativeSelectOption>)}
        </NativeSelect>
        {r.op === "empty" || r.op === "filled" ? null : (
          <Input className={small} aria-label="値" type={r.op === "recent" ? "number" : r.op === "in" || r.op === "contains" || r.op === "starts" ? "text" : type} value={r.value}
            placeholder={r.op === "in" ? "、で区切る" : "値か :名前"} onChange={(e) => set({ value: e.target.value })} />
        )}
        {r.op === "between" ? <><span className="text-xs">〜</span><Input className={small} aria-label="値（終わり）" type={type} value={r.value2 ?? ""} onChange={(e) => set({ value2: e.target.value })} /></> : null}
        {r.op === "recent" ? <span className="text-xs">日</span> : null}
      </div>
    </div>
  );
}
