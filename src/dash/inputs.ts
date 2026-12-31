// ダッシュボードの入力の部品（手元用のダッシュボードで作業の補助: 画像の評価・判読済み・記録の確認・引き継ぎメモ …）。
// 汎用の編集はしない。部品ごとに決まった書き込みだけを MIKAGE の入力の窓口（mikage/input/<部品>/…。QGIS_SKYWATCH の
// mikage/core/dash_inputs）に頼み、MIKAGE が QGIS の画面と同じ関数・同じ利用者・同じ担当の決まりで書く。このページは ArcGIS へ書かない。
// 対象（画像・記録 …）は、ほかのパネルで選んだ行（つなぐ列で絞り込んだ、このパネルのデータの行）。
//
// 部品を足すとき（1 部品 1 行ずつ）:
//   ページ: このファイルの INPUT_PARTS に 1 行、InputPanels.tsx の BODIES に 1 行（later で、使うときに読む）、本体は inputs/<名前>.tsx
//   MIKAGE: core/dash_inputs/<名前>.py と、core/dash_inputs/__init__.py の PARTS に 1 行
//   直す部品: 開いたときと違う項目だけを送る（forms.ts の changesOf。開いている間にほかの人が直した項目を、前の値に戻さない）
// DOM なし（単体テストが読む）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { msOfText } from "../core/zone";
import { referenced } from "../sql/text";
import { withLayers, type DataDef, type Panel } from "./model";

/** 部品の対象（ほかのパネルで選ぶもの）。 */
export interface InputTarget {
  /** 画面の言葉（「画像」）。 */
  word: string;
  /** その表を読むデータを使う（なければ足す）表の種類（設定ファイルの TBL_…）。 */
  kind: string;
  /** 行の ID の列の役割（設定ファイルの fields の名前）。 */
  role: string;
  /** ID の列の名前の候補（役割の列が答えにないとき。大文字・小文字は問わない）。 */
  guesses: string[];
  /** 一度に扱う数の上限（1 は 1 つずつ: いくつも選んだら、その中から選ぶ）。 */
  most: number;
  /** 選ばなくても部品を出す（対象なしでできること（新しく入れる・一覧から選ぶ）がある部品）。 */
  optional?: boolean;
  /**
   * 部品が自分で一覧を出し、ほかのパネルの選択はその一覧を絞る（上の欄の対象選びは出さない）。部品には、選択で絞った
   * このパネルのデータの ID（InputProps.scope。何も選んでいなければ null）を渡す。
   */
  scope?: boolean;
  /** 対象を選ぶ欄に ID の代わりに出す名前の列の候補（ID が長い表。名前が空の行は ID）。 */
  names?: string[];
}

/** 入力の部品。 */
export interface InputPart {
  /** MIKAGE の部品の名前（mikage/input/<id>/…。パネルの input.part）。 */
  id: string;
  label: string;
  /** 「パネルを追加」の説明。 */
  hint: string;
  /** 既定の大きさ（列・段）。 */
  size: [number, number];
  /** 対象（null はなし: 部品が自分で一覧を出す）。 */
  target: InputTarget | null;
}

/** 画像（画像カタログの行。観測記録など画像 ID の列のあるデータでも）。 */
export const imageTarget = (most: number): InputTarget => ({ word: "画像", kind: "TBL_IMAGE_CATALOG", role: "id", guesses: ["IMAGE_ID", "IMG_ID"], most });

/** 観測記録（観測記録の表の行。記録 ID の列のあるデータでも）。 */
export const obsTarget = (most: number): InputTarget => ({ word: "観測記録", kind: "TBL_OBSERVATION", role: "id", guesses: ["OBS_ID", "RECORD_ID", "OBSERVATION_ID"], most, names: ["OBJECT_NAME"] });

/** 撮像依頼（撮像依頼の表の行。依頼 ID の列のあるデータでも）。 */
export const requestTarget = (most: number, more: Partial<InputTarget> = {}): InputTarget => ({ word: "撮像依頼", kind: "TBL_IMAGING_REQUEST", role: "id", guesses: ["REQ_ID"], most, names: ["REQ_NAME"], ...more });

