// ダッシュボードの「どう見せたい？」（2026-12-23）: 見たいものを言葉で書くと、MIKAGE の小さな生成 AI（設定ファイルの
// textAssist.tasks.dashboardPart）が「パネルを追加」の部品を 1 つ（とほかの候補 2 つ）選び、中身（データ・項目・まとめ方・値・色分け）を
// 仮に入れる。生成 AI が答えられるのは、ここから送る名前だけ（MIKAGE の mikage/core/dashboard_propose.py）: ない部品・ない列は返らない。
// 理由は生成 AI の文ではなく、部品の説明をそのまま出す。DOM なし（単体テストが読む）。
import { MIKAGE_GONE } from "../core/mikage";
import type { NoteChart } from "../notes/note";
import { quoteName } from "../sql/text";
import { autoLayer } from "../map/spec";
import { CAL_PRESETS } from "./calendar";
import { newCross } from "./cross";
import { newGoal } from "./forecast";
import { MASTER_CARDS } from "./master-cards";
import { type BuildSpec, type Measure, type Panel, type PanelKind, type TimeBin, MIKAGE_PARTS, OBS_PARTS, builtPanel, newSelector, selectorSql } from "./model";
import type { AskColumn, AskData } from "./propose-data";
import { TL_PRESETS } from "./timeline";
import { offeredViews } from "./views";

/** 頼みの長さの上限（MIKAGE の MAX_QUESTION と同じ）。 */
export const MAX_ASK = 200;

/** 中身の欄（MIKAGE の FIELDS と同じ名前）。 */
export type FieldId = "choice" | "column" | "x" | "y" | "group" | "bin" | "measure" | "of" | "split";
export interface FieldAsk {
  id: FieldId;
  /** 列の種類（なしは MIKAGE の決まり）。 */
  kinds?: ("date" | "number" | "text")[];
  /** choice の候補。 */
  options?: string[];
  /** 「なし」を選べるか（MIKAGE の決まりは、色分けだけ選べる）。 */
  required?: boolean;
}
/** 選んだ中身（値は見せた言葉。data はデータの名前）。 */
export type Settings = Partial<Record<FieldId | "data", string>>;

/** まとめ方・集計の言葉（MIKAGE の BINS・MEASURES と同じ） → ダッシュボードの決め方。 */
export const BIN_WORDS: [string, TimeBin][] = [["日ごと", "day"], ["週ごと", "week"], ["月ごと", "month"], ["四半期ごと", "quarter"], ["年ごと", "year"], ["曜日", "weekday"], ["時刻", "hourOfDay"]];
export const MEASURE_WORDS: [string, Measure][] = [["件数", "count"], ["種類の数", "distinct"], ["合計", "sum"], ["平均", "avg"], ["中央値", "median"], ["最大", "max"], ["最小", "min"]];

/** 提案する部品。 */
export interface ProposePart {
  /** 追加のしかた（propose-add.ts。「view:<id>」は表示の部品）。 */
  id: string;
  name: string;
  /** 生成 AI に見せる説明（短く。見分けられる言葉で）。 */
  about: string;
  /** 画面に出す理由（なければ about）。 */
  hint?: string;
  /** 使えるデータ（なしはデータを選ばない部品）。 */
  fits?: (d: AskData) => boolean;
  fields: FieldAsk[];
}

const any = () => true;
const hasKind = (kind: AskColumn["kind"], n = 1) => (d: AskData) => d.columns.filter((c) => c.kind === kind).length >= n;
const VALUE: FieldAsk[] = [{ id: "measure" }, { id: "of" }];
const f = (id: FieldId, more: Omit<FieldAsk, "id"> = {}): FieldAsk => ({ id, ...more });
const byDate = f("group", { kinds: ["date"] });
const byText = f("group", { kinds: ["text"] });

