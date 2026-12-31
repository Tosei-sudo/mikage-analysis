// 「データ管理」の状態: 画面、分類と変更の記録、実行と進み具合、手で直すもの、アドレス。統合の指定と件数は merge.ts、種類ごとのものは merges.ts、記録の付け直しは relabel.ts。
// 書き換えるのは MIKAGE（この PC の QGIS の中の処理）で、ページは進み具合を聞くだけ。読んだものはこのページのメモリの中だけ。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { classesChanged } from "../core/changed";
import { status } from "../core/esri";
import { hooks } from "../core/hooks";
import { returned } from "../core/link";
import { servedByMikage } from "../core/mikage";
import * as dashApi from "../dash/api";
import type { Board } from "../dash/impact";
import { afterWrite } from "../dash/input-api";
import type { SharedItem } from "../dash/shared";
import * as sql from "../ui/sql/state";
import { currentView } from "../ui/views";
import * as api from "./api";
import type { Change, Detail, Home } from "./api";
import { stopped } from "./count";
import * as m from "./model";
import { type Gone, type Use, finderOf, usesOf } from "./uses";

export const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

// ---- 画面 --------------------------------------------------------------------------------------------------

export type Page = "merge" | "activities" | "individuals" | "relabel" | "news" | "check" | "changes" | "deleted";
export const page = signal<Page>("merge");

// ---- 読んだもの ----------------------------------------------------------------------------------------------

export const home = signal<Home | null>(null);
/** 開いて読めなかった理由。 */
export const problem = signal("");
export const reading = signal(false);
/** 読んだ回数（活動・個体の一覧は、これが変わったら読み直す）。 */
export const readings = signal(0);
export const tree = computed(() => m.treeOf(home.value?.classes ?? []));
const people = computed(() => new Map((home.value?.people ?? []).map((p) => [p.user.toUpperCase(), p.name])));
/** 人の名前（分からなければユーザー名）。 */
export const nameOf = (user: string): string => people.value.get(user.toUpperCase()) || user;
/** 途中の変更（それまで次の統合・付け直しは始められない）。 */
export const half = computed<Change | null>(() => home.value?.changes.find((c) => c.id === home.value!.open) ?? null);
/** このページで終わりまで見た変更（右の欄に結果を出す）。 */
export const ended = signal<Detail | null>(null);

let turn = 0;
/** 分類と変更の記録を読む（開いたとき・終わったとき・「更新」・つなぎ直したとき）。 */
export async function read(): Promise<void> {
  const mine = ++turn;
  reading.value = true;
  try {
    const h = await api.home();
    if (mine !== turn) return;
    batch(() => {
      home.value = h;
      problem.value = "";
      readings.value++;
    });
    if (h.open) void follow(h.open);
  } catch (e) {
    if (mine !== turn) return;
    if (home.peek()) status(`データ管理の取得に失敗: ${said(e)}`, "bad");
    else problem.value = said(e);
  } finally {
    if (mine === turn) reading.value = false;
  }
}

/** 聞いた変更を、記録の一覧に入れる。 */
function put(c: Change): void {
  const h = home.peek();
  if (!h) return;
  const has = h.changes.some((x) => x.id === c.id);
  home.value = {
    ...h, changes: has ? h.changes.map((x) => (x.id === c.id ? { ...x, ...c } : x)) : [c, ...h.changes],
    open: m.isHalf(c) ? c.id : h.open === c.id ? null : h.open,
  };
}

// ---- 実行 --------------------------------------------------------------------------------------------------

/** 件数の数え直し（種類ごと。merge.ts・relabel.ts が入れる）。 */
export const recount = new Set<() => void>();
export const countAll = (): void => { for (const f of recount) f(); };
/** この人の変更が終わったとき（種類ごと。merge.ts・relabel.ts が入れる）。 */
export const finished = new Set<(c: Change) => void>();

/** 頼んでいる間（ボタンを押せなくする）。 */
export const busy = signal(false);
export async function act(what: string, work: () => Promise<void>): Promise<void> {
  if (busy.peek()) return;
  busy.value = true;
  try {
    await work();
  } catch (e) {
    status(`${what}に失敗: ${said(e)}`, "bad");
    // ほかの人が先に始めた・もう終わっていた: 今の様子に
    void read();
  } finally {
    busy.value = false;
  }
}

/** 変更ごとの、なくなったもの（ID は変更の記録の答えにないので、このページで始めたものだけ）。 */
const goneOf = new Map<string, Gone[]>();
export const resume = (id: string): Promise<void> => act("続きからの実行", async () => begun(await api.resume(id)));
export const undo = (id: string): Promise<void> => act("元に戻す操作", async () => begun(await api.undo(id)));

