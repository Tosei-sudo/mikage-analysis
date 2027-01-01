// 「組み立て」の右の欄のうち、2026-12-28 に足した 10 個の部品（中身は src/sql/flow-parts.ts）。
import { useEffect, useMemo, useState } from "react";
import { ArrowUpIcon, ListIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { Check, FieldRow, Note } from "@/components/app";
import { Tree } from "../../../dash/TreeSelector";
import * as masters from "../../../dash/masters";
import { MEMBER_HEAD, taxonomyTree } from "../../../dash/trees";
import type { Column } from "../../../sql/engine";
import { type Added, type Band, type How, type NodeOf, type PartKind, type What, columnsAt } from "../../../sql/flow";
import { FILL_BINS, WHATS, inputName } from "../../../sql/flow-parts";
import { binLabel } from "../../../sql/bins";
import { useHalfDay } from "../../half-day";
import { sqlField } from "../../reference/open";
import {
  Add, BinSelect, type Bodies, Choose, ColumnList, ColumnSelect, Drop, FigureRow, FigureRows, GroupRows, Head, KeyRows, NumberInput, PairsNote, Rest, RuleRow, at, small, without,
} from "./fields";
import { codePlace } from "./hints";
import * as fs from "./state";

const dates = (cols: Column[]) => cols.filter((c) => c.date);

const HOWS: [How, string][] = [["key", "同じ値"], ["intersects", "重なる（内側を含む）"], ["near", "近くにある"]];
/** 右の相手の決め方（ある・ないで残す／まわりを集計）。 */
function Match({ n, set, from }: { n: NodeOf<"exists"> | NodeOf<"around">; set: (x: { keys?: typeof n.keys; km?: string }) => void; from: (port: string) => Column[] }) {
  return (
    <>
      <FieldRow label="相手"><Choose label="相手の指定方法" value={n.how} set={(how) => fs.pickHow(n.id, how)} options={HOWS} /></FieldRow>
      {n.how === "key" ? <><Head>結合する列（左 ＝ 右）</Head><KeyRows value={n.keys} set={(keys) => set({ keys })} from={from} /></> : null}
      {n.how === "near" ? <FieldRow label="距離"><NumberInput label="距離（km）" value={n.km} set={(km) => set({ km })} /><span className="text-xs">km まで</span></FieldRow> : null}
      {n.how !== "key" ? <PairsNote /> : null}
    </>
  );
}

const WHAT_OPTIONS = Object.entries(WHATS).map(([k, w]) => [k as What, w.label] as const);
/** 「前後・累計・順位」で足す列 1 つ。name: 決めなければ付く名前。 */
function AddedRow({ a, cols, name, set, drop }: { a: Added; cols: Column[]; name: string; set: (x: Partial<Added>) => void; drop: () => void }) {
  const w = WHATS[a.what];
  return (
    <div className="flex flex-col gap-1 rounded-md border p-1.5" data-added={a.what}>
      <div className="flex items-center gap-1">
        <Choose label="追加する列" value={a.what} set={(what) => set({ what })} options={WHAT_OPTIONS} className="min-w-0 flex-1" />
        <Drop onClick={drop} title="この列を削除" />
      </div>
      {w.column || w.n ? (
        <div className="flex items-center gap-1">
          {w.column ? <ColumnSelect cols={cols} value={a.column} label="値の列" empty={w.column === "own" ? "（並び順の列）" : "（列を選択）"} onChange={(column) => set({ column })} /> : null}
          {w.n ? <><NumberInput label="行数" step="1" className="w-14" placeholder={a.what === "moving" ? "3" : "1"} value={a.n} set={(n) => set({ n })} /><span className="text-xs whitespace-nowrap">{w.n}</span></> : null}
        </div>
      ) : null}
      <Input className={small} aria-label="追加する列の名前" placeholder={name} value={a.name} onChange={(e) => set({ name: e.target.value })} />
    </div>
  );
}

/** 分類体系の木（読めなければ、分類を文字で足す）。 */
function ClassTree({ paths, set }: { paths: string[]; set: (paths: string[]) => void }) {
  useEffect(() => { if (!masters.taxonomy.peek()) void masters.load(["taxonomy"]); }, []);
  const tax = masters.taxonomy.value;
  const info = masters.info.value.taxonomy;
  const nodes = useMemo(() => (tax ? taxonomyTree({ ...tax, members: [] }, [], { all: true, keep: paths }) : []), [tax, paths]);
  if (!tax && info.state === "running") return <Note>分類体系の読み込み中…</Note>;
  if (nodes.length) return <Tree nodes={nodes} chosen={paths} set={(keys) => set(keys.filter((k) => !k.startsWith(MEMBER_HEAD)))} label="分類" placeholder="分類の名前・別名で検索" bare />;
  return (
    <>
      <Note className={info.state === "error" ? "text-destructive" : ""}>{info.state === "error" ? `分類体系の読み込みに失敗: ${info.error}` : "分類体系の表なし。分類の値を 1 行に 1 つ入力"}</Note>
      <Textarea className="min-h-16 text-xs" aria-label="分類（1 行に 1 つ）" placeholder="船舶 > 貨物船" value={paths.join("\n")} onChange={(e) => set(e.target.value.split("\n"))} />
    </>
  );
}

const NEAR_TIMES: [NodeOf<"time">["how"], string][] = [["within", "期間内"], ["around", "前後すべて"], ["nearest", "最も近い 1 つ"]];
const SIDES: [NodeOf<"time">["side"], string][] = [["both", "前後"], ["before", "前のみ"], ["after", "後のみ"]];
const UNITS: [NodeOf<"time">["unit"], string][] = [["days", "日"], ["hours", "時間"]];

/** クロス集計の横に並べる値（読み込んで、外す・足す）。 */
function PivotValues({ n, set }: { n: NodeOf<"pivot">; set: (x: { values: string[] }) => void }) {
  const busy = fs.reading.value === n.id;
  return (
    <>
      <Head>横に並べる値（{n.values.length}）</Head>
      <Button variant="outline" size="xs" className="self-start" disabled={!n.column || busy} title="ここまでの結果から、横の列にある値を読み込み" onClick={() => void fs.readValues(n.id)}>
        {busy ? <Spinner className="size-3" /> : <RefreshCwIcon />}値を読み込む
      </Button>
      <div className="flex flex-wrap gap-1" aria-label="横に並べる値">
        {n.values.map((v, i) => <span key={v} className="inline-flex items-center rounded-md border bg-card pl-1.5 text-xs">{v || "（空）"}<Drop title={`${v || "（空）"}を除外`} onClick={() => set({ values: without(n.values, i) })} /></span>)}
      </div>
      <Input className={small} aria-label="値を追加" placeholder="値を追加（Enter）" onKeyDown={(e) => {
        const v = e.currentTarget.value.trim();
        if (e.key !== "Enter" || e.nativeEvent.isComposing || e.ctrlKey || !v) return;
        if (!n.values.includes(v)) set({ values: [...n.values, v] });
        e.currentTarget.value = "";
      }} />
      <Note>並べていない値は「計」にのみ算入</Note>
    </>
  );
}

/** 「SQL を書く」の入力の名前（入力1 = 部品の名前）と、できた列。 */
function CodeInputs({ id }: { id: string }) {
  const c = fs.ctx.value;
  const from = fs.flow.value.links.filter((l) => l.to === id).map((l) => l.from);
  const cols = columnsAt(c, id);
  return (
    <>
      {from.length ? <ul className="text-xs">{from.map((x, i) => (
        <li key={x} title={columnsAt(c, x).map((y) => y.name).join(", ")}><span className="font-mono">{inputName(i)}</span> ＝ {c.names.get(x)}<small className="text-muted-foreground">（{columnsAt(c, x).length} 列）</small></li>
      ))}</ul> : <Note>左の入力に線を接続すると、入力1・入力2…の名前で参照可能</Note>}
      {cols.length ? <Note className="flex gap-1"><ListIcon className="mt-0.5 size-3 shrink-0" /><span className="font-mono break-all">{cols.map((x) => x.name).join(", ")}</span></Note> : null}
    </>
  );
}

/** 期間の端 1 つ。打ちかけの間は、前の値を変えない。 */
function FillDay({ label, value, set }: { label: string; value: string; set: (day: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const put = (el: HTMLInputElement) => { setText(el.value); if (!el.validity.badInput && el.value !== value) set(el.value); };
  // 打ちかけから空にしたときは値が変わらず onChange が来ないので、離れたときにも見る
  return <Input type="date" className={`${small} w-31`} aria-label={label} value={text} onChange={(e) => put(e.target)} onBlur={(e) => put(e.target)} />;
}
/** 「抜けた日を埋める」の期間。 */
function FillPeriod({ n, set }: { n: NodeOf<"fill">; set: (x: { from?: string; to?: string }) => void }) {
  const { half, box } = useHalfDay();
  return (
    <div {...box}>
      <FieldRow label="期間" note={half ? <span className="text-destructive">{half}</span> : "空の場合は、記録のある最初の日から最後の日まで"}>
        <FillDay label="期間の開始" value={n.from} set={(from) => set({ from })} />
        <span className="text-xs">〜</span>
        <FillDay label="期間の終了" value={n.to} set={(to) => set({ to })} />
      </FieldRow>
    </div>
  );
}

export const MORE: Bodies<PartKind> = {
  exists: ({ n, set, from }) => (
    <>
      <FieldRow label="残す行"><Choose label="残す行" value={n.not ? "not" : "is"} set={(v) => set({ not: v === "not" })} options={[["is", "右に相手のある行"], ["not", "右に相手のない行"]]} /></FieldRow>
      <Match n={n} set={set} from={from} />
    </>
  ),

  time: ({ n, set, from }) => (
    <>
      <FieldRow label="結合方法"><Choose label="時刻の結合方法" value={n.how} set={(how) => set({ how })} options={NEAR_TIMES} /></FieldRow>
      <FieldRow label={n.how === "within" ? "左の開始" : "左の時刻"}><ColumnSelect cols={dates(from("left"))} label={n.how === "within" ? "左の開始" : "左の時刻"} value={n.left} onChange={(left) => set({ left })} /></FieldRow>
      {n.how === "within" ? <FieldRow label="左の終了" note="終了が空の行は、現在まで継続とみなす"><ColumnSelect cols={dates(from("left"))} label="左の終了" value={n.end} onChange={(end) => set({ end })} /></FieldRow> : null}
      <FieldRow label="右の時刻"><ColumnSelect cols={dates(from("right"))} label="右の時刻" value={n.right} onChange={(right) => set({ right })} /></FieldRow>
      <FieldRow label={n.how === "within" ? "前後の余裕" : "幅"}>
        {n.how === "within" ? null : <Choose label="前後の指定" value={n.side} set={(side) => set({ side })} options={SIDES} />}
        <NumberInput label="前後の幅" className="w-16" placeholder={n.how === "within" ? "0" : ""} value={n.n} set={(v) => set({ n: v })} />
        <Choose label="幅の単位" value={n.unit} set={(unit) => set({ unit })} options={UNITS} />
      </FieldRow>
      <FieldRow label="位置">
        <Choose label="位置の条件" value={n.place} set={(place) => set({ place })} options={[["", "指定なし"], ["intersects", "重なる"], ["near", "近くにある"]]} />
        {n.place === "near" ? <><NumberInput label="距離（km）" className="w-16" value={n.km} set={(km) => set({ km })} /><span className="text-xs">km まで</span></> : null}
      </FieldRow>
      <Head>同じ値の条件を追加（左 ＝ 右）</Head>
      <KeyRows value={n.keys} set={(keys) => set({ keys })} from={from} least={0} />
      <PairsNote />
      <Rest n={n} set={set} right={from("right")} />
    </>
  ),

  around: ({ n, set, from }) => (
    <>
      <Match n={n} set={set} from={from} />
      <Head>付ける列（右の行の集計）</Head>
      <FigureRows cols={from("right")} value={n.figures} set={(figures) => set({ figures })} />
      <Note>左の行は増えない。相手のない行の件数は 0</Note>
    </>
  ),

  class: ({ n, set, from }) => (
    <>
      <FieldRow label="分類の列"><ColumnSelect cols={from("in")} label="分類の列" value={n.column} onChange={(column) => set({ column })} /></FieldRow>
      <ClassTree paths={n.paths} set={(paths) => set({ paths })} />
    </>
  ),

  window({ n, set, from }) {
    const cols = from("in");
    const names = columnsAt(fs.ctx.value, n.id).slice(cols.length);
    return (
      <>
        <Head>まとまり（未指定は全体で 1 つ）</Head>
        <ColumnList cols={cols} value={n.by} set={(by) => set({ by })} label="まとまりの列を追加" />
        <Head>並び順</Head>
        <div className="flex items-center gap-1">
          <ColumnSelect cols={cols} label="並び順の列" value={n.order} onChange={(order) => set({ order })} />
          <Choose label="並び順の向き" value={n.desc ? "desc" : "asc"} set={(v) => set({ desc: v === "desc" })} options={[["asc", "小さい・古い順"], ["desc", "大きい・新しい順"]]} />
        </div>
        <Head>追加する列</Head>
        {n.adds.map((a, i) => <AddedRow key={i} a={a} cols={cols} name={names[i]?.name ?? "列の名前"} set={(x) => set({ adds: at(n.adds, i, x) })} drop={() => set({ adds: without(n.adds, i) })} />)}
        <Add onClick={() => set({ adds: [...n.adds, { what: "diff", column: "", n: "", name: "" }] })}>列を追加</Add>
      </>
    );
  },

  band: ({ n, set, from }) => (
    <>
      <FieldRow label="列の名前"><Input className={small} aria-label="区分の列の名前" placeholder="区分" value={n.name} onChange={(e) => set({ name: e.target.value })} /></FieldRow>
      <Head>上から順に判定し、最初に一致した区分</Head>
      {n.bands.map((b, i) => (
        <RuleRow key={i} r={b} cols={from("in")} set={(x) => set({ bands: at<Band>(n.bands, i, x) })} drop={() => set({ bands: without(n.bands, i) })}>
          <div className="flex items-center gap-1">
            <span className="text-xs whitespace-nowrap">なら</span>
            <Input className={small} aria-label="区分の名前" placeholder="区分の名前" value={b.to} onChange={(e) => set({ bands: at(n.bands, i, { to: e.target.value }) })} />
            <Button variant="ghost" size="icon-xs" className="shrink-0 text-muted-foreground" disabled={!i} title="1 つ上へ" aria-label="1 つ上へ" onClick={() => set({ bands: [...n.bands.slice(0, i - 1), b, n.bands[i - 1], ...n.bands.slice(i + 1)] })}><ArrowUpIcon /></Button>
          </div>
        </RuleRow>
      ))}
      <Add onClick={() => set({ bands: [...n.bands, { column: n.bands.at(-1)?.column ?? "", op: n.bands.at(-1)?.op ?? "ge", value: "", to: "" }] })}>区分を追加</Add>
      <FieldRow label="他の行"><Input className={small} aria-label="他の行の区分" placeholder="（空のまま）" value={n.other} onChange={(e) => set({ other: e.target.value })} /></FieldRow>
    </>
  ),

  pivot: ({ n, set, from }) => (
    <>
      <Head>縦</Head>
      <GroupRows cols={from("in")} value={n.rows} set={(rows) => set({ rows })} label="縦の列を追加" />
      <Head>横</Head>
      <div className="flex items-center gap-1">
        <ColumnSelect cols={from("in")} label="横の列" value={n.column} onChange={(column) => set({ column, bin: "", values: [] })} />
        {from("in").find((x) => x.name === n.column)?.date ? <BinSelect value={n.bin} set={(bin) => set({ bin, values: [] })} /> : null}
      </div>
      <PivotValues n={n} set={set} />
      <Head>マスの値</Head>
      <FigureRow f={n.figure} cols={from("in")} set={(x) => set({ figure: { ...n.figure, ...x } })} />
      <Check checked={n.total} className="text-xs" onChange={(total) => set({ total })}>「計」の列を付ける</Check>
    </>
  ),

  fill: ({ n, set, from }) => (
    <>
      <FieldRow label="日時の列"><ColumnSelect cols={dates(from("in"))} label="日時の列" value={n.column} onChange={(column) => set({ column })} /></FieldRow>
      <FieldRow label="刻み"><Choose label="刻み" value={n.bin} set={(bin) => set({ bin })} options={FILL_BINS.map((b) => [b, binLabel(b)] as const)} /></FieldRow>
      <FillPeriod key={n.id} n={n} set={set} />
      <FieldRow label="ごとに"><ColumnSelect cols={from("in")} label="ごとの列" empty="（分けない）" value={n.by} onChange={(by) => set({ by })} /></FieldRow>
      <Head>集計</Head>
      <FigureRows cols={from("in")} value={n.figures} set={(figures) => set({ figures })} />
      <Note>記録のない日の件数・合計は 0、平均・最小・最大は空</Note>
    </>
  ),

  sky: ({ n, set, from }) => (
    <>
      <FieldRow label="日時の列"><ColumnSelect cols={dates(from("in"))} label="日時の列" value={n.column} onChange={(column) => set({ column })} /></FieldRow>
      <Head>付ける列</Head>
      <Check checked={n.sun} className="text-xs" onChange={(sun) => set({ sun })}>太陽高度（度）</Check>
      <Check checked={n.day} className="text-xs" onChange={(day) => set({ day })}>昼夜（昼・薄明・夜）</Check>
      <Check checked={n.cloud} className="text-xs" onChange={(cloud) => set({ cloud })}>雲量（予報、%）</Check>
      <Note>薄明は太陽高度 −6〜0 度。{n.cloud ? "雲量は予報のある日時のみ（過去の日と、予報より先の日は空）" : ""}</Note>
    </>
  ),

  code: ({ n, set }) => (
    <>
      <CodeInputs id={n.id} />
      <Textarea className="min-h-40 font-mono text-xs" aria-label="SQL を書く" spellCheck={false} value={n.sql} {...sqlField("組み立ての SQL", "sql", undefined, codePlace(n.id))} onChange={(e) => set({ sql: e.target.value })} />
      <Note>記述可能なのは SELECT 1 つ。設定ファイルの表も、名前でそのまま参照可能</Note>
    </>
  ),
};
