// 可動部のパネルの見せ方「平面図」: 観測記録の時点の平面図。対象物を選ぶと（ほかのパネルで記録・個体を押しても）、その記録の平面図を
// 大きく、前の記録との比較の表と、前後の記録の小さい平面図を並べる。「すべての対象物」では、対象物ごとの最後の記録の平面図を並べる。
// 押すとその記録を選ぶ（◀ ▶ は見るだけ。選んでいるときは選択も移る）。計算は parts-plan.ts、図は PlanFigure.tsx。
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { textScale } from "../core/look";
import { timeText } from "../core/zone";
import type { Panel } from "./model";
import { type PartDef, type PartValue, type PlanBook, colorOf, frontOf, records, valueText } from "./obs-parts";
import { type PlanPick, type PlanRec, type PlanStep, followed, labelOf, sameKeys, shownOf, stepsByThing, thingsIn } from "./parts-plan";
import { PlanFigure } from "./PlanFigure";
import * as st from "./state";

/** 並べる小さい図の数の上限（前後の記録は今の記録のまわり、対象物は名前の順）。 */
const MOST = 60;
const day = (t: number) => { const m = /^\d{4}-(\d{2})-(\d{2})/.exec(timeText(t)); return m ? `${Number(m[1])}/${Number(m[2])}` : ""; };
const dayTime = (t: number) => `${day(t)} ${timeText(t).slice(11, 16)}`;

/** recs: 分類の記録（絞り込む前の全部）。focus: ほかのパネルで絞った記録の鍵（null は絞り込みなし）。column: 記録 ID の列。 */
export function PlanBody({ p, r, plans, recs, focus, start, end, column }: {
  p: Panel; r?: st.PanelResult; plans: PlanBook; recs: PlanRec[]; focus: Set<string> | null; start: number | null; end: number | null; column: string;
}) {
  const all = useMemo(() => stepsByThing(plans, recs, end), [plans, recs, end]);
  const things = useMemo(() => thingsIn(all, start, focus), [all, start, focus]);
  const [pick, setPick] = useState<PlanPick | null>(null);
  // ほかのパネルの選択が変わったら、それに付いていく（読み直しただけなら見ているもののまま）
  const [seen, setSeen] = useState(focus);
  let now = pick;
  if (!sameKeys(seen, focus)) {
    now = followed(pick, all, focus);
    setSeen(focus);
    setPick(now);
  }
  const shown = useMemo(() => shownOf(all, things, start, now), [all, things, start, now]);
  if (!things.length && !shown) return <Note className="m-auto text-center">{p.empty || "期間内にこの分類の記録なし"}</Note>;

  const own = st.selections.value.find((x) => x.panel === p.id);
  const others = st.selections.value.some((x) => x.panel !== p.id);
  // 絞り込みの外の記録は見るだけ（選ぶと、ほかのパネルの選択と重なる記録がなくなる）
  const outside = (s: PlanStep) => Boolean(focus && !focus.has(s.rec.key) && (others || !own));
  const show = (s: PlanStep, e?: React.MouseEvent) => {
    setPick({ thing: s.rec.thing, key: s.rec.key });
    if (!s.rec.id || outside(s) || (r?.dims && !r.dims.includes(column))) return;
    const label = `${s.rec.name} ${timeText(s.rec.t)}`.trim();
    if (e) st.selectKeys(p, column, [s.rec.id], label, e.ctrlKey || e.metaKey || e.shiftKey);
    else if (own) st.selectExactly(p, column, [s.rec.id], label);
  };
  const thing = shown ? shown.steps[shown.at].rec.thing : "";
  const listed = things.some((x) => x.thing === thing) || !thing;
  return (
    <div className="partsPlan flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <NativeSelect size="sm" className="max-w-56 min-w-0" value={thing} aria-label="対象物" onChange={(e) => setPick({ thing: e.target.value, key: "" })}>
          <NativeSelectOption value="">すべての対象物（{things.length}）</NativeSelectOption>
          {listed ? null : <NativeSelectOption value={thing}>{shown!.steps[shown!.at].rec.name || "（名前なし）"}</NativeSelectOption>}
          {things.map((x) => <NativeSelectOption key={x.thing} value={x.thing}>{x.name}</NativeSelectOption>)}
        </NativeSelect>
        {shown ? <Steps shown={shown} onShow={show} /> : null}
      </div>
      {shown ? <One shown={shown} outside={outside} onShow={show} /> : (
        <div className="planGrid min-h-0 flex-1 overflow-auto">
          <div className="grid grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] gap-1.5">
            {things.slice(0, MOST).map((x) => <Small key={x.thing} step={x.last} name={x.name} on={Boolean(r?.marked?.size && own && isOwn(own, column, x.last))} onShow={show} />)}
          </div>
          {things.length > MOST ? <Note className="mt-1">ほか {things.length - MOST} の対象物（上の欄で選択）</Note> : null}
        </div>
      )}
    </div>
  );
}

