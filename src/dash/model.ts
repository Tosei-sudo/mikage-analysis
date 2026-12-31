// ダッシュボードの決め方（MIKAGE の表 TBL_DASHBOARD の LAYOUT に JSON で残す。QGIS_SKYWATCH の mikage/core/dashboards.py）。
// パネル = 問い（SQL・SPARQL）＋見せ方（表・グラフ・地図・数値・文字）と、12 列の格子の上の位置（1/4 刻み）。行は残さない（開いた人が読み直す）。
// DOM なし（単体テストが読む）。
import { type LayerSpec, named } from "../map/spec";
import type { NoteChart, NoteEntry } from "../notes/note";
import type { ChartKind } from "../ui/sql/chart-model";
import { parseNote, NOTE_FORMAT, NOTE_VERSION } from "../notes/note";
import { type Cap, capOf } from "../core/limit";
import { parameters, quoteName } from "../sql/text";
import { satelliteCountSql } from "../sql/keys";
import { type DataLink, isDataName } from "./link";
import { type CalcColumn, calcOf } from "./calc";
import { type Bin, type TimeBin, PART_BINS, binLabel, binOrder, binSql, isTimeBin, widthOrder, widthSql } from "../sql/bins";
import { type GoalSpec, goalSpecOf } from "./forecast";
import { type ObsSpec, obsSpecOf } from "./obs";
import { type AlertRule, alertsOf } from "./alerts";
import { type Metric, type SharedRef, metricsOf, sharedRefOf } from "./metrics";
import { type SkyStep, skyStepsOf } from "../icons/sky";
import { type DrillSpec, type ThroughSpec, drillOf, throughOf } from "./drill";
import { type CompareHow, isCompareHow } from "./compare";
import { type SpatialSpec, spatialAgg, spatialOf, spatialSql } from "./spatial";
import { type TimebarSpec, timebarOf } from "./timebar";
import type { WebMapRef } from "./webmap";
import { type MasterCardKind, type MasterCardSpec, MASTER_CARDS } from "./master-cards";
import { type AmidaSpec, amidaOf, amidaSql } from "./amida";
import { type RouletteSpec, rouletteOf, rouletteSql } from "./roulette";
import { type BoardLook, type PanelLook, lookOf } from "./look";
import { type CalCols, type CalendarSpec, calColsOf, calendarOf } from "./calendar";
import { type CrossSpec, crossOf, crossSql, crossTitle } from "./cross";
import { type FacetSpec, FACET_KINDS, facetOf } from "./facet";
import type { DashRole, Member } from "./sharing";
import type { Asked, Draft, Publishing } from "./review";

export const DASH_FORMAT = "mikage-dashboard";
/**
 * 表示の上限（cap）のある構成の format。上限を知らない前の版のページは、新しい version の構成も注意を出すだけで開いてしまうので、
 * 名前を変えて開けないようにする（MIKAGE の core/dashboards.py もこの 2 つを受け取る）。
 */
export const CAPPED_FORMAT = "mikage-dashboard-capped";
export const DASH_VERSION = 1;
/** 格子の列の数。 */
export const COLS = 12;
/**
 * 位置と大きさの刻み（列・段）。横は 12 列を 4 つずつに分けた 48、縦は 1 段の 1/4。
 * 0.25 の倍数なので小数の誤差は出ない。整数だけの（前に保存した）配置は、そのままの大きさになる。
 */
export const STEP = 0.25;
/** 刻みの数（1 列・1 段あたり）。画面には「幅 26 / 48・高さ 14」とこの数で出す。 */
export const STEPS = 1 / STEP;
/** パネルの小ささの限り（列・段）と、高さの上限（段）。 */
export const MIN_W = 1;
export const MIN_H = 0.5;
export const MAX_H = 100;
/** 格子の 1 段の高さ（px。「縦にスクロール」と狭い画面のとき。「大きさと見た目」で変えられる）。 */
export const ROW_PX = 56;
/** パネルの間（px。同上）。 */
export const GAP_PX = 8;
/** 「画面に合わせる」で縮めるときの 1 段の下限（px。これより小さくなるときは縦にスクロール）。 */
export const MIN_ROW_PX = 32;
/** 高さの決め方: fit は画面の高さに合わせて 1 画面に収める、scroll は 1 段の高さを決めたまま縦に伸ばす。 */
export type HeightMode = "fit" | "scroll";
/** 画面全体の大きさ（なしは標準）: 横幅（px。なしは画面いっぱい）・1 段の高さ（px。「縦にスクロール」のとき）・パネルの間（px）。 */
export interface BoardSize { width?: number; row?: number; gap?: number }
/** 決められる範囲（px）。 */
export const SIZE_RANGE: Record<keyof BoardSize, [number, number]> = { width: [640, 8000], row: [24, 200], gap: [0, 32] };
/** 読み込んだ値 → 画面全体の大きさ（標準と同じものは残さない。なければ undefined）。 */
export function boardSizeOf(v: unknown): BoardSize | undefined {
  if (!isObj(v)) return undefined;
  const out: BoardSize = {};
  const std: BoardSize = { row: ROW_PX, gap: GAP_PX };
  for (const k of ["width", "row", "gap"] as const) {
    const n = v[k];
    if (typeof n !== "number" || !Number.isFinite(n)) continue;
    const x = Math.min(SIZE_RANGE[k][1], Math.max(SIZE_RANGE[k][0], Math.round(n)));
    if (x !== std[k]) out[k] = x;
  }
  return Object.keys(out).length ? out : undefined;
}
/** 明るさ（"" はパソコンの設定に合わせる）。 */
export type Theme = "" | "light" | "dark";
export const THEMES: [Theme, string][] = [["", "パソコンの設定に合わせる"], ["light", "明るい"], ["dark", "暗い"]];
export const HEIGHT_MODES: [HeightMode, string][] = [["fit", "画面に合わせる（1 画面に収める）"], ["scroll", "縦にスクロール（縦長）"]];
/** パネルの数の上限。 */
export const MAX_PANELS = 60;
/** 式の長さの上限（文字）。 */
export const MAX_SCRIPT = 20_000;
/** 文字のパネルの長さの上限。 */
export const MAX_BODY = 4000;
/** 説明・開いたときの案内の長さ。 */
export const MAX_NOTE = 2000;
/** 自動更新の間隔（分。0 は止める）。 */
export const REFRESH_MINUTES = [0, 1, 5, 10, 30] as const;
/**
 * 更新の間隔（秒。0 はなし）: パネル・地図のレイヤーを、ページの中で計算し直す（サーバーへは聞かない）。
 * NOW()・SAT_POINT など、時刻で変わる値に（衛星の今の位置は 1 秒）。
 */
export const TICK_SECONDS = [0, 1, 2, 5, 10, 30, 60] as const;
/** データを読み直す間隔（秒。0 はなし。最短 5 秒）: 表の更新日時だけを聞き、変わったときだけ読み直す。 */
export const RELOAD_SECONDS = [0, 5, 10, 30, 60, 300, 600] as const;
/** 間隔の言葉（「1 秒ごと」「5 分ごと」）。 */
export const everyText = (s: number): string => (!s ? "なし" : s < 60 ? `${s} 秒ごと` : `${s / 60} 分ごと`);
const secondsOf = (v: unknown, list: readonly number[]): number => (typeof v === "number" && list.includes(v) && v > 0 ? v : 0);
/** MIKAGE の統合データ分析のポート（設定ファイルの analysisPort の既定。MIKAGE の core/config.py ANALYSIS_PORT と同じ）。 */
export const DEFAULT_PORT = 47632;

export type PanelKind = "number" | "gauge" | "table" | "list" | "details" | "chart" | "map" | "map3d" | "text" | "selector" | "goal" | "presence" | "card" | "satStatus" | "imageCards" | "input" | "roulette" | "amida" | "calendar" | "view"
  | "obsTrend" | "obsUnusual" | "obsChange" | "obsParts" | "masterCard" | "cross";
export const PANEL_KINDS: [PanelKind, string][] = [
  ["number", "数値"], ["gauge", "ゲージ"], ["table", "表"], ["cross", "クロス集計表"], ["list", "リスト"], ["details", "詳細"], ["chart", "グラフ"], ["map", "地図"], ["map3d", "3D マップ"], ["calendar", "カレンダー"], ["text", "文字"], ["selector", "条件"],
  ["goal", "目標・見通し"], ["presence", "動静表（MIKAGE）"], ["card", "個体・分類のカード（MIKAGE）"],
  ["satStatus", "衛星の状況（MIKAGE）"], ["imageCards", "画像のカード（MIKAGE）"], ["input", "入力（MIKAGE）"], ["view", "表示（MIKAGE）"],
  ["roulette", "ルーレット"], ["amida", "あみだくじ"],
  ["obsTrend", "活動の推移（MIKAGE）"], ["obsUnusual", "いつもと違う動き（MIKAGE）"], ["obsChange", "2 時期の変化（MIKAGE）"], ["obsParts", "可動部（MIKAGE）"],
  ["masterCard", "基礎情報のカード（MIKAGE）"],
];
/** 隠し部品（「パネルを追加」に出すのは隠しコマンドのあと。種類の切り替えにも出さない。dash/roulette.ts）。 */
export const HIDDEN_KINDS = new Set<PanelKind>(["roulette", "amida"]);
/** MIKAGE の観測記録の見方のパネル（「パネルを追加 ▸ MIKAGE」から。汎用の一覧には出さない）。 */
export const OBS_KINDS = new Set<PanelKind>(["presence", "card", "obsTrend", "obsUnusual", "obsChange", "obsParts"]);
/** MIKAGE の見せ方の部品（「パネルを追加 ▸ MIKAGE」から。問いは部品が作り、「項目と値を選ぶ」はない。汎用の一覧には出さない）。 */
export const MIKAGE_VIEWS = new Set<PanelKind>(["satStatus", "imageCards", "input", "view", "masterCard"]);
export const KIND_LABEL = Object.fromEntries(PANEL_KINDS) as Record<PanelKind, string>;
/** 地図の種類（位置のある記録・重ねるレイヤー・背景地図を持つ。平面と立体）。 */
export const MAPS = new Set<PanelKind>(["map", "map3d"]);
/** 項目の列ごとに集計する種類（ほかは 1 つの値か、記録の一覧）。 */
const GROUPED = new Set<PanelKind>(["chart", "table"]);
/** 記録の一覧を見せる種類（データから作ると SELECT *。目標・見通しは記録を日時で足す）。 */
export const RECORDS = new Set<PanelKind>(["map", "map3d", "list", "details", "goal", "presence", "card", "calendar", "obsTrend", "obsUnusual", "obsChange", "obsParts"]);

/** 色の決まりの比べ方。 */
export type RuleOp = ">" | ">=" | "<" | "<=" | "=" | "!=";
export const RULE_OPS: RuleOp[] = [">", ">=", "<", "<=", "=", "!="];
/** 色の決まり（値・差が条件に合えば、文字と背景をこの色に。上から順に最初に合ったもの）。 */
export interface ColorRule {
  on: "value" | "diff";
  op: RuleOp;
  value: number;
  color: string;
  background: string;
}
export const MAX_RULES = 8;

/** 数値のパネルのアイコン（ページの中に持っている形だけ）。 */
export const NUMBER_ICONS: [string, string][] = [
  ["", "なし"], ["ship", "船"], ["plane", "航空機"], ["car", "車両"], ["image", "画像"], ["eye", "目"], ["alert", "注意"], ["check", "済み"], ["clock", "時計"], ["pin", "場所"], ["up", "上向き"], ["down", "下向き"],
];

/**
 * 数値のパネル: 1 行目のこの列の値を大きく（列が "" なら件数）。比べる値の列・単位。
 * 上・中・下の文字は {値}・{比べる値}・{差}・{比}・{行数}・{列名} を差し込む（"" は既定の出し方）。
 */
export interface NumberSpec {
  value: string;
  reference: string;
  unit: string;
  top?: string;
  middle?: string;
  bottom?: string;
  /** 値に掛ける数（単位の換算。m → km は 0.001。既定 1）。 */
  factor?: number;
  /** 小数の桁（null・なしは自動）。 */
  digits?: number | null;
  rules?: ColorRule[];
  icon?: string;
}