/** どのダッシュボードにもある部品（データの項目と値から）。 */
const PLAIN: ProposePart[] = [
  { id: "number", name: "数値", about: "1つの数を大きく（件数・合計・平均。前の期間との差も）", fits: any, fields: VALUE },
  { id: "gauge", name: "ゲージ", about: "1つの値が最小〜最大のどこかをメーターで（使用率・割合）", fits: any, fields: VALUE },
  { id: "goal", name: "目標・見通し", about: "目標や上限に対する積み上げと、期末の着地の見込み", hint: "目標や上限に対する積み上げと、期末の着地の見込み。目標の値は仮の 100（編集で変更）", fits: hasKind("date"), fields: [f("column", { kinds: ["date"] })] },
  { id: "table", name: "表", about: "項目ごとの集計表、行と列の一覧（色の決まり）", fits: any, fields: [f("group", { required: false }), f("bin"), ...VALUE] },
  { id: "cross", name: "クロス集計表", about: "行×列の2つの項目で集計した表（小計・割合・濃淡）", fits: hasKind("text"), fields: [f("group"), f("bin"), ...VALUE, f("split", { required: true })] },
  { id: "list", name: "リスト", about: "記録を1件ずつ2行の文字で並べる（検索つき）", fits: any, fields: [] },
  { id: "details", name: "詳細", about: "選んだ記録1件のすべての項目", fits: any, fields: [] },
  { id: "text", name: "文字", about: "説明・見出し・注意書きの文章（値の差し込み）", fields: [] },
  { id: "bar", name: "棒グラフ", about: "項目ごとの数の比較・順位", fits: any, fields: [f("group"), f("bin"), ...VALUE, f("split")] },
  { id: "stackedBar", name: "積み上げ棒グラフ", about: "項目ごとの数を内訳の色で積み上げ（100%の割合も）", fits: hasKind("text"), fields: [f("group"), f("bin"), ...VALUE, f("split", { required: true })] },
  { id: "line", name: "折れ線グラフ", about: "日・週・月ごとの移り変わり。複数の線の比較", fits: hasKind("date"), fields: [byDate, f("bin"), ...VALUE, f("split")] },
  { id: "area", name: "面グラフ", about: "移り変わりを内訳の積み上げの面で", fits: hasKind("date"), fields: [byDate, f("bin"), ...VALUE, f("split")] },
  { id: "pie", name: "円グラフ", about: "全体に占める割合・内訳（種類が少ないとき）", fits: hasKind("text"), fields: [byText, ...VALUE] },
  { id: "scatter", name: "散布図", about: "2つの数の関係（相関）", fits: hasKind("number", 2), fields: [f("x"), f("y"), f("split")] },
  { id: "hist", name: "ヒストグラム", about: "1つの数の分布（幅ごとの件数）", fits: hasKind("number"), fields: [f("x")] },
  { id: "box", name: "箱ひげ図", about: "グループごとの数のばらつき（中央値・四分位・外れ値）", fits: (d) => hasKind("number")(d) && hasKind("text")(d), fields: [f("x"), byText] },
  { id: "heat", name: "カレンダーヒート", about: "曜日×時刻や日×月のますを件数の濃さで塗る", fits: hasKind("date"), fields: [byDate] },
  { id: "radar", name: "レーダーチャート", about: "1つ〜数個のものを、いくつもの指標で比べる", fits: (d) => hasKind("number", 3)(d) && hasKind("text")(d), fields: [byText] },
  { id: "sankey", name: "サンキー図", about: "段から段への流れの量（どこからどこへ）", fits: hasKind("text", 2), fields: [byText, f("split", { required: true })] },
  { id: "treemap", name: "ツリーマップ", about: "階層のある内訳を四角の面積で", fits: hasKind("text"), fields: [byText, f("split")] },
  { id: "sunburst", name: "サンバースト", about: "階層のある内訳を輪の重なりで", fits: hasKind("text"), fields: [byText, f("split")] },
  { id: "map", name: "地図", about: "記録の位置を点・面で。値で色分け", fits: (d) => d.placed, fields: [f("split")] },
  { id: "heatmap", name: "地図（ヒートマップ）", about: "点の集まりの濃さを地図に", fits: (d) => d.placed && d.shape !== "area", fields: [] },
  { id: "gridmap", name: "地図（格子で集計）", about: "地図を四角・六角の格子に切り、ますごとの件数を色で", fits: (d) => d.placed, fields: [] },
  { id: "trackmap", name: "地図（動きの線）", about: "個体ごとに時刻順の位置を線でつなぐ（航跡）", fits: (d) => d.placed && d.shape !== "area" && hasKind("text")(d), fields: [byText] },
  { id: "map3d", name: "3D マップ", about: "標高の起伏のある立体の地図・地球儀に記録を", fits: (d) => d.placed, fields: [] },
  { id: "pickList", name: "条件（一覧から選ぶ）", about: "列の値を選ぶと、ほかのパネルを絞る欄", fits: hasKind("text"), fields: [f("column", { kinds: ["text"] })] },
  { id: "pickDates", name: "条件（日付の範囲）", about: "期間を選ぶと、ほかのパネルを絞る欄", fits: hasKind("date"), fields: [f("column", { kinds: ["date"] })] },
  { id: "pickRange", name: "条件（数の範囲）", about: "数の下限〜上限で、ほかのパネルを絞る欄", fits: hasKind("number"), fields: [f("column", { kinds: ["number"] })] },
];

