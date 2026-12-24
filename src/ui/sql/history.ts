// クエリの履歴: SQL・SPARQL の画面で実行した問いを覚え、入力欄へ呼び出す（tsudo 2026-12-24「実行したクエリの履歴がほしい再呼び出ししたい」）。
// 残すのは MIKAGE（窓口 mikage/history、この PC のプロファイルの query_history.sqlite）。ブラウザには残さない（問いには地名や ID など
// 業務の値が入るため）。MIKAGE から開いていないとき・古い MIKAGE では、ページを閉じるまで。QGIS を閉じている間のものは、つなぎ直したら送る。
import { effect, signal } from "@preact/signals-react";
import { status } from "../../core/esri.js";
import { returned } from "../../core/link";
import { MIKAGE_GONE, mikage, windowJson } from "../../core/mikage";
import { type HistoryItem, type Place, type Query, type Run, added, keyOf } from "../../history/model";

const BASE = "mikage/history/";

/** 新しい順。 */
export const items = signal<HistoryItem[]>([]);
/** 履歴を呼び出しているところ（呼び出す前の入力も）。SQL・SPARQL の入力欄ごと。 */
export const places = signal<Record<Query["lang"], Place | null>>({ sql: null, sparql: null });
/** 一覧を読めなかった理由（"" は読めた）。 */
export const problem = signal("");

/** まだ MIKAGE に送っていないもの。 */
let waiting: Run[] = [];
let sending: Promise<void> | null = null;

/** MIKAGE に頼む（答えは、そのあとの履歴のすべて）。 */
const ask = async (what: string, body?: unknown): Promise<HistoryItem[] | null> =>
  (await windowJson<{ items?: HistoryItem[] } | null>(BASE + what, body, (m) => new Error(m)))?.items ?? null;
/** MIKAGE の履歴に、まだ送っていないものを重ねて一覧にする。 */
const take = (list: HistoryItem[] | null): void => { if (list) items.value = waiting.reduce(added, list); };

async function send(): Promise<void> {
  while (waiting.length) {
    const [run] = waiting;
    let list: HistoryItem[] | null = null;
    try {
      list = await ask("add", run);
    } catch (e) {
      const why = (e as Error).message;
      if (why === MIKAGE_GONE) return; // つなぎ直したら送る
      status(`履歴の保存に失敗: ${why}`, "warn");
    }
    waiting = waiting.filter((x) => x !== run);
    take(list);
  }
}
/** 送っていないものを送る（送っている途中なら、それに続けて送られる）。 */
const flush = (): Promise<void> => (sending ??= send().finally(() => { sending = null; }));

/** 実行した問いを履歴に足す。 */
export function remember(run: Omit<Run, "at">): void {
  const now: Run = { ...run, at: Date.now() };
  items.value = added(items.value, now);
  if (!mikage.history) return;
  waiting.push(now);
  void flush();
}

/** 一覧を読み直す（別のページで実行したものも）。 */
export async function load(): Promise<void> {
  if (!mikage.history) return;
  try {
    take(await ask("list"));
    problem.value = "";
  } catch (e) {
    problem.value = (e as Error).message;
  }
}

async function change(what: string, body: unknown, here: (list: HistoryItem[]) => HistoryItem[]): Promise<void> {
  if (!mikage.history) {
    items.value = here(items.value);
    return;
  }
  try {
    take(await ask(what, body));
  } catch (e) {
    status(`履歴の変更に失敗: ${(e as Error).message}`, "bad");
  }
}

export const pin = (x: HistoryItem, pinned: boolean): Promise<void> =>
  change("pin", { key: x.key, pinned }, (list) => list.map((y) => (keyOf(y) === keyOf(x) ? { ...y, pinned } : y)));
export const remove = (x: HistoryItem): Promise<void> => change("delete", { key: x.key }, (list) => list.filter((y) => keyOf(y) !== keyOf(x)));
/** 固定したもののほかをすべて消す。 */
export const clear = (): Promise<void> => change("clear", {}, (list) => list.filter((y) => y.pinned));

effect(() => { if (returned.value && waiting.length) void flush(); });
