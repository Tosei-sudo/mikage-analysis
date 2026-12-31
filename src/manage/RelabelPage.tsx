// 「記録の付け直し」: 上に条件の札（Conditions.tsx）、下に当たった対象物（活動は記録）を画像の切り抜きか表で並べて選び、右で付け直す先を決める（RelabelPane.tsx）。
// 絵は MIKAGE が画像から切り出す（ダッシュボードの「対象物の流れ」と同じ窓口）。画面に見えている行の分だけ頼み、メモリの中だけに持つ。
import { type MouseEvent, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ArrowDownIcon, ArrowUpIcon, DiamondIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { InlineField, Note, Notice, Problem } from "@/components/app";
import { cn } from "@/lib/utils";
import { mikage } from "../core/mikage";
import { type ViewQuery, loadViewState, viewBlob, viewState, viewStateError } from "../dash/views";
import { type Chip, useChips } from "../dash/views/ObsFlow";
import { chipKey } from "../dash/views/obs-flow";
import { shortDay } from "../tickets/model";
import { timeText } from "../core/zone";
import { Conditions } from "./Conditions";
import * as m from "./model";
import * as rm from "./relabel-model";
import * as r from "./relabel";
import { RelabelPane } from "./RelabelPane";
import * as st from "./state";

export function RelabelPage() {
  return (
    <>
      <section aria-label={`${r.kind.value.noun}の一覧`} className="flex min-w-0 flex-1 flex-col bg-background">
        <Conditions />
        <Things />
      </section>
      <RelabelPane />
    </>
  );
}

function Things() {
  const { value, error, now } = r.found;
  const v = value.value;
  if (error.value) return <Problem className="p-4">{r.kind.value.noun}の取得に失敗: {error.value}<Button variant="link" size="sm" className="ml-1 h-auto p-0" onClick={now}>再試行</Button></Problem>;
  if (!v) return r.found.busy.value ? <div className="p-6 text-center"><Spinner className="mx-auto" /></div> : <Start />;
  const none = v.over ? `条件に合う記録 ${m.count(v.total)} 件。条件を追加して${r.options.value.value ? ` ${m.count(r.options.value.value.most)} 件以下への絞り込みが必要` : "絞り込みが必要"}` : v.rows.length ? "" : "条件に合う記録なし";
  const out = rm.outOf(v.where, v.total, r.what.value);
  if (none) return <div className="flex flex-col gap-2 p-4"><Notice tone={v.over ? "warn" : "info"}>{none}</Notice>{out ? <Note>{out}</Note> : null}</div>;
  return (
    <>
      <Tools total={v.total} />
      {out ? <Note className="border-b px-3 py-1.5">{out}</Note> : null}
      <div className={cn("flex min-h-0 flex-1 flex-col", r.found.busy.value && "opacity-60")} aria-busy={r.found.busy.value}>{r.look.value === "table" ? <Sheet /> : <Cards />}</div>
    </>
  );
}

/** 条件がまだないとき。 */
function Start() {
  if (r.wrong.value) return null;
  return (
    <div className="flex flex-col items-start gap-3 p-6 text-sm text-muted-foreground">
      <p>付け直す記録を、条件で絞り込み。{r.what.value === "word" ? "該当する記録を 1 件ずつ表示" : "該当する対象物を、画像の切り抜きで表示"}</p>
      <div className="flex flex-wrap gap-1.5">{(r.what.value === "word" ? ["activities", "classes", "time", "areas"] as const : ["classes", "time", "areas", "text"] as const).map((k) => <Button key={k} variant="outline" size="sm" className="text-foreground" onClick={() => r.edit(k)}>{rm.LABEL[k]}で絞り込む</Button>)}</div>
    </div>
  );
}

function Tools({ total }: { total: number }) {
  const rows = r.rows.value;
  const n = r.picks.value.size;
  const { key, back } = r.sort.value;
  const every = n === rows.length;
  const { noun, unit, sorts } = r.kind.value;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2 text-sm">
      <b className="font-semibold">{noun} {m.count(rows.length)} {unit}</b>
      {r.what.value === "class" ? <span className="text-muted-foreground">記録 {m.count(total)} 件</span> : null}
      {n ? <span className="font-semibold text-primary">{m.count(n)} {unit}を選択中</span> : null}
      <span className="flex-1" />
      <Button variant="link" size="sm" className="h-auto p-0" disabled={Boolean(st.half.value)} onClick={() => r.pick(new Set(every ? [] : rows.map((t) => t.id)))}>{every ? "選択をすべて解除" : "すべて選択"}</Button>
      <InlineField label="並べ替え">
        <NativeSelect aria-label="並べ替え" size="sm" value={key} onChange={(e) => r.sortAs({ key: e.target.value as rm.SortKey, back: false })}>
          {sorts.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
        </NativeSelect>
        <Button variant="ghost" size="icon-sm" title="並びを逆に" aria-label="並びを逆に" aria-pressed={back} onClick={() => r.sortBy(key)}>{rm.isText(key) === back ? <ArrowDownIcon /> : <ArrowUpIcon />}</Button>
      </InlineField>
      <Tabs value={r.look.value} onValueChange={(v) => r.lookAs(v as "cards" | "table")}>
        <TabsList aria-label="表示方法"><TabsTrigger value="cards">画像</TabsTrigger><TabsTrigger value="table">表</TabsTrigger></TabsList>
      </Tabs>
    </div>
  );
}

// ---- 絵 -----------------------------------------------------------------------------------------------------

const blob = (path: string, q?: ViewQuery): Promise<Blob> => viewBlob("obs_flow", path, q);
type Shown = { url?: string; why: string };
/** 見えているものの絵（上から順に頼む）。 */
function useShots(items: readonly rm.Row[]): (t: rm.Row) => Shown {
  useEffect(() => { if (mikage.views) void loadViewState(); }, []);
  const part = viewState.value?.parts.obs_flow;
  const can = mikage.views && Boolean(part?.chips);
  const px = Math.round(200 * Math.min(2, window.devicePixelRatio || 1));
  // （useChips は後ろから頼む）
  const wanted = items.flatMap((t) => { const q = rm.shotOf(t, px); return typeof q === "string" ? [] : [{ key: chipKey(q), q }]; }).reverse();
  const chips = useChips(blob, wanted, can, r.found.value.value);
  const cannot = !mikage.views ? "画像なし" : viewStateError.value || (viewState.value && !can ? String(part?.chipsWhy || part?.why || "MIKAGE は画像の読み込み不可") : "");
  return (t) => {
    const q = rm.shotOf(t, px);
    if (typeof q === "string") return { why: q };
    const chip: Chip | undefined = chips.get(chipKey(q));
    return { url: chip?.url, why: cannot || chip?.why || "" };
  };
}
function Picture({ shot, small }: { shot: Shown; small?: boolean }) {
  return (
    <span className="relative grid size-full place-items-center overflow-hidden bg-muted text-center text-muted-foreground">
      {shot.url ? <img src={shot.url} alt="" draggable={false} className="absolute inset-0 size-full object-cover" />
        : shot.why ? <span className={cn("px-2 [overflow-wrap:anywhere]", small ? "line-clamp-3 px-1 text-[10px] leading-tight" : "line-clamp-4 text-xs")} title={shot.why}>{shot.why}</span> : <Spinner className="size-4" />}
    </span>
  );
}

/** 登録のある個体の印。 */
const Known = () => <DiamondIcon role="img" aria-label="登録のある個体" className="mr-1 inline size-2.5 fill-current text-[var(--s7)]" />;
const metres = (t: rm.Row): string => (t.length === null ? "長さなし" : `${m.count(Math.round(t.length))} m`);
const lastDay = (t: rm.Row): string => (t.last === null ? "" : shortDay(t.last, Date.now()));
const takenAt = (t: rm.Row): string => (t.last === null ? "" : timeText(t.last));
/** 撮像日時（一覧が狭いときは「12/30 11:24」、ほかの年は日付だけ）。 */
const Taken = ({ t }: { t: rm.Row }) => {
  const [day, time] = [lastDay(t), takenAt(t).split(" ")[1] ?? ""];
  return <><span className="@max-xl:hidden">{takenAt(t)}</span><span className="@xl:hidden">{day.split("/").length > 2 ? day : `${day} ${time}`}</span></>;
};
/** 活動の付け直しの行（記録）か。 */
const isLine = (t: rm.Row): boolean => t.activity !== undefined;
const titleOf = (t: rm.Row): string => (isLine(t) ? [t.name, m.shown(t.kind), `${t.activity || m.NO_WORD}・${takenAt(t)}`, t.area, t.observer, t.record?.imageName] : [t.name, m.shown(t.kind), `${metres(t)}・記録 ${m.count(t.rows)} 件`, t.last === null ? "" : `最後の記録 ${takenAt(t)}`, t.record?.imageName]).filter(Boolean).join("\n");
/** 今の活動（記入なしは薄く）。 */
const Doing = ({ t }: { t: rm.Row }) => (t.activity ? <>{t.activity}</> : <span className="text-muted-foreground">{m.NO_WORD}</span>);

/** 押すと選ぶ所（チェックの印を押しても、キーでも、同じ所に届く）。Shift を押しながらで、前に押した所から続けて。 */
const picker = (id: string) => ({ onClick: (e: MouseEvent) => r.flip(id, e.shiftKey), onMouseDown: (e: MouseEvent) => { if (e.shiftKey) e.preventDefault(); } });
const Mark = ({ t, on }: { t: rm.Row; on: boolean }) => <Checkbox aria-label={`${t.name}（${isLine(t) ? `${t.activity || m.NO_WORD}・${takenAt(t)}` : m.shown(t.kind)}）`} checked={on} disabled={Boolean(st.half.value)} className="bg-background" />;

// ---- 画像の並び ------------------------------------------------------------------------------------------------

const [CARD, GAP] = [152, 10];
/** 絵の枠の縦横の比と、その下の文字の高さ。 */
const [RATIO, TEXT, LINE] = [0.7, 46, 18];

/** 一覧の幅。 */
function useWidth(box: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new ResizeObserver(() => setWidth(el.clientWidth));
    seen.observe(el);
    setWidth(el.clientWidth);
    return () => seen.disconnect();
  }, []);
  return width;
}

