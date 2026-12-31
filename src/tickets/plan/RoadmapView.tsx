// 「ロードマップ」: チケットを開始日〜期限の帯で並べたガントチャート。進み（サブチケットの完了の割合か、作業時間 ÷ 見積もり）、
// 前後関係の線（先に終わらせるチケット → 後のチケット。間に合わない所は赤）、スプリントの期間とリリースの日。
// 帯はドラッグで動かす・端で伸び縮み。日付のないチケットは、行の上をドラッグして日付を付ける。
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { signal } from "@preact/signals-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { Check, InlineField, Note } from "@/components/app";
import { cn } from "@/lib/utils";
import type { Plan, Row } from "../api";
import { sameUser } from "../model";
import { plansNow } from "../more/base";
import { DAY, addDays, dayOf, dayWord, endOfDay, spanWord } from "../more/days";
import { PriorityDot, WhoDot } from "../more/parts";
import { PersonPick, StateBadge } from "../parts";
import { usePointerDrag } from "../../ui/pointer-drag";
import { live, mayWork, nameOf, now as clock, openTicket, optionOf, planOf, projectOf, rows, saveTicket } from "../state";
import { DAY_PX, GROUP_WORD, type Grip, type GroupBy, type Line, SCALE_WORD, type Scale, arrowsOf, dragged, groupsOf, rangeOf, spanOf, ticksOf } from "./roadmap";

const ROW = 34, GROUP = 28, HEAD = 48, PLANS = 22;
const LEFT = 340;

const scale = signal<Scale>("month");
const by = signal<GroupBy>("parent");
const person = signal("");
const withDone = signal(false);
const withNone = signal(false);

interface Drag { id: string; grip: Grip; x: number; days: number }
interface Draw { id: string; from: number; to: number }

