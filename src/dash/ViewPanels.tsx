// 表示のパネル: 部品の共通の作り（MIKAGE に聞く部品は MIKAGE から開いたときだけ・部品が使えない理由・対象の選び方）と、
// 部品の本体の一覧（BODIES: 1 行 1 部品。本体は views/<名前>.tsx）・見え方の編集欄（FIELDS）・アイコン（VIEW_ICONS）。
// 決まりは views.ts の頭に。見るだけ（書くのは入力の部品）。
import { useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { EyeIcon } from "lucide-react";
import { ActivityIcon, BellIcon, LinkIcon, UsersRoundIcon } from "lucide-react"; // MIKAGE とのつながり
import { CalendarClockIcon, CalendarX2Icon, CloudSunIcon, CompassIcon, GaugeIcon, OrbitIcon, SatelliteDishIcon, SatelliteIcon } from "lucide-react"; // 撮像計画
import { ImageIcon } from "lucide-react"; // 画像と地図
import { MessagesSquareIcon } from "lucide-react"; // 見せ方
import { MapPinnedIcon, NetworkIcon } from "lucide-react"; // 見せ方（地図の分析・ネットワーク図）
import { FileJsonIcon, GalleryHorizontalIcon } from "lucide-react"; // 観測記録と基礎情報
import { Note, Notice } from "@/components/app";
import { NativeSelect, NativeSelectOptGroup, NativeSelectOption } from "@/components/ui/native-select";
import { Spinner } from "@/components/ui/spinner";
import { limit, sentCap } from "../core/limit";
import { returned } from "../core/link";
import { MIKAGE_GONE, mikage } from "../core/mikage";
import type { Panel } from "./model";
import * as st from "./state";
import type { TargetRow } from "./inputs";
import { useTargets } from "./InputPanels";
import { panelOver } from "./used";
import { later } from "../ui/later";
import {
  VIEW_GROUPS, VIEW_PARTS, type ViewPart, type ViewPartState, type ViewQuery, loadViewState, viewBlob, viewCall, viewPart, viewState, viewStateError,
} from "./views";
import { Building2Icon, ScanSearchIcon, ShipIcon } from "lucide-react"; // 画像と地図（AI の結果・動き・建物）
import { ClockIcon } from "lucide-react"; // 見せ方（時計）
import { ChartNoAxesColumnIncreasingIcon } from "lucide-react"; // 見せ方（増減の要因）

/** 部品の本体に渡すもの。 */
export interface ViewProps {
  p: Panel;
  r?: st.PanelResult;
  part: ViewPart;
  /** MIKAGE の窓口での部品の様子（GET mikage/view/state の値。ページだけの部品は null）。 */
  state: ViewPartState | null;
  /** 対象（ほかのパネルで選んだ行。対象のない部品は []）。 */
  targets: TargetRow[];
  /** 一覧を自分で出す部品（target.scope）の、選択で絞ったこのパネルのデータの ID（選んでいなければ null）。 */
  scope: Set<string> | null;
  /** 対象の ID の列。 */
  column: string;
  /** 見え方（p.view.opts。なしは {}）。 */
  opts: Record<string, unknown>;
  /** 大画面（ダッシュボードの使い方）。 */
  wall: boolean;
  /** 部品の窓口への頼み（body なしは GET）。 */
  call: <T>(path: string, body?: unknown, query?: ViewQuery) => Promise<T>;
  /** 部品の窓口の絵（ブラウザに残らない）。 */
  blob: (path: string, query?: ViewQuery) => Promise<Blob>;
}

/** 見え方の編集欄に渡すもの（「編集…」の中）。 */
export interface ViewFieldsProps {
  p: Panel;
  part: ViewPart;
  opts: Record<string, unknown>;
  setOpts: (opts: Record<string, unknown>) => void;
  /** このパネルのデータの列。 */
  columns: string[];
}

/** 部品の本体（1 行 1 部品。自分の見出しの下に。はじめて出すときに読む）。 */
const BODIES: Record<string, ComponentType<ViewProps>> = {
  // MIKAGE とのつながり（連動・分担・通知・接続）
  follow: later(() => import("./views/Follow").then((m) => m.FollowView)),
  connections: later(() => import("./views/Connections").then((m) => m.ConnectionsView)),
  assignments: later(() => import("./views/Assignments").then((m) => m.AssignmentsView)),
  notices: later(() => import("./views/Notices").then((m) => m.NoticesView)),

  // 撮像計画
  plan_access: later(() => import("./views/PlanAccess").then((m) => m.PlanAccess)),
  next_shot: later(() => import("./views/NextShot").then((m) => m.NextShot)),
  delivery_trial: later(() => import("./views/DeliveryTrial").then((m) => m.DeliveryTrial)),
  sat_pass: later(() => import("./views/SatPass").then((m) => m.SatPass)),
  sky: later(() => import("./views/Sky").then((m) => m.Sky)),
  limit_sim: later(() => import("./views/LimitSim").then((m) => m.LimitSimView)),
  hard_requests: later(() => import("./views/HardRequests").then((m) => m.HardRequestsView)),
  cloud_map: later(() => import("./views/CloudMap").then((m) => m.CloudMap)),

  // 画像と地図
  image_view: later(() => import("./views/ImageView").then((m) => m.ImageView)),
  ai_results: later(() => import("./views/AiResults").then((m) => m.AiResultsView)),
  moving: later(() => import("./views/Moving").then((m) => m.MovingView)),
  building_3d: later(() => import("./views/Building3d").then((m) => m.Building3dView)),

  // 観測記録と基礎情報
  obs_flow: later(() => import("./views/ObsFlow").then((m) => m.ObsFlowView)),
  teach_export: later(() => import("./views/TeachExport").then((m) => m.TeachExportView)),

  // 見せ方
  talk: later(() => import("./views/Talk").then((m) => m.Talk)),
  spatial: later(() => import("./views/SpatialView").then((m) => m.SpatialBody)),
  network: later(() => import("./views/NetworkView").then((m) => m.NetworkBody)),
  clock: later(() => import("./views/Clock").then((m) => m.ClockView)),
  factors: later(() => import("./views/Factors").then((m) => m.FactorsView)),
};

/** 部品の見え方の編集欄（あるものだけ。1 行 1 部品）。 */
const FIELDS: Record<string, ComponentType<ViewFieldsProps>> = {
  // MIKAGE とのつながり（連動・分担・通知・接続）
  follow: later(() => import("./views/Follow").then((m) => m.FollowFields)),
  connections: later(() => import("./views/Connections").then((m) => m.ConnectionsFields)),
  assignments: later(() => import("./views/Assignments").then((m) => m.AssignmentsFields)),
  notices: later(() => import("./views/Notices").then((m) => m.NoticesFields)),

  // 撮像計画
  plan_access: later(() => import("./views/PlanAccess").then((m) => m.PlanAccessFields)),
  next_shot: later(() => import("./views/NextShot").then((m) => m.NextShotFields)),
  delivery_trial: later(() => import("./views/DeliveryTrial").then((m) => m.DeliveryTrialFields)),
  sat_pass: later(() => import("./views/SatPass").then((m) => m.SatPassFields)),
  sky: later(() => import("./views/Sky").then((m) => m.SkyFields)),
  cloud_map: later(() => import("./views/CloudMap").then((m) => m.CloudMapFields)),

  // 画像と地図
  image_view: later(() => import("./views/ImageView").then((m) => m.ImageViewFields)),
  ai_results: later(() => import("./views/AiResults").then((m) => m.AiResultsViewFields)),
  moving: later(() => import("./views/Moving").then((m) => m.MovingFields)),
  building_3d: later(() => import("./views/Building3d").then((m) => m.Building3dFields)),

  // 観測記録と基礎情報
  obs_flow: later(() => import("./views/ObsFlow").then((m) => m.ObsFlowFields)),

  // 見せ方
  spatial: later(() => import("./views/SpatialView").then((m) => m.SpatialFields)),
  network: later(() => import("./views/NetworkView").then((m) => m.NetworkFields)),
  clock: later(() => import("./views/Clock").then((m) => m.ClockFields)),
  factors: later(() => import("./views/Factors").then((m) => m.FactorsFields)),
};

/** 「パネルを追加 ▸ MIKAGE の表示」のアイコン（なければ目。1 行 1 部品）。 */
export const VIEW_ICONS: Record<string, ReactNode> = {
  // MIKAGE とのつながり（連動・分担・通知・接続）
  follow: <LinkIcon />,
  connections: <ActivityIcon />,
  assignments: <UsersRoundIcon />,
  notices: <BellIcon />,

  // 撮像計画
  plan_access: <SatelliteIcon />,
  next_shot: <CalendarClockIcon />,
  delivery_trial: <SatelliteDishIcon />,
  sat_pass: <OrbitIcon />,
  sky: <CompassIcon />,
  limit_sim: <GaugeIcon />,
  hard_requests: <CalendarX2Icon />,
  cloud_map: <CloudSunIcon />,

  // 画像と地図
  image_view: <ImageIcon />,
  ai_results: <ScanSearchIcon />,
  moving: <ShipIcon />,
  building_3d: <Building2Icon />,

  // 観測記録と基礎情報
  obs_flow: <GalleryHorizontalIcon />,
  teach_export: <FileJsonIcon />,

  // 見せ方
  talk: <MessagesSquareIcon />,
  spatial: <MapPinnedIcon />,
  network: <NetworkIcon />,
  clock: <ClockIcon />,
  factors: <ChartNoAxesColumnIncreasingIcon />,
};

export const viewIcon = (id: string): ReactNode => VIEW_ICONS[id] ?? <EyeIcon />;

function Center({ children }: { children: ReactNode }) {
  return <div className="m-auto max-w-md px-2 text-center">{children}</div>;
}

export function ViewBody({ p, r }: { p: Panel; r?: st.PanelResult }) {
  const part = viewPart(p.view?.part);
  const asks = Boolean(part?.mikage);
  const on = mikage.on && mikage.views;
  const cap = sentCap(limit.value);
  useEffect(() => { if (asks && on) void loadViewState(); }, [asks, on, cap]);
  if (!part) return <Center><Note>表示の部品が不明（「{p.view?.part ?? ""}」。このツールの更新が必要）</Note></Center>;
  if (!BODIES[part.id]) return <Center><Note>{part.label}: 作成中（このツールの更新が必要）</Note></Center>;
  if (!asks) return <Asking p={p} r={r} part={part} state={null} />;
  if (!on) {
    return (
      <Center>
        <Note>{part.label}: MIKAGE から開いた場合のみ表示可能（MIKAGE への問い合わせが必要）。MIKAGE の「解析・処理 ▸ 統合データ分析（ブラウザ）」から開く</Note>
      </Center>
    );
  }
  const all = viewState.value;
  if (!all) {
    const why = viewStateError.value;
    return <Center>{why ? <Notice tone="bad">{why}</Notice> : <Spinner />}</Center>;
  }
  const s = all.parts[part.id];
  if (!s) return <Center><Note>この MIKAGE に「{part.label}」なし（MIKAGE の更新が必要）</Note></Center>;
  if (!s.ok) return <Center><Notice tone="warn">{part.label}: {s.why || all.problem}</Notice></Center>;
  const over = panelOver(p, r, s);
  if (over) return <Center><Note className="overLimit">{over}</Note></Center>;
  return <Asking key={cap} p={p} r={r} part={part} state={s} />;
}

/** つなぎ直したとき、届かなかった問いを自分で聞き直す部品（作り直すと、選んだ画像・補正・時刻がはじめに戻るため）。 */
const OWN_RETRY = new Set(["image_view", "cloud_map"]);

/** MIKAGE に聞く部品: 届かなかった問いがあれば、つなぎ直したときに部品を作り直して聞き直す（届いていた部品はそのまま）。 */
function Asking(props: { p: Panel; r?: st.PanelResult; part: ViewPart; state: ViewPartState | null }) {
  const back = returned.value;
  const missed = useRef(false);
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (!missed.current) return;
    missed.current = false;
    setRun((n) => n + 1);
  }, [back]);
  return <Ready key={run} {...props} gone={() => { missed.current = !OWN_RETRY.has(props.part.id); }} />;
}