/** ゲージ: 値を最小〜最大の中で（メーター・横の帯）。 */
export type GaugeStyle = "meter" | "bar";
export const GAUGE_STYLES: [GaugeStyle, string][] = [["meter", "メーター"], ["bar", "横の帯"]];
export interface GaugeSpec {
  /** 値の列（"" は行数）。 */
  value: string;
  min: number;
  max: number;
  /** 最大の列（1 行目の値。"" は max の数）。 */
  maxColumn: string;
  style: GaugeStyle;
  unit: string;
  factor: number;
  digits: number | null;
  /** 色の帯（この値まで → 色。小さい順。なしは主の色）。 */
  bands: { to: number; color: string }[];
}
export const newGauge = (): GaugeSpec => ({ value: "", min: 0, max: 100, maxColumn: "", style: "meter", unit: "", factor: 1, digits: null, bands: [] });

/** リスト: 行ごとに 1 行目（太字）と 2 行目の文字（{列名} を差し込む。"" は先頭の列）。検索の欄。 */
export interface ListSpec {
  line: string;
  sub: string;
  search: boolean;
}
export const newList = (): ListSpec => ({ line: "", sub: "", search: true });

/** 条件のパネル: 一覧から選ぶ・数の範囲・日付の範囲と、MIKAGE の基礎情報で選ぶ（分類のツリー・衛星）。 */
export type SelectorMode = "list" | "number" | "date" | "taxonomy" | "satellite" | "area" | "team" | "event" | "org";
export const SELECTOR_MODES: [SelectorMode, string][] = [
  ["list", "一覧から選択"], ["number", "数の範囲"], ["date", "日付の範囲"], ["taxonomy", "分類のツリー（MIKAGE）"], ["satellite", "衛星（MIKAGE）"],
  ["area", "地域（MIKAGE）"], ["team", "チーム・人（MIKAGE）"], ["event", "イベント（MIKAGE）"], ["org", "組織（MIKAGE）"],
];
/** MIKAGE の基礎情報で選ぶ条件（木で選ぶ。データを絞るだけ）。 */
export const TREE_MODES = new Set<SelectorMode>(["taxonomy", "satellite", "area", "team", "event", "org"]);
/** MIKAGE の木の条件（基礎情報の種類と同じ名前）。 */
export type TreeMode = "taxonomy" | "satellite" | "area" | "team" | "event" | "org";
export const isTreeMode = (m: SelectorMode | undefined) => Boolean(m && TREE_MODES.has(m));
/** 一覧の値で選ぶ条件（値の並びを持つ）。 */
export const isListMode = (m: SelectorMode | undefined) => m === "list" || isTreeMode(m);
/** 「パネルを追加」の MIKAGE の部品（種類・名前・説明）。 */
export const MIKAGE_PARTS: [TreeMode, string, string][] = [
  ["taxonomy", "分類のツリー", "大分類 ▸ 分類 ▸ … ▸ 個体で絞り込み（MIKAGE の分類体系）"],
  ["satellite", "衛星", "光学・SAR・IR ▸ 衛星シリーズ ▸ 衛星で絞り込み（衛星カタログ・衛星名の対応表・障害情報）"],
  ["area", "地域", "国 ▸ 上位の地域 ▸ 地域・カテゴリー・管理番号リストで絞り込み（共有の関心地域・地名）。編集で「位置」を選択すると、個人の関心地域・地図で描いた形でも、位置のあるすべてのデータを絞り込み可能"],
  ["team", "チーム・人", "チーム ▸ 下のチーム ▸ 人で絞り込み（チームの列か、記録者・作成者などの人の列）"],
  ["event", "イベント", "種別 ▸ イベントで選択し、紐付けた項目・期間と範囲で絞り込み"],
  ["org", "組織", "組織 ▸ 下の組織で絞り込み（組織の列か、組織が保有する分類・個体・対象物の記録。選択した組織の下の組織も含む）"],
];
/** 「パネルを追加」の MIKAGE の観測記録の見方（動静表・個体・分類のカード・観測記録の地図）。 */
export type ObsKind = "presence" | "card" | "obsTrend" | "obsUnusual" | "obsChange" | "obsParts";
export const OBS_PARTS: [ObsKind | "map", string, string][] = [
  ["presence", "動静表", "行が個体（分類ごとに表示）、列が日・週・月で、在・消失・不在・不可を MIKAGE の色で表示（ますを押すとその記録を選択）"],
  ["card", "個体・分類のカード", "個体（分類）ごとに諸元・全長・活動・最後の確認（いつ・どこ・どの画像）・確認の数の推移を表示"],
  ["map", "観測記録の地図", "観測記録を MIKAGE と同じ印で表示（大分類の色・向きと長さ・外形、消失・不在は白抜き、不可は「?」）"],
  ["obsTrend", "活動の推移（平常との差）", "活動・分類・地名・格子ごとに、直近の区間と平常（前の 8 区間の平均）を比較し、急増を赤で先頭に表示（推移の小さなグラフ・地図）"],
  ["obsUnusual", "いつもと違う動き", "個体ごとのいつもの場所・確認の間隔から、外れた場所といつもより長い不在を検出（一覧・地図。しきい値による通知も可能）"],
  ["obsChange", "2 時期の変化", "2 つの期間の観測記録を比較し、増えた・消えた・動いた個体を一覧と地図に表示"],
  ["obsParts", "可動部", "記録の時点の平面図（前後の記録と並べて表示）と、可動部ごとの現在の一覧（変化した箇所に ●）・状態の推移と平常との差・変化した記録"],
];
/** 分類のツリーの見せ方: 木（チェックで複数）・段ごとのボタン（観測記録のフォームと同じ。1 つ）。 */
export type TreeLook = "tree" | "levels";
export const TREE_LOOKS: [TreeLook, string][] = [["tree", "木（チェックで複数）"], ["levels", "段ごとのボタン（1 つ。観測記録ドックと同じ）"]];
/** 一覧から選ぶときの見せ方: 選ぶ欄・ボタン・チェック（チェックは複数）。 */
export type SelectorStyle = "dropdown" | "buttons" | "checks";
export const SELECTOR_STYLES: [SelectorStyle, string][] = [["dropdown", "選択欄"], ["buttons", "ボタン"], ["checks", "チェックの一覧"]];
/** 選んだ値（一覧: 値の並び。範囲: 下限・上限の文字。日付は決まった範囲の名前も）。 */
export interface SelValue {
  list?: (string | number | null)[];
  lo?: string;
  hi?: string;
  preset?: string;
}
export interface SelectorSpec {
  mode: SelectorMode;
  /** データの列（候補・範囲を読み、データを絞る列）。 */
  column: string;
  /** "" はデータを絞る。名前があれば共通の条件 :名前 に入れる（範囲は下限を param、上限を param2）。 */
  param: string;
  param2: string;
  style: SelectorStyle;
  multiple: boolean;
  /** 決めた候補（空はデータの値）。 */
  values: string[];
  /** 開いたときの値（データを絞るとき）。 */
  initial: SelValue | null;
  /** 分類のツリー: 個体 ID の列（MEMBER_ID。"" は個体なし）と、個体の名前の列（個体の表にないときの名前）。 */
  member?: string;
  memberName?: string;
  /** 分類のツリーの見せ方（なしは木）。 */
  look?: TreeLook;
  /** 基礎情報の分類・衛星を、データにないもの（件数 0）も出す。 */
  all?: boolean;
  /** 地域: 列の中身（id・oid・name・shape。aoi は列でなく位置で、位置のあるすべてのデータを絞る）。チーム・人: team・person。イベント: 絞り方（link・period・either）。 */
  by?: string;
  /** 地域の木の分け方（parent・category）。 */
  group?: string;
  /** イベント: 紐付けの項目の種類（image・observation・request・building）、日時の列と形の列（期間と範囲で絞るとき）。 */
  item?: string;
  time?: string;
  shape?: string;
}
export const newSelector = (): SelectorSpec => ({ mode: "list", column: "", param: "", param2: "", style: "dropdown", multiple: false, values: [], initial: null });

/** 条件のパネルを置くところ: 格子の中・上の欄・左の欄。 */
export type Dock = "" | "top" | "side";
export const DOCKS: [Dock, string][] = [["", "パネルとして（格子の中）"], ["top", "上の欄"], ["side", "左の欄"]];

/** 地図・3D マップのパネル: 押したときの属性の窓・凡例。 */
export interface MapOpts {
  popup: boolean;
  legend: boolean;
  /** 縮尺を出す。 */
  scale?: boolean;
  /** ほかのパネルで選んだら、その記録へ寄せて光らせる。 */
  follow?: boolean;
  /** はじめから、見えている範囲でほかのパネルを絞り込む（地図の「表示範囲で絞り込む」を押した形で開く）。 */
  extent?: boolean;
  /** 背景地図（設定ファイルの背景地図の id。"" は地図の画面と同じ）。 */
  base?: string;
  /** 日照域を重ねる: 日照域とする太陽高度の下限（度）。なければ重ねない。 */
  sun?: number;
}
/** 日照域の太陽高度の下限: はじめの値（撮像計画の光学衛星と同じ）と、選べる範囲（度）。 */
export const SUN_MIN = 10;
export const SUN_MOST = 60;
export const MAP_OPTS: MapOpts = { popup: true, legend: false };

/** 3D マップの見え方: 真ん中の経度・緯度、そこまでの距離（m）、向き（北が 0、時計回り）と、見下ろす角度（°）。 */
export interface View3d {
  lon: number;
  lat: number;
  dist: number;
  az: number;
  el: number;
}
/** 3D マップのパネル（レイヤーの高さは LayerSpec の height）。 */
export interface Map3dOpts {
  /** 標高を使わない（起伏のない地面）。 */
  flat?: boolean;
  /** 高さの強調（1〜5 倍。なしは 1）。 */
  up?: number;
  /** 建物台帳の建物を立てる。 */
  buildings?: boolean;
  /** はじめの見え方（なしは、すべての記録が入る範囲）。 */
  view?: View3d;
}
/** 高さの強調の選択肢。 */
export const UPS = [1, 1.5, 2, 3, 5] as const;

/** 読み込んだ値 → 3D マップの決め方（範囲の外の数は既定に）。 */
export function map3dOf(v: unknown): Map3dOpts {
  const o = isObj(v) ? v : {};
  const w = isObj(o.view) ? o.view : null;
  const within = (x: unknown, lo: number, hi: number): x is number => typeof x === "number" && x >= lo && x <= hi;
  const view = w && within(w.lon, -180, 180) && within(w.lat, -85, 85) && within(w.dist, 10, 5e7) && within(w.az, 0, 360) && within(w.el, 0, 90)
    ? { lon: w.lon, lat: w.lat, dist: w.dist, az: w.az, el: w.el } : null;
  return {
    ...(o.flat === true ? { flat: true } : {}), ...(within(o.up, 1, 5) && o.up !== 1 ? { up: o.up } : {}),
    ...(o.buildings === true ? { buildings: true } : {}), ...(view ? { view } : {}),
  };
}

/**
 * 地図のパネルに重ねるレイヤー（パネルの問いの上に、後のものほど上に描く）。レイヤーごとに元（データか自分の問い）・描き方・
 * ほかの選択への反応・更新の間隔を持つ。ダッシュボードの動き（state.ts）では、パネルの id「<パネル>~<レイヤー>」の
 * 地図のパネルとして扱う（layerPanel）。
 */
export interface MapLayer {
  /** パネルの中で重ならない名前（英数字・_・-）。 */
  id: string;
  title: string;
  /** 元のデータの名前（"" は自分の問い）。 */
  data: string;
  lang: "sql" | "sparql";
  /** 問い（データのときは "" で記録をそのまま。データの名前を表として使う SQL も書ける）。 */
  text: string;
  /** 描き方（空は結果に合わせて自動）。 */
  map: LayerSpec[];
  link: LinkMode;
  /** 更新の間隔（秒）。 */
  tick?: number;
  /** ページの時刻に連動するか（なしは、はじめのとおり。dash/clock-links.ts）。 */
  clock?: boolean;
  /** 出さない（凡例・選択にも出ない）。カレンダーは、はじめは隠す（レイヤーの一覧のチェックで出す）。 */
  hidden?: boolean;
  /** カレンダーのレイヤーの列（カレンダーのパネルのとき。dash/calendar.ts）。 */
  cal?: CalCols;
}
/** 1 つの地図に重ねるレイヤーの上限（パネルの問いのほかに）。 */
export const MAX_LAYERS = 8;
/** レイヤーのパネルの id の区切り（<パネル>~<レイヤー>）。 */
export const LAYER_SEP = "~";
const LAYER_ID = /^[A-Za-z0-9_-]{1,32}$/;

/** 押して絞り込み: 押した行のこの列の値を、共通の条件 :param に入れる。 */
export interface PickSpec {
  column: string;
  param: string;
}