export function RoadmapView({ project }: { project: string }) {
  // 終了したプロジェクトのものは、選んだときだけ
  const all = project ? rows.value : live.value;
  const now = clock.value;
  const px = DAY_PX[scale.value];
  const inside = (r: Row) => (!project || r.project === project) && (!person.value || sameUser(r.assignee, person.value)) && (withDone.value || r.stateClass !== "DONE");
  const own = useMemo(() => all.filter(inside), [all, project, person.value, withDone.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const dated = own.filter((r) => r.start !== null || r.due !== null);
  // 日付のないものを隠しても、日付のあるサブチケットを持つ親は残す（親子の並びのとき）
  const parents = new Set(by.value === "parent" ? dated.map((r) => r.parent) : []);
  const shown = withNone.value ? own : own.filter((r) => r.start !== null || r.due !== null || parents.has(r.id));
  const [drag, setDrag] = useState<Drag | null>(null);
  const [draw, setDraw] = useState<Draw | null>(null);
  const moved = useRef(false);
  /** 日付を引いて付けている行（横の位置を日に直す）。 */
  const drawBox = useRef<HTMLElement | null>(null);
  /** ドラッグした帯の、新しい日付（期限のない帯の右の端は、今出している終わりの日から）。 */
  const datesOf = (r: Row, d: Drag) => { const s = spanOf(r, now); return dragged(r, d.grip, d.days, s ? addDays(s.to, -1) : null); };
  const seen = shown.map((r) => (drag?.id === r.id ? { ...r, ...(datesOf(r, drag) ?? {}) } : r));
  const groups = groupsOf(seen, all, by.value, {
    person: nameOf, project: (id) => projectOf(id)?.name ?? "", plan: (id) => planOf(id)?.name ?? "", kind: (id) => optionOf(id)?.name ?? "",
  }, now);
  const ownPlans = plansNow().filter((p) => (project ? p.project === project : !projectOf(p.project)?.archived) && p.status !== "DONE" && (p.start !== null || p.end !== null));
  // ドラッグの間は、出す期間を動かさない（つかんだ帯が逃げないように）
  const box = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  const fresh = rangeOf(groups.flatMap((g) => g.lines), ownPlans, now, scale.value, Math.floor(room / px));
  const held = useRef(fresh);
  if (!drag && !draw) held.current = fresh;
  const range = held.current;
  const ticks = useMemo(() => ticksOf(range, scale.value), [range.from, range.to, scale.value]);
  const x = (ms: number) => ((ms - range.from) / DAY) * px;
  const width = Math.round(x(range.to));

  // 縦の位置（まとまりの見出しも 1 行）
  const place: ({ group: string; y: number } | { line: Line; y: number })[] = [];
  let y = 0;
  for (const g of groups) {
    if (g.name) { place.push({ group: g.name, y }); y += GROUP; }
    for (const line of g.lines) { place.push({ line, y }); y += ROW; }
  }
  const height = y;
  const yOf = new Map(place.flatMap((p) => ("line" in p ? [[p.line.row.id, p.y + ROW / 2] as const] : [])));
  const lines = groups.flatMap((g) => g.lines);
  const arrows = arrowsOf(lines);
  const spans = new Map(lines.map((l) => [l.row.id, l.span]));

  // はじめて開いたとき・目盛りを変えたときは、今日が左から 3 分の 1 に来るように
  const toToday = () => { if (box.current) box.current.scrollLeft = x(dayOf(now)) - (box.current.clientWidth - LEFT) / 3; };
  const drawn = place.length > 0;
  useLayoutEffect(toToday, [scale.value, project, drawn]); // eslint-disable-line react-hooks/exhaustive-deps
  // 目盛りは、画面の右の端まで
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const see = new ResizeObserver(() => setRoom(Math.max(0, el.clientWidth - LEFT)));
    see.observe(el);
    return () => see.disconnect();
  }, [drawn]);

  const save = (row: Row, set: { start?: number | null; due?: number | null } | null) => {
    if (set) void saveTicket(row.id, set);
  };
  const down = (e: ReactPointerEvent, row: Row, grip: Grip) => {
    if (e.button !== 0 || !mayWork(row)) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    moved.current = false;
    follow(e);
    setDrag({ id: row.id, grip, x: e.clientX, days: 0 });
  };
  const move = (e: PointerEvent) => {
    if (draw && drawBox.current) {
      const to = dayAt(e, drawBox.current);
      if (to !== draw.to) setDraw({ ...draw, to });
    }
    if (!drag) return;
    const days = Math.round((e.clientX - drag.x) / px);
    if (days) moved.current = true;
    if (days !== drag.days) setDrag({ ...drag, days });
  };
  const up = () => {
    const undated = draw && all.find((r) => r.id === draw.id);
    setDraw(null);
    if (draw && undated) save(undated, { start: Math.min(draw.from, draw.to), due: endOfDay(Math.max(draw.from, draw.to)) });
    if (!drag) return;
    const row = all.find((r) => r.id === drag.id);
    setDrag(null);
    if (row) save(row, datesOf(row, drag));
  };
  const follow = usePointerDrag({ move, up, cancel: () => { setDrag(null); setDraw(null); } });
  useEffect(() => {
    if (!drag && !draw) return;
    const stop = (e: KeyboardEvent) => { if (e.key === "Escape") { setDrag(null); setDraw(null); } };
    window.addEventListener("keydown", stop);
    return () => window.removeEventListener("keydown", stop);
  }, [drag, draw]);
  const dayAt = (e: { clientX: number }, el: HTMLElement) => addDays(range.from, Math.floor((e.clientX - el.getBoundingClientRect().left) / px));

  const none = own.length - dated.length;
  const late = arrows.filter((a) => a.late).length;
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" id="ticketRoadmap">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2" role="toolbar" aria-label="ロードマップ">
        <ToggleGroup type="single" variant="outline" size="sm" value={scale.value} aria-label="目盛り" onValueChange={(v) => { if (v) scale.value = v as Scale; }}>
          {(Object.keys(SCALE_WORD) as Scale[]).map((k) => <ToggleGroupItem key={k} value={k} className="px-3 text-xs">{SCALE_WORD[k]}</ToggleGroupItem>)}
        </ToggleGroup>
        <Button variant="outline" size="sm" onClick={toToday}>今日</Button>
        <InlineField label="まとめ方">
          <NativeSelect size="sm" value={by.value} onChange={(e) => { by.value = e.target.value as GroupBy; }}>
            {(Object.keys(GROUP_WORD) as GroupBy[]).filter((k) => k !== "project" || !project).map((k) => <NativeSelectOption key={k} value={k}>{GROUP_WORD[k]}</NativeSelectOption>)}
          </NativeSelect>
        </InlineField>
        <InlineField label="担当"><PersonPick size="sm" project={project} none="すべて" value={person.value} onChange={(v) => { person.value = v; }} /></InlineField>
        <Check className="text-xs" checked={withDone.value} onChange={(v) => { withDone.value = v; }}>完了も表示</Check>
        <Check className="text-xs" checked={withNone.value} disabled={!none && !withNone.value} title="開始日も期限もないチケット。行の上をドラッグすると日付を設定" onChange={(v) => { withNone.value = v; }}>日付なしも表示（{none}）</Check>
        <span className="flex-1" />
        {late ? <span className="text-xs text-destructive">前後関係に間に合わない箇所 {late} 件</span> : null}
      </div>
      {place.length ? (
        <div ref={box} className="relative min-h-0 flex-1 overflow-auto bg-background">
          <div className="relative" style={{ width: LEFT + width, height: HEAD + PLANS + height }}>
            {/* 上の目盛り */}
            <div className="sticky top-0 z-20 flex border-b bg-background" style={{ height: HEAD + PLANS }}>
              <div className="sticky left-0 z-10 flex shrink-0 items-end border-r bg-background px-3 pb-1.5 text-xs font-semibold text-muted-foreground" style={{ width: LEFT }}>チケット</div>
              <div className="relative overflow-hidden" style={{ width }}>
                {ticks.months.map((m) => <span key={m.at} className="absolute top-0 overflow-hidden border-l px-1.5 pt-1 text-xs font-medium whitespace-nowrap" style={{ left: x(m.at), width: x(m.to) - x(m.at), height: HEAD / 2 }}>{m.text}</span>)}
                {ticks.marks.map((m) => <span key={m.at} className={cn("absolute border-l text-[11px] text-muted-foreground tabular-nums", scale.value === "week" ? "text-center" : "pl-1", m.weekend && "bg-muted")} style={{ left: x(m.at), width: scale.value === "week" ? px : px * 7, top: HEAD / 2, height: HEAD / 2 }}>{m.text}</span>)}
                {ownPlans.map((p) => <PlanMark key={p.id} plan={p} x={x} />)}
              </div>
            </div>
            {/* 縦の線・今日 */}
            <div className="pointer-events-none absolute" style={{ left: LEFT, top: HEAD + PLANS, width, height }}>
              {ticks.marks.map((m) => <span key={m.at} className={cn("absolute inset-y-0 border-l border-border/50", m.weekend && "bg-muted/60")} style={{ left: x(m.at), width: m.weekend ? px : 0 }} />)}
              {scale.value === "quarter" ? ticks.months.map((m) => <span key={m.at} className="absolute inset-y-0 border-l border-border/60" style={{ left: x(m.at) }} />) : null}
              {ownPlans.filter((p) => p.type === "RELEASE" && p.end !== null).map((p) => <span key={p.id} className="absolute inset-y-0 border-l-2 border-dotted border-(--s7)/60" style={{ left: x(addDays(dayOf(p.end!), 1)) }} />)}
              <span className="absolute inset-y-0 border-l-2 border-destructive/70" style={{ left: x(now) }} title="今日" />
            </div>
            {/* 行 */}
            {place.map((p) => ("group" in p ? (
              <div key={`g:${p.group}`} className="absolute flex w-full items-center border-b bg-muted/70" style={{ top: HEAD + PLANS + p.y, height: GROUP }}>
                <span className="sticky left-0 px-3 text-xs font-semibold">{p.group}</span>
              </div>
            ) : (
              <div key={p.line.row.id} className="group absolute flex w-full border-b border-border/60 hover:bg-muted/40" data-ticket={p.line.row.no} style={{ top: HEAD + PLANS + p.y, height: ROW }}>
                <NameCell line={p.line} />
                <div className={cn("relative", !p.line.span && mayWork(p.line.row) && "cursor-crosshair")} style={{ width }}
                  onPointerDown={(e) => {
                    if (e.button !== 0 || p.line.span || !mayWork(p.line.row)) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    drawBox.current = e.currentTarget;
                    follow(e);
                    const at = dayAt(e, e.currentTarget);
                    setDraw({ id: p.line.row.id, from: at, to: at });
                  }}>
                  {p.line.span ? <Bar line={p.line} x={x} now={now} held={drag?.id === p.line.row.id} onDown={(e, grip) => down(e, p.line.row, grip)} onOpen={() => { if (!moved.current) void openTicket(p.line.row.id); }} /> : null}
                  {draw?.id === p.line.row.id ? <span className="absolute top-2 h-[18px] rounded bg-primary/40" style={{ left: x(Math.min(draw.from, draw.to)), width: x(addDays(Math.max(draw.from, draw.to), 1)) - x(Math.min(draw.from, draw.to)) }} /> : null}
                </div>
              </div>
            )))}
            {/* 前後関係の線 */}
            <svg className="pointer-events-none absolute" style={{ left: LEFT, top: HEAD + PLANS }} width={width} height={height} aria-hidden="true">
              {arrows.map((a) => {
                const [s, t] = [spans.get(a.from)!, spans.get(a.to)!];
                const [x1, y1, x2, y2] = [x(s.to), yOf.get(a.from)!, x(t.from), yOf.get(a.to)!];
                const mid = y1 + (y2 > y1 ? ROW / 2 : -ROW / 2);
                const d = x2 - x1 >= 16 ? `M${x1} ${y1} H${x1 + 8} V${y2} H${x2 - 1}` : `M${x1} ${y1} H${x1 + 8} V${mid} H${x2 - 10} V${y2} H${x2 - 1}`;
                const color = a.late ? "var(--destructive)" : "var(--muted-foreground)";
                return <g key={`${a.from}|${a.to}`} data-arrow={a.late ? "late" : "ok"}><path d={d} fill="none" stroke={color} strokeWidth="1.5" /><path d={`M${x2} ${y2} l-6 -3.5 v7 z`} fill={color} /></g>;
              })}
            </svg>
          </div>
        </div>
      ) : (
        <div className="m-auto max-w-sm text-center"><Note>{own.length ? "日付のあるチケットなし。「日付なしも表示」にチェックを入れ、行の上をドラッグすると日付を設定" : "表示するチケットなし"}</Note></div>
      )}
    </div>
  );
}