function Cards() {
  const box = useRef<HTMLDivElement>(null);
  const width = Math.max(CARD, useWidth(box) - 24);
  const list = r.rows.value;
  const cols = Math.max(1, Math.floor((width + GAP) / (CARD + GAP)));
  const tall = Math.round(((width - GAP * (cols - 1)) / cols) * RATIO) + TEXT + (r.mixed.value ? LINE : 0);
  const virtual = useVirtualizer({ count: Math.ceil(list.length / cols), getScrollElement: () => box.current, estimateSize: () => tall + GAP, overscan: 1, paddingStart: 12, paddingEnd: 12 });
  useEffect(() => { virtual.measure(); }, [tall]);
  useTop(box);
  const lines = virtual.getVirtualItems();
  const seen = lines.flatMap((l) => list.slice(l.index * cols, (l.index + 1) * cols));
  const shot = useShots(seen);
  return (
    <div ref={box} className="min-h-0 flex-1 overflow-y-auto">
      <ul aria-label={r.kind.value.noun} className="relative" style={{ height: virtual.getTotalSize() }}>
        {lines.flatMap((l) => list.slice(l.index * cols, (l.index + 1) * cols).map((t, n) => (
          <Card key={t.id} t={t} shot={shot(t)} style={{ top: l.start, height: tall, width: `calc((100% - ${24 + GAP * (cols - 1)}px) / ${cols})`, left: `calc(12px + (100% - ${24 + GAP * (cols - 1)}px) / ${cols} * ${n} + ${GAP * n}px)` }} />
        )))}
      </ul>
    </div>
  );
}
/** 並べ替え・条件を変えたら、上から見せる。 */
function useTop(box: RefObject<HTMLElement | null>): void {
  const where = r.found.value.value?.where;
  // （SQL の結果から渡された記録があると長いので、答えが変わったときだけ作る）
  const asked = useMemo(() => JSON.stringify(where), [where]);
  const mark = `${asked} ${r.what.value} ${JSON.stringify(r.sort.value)}`;
  const had = useRef(mark);
  useEffect(() => {
    if (had.current !== mark) box.current?.scrollTo({ top: 0 });
    had.current = mark;
  }, [mark]);
}
function Card({ t, shot, style }: { t: rm.Row; shot: Shown; style: React.CSSProperties }) {
  const on = r.picks.value.has(t.id);
  return (
    <li title={titleOf(t)} style={style} {...picker(t.id)}
      className={cn("thingCard absolute flex cursor-pointer flex-col overflow-hidden rounded-lg border select-none hover:border-primary", on && "border-primary bg-accent ring-2 ring-primary")}>
      <span className="absolute top-1.5 left-1.5 z-1 grid"><Mark t={t} on={on} /></span>
      <span className="min-h-0 flex-1"><Picture shot={shot} /></span>
      <span className="flex flex-col px-2 py-1 text-xs/[18px]">
        <b className="overflow-hidden text-[13px] font-semibold text-ellipsis whitespace-nowrap">{t.member ? <Known /> : null}{t.name || m.leafOf(t.kind)}</b>
        {r.mixed.value ? <span className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{m.shown(t.kind)}</span> : null}
        <span className={cn("flex gap-1 tabular-nums", !isLine(t) && "text-muted-foreground")}>
          <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{isLine(t) ? <Doing t={t} /> : <>{t.length === null ? "" : `${metres(t)}・`}{m.count(t.rows)} 件</>}</span>
          <span className="shrink-0 text-muted-foreground">{lastDay(t)}</span>
        </span>
      </span>
    </li>
  );
}

