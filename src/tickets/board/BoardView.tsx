// 画面「かんばん」: 列は状態（すべてのプロジェクトのときは区分）。カードのドラッグで状態と順を変え、段に分けていれば担当・優先度なども変わる。
// ドラッグはマウス・ペン・タッチ（pointer）。キーは Alt と左右で隣の列へ。
import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { signal } from "@preact/signals-react";
import { ChevronDownIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InlineField } from "@/components/app";
import { cn } from "@/lib/utils";
import { status } from "../../core/esri.js";
import type { Priority, Row, TicketSet } from "../api";
import { FilterChips } from "../list/filters";
import { NoRows, subLine, useChildren } from "../list/ListView";
import * as m from "../model";
import { OptionBadge, PRIORITY_COLOR, PersonMark, Picker, PriorityMark, TargetText, TicketLink, colorStyle } from "../parts";
import { SaveSearch } from "../search/Saved";
import { LevelMark } from "../../app/LevelBand";
import { markOfRow } from "../levels";
import * as st from "../state";

/** 1 列にはじめに出す枚数（「さらに表示」で足す）。完了は新しいものから少しだけ。 */
const STEP = 50;
const DONE_STEP = 10;
const DRAG_PX = 5;

interface Drop { lane: string; group: string; before: string }
interface Drag extends Partial<Drop> { row: Row; w: number; why: string }
/** ドラッグの影の場所（影だけが読む。動くたびに列を描き直さない）。 */
const pointer = signal({ x: 0, y: 0 });

/** 段（担当・優先度などの 1 つ）。 */
interface Group { key: string; title: React.ReactNode; rows: Row[] }

