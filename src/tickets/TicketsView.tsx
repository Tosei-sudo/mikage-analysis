// 画面「チケット」（tsudo 2026-12-27。設計は QGIS_SKYWATCH の docs/features/tickets.md）: 上にプロジェクトと画面の切り替え・検索・新規チケット、
// 下に選んだ画面。計画・ロードマップ・レポートと、設定の続きのタブは、それぞれのフォルダの部品。
import { useEffect } from "react";
import { computed, useSignalEffect } from "@preact/signals-react";
import { InboxIcon, PlusIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Picker } from "@/components/pick";
import { Notice } from "@/components/app";
import { later } from "@/ui/later";
import { cn } from "@/lib/utils";
import { BoardView } from "./board/BoardView";
import { ListView } from "./list/ListView";
import { numberOf } from "./model";
import { AskDialog, ConflictDialog } from "./ConflictDialog";
import { Detail } from "./detail/Detail";
import { NewTicketDialog } from "./NewTicket";
import { ticketLevel } from "./level-now";
import { levelOfRows, leveled } from "./levels";
import * as st from "./state";

const PlanView = later(() => import("./plan/PlanView").then((x) => x.PlanView));
const RoadmapView = later(() => import("./plan/RoadmapView").then((x) => x.RoadmapView));
const ReportView = later(() => import("./report/ReportView").then((x) => x.ReportView));
const SettingsView = later(() => import("./project/SettingsView").then((x) => x.SettingsView));

/** 今の画面に出ているチケットの区分（帯のため）: 一覧・かんばんは出している行、ほかはプロジェクトの全部。詳細を開いていれば、それと、つながるチケットも。 */
const levelNow = computed(() => {
  if (!leveled.value) return null;
  const w = st.whole.value;
  const rows = st.screen.value === "list" ? st.shown.value : st.screen.value === "board" ? st.onBoard.value
    : st.screen.value === "notices" ? st.notices.value.map((n) => st.rowOf(n.ticket)).filter((r) => r !== undefined) : st.inProject.value;
  return levelOfRows([...rows, ...(w ? [w.ticket, ...w.children, ...w.links.flatMap((l) => (l.ticket ? [l.ticket] : []))] : [])]);
});

export function TicketsView() {
  useSignalEffect(() => { ticketLevel.value = levelNow.value; });
  useEffect(() => {
    st.watch();
    void st.open();
    window.addEventListener("hashchange", st.readHash);
    return () => window.removeEventListener("hashchange", st.readHash);
  }, []);
  const home = st.home.value;
  const problem = st.problem.value;
  if (!home) {
    return problem ? (
      <div className="m-auto flex max-w-lg flex-col items-center gap-3 p-4">
        <Notice tone="bad">{problem}</Notice>
        <Button variant="outline" onClick={() => void st.open()}>再試行</Button>
      </div>
    ) : <div className="m-auto p-4"><Spinner /></div>;
  }
  return (
    <div id="ticketsRoot" className="flex min-h-0 min-w-0 flex-1 flex-col">
      <TopBar />
      <div className="flex min-h-0 min-w-0 flex-1">
        <Body />
        {st.opened.value && st.screen.value !== "settings" ? <aside aria-label="詳細" className="w-[clamp(22rem,34vw,38rem)] shrink-0 border-l bg-background"><Detail /></aside> : null}
      </div>
      <NewTicketDialog />
      <ConflictDialog />
      <AskDialog />
    </div>
  );
}

function Body() {
  const project = st.project.value;
  switch (st.screen.value) {
    case "board": return <BoardView />;
    case "plan": return <PlanView project={project} />;
    case "roadmap": return <RoadmapView project={project} />;
    case "report": return <ReportView project={project} />;
    case "settings": return <SettingsView />;
    default: return <ListView />;
  }
}

function TopBar() {
  const now = st.screen.value;
  const q = st.query.value;
  const unread = st.noticesUnread.value;
  // 終了したプロジェクトは、設定から選んだときだけ
  const list = [...st.projects.value, ...(st.home.value?.projects ?? []).filter((p) => p.archived && p.id === st.project.value)];
  const find = () => {
    // 番号を入れて Enter: そのチケットを開く
    const no = numberOf(q);
    if (no) void st.openTicket(no);
  };
  return (
    <div role="toolbar" aria-label="チケット" className="flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b bg-background px-3 py-2 lg:flex-nowrap">
      <Picker label="プロジェクト" className="max-w-56 font-semibold" value={[st.project.value]} choices={[{ value: "", label: "すべてのプロジェクト" }, ...list.map((p) => ({ value: p.id, label: p.name }))]}
        onChange={([p]) => void st.show(now === "notices" ? "list" : now, p)} />
      <nav aria-label="チケットの画面" className="flex shrink-0 items-center gap-0.5">
        {st.SCREENS.map(([s, label]) => (
          <Button key={s} variant="ghost" size="sm" aria-current={now === s ? "page" : undefined} className={cn("px-2.5 text-sm xl:px-3", now === s && "bg-accent font-semibold text-primary")} onClick={() => void st.show(s)}>{label}</Button>
        ))}
      </nav>
      <span className="flex-1" />
      <div className="relative w-72 min-w-28 shrink">
        <SearchIcon aria-hidden className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" />
        <Input type="text" role="searchbox" aria-label="チケットの検索" placeholder="番号・言葉・エラーコードで検索" title="番号・題名・エラーコード・ラベル・内容・コメントから検索。番号を入力して Enter で開く"
          className="px-8" value={q} onChange={(e) => { st.setQuery(e.target.value); if (now !== "list" && now !== "board") void st.show("list"); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) find(); }} />
        {st.finding.value ? <Spinner className="absolute top-2 right-2 size-4" /> : q ? <button type="button" aria-label="検索をクリア" className="absolute top-2 right-2 text-muted-foreground hover:text-foreground" onClick={() => st.setQuery("")}><XIcon className="size-4" /></button> : null}
      </div>
      <Button variant={now === "notices" ? "secondary" : "outline"} aria-pressed={now === "notices"} title="自分宛ての通知" onClick={() => void st.show(now === "notices" ? "list" : "notices")}>
        <InboxIcon />通知{unread ? <span className="rounded-full bg-destructive px-1.5 text-[11px] leading-4 font-bold text-white">{unread}</span> : null}
      </Button>
      <Button disabled={!st.makeable.value.length} title={st.makeable.value.length ? undefined : "チケットを作成できるプロジェクトなし（「設定」でプロジェクトを作成）"} onClick={() => st.newTicket()}><PlusIcon />新規チケット</Button>
    </div>
  );
}