/** このページで始めた変更（途中で開き直したものは、した人で見分ける）。 */
const begunHere = new Set<string>();
export function begun(c: Change, gone?: Gone[]): void {
  begunHere.add(c.id);
  if (gone) goneOf.set(c.id, gone);
  batch(() => {
    ended.value = null;
    looking.value = "";
    put(c);
  });
  void follow(c.id);
}

/** 進み具合を聞く間隔: この人の PC で実行中・ほかの人が実行中。 */
const [OWN, OTHER] = [1200, 5000];
let following = "";
/** 途中の変更を、止まるか終わるまで見る。 */
async function follow(id: string): Promise<void> {
  if (following === id) return;
  following = id;
  let missed = 0;
  let c = home.peek()?.changes.find((x) => x.id === id);
  while (following === id && c?.running) {
    await wait(c.by.toUpperCase() === home.peek()?.user.toUpperCase() || c.back !== null ? OWN : OTHER);
    try {
      c = await api.progress(id);
      missed = 0;
      put(c);
    } catch {
      // QGIS を閉じた・通信: 少し待っても戻らなければやめる（つなぎ直したら read が見直す）
      if (++missed > 5) break;
    }
  }
  if (following === id) following = "";
  if (c && !m.isHalf(c)) await finish(c);
}
async function finish(c: Change): Promise<void> {
  // ほかの人の変更: 自分の選びかけは残し、終わったことだけを知らせる
  const own = begunHere.has(c.id) || c.by.toUpperCase() === home.peek()?.user.toUpperCase();
  const [d] = await Promise.all([own ? api.change(c.id).catch(() => null) : null, read()]);
  if (own) {
    batch(() => {
      if (d) ended.value = d;
      for (const f of finished) f(c);
    });
  } else status(`${nameOf(c.by)} の${m.kindWord(c)}が終了（${m.stateWord(c)}）`);
  classesChanged.value++;
  // 分類の名前を持つ表を読んでいるダッシュボード・SQL は、読み直す
  afterWrite(sql.tables.peek().filter((t) => t.url && NAMING.has(t.kind)).map((t) => t.url));
}
/** 統合・付け直しで書き換わる表（MIKAGE の core/data_manage/references.py）。 */
const NAMING = new Set(["TBL_OBSERVATION", "TBL_TAXONOMY", "TBL_TAXONOMY_MEMBER", "TBL_ALERT_RULE", "TBL_REFERENCE_INFO", "TBL_KNOWLEDGE_LINK", "TBL_KNOWLEDGE_FIGURE",
  "TBL_ORG_LINK", "TBL_TRAINING_EXERCISE", "TBL_TRAINING_ANSWER", "TBL_GLOSSARY", "TBL_DATA_CHANGE", "TBL_DATA_CHANGE_ITEM"]);

// ---- 手で直すもの ----------------------------------------------------------------------------------------------

/** ダッシュボードと共通の指標（はじめて要るときに読む。null はまだ）。 */
const books = signal<{ boards: Board[]; shared: SharedItem[] } | null>(null);
export const booksError = signal("");
/** 手で直すものの一覧の窓。 */
export const usesOpen = signal(false);
let asking: Promise<void> | null = null;
export function readBooks(): void {
  if (books.peek() || !servedByMikage()) return;
  asking ??= (async () => {
    try {
      const l = await dashApi.list();
      const [boards, shared] = await Promise.all([l.ready ? dashApi.layouts() : [], l.metrics ? dashApi.metrics().then((b) => b.items) : []]);
      batch(() => { books.value = { boards, shared }; booksError.value = ""; });
    } catch (e) {
      booksError.value = said(e);
    } finally {
      asking = null;
    }
  })();
}
/** 読み直す（直したあとで、残りを確かめる）。 */
export function rereadBooks(): void {
  books.value = null;
  readBooks();
}
/** 今ある名前（長い名前の一部を、なくなる名前と取りちがえないため）。活動・個体の名前は、読んだら merges.ts が足す。 */
export const names = signal<{ words: string[]; members: string[] }>({ words: [], members: [] });
const allNames = computed(() => [...(home.value?.classes ?? []).flatMap((c) => [m.keyOf(c.path), c.path.at(-1)!, ...c.aliases]), ...names.value.words, ...names.value.members]);
/** なくなる名前が出てくるもの（null は、まだ読んでいない）。 */
export const look = (gone: Gone[], after: string): Use[] | null => (books.value ? usesOf(books.value.boards, books.value.shared, finderOf(gone, after, allNames.value)) : null);
export const isMerge = (c: Pick<Change, "kind">): boolean => c.kind.endsWith("_MERGE");
/** 「記録の付け直し」。 */
export const isRelabel = (c: Pick<Change, "kind">): boolean => c.kind.endsWith("_RELABEL");
/** 「データの点検」で直したこと。 */
export const isFix = (c: Pick<Change, "kind">): boolean => c.kind === "DATA_FIX" || c.kind === "DATA_NUMBER";
/** 終わった統合で、手で直すもの（今も残っているもの）。 */
export function usesAfter(c: Change): Use[] | null {
  if (!isMerge(c) || c.state === "UNDONE") return [];
  const roots = tree.value.roots.map((r) => r.name);
  return look(goneOf.get(c.id) ?? c.before.map((name) => ({ name: m.bareName(c, name, roots) })), m.bareName(c, c.after, roots));
}