/** ほかのパネルの選択への反応: 絞り込む・強調する・連動しない。 */
export type LinkMode = "filter" | "highlight" | "none";
export const LINK_MODES: [LinkMode, string][] = [["filter", "絞り込む"], ["highlight", "強調する"], ["none", "連動しない"]];
/** 既定（地図・カレンダーは強調する、ほかは絞り込む）。 */
export const defaultLink = (kind: PanelKind): LinkMode => (MAPS.has(kind) || kind === "calendar" ? "highlight" : "filter");

/** データから作るパネルの集計（項目の列ごとに、値の列を件数・合計・平均…で）。 */
export type Measure = "count" | "sum" | "avg" | "max" | "min" | "median" | "stddev" | "distinct";
export const MEASURES: [Measure, string][] = [
  ["count", "件数"], ["sum", "合計"], ["avg", "平均"], ["max", "最大"], ["min", "最小"], ["median", "中央値"], ["stddev", "標準偏差"], ["distinct", "値の種類の数"],
];
/** 集計の SQL の関数（MEDIAN・STDDEV はページの中の SQLite に足したもの。sql/engine.ts）。 */
const MEASURE_SQL: Record<Exclude<Measure, "count">, (c: string) => string> = {
  sum: (c) => `SUM(${c})`, avg: (c) => `AVG(${c})`, max: (c) => `MAX(${c})`, min: (c) => `MIN(${c})`,
  median: (c) => `MEDIAN(${c})`, stddev: (c) => `STDDEV(${c})`, distinct: (c) => `COUNT(DISTINCT ${c})`,
};
/** 値を集計する SQL の式。 */
export const measureSql = (m: Measure, of: string) => (m === "count" || !of ? "COUNT(*)" : MEASURE_SQL[m](quoteName(of)));
// 項目のまとめ方（日時の分〜年ごと・月（1〜12 月）などの部分、数の幅ごと）は sql/bins.ts（かんたん集計と共通）。
export { type Bin, type TimeBin, TIME_BINS, PART_BINS, binSql, isTimeBin } from "../sql/bins";

export interface BuildSpec {
  /** 項目の列（"" は分けない）。 */
  group: string;
  /** 日時の項目のまとめ方（"" はそのまま）。 */
  time: TimeBin;
  /** 数の項目の幅（0〜1・1〜2 …。なし・0 はそのまま。time があれば使わない）。 */
  width?: number;
  measure: Measure;
  /** 値の列（件数のときは ""）。 */
  of: string;
  /** 色分けの列（折れ線のみ。"" はなし）。 */
  split: string;
  /** 計算した指標の名前（値を 指標(名前) で。"" か なしは measure）。 */
  metric?: string;
  /** 空間の集計（データは面のデータ。別のデータの記録のうち面の中・近くのものを数える）。 */
  spatial?: SpatialSpec;
  /** 分けて並べる列（パネルの facet から builtPanel が入れる。グラフのみ）。 */
  facet?: string;
  /** 記録をそのまま渡す（グラフの足した形: タイムライン・サンキー・箱ひげなど。集計はグラフがする。列はグラフの決め方）。 */
  records?: boolean;
}

/** データ: 記録 1 件が 1 行の問い。開いたとき・更新のときに読み、ページの中の SQLite の表（データの名前）に入れる。 */
export interface DataDef {
  name: string;
  lang: "sql" | "sparql";
  text: string;
  /** ID の列（地図・表の選択はこの列の値で。"" は結果の列で見分ける）。 */
  key: string;
  /** 期間で絞る日時の列（"" か なしは自動、"-" は絞らない）。 */
  time?: string;
  /** 計算する列（日時の差・前の記録からの間隔。読んだあとに足す）。 */
  calc?: CalcColumn[];
  /** 読み直す間隔（秒。表の更新日時が変わったときだけ読み直す）。 */
  reload?: number;
  /** NOW()・衛星の位置などの「今」を、ページの時刻にする（なしは実際の時刻。dash/clock-links.ts）。 */
  clock?: true;
  /** 共通のデータの控え（なしは、このダッシュボードだけのデータ。計算する列と読み直す間隔はダッシュボードのもの）。 */
  shared?: SharedRef;
}
/** データの数の上限。 */
export const MAX_DATA = 12;

export interface Panel {
  id: string;
  kind: PanelKind;
  title: string;
  /** 格子の位置と大きさ（列・段）。 */
  x: number;
  y: number;
  w: number;
  h: number;
  lang: "sql" | "sparql";
  /** 問い（文字のパネルは ""）。 */
  text: string;
  chart: NoteChart | null;
  map: LayerSpec[];
  number: NumberSpec | null;
  /** 文字のパネルの中身。 */
  body: string;
  /** 式（JavaScript。transform・style の関数）。"" はなし。 */
  script: string;
  pick: PickSpec | null;
  /** 元のデータの名前（"" は自分の問い）。 */
  data: string;
  /** ほかのパネルの選択への反応（データのパネルのみ）。 */
  link: LinkMode;
  /** データから項目・値を選んで作ったときの決め方（text はこれから作った SQL）。 */
  build: BuildSpec | null;
  gauge?: GaugeSpec | null;
  list?: ListSpec | null;
  selector?: SelectorSpec | null;
  /** 条件のパネルを置くところ（"" は格子の中）。 */
  dock?: Dock;
  mapOpts?: MapOpts;
  /** 3D マップ。 */
  map3d?: Map3dOpts;
  /** 説明（題の横の ⓘ で出す）。 */
  note?: string;
  /** このパネルだけの見た目（決めた所だけ全体より優先。dash/look.ts）。 */
  look?: PanelLook;
  /** 行がないときの文字（"" は「データなし」）。 */
  empty?: string;
  /** 重ねる先のパネル（タブにして同じ場所に出す。格子には並べない）。 */
  stack?: string;
  /** 色のルール（表・グラフ・地図。式なしで値に色を付ける）。 */
  rules?: CellRule[];
  /** 目標・見通し（目標・見通しのパネル）。 */
  goal?: GoalSpec | null;
  /** 観測記録の列と見せ方（動静表・個体・分類のカード）。 */
  obs?: ObsSpec | null;
  /** ドリルダウン（押した値の中を細かく: 年 → 月 → 日、地域 → 地名）。 */
  drill?: DrillSpec;
  /** ドリルスルー（押した値を条件にして別のダッシュボードを開く）。 */
  through?: ThroughSpec;
  /** 前の期間と比べる（数値・ゲージ・グラフ・表。データのパネルで、上の欄の期間をずらして）。 */
  compare?: CompareHow;
  /** 更新の間隔（秒。ページの中で計算し直す）。 */
  tick?: number;
  /** ページの時刻に連動するか（なしは、はじめのとおり。dash/clock-links.ts）。 */
  clock?: boolean;
  /** 選んだ行のこの列の日時へ、ページの時刻を動かす（"*" はデータの日時の列。なしは動かさない）。 */
  clockFrom?: string;
  /** 地図に重ねるレイヤー（地図のパネル）。 */
  layers?: MapLayer[];
  /** レイヤーのパネルのとき、元の地図のパネルの id（ページの中だけ。残さない）。 */
  host?: string;
  /** 入力の部品（入力のパネル。dash/inputs.ts）。 */
  input?: InputSpec | null;
  /** 表示の部品（表示のパネル。dash/views.ts）。 */
  view?: ViewSpec | null;
  /** ルーレットの候補と回し方（隠し部品。dash/roulette.ts）。 */
  roulette?: RouletteSpec | null;
  /** あみだくじの参加者と結果（隠し部品。dash/amida.ts）。 */
  amida?: AmidaSpec | null;
  /** カレンダーの列と見え方（カレンダーのパネル。重ねるレイヤーは layers の cal。dash/calendar.ts）。 */
  calendar?: CalendarSpec | null;
  /** 基礎情報のカードの種類と鍵の列（dash/master-cards.ts）。 */
  masterCard?: MasterCardSpec | null;
  /** クロス集計表の行・列・値（dash/cross.ts。text はこれから作った SQL）。 */
  cross?: CrossSpec | null;
  /** グラフ: 分けて並べる（列の値ごとの小さなグラフ）。 */
  facet?: FacetSpec;
}

/** 入力のパネルの部品（MIKAGE の入力の窓口 mikage/input/<part>）。 */
export interface InputSpec {
  /** 部品の名前（dash/inputs.ts の INPUT_PARTS の id）。 */
  part: string;
  /** 対象の ID の列（"" か なしは見当: データの ID の列・部品の候補の列）。 */
  column?: string;
}
/** 表示のパネルの部品（dash/views.ts。MIKAGE に聞く部品は mikage/view/<part>）。 */
export interface ViewSpec {
  /** 部品の名前（dash/views.ts の VIEW_PARTS の id）。 */
  part: string;
  /** 対象の ID の列（"" か なしは見当: データの ID の列・部品の候補の列）。 */
  column?: string;
  /** 部品ごとの見え方（中身は部品が読む。JSON で MAX_VIEW_OPTS 文字まで）。 */
  opts?: Record<string, unknown>;
}
/** 表示の部品の見え方の大きさの上限（JSON の文字数）。 */
export const MAX_VIEW_OPTS = 20000;

/** ダッシュボードの使い方（手元: 入力の部品で書き込める。大画面: 見るだけ）。 */
export type DashUse = "" | "wall";
export const DASH_USES: [DashUse, string][] = [["", "手元（入力の部品で書き込み可）"], ["wall", "大画面（入力の部品は表示のみ）"]];

export interface Param {
  name: string;
  /** はじめの値（URL の ?名前=値 で変えられる）。 */
  value: string;
}

export interface Layout {
  format: typeof DASH_FORMAT | typeof CAPPED_FORMAT;
  version: number;
  /** 自動更新（分。0 は止める）。 */
  refresh: number;
  /** 高さの決め方。 */
  height: HeightMode;
  /** 画面全体の大きさ（横幅・段の高さ・パネルの間）。 */
  size?: BoardSize;
  /** 画面全体の見た目（文字の大きさ・色・枠。dash/look.ts）。 */
  look?: BoardLook;
  params: Param[];
  /** データ（連動の元）。 */
  data: DataDef[];
  /** データどうしをつなぐ列。 */
  links: DataLink[];
  panels: Panel[];
  /** 明るさ。 */
  theme?: Theme;
  /** 開いたときに出す案内（"" はなし）。 */
  splash?: string;
  /** 期間の切り替えを上に出す（はじめの期間。"" か なしは出さない。"all" はすべて）。 */
  period?: string;
  /** 条件の組（名前を付けた共通の条件と選択）。 */
  bookmarks?: Bookmark[];
  /** 計算した指標（指標(名前) でどのパネルからも使う）。 */
  metrics?: Metric[];
  /** しきい値で知らせ。 */
  alerts?: AlertRule[];
  /** 時刻の帯と再生（上に出す。期間を 1 こまずつ進める）。 */
  timebar?: TimebarSpec;
  /** ページの時刻の帯を上に出す（dash/page-clock.ts）。 */
  clockBar?: true;
  /** 使い方（"" か なしは手元。"wall" は大画面: 入力の部品は表示だけ）。 */
  use?: DashUse;
  /** 重ねる ArcGIS Web マップ（開くたびに読んで、中のレイヤーを表 WM_… にする。dash/webmaps.ts）。 */
  webMaps?: WebMapRef[];
  /** 天気アイコンの段（SQL の関数 CLOUD_ICON。なしは、はじめの段）。 */
  sky?: SkyStep[];
  /** 作成者が上げた機密区分（レベル//情報の種類,情報の種類。使う表の区分に重ねる。dash/used.ts）。 */
  level?: string;
  /** 表示の上限（超えるデータを除く。core/limit.ts）。 */
  cap?: Cap;
}
/** 1 つのダッシュボードの Web マップの上限。 */
export const MAX_WEB_MAPS = 8;