// ---- 表 -----------------------------------------------------------------------------------------------------

const ROW = 56;
/** 対象物の列（絵と名前）のほかの列。className: 見出しとますの両方に付ける（幅と寄せ方）。 */
interface Col { key?: rm.SortKey; label: string; className: string; cell: (t: rm.Row) => ReactNode }
const CUT = "overflow-hidden text-ellipsis whitespace-nowrap";
/** 一覧が狭いときは出さない列（名前の幅を残す。値は行の説明に出る）。 */
const [WIDE, WIDER] = ["@max-xl:hidden", "@max-2xl:hidden"];
const COLS: Record<rm.What, Col[]> = {
  class: [
    { label: "分類", className: `w-[28%] text-left text-muted-foreground ${CUT}`, cell: (t) => m.shown(t.kind) },
    { key: "length", label: "長さ", className: "w-20 text-right tabular-nums", cell: (t) => (t.length === null ? "" : metres(t)) },
    { key: "rows", label: "記録", className: "w-20 text-right tabular-nums", cell: (t) => m.count(t.rows) },
    { key: "last", label: "最後の記録", className: `w-24 pr-3 text-right text-muted-foreground tabular-nums ${WIDER}`, cell: lastDay },
  ],
  word: [
    { key: "activity", label: "現在の活動", className: `w-[16%] text-left ${CUT}`, cell: (t) => <Doing t={t} /> },
    { key: "last", label: "撮像日時", className: "w-40 text-left whitespace-nowrap tabular-nums @max-xl:w-28", cell: (t) => <Taken t={t} /> },
    { key: "area", label: "地域", className: `w-[18%] text-left ${CUT} ${WIDE}`, cell: (t) => t.area },
    { key: "observer", label: "記録者", className: `w-24 pr-3 text-left ${CUT} ${WIDER}`, cell: (t) => t.observer },
  ],
};
function Sheet() {
  const box = useRef<HTMLDivElement>(null);
  const list = r.rows.value;
  const cols = COLS[r.what.value];
  const virtual = useVirtualizer({ count: list.length, getScrollElement: () => box.current, estimateSize: () => ROW, overscan: 4 });
  useTop(box);
  const lines = virtual.getVirtualItems();
  const seen = useMemo(() => lines.flatMap((l) => list[l.index] ?? []), [list, lines[0]?.index, lines.at(-1)?.index]);
  const shot = useShots(seen);
  const pad = lines.length ? [lines[0].start, virtual.getTotalSize() - lines[lines.length - 1].end] : [0, 0];
  return (
    <div ref={box} className="@container min-h-0 flex-1 overflow-y-auto">
      <table className="w-full table-fixed text-sm">
        <thead className="sticky top-0 z-10 bg-background text-xs shadow-[0_1px_0_var(--border)]">
          <tr><Head k="name" className="pl-3 text-left">対象物</Head>{cols.map((c) => <Head key={c.label} k={c.key} className={c.className}>{c.label}</Head>)}</tr>
        </thead>
        <tbody>
          {pad[0] > 0 ? <tr aria-hidden style={{ height: pad[0] }} /> : null}
          {seen.map((t) => <Line key={t.id} t={t} cols={cols} shot={shot(t)} />)}
          {pad[1] > 0 ? <tr aria-hidden style={{ height: pad[1] }} /> : null}
        </tbody>
      </table>
    </div>
  );
}
function Line({ t, cols, shot }: { t: rm.Row; cols: readonly Col[]; shot: Shown }) {
  const on = r.picks.value.has(t.id);
  return (
    <tr style={{ height: ROW }} aria-selected={on} title={titleOf(t)} {...picker(t.id)} className={cn("thingRow cursor-pointer border-b select-none", on ? "bg-accent" : "hover:bg-accent/50")}>
      <td className="px-2 pl-3">
        <span className="flex items-center gap-2.5">
          <Mark t={t} on={on} />
          <span className="h-12 w-[4.5rem] shrink-0 overflow-hidden rounded"><Picture shot={shot} small /></span>
          <span className="flex min-w-0 flex-col">
            <span className={CUT}>{t.member ? <Known /> : null}{t.name || m.leafOf(t.kind)}</span>
            {/* 分類の列のない表では、分類がまざるときだけ名前の下に */}
            {isLine(t) && r.mixed.value ? <span className={cn("text-xs text-muted-foreground", CUT)}>{m.shown(t.kind)}</span> : null}
          </span>
        </span>
      </td>
      {cols.map((c) => <td key={c.label} className={cn("px-2", c.className)}>{c.cell(t)}</td>)}
    </tr>
  );
}
/** 見出し（押すと、その列で並べ替え）。 */
function Head({ k, className, children }: { k?: rm.SortKey; className?: string; children: ReactNode }) {
  const { key, back } = r.sort.value;
  const on = k === key;
  const down = rm.isText(key) === back;
  return (
    <th className={cn("px-2 py-2 font-semibold whitespace-nowrap", className, "text-muted-foreground")} aria-sort={on ? (down ? "descending" : "ascending") : undefined}>
      {k ? <button type="button" className="hover:text-foreground" onClick={() => r.sortBy(k)}>{children}{on ? <span aria-hidden>{down ? " ↓" : " ↑"}</span> : null}</button> : children}
    </th>
  );
}