/** 上の段の、スプリントの期間とリリースの日。 */
function PlanMark({ plan: p, x }: { plan: Plan; x: (ms: number) => number }) {
  const title = `${p.name}（${spanWord(p.start, p.end)}）`;
  if (p.type === "RELEASE") {
    const at = x(addDays(dayOf(p.end ?? p.start!), 1));
    return <span className="absolute z-[1] overflow-hidden rounded-sm bg-(--s7) px-1 text-[11px] leading-4 whitespace-nowrap text-white" style={{ right: `calc(100% - ${at}px)`, top: HEAD + 2, maxWidth: 140 }} title={`リリース: ${title}`}>{p.name}</span>;
  }
  const from = x(dayOf(p.start ?? p.end!));
  return <span className="absolute overflow-hidden rounded-sm border bg-muted px-1 text-[11px] leading-4 text-ellipsis whitespace-nowrap" style={{ left: from + 1, width: Math.max(4, x(addDays(dayOf(p.end ?? p.start!), 1)) - from - 2), top: HEAD + 1 }} title={title}>{p.name}</span>;
}

function NameCell({ line }: { line: Line }) {
  const r = line.row;
  return (
    <div className="sticky left-0 z-10 flex shrink-0 items-center gap-1.5 border-r bg-background pr-2 text-xs group-hover:bg-muted" style={{ width: LEFT, paddingLeft: 12 + Math.min(line.depth, 6) * 16 }}>
      <PriorityDot value={r.priority} />
      <button type="button" className="min-w-0 flex-1 overflow-hidden text-left text-ellipsis whitespace-nowrap hover:underline" title={`${r.no} ${r.title}`} onClick={() => void openTicket(r.id)}>
        <span className="mr-1.5 text-muted-foreground tabular-nums">{r.no.replace(/^TKT-0*/, "#")}</span>{r.title}
      </button>
      <StateBadge id={r.state} />
      <WhoDot user={r.assignee} />
    </div>
  );
}

