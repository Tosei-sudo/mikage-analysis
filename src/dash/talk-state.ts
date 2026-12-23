// ダッシュボードのコメントと変更履歴の状態と動き（決まりは comments.ts・revisions.ts、画面は TalkPane.tsx。書くのは MIKAGE）。
import { computed, effect, signal } from "@preact/signals-react";
import { status } from "../core/esri.js";
import { away } from "../core/link";
import { currentView } from "../ui/views";
import * as api from "./api";
import { type Comment, type Thread, markOf, openCounts, threadsOf, viewStateOf } from "./comments";
import type { Panel } from "./model";
import { homeId } from "./review";
import type { Past } from "./revisions";
import * as st from "./state";

export type Pane = "" | "comments" | "history" | "review";
/** 右の欄（1 度に 1 つ）。 */
export const pane = signal<Pane>("");
/** コメントの欄で見ているところ（null は全部、"" は画面全体、ほかはパネルの id）。 */
export const place = signal<string | null>(null);
/** 対応済みも出す。 */
export const showDone = signal(false);
/** コメント（null は読んでいない・読んでいる間）。 */
export const comments = signal<Comment[] | null>(null);
export const commentsError = signal("");
export const history = signal<Past[] | null>(null);
export const historyError = signal("");
/** 書き込みの答えを待っている（もう一度押しても頼まない）。 */
export const busy = signal(false);

/** 公開中の ID（コメントは、確認用で書いてもダッシュボードのもの。公開しても残る）。 */
const itemId = computed(() => (st.item.value ? homeId(st.item.value) : ""));
/** 開いているものの ID（変更履歴は、公開中と確認用で別）。 */
const versionsOf = computed(() => st.item.value?.id ?? "");
/** コメントを出すか（表があり、保存してあるダッシュボードで、大画面用でない）。 */
export const talking = computed(() => Boolean(itemId.value && !st.readOnly.value && st.listing.value?.comments && st.layout.value.use !== "wall"));
/** 変更履歴を出すか（編集中は出さない）。 */
export const tracking = computed(() => Boolean(itemId.value && !st.readOnly.value && st.listing.value?.revisions && !st.editing.value));
/** 公開前の確認用を見ているか（公開中との違い・点検を出せる）。 */
export const reviewing = computed(() => Boolean(st.item.value?.draftOf && st.item.value.revision > 0 && !st.editing.value && !st.viewing.value));
/** いま出す欄。 */
export const shownPane = computed((): Pane => (pane.value === "comments" && talking.value && !(st.editing.value && st.lookOpen.value) ? "comments"
  : pane.value === "history" && tracking.value ? "history" : pane.value === "review" && reviewing.value ? "review" : ""));

export const threads = computed<Thread[]>(() => threadsOf(comments.value ?? []));
/** 未対応の数（パネルごと。"" は画面全体）。 */
export const counts = computed(() => openCounts(threads.value));

/** 欄を開く・閉じる（編集中の「大きさと見た目」の欄と入れ替わる）。 */
export function openPane(which: Pane, at: string | null = null): void {
  if (which === "comments") {
    st.lookOpen.value = false;
    place.value = at;
  }
  pane.value = which;
}

/** ダッシュボードのコメントを開く（部品「通知の流れ」から。別のダッシュボードなら「戻る」で今のものに）。 */
export async function openTalk(id: string): Promise<void> {
  if (itemId.peek() !== id) await st.openOther(id);
  if (itemId.peek() === id) openPane("comments");
}

// ---- 読む ------------------------------------------------------------------------------------------

/** 読む・書くの順（あとから頼んだ答えだけを使う）。 */
let turn = 0;
async function loadComments(id: string): Promise<void> {
  const now = ++turn;
  try {
    const got = await api.comments(id);
    if (itemId.peek() !== id || turn !== now) return;
    comments.value = got;
    commentsError.value = "";
  } catch (e) {
    if (itemId.peek() === id) commentsError.value = (e as Error).message;
  }
}

