// 画面全体: 上の欄（☰ メニュー。MIKAGE なしのときは設定ファイル・サインインも）と、10 の画面（ネットワーク図・SQL・地図（1 つの画面）・新着画像・ダッシュボード・空間 ETL・ログ分析・チケット・ナレッジ・データ管理・外形の入力）。
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { PlugZapIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { currentView, views, type View } from "@/ui/views";
import * as G from "@/ui/graph/state";
import * as ui from "@/ui/ui";
import { GraphView } from "@/ui/graph/GraphView";
import { later } from "@/ui/later";
import { ReferenceRoom } from "@/ui/reference/ReferenceRoom";
import { fieldUsed, watchFields } from "@/ui/reference/open";
import { away, newer, returned } from "@/core/link";
import { part } from "@/core/parts";
import { adding, sharePort } from "@/dash/state";
import { LevelBand, viewLevel } from "@/app/LevelBand";
import { MainMenu } from "@/app/MainMenu";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// 画面は、はじめて出すときに読んで作る（そのあとは隠すだけで、内容は残る）。ネットワーク図だけは、はじめの画面なので最初から
const SqlView = later(() => import("@/ui/sql/SqlView").then((m) => m.SqlView));
const FeedView = later(() => import("@/feed/FeedView").then((m) => m.FeedView));
const DashView = later(() => import("@/dash/DashView").then((m) => m.DashView));
const EtlView = later(() => import("@/etl/EtlView").then((m) => m.EtlView));
const LogsView = later(() => import("@/logs/LogsView").then((m) => m.LogsView));
const TicketsView = later(() => import("@/tickets/TicketsView").then((m) => m.TicketsView));
const KnowledgeView = later(() => import("@/knowledge/KnowledgeView").then((m) => m.KnowledgeView));
const OutlineView = later(() => import("@/outline/OutlineView").then((m) => m.OutlineView));
const ManageView = later(() => import("@/manage/ManageView").then((m) => m.ManageView));

/** 「ダッシュボードに追加」の窓（SQL・地図の画面と分析ノートからも開く）。 */
const AddDialog = later(() => import("@/dash/Editor").then((m) => m.AddDialog), () => adding.value);

function Header() {
  const mikageOn = G.fromMikage.value;
  const ready = G.configReady.value;
  return (
    <header className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b bg-background px-4 py-2 md:flex-nowrap">
      <MainMenu />
      <h1 className="mr-2 shrink-0 text-sm whitespace-nowrap text-muted-foreground">MIKAGE 統合データ分析</h1>
      {/* MIKAGE に設定ファイルがない・まだ読んでいない: どの画面でも見えるように（読んだあとは ☰ メニューの下） */}
      {mikageOn && !ready ? <span className="min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground" title={G.fileName.value}>{G.fileName.value}</span> : null}
      {mikageOn ? null : (
        <>
          <label htmlFor="configInput" className={cn(buttonVariants({ variant: "outline", size: "sm" }), "cursor-pointer")}>設定ファイルを開く…</label>
          <input id="configInput" type="file" accept=".json,.jsonc,application/json" className="hidden" onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            await ui.openConfigFile(file);
          }} />
          <span id="fileName" className="file min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground" title={G.fileName.value}>{G.fileName.value}</span>
          <span className="flex-1" />
          <span id="signState" className="min-w-0 overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground" title={G.signState.value}>{G.signState.value}</span>
          <Button id="btnSignIn" variant="outline" size="sm" disabled={!ready} onClick={() => void ui.signInAll()}>サインイン…</Button>
        </>
      )}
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
        {other ? <a className="underline" href={`http://127.0.0.1:${fixed}/${location.hash}`}>通常のアドレス（{`http://127.0.0.1:${fixed}/`}）で開く</a> : null}
      </div>
    );
  }
  if (!newer.value) return null;
  return (
    <div id="mikageNewer" role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-primary/25 bg-accent px-4 py-1.5 text-sm text-accent-foreground">
      <RefreshCwIcon className="size-4 shrink-0" />
      <span>MIKAGE の更新あり。再読み込みで新しい画面に切り替え（未保存の変更は消去）</span>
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

/** SQL・SPARQL の入力の候補: 入力欄をはじめて使うときに読む（読めなくても、入力はそのまま）。 */
function Hints() {
  const [Body, setBody] = useState<ComponentType | null>(null);
  const wanted = fieldUsed.value && !Body;
  const back = returned.value;
  useEffect(() => { if (wanted) void part(() => import("@/ui/sql/hints/SqlHints")).then((m) => setBody(() => m.SqlHints), () => {}); }, [wanted, back]);
  return Body ? <Body /> : null;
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
  const manageShown = G.manageShown.value;
  const outlineShown = G.outlineShown.value;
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
      {manageShown ? <Pane id="manageView" on={view === "manage"}><ManageView /></Pane> : null}
      {outlineShown ? <Pane id="outlineView" on={view === "outline"}><OutlineView /></Pane> : null}
      <AddDialog />
      <Hints />
      <StatusStack />
    </>
  );
}