/** 保存した Web マップ（アイテムの URL …/sharing/rest/content/items/<ID> だけ）。 */
export function webMapsOf(v: unknown): WebMapRef[] {
  const out: WebMapRef[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    if (!isObj(x) || typeof x.url !== "string") continue;
    const url = x.url.trim().replace(/\/+$/, "");
    if (!/^https?:\/\/[^\s?#]+\/sharing\/rest\/content\/items\/[0-9a-f]{32}$/i.test(url) || out.some((y) => y.url.toLowerCase() === url.toLowerCase())) continue;
    out.push({ url, title: str(x.title, "Web マップ", 200) });
    if (out.length >= MAX_WEB_MAPS) break;
  }
  return out;
}

// ---- 色のルール（表・グラフ・地図） -------------------------------------------------------------------

/** 色のルールの比べ方（数どうしは数として、ほかは文字として。「含む」は文字）。 */
export type CellOp = RuleOp | "contains";
export const CELL_OPS: [CellOp, string][] = [[">", "より大きい"], [">=", "以上"], ["<", "より小さい"], ["<=", "以下"], ["=", "と同じ"], ["!=", "と異なる"], ["contains", "を含む"]];
/** 列 column の値が value と op なら、文字と背景をこの色に（row: 行全体。上から順に最初に合ったもの）。 */
export interface CellRule {
  column: string;
  op: CellOp;
  value: string;
  color: string;
  background: string;
  row?: boolean;
}
/** 前の期間と比べられる種類。 */
export const COMPARED = new Set<PanelKind>(["number", "gauge", "chart", "table"]);
/** 色のルールを使う種類。 */
export const RULED = new Set<PanelKind>(["table", "chart", "map", "map3d"]);

// ---- 条件の組 ----------------------------------------------------------------------------------------

/** 条件の組の 1 つの選択（条件のパネルの値か、表・グラフ・地図で選んだ行の値）。 */
export interface BookmarkSel {
  panel: string;
  pick?: SelValue;
  dims?: string[];
  tuples?: (string | number | null)[][];
  /** 「これを除く」。 */
  not?: boolean;
  label?: string;
}
export interface Bookmark {
  name: string;
  /** 共通の条件の値。 */
  values: Record<string, string>;
  sels: BookmarkSel[];
  /** 期間（期間の切り替えを出すとき）。 */
  period?: string;
}
export const MAX_BOOKMARKS = 30;

/** MIKAGE が返す 1 件（一覧では layout なし）。 */
export interface DashItem {
  id: string;
  title: string;
  description: string;
  owner: string;
  shared: boolean;
  revision: number;
  updated: number | null;
  /** 最後に保存した人（表が残していなければ ""。前の MIKAGE は言わない）。 */
  updatedBy?: string;
  mine: boolean;
  /** 開いている人が何か（作成者・編集できる・見るだけ・""）と、共有の相手（sharing.ts）。 */
  role: DashRole;
  members: Member[];
  /** 公開の仕方と、確認用（承認してから公開。review.ts）。前の MIKAGE は言わない。 */
  publishing?: Publishing;
  /** 公開中のもの: 確認用のあらまし（編集できる人だけに）。 */
  draft?: Draft;
  /** 確認用: 公開中の ID・公開中の今の版・申請。 */
  draftOf?: string;
  published?: number;
  asked?: Asked | null;
  layout?: Layout;
}

export const newLayout = (): Layout => ({ format: DASH_FORMAT, version: DASH_VERSION, refresh: 0, height: "fit", params: [], data: [], links: [], panels: [] });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, d = "", max = 100_000) => (typeof v === "string" ? v.slice(0, max) : d);

/** 位置・大きさを刻みに合わせる。 */
export const snap = (v: number) => Math.round(v / STEP) * STEP;
const steps = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, snap(v))) : d);

/** 既定の大きさ（列・段）。 */
export const DEFAULT_SIZE: Record<PanelKind, [number, number]> = {
  number: [3, 2], gauge: [3, 3], table: [6, 5], list: [4, 6], details: [4, 5], chart: [6, 5], map: [6, 6], map3d: [8, 8], text: [4, 2], selector: [3, 2], goal: [4, 4], presence: [8, 6], card: [4, 6],
  satStatus: [6, 7], imageCards: [8, 8], input: [5, 7], roulette: [4, 7], amida: [5, 7], calendar: [8, 8], view: [6, 7],
  obsTrend: [6, 6], obsUnusual: [5, 6], obsChange: [6, 6], obsParts: [8, 6], masterCard: [6, 7],
  cross: [8, 6],
};

let seq = 0;
/** 新しいパネルの id（ダッシュボードの中で重ならなければよい）。 */
export function panelId(taken: Iterable<string> = []): string {
  const used = new Set(taken);
  let id = "";
  do id = `p${Date.now().toString(36)}${(seq++).toString(36)}`; while (used.has(id));
  return id;
}

/** 名前（共通の条件）として使える文字か。:名前 と同じ決まり（文字で始まり、文字・数字・_）。 */
export const isParamName = (n: string) => /^[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u.test(n);

type Raw = Record<string, unknown>;
/** 値があるときだけ、その鍵を持つ（保存する JSON に空の鍵を作らない）。 */
const maybe = <K extends string, T>(key: K, value: T | null | undefined | "" | 0 | false) => (value ? { [key]: value } : {}) as { [P in K]?: T };
/** 文字の値（空白だけならなしとする）。 */
const words = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? str(v, "", max) : "");

/** 問いを決め方から作る種類（ルーレット・あみだくじ・クロス集計表）の、決め方と問い。 */
interface Made {
  own: Pick<Panel, "roulette" | "amida" | "cross">;
  text: string;
  /** 隠し部品（ルーレット・あみだくじ）か。 */
  lot: boolean;
  /** 候補を手で書く（データを使わない）。 */
  hand: boolean;
}

function madeOf(kind: PanelKind, v: Raw, data: string): Made | null {
  const named = isDataName(data);
  if (kind === "roulette") {
    const roulette = rouletteOf(v.roulette);
    return { own: { roulette }, text: named && roulette.from === "data" ? rouletteSql(data, roulette) : "", lot: true, hand: roulette.from === "hand" };
  }
  if (kind === "amida") {
    const amida = amidaOf(v.amida);
    return { own: { amida }, text: named && amida.from === "data" ? amidaSql(data, amida) : "", lot: true, hand: amida.from === "hand" };
  }
  if (kind === "cross") {
    const cross = crossOf(v.cross);
    return { own: { cross }, text: named ? crossText(data, cross) : "", lot: false, hand: false };
  }
  return null;
}

/** 選んだ値を入れる共通の条件（列と :名前。どちらかが読めなければなし）。 */
function pickOf(v: unknown): Panel["pick"] {
  if (!isObj(v) || typeof v.column !== "string" || typeof v.param !== "string") return null;
  return v.column && isParamName(v.param) ? { column: v.column, param: v.param } : null;
}

/** 見え方の決め方（ゲージ・リスト・セレクター・地図）。 */
const viewParts = (kind: PanelKind, v: Raw) => ({
  ...(kind === "gauge" ? { gauge: gaugeOf(v.gauge) } : {}),
  ...(kind === "list" ? { list: listOf(v.list) } : {}),
  ...(kind === "selector" ? { selector: selectorOf(v.selector), dock: DOCKS.some(([k]) => k === v.dock) ? (v.dock as Dock) : "" as const } : {}),
  ...(MAPS.has(kind) && isObj(v.mapOpts) ? { mapOpts: mapOptsOf(v.mapOpts) } : {}),
  ...(kind === "map3d" ? { map3d: map3dOf(v.map3d) } : {}),
});

/** 説明・行がないときの文・重ねる先・色のルール。 */
function dressParts(kind: PanelKind, v: Raw) {
  const rules = RULED.has(kind) && Array.isArray(v.rules) ? cellRulesOf(v.rules) : [];
  return {
    ...maybe("note", words(v.note, MAX_NOTE)), ...maybe("empty", words(v.empty, 200)),
    ...maybe("stack", kind !== "selector" && str(v.stack, "", 64)), ...maybe("rules", rules.length > 0 && rules),
  };
}

/** 目標・観測記録の決め方と、押したとき・前の期間との比べ方。 */
const askParts = (kind: PanelKind, v: Raw) => ({
  ...(kind === "goal" ? { goal: goalSpecOf(v.goal) } : {}), ...(OBS_KINDS.has(kind) ? { obs: obsSpecOf(v.obs) } : {}),
  ...maybe("drill", drillOf(v.drill)), ...maybe("through", throughOf(v.through)),
  ...(isCompareHow(v.compare) && COMPARED.has(kind) ? { compare: v.compare } : {}),
});

/** 計算し直す間隔と、時計。 */
const clockParts = (kind: PanelKind, v: Raw) => ({
  ...maybe("tick", kind !== "text" && kind !== "selector" && secondsOf(v.tick, TICK_SECONDS)),
  ...(typeof v.clock === "boolean" ? { clock: v.clock } : {}), ...maybe("clockFrom", str(v.clockFrom, "", 200)),
});

/** 入力・表示の部品と、基礎情報のカード。 */
const mikageParts = (kind: PanelKind, v: Raw) => ({
  ...(kind === "input" ? { input: inputSpecOf(v.input) } : {}),
  ...(kind === "view" ? { view: viewSpecOf(v.view) } : {}),
  ...(kind === "masterCard" ? { masterCard: masterCardOf(v.masterCard) } : {}),
});

/** パネルの置き場所と大きさ（読めなければ種類ごとの既定）。 */
function placeOf(kind: PanelKind, v: Raw): Pick<Panel, "x" | "y" | "w" | "h"> {
  const [dw, dh] = DEFAULT_SIZE[kind];
  const w = steps(v.w, dw, MIN_W, COLS);
  return { x: steps(v.x, 0, 0, COLS - w), y: steps(v.y, 0, 0, 10_000), w, h: steps(v.h, dh, MIN_H, MAX_H) };
}

/** 絞り込みの受け方（隠し部品は強調できないので、絞り込む）。 */
function linkOf(kind: PanelKind, v: unknown, lot: boolean): LinkMode {
  const link = LINK_MODES.some(([k]) => k === v) ? (v as LinkMode) : defaultLink(kind);
  return lot && link === "highlight" ? "filter" : link;
}

/** 読み込んだ値 → パネル（読めなければ null）。 */
export function panelOf(v: unknown, i: number, problems: string[] = []): Panel | null {
  if (!isObj(v)) return null;
  const kind = PANEL_KINDS.some(([k]) => k === v.kind) ? (v.kind as PanelKind) : null;
  if (!kind) {
    problems.push(`${i + 1} 番目のパネルの種類が不明`);
    return null;
  }
  // 地図のレイヤーと グラフの決め方は分析ノートの読み方をそのまま使う。
  const entry = parseNote(JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, entries: [{ text: str(v.text) || "x", chart: v.chart, map: v.map }] })).entries[0];
  const data = str(v.data, "", 200);
  const layers = LAYERED.has(kind) && Array.isArray(v.layers) ? layersOf(v.layers, problems, kind) : [];
  // 隠し部品とクロス集計表の問いは、決め方から作り直す
  const made = madeOf(kind, v, data);
  return {
    // レイヤーの区切り（~）は id に使わない
    id: str(v.id, "", 64).replaceAll(LAYER_SEP, "_") || `p${i + 1}`, kind, title: str(v.title, "", 200),
    ...placeOf(kind, v),
    lang: v.lang === "sparql" && !made ? "sparql" : "sql",
    text: made ? made.text : str(v.text),
    chart: entry?.chart ?? null, map: entry?.map ?? [],
    number: isObj(v.number) ? numberOf(v.number) : null,
    body: str(v.body, "", MAX_BODY), script: str(v.script, "", MAX_SCRIPT), pick: pickOf(v.pick),
    data: isDataName(data) && !made?.hand ? data : "", link: linkOf(kind, v.link, Boolean(made?.lot)), build: made ? null : buildOf(v.build),
    ...viewParts(kind, v),
    ...dressParts(kind, v),
    ...askParts(kind, v),
    ...clockParts(kind, v),
    ...maybe("layers", layers.length > 0 && layers),
    ...mikageParts(kind, v),
    ...made?.own,
    ...maybe("facet", kind === "chart" && facetOf(v.facet)),
    ...(kind === "calendar" ? { calendar: calendarOf(v.calendar) } : {}),
    ...maybe("look", lookOf(v.look)),
  };
}

/** 読み込んだ値 → 入力の部品（部品の名前は英小文字・数字・_）。 */
export function inputSpecOf(v: unknown): InputSpec {
  const x = isObj(v) ? v : {};
  const part = typeof x.part === "string" && /^[a-z][a-z0-9_]{0,39}$/.test(x.part) ? x.part : "";
  const column = str(x.column, "", 200);
  return { part, ...(column ? { column } : {}) };
}

/** 読み込んだ値 → 表示の部品（部品の名前は英小文字・数字・_。見え方は JSON のまま、大きすぎれば落とす）。 */
export /** 基礎情報のカードの種類と鍵の列。 */
function masterCardOf(v: unknown): MasterCardSpec {
  const o = isObj(v) ? v : {};
  const kind = MASTER_CARDS.some((x) => x.id === o.kind) ? (o.kind as MasterCardKind) : "event";
  return { kind, key: str(o.key, "", 200) };
}

