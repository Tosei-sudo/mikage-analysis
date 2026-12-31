// カレンダーのパネル: パネルの問いと重ねるレイヤーの予定を、月・週・日で（FullCalendar。見た目は shadcn/ui 用の公式の見た目
// src/components/calendar/）。予定を押すとその記録を選ぶ（データのパネル）か、押して絞り込み（自分の問い）。
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useCalendarController, type CalendarOptions, type EventClickInfo, type EventSourceInput } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import timeGridPlugin from "@fullcalendar/react/timegrid";
import jaLocale from "@fullcalendar/react/locales/ja";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Note } from "@/components/app";
import { EventCalendarViews } from "@/components/calendar/event-calendar-views";
import { EventCalendarCloseIcon } from "@/components/calendar/event-calendar-icons";
import { zoneName } from "../core/zone";
import { cellText } from "../sql/csv";
import type { Answer } from "../ui/sql/state";
import {
  CAL_COLORS, CAL_VIEWS, type CalCols, type CalItem, calItems, inRange, newCalCols, newCalendar, periodOfView, rowLines, viewName, viewOf, wallNow, weekTitle,
} from "./calendar";
import { type MapLayer, type Panel, layerPanel } from "./model";
import { periodRange } from "./period";
import { pickedRows } from "./map-inputs";
import { pickRow } from "./Panels";
import * as st from "./state";

const PLUGINS = [dayGridPlugin, timeGridPlugin];
/** 1 つの見え方に描く予定の上限（多いときは一部。画面が重くならないように）。 */
export const MAX_EVENTS = 3000;
const DAY_MS = 86_400_000;
const NONE = new Set<number>();
const TIME_24 = { hour: "2-digit", minute: "2-digit", hour12: false } as const;
/** 選んだ予定（枠で囲む）と、ほかを選んでいるときの予定（薄く）。 */
const MARKED = "calMarked outline-2 outline-offset-1 outline-foreground";
const DIM = "calDim opacity-35";
/** 並べ方: 選んだ予定を先に（月で入りきらない日も「他 n 件」に隠れない）。 */
const ORDER = "-marked,start,-duration,allDay,title";

/** 1 つのレイヤー（パネルの問いか重ねるレイヤー）。 */
interface Group {
  /** パネルの id（重ねるレイヤーは <パネル>~<レイヤー>）。 */
  id: string;
  panel: Panel;
  title: string;
  cols: CalCols;
  color: string;
  hidden: boolean;
}

/** パネルの問いと重ねるレイヤー（並べた順）。 */
function groupsOf(p: Panel): Group[] {
  const c = p.calendar ?? newCalendar();
  const own: Group = { id: p.id, panel: p, title: c.name.trim() || p.title.trim() || "予定", cols: c, color: c.color || CAL_COLORS[0], hidden: Boolean(c.hidden) };
  return [own, ...(p.layers ?? []).map((l: MapLayer, i): Group => {
    const cols = l.cal ?? newCalCols();
    return { id: layerPanel(p, l).id, panel: layerPanel(p, l), title: l.title.trim() || `レイヤー ${i + 2}`, cols, color: cols.color || CAL_COLORS[(i + 1) % CAL_COLORS.length], hidden: Boolean(l.hidden) };
  })];
}

/** 予定の窓（押したときの記録の中身）。 */
interface Pop {
  group: string;
  row: number;
  /** 押した帯（週ごとに分かれた帯の何番目か）と、帯の左からの位置。 */
  seg: number;
  dx: number;
}

/** 見えている予定の要素（レイヤー・行ごと。週をまたぐ帯は週ごとに）。 */
const shownEvents = (box: HTMLElement, group: string, row: number): HTMLElement[] =>
  [...box.querySelectorAll<HTMLElement>(`.calEvent[data-group="${CSS.escape(group)}"][data-row="${row}"]`)].filter((e) => e.getClientRects().length > 0);