async function loadHistory(id: string): Promise<void> {
  try {
    const got = await api.revisions(id);
    if (versionsOf.peek() !== id) return;
    history.value = got;
    historyError.value = "";
  } catch (e) {
    if (versionsOf.peek() === id) historyError.value = (e as Error).message;
  }
}

// 別のダッシュボードに移ったら、前のものを消して欄を閉じる
effect(() => {
  void itemId.value;
  comments.value = null;
  commentsError.value = "";
  place.value = null;
  pane.value = "";
});
// 公開中と確認用を切り替えたら、変更履歴だけ読み直す
effect(() => {
  void versionsOf.value;
  history.value = null;
  historyError.value = "";
});
// 開いたとき・全部を読み直したとき（「更新」・自動更新・つなぎ直したとき）
let due = false;
effect(() => {
  void st.asked.value;
  if (!talking.value || !itemId.value || due) return;
  // 開くと、移ったことと読み直しが続けて届く: 1 度だけ聞く
  due = true;
  queueMicrotask(() => {
    due = false;
    if (talking.peek()) void loadComments(itemId.peek());
  });
});
/** 欄を開いている間、ほかの人のコメントを見る間隔。 */
const EVERY = 60_000;
let timer = 0;
effect(() => {
  clearInterval(timer);
  if (shownPane.value !== "comments" || currentView.value !== "dashboard") return;
  timer = window.setInterval(() => { if (!document.hidden && !away.peek()) void loadComments(itemId.peek()); }, EVERY);
});
// 変更履歴: 欄を開いたときと、保存で版が進んだとき
effect(() => {
  if (shownPane.value === "history" && st.item.value) void loadHistory(versionsOf.value);
});

// ---- 書く ------------------------------------------------------------------------------------------

/** 書き込みは 1 つずつ。書けたら true（コメントは、書いたあとのものに）。 */
async function write(what: string, work: (id: string) => Promise<Comment[]>): Promise<boolean> {
  const id = itemId.peek();
  if (!id || busy.peek()) return false;
  busy.value = true;
  try {
    const got = await work(id);
    turn++;
    if (itemId.peek() === id) {
      comments.value = got;
      commentsError.value = "";
    }
    return true;
  } catch (e) {
    status(`${what}: ${(e as Error).message}`, "bad", true);
    return false;
  } finally {
    busy.value = false;
  }
}

/** 今の表示（期間・共通の条件・選択）。 */
export const viewNow = () => viewStateOf(st.bookmarkNow(""), st.selections.value.map((x) => x.label));

/** 書けるまで同じ ID で頼む（答えが届かず押し直しても 2 つにならない）。 */
let nextId = api.newDashId("DC-");
/** コメントを書く（panel はパネル、null は画面全体。parent は返信先）。 */
export async function add(body: string, to: { panel: Panel | null; title: string } | { parent: string }, withView: boolean): Promise<boolean> {
  const state = withView ? viewNow() : undefined;
  const ok = await write("コメントを書けない", (id) => api.addComment(id, {
    newId: nextId, body, ...("parent" in to ? { parent: to.parent } : to.panel ? { panel: to.panel.id, panelTitle: to.title } : {}), ...(state ? { state } : {}),
  }));
  if (ok) nextId = api.newDashId("DC-");
  return ok;
}

export const resolve = (c: Comment, done: boolean): Promise<boolean> => write(done ? "対応済みにできない" : "未対応に戻せない", (id) => api.resolveComment(id, c.id, done));

export async function remove(t: Thread, c: Comment): Promise<void> {
  const whole = c === t.first && t.replies.length > 0;
  const text = `${c.mine ? "" : `${c.author} の`}コメントを削除${whole ? `（返信 ${t.replies.length} 件も）` : ""}。取り消し不可`;
  if (!(await st.sure("コメントの削除", text, "削除", true))) return;
  await write("コメントを削除できない", (id) => api.deleteComment(id, c.id));
}

/** 「この表示にする」: 書いたときの期間・条件・選択に。 */
export function showAsWritten(c: Comment): void {
  if (c.state) st.applyBookmark(markOf(c.state), true, "コメントを書いたときの表示に");
}
