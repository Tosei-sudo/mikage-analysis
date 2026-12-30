// 「稼働状況」の状態: 確かめた結果（出したときと「最新を取得」で読む）、選んでいる行、「知らせを止める」。
// このページは何も確かめない（確かめるのは MIKAGE の scheduled_watch.py を登録した PC だけ）。
import { computed, signal } from "@preact/signals-react";
import { status } from "../core/esri";
import { inputAsk } from "../dash/input-api";
import * as api from "./api";
import { firstBad, itemsOf, when, type Board, type Incident, type Item } from "./uptime";

export const board = signal<Board | null>(null);
export const problem = signal("");
export const busy = signal(false);
/** 選んだ行（対象か出来事の id。"" は、はじめに選ぶもの）。 */
export const picked = signal("");

export type Shown = { item: Item } | { incident: Incident } | null;
export const shown = computed<Shown>(() => {
  const b = board.value;
  if (!b) return null;
  const item = itemsOf(b).find((i) => i.id === picked.value);
  if (item) return { item };
  const incident = b.incidents.find((i) => i.id === picked.value);
  if (incident) return { incident };
  const first = firstBad(b);
  return first && { item: first };
});

let turn = 0;
async function take(ask: () => Promise<Board>): Promise<boolean> {
  const mine = ++turn;
  busy.value = true;
  try {
    const got = await ask();
    if (mine === turn) { board.value = got; problem.value = ""; }
    return true;
  } catch (e) {
    if (mine === turn) problem.value = (e as Error).message;
    return false;
  } finally {
    if (mine === turn) busy.value = false;
  }
}
export const load = (): Promise<boolean> => take(api.uptime);

export const SPANS: [string, string][] = [["1h", "1 時間"], ["4h", "4 時間"], ["today", "今日いっぱい"]];
/** 知らせを止める（span: SPANS）・再開する。書くのは MIKAGE（共有フォルダの 1 ファイル）。 */
export async function mute(span: string, title: string): Promise<boolean> {
  const ok = await take(() => inputAsk<Board>("uptime/mute", { for: span, title }));
  const m = board.peek()?.mute;
  if (ok && m) status(`知らせを ${when(m.until, Date.now())} まで停止（確認と記録は続行）`, "ok");
  if (!ok) status(problem.peek(), "bad");
  return ok;
}
export async function unmute(): Promise<void> {
  const ok = await take(() => inputAsk<Board>("uptime/unmute", {}));
  status(ok ? "知らせを再開" : problem.peek(), ok ? "ok" : "bad");
}
