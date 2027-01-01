// ダッシュボードの表示の部品（MIKAGE にある表示をダッシュボードで: 撮像の機会・画像を見る・対象物の流れ・分担の状況 …。
// 設計 https://claude.ai/artifact/MPgqU5GP6bq2HtiNpbFUCk、tsudo 2026-12-20「ほな全部作って」）。見るだけで、書かない。
// パネルの種類は 1 つ（view。p.view = {part, column?, opts?}）。部品はこの一覧に 1 行ずつ。
// ページだけで出せる部品（計算をこのページでするもの）と、MIKAGE の表示の窓口（mikage/view/<部品>/…。QGIS_SKYWATCH の
// mikage/core/dash_views）に聞く部品（QGIS で今開いているもの・MIKAGE が画像のファイルから作る絵・CORS のないファイルなど）がある。
// 窓口の絵（タイル・切り出し）はブラウザに残らない（no-store）。ページはメモリだけに持つ（viewBlob → URL.createObjectURL）。
//
// 部品を足すとき（1 部品 1 行ずつ、自分の見出しの下に）:
//   ページ: このファイルの VIEW_PARTS に 1 行、ViewPanels.tsx の BODIES に 1 行（later で、使うときに読む。本体は views/<名前>.tsx）、
//           見え方の編集欄があれば FIELDS に 1 行、アイコンは VIEW_ICONS に 1 行
//   MIKAGE（mikage: true の部品）: core/dash_views/<名前>.py と、core/dash_views/__init__.py の PARTS に 1 行。
//           QGIS にしかないものは ui/dash_views_web.py の LOOKS に 1 行（部品からは ask.qgis）
//   見え方（opts）は部品が自分で読む（model.ts は JSON として大きさだけ確かめる）。既存の地図の描き方・グラフの形に
//   足すほうが自然なもの（地図に重ねる絵・新しいグラフ）は、ここではなくそちらに足す。
// DOM なし（単体テストが読む）。
import { effect, signal } from "@preact/signals-react";
import { limit, sentCap } from "../core/limit";
import { READING_MS, stillReading, windowFetch, windowJson } from "../core/mikage";
import { imageTarget, obsTarget, type InputTarget, requestTarget } from "./inputs";

/** 頼みが通らなかったとき（MIKAGE の理由をそのまま）。 */
export class ViewError extends Error {}

const BASE = "mikage/view/";

/** 部品の分け方（「パネルを追加 ▸ MIKAGE の表示」の見出し。この順）。 */
export type ViewGroup = "link" | "plan" | "image" | "obs" | "general";
export const VIEW_GROUPS: [ViewGroup, string][] = [
  ["link", "MIKAGE との連携"], ["plan", "撮像計画"], ["image", "画像と地図"], ["obs", "観測記録と基礎情報"], ["general", "表示方法"],
];

/** 表示の部品。 */
export interface ViewPart {
  /** 部品の名前（パネルの view.part。MIKAGE に聞く部品は mikage/view/<id>/… も）。英小文字・数字・_。 */
  id: string;
  label: string;
  /** 「パネルを追加」の説明。 */
  hint: string;
  group: ViewGroup;
  /** 既定の大きさ（列・段）。 */
  size: [number, number];
  /** MIKAGE の表示の窓口に聞く（MIKAGE から開いたときだけ出す）。false はページだけで出せる。 */
  mikage: boolean;
  /** 対象（ほかのパネルで選ぶもの。入力の部品と同じ: inputs.ts の imageTarget など）。null はなし。 */
  target: InputTarget | null;
}

/** 対象の言葉 → データの名前（「AI の検出」→「AIの検出」。名前に使えない字が残ると、保存して開き直したときにデータが落ちる）。 */
export const dataNameOf = (word: string) => word.replace(/[^\p{L}\p{M}\p{N}_]/gu, "");