function groupsOf(rows: Row[], split: m.Split): Group[] {
  if (!split) return [{ key: "", title: null, rows }];
  const by = new Map<string, Row[]>();
  const parents = new Set(rows.map((r) => r.parent).filter(Boolean));
  for (const r of rows) {
    // 親で分けるとき、親そのものは段の見出しになる
    if (split === "parent" && parents.has(r.id)) continue;
    const k = split === "assignee" ? st.userOf(r.assignee) : r[split];
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  const rank = (k: string) => (!k ? Number.MAX_SAFE_INTEGER : split === "priority" ? m.PRIORITIES.indexOf(k as Priority) : split === "kind" || split === "part" ? st.optionOf(k)?.order ?? 1e6 : split === "assignee" ? (k === st.me() ? -1 : 0) : 0);
  const word = (k: string) => (split === "assignee" ? st.nameOf(k) : split === "parent" ? st.rowOf(k)?.no ?? k : k);
  const title = (k: string) => {
    if (split === "assignee") return <PersonMark user={k} name none="担当なし" />;
    if (split === "priority") return <PriorityMark value={k as Priority} />;
    if (split === "parent") { const p = st.rowOf(k); return p ? <TicketLink row={p} title /> : k ? "親チケット" : "親なし"; }
    const o = st.optionOf(k);
    return o ? <><OptionBadge option={o} />{st.project.value ? null : <span className="text-xs font-normal text-muted-foreground">{st.projectOf(o.project)?.name}</span>}</> : split === "part" ? "部品なし" : "種類なし";
  };
  return [...by].map(([key, list]) => ({ key, title: title(key), rows: list })).sort((a, b) => rank(a.key) - rank(b.key) || word(a.key).localeCompare(word(b.key), "ja", { numeric: true }));
}

/** 置いたときに変える項目。変えられないなら理由。 */
function dropSet(r: Row, to: Drop, lanes: m.Lane[], split: m.Split, list: Row[]): { set: TicketSet; why: string } {
  const lane = lanes.find((l) => l.key === to.lane);
  if (!lane) return { set: {}, why: "" };
  const set: TicketSet = {};
  if (!lane.states.includes(r.state)) {
    const state = st.project.peek() ? lane.key : m.stateIn(st.home.peek()?.options ?? [], r.project, lane.stateClass);
    if (!state) return { set, why: `「${lane.name}」の状態なし` };
    if (!st.movesFor(r).some((o) => o.id === state)) return { set, why: `「${st.optionOf(r.state)?.name ?? "今の状態"}」から「${st.optionOf(state)?.name}」へは移動不可（進める順番の設定）` };
    set.state = state;
  }
  if (split && r[split] !== to.group) {
    if ((split === "kind" || split === "part") && to.group && st.optionOf(to.group)?.project !== r.project) return { set, why: "別のプロジェクトの段へは移動不可" };
    if (split === "kind" && !to.group) return { set, why: "種類なしへは移動不可" };
    if (split === "parent" && (to.group === r.id || (to.group && st.rowOf(to.group)?.project !== r.project))) return { set, why: "別のプロジェクトの段へは移動不可" };
    Object.assign(set, { [split]: to.group });
  }
  if (lane.stateClass !== "DONE") {
    const at = list.findIndex((x) => x.id === r.id);
    const same = at >= 0 && (to.before ? list[at + 1]?.id === to.before || to.before === r.id : at === list.length - 1);
    if (!same) set.rank = m.rankAt(list, to.before, r.id);
  }
  return { set, why: "" };
}

export function BoardView() {
  const project = st.project.value;
  const split = st.split.value;
  const rows = st.onBoard.value;
  const all = st.inProject.value;
  const home = st.home.value;
  const lanes = useMemo(() => m.lanesOf(project ? m.optionsOf(home, project, "STATE") : m.optionsOf(home, "", "STATE", true), Boolean(project)), [home, project]);
  // 段と列ごとのカード（ドラッグの間は作り直さない）
  const { groups, cells } = useMemo(() => {
    const groups = groupsOf(rows, split);
    const laneOf = new Map(lanes.flatMap((l) => l.states.map((s) => [s, l.key])));
    const cells = new Map<string, Row[]>();
    for (const g of groups) for (const r of g.rows) {
      const k = `${laneOf.get(r.state)}\t${g.key}`;
      const list = cells.get(k);
      if (list) list.push(r);
      else cells.set(k, [r]);
    }
    for (const l of lanes) for (const g of groups) {
      const k = `${l.key}\t${g.key}`;
      const list = cells.get(k);
      if (list) cells.set(k, m.laneOrder(list, l.stateClass));
    }
    return { groups, cells };
  }, [rows, split, lanes, home]);
  const totals = useMemo(() => new Map(lanes.map((l) => [l.key, l.limit === null ? 0 : all.filter((r) => l.states.includes(r.state)).length])), [all, lanes]);
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [more, setMore] = useState<Record<string, number>>({});
  const [drag, setDrag] = useState<Drag | null>(null);
  const start = useRef<{ x: number; y: number; row: Row; id: number; w: number } | null>(null);
  const dragged = useRef(false);
  const root = useRef<HTMLDivElement>(null);
  const subs = useChildren();
  // 検索して 0 件なら、空の列の代わりに理由を出す
  const missed = !rows.length && Boolean(st.query.value.trim());
  const of = (g: Group, l: m.Lane): Row[] => cells.get(`${l.key}\t${g.key}`) ?? [];
  const isFull = (l: m.Lane) => l.limit !== null && totals.get(l.key)! >= l.limit;
  const open = rows.filter((r) => r.stateClass !== "DONE").length;

  // ---- ドラッグ ----
  const placeAt = (x: number, y: number, self: string): Drop | null => {
    const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-lane]");
    if (!el || !root.current?.contains(el)) return null;
    const cards = [...el.querySelectorAll<HTMLElement>("[data-ticket-id]")].filter((c) => c.dataset.ticketId !== self);
    const before = cards.find((c) => { const b = c.getBoundingClientRect(); return y < b.top + b.height / 2; });
    return { lane: el.dataset.lane!, group: el.dataset.group ?? "", before: before?.dataset.ticketId ?? "" };
  };
  /** 「さらに表示」の前に切れている列の最後に置いたら、出ている最後のカードの次へ。 */
  const result = (r: Row, to: Drop) => {
    const g = groups.find((x) => x.key === to.group);
    const l = lanes.find((x) => x.key === to.lane);
    const list = g && l ? of(g, l) : [];
    const cap = l ? shownOf(l, to.group) : 0;
    return dropSet(r, { ...to, before: to.before || list.filter((x) => x.id !== r.id)[cap]?.id || "" }, lanes, split, list);
  };
  const shownOf = (l: m.Lane, group: string) => more[`${l.key}\t${group}`] ?? (l.stateClass === "DONE" ? DONE_STEP : STEP);
  const down = (e: ReactPointerEvent<HTMLElement>, row: Row) => {
    dragged.current = false;
    if (e.button !== 0 || !st.mayWork(row) || (e.target as HTMLElement).closest("button")) return;
    start.current = { x: e.clientX, y: e.clientY, row, id: e.pointerId, w: e.currentTarget.offsetWidth };
  };
  const moveTo = (e: ReactPointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    if (!drag) {
      if (Math.hypot(e.clientX - s.x, e.clientY - s.y) < DRAG_PX) return;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    dragged.current = true;
    const to = placeAt(e.clientX, e.clientY, s.row.id);
    const box = root.current?.getBoundingClientRect();
    // 端に寄せたら流す
    if (box) root.current!.scrollBy({ left: e.clientX > box.right - 40 ? 24 : e.clientX < box.left + 40 ? -24 : 0, top: e.clientY > box.bottom - 40 ? 24 : e.clientY < box.top + 40 ? -24 : 0 });
    pointer.value = { x: e.clientX, y: e.clientY };
    if (!drag || drag.lane !== to?.lane || drag.group !== to?.group || drag.before !== to?.before) setDrag({ row: s.row, w: s.w, ...(to ?? {}), why: to ? result(s.row, to).why : "" });
  };
  const up = (e: ReactPointerEvent<HTMLElement>) => {
    const s = start.current;
    if (!s || s.id !== e.pointerId) return;
    start.current = null;
    if (!drag) return;
    setDrag(null);
    const to = placeAt(e.clientX, e.clientY, s.row.id);
    if (!to) return;
    const v = result(st.rowOf(s.row.id) ?? s.row, to);
    if (v.why) status(v.why, "warn");
    else if (Object.keys(v.set).length) void st.saveTicket(s.row.id, v.set);
  };
  const cancel = () => { start.current = null; setDrag(null); };
  const keys = (e: KeyboardEvent, r: Row) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") void st.openTicket(r.id);
    if (!e.altKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight") || !st.mayWork(r)) return;
    e.preventDefault();
    const to = lanes[lanes.findIndex((l) => l.states.includes(r.state)) + (e.key === "ArrowRight" ? 1 : -1)];
    if (!to) return;
    const v = result(r, { lane: to.key, group: split ? r[split] : "", before: "" });
    if (v.why) status(v.why, "warn");
    else void st.saveTicket(r.id, { state: v.set.state });
  };

  // 見出しと段の列の幅をそろえる（どれも同じ幅の中の、同じ割合）
  const grid = { gridTemplateColumns: `repeat(${lanes.length}, minmax(0, 1fr))` };
  const width = { minWidth: `${lanes.length * 14}rem` };
  return (
    <section aria-label="かんばん" className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <FilterChips always={["assignee", "kind"]} hide={st.boardAll.value ? ["state"] : []}><SaveSearch /></FilterChips>
        <InlineField label="段の分け方"><Picker label="段の分け方" size="sm" value={[split]} choices={m.SPLIT_WORD.map(([value, label]) => ({ value, label }))} onChange={([v]) => { st.split.value = v as m.Split; st.keepPrefs(); }} /></InlineField>
        <span className="flex-1" />
        <span className="text-xs text-muted-foreground tabular-nums" role="status" aria-label="件数">未完了 {open.toLocaleString("ja-JP")} 件</span>
        <Button variant="ghost" size="icon-sm" title="最新を取得" aria-label="最新を取得" onClick={() => void st.refresh(false)}><RefreshCwIcon /></Button>
      </div>
      <div ref={root} className={cn("min-h-0 flex-1 overflow-auto px-3", drag && "cursor-grabbing select-none")}>
        <div className="flex min-h-full flex-col pb-3" style={width}>
        <div className="sticky top-0 z-10 grid gap-2.5 bg-background pt-3 pb-1.5" style={grid}>
          {lanes.map((l) => {
            const n = groups.reduce((sum, g) => sum + of(g, l).length, 0);
            const full = isFull(l);
            return (
              <div key={l.key} className="flex items-center justify-between px-1 text-sm">
                <OptionBadge option={l} />
                <span className={cn("text-xs tabular-nums", full ? "font-semibold text-warning" : "text-muted-foreground")} title={l.limit === null ? undefined : `件数の上限: ${l.limit}（条件で絞る前の件数と比較）`}>{l.limit === null ? n : `${totals.get(l.key)} / 上限 ${l.limit}`}</span>
              </div>
            );
          })}
        </div>
        {missed ? null : groups.map((g) => (
          <div key={g.key} role="group" aria-label={split ? "段" : "列"} className={cn(!split && "flex flex-1 flex-col")}>
            {split ? (
              <div className="sticky left-0 flex w-fit items-center gap-1.5 py-1.5 text-sm font-semibold">
                <button type="button" aria-expanded={!closed.has(g.key)} aria-label="段の開閉" onClick={() => { const next = new Set(closed); if (!next.delete(g.key)) next.add(g.key); setClosed(next); }}>{closed.has(g.key) ? <ChevronRightIcon className="size-4" /> : <ChevronDownIcon className="size-4" />}</button>
                {g.title}<span className="text-xs font-normal text-muted-foreground">{g.rows.length}</span>
              </div>
            ) : null}
            {closed.has(g.key) ? null : (
              <div className={cn("grid gap-2.5", !split && "flex-1", split && "border-b pb-2.5")} style={grid}>
                {lanes.map((l) => {
                  const list = of(g, l);
                  const cap = shownOf(l, g.key);
                  const over = drag?.lane === l.key && drag.group === g.key;
                  const full = isFull(l);
                  const mark = over && !drag.why ? <div aria-hidden className="h-14 rounded-md border-2 border-dashed border-primary bg-primary/5" /> : null;
                  return (
                    <div key={l.key} data-lane={l.key} data-group={g.key} role="list" aria-label={l.name} className={cn("boardLane flex min-h-20 flex-col gap-2 rounded-lg bg-muted p-2", over && (drag.why ? "ring-2 ring-destructive/60" : "ring-2 ring-primary/50"))} style={full ? { backgroundColor: colorStyle("orange").backgroundColor } : undefined}>
                      {list.slice(0, cap).map((r) => (
                        <div key={r.id} role="listitem" className="contents">
                          {over && drag.before === r.id ? mark : null}
                          <Card row={r} subs={subs.get(r.id)} dim={drag?.row.id === r.id} onDown={down} onMove={moveTo} onUp={up} onCancel={cancel} onKey={keys} onOpen={() => { if (dragged.current) dragged.current = false; else void st.openTicket(r.id); }} />
                        </div>
                      ))}
                      {over && !drag.before ? mark : null}
                      {list.length > cap ? <Button variant="ghost" size="sm" className="font-normal text-muted-foreground" onClick={() => setMore({ ...more, [`${l.key}\t${g.key}`]: cap + STEP })}>ほか {list.length - cap} 件</Button> : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        ))}
        {groups.length && !missed ? null : <NoRows />}
        </div>
      </div>
      {drag ? createPortal(<Ghost drag={drag} subs={subs.get(drag.row.id)} />, document.body) : null}
    </section>
  );
}

function Ghost({ drag, subs }: { drag: Drag; subs?: { all: number; done: number } }) {
  const { x, y } = pointer.value;
  return (
    <div className="pointer-events-none fixed z-50" style={{ left: x + 8, top: y + 8, width: drag.w }}>
      <div className="rotate-1 rounded-md border-2 border-primary bg-background px-2.5 py-2 shadow-lg"><CardBody row={drag.row} subs={subs} /></div>
      {drag.why ? <div className="mt-1 w-fit rounded bg-destructive px-2 py-1 text-xs text-white">{drag.why}</div> : null}
    </div>
  );
}

function CardBody({ row: r, subs }: { row: Row; subs?: { all: number; done: number } }) {
  const [first, ...rest] = subLine({ ...r, part: "" }, subs, !st.project.value);
  const done = r.stateClass === "DONE";
  return (
    <>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="flex items-center gap-1 tabular-nums">{r.unread ? <span className="size-1.5 rounded-full bg-primary" role="img" aria-label="未読" /> : null}{r.no}</span>
        <span className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap">{first}</span>
      </div>
      <div className={cn("my-1 text-sm leading-snug break-words", r.unread ? "font-semibold" : "font-medium")}>{r.title}</div>
      <div className="flex min-h-5 items-end gap-1.5 text-xs">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
          <LevelMark level={markOfRow(r)} />
          {[...rest, ...r.labels].map((x) => <span key={x} className="rounded bg-muted px-1.5 text-[11px] leading-5">{x}</span>)}
          {m.targetAt(r) !== null || (done && r.closedAt !== null) || (!done && r.responseDue !== null && r.respondedAt === null) ? <TargetText row={r} /> : null}
        </span>
        <PersonMark user={r.assignee} none="担当なし" />
      </div>
    </>
  );
}
function Card({ row: r, subs, dim, onDown, onMove, onUp, onCancel, onKey, onOpen }: {
  row: Row; subs?: { all: number; done: number }; dim: boolean; onDown: (e: ReactPointerEvent<HTMLElement>, r: Row) => void; onMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onUp: (e: ReactPointerEvent<HTMLElement>) => void; onCancel: () => void; onKey: (e: KeyboardEvent, r: Row) => void; onOpen: () => void;
}) {
  const work = st.mayWork(r);
  return (
    <div data-ticket-id={r.id} data-ticket={r.no} tabIndex={0} role="button" aria-label={`${r.no} ${r.title}`} title={`優先度: ${m.PRIORITY_WORD[r.priority]}`}
      onPointerDown={(e) => onDown(e, r)} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onCancel} onKeyDown={(e) => onKey(e, r)} onClick={onOpen}
      className={cn("ticketCard rounded-md border border-l-4 bg-background px-2.5 py-2 shadow-xs outline-none select-none hover:border-primary/60 focus-visible:ring-2 focus-visible:ring-ring", work ? "cursor-grab touch-none" : "cursor-pointer", st.opened.value === r.id && "ring-2 ring-primary", dim && "opacity-40")}
      style={{ borderLeftColor: PRIORITY_COLOR[r.priority] }}>
      <CardBody row={r} subs={subs} />
    </div>
  );
}
