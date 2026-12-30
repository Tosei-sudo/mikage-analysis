// 「データ管理」の状態: 分類と変更の記録、統合の指定と件数の確認、進み具合、手で直すもの、アドレス。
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
import { currentView, tabCount } from "../ui/views";
import * as api from "./api";
import type { Change, Detail, Home, Preview } from "./api";
import * as m from "./model";
import { similarOf } from "./similar";
import { type Gone, type Use, finderOf, usesOf } from "./uses";

const said = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const wait = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms));

// ---- 画面 --------------------------------------------------------------------------------------------------

export type Page = "merge" | "changes";
export const page = signal<Page>("merge");

// ---- 読んだもの ----------------------------------------------------------------------------------------------

export const home = signal<Home | null>(null);
/** 開いて読めなかった理由。 */
export const problem = signal("");
export const reading = signal(false);
export const tree = computed(() => m.treeOf(home.value?.classes ?? []));
export const groups = computed(() => similarOf(tree.value));
const people = computed(() => new Map((home.value?.people ?? []).map((p) => [p.user.toUpperCase(), p.name])));
/** 人の名前（分からなければユーザー名）。 */
export const nameOf = (user: string): string => people.value.get(user.toUpperCase()) || user;
/** 途中の変更（それまで次の統合は始められない）。 */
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
      checked.value = checked.peek().filter((id) => h.classes.some((c) => c.id === id));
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

// ---- 選ぶ --------------------------------------------------------------------------------------------------

export const query = signal("");
export const tab = signal<"classes" | "similar">("classes");
/** チェックした分類の ID（残す分類も。チェックした順）。 */
export const checked = signal<string[]>([]);
/** 選んだ「残す分類」の ID（"" は記録がいちばん多いもの）。 */
export const keeping = signal("");
export const picked = computed(() => checked.value.map((id) => tree.value.ids.get(id)).filter((n): n is m.Node => Boolean(n)));
export const kept = computed(() => m.keptOf(picked.value, keeping.value));
export const sources = computed(() => picked.value.filter((n) => n !== kept.value));

export const choices = signal<Record<string, string>>({});
export const keepNames = signal(true);
export const together = signal(false);
export const reason = signal("");

/** 開いている段（分類の ID。null はまだ選んでいない: はじめの開き方）。 */
const opened = signal<ReadonlySet<string> | null>(null);
/** はじめは、出る行が多すぎなければ大分類を全部、多ければ 1 つだけ開く。 */
export const open = computed<ReadonlySet<string>>(() => {
  if (opened.value) return opened.value;
  const roots = tree.value.roots.filter((r) => r.below.length);
  const rows = tree.value.roots.reduce((n, r) => n + 1 + r.below.length, 0);
  return new Set((rows <= 60 ? roots : roots.slice(0, 1)).map((r) => r.row.id));
});
export function flip(id: string): void {
  const next = new Set(open.peek());
  if (!next.delete(id)) next.add(id);
  opened.value = next;
}
/** 分類が見えるように、上の段を開く。 */
function reveal(nodes: m.Node[]): void {
  opened.value = new Set([...open.peek(), ...nodes.flatMap((n) => m.aboves(n).map((a) => a.row.id))]);
}

export function check(id: string, on: boolean): void {
  batch(() => {
    ended.value = null;
    checked.value = on ? [...checked.peek().filter((x) => x !== id), id] : checked.peek().filter((x) => x !== id);
    if (!checked.peek().length) forgetAsk();
  });
  writeHash();
}
/** この分類だけをチェックする（似た名前の組・アドレスから）。 */
export function checkOnly(ids: string[]): void {
  const nodes = ids.map((id) => tree.peek().ids.get(id)).filter((n): n is m.Node => Boolean(n));
  batch(() => {
    ended.value = null;
    forgetAsk();
    checked.value = nodes.map((n) => n.row.id);
    reveal(nodes);
  });
}
function forgetAsk(): void {
  batch(() => {
    keeping.value = "";
    choices.value = {};
    keepNames.value = true;
    together.value = false;
    reason.value = "";
  });
}
export function clear(): void {
  batch(() => { ended.value = null; checked.value = []; forgetAsk(); });
  writeHash();
}

// ---- 件数の確認 ----------------------------------------------------------------------------------------------

export const preview = signal<Preview | null>(null);
export const previewError = signal("");
export const counting = signal(false);
/** 押したときに件数が変わっていた（まだ書いていない。新しい件数を出している）。 */
export const moved = signal(false);
/** 選び終わるまで待つ時間。 */
const CALM = 350;