/** 部品（1 行 1 部品。並びは見出しごとに「パネルを追加 ▸ MIKAGE の表示」の順）。 */
export const VIEW_PARTS: ViewPart[] = [
  // MIKAGE とのつながり（連動・分担・通知・接続）
  { id: "follow", label: "MIKAGE と連動", hint: "MIKAGE で開いた画像・観測記録で選択した記録・QGIS の地図の範囲に、このダッシュボードの選択と地図のパネルが追従（手元用）", group: "link", size: [4, 4], mikage: true, target: { ...imageTarget(1), scope: true, optional: true } },
  { id: "connections", label: "接続の状態", hint: "設定ファイルの表ごとに、接続の状態（正常・遅延・停止）と最終更新を表示（レイヤーの情報のみを一定間隔で確認。状態の悪い表が上。大画面向け）", group: "link", size: [6, 7], mikage: false, target: null },
  { id: "assignments", label: "分担の状況", hint: "人ごとの担当の画像・状態（作業中・保留・完了）・記録の数と、画像ごとの担当者を表示。保留が長いものが先頭（分担の表。押すとその人・画像で絞り込み）", group: "obs", size: [6, 8], mikage: false, target: { word: "分担", kind: "TBL_ASSIGNMENT", role: "imageId", guesses: ["IMAGE_ID"], most: 1, scope: true, optional: true } },
  { id: "notices", label: "通知の流れ", hint: "通報・建物の状態の変化・撮像依頼の承認・撮像の予定・新着画像・ダッシュボードのコメントと公開の申請を新しい順に 1 本の流れで表示。最後に見た時刻より新しいものに印（表は一定間隔で読み込み。大画面向け）", group: "link", size: [5, 9], mikage: false, target: null },

  // 撮像計画
  { id: "plan_access", label: "撮像の機会", hint: "地点・地域のこの先 N 日の撮像可能な回を、衛星 × 時刻の帯と一覧で表示（MIKAGE の撮像計画と同じ計算）。押すと撮像範囲を地図に表示", group: "plan", size: [8, 9], mikage: false, target: { word: "関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID", "AREA_ID"], most: 20, names: ["NAME", "地名", "PLACE_NAME", "AREA_NAME"], optional: true } },
  { id: "next_shot", label: "次に撮れる日", hint: "関心地域ごとに、次に撮れるまでの時間を光学（雲を考慮）・SAR に分けて表示。地図を待ち時間の長さで色分け", group: "plan", size: [6, 9], mikage: false, target: { word: "関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID", "AREA_ID"], most: 5000, optional: true, scope: true } },
  { id: "delivery_trial", label: "入手時間の試算", hint: "衛星ごとの使用可能な地上局・受信・処理の工程と、撮像した画像が画像カタログに登録されるまでの時間を帯で表示。地上局のチェックを外すと、その局なしで計算（MIKAGE の「入手時間の試算」と同じ計算）。対象は関心地域か、地図で指定した点・描いた範囲", group: "plan", size: [12, 11], mikage: false, target: { word: "関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID", "AREA_ID"], most: 20, names: ["NAME", "地名", "PLACE_NAME", "AREA_NAME"], optional: true } },
  { id: "sat_pass", label: "衛星パス", hint: "衛星の地上軌跡と撮像可能な範囲（最小〜最大のオフナディア角）を地図に表示。時点の前後・期間を設定可能。ページの時刻に連動（初期状態は現在に追従）、‹ › で時刻を移動（MIKAGE の衛星パスと同じ計算）。他のパネルで選択した衛星を表示", group: "plan", size: [6, 7], mikage: false, target: { word: "衛星", kind: "TBL_SATELLITE", role: "name", guesses: ["SAT_NAME", "衛星"], most: 30, optional: true } },
  { id: "sky", label: "天空図", hint: "見通しの対象から見た空（上が北・中心が真上）に、窓（点が見える方向）と期間の撮像機会（窓に入る回・外の回）を表示。MIKAGE の見通しと同じ計算（MIKAGE が計算）", group: "plan", size: [7, 8], mikage: true, target: { word: "見通しの対象", kind: "TBL_SIGHT_TARGET", role: "id", guesses: ["TARGET_ID"], most: 1, optional: false, names: ["TARGET_NAME"] } },
  { id: "limit_sim", label: "上限シミュレーション", hint: "システムの 1 日の上限・使用するシステムを変更したときの、今後の枠超過・次のシステムへの回送・期限切れの件数を試算（MIKAGE の「上限シミュレーション」と同じ計算。台帳への書き込みなし）。期限切れの依頼を押すと選択", group: "plan", size: [10, 11], mikage: false, target: requestTarget(5000, { scope: true }) },
  { id: "hard_requests", label: "撮れそうにない依頼", hint: "期間内1回の依頼ごとに、期限までに採用される見込みを表示（設定の上限で期限まで試算）。期限切れになる依頼を赤で先頭に表示。押すと選択（内容は「撮像依頼の詳細」に表示）。他のパネルの選択で絞り込み", group: "plan", size: [7, 10], mikage: false, target: requestTarget(5000, { scope: true }) },
  { id: "cloud_map", label: "雲量マップ", hint: "地図・3D マップのパネルに、雲量の予報を元の格子（0.25° など）のまま色で重ねて表示。ページの時刻に連動（初期状態は現在に追従。前後の予報から内挿。連動はパネルのメニューで解除可能）。スライダー・前後・再生・「今」で時刻を移動（予報ファイルは MIKAGE から開いたときのみ使用可能）", group: "plan", size: [4, 4], mikage: false, target: null },

  // 画像と地図
  { id: "image_view", label: "画像を見る", hint: "選択した画像（QGIS で開いている画像も可）を地図に表示。MIKAGE の画像補正・2 時期のスワイプ・押した点（範囲）のスペクトルのグラフ・影から高さ（MIKAGE が GDAL で読み込み。NITF・SICD にも対応）", group: "image", size: [9, 12], mikage: true, target: { ...imageTarget(50), optional: true } },
  { id: "ai_results", label: "AI 結果", hint: "AI の検出を画像ごと（数・確信度の分布）、観測記録との照合（一致・見逃し・誤検出、PR カーブ）、モデルごとの適合率・再現率・F1 の推移で表示（MIKAGE の AI 検出の精度評価と同じ規則）", group: "image", size: [7, 8], mikage: false, target: { word: "AI の検出", kind: "TBL_AI_RESULT", role: "id", guesses: ["RESULT_ID"], most: 100000, scope: true } },
  { id: "moving", label: "移動体（AIS・ADS-B）", hint: "設定ファイルのフィードの船舶・航空機をライブで地図に表示（向きに合わせて回転する記号と航跡）。履歴ファイル（CSV・GeoJSON）は時刻を移動して表示。他のパネルで選択した画像の範囲と撮像時刻に合わせて表示（MIKAGE の「移動体（AIS・ADS-B）」と同じ読み込み方法。CORS で読み込めない定期取得は MIKAGE が中継）", group: "image", size: [8, 9], mikage: true, target: { ...imageTarget(1), optional: true } },
  { id: "building_3d", label: "建物の立体", hint: "他のパネルで選択した建物とその周辺の建物を立体で表示（回転・拡大、10 m の格子、LOD3 など 3D の表の詳細な形にも対応）。変更記録があれば変更の前と後を並べて表示（形の規則は MIKAGE の「建物」の「立体」と同じ）", group: "image", size: [7, 9], mikage: false, target: { word: "建物", kind: "TBL_BUILDING", role: "id", guesses: ["BUILDING_ID"], most: 1 } },

  // 観測記録と基礎情報
  { id: "obs_flow", label: "対象物の流れ", hint: "選択した個体・対象物の記録を撮像日時の順に、画像から切り出した小さな絵で表示（枠の色は在・消失・不在・不可）。押すとその記録を選択（MIKAGE が画像を GDAL で読み込んで切り出し、画像補正を適用）", group: "obs", size: [9, 6], mikage: true, target: { ...obsTarget(5000), scope: true, optional: true } },
  { id: "teach_export", label: "AI教師データの書き出し", hint: "観測記録のある画像の一覧から画像を選択し、画像ごとの GeoJSON（画像ファイルの画素での枠。QGIS の「観測記録をピクセル座標で書き出す」と同じ内容）を ZIP で保存。一覧は他のパネルの選択（分類・衛星など）で絞り込み。書き出しの対象は画像の記録すべて", group: "obs", size: [7, 9], mikage: true, target: { ...obsTarget(1), scope: true, optional: true } },

  // 見せ方
  { id: "talk", label: "ミカゲと話す", hint: "質問を入力すると MIKAGE の生成 AI が表から回答（数・表・グラフ）。回答はパネルとして追加可能（MIKAGE の生成 AI の設定が必要）", group: "general", size: [6, 9], mikage: false, target: null },
  { id: "spatial", label: "空間・時空間の分析", hint: "データの行で、「SQL・地図」の「分析」の 7 つ（ホットスポット・エマージング・共起・ノックス・K 関数・マンテル）を計算。期間・他のパネルの選択で絞り込んだ行で再計算し、格子・組・ますを押すとその行を選択して他のパネルを絞り込み", group: "general", size: [6, 8], mikage: false, target: null },
  { id: "network", label: "ネットワーク図", hint: "データの列の値を点、同じ行の値どうしを線にした図（個体と画像・依頼と衛星など）。点を押すとその行を選択して他のパネルを絞り込み。他の選択による絞り込み・強調にも対応", group: "general", size: [6, 8], mikage: false, target: null },
  { id: "clock", label: "時計", hint: "アナログかデジタルの時計。都市・時間帯を追加すると世界時計として表示（12 個まで。時差・日付・昼夜の色、夏時間は自動。時刻はこの PC の時計）", group: "general", size: [4, 4], mikage: false, target: null },
  { id: "factors", label: "増減の要因", hint: "件数・合計が前の期間から増えた・減った理由を、地名・種別・衛星・曜日などの列に分けて表示（内訳が最も変化した列を自動で選択）。行を押すとその中の要因を表示。値の右クリックの「増減の要因を表示」からも追加可能", group: "general", size: [8, 8], mikage: false, target: null },
];

