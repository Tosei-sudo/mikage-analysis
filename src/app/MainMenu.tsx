// 上の欄の左端の ☰ メニュー（2026-12-30。横に並べたタブは、画面が増えて上の欄に収まらなくなった）: ボタンに今の画面の名前と、
// 確かめるもの（未読の通知・承認待ち）の数の合計。開くと、使える画面を「判読」「分析」「管理」に分けて並べ、下に「このツールについて」。
import { BookOpenIcon, DatabaseIcon, ImagesIcon, InfoIcon, LayoutDashboardIcon, MenuIcon, ScanIcon, ScrollTextIcon, TableIcon, TicketIcon, WaypointsIcon, WorkflowIcon, type LucideIcon } from "lucide-react";
import { VIEW_LABEL, currentView, tabCount, views, type View } from "@/ui/views";
import * as G from "@/ui/graph/state";
import * as ui from "@/ui/ui";
import { servedByMikage } from "@/core/mikage";
import { wayLines, wayText } from "@/core/direct";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

interface Item {
  view: View;
  id: string;
  icon: LucideIcon;
  /** 名前の下の 1 行の説明。 */
  note: string;
  /** この画面を使えるか（なければいつも）。使えない画面は並べない。 */
  on?: () => boolean;
}
/** メニューの並び。画面を足すときはここに 1 行。 */
const GROUPS: { name: string; items: Item[] }[] = [
  { name: "判読", items: [
    { view: "feed", id: "viewFeed", icon: ImagesIcon, note: "画像カタログの新着を検索・判読", on: servedByMikage },
    { view: "outline", id: "viewOutline", icon: ScanIcon, note: "1 点・2 点の観測記録を画像で囲み、幅まで記録", on: () => G.outlineOn.value },
    { view: "knowledge", id: "viewKnowledge", icon: BookOpenIcon, note: "見分け方・判読の要領・ルール", on: () => G.knowledgeOn.value },
  ] },
  { name: "分析", items: [
    { view: "dashboard", id: "viewDashboard", icon: LayoutDashboardIcon, note: "表・グラフ・地図を並べて共有" },
    { view: "sql", id: "viewSql", icon: TableIcon, note: "SQL・SPARQL の結果を表・グラフ・地図で表示" },
    { view: "graph", id: "viewGraph", icon: WaypointsIcon, note: "データのつながり" },
  ] },
  { name: "管理", items: [
    { view: "tickets", id: "viewTickets", icon: TicketIcon, note: "不具合・要望・作業", on: () => G.ticketsOn.value },
    { view: "manage", id: "viewManage", icon: DatabaseIcon, note: "分類の統合・新しい項目の確認・データの点検", on: () => G.manageOn.value },
    { view: "etl", id: "viewEtl", icon: WorkflowIcon, note: "データの変換を組み立て、Web ツールとして公開", on: () => G.etlOn.value },
    { view: "logs", id: "viewLogs", icon: ScrollTextIcon, note: "保存の失敗の原因・稼働状況", on: () => G.logsOn.value },
  ] },
];
const COUNT_OF: Partial<Record<View, string>> = { knowledge: "承認待ちと差し戻し", tickets: "未読の通知", manage: "未確認の新しい項目と、途中で停止した変更" };

function Count({ n, title }: { n: number; title: string }) {
  return <span className="tabCount rounded-full bg-destructive px-1.5 text-[11px] leading-4 font-bold text-white" title={title}>{n}</span>;
}

function ViewItem({ item: { view, id, icon: Icon, note } }: { item: Item }) {
  const now = view === currentView.value;
  const n = tabCount.value[view];
  return (
    <DropdownMenuItem id={id} aria-current={now ? "page" : undefined} onSelect={() => views.show(view)} className={cn("gap-3", now && "bg-primary/10")}>
      <Icon className={cn("size-5", now && "text-primary")} />
      <span className="flex min-w-0 flex-1 flex-col">
        <b className={cn("leading-5 font-normal", now && "font-semibold text-primary")}>{VIEW_LABEL[view]}</b>
        <span className="text-xs leading-4 text-muted-foreground">{note}</span>
      </span>
      {n ? <Count n={n} title={COUNT_OF[view] ?? ""} /> : null}
    </DropdownMenuItem>
  );
}

export function MainMenu() {
  const waiting = (Object.entries(tabCount.value) as [View, number][]).filter(([, n]) => n);
  const mikageOn = G.fromMikage.value;
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button id="mainMenu" variant="outline" className="shrink-0 px-3 text-base font-semibold data-[state=open]:bg-accent" title="画面の切り替え">
          <MenuIcon className="size-5" />
          <span id="viewName">{VIEW_LABEL[currentView.value]}</span>
          {waiting.length ? <Count n={waiting.reduce((sum, [, n]) => sum + n, 0)} title={waiting.map(([v, n]) => `${VIEW_LABEL[v]}: ${COUNT_OF[v] ?? ""} ${n}`).join("\n")} /> : null}
        </Button>
      </DropdownMenuTrigger>
      {/* 設定ファイルを読み終えると検索の欄に移る（openConfigText）。読んでいる間に開いたメニューを、それで閉じない */}
      <DropdownMenuContent id="views" aria-label="画面" align="start" className="w-[340px] p-1.5" onFocusOutside={(e) => e.preventDefault()}>
        {GROUPS.map((g) => {
          const items = g.items.filter((i) => !i.on || i.on());
          return items.length ? (
            <DropdownMenuGroup key={g.name} aria-label={g.name}>
              <DropdownMenuLabel className="pt-2 pb-1 text-xs font-normal text-muted-foreground">{g.name}</DropdownMenuLabel>
              {items.map((i) => <ViewItem key={i.view} item={i} />)}
            </DropdownMenuGroup>
          ) : null;
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem id="btnAbout" onSelect={() => ui.about()} className="gap-3">
          <InfoIcon className="size-5" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="leading-5">このツールについて</span>
            {mikageOn ? (
              <>
                <span id="fileName" className="overflow-hidden text-xs leading-4 text-ellipsis whitespace-nowrap text-muted-foreground" title={G.fileName.value}>{G.fileName.value}</span>
                <span id="signState" className="text-xs leading-4 text-muted-foreground" title={wayLines.value.join("\n") || wayText.value}>{wayText.value}</span>
              </>
            ) : <span className="text-xs leading-4 text-muted-foreground">版・動作・ライセンス</span>}
          </span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