/** MIKAGE の条件・観測記録の見方の、生成 AI に見せる名前と説明（部品の並びは model.ts の MIKAGE_PARTS・OBS_PARTS）。 */
const TREES: Record<string, [string, string]> = {
  taxonomy: ["条件（分類のツリー）", "大分類▸分類▸個体の木で、ほかのパネルを絞る"], satellite: ["条件（衛星）", "光学・SAR▸衛星の木で、ほかのパネルを絞る"],
  area: ["条件（地域）", "国▸地域の木や地図の範囲で、ほかのパネルを絞る"], team: ["条件（チーム・人）", "チーム▸人の木で、ほかのパネルを絞る"],
  event: ["条件（イベント）", "種別▸イベントで、ほかのパネルを絞る"], org: ["条件（組織）", "組織▸下の組織で、ほかのパネルを絞る"],
};
const OBS_ABOUT: Record<string, string> = {
  presence: "行が個体、列が日・週・月で、在・消失・不在を色のますで", card: "個体ごとに諸元・最後の確認（いつ・どこ・どの画像）・確認の推移",
  map: "観測記録をMIKAGEの印（大分類の色・向き・長さ・外形）で地図に", obsTrend: "直近と平常（前の8区間の平均）を比べ、急増を先頭に",
  obsUnusual: "個体のいつもの場所・間隔から外れたもの、長い不在を見つける", obsChange: "2つの期間を比べ、増えた・消えた・動いた個体を一覧と地図で",
  obsParts: "可動部（クレーン・扉など）の状態の平面図・いまの一覧・推移",
};
/** 表示の部品の、生成 AI に見せる説明（ない部品は、部品の説明のはじめ）。 */
const VIEW_ABOUT: Record<string, string> = {
  follow: "MIKAGEで開いた画像・選んだ記録・地図の範囲に付いてくる", connections: "サーバーの表ごとに、つながる・遅い・止まっている", assignments: "人ごとの担当の画像と、作業中・保留・完了",
  notices: "通報・承認・予定・新着画像を新しい順に1本の流れで", plan_access: "地点をこの先N日に撮れる回を、衛星×時刻の帯と一覧で", next_shot: "関心地域ごとに、次に撮れるまでの待ち時間（光学・SAR）",
  delivery_trial: "衛星ごとの地上局・処理の工程と、撮像から登録までの時間を帯で",
  sat_pass: "衛星の地上軌跡と撮像できる範囲を地図に", sky: "地点から見上げた空に、衛星の通る方向と見通しの窓", limit_sim: "1日の上限を変えると、枠超過・回送・期限切れが何件か試算",
  hard_requests: "期限までに採用になる見込みのない撮像依頼を先頭に", cloud_map: "雲の予報を地図に色で重ね、今に追従・時刻を送る", image_view: "選んだ衛星画像を表示。画像補正・2時期のスワイプ・スペクトル",
  ai_results: "AIの検出の数・確信度、見逃し・誤検出、適合率・再現率", moving: "船舶・航空機の現在位置をライブで地図に", building_3d: "選んだ建物とその周りを立体で。変更の前と後",
  obs_flow: "選んだ個体を撮像日時順に、画像の切り出しの絵で並べる", teach_export: "画像を選び、観測記録をAIの教師データ（画像ごとのGeoJSONのZIP）で保存", talk: "質問を打つと生成AIが表から答える欄", spatial: "ホットスポット・共起・K関数などの統計で集まりや関係を検定",
  network: "ものどうしのつながりを点と線で", clock: "アナログ・デジタル・世界時計", factors: "件数・合計が前の期間から増えた・減った理由を、列ごとの内訳で",
};

