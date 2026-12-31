// ダッシュボードの「言葉で作る」: 作りたいパネルを言葉で書くと、MIKAGE の生成 AI（「ミカゲと話す」と同じモデル・表の説明）が
// 問い（SQL）を書き、このページで実行して見せ方を選ぶ（MIKAGE の mikage/core/dashboard_words.py。消した記録を除く条件と
// 地名の結合は MIKAGE が付けて返す）。実行できなかった SQL は、エラーを添えて 1 回だけ書き直させる。
// 見せ方は言葉（「地図に」「表で」「円グラフ」「推移」）と結果の形（1 行 1 数・日付・位置の列）から、プログラムが選ぶ。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { MIKAGE_GONE } from "../core/mikage";
import { autoLayer, type LayerSpec } from "../map/spec";
import { chartToNote, type NoteChart } from "../notes/note";
import { autoSpec, type ChartKind, type ChartSpec, columnKinds } from "../ui/sql/chart-model";
import { guessMore, isMoreKind } from "../ui/sql/chart-more";
import { DEFAULT_SIZE, defaultLink, type NumberSpec, type Panel, type PanelKind, panelId } from "./model";
import { dateColumns, newCalendar } from "./calendar";

/** 言葉の長さの上限（MIKAGE の MAX_QUESTION と同じ）。 */
export const MAX_WORDS = 200;

/** MIKAGE の答え（sql: 実行するもの、written: 生成 AI が書いたもの、title: 言葉から作った題）。 */
export interface WordsAnswer {
  sql: string;
  written: string;
  title: string;
}

/** 作れなかったとき（MIKAGE の理由をそのまま）。 */
export class WordsError extends Error {}

/** 前の SQL が実行できなかったとき、その SQL とエラー（もう 1 回だけ書き直させる）。 */
export interface WordsRetry {
  written: string;
  error: string;
}

