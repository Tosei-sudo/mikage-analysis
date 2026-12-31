// ダッシュボードの画面: 一覧（自分の・全員の）と、開いたダッシュボード（12 列の格子に並べたパネル、共通の条件、編集）。
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import {
  ArrowLeftIcon, CopyIcon, DatabaseIcon, EllipsisIcon, ExpandIcon, HouseIcon, LayoutTemplateIcon, Minimize2Icon, PencilIcon, PlusIcon, Redo2Icon, RefreshCwIcon,
  SettingsIcon, ShrinkIcon, SparklesIcon, StarIcon, Undo2Icon, XIcon, AlignHorizontalSpaceAroundIcon, MessageSquareTextIcon, ListTreeIcon, SatelliteIcon, MapPinnedIcon, UsersIcon, SirenIcon, NetworkIcon, OrbitIcon,
  CalendarRangeIcon, IdCardIcon, MapPinIcon, ActivityIcon, ImagesIcon, ClipboardCheckIcon, ClipboardPenIcon, UserCheckIcon, ListChecksIcon, NotebookPenIcon, PenLineIcon,
} from "lucide-react";
// 段 3 の入力の部品のアイコン
import { CameraIcon, FilePenLineIcon, MegaphoneIcon, SatelliteDishIcon } from "lucide-react";
import { FileOutputIcon, FileTextIcon, GaugeIcon, KanbanIcon, LandPlotIcon } from "lucide-react"; // 入力の部品（追加）
import { FenceIcon, FerrisWheelIcon } from "lucide-react"; // 隠し部品
import { CalendarDaysIcon } from "lucide-react"; // カレンダー
import { PaletteIcon } from "lucide-react"; // 大きさと見た目
import { CogIcon, GitCompareArrowsIcon, LayersIcon, LightbulbIcon, RadarIcon, TrendingUpIcon } from "lucide-react"; // 観測記録の分析・重ねるレイヤー
import { MapIcon } from "lucide-react"; // 画像のクイックルック
import { ScanIcon } from "lucide-react"; // 地図の範囲で絞り込み
import { WaypointsIcon } from "lucide-react"; // 影響範囲
import { addQuicklook } from "./quicklook";
import { cn } from "@/lib/utils";
import { Bar, Note, Notice, Problem } from "@/components/app";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { NativeSelect, NativeSelectOption } from "@/components/ui/native-select";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { isDark } from "../core/dark";
import { LookContext, type LookNow } from "../core/look";
import { currentView } from "@/ui/views";
import { status } from "../core/esri";
import { timeText } from "../core/zone";
import { COLS, GAP_PX, HIDDEN_KINDS, KIND_LABEL, LINK_MODES, MIKAGE_PARTS, MIKAGE_VIEWS, OBS_KINDS, OBS_PARTS, PANEL_KINDS, REFRESH_MINUTES, ROW_PX, EMPTY_KINDS, STEPS, compact, docked, gridRows, rowPx, selectorParams, snap, spanPx, stackOf, type Edges, type LinkMode, type Panel } from "./model";
import { type Answer, tables } from "../ui/sql/state";
import * as st from "./state";
import { BoardLevel, BoardLimit } from "./BoardLevel";
import { boardLevel, listLevels, readListLevels } from "./used";
import { LevelBand, LevelMark } from "@/app/LevelBand";
import { current } from "../core/classification";
import { limit } from "../core/limit";
import { MapBody, NumberBody, TableBody, TextBody, pickRow } from "./Panels";
import { PanelGuard } from "./PanelGuard";
import { DetailsBody, ListBody } from "./RecordPanels";
import { SelectorBody } from "./SelectorPanel";
import { SkyMenu } from "./SkyMenu";
import { CrossBody, CrossSwitch } from "./CrossPanel";
import { facetPart } from "./facet";
import { DataViewDialog, Empty, PanelInfo, SplashDialog, hasRows, panelTitle, savePanelCsv } from "./PanelExtras";
import { ClockBar, ClockChip, ClockItems, ClockMark } from "./ClockBar";
import { clockUsed } from "./clock-state";
import { clockMode } from "./page-clock";
import { BookmarksDialog, BookmarksMenu, PeriodBar, RecordsDialog, SuggestDialog } from "./EasyParts";
import { FactorsItem, OneValueMenu } from "./ValueMenu";
import { ARRANGES } from "./arrange";
import { prefs, toggleFav, toggleHome } from "./prefs";
import { canShowOnMap, mikage } from "../core/mikage";
import { AlertBanner, BackButton, CompareLine, DrillCrumbs, ExportMenu, TimeBar, compareView } from "./AdvancedParts";
import { alertsOpen, calendarAddOpen, metricsOpen, overlayAddOpen, proposeOpen, reportOpen, wordsOpen } from "./opens";
import { addImageCards, addInput, addSatelliteStatus, addView } from "./mikage-views";
import { MasterCardBody, MasterCardMenu } from "./MasterCards";
import { InputBody } from "./InputPanels";
import { panelOver } from "./used"; // 表示の上限
import { ViewBody, viewIcon } from "./ViewPanels";
import { offeredViews } from "./views";
import { INPUT_PARTS } from "./inputs";
import { BookOpenTextIcon, StampIcon } from "lucide-react"; // 入力の部品（段 2）
import { blankAmida, blankRoulette, secretShown } from "./hidden-parts";
import { FunnelItem, TimelineMenu } from "./TimelineMenu";
import { secretStep } from "./roulette";
import { PanelTalk, PanelTalkItem, TalkButtons, TalkPane, VersionBar } from "./TalkPane"; // コメントと変更履歴
import { EditingBadge, MergeDialog, TogetherBar } from "./MergeDialog"; // 同時の編集
import { PeopleBadge, ShareButtons, ShareDialog } from "./ShareDialog"; // チームでの共有
import { canSave } from "./sharing";
import { DraftBadge, DraftSwitch, NewerBar, PanelMark, ReviewBar, ReviewDialog, ReviewPane, markRing } from "./ReviewPane"; // 承認してから公開
import { homeId, viaDraft } from "./review";
import { askedCount } from "./review-state";
import { shownPane } from "./talk-state";
import { openImpact, opened as impactOpen } from "./impact-state";
import { ROUND_PX, boardShown, panelShown, plainBody, textVars, type Shown } from "./look";
import { AoiValue } from "../ui/aoi/AoiField"; // :名前 の AOI を選ぶ
import { FixButton } from "../ui/reference/ReferenceButton"; // エラーの「直し方」
import { SigmaIcon } from "lucide-react"; // 共通の指標
import { SharedMark, SharedNotice, SharedPickDialog, sharedOn } from "./SharedParts";
import * as ss from "./shared-state";
import { opened as factorsOpen } from "./factors-state";
import { later } from "../ui/later";
import { usePointerDrag } from "../ui/pointer-drag";
import { GraduationCapIcon } from "lucide-react"; // チュートリアル
import { coursesOpen, guiding } from "./tutorial/open";

// ---- はじめて出すときに読むもの（src/ui/later.tsx） ------------------------------------------------------

// パネルの中身
const ChartBody = later(() => import("./ChartPanels").then((m) => m.ChartBody));
const GaugeBody = later(() => import("./ChartPanels").then((m) => m.GaugeBody));
const FacetBody = later(() => import("./FacetPanel").then((m) => m.FacetBody));
const GoalBody = later(() => import("./GoalPanel").then((m) => m.GoalBody));
const Map3dBody = later(() => import("./Map3dBody").then((m) => m.Map3dBody));
const CalendarBody = later(() => import("./CalendarPanel").then((m) => m.CalendarBody));
const ImageCardsBody = later(() => import("./MikageViews").then((m) => m.ImageCardsBody));
const SatStatusBody = later(() => import("./MikageViews").then((m) => m.SatStatusBody));
const CardBody = later(() => import("./ObsPanels").then((m) => m.CardBody));
const PresenceBody = later(() => import("./ObsPanels").then((m) => m.PresenceBody));
const ChangeBody = later(() => import("./ObsAnalysis").then((m) => m.ChangeBody));
const TrendBody = later(() => import("./ObsAnalysis").then((m) => m.TrendBody));
const UnusualBody = later(() => import("./ObsAnalysis").then((m) => m.UnusualBody));
const PartsBody = later(() => import("./PartsPanel").then((m) => m.PartsBody));
const RouletteBody = later(() => import("./RoulettePanel").then((m) => m.RouletteBody));
const AmidaBody = later(() => import("./AmidaPanel").then((m) => m.AmidaBody));
// ダッシュボードの代わりに出す画面と、右の欄
const SharedPage = later(() => import("./SharedPage").then((m) => m.SharedPage));
const ImpactView = later(() => import("./ImpactView").then((m) => m.ImpactView));
const LookPane = later(() => import("./LookPane").then((m) => m.LookPane));
const GuidePane = later(() => import("./tutorial/GuidePane").then((m) => m.GuidePane));
// 窓
const PanelEditor = later(() => import("./PanelEditor").then((m) => m.PanelEditor), () => st.editorPanel.value);
const SettingsDialog = later(() => import("./Editor").then((m) => m.SettingsDialog), () => st.settingsOpen.value);
const DataDialog = later(() => import("./Editor").then((m) => m.DataDialog), () => st.dataOpen.value);
const CalendarAddDialog = later(() => import("./CalendarFields").then((m) => m.CalendarAddDialog), () => calendarAddOpen.value);
const OverlayAddDialog = later(() => import("./OverlayFields").then((m) => m.OverlayAddDialog), () => overlayAddOpen.value);
const TemplatesDialog = later(() => import("./TemplatesDialog").then((m) => m.TemplatesDialog), () => st.templatesOpen.value);
const FactorsDialog = later(() => import("./views/Factors").then((m) => m.FactorsDialog), () => factorsOpen.value);
const WordsDialog = later(() => import("./AdvancedDialogs").then((m) => m.WordsDialog), () => wordsOpen.value);
const MetricsDialog = later(() => import("./AdvancedDialogs").then((m) => m.MetricsDialog), () => metricsOpen.value);
const AlertsDialog = later(() => import("./AdvancedDialogs").then((m) => m.AlertsDialog), () => alertsOpen.value);
const ProposeDialog = later(() => import("./ProposeDialog").then((m) => m.ProposeDialog), () => proposeOpen.value);
const ReportDialog = later(() => import("./ReportDialog").then((m) => m.ReportDialog), () => reportOpen.value);
const CoursesDialog = later(() => import("./tutorial/CoursesDialog").then((m) => m.CoursesDialog), () => coursesOpen.value);