function viewSpecOf(v: unknown): ViewSpec {
  const x = isObj(v) ? v : {};
  const part = typeof x.part === "string" && /^[a-z][a-z0-9_]{0,39}$/.test(x.part) ? x.part : "";
  const column = str(x.column, "", 200);
  let opts: Record<string, unknown> | null = null;
  if (isObj(x.opts)) {
    try {
      const text = JSON.stringify(x.opts);
      if (text.length <= MAX_VIEW_OPTS && text !== "{}") opts = JSON.parse(text) as Record<string, unknown>;
    } catch { /* JSON にできない値 */ }
  }
  return { part, ...(column ? { column } : {}), ...(opts ? { opts } : {}) };
}

/** 読み込んだ値 → 地図に重ねるレイヤー（読めないものは落とす）。 */
export function layersOf(v: unknown[], problems: string[] = [], kind: PanelKind = "map"): MapLayer[] {
  const out: MapLayer[] = [];
  for (const x of v) {
    if (!isObj(x)) continue;
    let id = typeof x.id === "string" && LAYER_ID.test(x.id) ? x.id : `l${out.length + 1}`;
    while (out.some((l) => l.id === id)) id = `${id}x`;
    const data = str(x.data, "", 200);
    const entry = parseNote(JSON.stringify({ format: NOTE_FORMAT, version: NOTE_VERSION, entries: [{ text: "x", map: x.map }] })).entries[0];
    const l: MapLayer = {
      id, title: str(x.title, "", 200), data: isDataName(data) ? data : "", lang: x.lang === "sparql" && !data ? "sparql" : "sql", text: str(x.text),
      map: entry?.map ?? [], link: LINK_MODES.some(([k]) => k === x.link) ? (x.link as LinkMode) : "highlight",
      ...(secondsOf(x.tick, TICK_SECONDS) ? { tick: secondsOf(x.tick, TICK_SECONDS) } : {}), ...(typeof x.clock === "boolean" ? { clock: x.clock } : {}), ...(x.hidden === true ? { hidden: true } : {}),
      ...(kind === "calendar" ? { map: [], cal: calColsOf(x.cal) } : {}),
    };
    if (!l.data && !l.text.trim()) {
      problems.push(`レイヤー「${l.title || l.id}」に問いなし`);
      continue;
    }
    out.push(l);
    if (out.length >= MAX_LAYERS) break;
  }
  return out;
}

/** レイヤーの問い（データのときに問いがなければ、記録をそのまま）。 */
export const layerText = (l: MapLayer): string => l.text.trim() ? l.text : l.data ? `SELECT * FROM ${quoteName(l.data)}` : "";

/** 重ねるレイヤーを持つ種類（地図・3D マップ・カレンダー）。 */
export const LAYERED = new Set<PanelKind>(["map", "map3d", "calendar"]);

/** 地図・カレンダーのパネルに重ねたレイヤー → ダッシュボードの動きで扱うパネル（id は <パネル>~<レイヤー>）。 */
export function layerPanel(host: Panel, l: MapLayer): Panel {
  return {
    id: `${host.id}${LAYER_SEP}${l.id}`, kind: host.kind === "calendar" ? "calendar" : "map", title: l.title, x: host.x, y: host.y, w: host.w, h: host.h,
    lang: l.data ? "sql" : l.lang, text: layerText(l), chart: null, map: host.kind === "calendar" ? [] : l.map, number: null, body: "", script: "", pick: null,
    data: l.data, link: l.link, build: null, host: host.id, ...(l.tick ? { tick: l.tick } : {}), ...(l.clock === undefined ? {} : { clock: l.clock }), ...(host.clockFrom ? { clockFrom: host.clockFrom } : {}),
  };
}

/** パネルと、地図・カレンダーに重ねたレイヤーのパネル（並べた順。レイヤーはそのパネルのすぐ後）。 */
export function withLayers(panels: Panel[]): Panel[] {
  return panels.flatMap((p) => (LAYERED.has(p.kind) && p.layers?.length ? [p, ...p.layers.map((l) => layerPanel(p, l))] : [p]));
}

/** レイヤーのパネルの id か（<パネル>~<レイヤー>）。 */
export const isLayerId = (id: string) => id.includes(LAYER_SEP);
/** id がこのパネルのもの（パネル自身か、そのレイヤー）か。 */
export const ofPanel = (id: string, panel: string) => id === panel || id.startsWith(`${panel}${LAYER_SEP}`);

/** 読み込んだ値 → 色のルール（読めないものは落とす）。 */
export function cellRulesOf(v: unknown[]): CellRule[] {
  return v.flatMap((r) => (isObj(r) && typeof r.column === "string" && r.column && CELL_OPS.some(([k]) => k === r.op) && (color(r.color) || color(r.background))
    ? [{ column: str(r.column, "", 200), op: r.op as CellOp, value: typeof r.value === "number" ? String(r.value) : str(r.value, "", 200), color: color(r.color), background: color(r.background), ...(r.row === true ? { row: true } : {}) }]
    : [])).slice(0, MAX_RULES);
}

const simple = (v: unknown): v is string | number | null => v === null || typeof v === "string" || (typeof v === "number" && Number.isFinite(v));

/** 読み込んだ値 → 条件の組（読めないものは落とす）。 */
export function bookmarksOf(v: unknown): Bookmark[] {
  if (!Array.isArray(v)) return [];
  const out: Bookmark[] = [];
  for (const b of v) {
    if (!isObj(b) || typeof b.name !== "string" || !b.name.trim()) continue;
    const name = b.name.trim().slice(0, 80);
    if (out.some((x) => x.name === name)) continue;
    const values: Record<string, string> = {};
    if (isObj(b.values)) for (const [k, x] of Object.entries(b.values)) if (isParamName(k) && typeof x === "string") values[k] = x.slice(0, 1000);
    const sels: BookmarkSel[] = [];
    for (const s of Array.isArray(b.sels) ? b.sels.slice(0, MAX_PANELS) : []) {
      if (!isObj(s) || typeof s.panel !== "string" || !s.panel) continue;
      const pick = selValueOf(s.pick);
      const dims = Array.isArray(s.dims) ? s.dims.filter((d): d is string => typeof d === "string").slice(0, 20) : [];
      const tuples = Array.isArray(s.tuples) ? s.tuples.filter((t): t is unknown[] => Array.isArray(t) && t.length === dims.length && t.every(simple)).slice(0, 2000) as BookmarkSel["tuples"] : [];
      if (pick) sels.push({ panel: str(s.panel, "", 64), pick });
      else if (dims.length && tuples!.length) sels.push({ panel: str(s.panel, "", 64), dims, tuples, ...(s.not === true ? { not: true } : {}), ...(typeof s.label === "string" ? { label: s.label.slice(0, 200) } : {}) });
    }
    out.push({ name, values, sels, ...(typeof b.period === "string" && b.period ? { period: b.period.slice(0, 40) } : {}) });
    if (out.length >= MAX_BOOKMARKS) break;
  }
  return out;
}

/** 行がないときに「データなし」（パネルの編集の「行がないとき」）を出す種類。 */
export const EMPTY_KINDS = new Set<PanelKind>(["table", "list", "details", "chart", "presence", "card", "satStatus", "imageCards", "obsTrend", "obsUnusual", "obsChange", "obsParts", "masterCard", "cross"]);

function mapOptsOf(v: Record<string, unknown>): MapOpts {
  const base = str(v.base, "", 100);
  return {
    popup: v.popup !== false, legend: v.legend === true,
    ...(v.scale === true ? { scale: true } : {}), ...(v.follow === true ? { follow: true } : {}), ...(v.extent === true ? { extent: true } : {}), ...(base ? { base } : {}),
    ...(typeof v.sun === "number" && v.sun >= 0 && v.sun <= SUN_MOST ? { sun: v.sun } : {}),
  };
}

/** 重ねる先が格子のパネルでなければ外す（重ねたパネルにさらに重ねない）。 */
export function fixStacks(panels: Panel[]): Panel[] {
  const hosts = new Set(panels.filter((p) => !p.dock && !p.stack).map((p) => p.id));
  return panels.map((p) => {
    if (!p.stack || hosts.has(p.stack)) return p;
    const { stack: _drop, ...rest } = p;
    return rest;
  });
}

/** 重ねたパネル（host のタブ。host 自身が先頭）。 */
export const stackOf = (panels: Panel[], host: Panel): Panel[] => [host, ...panels.filter((p) => p.stack === host.id)];

const COLOR = /^(#[0-9a-f]{3,8}|[a-z]+|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%deg]+\))$/i;
const color = (v: unknown) => (typeof v === "string" && COLOR.test(v.trim()) ? v.trim() : "");
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const digitsOf = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 6 ? v : null);

function numberOf(n: Record<string, unknown>): NumberSpec {
  const out: NumberSpec = { value: str(n.value, "", 200), reference: str(n.reference, "", 200), unit: str(n.unit, "", 40) };
  for (const k of ["top", "middle", "bottom"] as const) if (typeof n[k] === "string" && n[k]) out[k] = str(n[k], "", 400);
  if (typeof n.factor === "number" && Number.isFinite(n.factor) && n.factor !== 0 && n.factor !== 1) out.factor = n.factor;
  if (digitsOf(n.digits) !== null) out.digits = digitsOf(n.digits);
  const rules = Array.isArray(n.rules) ? n.rules.flatMap((r) => (isObj(r) && RULE_OPS.includes(r.op as RuleOp) && typeof r.value === "number" && Number.isFinite(r.value)
    ? [{ on: r.on === "diff" ? "diff" as const : "value" as const, op: r.op as RuleOp, value: r.value, color: color(r.color), background: color(r.background) }] : [])).slice(0, MAX_RULES) : [];
  if (rules.length) out.rules = rules;
  if (typeof n.icon === "string" && NUMBER_ICONS.some(([k]) => k && k === n.icon)) out.icon = n.icon;
  return out;
}

function gaugeOf(v: unknown): GaugeSpec {
  const g = newGauge();
  if (!isObj(v)) return g;
  const min = num(v.min, 0);
  const bands = Array.isArray(v.bands) ? v.bands.flatMap((b) => (isObj(b) && typeof b.to === "number" && Number.isFinite(b.to) && color(b.color) ? [{ to: b.to, color: color(b.color) }] : [])).slice(0, MAX_RULES) : [];
  return {
    value: str(v.value, "", 200), min, max: Math.max(num(v.max, 100), min), maxColumn: str(v.maxColumn, "", 200),
    style: GAUGE_STYLES.some(([k]) => k === v.style) ? (v.style as GaugeStyle) : "meter", unit: str(v.unit, "", 40),
    factor: num(v.factor, 1) || 1, digits: digitsOf(v.digits), bands: bands.sort((a, b) => a.to - b.to),
  };
}

function listOf(v: unknown): ListSpec {
  if (!isObj(v)) return newList();
  return { line: str(v.line, "", 400), sub: str(v.sub, "", 400), search: v.search !== false };
}

function selValueOf(v: unknown): SelValue | null {
  if (!isObj(v)) return null;
  const out: SelValue = {};
  if (Array.isArray(v.list)) out.list = v.list.filter((x) => x === null || typeof x === "string" || (typeof x === "number" && Number.isFinite(x))).slice(0, 500) as SelValue["list"];
  for (const k of ["lo", "hi", "preset"] as const) if (typeof v[k] === "string" && v[k]) out[k] = str(v[k], "", 40);
  return Object.keys(out).length ? out : null;
}

