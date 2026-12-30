// 画面「ナレッジ」の状態: 記事の一覧（本文つき。検索はページの中で）、左の欄で選んだ所、開いている記事、承認・手入れ、アドレス。
// 書くほう（下書き・保存・写真）は writing.ts。読んだものは、このページのメモリの中だけ（ブラウザには何も残さない）。
import { batch, computed, signal } from "@preact/signals-react";
import { classesChanged } from "../core/changed";
import { status } from "../core/esri";
import { hooks } from "../core/hooks";
import { returned } from "../core/link";
import { currentView, tabCount } from "../ui/views";
import * as api from "./api";
import type { Article, Conflict, Home, Revision, Saved, Shelf, Uncovered, Whole } from "./api";
import * as m from "./model";

const call = api.call;
const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));

// ---- 読んだもの ----------------------------------------------------------------------------------------------

export const home = signal<Home | null>(null);
export const shelf = signal<Shelf>({ now: 0, articles: [], mine: [], waiting: [] });
/** 開いて読めなかった理由。 */
export const problem = signal("");
export const uncovered = signal<Uncovered | null>(null);
export const uncoveredError = signal("");

const index = computed(() => ({
  people: new Map((home.value?.people ?? []).map((p) => [p.user.toUpperCase(), p.name])),
  articles: new Map(shelf.value.articles.map((a) => [a.id, a])),
}));
/** 人の名前（利用者の表になければユーザー名）。 */
export const nameOf = (user: string): string => index.value.people.get(user.toUpperCase()) || user;
export const articleOf = (id: string): Article | undefined => index.value.articles.get(id);
export const tree = computed(() => m.treeOf(home.value?.classes ?? []));
const pages = computed(() => shelf.value.articles.map((a) => m.pageOf(a, tree.value)));

// ---- 探す ---------------------------------------------------------------------------------------------------

export const where = signal<m.Where>(m.EVERYWHERE);
export const query = signal("");
export const words = computed(() => m.wordsOf(query.value));
/** 検索の言葉に当たる記事（しまったものも）。 */
export const found = computed(() => m.search(pages.value, words.value));
/** 選んだ所の記事（言葉で絞って。言葉がなければ新しい順、見直しの時期は古い順）。 */
export const hits = computed<m.Hit[]>(() => {
  const w = where.value;
  const here = m.onShelf(words.value.length || w.care ? shelf.value.articles : [...shelf.value.articles].sort(m.newest), w, shelf.value.now);
  if (!words.value.length) return here.map((a) => ({ a, rank: 0, line: "" }));
  const on = new Set(here.map((a) => a.id));
  return found.value.filter((h) => on.has(h.a.id));
});
/** 左の欄の件数（種類・分類は検索の言葉で絞ったあと、手入れは全部の中で）。 */
export const counts = computed(() => m.countsOf(found.value.map((h) => h.a), where.value, shelf.value.now));
export const care = computed(() => m.countsOf(shelf.value.articles, m.EVERYWHERE, shelf.value.now));

export function choose(next: Partial<m.Where>): void {
  const now = where.peek();
  // 種類と分類は重ねる。手入れを選ぶと、その 2 つは外れる
  where.value = next.care ? { ...m.EVERYWHERE, care: next.care } : { ...now, care: "", ...next };
  if (next.care) query.value = "";
  if (next.care === "uncovered") void readUncovered();
}
export function setQuery(q: string): void {
  query.value = q;
  // 記事の並びのない所（下書き・承認待ち・記事のない分類）で探したら、全部の記事から
  if (q.trim() && ["mine", "waiting", "uncovered"].includes(where.peek().care)) where.value = m.EVERYWHERE;
}

async function readUncovered(): Promise<void> {
  try {
    uncovered.value = await call<Uncovered>("uncovered");
    uncoveredError.value = "";
  } catch (e) {
    uncoveredError.value = said(e);
  }
}

// ---- 読み取り ------------------------------------------------------------------------------------------------

let opening: Promise<void> | null = null;
/** はじめて出したとき・つなぎ直したとき: すべて読む。 */
export function open(): Promise<void> {
  opening ??= (async () => {
    try {
      const [h, list] = await Promise.all([call<Home>("home"), call<Shelf>("list")]);
      batch(() => {
        home.value = h;
        take(list);
        problem.value = "";
      });
      readHash();
      // 件数を出すので、開いたときに（遅れても、ほかは使える）
      void readUncovered();
    } catch (e) {
      problem.value = said(e);
    } finally {
      opening = null;
    }
  })();
  return opening;
}
function take(list: Shelf): void {
  shelf.value = list;
  tabCount.value = { ...tabCount.peek(), knowledge: list.waiting.length + list.mine.filter((r) => r.state === "RETURNED").length };
}