/** 部品を出せるか決めるもの。 */
export interface ProposeContext {
  /** 設定ファイルにある表の種類（TBL_…）。 */
  tables: ReadonlySet<string>;
  /** 見せるデータ（propose-data.ts）。 */
  data: AskData[];
  /** MIKAGE から開いた・表示の窓口・「ミカゲと話す」の生成 AI。 */
  mikage: { on: boolean; views: boolean; words: boolean };
}

/** 提案できる部品（「パネルを追加」に今出ているもの。入力の部品と隠し部品は除く）。 */
export function proposeParts(c: ProposeContext): ProposePart[] {
  const has = (t: string) => c.tables.has(t);
  const obs = has("TBL_OBSERVATION"), sat = has("TBL_SATELLITE"), img = has("TBL_IMAGE_CATALOG");
  const lines = TL_PRESETS.filter((x) => has(x.table)), days = CAL_PRESETS.filter((x) => has(x.table)), cards = MASTER_CARDS.filter((x) => has(x.table));
  const choice = (options: string[]): FieldAsk[] => [f("choice", { options })];
  return [
    ...PLAIN.filter((p) => !p.fits || c.data.some(p.fits)),
    ...(c.data.length ? MIKAGE_PARTS : []).map(([k, , hint]) => ({ id: `tree:${k}`, name: TREES[k][0], about: TREES[k][1], hint, fields: [] })),
    ...(has("TBL_IMAGING_REQUEST") ? [{ id: "funnel", name: "ファネル", about: "依頼→撮像→画像→判読→通報と段ごとに残る数と、途中で落ちた数", hint: "撮像依頼 → 撮像 → 画像 → 判読 → 通報 の件数と、途中で進まなかった件数（撮像依頼の流れ）", fields: [] }] : []),
    ...(lines.length ? [{ id: "timeline", name: "タイムライン", about: "始まりと終わりのあるもの（障害・依頼・イベント）を横の帯で", fields: choice(lines.map((x) => x.label)) }] : []),
    ...(days.length ? [{ id: "calendar", name: "カレンダー", about: "予定や記録を月・週・日の暦に並べる", fields: choice(days.map((x) => x.label)) }] : []),
    ...(obs ? OBS_PARTS.map(([k, name, hint]) => ({ id: `obs:${k}`, name, about: OBS_ABOUT[k], hint, fields: [] })) : []),
    ...(cards.length ? [{ id: "masterCard", name: "基礎情報のカード", about: "イベント・地域・建物・組織の1件をまとめたカード", fields: choice(cards.map((x) => x.label)) }] : []),
    ...(sat ? [
      { id: "satStatus", name: "衛星の状況", about: "衛星ごとの稼働・障害・復旧見込みの一覧", hint: "衛星ごとの稼働・制限あり・撮像停止、障害の理由・影響・復旧見込み、直近の画像の数", fields: [] },
      { id: "satPositions", name: "衛星の位置", about: "衛星の今の位置と前後15分の軌跡を地図に（1秒ごと）", fields: [] },
    ] : []),
    ...(c.mikage.on && img ? [
      { id: "imageCards", name: "画像のカード", about: "画像を縮小画つきのカードで並べる（新着・撮像日時・評価）", hint: "新着画像と同じカード（サムネイル・評価・判読済み・観測記録の数・MIKAGE で開く）でデータの画像を並べる", fields: [] },
      { id: "quicklook", name: "画像のクイックルック", about: "画像の縮小画を、撮った範囲のとおりに地図に貼る", fields: [] },
    ] : []),
    ...(has("TBL_NAMED_AREA") ? [{ id: "sky", name: "天気アイコン", about: "関心地域ごとの晴れ・くもりの予報をアイコンで（表か地図）", fields: choice(["表", "地図"]) }] : []),
    { id: "overlays", name: "MIKAGE の重ねるレイヤー", about: "画像の評価・不可範囲・建物・ジオフェンスなどの面を色で重ねた地図", hint: "画像の評価・不可範囲・建物・ジオフェンス・参考情報・イベントの範囲・撮像依頼と ArcGIS Web マップのレイヤーを重ねた地図", fields: [] },
    ...offeredViews(c.mikage.on && c.mikage.views).flatMap((g) => g.parts).filter((x) => x.id !== "talk" || c.mikage.words)
      .map((x) => ({ id: `view:${x.id}`, name: x.label, about: VIEW_ABOUT[x.id] ?? x.hint.slice(0, 40), hint: x.hint, fields: [] })),
  ];
}