/** 部品（1 行 1 部品。並びは「パネルを追加 ▸ MIKAGE の入力」の順）。 */
export const INPUT_PARTS: InputPart[] = [
  // 段 1
  { id: "review", label: "画像の評価", hint: "選択した画像を地名ごとに 可・一部・不可（可視率・理由・メモ）で評価して保存（観測記録の「評価…」と同じ）", size: [6, 8], target: imageTarget(1) },
  { id: "work", label: "判読済み・分担", hint: "選択した画像の判読済み（自分の印）と分担（担当にする・保留・解除。画像ごとに 1 人）を登録", size: [5, 6], target: imageTarget(50) },
  { id: "check", label: "観測記録の確認", hint: "確認待ち・自分に差し戻しの一覧から、確認の開始・確認済み・差し戻し（理由を記入）（観測記録の「記録の確認…」と同じ）", size: [7, 8], target: null },
  { id: "handover", label: "引き継ぎメモ", hint: "期間と申し送りから引き継ぎメモを作成し、編集してから保存・コピー（観測記録の「分担と引き継ぎ…」と同じ）", size: [6, 8], target: null },

  // 段 2
  { id: "reference", label: "参考情報", hint: "出典つきの参考情報を登録・編集（場所は地図のパネルで指定）。選択した観測記録・その対象物に紐付け（MIKAGE の「参考情報」と同じ）", size: [6, 10], target: { ...obsTarget(100), guesses: ["OBS_ID"], optional: true } },
  { id: "events", label: "イベント", hint: "イベントの作成・編集・終了（範囲は地図のパネルで描く）。選択した画像（観測記録・撮像依頼の行でも可）をイベントに追加・除外（MIKAGE の「イベント」と同じ）", size: [6, 10], target: { ...imageTarget(100), optional: true } },
  { id: "approval", label: "撮像依頼の承認", hint: "まとめ役が承認待ちの撮像依頼を承認・差し戻し・却下（MIKAGE の「依頼の承認…」と同じ。調整は MIKAGE で実施）。依頼を選択すると、その状態を表示", size: [7, 8], target: requestTarget(100, { optional: true }) },
  { id: "interests", label: "個人の関心地域・地点", hint: "自分の関心地点・地域を地図のパネルで指定・描画して保存。名前・色・メモ・形の編集と削除も可能（MIKAGE の「関心地域・地点」と同じ）", size: [5, 8], target: null },

  // 段 3
  { id: "obs_new", label: "観測記録の作成", hint: "「画像を見る」で対象物を押して測り（クリック記録）、新しい観測記録を作成。前後の画像の対象物は、前と現在の切り出しを見比べて継続・消失・不可を記録。AI の結果は対象物との一致・新規を画像と一覧に表示し、継続・記録・誤検出を選択。この画像の記録の編集と「点検して完了」も可能（観測記録ドックと同じ規則）", size: [5, 14], target: { ...imageTarget(1), optional: true } },
  { id: "obs_edit", label: "観測記録の編集", hint: "選択した観測記録の種別・活動・確度・数量・備考と、1 つの対象物の個体を編集して保存（観測記録の「一括編集」と同じ規則。形は「観測記録の作成」か QGIS で編集）", size: [5, 9], target: obsTarget(200) },
  { id: "alert", label: "通報", hint: "選択した観測記録を通報の書式の行に変換し、記録してコピー（通報の表に記録）。メールの作成も可能（「通報文の作成…」と同じ）", size: [6, 8], target: obsTarget(500) },
  { id: "request", label: "撮像依頼（簡易）", hint: "地図のパネルで描いた範囲か共有の関心地域で、臨時の撮像依頼（期間内 1 回）を作成して保存（承認制のチームは申請）", size: [5, 11], target: null },
  { id: "outage", label: "衛星の障害情報", hint: "衛星・システムの障害の一覧と、新規・編集・復旧・削除（「衛星・システムの障害情報…」と同じ。撮像計画に即時反映）", size: [6, 9], target: null },

  // 追加の部品（思いついたもの）
  { id: "request_board", label: "撮像依頼の有効・無効", hint: "まとめ役が自分のチームの撮像依頼を、申請中・差し戻し・有効・無効の枠へドラッグして承認・差し戻し・却下・停止・再開（承認制の規則どおり）。カードを押すと選択（詳細・表・地図に反映）。他のパネルの選択で絞り込み", size: [9, 10], target: requestTarget(5000, { scope: true }) },
  { id: "request_detail", label: "撮像依頼の詳細", hint: "他のパネル（撮像依頼の有効・無効・表・地図）で選択した撮像依頼の内容（状態・条件・承認後の変更・重なる依頼・承認の記録）を表示。閲覧のみ", size: [5, 10], target: requestTarget(1, { optional: true }) },
  { id: "org_areas", label: "共有の関心地域", hint: "組織の関心地域を地図のパネルで描いて登録・編集（追加・頂点を編集・部分を削除）。一覧に見直しの目印・紐付く依頼・最後の画像を表示。他のパネルの選択で絞り込み（MIKAGE の「関心地域・地点 ▸ 共有」と同じ）", size: [6, 12], target: { word: "共有の関心地域", kind: "TBL_NAMED_AREA", role: "id", guesses: ["NAMED_AREA_ID"], most: 5000, scope: true, optional: true } },
  { id: "plan_files", label: "撮像計画ファイル出力", hint: "対象日の撮像計画を計算し（ドックの「計算」と同じ）、採用・見送りと順番をドラッグで変更し、確認のうえシステムのファイルを書き出し（出力履歴にも記録）。他のパネルの選択でカードを絞り込み", size: [10, 11], target: requestTarget(5000, { scope: true }) },
  { id: "quota", label: "年間撮像上限", hint: "年間撮像上限ごとの撮像済み・見込み・残り・ペースと、チームの配分・使用・残りを表示。チームの残りを別のチームへドラッグして移動・年の配分を設定（撮像計画の計算はチームの残りを超えて採用しない）", size: [8, 10], target: null },
];