function Bar({ line, x, now, held, onDown, onOpen }: { line: Line; x: (ms: number) => number; now: number; held: boolean; onDown: (e: ReactPointerEvent, grip: Grip) => void; onOpen: () => void }) {
  const { row: r, span, progress } = line;
  const s = span ?? spanOf(r, now)!;
  const late = r.stateClass !== "DONE" && r.due !== null && r.due < now;
  const color = r.stateClass === "DONE" ? "var(--s6)" : late ? "var(--s8)" : r.stateClass === "DOING" ? "var(--s1)" : "var(--muted-foreground)";
  const works = mayWork(r);
  const w = Math.max(6, x(s.to) - x(s.from) - 2);
  const words = [`${r.no} ${r.title}`, `${r.start !== null ? dayWord(r.start) : "開始日なし"} 〜 ${r.due !== null ? dayWord(r.due) : "期限なし"}${late ? "（期限超過）" : ""}`, progress !== null ? `進捗 ${Math.round(progress * 100)}%` : ""].filter(Boolean).join("\n");
  const edge = (open: boolean, side: string) => (open ? `, linear-gradient(to ${side}, transparent, #000 14px)` : "");
  return (
    <div role="button" tabIndex={0} aria-label={words.replaceAll("\n", "・")} title={words} data-bar={r.no}
      className={cn("absolute top-2 h-[18px] overflow-hidden rounded outline-none focus-visible:ring-2 focus-visible:ring-ring", works && "cursor-grab", held && "z-10 cursor-grabbing shadow-md ring-2 ring-primary/50")}
      style={{
        left: x(s.from) + 1, width: w, background: `color-mix(in srgb, ${color} 38%, var(--background))`,
        ...(s.openStart || s.openEnd ? { maskImage: `linear-gradient(#000, #000)${edge(s.openStart, "right")}${edge(s.openEnd, "left")}`, maskComposite: "intersect" } : {}),
      }}
      onPointerDown={(e) => onDown(e, "move")} onClick={onOpen} onKeyDown={(e) => { if (e.key === "Enter") onOpen(); }}>
      {progress ? <span className="absolute inset-y-0 left-0" style={{ width: `${progress * 100}%`, background: color }} /> : null}
      {works ? <><span className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" onPointerDown={(e) => onDown(e, "start")} /><span className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" onPointerDown={(e) => onDown(e, "end")} /></> : null}
    </div>
  );
}