export const viewPart = (id: string | undefined): ViewPart | null => VIEW_PARTS.find((x) => x.id === id) ?? null;

/** 「パネルを追加」に出す部品（見出しの順）。MIKAGE に聞く部品は、MIKAGE から開いて表示の窓口があるときだけ。 */
export function offeredViews(windowOn: boolean, parts: ViewPart[] = VIEW_PARTS): { group: ViewGroup; label: string; parts: ViewPart[] }[] {
  return VIEW_GROUPS.map(([group, label]) => ({ group, label, parts: parts.filter((x) => x.group === group && (windowOn || !x.mikage)) })).filter((g) => g.parts.length);
}

// ---- 表示の窓口 --------------------------------------------------------------------------------------

/** 部品の今の様子（GET mikage/view/state の parts の 1 つ。ほかの値は部品ごと）。 */
export interface ViewPartState {
  label: string;
  ok: boolean;
  why: string;
  /** 表示の上限を超えるものを 1 件ごとに除けるか（除けない部品は、上限のある頼みを断る）。 */
  capped?: boolean;
  [key: string]: unknown;
}

export interface ViewState {
  /** 何も出せない理由（"" は出せる）。 */
  problem: string;
  parts: Record<string, ViewPartState>;
}

/** 窓口のアドレスの問い（値が null・undefined・"" の名前は付けない）。 */
export type ViewQuery = Record<string, string | number | boolean | null | undefined>;

