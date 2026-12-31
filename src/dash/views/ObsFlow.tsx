// 表示の部品「対象物の流れ」の本体（決まりは obs-flow.ts）。観測記録のデータから、選んだ個体・対象物（ほかのパネルの選択。
// なければ上で選ぶ。はじめは最後に記録した個体）の記録を撮像日時の順に、MIKAGE が画像から切り出した絵で並べる。
// 枠の色は在（活動の色）・消失・不在・不可。絵を押すとその記録を選ぶ（Ctrl で足す）。絵はメモリだけに持ち、閉じれば消す。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Note, Notice } from "@/components/app";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { dayText, timeText } from "../../core/zone";
import { kmText } from "../../obs/distance";
import * as masters from "../masters";
import * as st from "../state";
import { ACTIVITY_COLORS, STATE_LOOK, type ObsState, obsRows, presentColor, stateWord } from "../obs";
import { memberNames, stateStyle } from "../ObsPanels";
import type { ViewQuery } from "../views";
import type { ViewFieldsProps, ViewProps } from "../ViewPanels";
import { useReadMark } from "./common";
import {
  type FlowOpts, type FlowRecord, type FlowThing, MOST_THINGS, MOVE_METRES, SIZES, SPANS, STRETCHES, TURN_MORE, chipKey, chipQuery, flowColumns, flowOpts,
  flowOptsToSave, flowRecords, flowsOf, markOf, spanOf, thingsOf, turnOf, whosOf,
} from "./obs-flow";

/** 同時に MIKAGE に頼む絵の数・パネルが覚えておく絵の数。 */
const AT_ONCE = 3;
const KEEP = 400;

export type Chip = { url?: string; why?: string };

/** 絵を MIKAGE に頼む（新しい記録から、同時に AT_ONCE まで）。答えはメモリだけに持ち、パネルを閉じれば捨てる。 */
export function useChips(blob: ViewProps["blob"], wanted: { key: string; q: ViewQuery }[], on: boolean, read: unknown): Map<string, Chip> {
  const cache = useRef(new Map<string, Chip>());
  const ask = useRef(blob);
  ask.current = blob;
  const [, bump] = useState(0);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      for (const v of cache.current.values()) if (v.url) URL.revokeObjectURL(v.url);
      cache.current.clear();
    };
  }, []);
  const keys = wanted.map((w) => w.key).join("\n");
  const had = useRef(read);
  useEffect(() => {
    if (!on) return;
    let stop = false;
    const c = cache.current;
    // データを読み直したら、読めなかった絵はもう一度頼む
    if (had.current !== read) {
      had.current = read;
      for (const [k, v] of c) if (v.why) c.delete(k);
    }
    // 覚えすぎたら、今見ていない絵から捨てる
    if (c.size > KEEP) {
      const now = new Set(wanted.map((w) => w.key));
      for (const [k, v] of c) {
        if (c.size <= KEEP) break;
        if (now.has(k) || !(v.url || v.why)) continue;
        if (v.url) URL.revokeObjectURL(v.url);
        c.delete(k);
      }
    }
    const queue = wanted.filter((w) => !c.has(w.key)).reverse();
    for (const w of queue) c.set(w.key, {});
    const work = async () => {
      for (let w = queue.shift(); w && !stop; w = queue.shift()) {
        const { key, q } = w;
        // 頼んだ絵は、見るものが変わっても使う（次に見るものにも入っていれば、頼み直さない）
        try {
          const url = URL.createObjectURL(await ask.current("chip", q));
          if (gone.current) {
            URL.revokeObjectURL(url);
            return;
          }
          c.set(key, { url });
        } catch (e) {
          if (gone.current) return;
          c.set(key, { why: (e as Error).message || "切り出しに失敗" });
        }
        bump((n) => n + 1);
      }
    };
    void Promise.all(Array.from({ length: AT_ONCE }, work));
    return () => {
      stop = true;
      // まだ頼んでいない絵は外す（次に見たときに頼む）
      for (const w of queue) c.delete(w.key);
      queue.length = 0;
    };
  }, [keys, on, read]);
  return cache.current;
}