// ---- 変更の記録 ----------------------------------------------------------------------------------------------

/** 中身を見ている変更の ID（"" は閉じている）。 */
export const looking = signal("");
export const detail = signal<Detail | null>(null);
export const detailError = signal("");
export async function openChange(id: string): Promise<void> {
  batch(() => { looking.value = id; detail.value = null; detailError.value = ""; });
  try {
    const d = await api.change(id);
    if (looking.peek() === id) detail.value = d;
  } catch (e) {
    if (looking.peek() === id) detailError.value = said(e);
  }
}
/** 元に戻す前に確かめている変更。 */
export const undoing = signal<Change | null>(null);

// ---- アドレス ------------------------------------------------------------------------------------------------

const HASH = "#data-manage";
const HASH_OF: Record<Page, string> = { merge: HASH, activities: `${HASH}/activities`, individuals: `${HASH}/individuals`, relabel: `${HASH}/relabel`, news: `${HASH}/news`, check: `${HASH}/check`, changes: `${HASH}/changes`, deleted: `${HASH}/deleted` };
/** 画面の中の切り替えの、アドレスの続き（relabel.ts が入れる）。 */
export const under: Partial<Record<Page, () => string>> = {};
export function writeHash(): void {
  const now = HASH_OF[page.peek()] + (under[page.peek()]?.() ?? "");
  if (currentView.peek() === "manage" && location.hash !== now) history.replaceState(null, "", now);
}
export function show(next: Page): void {
  page.value = next;
  writeHash();
}
/** アドレスの ID（「,」で並べる）にチェックを付ける・その分類に絞る（merges.ts と relabel.ts が入れる）。 */
export const pointed: Record<"merge" | "individuals" | "relabel", (ids: string[]) => void> = { merge: () => {}, individuals: () => {}, relabel: () => {} };
/** #data-manage/…: 画面。#data-manage/merge/<分類 ID>（MIKAGE の「分類体系の編集」から）・#data-manage/individuals/<個体 ID>,<個体 ID> は、チェックも付ける。
 * #data-manage/relabel/<分類 ID> は、その分類の記録に絞る。#data-manage/relabel/activity は、活動の付け直し。 */
export function readHash(): void {
  if (!home.peek() || !location.hash.startsWith(HASH)) return;
  const [, name, ids] = /^#data-manage\/(merge|individuals|relabel)\/([\w,%-]{1,2000})$/.exec(location.hash) ?? [];
  if (!ids) {
    page.value = (Object.keys(HASH_OF) as Page[]).find((p) => HASH_OF[p] === location.hash) ?? "merge";
    if (page.peek() === "relabel") pointed.relabel([]);
    return;
  }
  page.value = name as Page;
  pointed[name as keyof typeof pointed](ids.replaceAll("%2C", ",").split(",").filter(Boolean));
}

let watching = false;
export function watch(): void {
  if (watching) return;
  watching = true;
  // ほかの画面から戻ったとき: アドレスを合わせる（#data-manage/merge/… で来たときは、その分類にチェック）
  currentView.subscribe((v) => {
    if (v !== "manage" || !home.peek()) return;
    setTimeout(() => {
      if (location.hash === HASH) writeHash();
      else readHash();
      void read();
    });
  });
  let back = returned.peek();
  returned.subscribe((n) => {
    if (n === back) return;
    back = n;
    following = "";
    void read().then(countAll);
  });
}
effect(() => { stopped.value = half.value && !half.value.running ? 1 : 0; });
hooks.manage = { home, read };
