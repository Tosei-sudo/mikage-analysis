// 「計画」のカレンダー: 期限のあるチケットと、スプリントの期間・リリースの公開の日を月・週で。チケットは別の日へドラッグすると期限が変わる
// （時刻と、開始日からの長さはそのまま）。FullCalendar（見た目は src/components/calendar/）。
import { useMemo, useState, type ReactNode } from "react";
import { signal } from "@preact/signals-react";
import { useCalendarController, type EventInput } from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/react/daygrid";
import interactionPlugin from "@fullcalendar/react/interaction";
import jaLocale from "@fullcalendar/react/locales/ja";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import { Check, InlineField, Note } from "@/components/app";
import { EventCalendarViews } from "@/components/calendar/event-calendar-views";
import { EventCalendarCloseIcon } from "@/components/calendar/event-calendar-icons";
import { offsetMs } from "../../core/zone";
import type { Row } from "../api";
import { sameUser } from "../model";
import { plansNow } from "../more/base";
import { DAY, addDays, dayOf } from "../more/days";
import { PersonPick } from "../parts";
import { home, live, mayWork, nameOf, now, openTicket, projectOf, rowOf, rows, saveTicket } from "../state";
import { calendarItems } from "./calendar";

const PLUGINS = [dayGridPlugin, interactionPlugin];
/** 見る人が選んだもの（ページを開いている間）。 */
const mine = signal("");
const withDone = signal(false);
const withSpan = signal(false);

const movable = (r: Row | undefined): boolean => Boolean(r && mayWork(r));

export function TicketCalendar({ project, tabs }: { project: string; tabs: ReactNode }) {
  const controller = useCalendarController();
  const [view, setView] = useState("dayGridMonth");
  const [title, setTitle] = useState("");
  // 終了したプロジェクトのものは、選んだときだけ
  const all = project ? rows.value : live.value;
  const person = mine.value;
  const done = withDone.value;
  const span = withSpan.value;
  const own = useMemo(() => all.filter((r) => (!project || r.project === project) && (!person || sameUser(r.assignee, person)) && (done || r.stateClass !== "DONE")), [all, project, person, done]);
  const events = useMemo(() => calendarItems(own, plansNow().filter((p) => (project ? p.project === project : !projectOf(p.project)?.archived)), { span, now: now.value }).map((x): EventInput => ({
    id: x.id, title: x.title, start: new Date(x.from + offsetMs()).toISOString().slice(0, 10), end: new Date(x.to + offsetMs()).toISOString().slice(0, 10), allDay: true, color: x.color, ...(x.text ? { contrastColor: x.text } : {}),
    display: x.plan ? "block" : "auto", startEditable: !x.plan && movable(rowOf(x.id)), extendedProps: { plan: x.plan, late: x.late },
  })), [own, project, span, home.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const noDue = own.filter((r) => r.due === null && r.stateClass !== "DONE").length;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b px-3 py-2" role="toolbar" aria-label="計画">
        {tabs}
        <Button variant="outline" size="sm" onClick={() => controller.today()}>今日</Button>
        <span className="flex items-center">
          <Button variant="ghost" size="icon-sm" aria-label="前へ" title="前へ" onClick={() => controller.prev()}><ChevronLeftIcon /></Button>
          <Button variant="ghost" size="icon-sm" aria-label="次へ" title="次へ" onClick={() => controller.next()}><ChevronRightIcon /></Button>
        </span>
        <h3 className="min-w-28 text-sm font-semibold">{title}</h3>
        <NativeSelect size="sm" aria-label="表示方法" value={view} onChange={(e) => { setView(e.target.value); controller.changeView(e.target.value); }}>
          <NativeSelectOption value="dayGridMonth">月</NativeSelectOption><NativeSelectOption value="dayGridWeek">週</NativeSelectOption>
        </NativeSelect>
        <InlineField label="担当"><PersonPick size="sm" project={project} none="すべて" value={person} onChange={(v) => { mine.value = v; }} /></InlineField>
        <Check className="text-xs" checked={span} title="開始日から期限までを帯で表示（チェックを外すと期限の日のみ）" onChange={(v) => { withSpan.value = v; }}>開始日から表示</Check>
        <Check className="text-xs" checked={done} onChange={(v) => { withDone.value = v; }}>完了も表示</Check>
        <span className="flex-1" />
        <Note>{noDue ? `期限のない未完了 ${noDue} 件は非表示` : ""}</Note>
      </div>
      <div className="min-h-0 flex-1 p-3" id="ticketCalendar">
        <div className="h-full overflow-hidden rounded-md border bg-background">
          <EventCalendarViews controller={controller} plugins={PLUGINS} locale={jaLocale} timeZone="UTC" now={() => new Date(now.value + offsetMs()).toISOString()}
            initialView="dayGridMonth" height="100%" headerToolbar={false} borderless events={events} dayMaxEvents eventOrder="-plan,start,title" firstDay={1}
            dayCellTopContent={(info) => (info.monthText ? info.text : info.dayNumberText.replace(/日$/, ""))}
            datesSet={(info) => setTitle(info.view.title)}
            eventClick={(info) => { if (!info.event.extendedProps.plan) void openTicket(info.event.id); }}
            eventDrop={(info) => {
              const r = rowOf(info.event.id);
              const days = Math.round((info.event.start!.getTime() - info.oldEvent.start!.getTime()) / DAY);
              if (!r || r.due === null || !days) return info.revert();
              const set = span && r.start !== null ? { start: addDays(r.start, days), due: addDays(r.due, days) } : { due: addDays(r.due, days), ...(r.start !== null && dayOf(r.start) > dayOf(addDays(r.due, days)) ? { start: dayOf(addDays(r.due, days)) } : {}) };
              void saveTicket(r.id, set).then((v) => { if (!v) info.revert(); });
            }}
            eventDidMount={(info) => {
              const r = rowOf(info.event.id);
              info.el.dataset.ticket = r?.no ?? "";
              info.el.title = r ? `${r.no} ${r.title}${r.assignee ? `（${nameOf(r.assignee)}）` : ""}` : info.event.title;
            }}
            popoverCloseContent={() => <EventCalendarCloseIcon />} />
        </div>
      </div>
    </>
  );
}