export function ObsFlowView({ p, r, state, column, opts, wall, blob }: ViewProps) {
  const o = flowOpts(opts);
  const full = r?.base ?? r?.answer;
  const narrowed = r?.base ? r.answer : undefined;
  const tax = masters.taxonomy.value;
  const names = useMemo(() => memberNames(), [tax]);
  const data = useMemo(() => {
    if (!full) return null;
    const cols = flowColumns(full.columns);
    if (!cols.present && !cols.unseen) return { problem: "在不在（PRESENT）の列なし。観測記録のデータが必要（「編集…」で元のデータを選択）" } as const;
    if (!cols.member && !cols.object && !cols.name) return { problem: "個体・対象物の列（MEMBER_ID・OBJECT_ID・OBJECT_NAME）なし" } as const;
    const { list, records } = flowRecords(full.columns, full.rows, cols, names);
    return { cols, list, records, things: thingsOf(list), problem: "" } as const;
  }, [full, names]);
  // ほかのパネルの選択で絞った記録（個体と、選んだ記録の ID）
  const picked = useMemo(() => {
    if (!narrowed || !data || data.problem) return null;
    const list = obsRows(narrowed.columns, narrowed.rows, flowColumns(narrowed.columns), names);
    const { whos, more } = whosOf(list, new Set(list.map((x) => x.i)));
    const idAt = narrowed.columns.indexOf(column || data.cols.record);
    const ids = new Set(idAt >= 0 ? list.map((x) => String(narrowed.rows[x.i][idAt] ?? "")) : []);
    return { whos, more, ids };
  }, [narrowed, data, column, names]);
  const [chosen, setChosen] = useState("");
  const recCol = column || (data && !data.problem ? data.cols.record : "");

  const things = data && !data.problem ? data.things : [];
  const whos = picked ? picked.whos : things.some((t) => t.who === chosen) ? [chosen] : things.length ? [things[0].who] : [];
  const flows = useMemo(() => (data && !data.problem ? flowsOf(data.list, data.records, whos) : []), [data, whos.join("\n")]);
  const activities = useMemo(() => {
    const out: string[] = [];
    for (const f of flows) for (const x of f.records) if (x.state === "在" && x.activity && !out.includes(x.activity)) out.push(x.activity);
    return out;
  }, [flows]);

  // 絵: 画面の px × 画素の比（2 まで）で頼む
  const dpr = Math.min(2, typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1);
  const canCut = Boolean(state?.chips);
  const wanted = useMemo(() => {
    const out: { key: string; q: ViewQuery }[] = [];
    for (const f of flows) {
      const span = spanOf(f, o);
      for (const x of f.records) {
        const q = chipQuery(x, span, o.size * dpr, turnOf(x, o) !== 0, o.stretch);
        if (q) out.push({ key: chipKey(q), q });
      }
    }
    return out;
  }, [flows, o.span, o.size, o.turn, o.stretch, dpr]);
  const chips = useChips(blob, wanted, canCut, useReadMark(p.data));

  // 自分の選択（このパネルで押した記録）
  const sels = st.selections.value;
  const own = sels.find((x) => x.panel === p.id);
  const ownIds = useMemo(() => {
    if (!own) return new Set<string>();
    if (own.dims.length === 1 && own.dims[0] === recCol) return new Set(own.tuples.map((t) => String(t[0])));
    return new Set<string>();
  }, [own, recCol]);

  if (!p.data) return <Note className="m-auto text-center">対象のデータなし（「編集…」で観測記録のデータを選択）</Note>;
  if (!r || (r.state === "running" && !r.answer)) return <div className="flex h-full"><Spinner className="m-auto" /></div>;
  if (r.state === "error") return <Notice tone="bad">{r.error}</Notice>;
  if (!data) return <Note className="m-auto text-center">対象のデータなし（「編集…」で観測記録のデータを選択）</Note>;
  if (data.problem) return <Note className="m-auto text-center">{data.problem}</Note>;
  if (!things.length) return <Note className="m-auto text-center">{p.empty || "観測記録なし"}</Note>;

  const pick = (f: FlowThing, x: FlowRecord, e: React.MouseEvent) => {
    if (!recCol || !x.id) return;
    st.selectKeys(p, recCol, [x.id], `${f.name} ${x.t !== null ? timeText(x.t) : ""}`.trim(), e.ctrlKey || e.metaKey || e.shiftKey);
  };
  return (
    <div className="obsFlow flex h-full min-h-0 flex-col gap-1.5 text-sm">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1">
        {picked ? (
          <span className="flowPicked text-xs text-muted-foreground">
            他のパネルで選択した {picked.whos.length + picked.more} 個体{picked.more ? `（新しい ${MOST_THINGS} 個体）` : ""}
          </span>
        ) : !wall ? (
          <NativeSelect size="sm" className="min-w-0 max-w-[22rem]" value={whos[0] ?? ""} aria-label="対象の個体" onChange={(e) => setChosen(e.target.value)}>
            {things.map((t) => (
              <NativeSelectOption key={t.who} value={t.who}>{`${t.name}${t.kind ? `（${t.kind}）` : ""}${t.last !== null ? ` ${dayText(t.last)}` : ""}`}</NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        <FlowLegend activities={activities} />
      </div>
      {!canCut ? <Note className="shrink-0">画像なし（{String(state?.chipsWhy || "MIKAGE で画像の読み込みに失敗")}）。枠と記録のみ</Note> : null}
      {!recCol ? <Note className="shrink-0">記録 ID の列なし（OBS_ID）: 切り抜きを押しても記録は選択不可</Note> : null}
      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto">
        {flows.map((f) => (
          <FlowRow key={f.who} f={f} o={o} activities={activities} chips={chips} canCut={canCut} dpr={dpr}
            on={(x) => ownIds.has(x.id) || Boolean(picked && picked.ids.size < f.records.length && x.id && picked.ids.has(x.id))} onPick={pick} />
        ))}
      </div>
    </div>
  );
}

function FlowRow({ f, o, activities, chips, canCut, dpr, on, onPick }: {
  f: FlowThing; o: FlowOpts; activities: string[]; chips: Map<string, Chip>; canCut: boolean; dpr: number;
  on: (x: FlowRecord) => boolean; onPick: (f: FlowThing, x: FlowRecord, e: React.MouseEvent) => void;
}) {
  const span = spanOf(f, o);
  // はじめは新しい方（右の端）を見せる。パネルの大きさが変わっても、右の端にいれば右の端のまま
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const last = f.records[f.records.length - 1]?.i;
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    atEnd.current = true;
    el.scrollLeft = el.scrollWidth;
    const onScroll = () => { atEnd.current = el.scrollLeft + el.clientWidth >= el.scrollWidth - 2; };
    const seen = new ResizeObserver(() => { if (atEnd.current) el.scrollLeft = el.scrollWidth; });
    seen.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => { seen.disconnect(); el.removeEventListener("scroll", onScroll); };
  }, [f.who, last, o.size]);
  const seen = f.records.filter((x) => x.state === "在").length;
  return (
    <section className="flowThing min-w-0" data-who={f.who} aria-label={`${f.name} の流れ`}>
      <div className="flex min-w-0 items-baseline gap-2 px-0.5">
        <span className="flowName overflow-hidden font-semibold text-ellipsis whitespace-nowrap" title={f.who}>{f.name}</span>
        {f.kind ? <span className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{f.kind}</span> : null}
        <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
          記録 {f.records.length + f.cut} 件・在 {seen}{f.cut ? `（古い ${f.cut} 件は省略）` : ""}・幅 {kmText(span)}
        </span>
      </div>
      <div ref={box} className="flowChips flex gap-2 overflow-x-auto pb-1">
        {f.records.map((x, k) => (
          <FlowChip key={x.i} f={f} x={x} first={k === 0} o={o} span={span} activities={activities} chip={canCut ? chips.get(keyOf(x, span, o, dpr) ?? "") : undefined}
            canCut={canCut} on={on(x)} onPick={onPick} />
        ))}
      </div>
    </section>
  );
}

const keyOf = (x: FlowRecord, span: number, o: FlowOpts, dpr: number): string | null => {
  const q = chipQuery(x, span, o.size * dpr, turnOf(x, o) !== 0, o.stretch);
  return q ? chipKey(q) : null;
};

/** 枠の色（在は活動の色、ほかは MIKAGE の流れの帯の縁の色）。 */
const edgeOf = (state: ObsState, activity: string, activities: string[]) => (state === "在" ? presentColor(activity, activities) : STATE_LOOK[state].edge);
const HATCH = `repeating-linear-gradient(135deg, ${STATE_LOOK.不可.hatch}99 0 1px, transparent 1px 6px)`;

function FlowChip({ f, x, first, o, span, activities, chip, canCut, on, onPick }: {
  f: FlowThing; x: FlowRecord; first: boolean; o: FlowOpts; span: number; activities: string[]; chip: Chip | undefined; canCut: boolean; on: boolean;
  onPick: (f: FlowThing, x: FlowRecord, e: React.MouseEvent) => void;
}) {
  const size = o.size;
  const turn = turnOf(x, o);
  const edge = edgeOf(x.state, x.activity, activities);
  const when = x.t !== null ? timeText(x.t) : "日時なし";
  const word = stateWord(x);
  const where = x.lon === null ? "位置なし" : !(x.image || x.imageName) ? "画像なし" : "";
  const title = [`${f.name}  ${when}`, word, x.imageName || x.image, x.satellite,
    x.moved !== null && x.moved > MOVE_METRES ? `前の確認から ${kmText(x.moved)} 移動` : "", chip?.why ?? where].filter(Boolean).join("\n");
  const m = markOf(x, span, size, turn !== 0);
  const big = size * TURN_MORE;
  return (
    <div className="flex shrink-0 flex-col items-center" style={{ width: size + 6 }}>
      <div className="flowMove h-4 self-start text-[10px] leading-4 text-muted-foreground tabular-nums">
        {!first && x.moved !== null && x.moved > MOVE_METRES ? `→ ${kmText(x.moved)}` : ""}
      </div>
      <button type="button" data-state={x.state} data-id={x.id} title={title} aria-label={`${f.name} ${when} ${word}`} aria-pressed={on}
        className={cn("flowChip relative block overflow-hidden rounded-[4px] border-[3px] bg-muted", x.state === "不在" && "border-dashed", on && "ring-2 ring-foreground ring-offset-1")}
        style={{ width: size + 6, height: size + 6, borderColor: edge }} onClick={(e) => onPick(f, x, e)}>
        {chip?.url ? (
          turn ? (
            <img src={chip.url} alt="" draggable={false} className="pointer-events-none absolute max-w-none"
              style={{ width: big, height: big, left: (size - big) / 2, top: (size - big) / 2, transform: `rotate(${turn}deg)` }} />
          ) : <img src={chip.url} alt="" draggable={false} className="pointer-events-none absolute inset-0 max-w-none" style={{ width: size, height: size }} />
        ) : (
          <span className="absolute inset-0 flex items-center justify-center p-1 text-center text-[10px] leading-tight text-muted-foreground">
            {chip?.why ? <span className="flowWhy line-clamp-4 [overflow-wrap:anywhere]">{chip.why}</span> : where || (canCut ? <Spinner /> : null)}
          </span>
        )}
        {x.state === "不可" ? <span className="pointer-events-none absolute inset-0" style={{ backgroundImage: HATCH }} /> : null}
        {o.marks && x.lon !== null && !chip?.why ? <FlowMark m={m} size={size} state={x.state} color={edge} /> : null}
      </button>
      <div className="mt-0.5 flex w-full min-w-0 items-center gap-1 text-[11px] leading-tight">
        <span className="inline-block h-2.5 w-2.5 shrink-0 rounded-[2px] border-[1.5px]" style={stateStyle(x.state, x.activity, activities)} />
        <span className="flowWhen shrink-0 tabular-nums">{x.t !== null ? timeText(x.t).slice(5, 16) : "日時なし"}</span>
        <span className="flowWord min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{word}</span>
      </div>
      {x.satellite ? <div className="w-full overflow-hidden text-[10px] leading-tight text-ellipsis whitespace-nowrap text-muted-foreground">{x.satellite}</div> : null}
    </div>
  );
}

/** 記録の印（観測記録の地図の印と同じ形を小さく: 在は後端 → 前端の線と矢印か点、消失・不在は白抜きのひし形、不可は「?」の丸）。 */
export function FlowMark({ m, size, state, color }: { m: ReturnType<typeof markOf>; size: number; state: ObsState; color: string }) {
  const halo = { stroke: "#ffffff", strokeOpacity: 0.9, strokeLinecap: "round" as const };
  let body: React.ReactNode;
  if (state === "不可") {
    body = (
      <>
        <circle cx={m.cx} cy={m.cy} r={7} fill="none" {...halo} strokeWidth={3} />
        <circle cx={m.cx} cy={m.cy} r={7} fill="none" stroke={STATE_LOOK.不可.edge} strokeWidth={1.5} strokeDasharray="2 2" />
        <text x={m.cx} y={m.cy + 3.5} textAnchor="middle" fontSize={10} fontWeight={700} fill={STATE_LOOK.不可.edge}>?</text>
      </>
    );
  } else if (state !== "在") {
    const d = `M ${m.cx} ${m.cy - 6} L ${m.cx + 6} ${m.cy} L ${m.cx} ${m.cy + 6} L ${m.cx - 6} ${m.cy} Z`;
    body = (
      <>
        <path d={d} fill="none" {...halo} strokeWidth={3.5} />
        <path d={d} fill="none" stroke={color} strokeWidth={1.8} />
      </>
    );
  } else if (m.front && m.rear) {
    const [fx, fy] = m.front;
    const [rx, ry] = m.rear;
    const a = Math.atan2(fy - ry, fx - rx);
    const head = (s: number) => `${fx + Math.cos(a + s) * -5},${fy + Math.sin(a + s) * -5}`;
    body = (
      <>
        <line x1={rx} y1={ry} x2={fx} y2={fy} {...halo} strokeWidth={4} />
        <line x1={rx} y1={ry} x2={fx} y2={fy} stroke={color} strokeWidth={1.8} strokeLinecap="round" />
        <polygon points={`${fx},${fy} ${head(0.5)} ${head(-0.5)}`} fill={color} stroke="#ffffff" strokeWidth={0.8} />
      </>
    );
  } else {
    body = (
      <>
        <circle cx={m.cx} cy={m.cy} r={4} fill="none" {...halo} strokeWidth={3.5} />
        <circle cx={m.cx} cy={m.cy} r={4} fill="none" stroke={color} strokeWidth={1.8} />
      </>
    );
  }
  return <svg className="flowMark pointer-events-none absolute inset-0" width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">{body}</svg>;
}

function FlowLegend({ activities }: { activities: string[] }) {
  const swatch = (s: React.CSSProperties) => <span className="inline-block h-3 w-4 rounded-[3px] border-[1.5px]" style={s} />;
  const acts = activities.length ? activities.slice(0, 6) : [""];
  return (
    <div className="flowLegend flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
      {acts.map((x, i) => <span key={x || "在"} className="inline-flex items-center gap-1">{swatch({ background: ACTIVITY_COLORS[i % ACTIVITY_COLORS.length], borderColor: "transparent" })}{x || "在"}</span>)}
      {activities.length > 6 ? <span>ほか {activities.length - 6}</span> : null}
      {(["消失", "不在", "不可"] as const).map((s) => <span key={s} className="inline-flex items-center gap-1">{swatch(stateStyle(s, "", []))}{s}</span>)}
    </div>
  );
}

/** 見え方: 切り出す広さ・絵の大きさ・明るさ・前端を上に・記録の印。 */
export function ObsFlowFields({ opts, setOpts }: ViewFieldsProps) {
  const o = flowOpts(opts);
  const set = (patch: Partial<FlowOpts>) => setOpts(flowOptsToSave({ ...o, ...patch }));
  return (
    <div className="flex flex-col gap-1 py-1 text-sm">
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">切り抜く範囲</span>
        <NativeSelect size="sm" value={String(o.span)} aria-label="切り抜く範囲" onChange={(e) => set({ span: e.target.value === "auto" ? "auto" : Number(e.target.value) })}>
          {SPANS.map(([k, label]) => <NativeSelectOption key={String(k)} value={String(k)}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">切り抜きの大きさ</span>
        <NativeSelect size="sm" value={String(o.size)} aria-label="切り抜きの大きさ" onChange={(e) => set({ size: Number(e.target.value) })}>
          {SIZES.map(([k, label]) => <NativeSelectOption key={k} value={String(k)}>{`${label}（${k} px）`}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <div className="flex items-center gap-2">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">明るさ</span>
        <NativeSelect size="sm" value={o.stretch} aria-label="明るさ" onChange={(e) => set({ stretch: e.target.value === "chip" ? "chip" : "image" })}>
          {STRETCHES.map(([k, label]) => <NativeSelectOption key={k} value={k}>{label}</NativeSelectOption>)}
        </NativeSelect>
      </div>
      <Label className="flex items-center gap-2 font-normal">
        <Checkbox checked={o.turn} aria-label="前端を上に" onCheckedChange={(v) => set({ turn: v === true })} />
        前端を上に（向きのある記録の切り抜きを回転してそろえる）
      </Label>
      <Label className="flex items-center gap-2 font-normal">
        <Checkbox checked={o.marks} aria-label="記録の印を重ねる" onCheckedChange={(v) => set({ marks: v === true })} />
        記録の印を重ねる（後端 → 前端の線・消失と不在のひし形・不可の「?」）
      </Label>
    </div>
  );
}
