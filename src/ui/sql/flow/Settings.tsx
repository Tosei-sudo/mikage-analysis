// 「組み立て」の右の欄: 選んだ部品の設定。2026-12-28 に足した部品の欄は SettingsMore.tsx、共通の欄は fields.tsx。
import type { ReactNode } from "react";
import { Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { FieldRow, Note } from "@/components/app";
import { KINDS, type Kind, type PartKind, columnsAt } from "../../../sql/flow";
import { AoiPicker } from "../../aoi/AoiField";
import { sqlField } from "../../reference/open";
import { Add, AddColumn, type Bodies, type BodyProps, Choose, ColumnList, ColumnSelect, Drop, FigureRows, GroupRows, Head, KeyRows, NumberInput, PairsNote, PickColumns, Rest, RuleRow, at, small, without } from "./fields";
import { MORE } from "./SettingsMore";
import { partPlace } from "./hints";
import * as fs from "./state";

export function Settings() {
  const n = fs.flow.value.nodes.find((x) => x.id === fs.picked.value);
  if (!n) return <Note className="py-2">部品を押すと、ここで設定可能。線は、右の出力から次の部品の左の入力へドラッグ（Delete で削除）</Note>;
  const c = fs.ctx.value;
  const from = (port: string) => { const l = fs.flow.value.links.find((x) => x.to === n.id && x.port === port); return l ? columnsAt(c, l.from) : []; };
  const set = (change: Record<string, unknown>) => fs.patch(n.id, change);
  const Body = BODIES[n.kind] as (p: BodyProps<Kind>) => ReactNode;
  return (
    <div className="flex flex-col gap-1.5" key={n.id}>
      <div className="flex items-center gap-1.5">
        <Input className={small} aria-label="部品の名前" value={n.label ?? ""} placeholder={c.names.get(n.id)} title="部品の名前（SQL の WITH の名前にも使用）" onChange={(e) => set({ label: e.target.value })} />
        <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" title="この部品を削除" aria-label="この部品を削除" onClick={() => fs.remove([n.id])}><Trash2Icon /></Button>
      </div>
      {KINDS[n.kind].hint ? <Note>{KINDS[n.kind].hint}</Note> : null}
      <Body n={n} set={set} from={from} />
    </div>
  );
}

const DIRECTIONS = [["asc", "小さい・古い順"], ["desc", "大きい・新しい順"]] as const;

const FIRST: Bodies<Exclude<Kind, PartKind>> = {
  table({ n }) {
    const cols = columnsAt(fs.ctx.value, n.id);
    return (
      <>
        <Note className="font-mono">{n.table}</Note>
        <Head>列（{cols.length}）</Head>
        <ul className="font-mono text-xs">{cols.map((x) => <li key={x.name}>{x.name} <small className="text-muted-foreground">{[x.alias, x.date ? "日時" : ""].filter(Boolean).join("・")}</small></li>)}</ul>
      </>
    );
  },
  filter: ({ n, set, from }) => (
    <>
      {n.rules.map((r, i) => <RuleRow key={i} r={r} cols={from("in")} set={(x) => set({ rules: at(n.rules, i, x) })} drop={() => set({ rules: without(n.rules, i) })} />)}
      <div className="flex items-center gap-2">
        <Add onClick={() => set({ rules: [...n.rules, { column: "", op: "eq", value: "" }] })}>条件を追加</Add>
        {n.rules.length > 1 ? <Choose label="条件の組み合わせ方" value={n.any ? "any" : "all"} set={(v) => set({ any: v === "any" })} options={[["all", "すべてに一致"], ["any", "いずれかに一致"]]} /> : null}
      </div>
      <Head>SQL で指定する条件</Head>
      <Textarea className="min-h-8 font-mono text-xs" aria-label="SQL で指定する条件" value={n.sql} placeholder="例: HOUR(IMAGE_TIME) < 6" {...sqlField("絞り込みの条件", "sql", "expr", partPlace(n.id, true))} onChange={(e) => set({ sql: e.target.value })} />
    </>
  ),
  aoi: ({ n, set }) => <div className="flex flex-wrap items-center gap-1.5"><AoiPicker items={n.items} km={n.km} onItems={(items) => set({ items })} onKm={(km) => set({ km })} /></div>,
  columns: ({ n, set, from }) => <PickColumns cols={from("in")} value={n.columns ?? from("in").map((x) => ({ name: x.name }))} set={(columns) => set({ columns })} />,
  calc: ({ n, set, from }) => (
    <>
      {n.columns.map((x, i) => (
        <div key={i} className="flex flex-col gap-1 rounded-md border p-1.5">
          <div className="flex items-center gap-1"><Input className={small} aria-label="列の名前" placeholder="列の名前" value={x.name} onChange={(e) => set({ columns: at(n.columns, i, { name: e.target.value }) })} />
            <Drop onClick={() => set({ columns: without(n.columns, i) })} /></div>
          <Textarea className="min-h-8 font-mono text-xs" aria-label="式" placeholder="例: DAYS_BETWEEN(IMAGE_TIME, NOW())" value={x.expr} {...sqlField("計算列の式", "sql", "expr", partPlace(n.id))} onChange={(e) => set({ columns: at(n.columns, i, { expr: e.target.value }) })} />
          <AddColumn cols={from("in")} label="列を式に挿入" onAdd={(v) => set({ columns: at(n.columns, i, { expr: `${x.expr}${x.expr && !/[(\s,]$/.test(x.expr) ? " " : ""}${v}` }) })} />
        </div>
      ))}
      <Add onClick={() => set({ columns: [...n.columns, { name: "", expr: "" }] })}>列を追加</Add>
    </>
  ),
  group: ({ n, set, from }) => (
    <>
      <Head>まとめる列</Head>
      <GroupRows cols={from("in")} value={n.group} set={(group) => set({ group })} />
      <Head>集計</Head>
      <FigureRows cols={from("in")} value={n.figures} set={(figures) => set({ figures })} />
    </>
  ),
  sort: ({ n, set, from }) => (
    <>
      {n.keys.map((k, i) => (
        <div key={i} className="flex items-center gap-1">
          <ColumnSelect cols={from("in")} value={k.column} onChange={(v) => set({ keys: at(n.keys, i, { column: v }) })} />
          <Choose label="並び順" value={k.desc ? "desc" : "asc"} set={(v) => set({ keys: at(n.keys, i, { desc: v === "desc" }) })} options={DIRECTIONS} />
          <Drop onClick={() => set({ keys: without(n.keys, i) })} />
        </div>
      ))}
      <AddColumn cols={from("in")} label="並べ替える列を追加" onAdd={(v) => set({ keys: [...n.keys, { column: v, desc: true }] })} />
      <FieldRow label="上位"><NumberInput label="上位の件数" step="1" className="w-24" placeholder="すべて" value={n.limit ? String(n.limit) : ""} set={(v) => set({ limit: Math.max(0, Math.trunc(Number(v) || 0)) })} /><span className="text-xs">件</span></FieldRow>
    </>
  ),
  distinct: ({ n, set, from }) => (
    <>
      <Head>重複を判定する列（未指定はすべての列）</Head>
      <ColumnList cols={from("in")} value={n.columns} set={(columns) => set({ columns })} label="重複を判定する列を追加" />
      {n.columns.length ? (
        <><Head>残す行</Head><div className="flex items-center gap-1">
          <ColumnSelect cols={from("in")} value={n.order} label="残す行を判定する列" empty="（いずれか 1 つ）" onChange={(v) => set({ order: v })} />
          {n.order ? <Choose label="残す順" value={n.desc ? "desc" : "asc"} set={(v) => set({ desc: v === "desc" })} options={[["desc", "が最大・最新"], ["asc", "が最小・最古"]]} /> : null}
        </div></>
      ) : null}
    </>
  ),
  join: ({ n, set, from }) => (
    <>
      <Head>結合する列（左 ＝ 右）</Head>
      <KeyRows value={n.keys} set={(keys) => set({ keys })} from={from} />
      <Rest n={n} set={set} right={from("right")} />
    </>
  ),
  near: ({ n, set, from }) => (
    <>
      <FieldRow label="結合方法"><Choose label="位置の結合方法" value={n.relation} set={(relation) => set({ relation })} options={[["intersects", "重なる（内側を含む）"], ["near", "近くのものすべて"], ["nearest", "最寄りの 1 つ"]]} /></FieldRow>
      {n.relation !== "intersects" ? <FieldRow label="距離"><NumberInput label="距離（km）" value={n.km} set={(km) => set({ km })} /><span className="text-xs">km まで</span></FieldRow> : null}
      <Note>行の少ない側を先に読み込み、その形の周りだけを他方から読み込み</Note>
      <PairsNote />
      <Rest n={n} set={set} right={from("right")} />
    </>
  ),
  union: () => <Note>名前の同じ列を 1 つの列に集約。片方にしかない列は、他方では空</Note>,
};

const BODIES: Bodies<Kind> = { ...FIRST, ...MORE };