// ---- MIKAGE への頼み -----------------------------------------------------------------------------------

/** 提案できなかったとき（MIKAGE の理由をそのまま）。 */
export class ProposeError extends Error {}

/** はじめに読ませるもの（部品とデータの一覧）。同じ一覧なら、MIKAGE は読み直さない。 */
export const listsOf = (parts: ProposePart[], data: AskData[]) => ({
  parts: parts.map((p) => ({ name: p.name, about: p.about })),
  data: data.map((d) => ({ name: d.name, about: d.about, columns: d.columns.map((c) => ({ name: c.name, kind: c.kind })) })),
});

async function send(body: unknown, signal?: AbortSignal): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch("mikage/propose", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store", signal });
  } catch (e) {
    throw new ProposeError((e as Error).name === "AbortError" ? "取消" : MIKAGE_GONE);
  }
  let value: Record<string, unknown> | null = null;
  try {
    value = JSON.parse(await res.text()) as Record<string, unknown> | null;
  } catch { /* JSON 以外の答え */ }
  const message = (value as { error?: { message?: string } } | null)?.error?.message;
  if (res.status === 404) throw new ProposeError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (message) throw new ProposeError(message);
  if (!res.ok || !value || typeof value !== "object") throw new ProposeError(`MIKAGE から応答なし（${res.status}）`);
  return value;
}

/** 窓を開いたとき: モデルの読み込みと一覧の読み取りを先に（答えは待たない。できなくても何も出さない）。 */
export const prepare = (parts: ProposePart[], data: AskData[]): Promise<void> =>
  send({ ...listsOf(parts, data), prime: true }).then(() => {}, () => {});

/** 頼みに合う部品（いちばん合うものから 3 つまで。合うものがなければ空）。 */
export async function askParts(question: string, parts: ProposePart[], data: AskData[], signal?: AbortSignal): Promise<ProposePart[]> {
  const v = await send({ question, ...listsOf(parts, data) }, signal);
  const picks = Array.isArray(v.picks) ? v.picks : [];
  return picks.flatMap((n) => parts.find((p) => p.name === n) ?? []);
}

/** 部品の中身に聞くことがあるか。 */
export const asksSettings = (p: ProposePart): boolean => p.fields.length > 0 || Boolean(p.fits);

/** 部品の中身（データ・項目・まとめ方・値・色分け…）。 */
export async function askSettings(question: string, part: ProposePart, parts: ProposePart[], data: AskData[], signal?: AbortSignal): Promise<Settings> {
  const among = part.fits ? data.filter(part.fits).map((d) => d.name) : [];
  const v = await send({ question, ...listsOf(parts, data), part: part.name, among, fields: part.fields }, signal);
  const got = v.settings && typeof v.settings === "object" ? (v.settings as Record<string, unknown>) : {};
  return Object.fromEntries(Object.entries(got).filter((x): x is [string, string] => typeof x[1] === "string"));
}

// ---- 中身 → パネル ---------------------------------------------------------------------------------------

/** 中身で選んだ列（見せた言葉 → データの列）。 */
export function columnOf(d: AskData | undefined, name: string | undefined): string {
  return (name && d?.columns.find((c) => c.name === name)?.column) || "";
}
/** 中身で使う列の名前（データを決めるため）。 */
export const usedColumns = (d: AskData | undefined, s: Settings): string[] =>
  [...new Set([s.column, s.x, s.y, s.group, s.of, s.split].map((n) => columnOf(d, n)).filter(Boolean))];

/** 値の言葉（「件数」「長さの平均」）。 */
const valueWords = (s: Settings): string => (!s.measure || s.measure === "件数" || !s.of ? "件数" : `${s.of}の${s.measure}`);