export function CalendarBody({ p, a, r }: { p: Panel; a: Answer; r?: st.PanelResult }) {
  const spec = p.calendar ?? newCalendar();
  const controller = useCalendarController();
  const box = useRef<HTMLDivElement>(null);
  const groups = useMemo(() => groupsOf(p), [p]);
  const results = st.results.value;
  const answers = groups.map((g) => (g.id === p.id ? a : results[g.id]?.answer));
  // 見る人が隠したレイヤー（見ている間だけ。はじめは「はじめから出す」なし・hidden のもの）
  const hiddenKey = groups.map((g) => `${g.id}:${g.hidden ? 1 : 0}`).join("|");
  const [off, setOff] = useState<Set<string>>(() => new Set(groups.filter((g) => g.hidden).map((g) => g.id)));
  useEffect(() => setOff(new Set(groups.filter((g) => g.hidden).map((g) => g.id))), [hiddenKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // 予定（答え・列が変わったときだけ作り直す）
  const made = useMemo(() => groups.map((g, i) => {
    const ga = answers[i];
    return ga ? calItems(ga.columns, ga.rows as unknown[][], g.cols, g.color, g.title) : null;
  }), [groups, ...answers]); // eslint-disable-line react-hooks/exhaustive-deps
  // 見ている範囲（壁の時刻。FullCalendar は UTC として描く）
  const [range, setRange] = useState<[number, number] | null>(null);
  // 選んだ記録（データのパネルは選択・強調、自分の問いは押して絞り込み）
  const marks = groups.map((g, i) => (g.id === p.id ? (p.data ? r?.marked ?? NONE : answers[i] ? pickedRows(p, answers[i]!) : NONE) : results[g.id]?.marked ?? NONE));
  const anyMarked = marks.some((m, i) => m.size > 0 && !off.has(groups[i].id));
  const marksKey = marks.map((m) => (m.size ? [...m].slice(0, 500).join(",") : "")).join("|");
  const { sources, cut } = useMemo((): { sources: EventSourceInput[]; cut: boolean } => {
    if (!range) return { sources: [], cut: false };
    let cut = false;
    const [from, to] = [range[0] - DAY_MS, range[1] + DAY_MS];
    let left = MAX_EVENTS;
    const sources = groups.flatMap((g, i): EventSourceInput[] => {
      const m = made[i];
      if (!m || off.has(g.id) || left <= 0) return [];
      let list = inRange(m.items, from, to);
      if (list.length > left) {
        list = list.slice(0, left);
        cut = true;
      }
      left -= list.length;
      const marked = marks[i];
      return [{
        id: g.id, color: g.color,
        events: list.map((x: CalItem) => ({
          id: `${g.id}|${x.row}`, title: x.title, start: x.start, ...(x.end ? { end: x.end } : {}), allDay: x.allDay, color: x.color, interactive: true,
          className: cn("calEvent", marked.has(x.row) ? MARKED : anyMarked ? DIM : ""),
          extendedProps: { group: g.id, row: x.row, marked: marked.has(x.row) ? 1 : 0 },
        })),
      }];
    });
    return { sources, cut };
  }, [range, made, off, marksKey, anyMarked]); // eslint-disable-line react-hooks/exhaustive-deps
  // 押した予定の窓
  const [pop, setPop] = useState<Pop | null>(null);
  useEffect(() => setPop(null), [p]);
  const onClick = (info: EventClickInfo) => {
    info.jsEvent.preventDefault();
    const { group, row } = info.event.extendedProps as { group: string; row: number };
    const g = groups.find((x) => x.id === group);
    const ga = g ? answers[groups.indexOf(g)] : undefined;
    if (!g || !ga) return;
    const add = info.jsEvent.ctrlKey || info.jsEvent.metaKey || info.jsEvent.shiftKey;
    // ほかのレイヤーの選択は外す（Ctrl で足す）
    if (!add) for (const o of groups) if (o.panel.data && o.id !== g.id && st.selections.peek().some((x) => x.panel === o.id)) st.clearSelection(o.id);
    if (g.panel.data && results[g.id]?.dims?.length) st.selectRows(g.panel, [row], add);
    else if (g.id === p.id) pickRow(p, ga, row);
    const seg = box.current ? Math.max(0, shownEvents(box.current, group, row).indexOf(info.el)) : 0;
    setPop({ group, row, seg, dx: info.jsEvent.clientX - info.el.getBoundingClientRect().left });
  };
  // 予定に重ねたとき: 記録の中身（列: 値）
  const hover = useRef<(el: HTMLElement, group: string, row: number) => void>(() => {});
  hover.current = (el, group, row) => {
    const i = groups.findIndex((x) => x.id === group);
    const ga = answers[i];
    if (!ga) return;
    const lines = rowLines(ga.columns, ga.rows[row] as unknown[]);
    el.title = [`${groups[i].title}: ${made[i]?.items.find((x) => x.row === row)?.title ?? ""}`, ...lines].join("\n");
  };
  // 見ている期間で上の欄の期間を決める（drive）。上の欄で期間を変えたら、その始まりの日へ移る（移ったときは期間を決め直さない）
  const told = useRef("");
  const following = useRef(false);
  const period = st.period.value;
  const tell = (a: Date, b: Date) => {
    const v = periodOfView(a, b);
    told.current = v;
    if (st.period.peek() !== v) st.setPeriod(v);
  };
  const view = controller.view;
  useEffect(() => {
    if (!spec.drive || !view) return;
    // 決めたとき（パネルの編集で入れた）: 今の見え方の期間を伝える
    if (!told.current) {
      tell(view.currentStart, view.currentEnd);
      return;
    }
    if (!period || period === told.current) return;
    const [lo] = periodRange(period);
    if (!lo) return;
    // 見ている範囲の外のときだけ移る（移らないと datesSet が来ず、次に送った期間を伝えそびれる）
    const at = Date.parse(`${lo}T00:00:00Z`);
    if (at >= view.currentStart.getTime() && at < view.currentEnd.getTime()) return;
    following.current = true;
    controller.gotoDate(lo);
  }, [period, spec.drive, view]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!spec.drive) told.current = "";
  }, [spec.drive]);
  const onDates: CalendarOptions["datesSet"] = (info) => {
    setRange([info.view.activeStart.getTime(), info.view.activeEnd.getTime()]);
    setPop(null);
    if (!spec.drive) return;
    if (following.current) {
      following.current = false;
      return;
    }
    tell(info.view.currentStart, info.view.currentEnd);
  };
  const now = view?.type ?? viewName(spec.view);
  const shownView = viewOf(now);
  // レイヤーごとの読めなかった理由・始まりの列なし・飛ばした行
  const notes = groups.flatMap((g, i) => {
    if (off.has(g.id)) return [];
    const x = g.id === p.id ? r : results[g.id];
    if (x?.state === "error" || x?.state === "many") return [`${g.title}: ${x.error}`];
    const m = made[i];
    if (!m || !answers[i]?.rows.length) return [];
    if (!m.start) return [`${g.title}: 日時の列なし（パネルの編集で開始の列を選択）`];
    return m.skipped ? [`${g.title}: 開始日時が空か読み込み不可の ${m.skipped.toLocaleString("ja-JP")} 件は非表示`] : [];
  });
  const popGroup = pop ? groups.findIndex((g) => g.id === pop.group) : -1;
  const popRow = pop && popGroup >= 0 ? answers[popGroup]?.rows[pop.row] : undefined;
  return (
    <div className="calendarBody flex h-full min-h-0 flex-col gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="outline" size="xs" onClick={() => controller.today()}>今日</Button>
        <div className="flex items-center">
          <Button variant="ghost" size="icon-xs" aria-label="前へ" title="前へ" onClick={() => controller.prev()}><ChevronLeftIcon /></Button>
          <Button variant="ghost" size="icon-xs" aria-label="次へ" title="次へ" onClick={() => controller.next()}><ChevronRightIcon /></Button>
        </div>
        <div className="calTitle text-sm font-semibold whitespace-nowrap">{view ? (shownView === "week" ? weekTitle(view.currentStart, view.currentEnd) : view.title) : ""}{zoneName.value === "utc" ? " UTC" : ""}</div>
        <div role="group" aria-label="表示方法" className="calViews ms-auto inline-flex rounded-md border p-0.5">
          {CAL_VIEWS.map(([k, label, name]) => (
            <button key={k} type="button" aria-pressed={shownView === k} onClick={() => controller.changeView(name)}
              className={cn("rounded-sm px-2.5 py-0.5 text-xs", shownView === k ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted")}>{label}</button>
          ))}
        </div>
      </div>
      <div role="group" aria-label="レイヤー" className="calLayers flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
        {groups.map((g, i) => {
          const m = made[i];
          const legend = m?.legend ?? [];
          return (
            <label key={g.id} className="inline-flex cursor-pointer items-center gap-1" title={g.cols.by ? `色分け: ${g.cols.by}` : undefined}>
              <input type="checkbox" className="size-3.5" style={{ accentColor: g.color }} checked={!off.has(g.id)} aria-label={`${g.title}を表示`}
                onChange={() => setOff((s) => { const n = new Set(s); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })} />
              {legend.length ? null : <span className="inline-block size-2.5 rounded-full" style={{ background: g.color }} />}
              <span>{g.title}</span>
              {m ? <span className="text-muted-foreground">{m.items.length.toLocaleString("ja-JP")}</span> : null}
              {legend.length && !off.has(g.id) ? (
                <span className="inline-flex flex-wrap items-center gap-x-1.5 text-muted-foreground">
                  {legend.slice(0, 8).map(([v, c]) => <span key={v} className="inline-flex items-center gap-0.5"><span className="inline-block size-2 rounded-full" style={{ background: c }} />{v}</span>)}
                  {legend.length > 8 ? <span>ほか {legend.length - 8}</span> : null}
                </span>
              ) : null}
            </label>
          );
        })}
      </div>
      <div ref={box} className="calBox relative min-h-0 flex-1 overflow-hidden rounded-md border">
        <EventCalendarViews controller={controller} plugins={PLUGINS} locale={jaLocale} timeZone="UTC" now={() => wallNow()}
          initialView={viewName(spec.view)} firstDay={spec.weekStart} height="100%" headerToolbar={false} borderless
          eventSources={sources} eventOrder={ORDER} nowIndicator navLinks navLinkDayClick="timeGridDay" dayMaxEvents
          scrollTime="06:30:00" eventTimeFormat={TIME_24} slotHeaderFormat={TIME_24} displayEventEnd={false}
          dayCellTopContent={(info) => (info.monthText ? info.text : info.dayNumberText.replace(/日$/, ""))}
          eventClick={onClick} datesSet={onDates}
          eventDidMount={(info) => {
            const x = info.event.extendedProps as { group: string; row: number };
            info.el.dataset.group = x.group;
            info.el.dataset.row = String(x.row);
            hover.current(info.el, x.group, x.row);
          }}
          popoverCloseContent={() => <EventCalendarCloseIcon />} />
        {pop && popRow && popGroup >= 0 ? (
          <CalPopup columns={answers[popGroup]!.columns} row={popRow as unknown[]} at={pop} box={box.current} title={groups[popGroup].title} onClose={() => setPop(null)} />
        ) : null}
      </div>
      {cut ? <Note className="calCut">予定が多いため、この表示方法では {MAX_EVENTS.toLocaleString("ja-JP")} 件まで</Note> : null}
      {notes.map((t) => <Note key={t} className="calProblem text-destructive">{t}</Note>)}
    </div>
  );
}

const POPUP_W = 260;

/** 押した予定の記録（列: 値）。押した帯の上か下に（選んで上の欄が増えた・スクロールしたときも帯に付いていく）。 */
function CalPopup({ columns, row, at, box, title, onClose }: { columns: string[]; row: unknown[]; at: Pop; box: HTMLElement | null; title: string; onClose: () => void }) {
  const [place, setPlace] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => {
      const els = shownEvents(box, at.group, at.row);
      const el = els[at.seg] ?? els[0];
      const b = box.getBoundingClientRect();
      const w = box.clientWidth;
      const h = box.clientHeight;
      if (!el) {
        setPlace({ left: Math.max(4, w - POPUP_W - 4), top: 4, maxHeight: h - 8 });
        return;
      }
      const r = el.getBoundingClientRect();
      const left = Math.max(4, Math.min(r.left - b.left + Math.min(at.dx, r.width) + 10, w - POPUP_W - 4));
      const above = r.top - b.top;
      const below = h - (r.bottom - b.top);
      setPlace(below >= above || below > 240
        ? { left, top: Math.max(4, r.bottom - b.top + 4), maxHeight: Math.max(80, below - 8) }
        : { left, bottom: Math.max(4, h - above + 4), maxHeight: Math.max(80, above - 8) });
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(box);
    box.addEventListener("scroll", measure, true);
    return () => {
      seen.disconnect();
      box.removeEventListener("scroll", measure, true);
    };
  }, [box, at]);
  const cols = columns.filter((c) => !/^SHAPE$/i.test(c));
  return (
    <div role="dialog" aria-label={`${title}の記録`} className="calPopup absolute z-30 flex flex-col rounded-md border bg-popover text-xs shadow-md"
      style={{ width: POPUP_W, ...(place ?? { left: 4, top: 4, visibility: "hidden" }) }}>
      <div className="flex items-center justify-between border-b py-0.5 pr-0.5 pl-2">
        <span className="font-semibold">{title}</span>
        <Button variant="ghost" size="icon-xs" aria-label="閉じる" onClick={onClose}><XIcon /></Button>
      </div>
      <dl className="grid min-h-0 grid-cols-[minmax(4rem,max-content)_1fr] gap-x-2 gap-y-0.5 overflow-auto px-2 py-1">
        {cols.map((c) => (
          <div key={c} className="contents">
            <dt className="overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground" title={c}>{c}</dt>
            <dd className="break-words">{cellText(row[columns.indexOf(c)])}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