function Ready({ p, r, part, state, gone }: { p: Panel; r?: st.PanelResult; part: ViewPart; state: ViewPartState | null; gone?: () => void }) {
  const t = useTargets(p, r, part.target, p.view?.column ?? "");
  const Body = BODIES[part.id];
  const noting = <T,>(answer: Promise<T>): Promise<T> => {
    answer.catch((e: Error) => { if (e.message === MIKAGE_GONE) gone?.(); });
    return answer;
  };
  // 表示の上限（除ける部品だけがここまで来る。除けない部品に付けると断られる）
  const cap = state?.capped ? sentCap(limit.value) : "";
  const call = <T,>(path: string, body?: unknown, query?: ViewQuery) => noting(viewCall<T>(part.id, path, body, { ...query, cap }));
  const blob = (path: string, query?: ViewQuery) => noting(viewBlob(part.id, path, { ...query, cap }));
  return (
    <div className="viewPart flex h-full min-h-0 flex-col gap-1.5" data-part={part.id}>
      {t.bar}
      <div className="min-h-0 flex-1 overflow-auto">
        {t.wait ? <div className="flex h-full"><Center>{t.wait}</Center></div> : (
          <Body p={p} r={r} part={part} state={state} targets={t.rows} scope={t.scope} column={t.column ?? ""} opts={p.view?.opts ?? {}}
            wall={st.layout.value.use === "wall"} call={call} blob={blob} />
        )}
      </div>
    </div>
  );
}