const asked = computed(() => {
  const target = kept.value?.row.id ?? "";
  const from = sources.value.map((n) => n.row.id);
  return target && from.length && from.length <= m.MOST && !half.value ? JSON.stringify({ sources: from, target, together: together.value }) : "";
});
let round = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** 件数を数える（何も書かない）。 */
export function countNow(): void {
  clearTimeout(timer);
  const ask = asked.peek();
  const mine = ++round;
  batch(() => { moved.value = false; previewError.value = ""; counting.value = Boolean(ask); });
  if (!ask) {
    preview.value = null;
    return;
  }
  timer = setTimeout(() => void (async () => {
    try {
      const p = await api.preview(JSON.parse(ask) as api.MergeAsk);
      if (mine === round) preview.value = p;
    } catch (e) {
      if (mine === round) batch(() => { preview.value = null; previewError.value = said(e); });
    } finally {
      if (mine === round) counting.value = false;
    }
  })(), CALM);
}
effect(() => { void asked.value; countNow(); });
effect(() => {
  const n = half.value && !half.value.running ? 1 : 0;
  if ((tabCount.peek().manage ?? 0) !== n) tabCount.value = { ...tabCount.peek(), manage: n };
});

/** 選んだ中身（選んでいなければ MIKAGE の既定）。 */
export const chosenOf = (c: api.Choice): string => choices.value[c.key] ?? c.chosen;

// ---- 実行 --------------------------------------------------------------------------------------------------

/** 頼んでいる間（ボタンを押せなくする）。 */
export const busy = signal(false);
async function act(what: string, work: () => Promise<void>): Promise<void> {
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

/** 変更ごとの、なくなった分類（分類 ID は変更の記録の答えにないので、このページで始めたものだけ）。 */
const goneOf = new Map<string, Gone[]>();

export const merge = (): Promise<void> => act("分類の統合", async () => {
  const p = preview.peek();
  if (!p) return;
  const picks = Object.fromEntries(p.choices.filter((c) => c.key in choices.peek()).map((c) => [c.key, choices.peek()[c.key]]));
  const gone = sources.peek().map((n) => ({ name: n.key, id: n.row.id }));
  const v = await api.merge({ sources: p.sources, target: p.target, together: together.peek(), keepNames: keepNames.peek(), choices: picks, reason: reason.peek().trim(), expect: p.expect });
  if (v.preview) {
    batch(() => { preview.value = v.preview!; moved.value = true; });
    return;
  }
  if (!v.change) return;
  goneOf.set(v.change.id, gone);
  begun(v.change);
});
export const resume = (id: string): Promise<void> => act("続きからの実行", async () => begun(await api.resume(id)));
export const undo = (id: string): Promise<void> => act("元に戻す操作", async () => begun(await api.undo(id)));

/** このページで始めた変更（途中で開き直したものは、した人で見分ける）。 */
const begunHere = new Set<string>();
function begun(c: Change): void {
  begunHere.add(c.id);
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
      checked.value = [];
      forgetAsk();
    });
  } else status(`${nameOf(c.by)} の${m.kindWord(c)}が終了（${m.stateWord(c)}）`);
  classesChanged.value++;
  // 分類の名前を持つ表を読んでいるダッシュボード・SQL は、読み直す
  afterWrite(sql.tables.peek().filter((t) => t.url && NAMING.has(t.kind)).map((t) => t.url));
}
/** 統合で書き換わる表（MIKAGE の core/data_manage/references.py）。 */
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
const look = (gone: Gone[], after: string): Use[] | null => (books.value ? usesOf(books.value.boards, books.value.shared, finderOf(gone, after, home.value?.classes ?? [])) : null);
/** 今の指定で、手で直すもの（null は、まだ読んでいない）。 */
export const uses = computed(() => (kept.value && sources.value.length ? look(sources.value.map((n) => ({ name: n.key, id: n.row.id })), kept.value.key) : []));
/** 終わった統合で、手で直すもの（今も残っているもの）。 */
export function usesAfter(c: Change): Use[] | null {
  if (c.kind !== "CLASS_MERGE" || c.state === "UNDONE") return [];
  return look(goneOf.get(c.id) ?? c.before.map((name) => ({ name })), c.after);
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
/** 今の画面のアドレス。 */
const addressNow = (): string => (page.peek() === "changes" ? `${HASH}/changes` : HASH);
export function writeHash(): void {
  if (currentView.peek() === "manage" && location.hash !== addressNow()) history.replaceState(null, "", addressNow());
}
export function show(next: Page): void {
  page.value = next;
  writeHash();
}
/** #data-manage/merge/<分類 ID>（MIKAGE の「分類体系の編集」から）: その分類にチェックを付ける。#data-manage/changes: 変更の記録。 */
export function readHash(): void {
  if (!home.peek() || !location.hash.startsWith(HASH)) return;
  if (location.hash === `${HASH}/changes`) {
    page.value = "changes";
    return;
  }
  page.value = "merge";
  const id = /^#data-manage\/merge\/([\w-]{1,64})$/.exec(location.hash)?.[1];
  if (!id) return;
  if (!tree.peek().ids.has(id)) return status("アドレスの分類は、今の分類体系になし", "warn");
  batch(() => { tab.value = "classes"; query.value = ""; checkOnly([id]); });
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
    void read().then(countNow);
  });
}
hooks.manage = { home, checked, preview, read, uses, groups };