/** 入力の部品のアイコン（なければ鉛筆。1 行 1 部品）。 */
const INPUT_ICONS: Record<string, ReactNode> = {
  // 段 1
  review: <ClipboardCheckIcon />,
  work: <UserCheckIcon />,
  check: <ListChecksIcon />,
  handover: <NotebookPenIcon />,

  // 段 2
  reference: <BookOpenTextIcon />,
  events: <CalendarRangeIcon />,
  approval: <StampIcon />,
  interests: <MapPinnedIcon />,

  // 段 3
  obs_new: <ClipboardPenIcon />,
  obs_edit: <FilePenLineIcon />,
  alert: <MegaphoneIcon />,
  request: <CameraIcon />,
  outage: <SatelliteDishIcon />,

  // 追加の部品
  request_board: <KanbanIcon />,
  request_detail: <FileTextIcon />,
  org_areas: <LandPlotIcon />,
  plan_files: <FileOutputIcon />,
  quota: <GaugeIcon />,
};

/** 編集中にパネルを運んで端に寄せたとき、自動でスクロールし始める幅（px）と、1 こまに動く量の上限（px）。 */
const EDGE_PX = 56;
const EDGE_STEP = 18;

function when(ms: number | null): string {
  return ms ? timeText(ms) : "";
}

// ---- 一覧 -----------------------------------------------------------------------------------------

