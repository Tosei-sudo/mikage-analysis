// 画面全体: 上の欄（設定ファイル・画面の切り替え・サインイン）と、8 つの画面（ネットワーク図・SQL・地図（1 つの画面）・新着画像・ダッシュボード・空間 ETL・ログ分析・チケット・ナレッジ）。
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { PlugZapIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { VIEW_LABEL, currentView, tabCount, views, type View } from "@/ui/views";
import * as G from "@/ui/graph/state";
import * as ui from "@/ui/ui";
import { GraphView } from "@/ui/graph/GraphView";
import { later } from "@/ui/later";
import { ReferenceRoom } from "@/ui/reference/ReferenceRoom";
import { watchFields } from "@/ui/reference/open";
import { servedByMikage } from "@/core/mikage";
import { wayLines, wayText } from "@/core/direct";
import { away, newer } from "@/core/link";
import { adding, sharePort } from "@/dash/state";
import { LevelBand, viewLevel } from "@/app/LevelBand";
import { Button, buttonVariants } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

// 画面は、はじめて出すときに読んで作る（そのあとは隠すだけで、内容は残る）。ネットワーク図だけは、はじめの画面なので最初から
const SqlView = later(() => import("@/ui/sql/SqlView").then((m) => m.SqlView));
const FeedView = later(() => import("@/feed/FeedView").then((m) => m.FeedView));
const DashView = later(() => import("@/dash/DashView").then((m) => m.DashView));
const EtlView = later(() => import("@/etl/EtlView").then((m) => m.EtlView));
const LogsView = later(() => import("@/logs/LogsView").then((m) => m.LogsView));
const TicketsView = later(() => import("@/tickets/TicketsView").then((m) => m.TicketsView));
const KnowledgeView = later(() => import("@/knowledge/KnowledgeView").then((m) => m.KnowledgeView));

/** 「ダッシュボードに追加」の窓（SQL・地図の画面と分析ノートからも開く）。 */
const AddDialog = later(() => import("@/dash/Editor").then((m) => m.AddDialog), () => adding.value);

const TABS: [View, string, string?][] = [
  ["graph", "viewGraph"],
  ["sql", "viewSql", "SQL・SPARQL の結果を、表・グラフ・地図で表示"],
  ["feed", "viewFeed", "画像カタログの新着画像（MIKAGE から起動したときのみ）"],
  ["dashboard", "viewDashboard", "表・グラフ・地図を 1 画面に並べて共有"],
  ["etl", "viewEtl", "読む・変換・空間結合・書くを組み立て、試し実行して Web ツールとして公開（MIKAGE から起動したときのみ）"],
  ["logs", "viewLogs", "監査ログと ArcGIS Server のログを時刻で突き合わせ、保存の失敗などの原因を調べる（開発者グループのみ）"],
  ["tickets", "viewTickets", "不具合・要望・作業をプロジェクトごとのチケットで管理"],
  ["knowledge", "viewKnowledge", "見分け方・判読の要領・ルールの記事を探す・読む・書く"],
];

function Header() {
  const mikageOn = G.fromMikage.value;
  const ready = G.configReady.value;
  const feed = servedByMikage();
  const etl = G.etlOn.value;
  const logs = G.logsOn.value;
  const tickets = G.ticketsOn.value;
  const knowledge = G.knowledgeOn.value;
  const count = tabCount.value;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-2 md:flex-nowrap">
      <h1 className="mr-2 shrink-0 text-base font-semibold whitespace-nowrap">MIKAGE 統合データ分析</h1>
      {mikageOn ? null : (
        <>
          <label htmlFor="configInput" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "cursor-pointer")}>設定ファイルを開く…</label>
          <input id="configInput" type="file" accept=".json,.jsonc,application/json" className="hidden" onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            await ui.openConfigFile(file);
          }} />
        </>
      )}
      <span id="fileName" className="file min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground" title={G.fileName.value}>{G.fileName.value}</span>
      <Tabs className="shrink-0" value={currentView.value} onValueChange={(v) => views.show(v as View)}>
        <TabsList id="views" aria-label="画面">
          {TABS.filter(([v]) => (v !== "feed" || feed) && (v !== "etl" || etl) && (v !== "logs" || logs) && (v !== "tickets" || tickets) && (v !== "knowledge" || knowledge)).map(([v, id, title]) => (
            <TabsTrigger key={v} id={id} value={v} title={title} className="px-3">{VIEW_LABEL[v]}{count[v] ? <span className="tabCount rounded-full bg-destructive px-1.5 text-[11px] leading-4 font-bold text-white" title={v === "knowledge" ? "承認待ちと差し戻し" : "未読の通知"}>{count[v]}</span> : null}</TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <span className="flex-1" />
      <span id="signState" className="min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground"
        title={mikageOn ? wayLines.value.join("\n") || wayText.value : G.signState.value}>{mikageOn ? wayText.value : G.signState.value}</span>
      {mikageOn ? null : <Button id="btnSignIn" variant="outline" size="sm" disabled={!ready} onClick={() => void ui.signInAll()}>サインイン…</Button>}
      <Button id="btnAbout" variant="ghost" size="sm" title="版・動作・同梱したライブラリのライセンス" onClick={() => ui.about()}>このツールについて</Button>
    </header>
  );
}

/** MIKAGE とのつながりの知らせ（QGIS を閉じた・MIKAGE を更新した）。ふだんは出ない。 */
function LinkBand() {
  if (away.value) {
    // 2 つ目の QGIS のページ（空いていた番号で開いた）: その QGIS を閉じると、この番号には戻らない
    const fixed = sharePort();
    const other = location.port !== String(fixed);
    return (
      <div id="mikageAway" role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-warning/40 bg-warning/10 px-4 py-1.5 text-sm text-warning">
        <PlugZapIcon className="size-4 shrink-0" />
        <b>MIKAGE の起動待ち</b>
        <span>QGIS で MIKAGE を起動すると自動で再接続（このページの内容はそのまま）</span>
        {other ? <a className="underline" href={`http://127.0.0.1:${fixed}/${location.hash}`}>いつものアドレス（{`http://127.0.0.1:${fixed}/`}）で開く</a> : null}
      </div>
    );
  }
  if (!newer.value) return null;
  return (
    <div id="mikageNewer" role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-primary/25 bg-accent px-4 py-1.5 text-sm text-accent-foreground">
      <RefreshCwIcon className="size-4 shrink-0" />
      <span>MIKAGE の更新あり。再読み込みで新しい画面に切り替え（保存していない変更は消去）</span>
      <Button variant="outline" size="xs" onClick={() => location.reload()}>再読み込み</Button>
    </div>
  );
}

function StatusStack() {
  const list = G.statusList.value;
  return (
    <div id="status" className="fixed right-4 bottom-4 z-30 flex max-w-[min(560px,calc(100vw-32px))] flex-col gap-1.5">
      {list.map((m) => (
        <div key={m.id} role="status" className={cn("msg relative rounded-md border border-l-4 bg-popover py-2 pr-8 pl-3 text-sm whitespace-pre-wrap text-popover-foreground shadow-md",
          m.level, m.level === "ok" && "border-l-success", m.level === "warn" && "border-l-warning", m.level === "bad" && "border-l-destructive")}>
          {m.msg}
          <Button variant="ghost" size="icon-xs" className="absolute top-1.5 right-1.5 text-muted-foreground" title="閉じる" aria-label="閉じる" onClick={() => G.closeStatus(m.id)}><XIcon /></Button>
        </div>
      ))}
    </div>
  );
}

function Pane({ id, on, children }: { id: string; on: boolean; children: ReactNode }) {
  return <div id={id} className={cn("flex min-h-0 flex-1", !on && "hidden")}>{children}</div>;
}

export function App() {
  const view = currentView.value;
  const feedShown = G.feedShown.value;
  const etlShown = G.etlShown.value;
  const logsShown = G.logsShown.value;
  const ticketsShown = G.ticketsShown.value;
  const knowledgeShown = G.knowledgeShown.value;
  const been = useRef(new Set<View>()).current;
  been.add(view);
  useLayoutEffect(() => { views.shown(view); }, [view]);
  useEffect(watchFields, []);
  return (
    <>
      <LevelBand level={viewLevel.value} className="relative z-40" />
      <Header />
      <LinkBand />
      <GraphView hidden={view !== "graph"} />
      {been.has("sql") ? <Pane id="sqlView" on={view === "sql"}><SqlView showGraph={() => views.show("graph")} /><ReferenceRoom on={view === "sql"} /></Pane> : null}
      {feedShown ? <Pane id="feedView" on={view === "feed"}><FeedView /></Pane> : null}
      {been.has("dashboard") ? <Pane id="dashView" on={view === "dashboard"}><DashView /><ReferenceRoom on={view === "dashboard"} /></Pane> : null}
      {etlShown ? <Pane id="etlView" on={view === "etl"}><EtlView /></Pane> : null}
      {logsShown ? <Pane id="logsView" on={view === "logs"}><LogsView /></Pane> : null}
      {ticketsShown ? <Pane id="ticketsView" on={view === "tickets"}><TicketsView /></Pane> : null}
      {knowledgeShown ? <Pane id="knowledgeView" on={view === "knowledge"}><KnowledgeView /></Pane> : null}
      <AddDialog />
      <StatusStack />
    </>
  );
}