/** MIKAGE に言葉を送って SQL を書かせる（生成 AI が答えるまで数秒〜数十秒）。 */
export async function askWords(question: string, retry?: WordsRetry, signal?: AbortSignal): Promise<WordsAnswer> {
  let res: Response;
  try {
    res = await fetch("mikage/words", {
      method: "POST",
      body: JSON.stringify({ question, ...(retry ? { written: retry.written, error: retry.error } : {}) }),
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new WordsError("取消");
    throw new WordsError(MIKAGE_GONE);
  }
  let value: unknown = null;
  try {
    value = JSON.parse(await res.text());
  } catch { /* JSON 以外の答え */ }
  const message = (value as { error?: { message?: string } } | null)?.error?.message;
  if (res.status === 404) throw new WordsError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (message) throw new WordsError(message);
  const v = value as Partial<WordsAnswer> | null;
  if (!res.ok || !v || typeof v.sql !== "string" || !v.sql.trim()) throw new WordsError(`MIKAGE から応答なし（${res.status}）`);
  return { sql: v.sql, written: typeof v.written === "string" ? v.written : v.sql, title: typeof v.title === "string" ? v.title : "" };
}

/** 実行した答え（列と行）。 */
export interface WordsRun {
  columns: string[];
  rows: SqlValue[][];
}

/** 言葉から答えまで（言葉で作る・ミカゲと話す）。 */
export interface WordsAnswered<R extends WordsRun> {
  answer: WordsAnswer;
  result: R;
  /** 1 回目の SQL がエラーで、エラーを伝えて書き直させた。 */
  retried: boolean;
}

/**
 * 言葉から答えまで: MIKAGE に SQL を書かせ、run で実行する。実行できなければ、その SQL とエラーを伝えて 1 回だけ書き直させる
 * （again(e) が false のエラー・取消はそのまま投げる）。stage: 今していること（画面に出す）。
 */
export async function answerWords<R extends WordsRun>(question: string, run: (sql: string) => Promise<R>,
  opt: { signal?: AbortSignal; stage?: (s: string) => void; again?: (e: unknown) => boolean } = {}): Promise<WordsAnswered<R>> {
  const stage = opt.stage ?? (() => {});
  stage("生成 AI が SQL を作成中…（初回はモデルの読み込みで数十秒）");
  let answer = await askWords(question, undefined, opt.signal);
  try {
    stage("実行中…");
    return { answer, result: await run(answer.sql), retried: false };
  } catch (e) {
    if (opt.signal?.aborted || (opt.again && !opt.again(e))) throw e;
    stage("SQL のエラー。エラーの内容を渡して生成 AI が再作成中…");
    answer = await askWords(question, { written: answer.written, error: (e as Error).message }, opt.signal);
    stage("実行中…");
    return { answer, result: await run(answer.sql), retried: true };
  }
}

/** 言葉に書いた見せ方。 */
export interface WordsShown {
  kind: PanelKind;
  chart?: ChartKind;
}

const SAID: [RegExp, WordsShown][] = [
  // 足した形の名前（ほかの言葉より先に）
  [/タイムライン|ガント/, { kind: "chart", chart: "timeline" }],
  [/サンキー|流れ図/, { kind: "chart", chart: "sankey" }],
  [/ツリーマップ/, { kind: "chart", chart: "treemap" }],
  [/サンバースト/, { kind: "chart", chart: "sunburst" }],
  [/箱ひげ|ボックスプロット|ばらつき/, { kind: "chart", chart: "box" }],
  [/レーダー/, { kind: "chart", chart: "radar" }],
  [/ファネル|じょうご|歩留まり|段ごとの残り/, { kind: "chart", chart: "funnel" }],
  [/地図|マップ|色分け|塗り分け/, { kind: "map" }],
  [/円グラフ|ドーナツ|割合|内訳|構成比/, { kind: "chart", chart: "pie" }],
  [/ヒートマップ|カレンダーヒート|曜日と時間|曜日と時刻/, { kind: "chart", chart: "heat" }],
  [/カレンダー|予定表|スケジュール/, { kind: "calendar" }],
  [/面グラフ/, { kind: "chart", chart: "area" }],
  [/折れ線|推移|移り変わり|傾向|トレンド/, { kind: "chart", chart: "line" }],
  [/棒グラフ|ランキング|順位|上位|多い順|少ない順/, { kind: "chart", chart: "bar" }],
  [/散布図/, { kind: "chart", chart: "scatter" }],
  [/ヒストグラム|分布/, { kind: "chart", chart: "hist" }],
  [/メーター|ゲージ|達成率/, { kind: "gauge" }],
  [/一覧|表で|表に|リスト|明細/, { kind: "table" }],
  [/グラフ/, { kind: "chart" }],
];

/** 言葉に書いた見せ方（「地図に」「表で」「円グラフ」「推移」…）。書いていなければ null。 */
export function shownIn(question: string): WordsShown | null {
  for (const [re, shown] of SAID) if (re.test(question)) return shown;
  return null;
}

/** 選んだ見せ方（パネルの中身）。problem: 言葉どおりにできなかった理由（""はなし）。 */
export interface WordsPick {
  kind: PanelKind;
  chart: NoteChart | null;
  map: LayerSpec[];
  number: NumberSpec | null;
  problem: string;
}

const isNum = (v: unknown) => (typeof v === "number" && Number.isFinite(v)) || typeof v === "bigint";

function chartOf(columns: string[], rows: SqlValue[][], kind?: ChartKind): NoteChart {
  // 足した形: 列の種類から見当（合う列がなければ自動の形）
  if (kind && isMoreKind(kind)) {
    const g = guessMore(kind, columnKinds(columns, rows));
    if (g) return chartToNote({ ...g, levels: g.levels ?? [] }, columns);
  }
  const auto: ChartSpec = autoSpec(columns, rows);
  let spec: ChartSpec = auto;
  if (kind && kind !== auto.kind) {
    const kinds = columnKinds(columns, rows);
    const nums = kinds.flatMap((k, i) => (k === "number" ? [i] : []));
    const label = auto.kind === "scatter" || auto.kind === "hist" ? kinds.findIndex((k) => k !== "number") : auto.x;
    const x = label >= 0 ? label : 0;
    const ys = auto.ys.length && auto.kind !== "hist" && auto.kind !== "scatter" ? auto.ys : [nums.find((i) => i !== x) ?? -1];
    if (kind === "scatter") spec = { kind, x: nums[0] ?? 0, ys: [nums[1] ?? nums[0] ?? -1], color: -1 };
    else if (kind === "hist") spec = { kind, x: nums[0] ?? 0, ys: [], color: -1 };
    else if (kind === "pie") spec = { kind, x, ys: [ys[0]], color: -1 };
    else if (kind === "heat") spec = { kind, x: kinds.indexOf("date") >= 0 ? kinds.indexOf("date") : x, ys: [ys[0]], color: -1 };
    else spec = { kind, x, ys, color: kind === "bar" ? -1 : auto.color };
  }
  return chartToNote(spec, columns);
}

/**
 * 見せ方を選ぶ: 言葉に書いたもの（できるとき）、なければ結果の形から
 * （1 行 1 数 → 数値、位置の列と数 → 地図、日付 → 折れ線、文字と数 → 棒、ほかは表）。
 */
export function pickShown(question: string, columns: string[], rows: SqlValue[][]): WordsPick {
  const said = shownIn(question);
  const none = { chart: null, map: [] as LayerSpec[], number: null, problem: "" };
  const kinds = columnKinds(columns, rows);
  const numAt = kinds.findIndex((k, i) => k === "number" && rows.some((r) => isNum(r[i])));
  const single = rows.length === 1 && numAt >= 0 && columns.length <= 2;
  const layer = autoLayer("結果", columns, rows as unknown[][]);
  const placed = typeof layer !== "string";
  const numberSpec = (): NumberSpec => ({ value: columns[numAt] ?? columns[0] ?? "", reference: "", unit: "" });
  if (said?.kind === "map") {
    if (placed) return { ...none, kind: "map", map: [layer] };
    const pick = pickShown(question.replace(/地図|マップ|色分け|塗り分け/g, ""), columns, rows);
    return { ...pick, problem: `地図は不可（${layer}）。${pick.kind === "table" ? "表" : pick.kind === "number" ? "数値" : "グラフ"}で表示` };
  }
  if (said?.kind === "table") return { ...none, kind: "table" };
  // カレンダー: 日時の列があるとき（列は見当。なければ表）
  if (said?.kind === "calendar") {
    if (dateColumns(columns, rows as unknown[][]).length) return { ...none, kind: "calendar" };
    return { ...none, kind: "table", problem: "日時の列がないためカレンダーは不可。表で表示" };
  }
  if (said?.kind === "gauge" && numAt >= 0) return { ...none, kind: "gauge", number: numberSpec() };
  if (said?.kind === "chart") {
    if (!rows.length || (single && !said.chart)) return single ? { ...none, kind: "number", number: numberSpec() } : { ...none, kind: "table" };
    return { ...none, kind: "chart", chart: chartOf(columns, rows, said.chart) };
  }
  if (single) return { ...none, kind: "number", number: numberSpec() };
  if (placed && numAt >= 0 && rows.length > 1 && (layer.place.kind === "area" || layer.draw === "area")) return { ...none, kind: "map", map: [layer] };
  if (!rows.length) return { ...none, kind: "table" };
  const labeled = kinds.some((k) => k !== "number");
  if (numAt >= 0 && labeled && rows.length <= 400 && columns.length <= 4) return { ...none, kind: "chart", chart: chartOf(columns, rows) };
  return { ...none, kind: "table" };
}

/** 言葉で作ったパネル（置き場所は足すときに決める）。 */
export function wordsPanel(question: string, answer: WordsAnswer, columns: string[], rows: SqlValue[][], taken: Iterable<string> = []): { panel: Panel; problem: string } {
  const pick = pickShown(question, columns, rows);
  const [w, h] = DEFAULT_SIZE[pick.kind];
  const panel: Panel = {
    id: panelId(taken), kind: pick.kind, title: answer.title || question.slice(0, 40), x: 0, y: 0, w, h, lang: "sql", text: answer.sql,
    chart: pick.chart, map: pick.map, number: pick.number, body: "", script: "", pick: null, data: "", link: defaultLink(pick.kind), build: null,
    note: `言葉で作成: ${question}`, ...(pick.kind === "calendar" ? { calendar: newCalendar() } : {}),
  };
  return { panel, problem: pick.problem };
}