const isOwn = (own: { dims: string[]; tuples: unknown[][] }, column: string, s: PlanStep) => own.dims.length === 1 && own.dims[0] === column && own.tuples.some((t) => String(t[0]) === s.rec.id);

function Steps({ shown: { steps, at }, onShow }: { shown: { steps: PlanStep[]; at: number }; onShow: (s: PlanStep) => void }) {
  const s = steps[at];
  const n = s.changes.size;
  return (
    <>
      <span className="inline-flex items-center gap-1" data-screen-only>
        <Button variant="outline" size="icon-xs" aria-label="前の記録" title="前の記録" disabled={at === 0} onClick={() => onShow(steps[at - 1])}><ChevronLeftIcon /></Button>
        <Button variant="outline" size="icon-xs" aria-label="次の記録" title="次の記録" disabled={at === steps.length - 1} onClick={() => onShow(steps[at + 1])}><ChevronRightIcon /></Button>
      </span>
      <b className="planTime tabular-nums">{timeText(s.rec.t)}</b>
      <span className={cn("planNews", n ? "font-semibold text-destructive" : "text-muted-foreground")}>
        {s.prev === null ? "前の記録なし" : n ? `前の記録（${day(s.prev)}）から変わった ${n}` : `前の記録（${day(s.prev)}）から変化なし`}
      </span>
      {s.plan.member ? <span className="planOwn text-muted-foreground" title="分類の平面図ではなく、この個体の平面図（分類体系の編集の個体の「可動部」）">{s.plan.member}の平面図</span> : null}
    </>
  );
}

const nameOf = (s: PlanStep) => `${s.rec.name || "対象物"} ${timeText(s.rec.t)} の平面図: ${s.plan.defs.filter(records).map((d) => labelOf(d, s.values.get(d.id)).join(" ")).join("・")}`;

function One({ shown: { steps, at }, outside, onShow }: { shown: { steps: PlanStep[]; at: number }; outside: (s: PlanStep) => boolean; onShow: (s: PlanStep, e?: React.MouseEvent) => void }) {
  const s = steps[at];
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0, px: 11 });
  const measure = () => {
    const el = box.current;
    if (!el) return;
    const next = { w: el.clientWidth, h: el.clientHeight, px: 11 * textScale(el) };
    setSize((v) => (v.w === next.w && v.h === next.h && v.px === next.px ? v : next));
  };
  // 文字の大きさ（見た目の設定）は大きさが変わらなくても変わる: 描くたびに確かめる
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const ro = new ResizeObserver(measure);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  // 前後の記録: 今の記録のまわり。見ている記録が欄の外なら、見える所まで送る
  const from = Math.max(0, Math.min(at - MOST / 2, steps.length - MOST));
  const film = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = film.current;
    const on = el?.querySelector<HTMLElement>("[aria-current=true]");
    if (!el || !on) return;
    const [a, b] = [el.getBoundingClientRect(), on.getBoundingClientRect()];
    if (b.left < a.left || b.right > a.right) el.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
  }, [s.rec.key, steps.length, size.w]);
  return (
    <>
      {/* 低いパネルでは、図を縮めすぎずに全体を送る */}
      <div className="@container min-h-32 flex-1">
        <div className="flex h-full min-h-0 flex-col gap-2 overflow-auto @xl:flex-row @xl:overflow-visible">
          <div ref={box} className="planBig relative min-h-32 min-w-0 flex-1 overflow-hidden rounded border">
            <div className="absolute inset-0">
              {size.w ? <PlanFigure step={s} front={frontOf(s.rec.kind)} label={nameOf(s)} size={size} px={size.px} /> : null}
            </div>
          </div>
          <div className="shrink-0 @xl:max-w-[45%] @xl:overflow-auto"><Compare s={s} /></div>
        </div>
      </div>
      {steps.length > 1 ? (
        <div ref={film} className="planFilm flex shrink-0 gap-1.5 overflow-x-auto pb-1" aria-label="前後の記録">
          {from > 0 ? <Note className="my-auto shrink-0">古い {from} 件は省略</Note> : null}
          {steps.slice(from, from + MOST).map((x) => <Small key={x.rec.key} step={x} on={x === s} outside={outside(x)} film onShow={onShow} />)}
          {from + MOST < steps.length ? <Note className="my-auto shrink-0">新しい {steps.length - from - MOST} 件は省略</Note> : null}
        </div>
      ) : null}
    </>
  );
}