let refreshing: Promise<void> | null = null;
/** 一覧を読み直す（quiet: 失敗を出さない。3 分ごとと、前に出たとき）。 */
export function refresh(quiet = true): Promise<void> {
  if (!home.peek()) return open();
  refreshing ??= (async () => {
    try {
      take(await call<Shelf>("list"));
      // 開いている記事が、ほかの人の手で動いた
      const w = whole.peek();
      const now = w && articleOf(w.article?.id ?? "");
      if (now && w.article && (now.revision !== w.article.revision || now.archived !== w.article.archived || now.checkedAt !== w.article.checkedAt)) await reload();
    } catch (e) {
      if (!quiet) status(`ナレッジの取得に失敗: ${said(e)}`, "bad");
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

const CALM = 3 * 60_000;
let watching = false;
/** 画面が出ている間の読み直し（3 分ごと・前に出たとき・つなぎ直したとき）。 */
export function watch(): void {
  if (watching) return;
  watching = true;
  const look = () => { if (currentView.peek() === "knowledge" && !document.hidden) void refresh(); };
  setInterval(look, CALM);
  document.addEventListener("visibilitychange", look);
  let first = true;
  currentView.subscribe((v) => {
    if (first || v !== "knowledge") { first = false; return; }
    // ほかの画面から戻ったとき: アドレスを合わせる（#knowledge/… で来たときは、その記事を開く）
    setTimeout(() => {
      if (location.hash === "#knowledge") writeHash();
      else readHash();
      look();
    });
  });
  let back = returned.peek();
  returned.subscribe((n) => {
    if (n === back) return;
    back = n;
    void (problem.peek() || !home.peek() ? open() : refresh(false));
    if (wholeError.peek()) void reload();
  });
  // 「データ管理」で分類を統合した・元に戻した: 分類の木と、記事のつなぎ先
  let classes = classesChanged.peek();
  classesChanged.subscribe((n) => {
    if (n === classes) return;
    classes = n;
    void open().then(reload);
  });
}

// ---- 開いている記事 --------------------------------------------------------------------------------------------

/** 開いている記事の ID（"" はなし）。 */
export const opened = signal("");
export const whole = signal<Whole | null>(null);
export const wholeError = signal("");
/** 見ている版（"" は公開中の記事。ほかは、承認を待つ版か自分の下書きの ID）。 */
export const looking = signal("");
let turn = 0;

/** 記事を開く前に確かめる（書きかけがあれば writing.ts が下書きに残す。false なら開かない）。 */
export const leaving = { ask: async (): Promise<boolean> => true };

/** 記事を開く（一覧・本文のリンク・アドレスから）。 */
export async function openArticle(id: string): Promise<void> {
  if (!(await leaving.ask())) return;
  batch(() => {
    if (opened.peek() !== id) {
      whole.value = null;
      looking.value = "";
    }
    opened.value = id;
    wholeError.value = "";
  });
  writeHash();
  await reload();
}
export function closeArticle(): void {
  turn++;
  batch(() => {
    opened.value = "";
    whole.value = null;
    wholeError.value = "";
    looking.value = "";
  });
  writeHash();
}
/** 開いている記事を読み直す。 */
export async function reload(): Promise<void> {
  const id = opened.peek();
  if (!id) return;
  const mine = ++turn;
  try {
    const w = await call<Whole>(api.ask("article", { id }));
    if (mine !== turn) return;
    batch(() => {
      whole.value = w;
      wholeError.value = "";
      if (!versionOf(w, looking.peek())) looking.value = firstLook(w);
    });
  } catch (e) {
    if (mine !== turn) return;
    batch(() => {
      whole.value = null;
      wholeError.value = said(e);
    });
  }
}
/** 公開前の版（承認を待つ版・自分の書いているもの）。 */
export const versionOf = (w: Whole, id: string): Revision | undefined => (id ? [...w.waiting, ...(w.mine ? [w.mine] : [])].find((r) => r.id === id) : undefined);
/** はじめに見せる版: 承認できる人には承認を待つ版、公開前の記事は自分の版、ほかは公開中のもの。 */
const firstLook = (w: Whole): string => (w.can.decide && w.waiting[0] ? w.waiting[0].id : w.article ? "" : w.mine?.id ?? "");

/** 公開した版（本文つき）。 */
export const revisionOf = (article: string, revision: number): Promise<Revision> => call<Revision>(api.ask("revision", { article, revision }));

// ---- 手入れ -------------------------------------------------------------------------------------------------

/** 頼んでいる間（ボタンを押せなくする）。 */
export const busy = signal(false);
/** 頼んで、一覧と記事を読み直す。断られたら理由を出して false。 */
async function act(what: string, work: () => Promise<unknown>): Promise<boolean> {
  if (busy.peek()) return false;
  busy.value = true;
  try {
    await work();
    await Promise.all([refresh(false), reload()]);
    return true;
  } catch (e) {
    status(`${what}に失敗: ${said(e)}`, "bad");
    return false;
  } finally {
    busy.value = false;
  }
}
export const check = (id: string): Promise<boolean> => act("見直しの記録", async () => { await call("checked", { id }); status("確かめた日を記録"); });
export const archive = (id: string, archived: boolean): Promise<boolean> => act(archived ? "しまう操作" : "戻す操作", async () => { await call("archive", { id, archived }); status(archived ? "記事をしまった" : "記事を一覧に戻した"); });
export const setManager = (id: string, user: string): Promise<boolean> => act("管理人の変更", async () => { await call("manager", { id, user }); status(`管理人を変更: ${user ? nameOf(user) : "担当「管理者」の人"}`); });
export const withdraw = (id: string): Promise<boolean> => act("取り下げ", async () => { await call("withdraw", { id }); status("取り下げて下書きに戻した"); });
export async function discard(id: string): Promise<void> {
  const last = !whole.peek()?.article;
  if (await act("下書きの破棄", async () => { if (last) closeArticle(); await call("discard", { id }); })) status("下書きを破棄");
}

/** 承認しようとしたが、そのあとに別の版が公開されていた（確かめる窓）。 */
export const late = signal<{ rev: Revision; conflict: Conflict; note: string } | null>(null);
export async function decide(rev: Revision, action: "approve" | "return", note: string, over = false): Promise<boolean> {
  let clash: Conflict | undefined;
  const done = await act(action === "approve" ? "承認" : "差し戻し", async () => {
    const v = await call<Saved>("decide", { id: rev.id, action, note, ...(over ? { over } : {}) });
    clash = v.conflict;
    if (!clash) status(action === "approve" ? "承認して公開" : `${nameOf(rev.by)} に差し戻し`);
  });
  late.value = clash ? { rev, conflict: clash, note } : null;
  return done && !clash;
}

// ---- 確かめる窓 ------------------------------------------------------------------------------------------------

export const asking = signal<{ title: string; text: string; go: string; bad: boolean; answer: (v: boolean) => void } | null>(null);
/** 確かめる（go のボタンで true）。前の確かめが出ていれば、前のほうは「キャンセル」にする。 */
export function sure(title: string, text: string, go: string, bad = false): Promise<boolean> {
  asking.peek()?.answer(false);
  return new Promise<boolean>((done) => {
    asking.value = { title, text, go, bad, answer: (v) => { asking.value = null; done(v); } };
  });
}

// ---- アドレス ---------------------------------------------------------------------------------------------------

/** #knowledge・#knowledge/KN-XXXXXXXX（MIKAGE の通知・記録フォームの窓・リンクから開く）。 */
export const addressOf = (id: string): string => `#knowledge${id ? `/${id}` : ""}`;
let seenHash = "";
export function writeHash(): void {
  if (currentView.peek() !== "knowledge") return;
  const next = addressOf(opened.peek());
  if (location.hash !== next) history.replaceState(null, "", next);
  seenHash = next;
}
export function readHash(): void {
  if (!location.hash.startsWith("#knowledge") || !home.peek()) return;
  const id = /^#knowledge\/(KN-[\w-]{1,60})$/.exec(location.hash)?.[1] ?? "";
  if (location.hash === seenHash || id === opened.peek()) { seenHash = location.hash; return; }
  seenHash = location.hash;
  if (id) void openArticle(id).then(writeHash);
  else closeArticle();
}
hooks.knowledge = { home, shelf, whole, opened, where, query, hits, refresh, openArticle };