function selectorOf(v: unknown): SelectorSpec {
  const s = newSelector();
  if (!isObj(v)) return s;
  const param = typeof v.param === "string" && isParamName(v.param) ? v.param : "";
  const param2 = typeof v.param2 === "string" && isParamName(v.param2) ? v.param2 : "";
  const mode = SELECTOR_MODES.some(([k]) => k === v.mode) ? (v.mode as SelectorMode) : "list";
  const style = SELECTOR_STYLES.some(([k]) => k === v.style) ? (v.style as SelectorStyle) : "dropdown";
  if (isTreeMode(mode)) {
    // MIKAGE の木: データを絞るだけ（:名前 なし）。分類は段ごとのボタンなら 1 つ、木なら複数
    const look: TreeLook = mode === "taxonomy" && v.look === "levels" ? "levels" : "tree";
    const member = mode === "taxonomy" || (mode === "org" && v.by === "holding") ? str(v.member, "", 200) : "";
    const memberName = member ? str(v.memberName, "", 200) : "";
    const one = (x: unknown, keys: string[]) => (typeof x === "string" && keys.includes(x) ? x : keys[0]);
    const extra = mode === "area" ? { by: one(v.by, ["id", "oid", "name", "shape", "aoi"]), group: one(v.group, ["parent", "category"]) }
      : mode === "team" ? { by: one(v.by, ["team", "person"]) }
        : mode === "org" ? { by: one(v.by, ["org", "holding"]) }
        : mode === "event" ? {
          by: one(v.by, ["link", "period", "either"]), item: one(v.item, ["observation", "image", "request", "building"]),
          ...(str(v.time, "", 200) ? { time: str(v.time, "", 200) } : {}), ...(str(v.shape, "", 200) ? { shape: str(v.shape, "", 200) } : {}),
        } : {};
    return {
      mode, column: str(v.column, "", 200), param: "", param2: "", style: "checks", multiple: look === "tree", values: [], initial: selValueOf(v.initial),
      ...(member ? { member } : {}), ...(memberName ? { memberName } : {}), ...(mode === "taxonomy" ? { look } : {}), ...(v.all === true ? { all: true } : {}), ...extra,
    };
  }
  return {
    mode, column: str(v.column, "", 200), param, param2: mode === "list" ? "" : param2, style,
    // 共通の条件に入れるときは 1 つだけ（:名前 は値 1 つ）
    multiple: mode === "list" && !param && (style === "checks" || (style === "buttons" && v.multiple === true)),
    values: Array.isArray(v.values) ? v.values.filter((x): x is string => typeof x === "string").map((x) => x.slice(0, 200)).slice(0, 200) : [],
    initial: param ? null : selValueOf(v.initial),
  };
}

function buildOf(v: unknown): BuildSpec | null {
  if (!isObj(v)) return null;
  const measure = MEASURES.some(([k]) => k === v.measure) ? (v.measure as Measure) : "count";
  const time = isTimeBin(v.time) ? v.time : "";
  const width = !time && typeof v.width === "number" && Number.isFinite(v.width) && v.width > 0 ? v.width : 0;
  const metric = str(v.metric, "", 64);
  const spatial = spatialOf(v.spatial);
  return {
    group: str(v.group, "", 200), time, ...(width ? { width } : {}), measure, of: measure === "count" ? "" : str(v.of, "", 200), split: str(v.split, "", 200),
    ...(metric ? { metric } : {}), ...(spatial ? { spatial } : {}), ...(typeof v.facet === "string" && v.facet ? { facet: v.facet.slice(0, 200) } : {}), ...(v.records === true ? { records: true } : {}),
  };
}

/** 読み込んだ値 → データ（読めなければ null）。 */
export function dataOf(v: unknown): DataDef | null {
  if (!isObj(v) || typeof v.name !== "string" || !isDataName(v.name)) return null;
  const time = str(v.time, "", 200);
  const calc = calcOf(v.calc);
  const reload = secondsOf(v.reload, RELOAD_SECONDS);
  const shared = sharedRefOf(v.shared);
  return {
    name: v.name.slice(0, 64), lang: v.lang === "sparql" ? "sparql" : "sql", text: str(v.text), key: str(v.key, "", 200), ...(time ? { time } : {}), ...(calc.length ? { calc } : {}),
    ...(reload ? { reload } : {}), ...(v.clock === true ? { clock: true as const } : {}), ...(shared ? { shared } : {}),
  };
}

const listIn = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** 読み込んだ値 → パネルの並び（同じ id は付け直す）。 */
function boardPanels(v: unknown, problems: string[]): Panel[] {
  const panels: Panel[] = [];
  const ids = new Set<string>();
  listIn(v).slice(0, MAX_PANELS).forEach((p, i) => {
    const panel = panelOf(p, i, problems);
    if (!panel) return;
    if (ids.has(panel.id)) panel.id = panelId(ids);
    ids.add(panel.id);
    panels.push(panel);
  });
  return panels;
}

/** 読み込んだ値 → 共通の条件（同じ名前は先のもの）。 */
function boardParams(v: unknown): Param[] {
  const params: Param[] = [];
  for (const p of listIn(v)) {
    if (isObj(p) && typeof p.name === "string" && isParamName(p.name) && !params.some((q) => q.name === p.name)) params.push({ name: p.name, value: str(p.value, "", 1000) });
  }
  return params;
}

/** 読み込んだ値 → データの並び（同じ名前は先のもの）。 */
function boardData(v: unknown): DataDef[] {
  const data: DataDef[] = [];
  for (const d of listIn(v)) {
    const x = dataOf(d);
    if (x && !data.some((y) => y.name === x.name) && data.length < MAX_DATA) data.push(x);
  }
  return data;
}

/** 読み込んだ値 → つなぐ列（あるデータどうしだけ）。 */
function boardLinks(v: unknown, names: Set<string>): DataLink[] {
  const links: DataLink[] = [];
  for (const l of listIn(v)) {
    if (!isObj(l)) continue;
    const x: DataLink = { from: str(l.from, "", 64), fromColumn: str(l.fromColumn, "", 200), to: str(l.to, "", 64), toColumn: str(l.toColumn, "", 200), ...(l.spatial === true ? { spatial: true } : {}) };
    if (names.has(x.from) && names.has(x.to) && x.from !== x.to && x.fromColumn && x.toColumn) links.push(x);
  }
  return links;
}

/** パネルとレイヤーが使うデータで、ないもの。 */
function missingData(panels: Panel[], names: Set<string>): string[] {
  const no = (data: string) => Boolean(data) && !names.has(data);
  return [
    ...panels.filter((p) => no(p.data)).map((p) => `パネル「${p.title || p.id}」のデータ「${p.data}」なし`),
    ...panels.flatMap((p) => (p.layers ?? []).filter((l) => no(l.data)).map((l) => `地図「${p.title || p.id}」のレイヤー「${l.title || l.id}」のデータ「${l.data}」なし`)),
  ];
}

/** 空の並びはなしとする。 */
const filled = <T,>(list: T[]): T[] | null => (list.length ? list : null);

/** LAYOUT の値 → 決め方（読めないところは落とし、problems に）。 */
export function parseLayout(v: unknown, problems: string[] = []): Layout {
  if (!isObj(v) || (v.format !== DASH_FORMAT && v.format !== CAPPED_FORMAT)) {
    problems.push("ダッシュボードの構成以外（format が mikage-dashboard 以外）");
    return newLayout();
  }
  // 上限の format なのに上限がない（手で直したなど）: 上限なしとは読まない（判定できない上限 = どの行も出さない）
  const cap = capOf(v.cap ?? (v.format === CAPPED_FORMAT ? {} : undefined));
  if (typeof v.version === "number" && v.version > DASH_VERSION) problems.push(`新しい版の構成（version ${v.version}）。このツールの更新が必要`);
  const panels = boardPanels(v.panels, problems);
  const data = boardData(v.data);
  const names = new Set(data.map((d) => d.name));
  problems.push(...missingData(panels, names));
  const theme: Theme = v.theme === "light" || v.theme === "dark" ? v.theme : "";
  const metrics = metricsOf(v.metrics, problems).map((m) => (m.data && !names.has(m.data) ? { ...m, data: "" } : m));
  const alerts = alertsOf(v.alerts, panels, problems);
  return {
    format: cap ? CAPPED_FORMAT : DASH_FORMAT, version: DASH_VERSION, refresh: REFRESH_MINUTES.includes(v.refresh as never) ? (v.refresh as number) : 0,
    height: v.height === "scroll" ? "scroll" : "fit", ...maybe("size", boardSizeOf(v.size)), ...maybe("look", lookOf(v.look, true)),
    params: boardParams(v.params), data, links: boardLinks(v.links, names), panels: compact(fixStacks(panels)),
    ...maybe("theme", theme), ...maybe("splash", words(str(v.splash, "", MAX_NOTE), MAX_NOTE)), ...maybe("period", str(v.period, "", 40)),
    ...maybe("bookmarks", filled(bookmarksOf(v.bookmarks))), ...maybe("metrics", filled(metrics)), ...maybe("alerts", filled(alerts)),
    ...maybe("timebar", timebarOf(v.timebar)), ...(v.clockBar === true ? { clockBar: true as const } : {}), ...(v.use === "wall" ? { use: "wall" as const } : {}),
    ...maybe("webMaps", filled(webMapsOf(v.webMaps))), ...maybe("sky", skyStepsOf(v.sky)), ...maybe("level", str(v.level, "", 400).trim()), ...maybe("cap", cap),
  };
}

// ---- データから作るパネル ---------------------------------------------------------------------------

/** 値の列の名前（「件数」「長さの合計」）。 */
export function measureName(b: BuildSpec): string {
  if (b.metric) return b.metric;
  if (b.measure === "count" || !b.of) return "件数";
  return `${b.of}の${MEASURES.find(([k]) => k === b.measure)![1]}`;
}

/** 集計の SQL（データの名前の表に問う）。項目の列は同じ名前で返す（選んだ値をデータの条件にするため）。 */
export function buildSql(kind: PanelKind, data: string, b: BuildSpec | null): string {
  const t = quoteName(data);
  // 空間の集計: 面ごとに（地図は面の形も）
  if (b?.spatial && b.group && (GROUPED.has(kind) || MAPS.has(kind))) {
    return spatialSql(data, b.group, b.spatial, measureName({ ...b, metric: "" }), spatialAgg(b.measure, b.of), MAPS.has(kind));
  }
  if (RECORDS.has(kind) || !b || (kind === "table" && !b.group) || (kind === "chart" && b.records)) return `SELECT * FROM ${t}`;
  const m = b.metric ? `指標(${JSON.stringify(b.metric)})` : measureSql(b.measure, b.of);
  const value = `${m} AS ${quoteName(measureName(b))}`;
  if (!b.group || !GROUPED.has(kind)) return `SELECT ${value} FROM ${t}`;
  const g = quoteName(b.group);
  const bin = binOf(b);
  const group = typeof bin === "number" ? `${widthSql(g, bin)} AS ${g}` : bin ? `${binSql(g, bin)} AS ${g}` : g;
  const split = kind === "chart" && b.split && b.split !== b.group ? quoteName(b.split) : "";
  // 並べ順: 部分（1 月・月曜…）と幅は元の値の順（ORDER BY の列は表の名前つき: 同じ名前の結果の列と取り違えない）、ほかのまとめ方は値の順、まとめなければ値の大きい順
  const own = `${t}.${g}`;
  const sorted = typeof bin === "number" ? widthOrder(own, bin) : bin ? binOrder(own, bin) ?? "1" : `${quoteName(measureName(b))} DESC`;
  const facet = kind === "chart" && b.facet && b.facet !== b.group && b.facet !== b.split ? quoteName(b.facet) : "";
  const more = [split, facet].filter(Boolean);
  const nth = more.map((_c, i) => `, ${i + 2}`).join("");
  return `SELECT ${[group, ...more, value].join(", ")} FROM ${t} GROUP BY 1${nth} ORDER BY ${sorted}${nth}`;
}

/** クロス集計表の問い（行も列も選んでいなければ問いなし）。 */
const crossText = (data: string, s: CrossSpec): string => (s.rows.length || s.cols.length ? crossSql(data, s) : "");

/** 前の期間と比べるパネルの、比べる相手（比べないなら undefined）。 */
export const compareOf = (p: Panel): CompareHow | undefined => (p.kind === "cross" ? (p.cross?.show === "diff" ? p.cross.how : undefined) : COMPARED.has(p.kind) ? p.compare : undefined);

/** 項目のまとめ方（日時のまとめ方か数の幅。なければ ""）。 */
export const binOf = (b: BuildSpec | null): Bin => (!b ? "" : b.time ? b.time : b.width && b.width > 0 ? b.width : "");

/** 時刻の軸に置けるまとめ方（日時の文字のまま: 分・時・日・週）。 */
const TIME_AXIS = new Set<TimeBin>(["minute", "hour", "day", "week"]);

/** 集計から作れるグラフの形（はじめが既定）。月・四半期・年は項目として並べる（棒が既定。折れ線・面・円も）。 */
export function buildKinds(b: BuildSpec): ChartKind[] {
  if (TIME_AXIS.has(b.time)) return ["line", "area", "bar", "heat"];
  if (PART_BINS.has(b.time)) return ["bar", "line", "area", "pie"];
  if (b.time) return ["bar", "line", "area", "pie"];
  if (binOf(b)) return ["bar", "line", "area"];
  return ["bar", "pie", "line", "area", "heat"];
}

