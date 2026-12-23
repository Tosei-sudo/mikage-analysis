// ダッシュボードの「承認してから公開」の状態と動き（決まりは review.ts、画面は ReviewPane.tsx。書くのは MIKAGE）。
import { computed, effect, signal } from "@preact/signals-react";
import { status } from "../core/esri.js";
import { timeText } from "../core/zone";
import * as api from "./api";
import type { DashItem } from "./model";
import { type Can, type Check, canOf, changeRows, checksOf, isAsked, panelMarks } from "./review";
import { changesText, describeChanges } from "./revisions";
import { isLinked } from "./shared";
import { latest, readBook } from "./shared-book";
import * as st from "./state";
import * as talk from "./talk-state";

// ---- 公開中との違い ------------------------------------------------------------------------------------

/** 確認用と比べる公開中（読んでいる間は null）。 */
const published = signal<DashItem | null>(null);
export const publishedError = signal("");
/** 比べる公開中の ID と版（"" は、確認用を見ていない）。 */
const wanted = computed(() => (talk.reviewing.value ? `${st.item.value!.draftOf}\n${st.item.value!.published}` : ""));
effect(() => {
  const key = wanted.value;
  published.value = null;
  publishedError.value = "";
  if (key) void read(key);
});
async function read(key: string): Promise<void> {
  try {
    const got = await api.one(key.split("\n")[0]);
    // 共通の指標は、開いている確認用と同じ今の定義で比べる（控えの古さを違いに数えない）
    if (got.layout && isLinked(got.layout)) {
      await readBook();
      got.layout = latest(got.layout);
    }
    if (wanted.peek() === key) published.value = got;
  } catch (e) {
    if (wanted.peek() === key) publishedError.value = (e as Error).message;
  }
}

/** 公開中との違い（読んでいる間は null）。 */
export const rows = computed(() => (published.value && talk.reviewing.value ? changeRows(st.versionOf(published.value), st.versionOf(st.item.value!)) : null));
const NO_MARKS: ReturnType<typeof panelMarks> = new Map();
/** パネルに付ける印（違いの欄を開いている間だけ。閉じれば、公開したあとと同じ見た目）。 */
export const marks = computed(() => (talk.shownPane.value === "review" && rows.value ? panelMarks(rows.value) : NO_MARKS));
/** 自動の点検（読んでいる間は null）。 */
export const checks = computed((): Check[] | null => checksOf(st.layout.value.panels, st.results.value, st.dataResults.value));

/** この人ができること。 */
export const can = computed((): Can => (st.item.value ? canOf(st.item.value, st.listing.value?.user ?? "") : { ask: false, unask: false, approve: false, alone: false }));
/** 一覧の「公開の申請」に出す数。 */
export const askedCount = computed(() => (st.listing.value?.items ?? []).filter(isAsked).length);

// 承認を頼まれた確認用を開いたら、違いの欄も出す（狭い画面では、押したときだけ）
const ROOMY = 1100;
let seen = "";
effect(() => {
  const it = st.item.value;
  const key = it && can.value.approve ? `${it.id}\n${it.revision}` : "";
  if (key === seen) return;
  seen = key;
  if (key && window.innerWidth >= ROOMY) queueMicrotask(() => { if (!talk.pane.peek()) talk.openPane("review"); });
});

// ---- 動き --------------------------------------------------------------------------------------------

/** メモを書く窓（申請・差し戻し）。 */
export const writingNote = signal<"" | "ask" | "return">("");

/** 頼みが、ほかの人の保存・公開で通らなかったとき: 新しいものを出して、もう一度見てもらう。 */
async function refused(e: unknown, it: DashItem, what: string): Promise<void> {
  const why = st.refusedBy(e);
  if (st.item.peek()?.id !== it.id || !why) return status(`${what}: ${(e as Error).message}`, "bad", true);
  const home = why === "gone" ? it.draftOf! : it.id;
  if (await st.openSame(home)) status(why === "gone" ? `${what}: 確認用なし（ほかの人が公開したか、削除した）。公開中を表示` : `${what}: ほかの人が先に変更。新しい版を表示したので、もう一度確認`, "warn", true);
}

/** 確認用への頼み（1 つずつ）。通ったら true。 */
async function act(what: string, work: (it: DashItem) => Promise<string>): Promise<boolean> {
  const it = st.item.peek();
  if (!it?.draftOf) return false;
  return (await st.alone("review", async () => {
    try {
      const done = await work(it);
      void st.loadList();
      if (done) status(done);
      return true;
    } catch (e) {
      await refused(e, it, what);
      return false;
    }
  })) ?? false;
}

/** 公開を申請する（note はメモ）。 */
export const ask = (note: string): Promise<boolean> => act("公開を申請できない", async (it) => {
  st.takeAsked(await api.askReview(it.id, it.revision, note));
  return `「${it.title}」の公開を申請（承認できるのは、ほかの「編集できる」人）`;
});
export const unask = (): Promise<boolean> => act("申請を取り消せない", async (it) => {
  st.takeAsked(await api.unaskReview(it.id));
  return `「${it.title}」の公開の申請を取り消し`;
});
/** 差し戻す（note は理由）。 */
export const sendBack = (note: string): Promise<boolean> => act("差し戻せない", async (it) => {
  st.takeAsked(await api.sendBack(it.id, it.revision, note));
  return `「${it.title}」を ${it.asked?.by ?? "申請した人"} に差し戻し`;
});

/** 公開する（承認して。alone は、作成者が承認なしで）。 */
export async function publish(alone = false): Promise<boolean> {
  const it = st.item.peek();
  const was = published.peek();
  if (!it?.draftOf || !was) return false;
  const n = rows.peek()?.length ?? 0;
  const text = `「${it.title}」の確認用（変更 ${n} か所）を全員に反映。今の公開中は変更履歴に残り、戻せる${alone ? "。承認なしで公開したことも変更履歴に残る" : ""}`;
  if (!(await st.sure(alone ? "承認なしで公開" : "承認して公開", text, "公開", alone))) return false;
  return act("公開できない", async () => {
    const { item, note } = await api.publish(it.draftOf!, it.revision, it.published ?? 0, changesText(describeChanges(st.versionOf(was), st.versionOf(it))), alone);
    if (st.item.peek()?.id === it.id) await st.openSame(item.id);
    status(`「${item.title}」を公開（版 ${item.revision}${note ? `。${note}` : ""}）`, note ? "warn" : undefined);
    return "";
  });
}

/** 申請・差し戻しの時刻の言葉。 */
export const at = (time: number | null): string => (time === null ? "" : timeText(time));
