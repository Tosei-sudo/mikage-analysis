// 「計画」の画面: スプリント・リリース（左に計画なし、右に計画。チケットをドラッグで入れる・並べ替える）と、カレンダー。
import { signal } from "@preact/signals-react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { later } from "@/ui/later";
import { PlanBoard } from "./PlanBoard";

const TicketCalendar = later(() => import("./TicketCalendar").then((m) => m.TicketCalendar));

export type PlanTab = "SPRINT" | "RELEASE" | "CALENDAR";
export const planTab = signal<PlanTab>("SPRINT");

export function PlanView({ project }: { project: string }) {
  const tab = planTab.value;
  const tabs = (
    <ToggleGroup type="single" variant="outline" size="sm" value={tab} aria-label="計画の種類" onValueChange={(v) => { if (v) planTab.value = v as PlanTab; }}>
      <ToggleGroupItem value="SPRINT" className="px-3 text-xs" title="決まった期間（2 週間など）に終わらせるチケットのまとまり">スプリント</ToggleGroupItem>
      <ToggleGroupItem value="RELEASE" className="px-3 text-xs" title="いっしょに公開・配布するチケットのまとまり">リリース</ToggleGroupItem>
      <ToggleGroupItem value="CALENDAR" className="px-3 text-xs" title="期限と計画をカレンダーに表示">カレンダー</ToggleGroupItem>
    </ToggleGroup>
  );
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" id="ticketPlan">
      {tab === "CALENDAR" ? <TicketCalendar project={project} tabs={tabs} /> : <PlanBoard key={`${project}|${tab}`} project={project} type={tab} tabs={tabs} />}
    </div>
  );
}