/** 色分けできる形（系列を分ける）。 */
export const splits = (kind: ChartKind) => kind === "bar" || kind === "line" || kind === "area";

/** 集計に合うグラフ（選んだ形が合えばそのまま、合わなければ日・時ごとは折れ線、ほかは棒。色と凡例・見た目は残す）。 */
export function buildChart(b: BuildSpec, keep: NoteChart | null = null): NoteChart {
  const kinds = buildKinds(b);
  const kind = keep && kinds.includes(keep.kind) ? keep.kind : kinds[0];
  return {
    ...(keep?.colors ? { colors: keep.colors } : {}), ...(keep?.legend ? { legend: keep.legend } : {}), ...(keep?.opts ? { opts: keep.opts } : {}),
    kind, x: b.group, ys: [measureName(b)], color: splits(kind) ? b.split : "",
  };
}

/** データから作るパネルの題の見当（「種類ごとの件数」「件数」）。 */
export function buildTitle(kind: PanelKind, data: string, b: BuildSpec): string {
  if (MAPS.has(kind) || kind === "calendar") return data;
  if (kind === "chart" && b.records) return `${data}のグラフ`;
  if (kind === "details") return `${data}の詳細`;
  if (kind === "list" || (kind === "table" && !b.group)) return `${data}の一覧`;
  if (kind === "number" || kind === "gauge" || !b.group) return measureName(b);
  const bin = binOf(b);
  return `${b.group}${typeof bin === "number" ? `（幅 ${bin}）` : bin ? `（${binLabel(bin)}）` : ""}ごとの${measureName(b)}${kind === "chart" && b.facet ? `（${b.facet}${b.facet.endsWith("別") ? "ごと" : "別"}）` : ""}`;
}

/** データから項目・値を選んだパネル → SQL・グラフ・数値の列・題（題が空なら見当）を入れたもの。 */
export function builtPanel(p: Panel): Panel {
  if (p.kind === "cross" && p.data && p.cross) return { ...p, lang: "sql", pick: null, build: null, chart: null, text: crossText(p.data, p.cross), title: p.title.trim() ? p.title : crossTitle(p.cross) };
  if (!p.data || !p.build) return p;
  // 分けて並べる列も集計に入れる（空間の集計・足した形・カレンダーヒートでは分けない）
  const { facet: _was, ...plain } = p.build;
  const split = p.kind === "chart" && p.facet && !plain.spatial && !plain.records && plain.group && p.facet.column !== plain.group && FACET_KINDS.has(buildChart(plain, p.chart).kind) ? p.facet.column : "";
  const b: BuildSpec = split ? { ...plain, facet: split } : plain;
  return {
    ...p, lang: "sql", pick: null, build: b, text: buildSql(p.kind, p.data, b),
    // 記録をそのまま渡すグラフ（足した形）は、列の決め方をそのまま
    chart: p.kind === "chart" && !b.records ? buildChart(b, p.chart) : p.chart,
    number: p.kind === "number" ? { reference: "", unit: "", ...p.number, value: measureName(b) } : p.number,
    ...(p.kind === "gauge" ? { gauge: { ...(p.gauge ?? newGauge()), value: measureName(b), maxColumn: "" } } : {}),
    title: p.title.trim() ? p.title : buildTitle(p.kind, p.data, b),
  };
}

/** 条件「地域」の「位置」（値は IN_AOI と同じ並び、まわりの km は lo。位置のあるすべてのデータを絞る）か。 */
export const isAoiSelector = (s: SelectorSpec | null | undefined): boolean => s?.mode === "area" && s.by === "aoi";

/** 条件のパネルの候補・範囲を読む SQL（データの名前の表に。columns: データの列。撮像依頼の衛星の並びはシリーズ・種別の列も見る）。 */
export function selectorSql(data: string, s: SelectorSpec, columns: string[] = []): string {
  const t = quoteName(data);
  if (!s.column || isAoiSelector(s)) return "";
  const c = quoteName(s.column);
  if (s.mode === "list") return `SELECT ${c}, COUNT(*) AS "件数" FROM ${t} GROUP BY 1 ORDER BY 1`;
  // 分類のツリー: 種別と個体ごとの件数（個体の名前は名前の列から）。衛星: 値ごとの件数
  if (s.mode === "taxonomy") {
    const m = s.member ? quoteName(s.member) : "NULL";
    const n = s.member && s.memberName ? `MAX(${quoteName(s.memberName)})` : "NULL";
    return `SELECT ${c} AS "値", ${m} AS "個体", ${n} AS "名前", COUNT(*) AS "件数" FROM ${t} GROUP BY 1, 2`;
  }
  if (s.mode === "satellite") return satelliteCountSql(t, s.column, columns);
  if (s.mode === "area" || s.mode === "team" || (s.mode === "org" && s.by !== "holding")) return `SELECT ${c} AS "値", COUNT(*) AS "件数" FROM ${t} GROUP BY 1`;
  // 組織の持つもの: 分類のツリーと同じ（分類と個体ごとの件数。組織ごとの件数は木が数える）
  if (s.mode === "org") return `SELECT ${c} AS "値", ${s.member ? quoteName(s.member) : "NULL"} AS "個体", NULL AS "名前", COUNT(*) AS "件数" FROM ${t} GROUP BY 1, 2`;
  // イベント: 紐付けの列の値と、期間と範囲で見るなら日と形も
  if (s.mode === "event") {
    const link = s.by !== "period";
    const period = s.by !== "link" && s.time;
    const cols = [...(link ? [`${c} AS "値"`] : [`NULL AS "値"`]), ...(period ? [`substr(${quoteName(s.time!)}, 1, 10) AS "日"`, `${s.shape ? quoteName(s.shape) : "NULL"} AS "形"`] : [])];
    const groups = cols.map((_x, i) => i + 1).join(", ");
    return `SELECT ${cols.join(", ")}, COUNT(*) AS "件数" FROM ${t} GROUP BY ${groups}`;
  }
  const v = s.mode === "date" ? `substr(${c}, 1, 10)` : c;
  return `SELECT MIN(${v}) AS "最小", MAX(${v}) AS "最大" FROM ${t}`;
}

// ---- 共通の条件 --------------------------------------------------------------------------------------

/** パネルの問いが聞く :名前（SQL のみ。SPARQL は :名前 を接頭辞に使うので聞かない）。 */
export function panelParams(p: Panel): string[] {
  return p.lang !== "sql" ? [] : parameters(p.text);
}

/** 条件のパネルが入れる :名前。 */
export function selectorParams(p: Panel): string[] {
  const s = p.kind === "selector" ? p.selector : null;
  return s?.param ? [s.param, ...(s.param2 ? [s.param2] : [])] : [];
}

/** ダッシュボードの共通の条件（パネルの :名前 を出てくる順に。決めた値はそのまま）。 */
export function paramsOf(panels: Panel[], kept: Param[] = []): Param[] {
  const names: string[] = [];
  for (const p of withLayers(panels)) for (const n of [...panelParams(p), ...(p.pick ? [p.pick.param] : []), ...selectorParams(p)]) if (!names.includes(n)) names.push(n);
  return names.map((name) => ({ name, value: kept.find((k) => k.name === name)?.value ?? "" }));
}

/** 値が変わった :名前 を使うパネル（実行し直すもの）。 */
export function affected(panels: Panel[], names: string[]): Panel[] {
  const set = new Set(names);
  return withLayers(panels).filter((p) => panelParams(p).some((n) => set.has(n)));
}

// ---- 格子 -------------------------------------------------------------------------------------------

type Box = Pick<Panel, "x" | "y" | "w" | "h" | "dock" | "stack">;
/** 格子に並べないパネル（上の欄・左の欄に置いた条件、ほかのパネルに重ねたタブ）。 */
export const docked = (p: { dock?: Dock; stack?: string }) => Boolean(p.dock) || Boolean(p.stack);
export const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/**
 * 置いたパネルと重ならないよう下へずらし、上が空いている間だけ上げる（ほかのパネルを飛び越えては上げない。
 * 縦長のダッシュボードで、下に置いたパネルが上の空きへ飛んでいかないように）。
 */
function settle<T extends Box>(q: T, placed: Box[]): T {
  while (placed.some((o) => overlaps(o, q))) q.y += STEP;
  while (q.y > 0 && !placed.some((o) => overlaps(o, { ...q, y: q.y - STEP }))) q.y -= STEP;
  return q;
}

/** 上に詰める（上のパネルから順に、すぐ上が空いている間だけ上げる）。並びは上・左の順に。 */
export function compact<T extends Box>(panels: T[]): T[] {
  const sorted = panels.filter((p) => !docked(p)).sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: T[] = [];
  for (const p of sorted) {
    const w = Math.min(p.w, COLS);
    placed.push(settle({ ...p, x: Math.min(Math.max(0, p.x), COLS - w), w, y: Math.max(0, p.y) }, placed));
  }
  return [...placed.sort((a, b) => a.y - b.y || a.x - b.x), ...panels.filter(docked)];
}

/** 空いているところ（いちばん上・左）。 */
export function freeSpot(all: Box[], w: number, h: number): { x: number; y: number } {
  const panels = all.filter((p) => !docked(p));
  w = Math.min(COLS, Math.max(MIN_W, w));
  for (let y = 0; y < 10_000; y += STEP) for (let x = 0; x + w <= COLS; x += STEP) if (!panels.some((o) => overlaps(o, { x, y, w, h }))) return { x, y };
  return { x: 0, y: 0 };
}

/**
 * パネルを動かす・大きさを変える: 重なったほかのパネルを下へ押し、上に詰める。
 * 動かしたパネルは決めた位置に置く（ほかが上に詰まっても、その段より上には動かさない）。
 */
export function moveTo<T extends Panel>(panels: T[], id: string, box: Box): T[] {
  const me = panels.find((p) => p.id === id);
  if (!me) return panels;
  const w = Math.min(COLS, Math.max(MIN_W, snap(box.w)));
  const moved = { ...me, w, h: Math.max(MIN_H, snap(box.h)), x: Math.min(COLS - w, Math.max(0, snap(box.x))), y: Math.max(0, snap(box.y)) };
  const others = panels.filter((p) => p.id !== id && !docked(p)).sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: T[] = [moved];
  // ほかは上から順に、動かしたパネルと重なれば下へずらし、すぐ上が空いていれば上げる
  for (const o of others) placed.push(settle({ ...o }, placed));
  return [...placed.sort((a, b) => a.y - b.y || a.x - b.x), ...panels.filter((p) => p.id !== id && docked(p))];
}

/** 大きさを変えるとき、隣のパネルが譲る下限（列・段。もとからこれより小さいパネルは譲らない）。 */
export const GIVE_MIN = 2;

/**
 * 大きさを変える（右・下の辺を動かす。左・上の辺は resizeEdges）: 境目を動かす。
 * 右の辺: 同じ段にある右のパネルは左の辺を譲って細くなる（GIVE_MIN 列まで。それより先へは広げない）。
 *   縮めると、接していたパネルは空いた分だけ広がる（ほかと重ならないところまで）。
 * 下の辺: 下のパネルは上の辺を譲って低くなる（GIVE_MIN 段まで。その先は下へずらす）。
 *   縮めると、接していたパネルは空いた分だけ高くなる（ほかと重ならないところ・MAX_H 段まで）。
 * ほかのパネルは動かさない（上へも詰めない）。panels は押したときの並び（運んでいる間はいつもここから）。
 */