/** 画面に出す中身の行（欄の名前・値）。 */
export function settingRows(part: ProposePart, s: Settings): [string, string][] {
  const out: [string, string][] = [];
  if (s.data) out.push(["データ", s.data]);
  if (s.choice) out.push(["種類", s.choice]);
  if (s.column) out.push([part.id === "goal" ? "日付の列" : "列", s.column]);
  if (s.x) out.push([s.y ? "横軸" : "値の列", s.x]);
  if (s.y) out.push(["縦軸", s.y]);
  if (s.group) out.push([part.id === "cross" ? "行" : "項目", s.bin ? `${s.group}（${s.bin}）` : s.group]);
  // 項目のない表は、記録をそのまま並べる
  if (part.fields.some((x) => x.id === "measure") && (part.id !== "table" || s.group)) out.push(["値", valueWords(s)]);
  if (s.split) out.push([part.id === "cross" ? "列" : ["sankey", "treemap", "sunburst"].includes(part.id) ? "次の段" : "色分け", s.split]);
  return out;
}

/** 題（「種別ごとの観測記録の件数」「月ごとの観測記録の件数（活動別）」）。 */
export function proposeTitle(part: ProposePart, s: Settings): string {
  const data = s.data ?? "";
  const ofData = (what: string) => (data ? `${data}の${what}` : what);
  const by = s.bin ? (s.bin.endsWith("ごと") ? s.bin : `${s.bin}ごと`) : s.group ? `${s.group}ごと` : "";
  const value = ofData(valueWords(s));
  switch (part.id) {
    case "scatter": return `${s.x ?? ""}と${s.y ?? ""}（${data}）`;
    case "hist": return `${s.x ?? ""}の分布（${data}）`;
    case "box": return `${s.group ?? ""}ごとの${s.x ?? ""}のばらつき（${data}）`;
    case "heat": return ofData("曜日と時刻");
    case "sankey": return `${s.group ?? ""}から${s.split ?? ""}へ（${data}）`;
    case "treemap": case "sunburst": return `${s.group ?? ""}ごとの${data}の内訳`;
    case "map": return s.split ? `${ofData("地図")}（${s.split}別）` : ofData("地図");
    case "heatmap": return ofData("ヒートマップ");
    case "gridmap": return `${data}の格子ごとの件数`;
    case "trackmap": return ofData("動き");
    case "map3d": return `${data}の 3D マップ`;
    case "goal": return ofData("見通し");
    case "list": case "details": return ofData(part.name);
    case "table": return s.group ? `${by}の${value}` : ofData("一覧");
    case "cross": return `${by}・${s.split ?? ""}ごとの${value}`;
    case "pickList": case "pickDates": case "pickRange": return s.column ?? part.name;
    default: return `${by ? `${by}の` : ""}${value}${s.split ? `（${s.split}別）` : ""}`;
  }
}

/**
 * 部品と中身 → パネル（name: 使うデータの名前、blank: 種類ごとのはじめのパネル。state.ts の blankPanel）。データの項目と値から作る
 * 部品だけ（MIKAGE の部品は propose-add.ts が「パネルを追加」と同じ関数で足す）。columns: データの列（分からなければ見せた列）。
 */
