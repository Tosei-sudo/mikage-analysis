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
import { windowFetch, windowJson } from "../core/mikage";
import { imageTarget, obsTarget, type InputTarget, requestTarget } from "./inputs";

/** 頼みが通らなかったとき（MIKAGE の理由をそのまま）。 */
export class ViewError extends Error {}

const BASE = "mikage/view/";

/** 部品の分け方（「パネルを追加 ▸ MIKAGE の表示」の見出し。この順）。 */
export type ViewGroup = "link" | "plan" | "image" | "obs" | "general";
export const VIEW_GROUPS: [ViewGroup, string][] = [
  ["link", "MIKAGE とのつながり"], ["plan", "撮像計画"], ["image", "画像と地図"], ["obs", "観測記録と基礎情報"], ["general", "見せ方"],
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
  { id: "follow", label: "MIKAGE と連動", hint: "MIKAGE で開いた画像・観測記録で選んだ記録・QGIS の地図の範囲に、このダッシュボードの選択と地図のパネルが付いてくる（手元用）", group: "link", size: [4, 4], mikage: true, target: { ...imageTarget(1), scope: true, optional: true } },
  { id: "connections", label: "接続の状態", hint: "設定ファイルの表ごとに、つながる・遅い・止まっている・最後の更新（レイヤーの情報だけを決めた間隔で確認。悪いものが上。大画面向け）", group: "link", size: [6, 7], mikage: false, target: null },
  { id: "assignments", label: "分担の状況", hint: "人ごとの担当の画像・状態（作業中・保留・完了）・記録の数と、画像ごとのだれ。保留が長いものが先（分担の表。押すとその人・画像で絞る）", group: "obs", size: [6, 8], mikage: false, target: { word: "分担", kind: "TBL_ASSIGNMENT", role: "imageId", guesses: ["IMAGE_ID"], most: 1, scope: true, optional: true } },
  { id: "notices", label: "通知の流れ", hint: "通報・建物の状態の変化・撮像依頼の承認・撮像の予定・新着画像・ダッシュボードのコメントと公開の申請を新しい順に 1 本の流れに。最後に見た時刻より新しいものに印（表は決めた間隔で読む。大画面向け）", group: "link", size: [5, 9], mikage: false, target: null },

  // 撮像計画
  { id: "plan_access", label: "撮像の機会", hint: "地点・地域のこの先 N 日に撮れる回を、衛星 × 時刻の帯と一覧で（MIKAGE の撮像計画と同じ計算）。押すと撮像範囲を地図に", group: "plan", size: [8, 9], mikage: false, target: { word: "関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID", "AREA_ID"], most: 20, names: ["NAME", "地名", "PLACE_NAME", "AREA_NAME"], optional: true } },
  { id: "next_shot", label: "次に撮れる日", hint: "関心地域ごとに、次に撮れるまでの時間を光学（雲を見込む）・SAR に分けて。地図を待ちの長さで色分け", group: "plan", size: [6, 9], mikage: false, target: { word: "関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID", "AREA_ID"], most: 5000, optional: true, scope: true } },
  { id: "delivery_trial", label: "入手時間の試算", hint: "衛星ごとの使える地上局・受信・処理の工程と、撮った画像が画像カタログに登録されるまでの時間を帯で。地上局のチェックを外すと、その局なしで計算（MIKAGE の「入手時間の試算」と同じ計算）。対象は関心地域か、地図で置いた点・描いた範囲", group: "plan", size: [12, 11], mikage: false, target: { word: "関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID", "AREA_ID"], most: 20, names: ["NAME", "地名", "PLACE_NAME", "AREA_NAME"], optional: true } },
  { id: "sat_pass", label: "衛星パス", hint: "衛星の地上軌跡と撮像可能な範囲（最小〜最大のオフナディア角）を地図に。時点の前後・期間、ページの時刻に連動（はじめは今に追従）、‹ › で時刻を送る（MIKAGE の衛星パスと同じ計算）。ほかのパネルで選んだ衛星を描く", group: "plan", size: [6, 7], mikage: false, target: { word: "衛星", kind: "TBL_SATELLITE", role: "name", guesses: ["SAT_NAME", "衛星"], most: 30, optional: true } },
  { id: "sky", label: "天空図", hint: "見通しの対象から見た空（上が北・中心が真上）に、窓（点が見える方向）と期間の撮像機会（窓に入る回・外の回）を。MIKAGE の見通しと同じ計算（MIKAGE が計算）", group: "plan", size: [7, 8], mikage: true, target: { word: "見通しの対象", kind: "TBL_SIGHT_TARGET", role: "id", guesses: ["TARGET_ID"], most: 1, optional: false, names: ["TARGET_NAME"] } },
  { id: "limit_sim", label: "上限シミュレーション", hint: "システムの 1 日の上限・使うシステムを変えると、今後の日に枠超過・次のシステムへ回送・期限切れが何件か（MIKAGE の「上限シミュレーション」と同じ計算。台帳には書かない）。期限切れの依頼を押すと選択", group: "plan", size: [10, 11], mikage: false, target: requestTarget(5000, { scope: true }) },
  { id: "hard_requests", label: "撮れそうにない依頼", hint: "期間内1回の依頼ごとに、期限までに採用になる見込み（設定の上限で期限まで試算）。期限切れになる依頼を赤で先頭に。押すと選択（撮像依頼の詳細で直す）。ほかのパネルの選択で絞る", group: "plan", size: [7, 10], mikage: false, target: requestTarget(5000, { scope: true }) },
  { id: "cloud_map", label: "雲量マップ", hint: "地図・3D マップのパネルに、雲量の予報を元の格子（0.25° など）のまま色で重ねる。ページの時刻に連動（はじめは今に追従。前後の予報から内挿。パネルのメニューで外せる）。スライダー・前後・再生・今で時刻を送る（予報ファイルは MIKAGE から開いたとき）", group: "plan", size: [4, 4], mikage: false, target: null },

  // 画像と地図
  { id: "image_view", label: "画像を見る", hint: "選んだ画像（QGIS で開いている画像も）を地図に。MIKAGE の画像補正・2 時期のスワイプ・押した点（範囲）のスペクトルのグラフ・影から高さ（MIKAGE が GDAL で読む。NITF・SICD も）", group: "image", size: [9, 12], mikage: true, target: { ...imageTarget(50), optional: true } },
  { id: "ai_results", label: "AI 結果", hint: "AI の検出を画像ごと（数・確信度の分布）、観測記録との照合（一致・見逃し・誤検出、PR カーブ）、モデルごとの適合率・再現率・F1 の推移で見る（MIKAGE の AI 検出の精度評価と同じ決め方）", group: "image", size: [7, 8], mikage: false, target: { word: "AI の検出", kind: "TBL_AI_RESULT", role: "id", guesses: ["RESULT_ID"], most: 100000, scope: true } },
  { id: "moving", label: "移動体（AIS・ADS-B）", hint: "設定ファイルのフィードの船舶・航空機をライブで地図に（向きで回る記号と航跡）。履歴ファイル（CSV・GeoJSON）は時刻を送って見る。ほかのパネルで選んだ画像の範囲と撮像時刻に合わせる（MIKAGE の「移動体（AIS・ADS-B）」と同じ読み方。CORS で読めない定期取得は MIKAGE が中継）", group: "image", size: [8, 9], mikage: true, target: { ...imageTarget(1), optional: true } },
  { id: "building_3d", label: "建物の立体", hint: "ほかのパネルで選んだ建物とその周りの建物を立体で（回す・寄る、10 m の格子、LOD3 など 3D の表の詳しい形も）。変更記録があれば変更の前と後を並べる（MIKAGE の「建物」の「立体」と同じ形の決め方）", group: "image", size: [7, 9], mikage: false, target: { word: "建物", kind: "TBL_BUILDING", role: "id", guesses: ["BUILDING_ID"], most: 1 } },

  // 観測記録と基礎情報
  { id: "obs_flow", label: "対象物の流れ", hint: "選んだ個体・対象物の記録を撮像日時の順に、画像から切り出した小さな絵で（枠の色は在・消失・不在・不可）。押すとその記録を選ぶ（MIKAGE が画像を GDAL で読んで切り出し、画像補正をかける）", group: "obs", size: [9, 6], mikage: true, target: { ...obsTarget(5000), scope: true, optional: true } },
  { id: "teach_export", label: "AI教師データの書き出し", hint: "観測記録のある画像の一覧から画像を選び、画像ごとの GeoJSON（画像ファイルの画素での枠。QGIS の「観測記録をピクセル座標で書き出す」と同じ中身）を ZIP で保存。一覧はほかのパネルの選択（分類・衛星など）で絞る。書くのは画像の記録すべて", group: "obs", size: [7, 9], mikage: true, target: { ...obsTarget(1), scope: true, optional: true } },

  // 見せ方
  { id: "talk", label: "ミカゲと話す", hint: "質問を打つと MIKAGE の生成 AI が表から答える（数・表・グラフ）。答えはパネルとして残せる（MIKAGE の生成 AI の設定があるとき）", group: "general", size: [6, 9], mikage: false, target: null },
  { id: "spatial", label: "空間・時空間の分析", hint: "データの行で、「SQL・地図」の「分析」の 7 つ（ホットスポット・エマージング・共起・ノックス・K 関数・マンテル）を計算。期間・ほかのパネルの選択で絞った行で計算し直し、格子・組・ますを押すとその行を選んでほかのパネルを絞る", group: "general", size: [6, 8], mikage: false, target: null },
  { id: "network", label: "ネットワーク図", hint: "データの列の値を点、同じ行の値どうしを線にした図（個体と画像・依頼と衛星など）。点を押すとその行を選んでほかのパネルを絞り、ほかの選択で絞る・強調する", group: "general", size: [6, 8], mikage: false, target: null },
  { id: "clock", label: "時計", hint: "アナログかデジタルの時計。都市・時間帯を足すと世界時計に（12 個まで。時差・日付・昼夜の色、夏時間は自動。時刻はこの PC の時計）", group: "general", size: [4, 4], mikage: false, target: null },
  { id: "factors", label: "増減の要因", hint: "件数・合計が前の期間から増えた・減った理由を、地名・種別・衛星・曜日などの列に分けて（内訳がいちばん変わった列を自動で）。行を押すとその中の要因へ。値の右クリックの「増減の要因を見る」からも残せる", group: "general", size: [8, 8], mikage: false, target: null },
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