function Small({ step: s, name = "", on, outside = false, film = false, onShow }: {
  step: PlanStep; name?: string; on: boolean; outside?: boolean; film?: boolean; onShow: (s: PlanStep, e: React.MouseEvent) => void;
}) {
  const n = s.changes.size;
  return (
    <button type="button" data-thing={s.rec.thing} data-record={s.rec.id} aria-current={on || undefined} onClick={(e) => onShow(s, e)}
      title={`${s.rec.name} ${timeText(s.rec.t)}${n ? `\n${[...s.changes].map(([id, w]) => `${s.plan.defs.find((d) => d.id === id)?.name} ${w}`).join("\n")}` : ""}${outside ? "\n絞り込みの対象外の記録（押しても表示のみ）" : ""}`}
      className={cn("planSmall rounded border bg-card px-1.5 pt-1 text-left text-xs hover:bg-accent/50", film && "w-36 shrink-0", on && "border-primary bg-accent/40 ring-1 ring-primary")}>
      <span className="flex items-baseline gap-1.5 whitespace-nowrap">
        {name ? <b className="overflow-hidden font-semibold text-ellipsis">{name}</b> : null}
        <span className={cn("tabular-nums", name ? "text-muted-foreground" : on && "font-semibold")}>{dayTime(s.rec.t)}</span>
        {n ? <span className="ml-auto font-semibold text-destructive">変化 {n}</span> : null}
      </span>
      <PlanFigure step={s} front={frontOf(s.rec.kind)} label={nameOf(s)} />
    </button>
  );
}

function Said({ d, v }: { d: PartDef; v: PartValue | undefined }) {
  if (!v) return <span className="text-muted-foreground">記録なし</span>;
  return (
    <span>
      {v.state ? <span className="mr-1 inline-block size-2.5 rounded-sm align-[-1px]" style={{ background: colorOf(d, v.state) }} /> : null}{valueText(v, d)}
    </span>
  );
}

/** この記録と前の記録の比較（前の記録が言っていなければ、最後に言った記録の値と日付）。 */
function Compare({ s }: { s: PlanStep }) {
  return (
    <>
      <table className="planTable w-full border-separate border-spacing-0 text-xs" aria-label="前の記録との比較">
        <thead className="text-muted-foreground">
          <tr>{["可動部", "この記録", "前の記録"].map((h) => <th key={h} className="border-b px-2 py-1 text-left font-medium whitespace-nowrap">{h}</th>)}</tr>
        </thead>
        <tbody>
          {s.plan.defs.filter(records).map((d) => {
            const b = s.before.get(d.id);
            const ch = s.changes.get(d.id);
            return (
              <tr key={d.id} data-part={d.id} className={cn(ch && "bg-destructive/10")} title={ch ? `前の記録から ${ch}` : undefined}>
                <th className="border-b px-2 py-1 text-left font-normal whitespace-nowrap">{d.name}</th>
                <td className="border-b px-2 py-1"><Said d={d} v={s.values.get(d.id)} />{ch ? <b className="ml-1 text-destructive" aria-label="変わった">!</b> : null}</td>
                <td className="border-b px-2 py-1 text-muted-foreground">
                  {b ? <><Said d={d} v={b.value} />{b.t !== s.prev ? `（${day(b.t)}）` : ""}</> : s.prev === null ? "" : "記録なし"}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {s.gone.length ? <Note className="planGone px-2 py-1">現在の平面図にない可動部: {s.gone.map((v) => `${v.name} ${valueText(v)}`).join("・")}</Note> : null}
    </>
  );
}