/** 部品の窓口のアドレス（mikage/view/<part>/<path>?<query>。ページからの相対）。 */
export function viewUrl(part: string, path: string, query: ViewQuery = {}): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return `${BASE}${encodeURIComponent(part)}/${path.replace(/^\/+/, "")}${s ? `?${s}` : ""}`;
}

const fail = (m: string) => new ViewError(m);

/** 部品への頼み（body なしは GET、ありは POST）: JSON の答え。 */
export function viewCall<T>(part: string, path: string, body?: unknown, query: ViewQuery = {}): Promise<T> {
  return windowJson<T>(viewUrl(part, path, query), body, fail);
}

/** 部品の絵（GET。タイル・切り出し）: Blob（ブラウザには残らない。表示は URL.createObjectURL、要らなくなったら revoke）。 */
export async function viewBlob(part: string, path: string, query: ViewQuery = {}): Promise<Blob> {
  return (await windowFetch(viewUrl(part, path, query), undefined, fail)).blob();
}

/** 表示の窓口の様子（開いたときに 1 回。MIKAGE に聞く部品のパネルが読む）。 */
export const viewState = signal<ViewState | null>(null);
export const viewStateError = signal("");
let asking: Promise<void> | null = null;
let round = 0;

export function loadViewState(force = false): Promise<void> {
  if (asking && !force) return asking;
  if (viewState.peek() && !force) return Promise.resolve();
  const mine = ++round;
  asking = (async () => {
    try {
      const cap = sentCap(limit.peek());
      const got = await windowJson<ViewState>(`${BASE}state${cap ? `?cap=${encodeURIComponent(cap)}` : ""}`, undefined, fail);
      if (mine !== round) return;
      viewState.value = got;
      viewStateError.value = "";
      if (stillReading(got.problem)) setTimeout(() => { if (mine === round) void loadViewState(true); }, READING_MS);
    } catch (e) {
      if (mine === round) viewStateError.value = (e as Error).message;
    } finally {
      if (mine === round) asking = null;
    }
  })();
  return asking;
}

// 表示の上限が変わったら、前の上限で聞いた様子は使わない（出ている部品のパネルが聞き直す）
let askedCap = "";
effect(() => {
  const cap = sentCap(limit.value);
  if (cap === askedCap) return;
  askedCap = cap;
  round++;
  asking = null;
  viewState.value = null;
  viewStateError.value = "";
});