export function resizeTo<T extends Panel>(panels: T[], id: string, size: { w: number; h: number }): T[] {
  const me = panels.find((p) => p.id === id);
  if (!me || docked(me)) return panels;
  const { x, y } = me;
  const right0 = x + me.w;
  const bottom0 = y + me.h;
  const now = new Map<string, T>(panels.filter((p) => p.id !== id && !docked(p)).map((p) => [p.id, p]));
  const others = () => [...now.values()];
  const rowsMeet = (o: Box, top: number, bottom: number) => o.y < bottom && top < o.y + o.h;
  const colsMeet = (o: Box, left: number, right: number) => o.x < right && left < o.x + o.w;
  let w = Math.min(COLS - x, Math.max(Math.min(me.w, MIN_W), snap(size.w)));
  let h = Math.min(MAX_H, Math.max(MIN_H, snap(size.h)));
  // 空いているか（自分の新しい大きさとほかのパネルの今の位置に重ならない）
  const free = (b: Box, not: string) => !overlaps(b, { x, y, w, h }) && !others().some((o) => o.id !== not && overlaps(o, b));

  // 横（もとの段の範囲で）。右のパネルが譲れるところまでしか広げない
  const beside = others().filter((o) => o.x >= right0 && rowsMeet(o, y, bottom0));
  for (const o of beside) w = Math.min(w, o.x + o.w - Math.min(o.w, GIVE_MIN) - x);
  const right = x + w;
  const h0 = h;
  h = me.h; // 横を決める間は、もとの高さで重なりを見る
  for (const o of beside) {
    if (right > o.x) now.set(o.id, { ...o, x: right, w: o.x + o.w - right });
    else if (right < right0 && o.x === right0) {
      let left = o.x;
      while (left > right && free({ x: left - STEP, y: o.y, w: STEP, h: o.h }, o.id)) left -= STEP;
      if (left < o.x) now.set(o.id, { ...o, x: left, w: o.x + o.w - left });
    }
  }
  h = h0;

  // 縦（新しい幅の範囲で）。下のパネルは譲り、譲りきったら下へずらす
  const bottom = y + h;
  // 新しい下の辺が届いたパネルだけが譲る（上から順に。先に置いたパネルの下へ）
  const reached = others().filter((o) => o.y >= bottom0 && o.y < bottom && colsMeet(o, x, right)).sort((a, b) => a.y - b.y || a.x - b.x);
  const placed: Box[] = [{ x, y, w, h }];
  let pushed = false;
  for (const o of reached) {
    const floor = Math.max(o.y, ...placed.filter((p) => colsMeet(p, o.x, o.x + o.w) && p.y + p.h > o.y).map((p) => p.y + p.h));
    const keep = Math.min(o.h, GIVE_MIN);
    const top = Math.min(floor, o.y + o.h - keep);
    const next = top < floor ? { ...o, y: floor, h: keep } : { ...o, y: top, h: o.y + o.h - top };
    if (top < floor) pushed = true;
    now.set(o.id, next);
    placed.push(next);
  }
  if (bottom < bottom0) {
    // 縮めた: 下で接していたパネルは、空いた段へ上の辺を伸ばす
    for (const o of others().filter((q) => q.y === bottom0 && colsMeet(q, x, right0))) {
      let top = o.y;
      while (top > bottom && o.y + o.h - top < MAX_H && free({ x: o.x, y: top - STEP, w: o.w, h: STEP }, o.id)) top -= STEP;
      if (top < o.y) now.set(o.id, { ...o, y: top, h: o.y + o.h - top });
    }
  }
  // 下へずらしたパネルに重なるものは、さらに下へ（上へは詰めない）
  if (pushed) {
    const done = new Set(reached.map((o) => o.id));
    for (const o of others().filter((q) => !done.has(q.id)).sort((a, b) => a.y - b.y || a.x - b.x)) {
      const q = { ...o };
      while (placed.some((p) => overlaps(p, q))) q.y += STEP;
      placed.push(q);
      now.set(o.id, q);
    }
  }
  const mine = { ...me, w, h };
  const grid = [mine, ...others()].sort((a, b) => a.y - b.y || a.x - b.x);
  return [...grid, ...panels.filter((p) => p.id !== id && docked(p))];
}

/** 上の辺を動かす: 上のパネルは下の辺を譲る（GIVE_MIN 段まで。上へは押せないので、その先へは広げない）。縮めると、接していた上のパネルが空いた分だけ伸びる。 */
function moveTop<T extends Panel>(panels: T[], id: string, to: number): T[] {
  const me = panels.find((p) => p.id === id);
  if (!me || docked(me)) return panels;
  const bottom = me.y + me.h;
  const over = panels.filter((o) => o.id !== id && !docked(o) && o.y + o.h <= me.y && o.x < me.x + me.w && me.x < o.x + o.w);
  let top = Math.min(bottom - Math.min(me.h, MIN_H), Math.max(0, bottom - MAX_H, snap(to)));
  for (const o of over) top = Math.max(top, o.y + Math.min(o.h, GIVE_MIN));
  const mine = { ...me, y: top, h: bottom - top };
  const now = new Map<string, T>(panels.map((p) => [p.id, p.id === id ? mine : p]));
  for (const o of over) {
    if (o.y + o.h > top) now.set(o.id, { ...o, h: top - o.y });
    else if (o.y + o.h === me.y && top > me.y) {
      let end = me.y;
      const free = (b: Box) => ![...now.values()].some((q) => q.id !== o.id && !docked(q) && overlaps(q, b));
      while (end < top && end - o.y < MAX_H && free({ x: o.x, y: end, w: o.w, h: STEP })) end += STEP;
      if (end > me.y) now.set(o.id, { ...o, h: end - o.y });
    }
  }
  return [...now.values()];
}

/** 動かす辺（列・段の位置。決めた辺だけ）。 */
export interface Edges { left?: number; right?: number; top?: number; bottom?: number }

/** どの辺・角からでも大きさを変える（右・下は resizeTo、左は左右を裏返した resizeTo、上は moveTop）。 */
export function resizeEdges<T extends Panel>(panels: T[], id: string, e: Edges): T[] {
  const me = panels.find((p) => p.id === id);
  if (!me || docked(me)) return panels;
  const h = e.bottom === undefined ? me.h : e.bottom - me.y;
  const flip = (ps: T[]) => ps.map((p) => (docked(p) ? p : { ...p, x: COLS - p.x - p.w }));
  let out = panels;
  if (e.left !== undefined) out = flip(resizeTo(flip(panels), id, { w: me.x + me.w - e.left, h }));
  else if (e.right !== undefined || e.bottom !== undefined) out = resizeTo(panels, id, { w: e.right === undefined ? me.w : e.right - me.x, h });
  if (e.top !== undefined) out = moveTop(out, id, e.top);
  return [...out.filter((p) => !docked(p)).sort((a, b) => a.y - b.y || a.x - b.x), ...out.filter(docked)];
}

/** 幅・高さを数で決める（右の辺から。右に広げられない分は左へ）。 */
export function resizeBy<T extends Panel>(panels: T[], id: string, size: { w?: number; h?: number }): T[] {
  const me = panels.find((p) => p.id === id);
  if (!me || docked(me)) return panels;
  let out = resizeTo(panels, id, { w: size.w ?? me.w, h: size.h ?? me.h });
  const got = out.find((p) => p.id === id)!;
  if (size.w !== undefined && got.w < snap(size.w)) out = resizeEdges(out, id, { left: got.x - (snap(size.w) - got.w) });
  return out;
}

/** 格子の高さ（段）。 */
export const gridRows = (panels: Box[]) => panels.reduce((m, p) => (docked(p) ? m : Math.max(m, p.y + p.h)), 0);

/**
 * 1 段の高さ（px）。scroll は決まった高さ。fit は、見えている高さ room に rows 段がちょうど収まる高さ
 * （MIN_ROW_PX より小さくなるときは MIN_ROW_PX にして縦にスクロール）。
 */
export function rowPx(mode: HeightMode, room: number, rows: number, size: BoardSize = {}): number {
  if (mode !== "fit" || !(room > 0)) return size.row ?? ROW_PX;
  const gap = size.gap ?? GAP_PX;
  const n = Math.max(1, rows);
  return Math.max(MIN_ROW_PX, Math.floor((room - gap * (n - 1)) / n));
}

/** 縦の位置（段）→ px（上の端と高さ。刻みの途中は px に丸め、上下のパネルの間はいつも gap）。 */
export function spanPx(y: number, h: number, px: number, gap: number): { top: number; height: number } {
  const unit = px + gap;
  const top = Math.round(y * unit);
  return { top, height: Math.max(0, Math.round((y + h) * unit) - gap - top) };
}

// ---- 分析ノート・結果から ---------------------------------------------------------------------------

/** 結果から思いつくパネルの題（「活動ごとの件数」など。思いつかなければ ""）。 */
export function titleFor(columns: string[], rows: unknown[][], chart?: NoteChart | null): string {
  if (chart?.x) return `${chart.x}ごとの${chart.ys[0] || "件数"}`;
  const first = rows[0] ?? [];
  const isNum = (i: number) => typeof first[i] === "number";
  if (columns.length === 2 && !isNum(0) && isNum(1)) return `${columns[0]}ごとの${columns[1]}`;
  if (columns.length === 1 && rows.length === 1 && isNum(0)) return columns[0];
  return "";
}

/** 分析ノートの項目 → パネル（見せ方が表・グラフ・地図のまま。位置は呼ぶ側で決める）。 */
export function panelFromEntry(e: NoteEntry, id: string): Panel {
  const kind: PanelKind = e.view === "map" ? "map" : e.view === "chart" ? "chart" : "table";
  const [w, h] = DEFAULT_SIZE[kind];
  return { id, kind, title: e.title, x: 0, y: 0, w, h, lang: e.lang, text: e.text, chart: e.chart, map: e.map.map((x) => named(x, e.title)), number: null, body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null };
}

// ---- アドレス ----------------------------------------------------------------------------------------

/** ページのアドレスの #dashboard/<ID>?名前=値（MIKAGE が共有のリンクから送り直す形）。 */
export function parseHash(hash: string): { id: string; values: Record<string, string> } | null {
  const m = /^#dashboard\/([A-Za-z0-9_-]{1,64})(?:\?(.*))?$/.exec(hash);
  if (!m) return null;
  const values: Record<string, string> = {};
  if (m[2]) for (const [k, v] of new URLSearchParams(m[2])) if (isParamName(k)) values[k] = v;
  return { id: m[1], values };
}

/** ページの中のアドレス（このページで開き直すとき）。 */
export function hashOf(id: string, values: Record<string, string> = {}): string {
  const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v !== "")).toString();
  return `#dashboard/${id}${q ? `?${q}` : ""}`;
}

/** 共有のリンク（どの PC でも、MIKAGE が動いていれば開く）。 */
export function shareUrl(id: string, port: number = DEFAULT_PORT, values: Record<string, string> = {}): string {
  const q = new URLSearchParams(Object.entries(values).filter(([, v]) => v !== "")).toString();
  return `http://127.0.0.1:${port}/dashboard/${encodeURIComponent(id)}${q ? `?${q}` : ""}`;
}

/** 設定ファイルの analysisPort（なければ既定）。 */
export function portOf(config: unknown): number {
  const p = isObj(config) ? config.analysisPort : undefined;
  return typeof p === "number" && Number.isInteger(p) && p >= 1024 && p <= 65535 ? p : DEFAULT_PORT;
}

/** 保存する JSON の値（MIKAGE に送る）。 */
export function layoutValue(l: Layout): Layout {
  return {
    format: l.cap ? CAPPED_FORMAT : DASH_FORMAT, version: DASH_VERSION, refresh: l.refresh, height: l.height, ...(boardSizeOf(l.size) ? { size: boardSizeOf(l.size) } : {}), ...(lookOf(l.look, true) ? { look: lookOf(l.look, true) } : {}), params: l.params, data: l.data, links: l.links, panels: compact(fixStacks(l.panels)),
    ...(l.theme ? { theme: l.theme } : {}), ...(l.splash?.trim() ? { splash: l.splash } : {}),
    ...(l.period ? { period: l.period } : {}), ...(l.bookmarks?.length ? { bookmarks: l.bookmarks } : {}),
    ...(l.metrics?.length ? { metrics: l.metrics } : {}),
    ...(l.alerts?.length ? { alerts: l.alerts.filter((a) => l.panels.some((p) => p.id === a.panel)) } : {}),
    ...(l.timebar ? { timebar: l.timebar } : {}), ...(l.clockBar ? { clockBar: true as const } : {}), ...(l.use ? { use: l.use } : {}),
    ...(l.webMaps?.length ? { webMaps: l.webMaps } : {}), ...(skyStepsOf(l.sky) ? { sky: skyStepsOf(l.sky) } : {}),
    ...(l.level ? { level: l.level } : {}), ...(l.cap ? { cap: l.cap } : {}),
  };
}

/** 同じ答えか（列と行の値）。 */
export function sameAnswer(a: { columns: string[]; rows: unknown[][] }, b: { columns: string[]; rows: unknown[][] }): boolean {
  if (a === b) return true;
  if (a.columns.length !== b.columns.length || a.rows.length !== b.rows.length) return false;
  if (a.columns.some((c, i) => c !== b.columns[i])) return false;
  for (let i = 0; i < a.rows.length; i++) {
    const x = a.rows[i];
    const y = b.rows[i];
    if (x.length !== y.length) return false;
    for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false;
  }
  return true;
}