/** パネルの編集: 部品・対象の列・部品の見え方。 */
export function ViewFields({ p, set, columns }: { p: Panel; set: (patch: Partial<Panel>) => void; columns: string[] }) {
  const part = viewPart(p.view?.part);
  const Fields = part ? FIELDS[part.id] : undefined;
  const spec = p.view ?? { part: "" };
  return (
    <>
      <div className="flex items-center gap-2 py-1 text-sm">
        <span className="w-[5.5rem] shrink-0 text-muted-foreground">部品</span>
        <NativeSelect size="sm" value={spec.part} aria-label="表示の部品" onChange={(e) => set({ view: { part: e.target.value } })}>
          {spec.part && !part ? <NativeSelectOption value={spec.part}>（不明: {spec.part}）</NativeSelectOption> : null}
          {VIEW_GROUPS.map(([g, label]) => {
            const list = VIEW_PARTS.filter((x) => x.group === g);
            return list.length ? (
              <NativeSelectOptGroup key={g} label={label}>
                {list.map((x) => <NativeSelectOption key={x.id} value={x.id}>{x.label}</NativeSelectOption>)}
              </NativeSelectOptGroup>
            ) : null;
          })}
        </NativeSelect>
      </div>
      {part?.target ? (
        <div className="flex items-center gap-2 py-1 text-sm">
          <span className="w-[5.5rem] shrink-0 text-muted-foreground">{part.target.word} ID の列</span>
          <NativeSelect size="sm" value={spec.column ?? ""} aria-label="対象の列"
            onChange={(e) => set({ view: { part: spec.part, ...(e.target.value ? { column: e.target.value } : {}), ...(spec.opts ? { opts: spec.opts } : {}) } })}>
            <NativeSelectOption value="">自動（データの ID の列・{part.target.guesses.join("・")}）</NativeSelectOption>
            {columns.map((c) => <NativeSelectOption key={c} value={c}>{c}</NativeSelectOption>)}
          </NativeSelect>
        </div>
      ) : null}
      {part && Fields ? (
        <Fields p={p} part={part} opts={spec.opts ?? {}} columns={columns}
          setOpts={(opts) => set({ view: { part: spec.part, ...(spec.column ? { column: spec.column } : {}), ...(Object.keys(opts).length ? { opts } : {}) } })} />
      ) : null}
    </>
  );
}