export function proposePanel(part: ProposePart, s: Settings, d: AskData | undefined, name: string, blank: (kind: PanelKind) => Panel, columns: string[] = []): Panel | null {
  const col = (n: string | undefined) => columnOf(d, n);
  const measure = MEASURE_WORDS.find(([w]) => w === s.measure)?.[1] ?? "count";
  const of = measure === "count" ? "" : col(s.of);
  const time = (s.bin && BIN_WORDS.find(([w]) => w === s.bin)?.[1]) || "";
  const build: BuildSpec = { group: col(s.group), time, measure: of ? measure : "count", of, split: col(s.split) };
  const title = proposeTitle(part, s);
  const records: BuildSpec = { group: "", time: "", measure: "count", of: "", split: "" };
  const base = (kind: PanelKind, patch: Partial<Panel> = {}): Panel => ({ ...blank(kind), data: name, title, build: records, ...patch });
  const chart = (c: Partial<NoteChart> & Pick<NoteChart, "kind">): NoteChart => ({ x: "", ys: [], color: "", ...c });
  // 集計したグラフ・表・値
  const counted = (kind: PanelKind, c: NoteChart | null = null) => builtPanel(base(kind, { build, chart: c }));
  // 記録をそのまま渡すグラフ（足した形）
  const recorded = (c: NoteChart) => builtPanel(base("chart", { build: { ...records, records: true }, chart: c }));
  // 列をそのまま渡すグラフ（散布図など。元の記録に戻れるよう、データの ID の列も）
  const plain = (cols: string[], c: NoteChart) => {
    const key = columns.find((x) => /^OBJECTID$/i.test(x));
    const list = [...new Set([...(key ? [key] : []), ...cols.filter(Boolean)])].map(quoteName).join(", ");
    return base("chart", { build: null, text: `SELECT ${list} FROM ${quoteName(name)}`, chart: c });
  };
  const layered = (draw: "" | "point" | "area" | "heat" | "grid" | "track", patch: { color?: string; group?: string } = {}): Panel => {
    const layer = autoLayer(title, columns.length ? columns : d?.shape ? ["SHAPE"] : [], []);
    const when = d?.columns.find((c) => c.kind === "date")?.column ?? "";
    return builtPanel(base("map", { map: typeof layer === "string" ? [] : [{ ...layer, draw: draw || (layer.draw === "obs" ? "point" : layer.draw), color: "", time: draw === "track" ? when : "", colorMode: "category", ...patch }] }));
  };
  const pick = (mode: "list" | "date" | "number"): Panel => {
    const sel = { ...newSelector(), column: col(s.column), mode };
    return base("selector", { build: null, selector: sel, text: selectorSql(name, sel) });
  };
  switch (part.id) {
    case "number": case "gauge": case "table": return counted(part.id);
    case "bar": return counted("chart", chart({ kind: "bar" }));
    case "stackedBar": return counted("chart", chart({ kind: "bar", opts: { stack: "stack" } }));
    case "line": return counted("chart", chart({ kind: "line" }));
    case "area": return counted("chart", chart({ kind: "area", ...(build.split ? { opts: { stack: "stack" } } : {}) }));
    case "pie": return counted("chart", chart({ kind: "pie" }));
    case "cross": return builtPanel(base("cross", {
      build: null, cross: { ...newCross(), rows: build.group ? [{ column: build.group, time }] : [], cols: build.split ? [{ column: build.split, time: "" }] : [], values: [{ measure: build.measure, of: build.of }] },
    }));
    case "goal": return builtPanel(base("goal", { goal: { ...newGoal(), time: col(s.column) } }));
    case "list": case "details": case "map3d": return builtPanel(base(part.id));
    case "text": return blank("text");
    case "scatter": return plain([col(s.x), col(s.y), build.split], chart({ kind: "scatter", x: col(s.x), ys: [col(s.y)], color: build.split }));
    case "hist": return plain([col(s.x)], chart({ kind: "hist", x: col(s.x) }));
    case "heat": return plain([build.group], chart({ kind: "heat", x: build.group, opts: { heat: { rows: "weekday", cols: "hour" } } }));
    case "box": return recorded(chart({ kind: "box", x: col(s.x), color: build.group }));
    case "radar": return recorded(chart({ kind: "radar", x: build.group, ys: d?.columns.filter((c) => c.kind === "number").slice(0, 6).map((c) => c.column) ?? [] }));
    case "sankey": return recorded(chart({ kind: "sankey", x: build.group, ys: [""], levels: [build.split].filter(Boolean) }));
    case "treemap": case "sunburst": return recorded(chart({ kind: part.id, x: build.group, ys: [""], ...(build.split ? { levels: [build.split] } : {}) }));
    // 色分けがなければ、地図のパネルの自動の描き方（観測記録は MIKAGE の印）
    case "map": return build.split ? layered(d?.shape ?? "", { color: build.split }) : builtPanel(base("map"));
    case "heatmap": return layered("heat");
    case "gridmap": return layered("grid");
    case "trackmap": return layered("track", { group: build.group });
    case "pickList": return pick("list");
    case "pickDates": return pick("date");
    case "pickRange": return pick("number");
  }
  return null;
}