function List() {
  const l = st.listing.value;
  const items = st.listed.value;
  const pr = prefs.value;
  // 機密区分の印は、一覧を読んだあとに構成から決める
  const levels = current.value;
  useEffect(() => { if (l) void readListLevels(); }, [l, levels]);
  const tab = st.listTab.value;
  const empty = tab === "shared" ? "共有されたダッシュボードなし（作成者が「共有…」で自分かチームを選択すると、ここに表示）" : tab === "mine" ? "自分のダッシュボードなし。「新しいダッシュボード」「テンプレートから」か、SQL の結果の「ダッシュボードに追加」で作成"
    : tab === "asked" ? "公開の申請なし" : tab === "fav" ? "お気に入りなし（一覧の ☆ で追加）" : tab === "recent" ? "最近開いたものなし" : "ダッシュボードなし";
  return (
    <div className="dashList mx-auto flex w-full max-w-6xl flex-col gap-3 overflow-auto p-4">
      <Bar>
        <h2 className="mr-2 text-base font-semibold">ダッシュボード</h2>
        <Tabs value={tab} onValueChange={(v) => { st.listTab.value = v as st.ListTab; }}>
          <TabsList aria-label="一覧">
            <TabsTrigger value="mine" className="px-3">自分の</TabsTrigger>
            {l?.sharing ? <TabsTrigger value="shared" className="px-3">共有された</TabsTrigger> : null}
            <TabsTrigger value="all" className="px-3">全員の</TabsTrigger>
            <TabsTrigger value="fav" className="px-3">お気に入り</TabsTrigger>
            <TabsTrigger value="recent" className="px-3">最近</TabsTrigger>
            {askedCount.value || tab === "asked" ? <TabsTrigger value="asked" className="px-3">公開の申請 {askedCount.value}</TabsTrigger> : null}
          </TabsList>
        </Tabs>
        <span className="flex-1" />
        <Button variant="outline" size="sm" onClick={st.refreshList} disabled={st.listBusy.value}><RefreshCwIcon className={cn(st.listBusy.value && "animate-spin")} />一覧を更新</Button>
        {ss.available.value ? <Button id="dashShared" variant="outline" size="sm" onClick={() => void ss.openPage()} title="「撮像率」など、全ダッシュボードで共通の定義"><SigmaIcon />共通の指標</Button> : null}
        {l && !l.readOnly && l.ready ? <Button id="dashImpact" variant="outline" size="sm" title="表・列・共通の指標を変更する前に、影響を受けるダッシュボードを確認。現在すでに動作しないものも表示" onClick={() => void openImpact()}><WaypointsIcon />影響範囲</Button> : null}
        <Button id="dashTutorial" variant="outline" size="sm" title="練習用のデータで、実際に作成しながら学習" onClick={() => { coursesOpen.value = true; }}><GraduationCapIcon />チュートリアル</Button>
        {l && !l.readOnly && l.ready ? <Button id="dashTemplates" variant="outline" size="sm" onClick={() => { st.templatesOpen.value = true; }}><LayoutTemplateIcon />テンプレートから</Button> : null}
        {l && !l.readOnly && l.ready ? <Button id="dashNew" size="sm" onClick={() => st.create()}><PlusIcon />新しいダッシュボード</Button> : null}
      </Bar>
      {st.listError.value ? <Notice tone="bad">{st.listError.value}</Notice> : null}
      {st.openError.value ? <Notice tone="bad">{st.openError.value}</Notice> : null}
      {l && !l.ready ? <Notice tone="warn">{l.why}</Notice> : null}
      {l?.note ? <Notice tone="warn">{l.note}</Notice> : null}
      {l?.readOnly && l.ready ? <Notice>設定ファイルを開いて使用する場合は、共有のダッシュボードの表示のみ（作成・編集は MIKAGE の「統合データ分析（ブラウザ）」から）</Notice> : null}
      {l && l.ready && !items.length ? <Note className="py-6 text-center">{empty}</Note> : null}
      {l && l.ready && !items.length && tab === "mine" ? (
        <div className="mx-auto flex max-w-xl flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-card p-4">
          <GraduationCapIcon className="size-7 shrink-0 text-primary" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">初めて使用する場合は、チュートリアルから</p>
            <p className="text-xs text-muted-foreground">練習用のデータで、数値・グラフを 1 枚ずつ作成しながら学習。MIKAGE の表には書き込みなし</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => { coursesOpen.value = true; }}>コースを選択</Button>
        </div>
      ) : null}
      <ul className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
        {items.map((it) => {
          const fav = pr.fav.includes(it.id);
          const home = pr.home === it.id;
          return (
            <li key={it.id} className="relative">
              <button type="button" className="dashItem flex h-full w-full flex-col gap-1 rounded-lg border bg-card p-3 pr-16 text-left shadow-xs transition-colors hover:border-primary/50 hover:bg-accent/40"
                onClick={() => void st.open(tab === "asked" && it.draft ? it.draft.id : it.id)}>
                <span className="font-semibold">{it.title}</span>
                {it.description ? <span className="line-clamp-2 text-xs text-muted-foreground">{it.description}</span> : null}
                <span className="mt-auto flex flex-wrap items-center gap-1.5 pt-1 text-xs text-muted-foreground">
                  <span>{it.owner || "作成者不明"}</span>
                  {it.updated ? <span>· {when(it.updated)}</span> : null}
                  <LevelMark level={listLevels.value.get(it.id)} />
                  <PeopleBadge it={it} />
                  <DraftBadge it={it} />
                  {home ? <Badge variant="secondary">開いたときに表示</Badge> : null}
                </span>
              </button>
              <span className="absolute top-2 right-2 flex gap-0.5">
                <Button variant="ghost" size="icon-xs" aria-pressed={home} aria-label={home ? `「${it.title}」を開いたときの表示から解除` : `「${it.title}」をダッシュボードの画面を開いたときに表示`}
                  title={home ? "開いたときの表示から解除" : "ダッシュボードの画面を開いたときに、これを表示"} onClick={() => toggleHome(it.id)}>
                  <HouseIcon className={cn(home ? "text-primary" : "text-muted-foreground/60")} />
                </Button>
                <Button variant="ghost" size="icon-xs" aria-pressed={fav} aria-label={fav ? `「${it.title}」をお気に入りから解除` : `「${it.title}」をお気に入りに追加`}
                  title={fav ? "お気に入りから解除" : "お気に入りに追加"} onClick={() => toggleFav(it.id)}>
                  <StarIcon className={cn(fav ? "fill-amber-400 text-amber-500" : "text-muted-foreground/60")} />
                </Button>
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ---- 共通の条件 --------------------------------------------------------------------------------------

function Params() {
  // 条件のパネルが入れる :名前 は、そのパネルで（ここには出さない）
  const own = new Set(st.layout.value.panels.flatMap(selectorParams));
  const params = st.params.value.filter((x) => !own.has(x.name));
  /** IN_AOI の並びの :名前（「AOI を選択」で選べる）。 */
  const aoiNames = new Set(st.aoiNames.value);
  const values = st.values.value;
  const [draft, setDraft] = useState<Record<string, string>>({});
  useEffect(() => setDraft({}), [values]);
  if (!params.length) return null;
  const apply = () => {
    if (Object.keys(draft).length) st.setValues(draft);
  };
  return (
    <form className="dashParams flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-muted/40 px-4 py-2" onSubmit={(e) => { e.preventDefault(); apply(); }}>
      <span className="text-xs font-semibold text-muted-foreground">共通の条件</span>
      {params.map(({ name }) => {
        const v = draft[name] ?? values[name] ?? "";
        return (
          <span key={name} className="inline-flex items-center gap-1 text-xs">
            <label className="inline-flex items-center gap-1">
              <span className="font-mono text-muted-foreground">:{name}</span>
              <Input className="h-7 w-36 text-xs" value={v} placeholder={aoiNames.has(name) ? "すべて" : undefined} aria-label={`:${name} の値`} onChange={(e) => setDraft({ ...draft, [name]: e.target.value })} onBlur={apply} />
            </label>
            {aoiNames.has(name) ? <AoiValue name={name} value={v} onChange={(to) => st.setValues({ ...draft, [name]: to })} /> : null}
            {values[name] ? <Button type="button" variant="ghost" size="icon-xs" title="値をクリア" aria-label={`:${name} の値をクリア`} onClick={() => st.setValues({ [name]: "" })}><XIcon /></Button> : null}
          </span>
        );
      })}
      <Button type="submit" variant="outline" size="xs">反映</Button>
    </form>
  );
}

// ---- パネル ----------------------------------------------------------------------------------------

function PanelMenu({ p }: { p: Panel }) {
  const editing = st.editing.value;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-xs" data-screen-only aria-label={`パネル「${p.title || KIND_LABEL[p.kind]}」の操作`} onPointerDown={(e) => e.stopPropagation()}><EllipsisIcon /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {editing ? <DropdownMenuItem onSelect={() => { st.editorPanel.value = p; }}>編集…</DropdownMenuItem> : null}
        {editing && !p.dock ? <DropdownMenuItem onSelect={() => st.openLook(p.id)}>大きさと見た目…</DropdownMenuItem> : null}
        {!p.dock ? (
          <DropdownMenuItem onSelect={() => { st.maximized.value = st.maximized.peek() === (p.stack || p.id) ? null : p.stack || p.id; }}>
            {st.maximized.value === (p.stack || p.id) ? "元の大きさに戻す" : "大きく表示"}
          </DropdownMenuItem>
        ) : null}
        <PanelTalkItem p={p} />
        {hasRows(p) ? <DropdownMenuItem onSelect={() => { st.dataView.value = p.id; }}>データを表示</DropdownMenuItem> : null}
        {p.data && p.kind !== "text" && st.dataResults.value[p.data]?.state === "done" ? (
          <DropdownMenuItem onSelect={() => st.showRecords(p)}>{st.selections.value.some((x) => x.panel === p.id) ? "選択した項目の元の記録を表示" : "元の記録を表示"}</DropdownMenuItem>
        ) : null}
        <FactorsItem p={p} />
        {canShowOnMap() && hasShape(p) ? <DropdownMenuItem onSelect={() => void st.showOnMap(p)}>MIKAGE の地図で表示</DropdownMenuItem> : null}
        {hasRows(p) ? <DropdownMenuItem onSelect={() => savePanelCsv(p)}>CSV で保存</DropdownMenuItem> : null}
        {p.text.trim() && !p.data ? <DropdownMenuItem onSelect={() => st.openInSql(p, editing)}>{editing ? "SQL で開いて編集" : "SQL で開く"}</DropdownMenuItem> : null}
        {p.data && st.sqlWithData(p) !== null ? <DropdownMenuItem onSelect={() => st.openInSql(p, false)} title="データの問いを WITH で先頭に付けた SQL">SQL で開く</DropdownMenuItem> : null}
        {p.text.trim() && !p.data ? <DropdownMenuItem onSelect={() => st.schedule([p.id], true)}>再実行</DropdownMenuItem> : null}
        {p.data ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">他のパネルの選択</DropdownMenuLabel>
            <DropdownMenuRadioGroup value={p.link} onValueChange={(v) => st.setLink(p.id, v as LinkMode)}>
              {LINK_MODES.map(([k, label]) => <DropdownMenuRadioItem key={k} value={k}>{label}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
            {st.selections.value.some((x) => x.panel === p.id) ? <DropdownMenuItem onSelect={() => st.clearSelection(p.id)}>このパネルの選択を解除</DropdownMenuItem> : null}
          </>
        ) : null}
        <ClockItems p={p} />
        {editing ? (
          <>
            <DropdownMenuItem onSelect={() => st.copyPanel(p.id)}>複製</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => st.removePanel(p.id)}>削除</DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 位置のある記録のパネルか（答えかデータに SHAPE の列）。 */
function hasShape(p: Panel): boolean {
  const a = st.results.value[p.id]?.answer;
  return Boolean(a?.columns.some((c) => /^SHAPE$/i.test(c)) || (p.data && st.dataColumns(p.data).some((c) => /^SHAPE$/i.test(c))));
}

const NO_ROWS = { columns: [], rows: [], cut: false, at: 0 };

function PanelBody({ p, docked = "" }: { p: Panel; docked?: "" | "top" | "side" }) {
  const r = st.results.value[p.id];
  const over = panelOver(p, r);
  if (over) return <Note className="overLimit m-auto text-center">{over}</Note>;
  // 入力の部品（対象はデータの行。問いなし・行なしも部品が出す）
  if (p.kind === "input") return <InputBody p={p} r={r} />;
  // 表示の部品（問いなし・行なしも部品が出す）
  if (p.kind === "view") return <ViewBody p={p} r={r} />;
  // ルーレット・あみだくじ（手で書いた候補は問いなし）
  if (p.kind === "roulette") return <RouletteBody p={p} r={r} />;
  if (p.kind === "amida") return <AmidaBody p={p} r={r} />;
  if (p.kind === "text" && !p.text.trim()) return <TextBody p={p} />;
  // 決めた候補・共通の条件に入れる範囲は、問いなしで出す
  if (p.kind === "selector" && (!p.text.trim() || docked)) return <SelectorBody p={p} r={r} docked={docked} />;
  // 問いのない地図は、重ねるレイヤーと表示の部品（衛星パス・撮像の機会 …）が重ねるものだけ描く
  if (p.kind === "map" && !p.text.trim()) return <MapBody p={p} a={NO_ROWS} r={r} />;
  if (p.kind === "map3d" && !p.text.trim()) return <Map3dBody p={p} a={NO_ROWS} r={r} />;
  if (!p.text.trim()) return <Note className="m-auto">{p.kind === "cross" ? "行・列が未選択" : "問いなし"}{st.editing.value ? `（「編集…」で${p.kind === "cross" ? "選択" : "入力"}）` : ""}</Note>;
  if (!r) return null;
  if (r.state === "many") {
    return (
      <div className="m-auto flex flex-col items-center gap-2 text-center">
        <Note>{r.error}</Note>
        <Button variant="outline" size="xs" onClick={() => (p.data ? st.loadData([p.data], true) : st.schedule([p.id], true))}>このまま実行</Button>
      </div>
    );
  }
  const fix = r.state === "error" && st.editing.value ? <FixButton error={r.error ?? ""} lang={p.lang} /> : null;
  if (r.state === "error" && !r.answer) return <Notice tone="bad" className="m-1"><span>{r.error}{fix}</span></Notice>;
  const a = r.answer;
  if (!a) return <div className="m-auto"><Spinner /></div>;
  const recent = p.data ? "" : a.span?.recent;
  // 行がない（地図は背景を出す）
  if (!a.rows.length && r.state !== "error" && EMPTY_KINDS.has(p.kind)) {
    return recent ? <div className="flex h-full min-h-0 flex-col"><Empty p={p} /><RecentOnly label={recent} onWhole={() => st.readWholePanel(p.id)} /></div> : <Empty p={p} />;
  }
  return (
    <div className="flex h-full min-h-0 flex-col">
      {r.state === "error" ? <Notice tone="bad" className="mb-1"><span>{r.error}{fix}</span></Notice> : null}
      {r.scriptError ? <Problem className="pb-1">{r.scriptError}</Problem> : null}
      <Compared p={p} a={a} r={r} />
      {a.cut ? <Note className="pt-1">結果が多いため一部のみ</Note> : null}
      {recent ? <RecentOnly label={recent} onWhole={() => st.readWholePanel(p.id)} /> : null}
    </div>
  );
}

/** 画像カタログの直近だけを読んだとき: 「画像: 直近 90 日」と「すべて読む」。 */
function RecentOnly({ name = "", label, onWhole }: { name?: string; label: string; onWhole: () => void }) {
  return (
    <span className={cn("recentOnly inline-flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-muted-foreground", !name && "pt-1")}
      title="画像カタログは枚数が多いため、期間も条件もない場合は撮像日時が最近の画像のみ読み込み。上の欄の期間を広げると、その期間の画像を読み込み">
      {name ? `「${name}」` : "画像"}: {label}
      <Button variant="outline" size="xs" className="h-5" onClick={onWhole}>すべて読み込み</Button>
    </span>
  );
}

/** 前の期間と比べるパネル: グラフ・表は前の期間の値を並べ、数値・ゲージは下に増減。 */
function Compared({ p, a, r }: { p: Panel; a: Answer; r: st.PanelResult }) {
  const v = useMemo(() => compareView(p, a, r), [p, a, r]);
  return (
    <>
      <div className="min-h-0 flex-1">
        <KindBody p={v.p} a={v.a} r={r} />
      </div>
      {v.note ? <Note className="pt-1">{v.note}</Note> : null}
      {p.kind === "number" || p.kind === "gauge" ? <CompareLine p={p} a={a} r={r} /> : null}
    </>
  );
}

function KindBody({ p, a, r }: { p: Panel; a: Answer; r: st.PanelResult }) {
  switch (p.kind) {
    case "number": return <OneValueMenu p={p} a={a}><NumberBody p={p} a={a} r={r} /></OneValueMenu>;
    case "gauge": return <OneValueMenu p={p} a={a}><GaugeBody p={p} a={a} /></OneValueMenu>;
    case "table": return <TableBody p={p} a={a} r={r} />;
    case "list": return <ListBody p={p} a={a} r={r} onPick={(row, add) => (p.data ? st.selectRows(p, [row], add) : pickRow(p, a, row))} />;
    case "details": return <DetailsBody p={p} a={a} r={r} />;
    case "chart": {
      const part = facetPart(p, a);
      return part ? <FacetBody p={p} a={a} r={r} {...part} /> : <ChartBody p={p} a={a} r={r} />;
    }
    case "map": return <MapBody p={p} a={a} r={r} />;
    case "map3d": return <Map3dBody p={p} a={a} r={r} />;
    case "text": return <TextBody p={p} a={a} />;
    case "selector": return <SelectorBody p={p} r={r} />;
    case "goal": return <GoalBody p={p} a={a} />;
    case "satStatus": return <SatStatusBody p={p} a={a} r={r} />;
    case "imageCards": return <ImageCardsBody p={p} a={a} r={r} />;
    case "presence": return <PresenceBody p={p} a={a} r={r} />;
    case "card": return <CardBody p={p} a={a} r={r} />;
    case "input": return <InputBody p={p} r={r} />;
    case "view": return <ViewBody p={p} r={r} />;
    case "roulette": return <RouletteBody p={p} r={r} />;
    case "amida": return <AmidaBody p={p} r={r} />;
    case "calendar": return <CalendarBody p={p} a={a} r={r} />;
    case "obsTrend": return <TrendBody p={p} a={a} r={r} />;
    case "obsUnusual": return <UnusualBody p={p} a={a} r={r} />;
    case "obsChange": return <ChangeBody p={p} a={a} r={r} />;
    case "obsParts": return <PartsBody p={p} a={a} r={r} />;
    case "masterCard": return <MasterCardBody p={p} a={a} r={r} />;
    case "cross": return <CrossBody p={p} a={a} r={r} />;
  }
}

/** 上の欄・左の欄の条件のパネル。 */
function Docked({ where }: { where: "top" | "side" }) {
  const list = st.layout.value.panels.filter((p) => p.kind === "selector" && p.dock === where);
  const editing = st.editing.value;
  if (!list.length) return null;
  const k = (st.layout.value.look?.text ?? 100) / 100;
  return (
    <div style={textVars(k)} className={cn(k !== 1 && "lookText", where === "top" ? "dashTop flex flex-wrap items-start gap-x-4 gap-y-2 border-b bg-muted/40 px-4 py-2" : "dashSide flex w-72 shrink-0 flex-col gap-3 overflow-auto border-r bg-muted/30 p-3")}>
      {list.map((p) => (
        <section key={p.id} aria-label={p.title || KIND_LABEL[p.kind]} data-panel={p.id} data-kind={p.kind}
          className={cn("flex min-w-0 gap-1.5", where === "top" ? "max-w-full flex-row flex-wrap items-center" : "flex-col")}>
          <header className="flex items-center gap-1">
            <h3 className="text-xs font-semibold text-muted-foreground">{p.title || p.selector?.column || KIND_LABEL[p.kind]}</h3>
            {editing ? <PanelMenu p={p} /> : null}
          </header>
          <PanelGuard key={limit.value?.key} p={p} r={st.results.value[p.id]}><PanelBody p={p} docked={where} /></PanelGuard>
        </section>
      ))}
    </div>
  );
}

/** つかんだ所（辺・角。n は上、s は下、w は左、e は右）。 */
type Grip = "n" | "s" | "w" | "e" | "nw" | "ne" | "sw" | "se";
/** 辺は枠の線の上の細い帯、角は小さな四角。右下はいつも見える印、ほかはパネルに乗せたときと右の欄で選んだときに。 */
const GRIPS: [Grip, string, string][] = [
  ["n", "inset-x-2 -top-1 h-2 cursor-ns-resize", "top-0 left-1/2 -translate-x-1/2"],
  ["s", "inset-x-2 -bottom-1 h-2 cursor-ns-resize", "bottom-0 left-1/2 -translate-x-1/2"],
  ["w", "inset-y-2 -left-1 w-2 cursor-ew-resize", "top-1/2 left-0 -translate-y-1/2"],
  ["e", "inset-y-2 -right-1 w-2 cursor-ew-resize", "top-1/2 right-0 -translate-y-1/2"],
  ["nw", "-top-1 -left-1 size-3 cursor-nwse-resize", "top-0 left-0"],
  ["ne", "-top-1 -right-1 size-3 cursor-nesw-resize", "top-0 right-0"],
  ["sw", "-bottom-1 -left-1 size-3 cursor-nesw-resize", "bottom-0 left-0"],
];

type Grab = (e: ReactPointerEvent, p: Panel, mode: "move" | Grip) => void;
/** 格子の寸法（1 段の高さ・間。px）。 */
interface Geo { px: number; gap: number; narrow: boolean }

/**
 * パネルの中身。文字の大きさを変えたときは中身ごと拡大する（表の行の高さ・グラフの文字もそろって変わる）。
 * 地図などは拡大せず、文字の大きさの変数だけを当てる（plainBody）。
 */
function Scaled({ p, k, children }: { p: Panel; k: number; children: ReactNode }) {
  const plain = plainBody(p);
  const big = !plain && k !== 1;
  return (
    <div className={cn("flex h-full min-h-0 flex-col", plain && k !== 1 && "lookText")} data-scale={big ? k : undefined}
      style={plain ? textVars(k) : big ? { width: `${100 / k}%`, height: `${100 / k}%`, transform: `scale(${k})`, transformOrigin: "0 0" } : undefined}>
      {children}
    </div>
  );
}

/** 題の行の文字の大きさ。 */
const headVars = (k: number) => ({ "--text-sm": `calc(0.875rem * ${k})` }) as CSSProperties;

/** パネルの要素に当てる見た目（標準と同じ所は何も当てない）。 */
function shownStyle(s: Shown): CSSProperties {
  return {
    ...(s.own ? { ...s.tokens, colorScheme: s.dark ? "dark" : "light" } : {}),
    ...(s.round !== ROUND_PX ? { borderRadius: s.round } : {}),
  };
}

function PanelBox({ p, geo, sizing, dark, onGrab }: { p: Panel; geo: Geo; sizing: boolean; dark: boolean; onGrab: Grab }) {
  const { px, gap, narrow } = geo;
  const editing = st.editing.value;
  const tabs = stackOf(st.layout.value.panels, p);
  const shown = tabs.find((t) => t.id === st.activeTab.value[p.id]) ?? p;
  const r = st.results.value[shown.id];
  const big = st.maximized.value === p.id;
  const grips = editing && !narrow && !big;
  const boardLook = st.layout.value.look;
  const s = useMemo(() => panelShown(boardLook, shown.look, dark), [boardLook, shown.look, dark]);
  const now = useMemo((): LookNow => ({ tokens: s.tokens, key: s.key, dark: s.dark, scale: plainBody(shown) ? 1 : s.text }), [s, shown.kind, shown.view?.part]); // eslint-disable-line react-hooks/exhaustive-deps
  // 題を出さないパネル: 編集中・大きく出したとき・重ねたタブがあるときは出す。ほかはマウスを乗せたときに、右上へメニューだけ
  const bare = !s.header && !editing && !big && tabs.length === 1;
  const chosen = editing && st.lookOpen.value && st.lookTab.value === "panel" && tabs.some((t) => t.id === st.lookPanel.value);
  // 12 列に間をはさんで等分した幅（(全体 + 間) × 列 / 12 − 間）。刻みの途中でも、間の広さは変わらない
  const style = big ? undefined : narrow
    ? { height: spanPx(0, p.h, px, gap).height }
    : { position: "absolute" as const, left: `calc((100% + ${gap}px) * ${p.x / COLS})`, width: `calc((100% + ${gap}px) * ${p.w / COLS} - ${gap}px)`, ...spanPx(p.y, p.h, px, gap) };
  const title = panelTitle(shown);
  const shared = sharedOn(shown);
  // 知らせの当たったパネルは縁の色（重ねたパネルはどれか 1 つでも）
  const levels = st.alertLevels.value;
  const alert = tabs.some((t) => levels[t.id] === "bad") ? "bad" : tabs.some((t) => levels[t.id] === "warn") ? "warn" : "";
  return (
    <section aria-label={title || KIND_LABEL[shown.kind]} data-panel={p.id} data-shown={shown.id} data-kind={shown.kind} data-alert={alert || undefined} tabIndex={alert ? -1 : undefined}
      onPointerDownCapture={editing ? () => st.chooseLook(shown.id) : undefined}
      className={cn("dashPanel group/panel relative flex min-h-0 min-w-0 shrink-0 flex-col rounded-lg border bg-card shadow-xs", editing && (chosen ? "ring-2 ring-primary" : "ring-1 ring-primary/20"),
        alert === "bad" ? "border-destructive ring-2 ring-destructive/70" : alert === "warn" ? "border-amber-400 ring-2 ring-amber-400/80" : "",
        !s.frame && !alert && "border-transparent shadow-none", markRing(tabs), s.own && (s.dark ? "dark text-foreground" : "lookLight text-foreground"),
        big && "dashBig fixed inset-6 z-40 shadow-lg")} style={{ ...shownStyle(s), ...style }}>
      <header data-screen-only={bare || undefined} style={s.head === 1 || bare ? undefined : { height: 32 * s.head, ...headVars(s.head) }}
        className={cn("flex h-8 shrink-0 items-center gap-1.5 px-2.5 select-none", shown.kind === "cross" && !bare && "@container/head", editing && !big && "cursor-move touch-none",
          bare && "bareHeader absolute -top-3 right-2 z-20 h-7 rounded-md border bg-card px-1 opacity-0 shadow-xs transition-opacity group-hover/panel:opacity-100 focus-within:opacity-100")}
        onPointerDown={editing && !big ? (e) => onGrab(e, p, "move") : undefined}
        onDoubleClick={editing ? undefined : (e) => { if (!(e.target as HTMLElement).closest("button")) st.maximized.value = big ? null : p.id; }}>
        {tabs.length > 1 ? (
          <div role="tablist" aria-label="重ねたパネル" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
            {tabs.map((t) => (
              <button key={t.id} type="button" role="tab" aria-selected={t.id === shown.id} onPointerDown={(e) => e.stopPropagation()}
                onClick={() => { st.activeTab.value = { ...st.activeTab.peek(), [p.id]: t.id }; }}
                className={cn("min-w-0 shrink overflow-hidden rounded-sm px-1.5 py-0.5 text-sm text-ellipsis whitespace-nowrap", t.id === shown.id ? "bg-muted font-semibold" : "text-muted-foreground hover:bg-muted/60")}>
                {panelTitle(t) || KIND_LABEL[t.kind]}
              </button>
            ))}
          </div>
        ) : (
          <h3 className={cn("min-w-0 overflow-hidden text-sm font-semibold text-ellipsis whitespace-nowrap", !shared.length && "flex-1", bare && "sr-only")} style={s.title ? { color: s.title } : undefined} title={title}>{title || (editing ? `（${KIND_LABEL[p.kind]}）` : "")}</h3>
        )}
        {editing && !s.header ? <span className="shrink-0 text-[11px] text-muted-foreground" title="題を表示しないパネル。移動とメニューの操作のため、編集中のみ題の行を表示">編集中のみ表示</span> : null}
        {shared.length ? <SharedMark p={shown} metrics={shared} /> : <PanelInfo p={shown} />}
        {shared.length && tabs.length === 1 ? <span className="flex-1" /> : null}
        {shown.pick && !shown.data ? <span className="text-[11px] text-muted-foreground" title={`押すと :${shown.pick.param} に ${shown.pick.column} の値`}>押して絞り込み</span> : null}
        {r?.base ? <span className="linkState text-[11px] font-medium text-primary" title="他のパネルの選択・地図の範囲で絞り込み中（薄い色は全体）">絞り込み中</span> : null}
        <ClockMark p={shown} />
        {r?.state === "running" ? <Spinner className="size-3.5" /> : null}
        {shown.kind === "cross" ? <CrossSwitch p={shown} /> : null}
        <PanelMark p={shown} />
        <PanelTalk p={shown} />
        {big ? <Button variant="ghost" size="icon-xs" aria-label="元の大きさに戻す" title="元の大きさに戻す（Esc）" onClick={() => { st.maximized.value = null; }}><Minimize2Icon /></Button> : null}
        <PanelMenu p={shown} />
      </header>
      <div className={cn("min-h-0 flex-1 px-2.5 pb-2.5", bare && "pt-2.5")}>
        <LookContext.Provider value={now}>
          <Scaled p={shown} k={s.text}>
            <DrillCrumbs p={shown} />
            <div className="min-h-0 flex-1"><PanelGuard key={`${shown.id} ${limit.value?.key ?? ""}`} p={shown} r={r}><PanelBody p={shown} /></PanelGuard></div>
          </Scaled>
        </LookContext.Provider>
      </div>
      {grips ? GRIPS.map(([k, at, mark]) => (
        <span key={k} role="presentation" data-grip={k} className={cn("absolute z-10 touch-none", at)} onPointerDown={(e) => onGrab(e, p, k)}>
          <span className={cn("absolute size-2 rounded-[2px] border-2 border-primary bg-card transition-opacity", mark, chosen || sizing ? "" : "opacity-0 group-hover/panel:opacity-70")} />
        </span>
      )) : null}
      {grips ? (
        <span role="presentation" data-grip="se" title="大きさを変更（他の角・辺もドラッグ可能）" className="absolute right-0.5 bottom-0.5 z-10 size-3.5 cursor-nwse-resize touch-none rounded-sm border-r-2 border-b-2 border-primary/60"
          onPointerDown={(e) => onGrab(e, p, "se")} />
      ) : null}
      {sizing ? (
        <span role="status" className="sizeTip pointer-events-none absolute right-5 bottom-3 z-20 rounded-md bg-primary px-2 py-0.5 text-xs whitespace-nowrap text-primary-foreground shadow-md">
          幅 {p.w * STEPS} / {COLS * STEPS} ・ 高さ {p.h * STEPS}
        </span>
      ) : null}
    </section>
  );
}

interface Drag {
  id: string;
  mode: "move" | Grip;
  /** 押したところ（画面の座標）と、そのときのスクロールの位置。 */
  x0: number;
  y0: number;
  s0: { left: number; top: number };
  /** 運んでいる間の 1 列の幅・1 段の高さ（px。運んでいる間は変えない）。 */
  col: number;
  row: number;
  box: { x: number; y: number; w: number; h: number };
  /** 押したときの並び（運んでいる間は、いつもこの並びから動かす。通り過ぎたパネルを押しのけたままにしない）。 */
  from: Panel[];
  /** 今のポインターの位置。 */
  at: { x: number; y: number };
  raf: number;
}

function Grid({ scroller, room, dark }: { scroller: RefObject<HTMLDivElement | null>; room: number; dark: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1200);
  // 運んでいる間は段の高さを変えない（「画面に合わせる」では段の数で高さが変わるため）
  const [frozen, setFrozen] = useState<number | null>(null);
  const drag = useRef<Drag | null>(null);
  /** 大きさを変えているパネル（大きさの数を出す）。 */
  const [sizing, setSizing] = useState("");
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    if (box.current) ro.observe(box.current);
    return () => {
      ro.disconnect();
      if (drag.current) cancelAnimationFrame(drag.current.raf);
    };
  }, []);
  const all = st.layout.value.panels;
  const panels = all.filter((p) => !docked(p));
  const mode = st.layout.value.height;
  const size = st.layout.value.size;
  const gap = size?.gap ?? GAP_PX;
  const editing = st.editing.value;
  const narrow = width < 640;
  const ordered = narrow ? [...panels].sort((a, b) => a.y - b.y || a.x - b.x) : panels;
  const used = gridRows(panels);
  // 「画面に合わせる」は、大きさを変えた・運んだあとも段の高さを変えない（離すたびに全体が伸び縮みしないように）。
  // 最初に運んだときの段の数で合わせ続け、パネルを足す・消すときと編集を終えたときに合わせ直す
  const fit = useRef<{ rows: number; count: number } | null>(null);
  if (!editing || (fit.current && fit.current.count !== panels.length)) fit.current = null;
  const px = frozen ?? (narrow ? ROW_PX : rowPx(mode, room, fit.current?.rows ?? used, size));
  // 編集中は下に空きの段を見せ、そこへ運べるように（運ぶと格子が伸びる）
  const rows = Math.max(1, used + (editing && !narrow ? (mode === "fit" ? 2 : 4) : 0));
  const apply = () => {
    const d = drag.current;
    if (!d) return;
    const sc = scroller.current;
    // 刻みに合わせた、動いた列・段の数
    const dx = snap((d.at.x - d.x0 + (sc?.scrollLeft ?? 0) - d.s0.left) / d.col);
    const dy = snap((d.at.y - d.y0 + (sc?.scrollTop ?? 0) - d.s0.top) / d.row);
    const { x, y, w, h } = d.box;
    if (d.mode === "move") {
      st.place(d.id, { x: Math.min(COLS - w, Math.max(0, x + dx)), y: Math.max(0, y + dy), w, h }, d.from);
      return;
    }
    const edges: Edges = {};
    if (d.mode.includes("w")) edges.left = x + dx;
    if (d.mode.includes("e")) edges.right = x + w + dx;
    if (d.mode.includes("n")) edges.top = y + dy;
    if (d.mode.includes("s")) edges.bottom = y + h + dy;
    st.resize(d.id, edges, d.from);
  };
  // 端に寄せている間はスクロールし続ける（寄せるほど速く）
  const edge = () => {
    const d = drag.current;
    const sc = scroller.current;
    if (!d || !sc) return;
    const r = sc.getBoundingClientRect();
    const pull = (at: number, lo: number, hi: number) => {
      const past = at - (hi - EDGE_PX);
      const before = lo + EDGE_PX - at;
      return past > 0 ? Math.ceil(Math.min(1, past / EDGE_PX) * EDGE_STEP) : before > 0 ? -Math.ceil(Math.min(1, before / EDGE_PX) * EDGE_STEP) : 0;
    };
    const was = [sc.scrollLeft, sc.scrollTop];
    // 横は、画面全体の横幅を決めて画面からはみ出すとき（動かしている向きだけ）
    if (sc.scrollWidth > sc.clientWidth && d.mode !== "n" && d.mode !== "s") sc.scrollLeft += pull(d.at.x, r.left, r.right);
    if (d.mode !== "w" && d.mode !== "e") sc.scrollTop += pull(d.at.y, r.top, r.bottom);
    if (sc.scrollLeft !== was[0] || sc.scrollTop !== was[1]) apply();
    d.raf = requestAnimationFrame(edge);
  };
  const grab: Grab = (e, p, how) => {
    // メニューなど、ポータルの中からの pointerdown も React の上の要素へ届く: 見えている枠の中で押したときだけ
    if (e.button !== 0 || narrow || !(e.currentTarget as HTMLElement).contains(e.target as Node)) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = {
      id: p.id, mode: how, x0: e.clientX, y0: e.clientY, s0: { left: scroller.current?.scrollLeft ?? 0, top: scroller.current?.scrollTop ?? 0 },
      col: (width + gap) / COLS, row: px + gap, box: { x: p.x, y: p.y, w: p.w, h: p.h }, from: all, at: { x: e.clientX, y: e.clientY }, raf: 0,
    };
    drag.current.raf = requestAnimationFrame(edge);
    follow(e);
    fit.current ??= { rows: used, count: panels.length };
    setFrozen(px);
    if (how !== "move") setSizing(p.id);
    st.beginMove();
  };
  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.at = { x: e.clientX, y: e.clientY };
    apply();
  };
  const drop = () => {
    const d = drag.current;
    if (!d) return;
    cancelAnimationFrame(d.raf);
    drag.current = null;
    setFrozen(null);
    setSizing("");
    const l = st.layout.peek();
    st.layout.value = { ...l, panels: compact(l.panels) };
    st.endMove();
  };
  const follow = usePointerDrag({ move, up: drop, cancel: drop });
  return (
    <div ref={box} className={cn("dashGrid relative mx-auto min-h-0", narrow && "flex flex-col")} data-row-px={px}
      style={{ width: size?.width, gap: narrow ? gap : undefined, height: narrow ? undefined : rows * (px + gap) - gap }}>
      {editing && !narrow ? (
        <div aria-hidden className="pointer-events-none absolute inset-0 rounded-md"
          style={{ backgroundImage: `linear-gradient(to right, color-mix(in oklab, var(--border) 70%, transparent) 1px, transparent 1px)`, backgroundSize: `${(width + gap) / COLS}px ${px + gap}px` }} />
      ) : null}
      {ordered.map((p) => <PanelBox key={p.id} p={p} geo={{ px, gap, narrow }} sizing={sizing === p.id} dark={dark} onGrab={grab} />)}
    </div>
  );
}

// ---- 上の欄 ----------------------------------------------------------------------------------------

function Toolbar({ full, toggleFull }: { full: boolean; toggleFull: () => void }) {
  const it = st.item.value!;
  const head = st.viewing.value ?? it; // 前の版を見ている間は、その版の題と説明
  const editing = st.editing.value;
  const ro = st.readOnly.value;
  const writing = st.writing.value;
  // 確認用と公開中の切り替えを出すときは、狭い画面では更新の時刻と作成者を隠して、題の幅を残す
  const both = !editing && Boolean(it.draftOf || it.draft);
  const satCatalog = tables.value.some((t) => t.kind === "TBL_SATELLITE");
  const imgCatalog = tables.value.some((t) => t.kind === "TBL_IMAGE_CATALOG");
  return (
    <div className={cn("dashBar flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b px-4 py-2", st.locked.value && "[&>button:not(#dashSave)]:opacity-50")}>
      {full ? null : <Button variant="ghost" size="sm" onClick={() => void st.close()} aria-label="一覧に戻る"><ArrowLeftIcon />一覧</Button>}
      <BackButton />
      <div className="min-w-48 flex-1">
        <div className={cn("flex items-center gap-x-2", !both && "flex-wrap")}>
          <h2 id="dashTitle" className="min-w-0 max-w-full overflow-hidden text-base font-semibold text-ellipsis whitespace-nowrap">{head.title}{st.dirty.value ? " *" : ""}</h2>
          <BoardLevel />
          <BoardLimit />
          <DraftSwitch />
          <EditingBadge />
        </div>
        {head.description ? <div className="overflow-hidden text-xs text-ellipsis whitespace-nowrap text-muted-foreground">{head.description}</div> : null}
      </div>
      {editing ? (
        <>
          <Button variant="ghost" size="icon" aria-label="元に戻す" title="元に戻す（Ctrl+Z）" disabled={!st.undoState.value.undo} onClick={() => st.undo()}><Undo2Icon /></Button>
          <Button variant="ghost" size="icon" aria-label="やり直し" title="やり直し（Ctrl+Y）" disabled={!st.undoState.value.redo} onClick={() => st.redo()}><Redo2Icon /></Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button id="dashAddPanel" variant="outline" size="sm"><PlusIcon />パネルを追加</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {mikage.propose ? (
                <DropdownMenuItem id="dashPropose" onSelect={() => { proposeOpen.value = true; }} title="表示したい内容を言葉で入力（MIKAGE の生成 AI が部品を 1 つ選択し、内容を仮入力）">
                  <LightbulbIcon />どう見せたい？…
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuItem id="dashWords" disabled={!mikage.words} onSelect={() => { wordsOpen.value = true; }}
                title={mikage.words ? "作成するパネルを言葉で入力（MIKAGE の生成 AI が問いを作成）" : "MIKAGE の生成 AI（ミカゲと話す）の設定なし"}>
                <MessageSquareTextIcon />言葉で作る…
              </DropdownMenuItem>
              {ss.available.value ? (
                <DropdownMenuItem id="addShared" onSelect={() => { ss.pickOpen.value = true; }} title="「撮像率」など、全ダッシュボードで共通の定義の値を表示するパネル（元のデータも同時に追加）">
                  <SigmaIcon />共通の指標…
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              {PANEL_KINDS.filter(([k]) => !OBS_KINDS.has(k) && !MIKAGE_VIEWS.has(k) && !HIDDEN_KINDS.has(k)).map(([k, label]) => <DropdownMenuItem key={k} onSelect={() => { st.editorPanel.value = st.blankPanel(k); }}>{label}</DropdownMenuItem>)}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">MIKAGE</DropdownMenuLabel>
              {MIKAGE_PARTS.map(([k, label, hint]) => (
                <DropdownMenuItem key={k} className="mikagePart" title={hint} disabled={!st.layout.value.data.length} onSelect={() => { st.editorPanel.value = st.blankTree(k); }}>
                  {{ taxonomy: <ListTreeIcon />, satellite: <SatelliteIcon />, area: <MapPinnedIcon />, team: <UsersIcon />, event: <SirenIcon />, org: <NetworkIcon /> }[k]}{label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuItem id="addCalendar" className="mikagePart"
                title="イベント・撮像依頼・撮像予定・衛星の障害などの予定を重ねたカレンダー（月・週・日。表ごとにデータを追加）"
                onSelect={() => { calendarAddOpen.value = true; }}>
                <CalendarDaysIcon />予定のカレンダー
              </DropdownMenuItem>
              <TimelineMenu />
              <FunnelItem />
              <MasterCardMenu />
              <SkyMenu />
              <DropdownMenuItem id="addOverlays" className="mikagePart"
                title="画像の評価・不可範囲・建物・ジオフェンス・参考情報・イベントの範囲・撮像依頼と ArcGIS Web マップのレイヤーを MIKAGE・Web マップと同じ色で重ねた地図"
                onSelect={() => { overlayAddOpen.value = true; }}>
                <LayersIcon />MIKAGE の重ねるレイヤー
              </DropdownMenuItem>
              <DropdownMenuItem id="addSatPositions" className="mikagePart" disabled={!satCatalog}
                title={satCatalog ? "衛星カタログの衛星の現在位置と前後 15 分の軌跡（1 秒ごとに更新。種別で色分けし、障害・古い TLE は別の色で表示）" : "設定ファイルに衛星カタログ（satelliteCatalogs）なし"}
                onSelect={() => st.addSatellitePositions()}>
                <OrbitIcon />衛星の位置
              </DropdownMenuItem>
              <DropdownMenuItem id="addSatStatus" className="mikagePart" disabled={!satCatalog}
                title={satCatalog ? "衛星ごとの稼働・制限あり・撮像停止、障害の理由・影響・復旧見込み、障害予定、直近の画像の数（衛星カタログ・障害情報・画像カタログ）" : "設定ファイルに衛星カタログ（satelliteCatalogs）なし"}
                onSelect={() => void addSatelliteStatus()}>
                <ActivityIcon />衛星の状況
              </DropdownMenuItem>
              {mikage.on ? (
                <DropdownMenuItem id="addImageCards" className="mikagePart" disabled={!imgCatalog}
                  title={imgCatalog ? "新着画像と同じカード（サムネイル・評価・判読済み・観測記録の数・MIKAGE で開く）でデータの画像を一覧表示" : "設定ファイルに画像カタログ（imageCatalogs）なし"}
                  onSelect={() => addImageCards()}>
                  <ImagesIcon />画像のカード
                </DropdownMenuItem>
              ) : null}
              {mikage.on ? (
                <DropdownMenuItem id="addQuicklook" className="mikagePart" disabled={!imgCatalog}
                  title={imgCatalog ? "画像カタログのサムネイルを画像の範囲（4 隅）に重ねた地図（新着画像・画像のカードと同じ読み込み方法。新しい 300 枚まで）" : "設定ファイルに画像カタログ（imageCatalogs）なし"}
                  onSelect={() => void addQuicklook()}>
                  <MapIcon />画像のクイックルック
                </DropdownMenuItem>
              ) : null}
              {offeredViews(mikage.on && mikage.views).map((g) => (
                <Fragment key={g.group}>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">MIKAGE の表示: {g.label}</DropdownMenuLabel>
                  {g.parts.map((x) => (
                    <DropdownMenuItem key={x.id} id={`addView-${x.id}`} className="mikageView" title={x.hint} onSelect={() => addView(x.id)}>
                      {viewIcon(x.id)}{x.label}
                    </DropdownMenuItem>
                  ))}
                </Fragment>
              ))}
              {mikage.on && mikage.inputs ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-xs text-muted-foreground">MIKAGE の入力（手元用。書き込むのは MIKAGE）</DropdownMenuLabel>
                  {INPUT_PARTS.map((x) => (
                    <DropdownMenuItem key={x.id} id={`addInput-${x.id}`} className="mikageInput" title={x.hint} onSelect={() => addInput(x.id)}>
                      {INPUT_ICONS[x.id] ?? <PenLineIcon />}{x.label}
                    </DropdownMenuItem>
                  ))}
                </>
              ) : null}
              <DropdownMenuSeparator />
              {OBS_PARTS.map(([k, label, hint]) => (
                <DropdownMenuItem key={k} className="mikagePart" title={hint} disabled={!st.layout.value.data.length}
                  onSelect={() => { st.editorPanel.value = k === "map" ? st.blankObsMap() : st.blankObs(k); }}>
                  {{ presence: <CalendarRangeIcon />, card: <IdCardIcon />, map: <MapPinIcon />, obsTrend: <TrendingUpIcon />, obsUnusual: <RadarIcon />, obsChange: <GitCompareArrowsIcon />, obsParts: <CogIcon /> }[k]}{label}
                </DropdownMenuItem>
              ))}
              {secretShown.value ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem id="addRoulette" title="候補（手入力・データの列）から 1 つを抽選" onSelect={() => { st.editorPanel.value = blankRoulette(); }}>
                    <FerrisWheelIcon />ルーレット（隠し部品）
                  </DropdownMenuItem>
                  <DropdownMenuItem id="addAmida" title="参加者（手入力・データの列）と結果を線で結び、たどって抽選" onSelect={() => { st.editorPanel.value = blankAmida(); }}>
                    <FenceIcon />あみだくじ（隠し部品）
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button id="dashSuggest" variant="outline" size="sm" disabled={!st.layout.value.data.length} onClick={() => { st.suggestOpen.value = true; }}
            title={st.layout.value.data.length ? "データの列から作成可能なパネルを提案（SQL は不要）" : "データ（「データ…」で追加）から提案"}><SparklesIcon />データから提案</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button id="dashArrange" variant="outline" size="sm"><AlignHorizontalSpaceAroundIcon />整える</Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {ARRANGES.map(([k, label]) => <DropdownMenuItem key={k} onSelect={() => st.arrangeNow(k)}>{label}</DropdownMenuItem>)}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button id="dashLook" variant="outline" size="sm" aria-pressed={st.lookOpen.value} className={cn(st.lookOpen.value && "bg-accent")}
            onClick={() => { if (st.lookOpen.peek()) st.lookOpen.value = false; else st.openLook(); }} title="パネルと画面全体の大きさ・文字・色"><PaletteIcon />大きさと見た目</Button>
          <Button id="dashData" variant="outline" size="sm" onClick={() => { st.dataOpen.value = true; }} title="連動の元になるデータ（記録 1 件が 1 行の問い）と結合する列"><DatabaseIcon />データ…</Button>
          <Button variant="outline" size="sm" onClick={() => { st.settingsOpen.value = true; }}><SettingsIcon />設定…</Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button id="dashMore" variant="outline" size="icon" aria-label="ダッシュボードの操作"><EllipsisIcon /></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem id="dashMetrics" onSelect={() => { metricsOpen.value = true; }}>指標…（計算した値に名前を付ける）</DropdownMenuItem>
              <DropdownMenuItem id="dashAlerts" onSelect={() => { alertsOpen.value = true; }}>通知…（しきい値）</DropdownMenuItem>
              {it.id && it.mine && !it.draftOf ? (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => void st.removeNow()}>削除…</DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="outline" size="sm" onClick={() => void st.cancelEdit()}>取消</Button>
          <Button id="dashSave" size="sm" disabled={Boolean(writing)} onClick={() => void st.saveNow()}>
            {writing === "save" ? <><Spinner />保存中…</> : writing === "delete" ? <><Spinner />削除中…</> : "保存"}
          </Button>
        </>
      ) : (
        <>
          {st.lastRun.value ? <span className={cn("shrink-0 text-xs whitespace-nowrap text-muted-foreground", both && "max-[1359px]:hidden")}>{when(st.lastRun.value)} 更新</span> : null}
          <label className="inline-flex shrink-0 items-center gap-1.5 text-xs whitespace-nowrap text-muted-foreground" title="この画面の表示中のみ有効（保存すると、開いたときの既定値に設定）">
            自動更新
            <NativeSelect size="sm" value={String(st.layout.value.refresh)} aria-label="自動更新"
              onChange={(e) => { st.layout.value = { ...st.layout.value, refresh: Number(e.target.value) }; }}>
              {REFRESH_MINUTES.map((m) => <NativeSelectOption key={m} value={String(m)}>{m ? `${m} 分ごと` : "なし"}</NativeSelectOption>)}
            </NativeSelect>
          </label>
          <Button variant="outline" size="sm" onClick={() => st.runAll()} title={st.lastRun.value ? `${when(st.lastRun.value)} 更新` : undefined}><RefreshCwIcon />更新</Button>
          {it.id ? <ShareButtons /> : null}
          <ExportMenu />
          {!ro && it.id ? <Button id="dashCopy" variant="outline" size="sm" disabled={Boolean(writing)} onClick={() => void st.duplicate()} title="自分のダッシュボードとして保存">{writing === "copy" ? <><Spinner />複製中…</> : <><CopyIcon />複製</>}</Button> : null}
          {st.canEdit.value ? <Button id="dashEdit" variant="outline" size="sm" disabled={Boolean(writing)} onClick={() => void st.startEdit()} title={it.id && viaDraft(it) ? "保存は確認用に。承認されると公開" : undefined}><PencilIcon />編集</Button> : null}
          {!ro && !it.mine && it.id ? <span className={cn("shrink-0 text-xs whitespace-nowrap text-muted-foreground", both && "max-[1359px]:hidden")} title={canSave(it) ? "「編集可能」で共有されたダッシュボード（共有の相手の変更と削除は作成者のみ）" : "作成者と「編集可能」の相手以外は変更不可。「複製」で自分のダッシュボードとして保存"}>{it.owner} 作成</span> : null}
        </>
      )}
      <TalkButtons />
      {it.id || editing ? <BookmarksMenu /> : null}
      {it.id && !editing ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label="このダッシュボードの個人設定"><StarIcon className={cn(prefs.value.fav.includes(homeId(it)) && "fill-amber-400 text-amber-500")} /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => toggleFav(homeId(it))}>{prefs.value.fav.includes(homeId(it)) ? "お気に入りから解除" : "お気に入りに追加"}</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => toggleHome(homeId(it))}>{prefs.value.home === homeId(it) ? "開いたときの表示から解除" : "ダッシュボードの画面を開いたときに、これを表示"}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      <Button variant="ghost" size="icon" onClick={toggleFull} aria-label={full ? "全画面を終了" : "全画面"} title={full ? "全画面を終了（Esc）" : "全画面"}>{full ? <ShrinkIcon /> : <ExpandIcon />}</Button>
    </div>
  );
}

// ---- データと選択 ------------------------------------------------------------------------------------

function LinkBar() {
  const data = st.layout.value.data;
  const dr = st.dataResults.value;
  const sels = st.selections.value;
  const panels = st.layout.value.panels;
  const bad = data.filter((d) => dr[d.name] && dr[d.name].state !== "done" && dr[d.name].state !== "running");
  const busy = data.filter((d) => dr[d.name]?.state === "running");
  const recent = st.recentOnly.value;
  // 見えている範囲で絞っている地図（地図が何枚もあれば題も）
  const aoi = st.aoi.value;
  const aoiMap = aoi ? panels.find((p) => p.id === aoi.panel) : undefined;
  // データがあるダッシュボードでは、選んでいないときも 1 行を取っておく（選んだときに下のパネルが下がって、押した行がマウスの下から逃げないように）
  const moved = clockMode.value !== "live" && clockUsed.value && !st.layout.value.clockBar;
  if (!data.length && !sels.length && !aoi && !bad.length && !busy.length && !recent.length && !moved) return null;
  const idle = !sels.length && !aoi && !bad.length && !busy.length && !moved;
  return (
    <div className="dashLink flex h-8 shrink-0 items-center gap-x-2 overflow-x-auto overflow-y-hidden border-b px-4 text-xs whitespace-nowrap *:shrink-0">
      {idle ? <span className="text-muted-foreground">選択なし（表の行・グラフ・地図の点を押すと、他のパネルを絞り込み）</span> : null}
      {busy.length ? <span className="inline-flex items-center gap-1 text-muted-foreground"><Spinner className="size-3" />データを読み込み中（{busy.map((d) => d.name).join("・")}）</span> : null}
      {bad.map((d) => (
        <span key={d.name} className="inline-flex items-center gap-1 text-destructive">
          データ「{d.name}」: {dr[d.name].error}
          {dr[d.name].state === "many" ? <Button variant="outline" size="xs" onClick={() => st.loadData([d.name], true)}>このまま読み込み</Button> : null}
        </span>
      ))}
      {sels.length || aoi ? (
        <>
          <span className="font-semibold text-muted-foreground">選択中</span>
          {aoi ? (
            <Badge variant="secondary" className="aoiChip gap-1 pr-0.5" title={`「${aoiMap?.title || KIND_LABEL.map}」の表示範囲の記録のみに絞り込み（地図の移動に連動）`}>
              <ScanIcon className="size-3" />
              <span className="max-w-[28rem] overflow-hidden text-ellipsis whitespace-nowrap">地図の範囲{panels.filter((p) => p.kind === "map").length > 1 ? `: ${aoiMap?.title || KIND_LABEL.map}` : ""}</span>
              <Button variant="ghost" size="icon-xs" className="size-4" aria-label="地図の範囲の絞り込みを解除" onClick={() => st.setAoi(null)}><XIcon className="size-3" /></Button>
            </Badge>
          ) : null}
          {sels.map((x) => {
            const p = st.panelById(x.panel, panels);
            const host = p?.host ? panels.find((q) => q.id === p.host) : undefined;
            const name = host ? `${host.title || KIND_LABEL.map} ▸ ${p!.title || "レイヤー"}` : p?.title || KIND_LABEL[p?.kind ?? "table"];
            return (
              <Badge key={x.panel} variant="secondary" className="selChip gap-1 pr-0.5" title={`${name}（データ「${x.data}」）`}>
                <span className="max-w-[28rem] overflow-hidden text-ellipsis whitespace-nowrap">{x.label}</span>
                <Button variant="ghost" size="icon-xs" className="size-4" aria-label={`選択「${x.label}」を解除`} onClick={() => st.clearSelection(x.panel)}><XIcon className="size-3" /></Button>
              </Badge>
            );
          })}
          <Button variant="ghost" size="xs" onClick={() => st.clearSelection()} title="Esc でも解除">すべて解除</Button>
        </>
      ) : null}
      {moved ? <><span className="font-semibold text-muted-foreground">ページの時刻</span><ClockChip /></> : null}
      {recent.length ? <span className="flex-1" /> : null}
      {recent.map((x) => <RecentOnly key={x.panel ?? x.name} name={x.name} label={x.label} onWhole={() => (x.panel ? st.readWholePanel(x.panel) : st.readWhole(x.name))} />)}
    </div>
  );
}

function Board() {
  const root = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void root.current?.requestFullscreen?.();
  };
  // Esc で選択をすべて解除（窓・メニューが開いていないとき。全画面の Esc はブラウザが先に使う）
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector("[role=dialog],[role=menu],[role=listbox]")) return;
      if (st.maximized.peek()) {
        st.maximized.value = null;
        return;
      }
      window.dispatchEvent(new Event("dash:clear-tools"));
      st.clearSelection();
    };
    // 窓・メニュー・説明が Esc で閉じる前に見る（閉じた後に選択まで外さないように）
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, []);
  // 隠し部品: 編集中に ↑↑↓↓←→←→BA で「パネルを追加」にルーレットとあみだくじを出す（ページを開いている間だけ。dash/roulette.ts）
  useEffect(() => {
    let typed: string[] = [];
    const on = (e: KeyboardEvent) => {
      if (!st.editing.peek() || secretShown.peek() || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest("input,textarea,select,[contenteditable=true]") || document.querySelector("[role=dialog],[role=menu]")) return;
      const s = secretStep(typed, e.code);
      typed = s.typed;
      if (!s.open) return;
      secretShown.value = true;
      status("隠し部品「ルーレット」「あみだくじ」を「パネルを追加」に表示（この画面を開いている間のみ）");
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  // 編集中の Ctrl+Z（元に戻す）・Ctrl+Y / Ctrl+Shift+Z（やり直す）。入力欄・窓の中では入力欄のもの
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (!st.editing.peek() || !(e.ctrlKey || e.metaKey) || e.altKey) return;
      const t = e.target as HTMLElement | null;
      // 右の欄（大きさと見た目）の入力では、数を打ち直すより変更を戻す
      if ((t?.closest("input,textarea,select,[contenteditable=true]") && !t.closest(".lookPane")) || document.querySelector("[role=dialog],[role=menu]")) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) st.undo();
      else if (k === "y" || (k === "z" && e.shiftKey)) st.redo();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  // 「画面に合わせる」の基準: パネルを並べる欄の見えている高さ（上下の余白を除く）。
  // 画面に出る前に測る（あとから測ると、開いた直後に決まりの段の高さで出たパネルが跳ねる）
  const scroller = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => {
      const cs = getComputedStyle(el);
      setRoom(el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // 明るさ・画面の色（ページ全体の色の変数を切り替える）。ほかの画面（SQL・地図 …）に移っている間は元の色に
  const here = currentView.value === "dashboard";
  const theme = st.layout.value.theme ?? "";
  const look = st.layout.value.look;
  const dark = isDark(theme);
  const shown = useMemo(() => boardShown(look, dark), [look, dark]);
  const forced = here && (theme !== "" || Boolean(look?.page));
  const tokens = here ? shown.tokens : null;
  useLayoutEffect(() => {
    const el = document.documentElement;
    el.classList.toggle("dark", forced && shown.dark);
    el.classList.toggle("light", forced && !shown.dark);
    return () => el.classList.remove("dark", "light");
  }, [forced, shown.dark]);
  useLayoutEffect(() => {
    const el = document.documentElement;
    const names = Object.keys(tokens ?? {});
    for (const k of names) el.style.setProperty(k, tokens![k]);
    return () => { for (const k of names) el.style.removeProperty(k); };
  }, [tokens]);
  const panels = st.layout.value.panels;
  // 保存・削除の答えを待つ間は、この画面を押せなくする（少し待っても終わらなければパネルを薄く）
  const locked = st.locked.value;
  return (
    <div ref={root} className="dashBoard flex min-h-0 flex-1 flex-col bg-background" inert={locked} aria-busy={locked}>
      {st.maximized.value ? <div role="presentation" className="fixed inset-0 z-30 bg-background/80 backdrop-blur-[1px]" onClick={() => { st.maximized.value = null; }} /> : null}
      {full ? <LevelBand level={boardLevel.value} className="relative z-40" /> : null}
      <Toolbar full={full} toggleFull={toggleFull} />
      <VersionBar />
      <TogetherBar />
      <ReviewBar />
      <NewerBar />
      <AlertBanner />
      <PeriodBar />
      <TimeBar />
      <ClockBar />
      <Params />
      <Docked where="top" />
      <LinkBar />
      <SharedNotice />
      {st.problems.value.length ? <Notice tone="warn" className="mx-4 mt-2">{st.problems.value.join("\n")}</Notice> : null}
      <div className={cn("flex min-h-0 flex-1", locked && "opacity-60 transition-opacity delay-300")}>
        <Docked where="side" />
        <div ref={scroller} className="dashScroll min-h-0 min-w-0 flex-1 overflow-auto bg-board p-4">
          {panels.some((p) => !docked(p)) ? <Grid key={shown.dark ? "dark" : "light"} scroller={scroller} room={room} dark={dark} /> : (
            <Note className="py-10 text-center">
              {st.editing.value ? "「パネルを追加」か、SQL の結果の「ダッシュボードに追加」でパネルを作成" : "パネルなし"}
            </Note>
          )}
        </div>
        {st.editing.value && st.lookOpen.value ? <LookPane /> : shownPane.value === "review" ? <ReviewPane /> : <TalkPane />}
      </div>
    </div>
  );
}

export function DashView() {
  const it = st.item.value;
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {st.practice.value ? (
          <div role="status" className="practiceBand flex shrink-0 items-center gap-3 border-b border-amber-400 bg-amber-100 px-4 py-1.5 text-sm text-amber-950 dark:bg-amber-950/60 dark:text-amber-100">
            <b>練習中</b><span>練習用のデータで作成中。保存しても MIKAGE の表には書き込みなし</span>
          </div>
        ) : null}
        {ss.pageOpen.value ? <SharedPage /> : st.opening.value && !it ? <div className="m-auto"><Spinner /></div> : it ? <Board /> : impactOpen.value ? <ImpactView /> : <List />}
      </div>
      {guiding.value ? <GuidePane /> : null}
      <PanelEditor />
      <CalendarAddDialog />
      <OverlayAddDialog />
      <SettingsDialog />
      <ShareDialog />
      <ReviewDialog />
      <DataDialog />
      <DataViewDialog />
      <SplashDialog />
      <TemplatesDialog />
      <SuggestDialog />
      <BookmarksDialog />
      <FactorsDialog />
      <RecordsDialog />
      <WordsDialog />
      <ProposeDialog />
      <ReportDialog />
      <CoursesDialog />
      <MetricsDialog />
      <AlertsDialog />
      <SharedPickDialog />
      <MergeDialog body={(p, a) => <KindBody p={p} a={a} r={{ state: "done", answer: a }} />} />
    </div>
  );
}
