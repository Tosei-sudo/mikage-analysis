// 新着画像の窓口（MIKAGE の mikage/feed/…。QGIS_SKYWATCH の mikage/core/feed.py）。
// ページが送るのはカードの鍵とファイルの番号だけ（パス・URL は送らない）。検索・開く・判読済みは MIKAGE がする
// （判読済みの表に書くのは MIKAGE。このページは ArcGIS へ書かない）。
import { MIKAGE_GONE } from "../core/mikage";
import type { AreaChoices, Conditions, Choices, Details, FeedState, History, Last, Saved, SearchResult } from "./model";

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
  // 合言葉が違う（MIKAGE が新しく立てたサーバー）・新着画像のない MIKAGE
  if (res.status === 404) throw new FeedError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (!res.ok) throw new FeedError(message || `MIKAGE から応答なし（${res.status}）`);
  return value as T;
}

export const feedState = () => call<FeedState>("state");
export const feedSensors = (catalog: string) => call<{ sensors: string[] }>(`sensors?catalog=${encodeURIComponent(catalog)}`);
export const feedSearch = (conditions: Conditions) => call<SearchResult>("search", { conditions });
export const feedDetails = (key: string) => call<Details>("details", { key });
/** 「判読済み」（done: false で取消）: カードごとの判読済みの時刻（取消は null）。 */
export const feedDone = (keys: string[], done = true) => call<{ ok: boolean; done: Record<string, number | null> }>("done", { keys, done });
/** 判読の履歴（直近 days 日の自分の判読済み）。 */
export const feedHistory = (days: number) => call<History>(`history?days=${encodeURIComponent(String(days))}`);
export const feedLast = (last: { conditions: Conditions; interval: number; name: string; choices: Choices }) => call<{ last: Last }>("last", last);
export const feedSave = (name: string, conditions: Conditions, interval: number) => call<{ saved: Saved[]; name: string }>("save", { name, conditions, interval });
export const feedRename = (name: string, to: string) => call<{ saved: Saved[]; last: Last | null }>("rename", { name, to });
export const feedDelete = (name: string) => call<{ saved: Saved[]; last: Last | null }>("delete", { name });
export const feedAreas = () => call<AreaChoices>("areas");
export const feedSaveArea = (name: string, rings: number[][][]) =>
  call<{ saved: NonNullable<AreaChoices["saved"]>[number]; areas: AreaChoices }>("areas/save", { name, rings });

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

/** カードのサムネイル（MIKAGE がサインインのまま読み、手元に残したもの）。 */
export function thumbUrl(key: string): string {
  return `${BASE}thumb?key=${encodeURIComponent(key)}`;
}