export const inputPart = (id: string | undefined): InputPart | null => INPUT_PARTS.find((x) => x.id === id) ?? null;

// ---- 対象 ----------------------------------------------------------------------------------------

/** 対象の 1 つ（ID と、その行の値: 列の名前 → 値）。 */
export interface TargetRow {
  id: string;
  row: Record<string, SqlValue>;
}

const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
const textOf = (v: unknown): string => (v === null || v === undefined ? "" : typeof v === "number" && Number.isInteger(v) ? String(v) : String(v).trim());

/** 対象の ID の列（決めた列・データの ID の列・役割の列・候補の列の順に、答えにあるもの。なければ ""）。 */
export function targetColumn(columns: string[], given: string, dataKey: string, roleColumn: string, guesses: string[]): string {
  for (const c of [given, roleColumn, ...guesses, dataKey]) {
    if (!c) continue;
    const hit = columns.find((x) => same(x, c));
    if (hit) return hit;
  }
  return "";
}

/** 答えの行 → 対象（ID の列の値が空の行は除き、同じ ID は 1 つ。most まで。more: まだある）。 */
export function targetRows(columns: string[], rows: SqlValue[][], column: string, most = 500): { list: TargetRow[]; more: boolean } {
  const i = columns.findIndex((c) => c === column);
  if (i < 0) return { list: [], more: false };
  const seen = new Set<string>();
  const list: TargetRow[] = [];
  for (const r of rows) {
    const id = textOf(r[i]);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    if (list.length >= most) return { list, more: true };
    list.push({ id, row: Object.fromEntries(columns.map((c, j) => [c, r[j]])) });
  }
  return { list, more: false };
}

/** 行の列の値（大文字・小文字は問わない。"" の列はなし）。 */
export function valueOf(row: Record<string, SqlValue>, column: string): SqlValue | undefined {
  if (!column) return undefined;
  if (column in row) return row[column];
  const k = Object.keys(row).find((x) => same(x, column));
  return k === undefined ? undefined : row[k];
}

/** MIKAGE に渡す画像（{id, catalog, time, sensor}。MIKAGE はカタログから読み直す）。 */
export interface ImageItem {
  id: string;
  catalog: string;
  time: number | null;
  sensor: string;
}

/** 対象の行 → 画像（カタログは「カタログ」の列があればその名前、なければデータの表のカタログ）。 */
export function imageItem(t: TargetRow, cols: { acquired: string; sensor: string }, catalog: string): ImageItem {
  const when = valueOf(t.row, cols.acquired);
  const time = typeof when === "number" && Number.isFinite(when) ? when : when ? msOfText(String(when)) : null;
  return { id: t.id, catalog: textOf(valueOf(t.row, "カタログ")) || catalog, time, sensor: textOf(valueOf(t.row, cols.sensor)) };
}

// ---- 書いたあと --------------------------------------------------------------------------------------

const norm = (u: string) => (u || "").replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();

/** MIKAGE が書いた表（レイヤーの URL）→ SQL の画面の表の名前。 */
export function tablesWritten(urls: string[], tables: { name: string; url: string }[]): string[] {
  const set = new Set(urls.map(norm));
  return tables.filter((t) => t.url && set.has(norm(t.url))).map((t) => t.name);
}

/** 読み直すもの: その表を読むデータの名前と、自分の問いでその表を読むパネル（レイヤーも）の id。 */
export function toReload(names: string[], data: DataDef[], panels: Panel[]): { data: string[]; panels: string[] } {
  if (!names.length) return { data: [], panels: [] };
  return {
    data: data.filter((d) => referenced(d.text, names).length).map((d) => d.name),
    panels: withLayers(panels).filter((p) => !p.data && p.kind !== "input" && p.text.trim() && referenced(p.text, names).length).map((p) => p.id),
  };
}
