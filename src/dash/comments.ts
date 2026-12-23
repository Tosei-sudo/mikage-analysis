// ダッシュボードのコメントの決まり（DOM なし。単体テストが読む）。書くのは MIKAGE（core/dashboard_comments.py。表 TBL_DASHBOARD_COMMENT）。
// コメントはパネル 1 つか画面全体に付く。返信は最初のコメントに 1 段。「対応済み」は最初のコメントに付き、つながりごと閉じる。
// 書いたときの表示（期間・共通の条件・選択）もいっしょに残し、「この表示にする」で戻す。
import { type Bookmark, type Panel, bookmarksOf } from "./model";
import { periodLabel, periodRange } from "./period";

/** 書いたときの表示（表の VIEW_STATE。結果の行は入れない）。 */
export interface ViewState {
  period?: string;
  /** 「直近 30 日」のような動く期間の、書いたときの始まりと終わりの日。 */
  range?: [string, string];
  values: Bookmark["values"];
  sels: Bookmark["sels"];
  /** 札の言葉（条件の値・選択）。 */
  words: string[];
}

export interface Comment {
  id: string;
  /** 付けたパネル（"" は画面全体）と、書いたときの題。 */
  panel: string;
  panelTitle: string;
  /** 返信なら最初のコメントの ID。 */
  parent: string;
  body: string;
  state: ViewState | null;
  author: string;
  mine: boolean;
  at: number | null;
  /** 対応済みにした人と日時（null は未対応）。 */
  doneBy: string;
  doneAt: number | null;
  canDelete: boolean;
}

/** 書くコメント（newId は答えが届かず書き直しても 2 つにならないように）。 */
export interface NewComment {
  newId: string;
  body: string;
  panel?: string;
  panelTitle?: string;
  parent?: string;
  state?: ViewState;
}

/** 1 つの話（最初のコメントと返信）。 */
export interface Thread {
  first: Comment;
  replies: Comment[];
}

/** コメント（古い順）を話に分ける。動きの新しい話が先（最初のコメントが消えた返信は、それだけの話に）。 */
export function threadsOf(list: Comment[]): Thread[] {
  const by = new Map<string, Thread>();
  for (const c of list) if (!c.parent) by.set(c.id, { first: c, replies: [] });
  for (const c of list) {
    if (!c.parent) continue;
    const t = by.get(c.parent);
    if (t) t.replies.push(c);
    else by.set(c.parent, { first: c, replies: [] });
  }
  const last = (t: Thread) => Math.max(...[t.first, ...t.replies].map((c) => c.at ?? 0));
  return [...by.values()].sort((a, b) => last(b) - last(a));
}

/** 未対応の話の数（パネルの id ごと。"" は画面全体）。 */
export function openCounts(threads: Thread[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const { first } of threads) if (first.doneAt === null) out.set(first.panel, (out.get(first.panel) ?? 0) + 1);
  return out;
}

/** 欄に出す話（panel が null なら全部。対応済みは done のときだけ）。 */
export const shownThreads = (threads: Thread[], panel: string | null, done: boolean): Thread[] =>
  threads.filter(({ first }) => (panel === null || first.panel === panel) && (done || first.doneAt === null));

/** 付けたところの言葉（今のパネルの題。なくなったパネルは書いたときの題）。 */
export function placeOf(c: Pick<Comment, "panel" | "panelTitle">, panels: Panel[], titleOf: (p: Panel) => string): { title: string; gone: boolean } {
  if (!c.panel) return { title: "画面全体", gone: false };
  const p = panels.find((x) => x.id === c.panel);
  return p ? { title: titleOf(p), gone: false } : { title: c.panelTitle || "パネル", gone: true };
}

const WORDS_MAX = 8;
/** 今の表示を残す（mark は bookmarkNow の組、labels は選択の言葉）。残すものがなければ undefined。 */
export function viewStateOf(mark: Omit<Bookmark, "name">, labels: string[], now: number = Date.now()): ViewState | undefined {
  const words = [...Object.values(mark.values), ...labels].map((x) => x.trim()).filter(Boolean);
  if (!mark.period && !words.length && !mark.sels.length) return undefined;
  const range = mark.period ? periodRange(mark.period, now) : ["", ""] as [string, string];
  return {
    ...(mark.period ? { period: mark.period } : {}), ...(range[0] || range[1] ? { range } : {}),
    values: mark.values, sels: mark.sels, words: [...new Set(words)].slice(0, WORDS_MAX).map((x) => (x.length > 60 ? `${x.slice(0, 59)}…` : x)),
  };
}

/** 動く期間（「直近 30 日」）の、書いたときの範囲が今と違うか。 */
function moved(s: ViewState, now: number): boolean {
  if (!s.period || !s.range || s.period.includes("~")) return false;
  const [lo, hi] = periodRange(s.period, now);
  return lo !== s.range[0] || hi !== s.range[1];
}

/** 札の言葉（「直近 30 日（11/24〜12/23）・千葉港」。期間も条件もなければ ""）。 */
export function stateWords(s: ViewState | null, now: number = Date.now()): string {
  if (!s) return "";
  const day = (d: string) => (d ? `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}` : "");
  const period = s.period && s.period !== "all" ? `${periodLabel(s.period)}${moved(s, now) ? `（${day(s.range![0])}〜${day(s.range![1])}）` : ""}` : "";
  return [period, ...s.words].filter(Boolean).join("・");
}

/** 「この表示にする」の組: 動く期間は、書いたときの範囲が今と違えばその日付で。 */
export function markOf(s: ViewState, now: number = Date.now()): Bookmark {
  const period = moved(s, now) ? `${s.range![0]}~${s.range![1]}` : s.period;
  return { name: "コメントを書いたときの表示", values: s.values, sels: s.sels, ...(period ? { period } : {}) };
}

/** 表から読んだ書いたときの表示（読めなければ null）。 */
export function viewStateFrom(v: unknown): ViewState | null {
  if (!v || typeof v !== "object") return null;
  const x = v as Partial<Record<keyof ViewState, unknown>>;
  const [mark] = bookmarksOf([{ name: "-", values: x.values, sels: x.sels, period: x.period }]);
  const texts = (y: unknown) => (Array.isArray(y) ? y.filter((z): z is string => typeof z === "string") : []);
  const range = texts(x.range);
  return {
    ...(mark.period ? { period: mark.period } : {}), ...(range.length === 2 ? { range: range as [string, string] } : {}),
    values: mark.values, sels: mark.sels, words: texts(x.words).slice(0, WORDS_MAX),
  };
}

/** 頭文字の丸（名前の最初の 1 文字。英字は大きく）。 */
export const initialOf = (name: string): string => ([...name.trim()][0] ?? "?").toUpperCase();
