// 新着画像の窓口（MIKAGE の mikage/feed/…。QGIS_SKYWATCH の mikage/core/feed.py）。
// カタログを読むのはこのページ（search.ts）。MIKAGE には検索の作り（plan）を聞き、見つけた画像（カードの鍵・画像 ID・
// 版のオブジェクト ID）を渡す（marks）。ほかに送るのはカードの鍵とファイルの番号だけ（パス・URL は送らない）。
// サムネイル・画像ファイル・写っている地物・開く・判読済みは MIKAGE がする（判読済みの表に書くのは MIKAGE。このページは ArcGIS へ書かない）。
import { MIKAGE_GONE, mikage, refusals } from "../core/mikage";
import type { AreaChoices, Conditions, Choices, Details, FeedState, History, Last, MapView, Saved } from "./model";
import type { Found, Marks, Plan } from "./search";

/** 頼みが通らなかったとき（MIKAGE の理由をそのまま）。 */
export class FeedError extends Error {}

const BASE = "mikage/feed/";

async function call<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store" });
  } catch {
    throw new FeedError(MIKAGE_GONE);
  }
  const text = await res.text();
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch { /* JSON でない答え */ }
  const message = (value as { error?: { message?: string } } | null)?.error?.message;
  if (!res.ok && message) refusals.add(message);
  // 新着画像のない MIKAGE
  if (res.status === 404) throw new FeedError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (!res.ok) throw new FeedError(message || `MIKAGE から応答なし（${res.status}）`);
  return value as T;
}

export const feedState = () => call<FeedState>("state");
export const feedSensors = (catalog: string) => call<{ sensors: string[] }>(`sensors?catalog=${encodeURIComponent(catalog)}`);
/** 検索の作り（カタログごとの問い・役割・列）。 */
export const feedPlan = (conditions: Conditions) => call<Plan>("plan", { conditions });
/** 見つけた画像を MIKAGE に渡し（カードが要るときに MIKAGE が読む）、判読済み・画像の評価・観測記録の数（cap: 表示の上限を超えないものの）を聞く。 */
export const feedMarks = (images: Found[], cap = "") => call<Marks>("marks", { images, ...(cap ? { cap } : {}) });
export const feedDetails = (key: string) => call<Details>("details", { key });
/** 「判読済み」（done: false で取消）: カードごとの判読済みの時刻（取消は null）と、書いた表の URL（wrote。前の MIKAGE にはない）。 */
export const feedDone = (keys: string[], done = true) => call<{ ok: boolean; done: Record<string, number | null>; wrote?: string[] }>("done", { keys, done });
/** 判読の履歴（直近 days 日の自分の判読済み）。 */
export const feedHistory = (days: number) => call<History>(`history?days=${encodeURIComponent(String(days))}`);
export const feedLast = (last: { conditions: Conditions; interval: number; name: string; choices: Choices }) => call<{ last: Last }>("last", last);
export const feedSave = (name: string, conditions: Conditions, interval: number) => call<{ saved: Saved[]; name: string }>("save", { name, conditions, interval });
export const feedRename = (name: string, to: string) => call<{ saved: Saved[]; last: Last | null }>("rename", { name, to });
export const feedDelete = (name: string) => call<{ saved: Saved[]; last: Last | null }>("delete", { name });
export const feedAreas = () => call<AreaChoices>("areas");
export const feedSaveArea = (name: string, rings: number[][][]) =>
  call<{ saved: NonNullable<AreaChoices["saved"]>[number]; areas: AreaChoices }>("areas/save", { name, rings });

/** 画像を開くときの地図の向き・投影法（MIKAGE の画像カタログのドックの設定を読む・変える）。 */
export const feedView = () => call<MapView>("view");
export const feedSetView = (change: Partial<Pick<MapView, "orientation" | "matchCrs">>) => call<MapView>("view", change);

export interface Done {
  ok: boolean;
  key: string;
  message?: string;
  opened?: number;
}

/** 「MIKAGE で開く」（files: 画像ファイルの番号。なければすべて）・「MIKAGE の地図に表示」・「ファイルなしで記録」。 */
export function feedCommand(name: "open" | "map" | "record", key: string, extra: { files?: number[]; closePrevious?: boolean } = {}): Promise<Done> {
  return call<Done>(name, { key, ...extra });
}

/**
 * カードのサムネイル（MIKAGE がサインインのまま読み、手元に残したもの）。ブラウザが 1 時間覚えるので、ページを開いたときの
 * MIKAGE の起動の印を付ける（QGIS を起動し直してから開いたページでは、読み直す）。
 */
export function thumbUrl(key: string): string {
  return `${BASE}thumb?key=${encodeURIComponent(key)}&run=${encodeURIComponent(mikage.run)}`;
}
