// 「新しく増えた項目」の状態: 未確認と確認済みの一覧、絞り込み、開いている項目、選んだもの、右の欄に出した統合。
// 件数・似た名前・同じ段のほかのものは、統合の画面と同じ一覧（merges.ts）から。決めたことを書くのは MIKAGE。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { hooks } from "../core/hooks";
import { listed } from "./listed";
import * as m from "./model";
import type { Merge } from "./merge";
import * as ms from "./merges";
import * as api from "./news-api";
import type { About, Item, Kept, Type } from "./news-api";
import * as n from "./news-model";
import { type Group, similarWords } from "./similar";
import { countUnseen, unseen } from "./count";
import * as st from "./state";

export const list = listed(() => st.page.value === "news", api.news);
export const news = list.value;

// ---- 似た名前と件数 --------------------------------------------------------------------------------------------

/** 新しい項目のある大分類の、活動の言葉と似た名前の組。 */
const wordsOf = computed(() => {
  const rows = ms.wordList.value.value?.activities ?? [];
  const roots = new Set([...(news.value?.news ?? []), ...(news.value?.kept ?? [])].filter((i) => i.type === "word").map((i) => i.kind));
  return new Map([...roots].map((root) => {
    const words = m.wordsIn(rows, root);
    return [root, { words, by: new Map(words.map((w) => [w.id, w])), groups: similarWords(words) }];
  }));
});
const lookup = computed<n.Lookup>(() => ({
  thing: ({ type, id, name, kind }) => (type === "class" ? st.tree.value.ids.get(id) : type === "member" ? ms.members.value.get(id) : wordsOf.value.get(kind)?.by.get(name)),
  groups: ({ type, kind }): readonly Group<m.Thing>[] => (type === "class" ? ms.classes.spec.groups.value : type === "member" ? ms.individuals.spec.groups.value : wordsOf.value.get(kind)?.groups ?? []),
}));
/** 同じ段のほかのもの（記録の多い順）。 */
export function besides({ i, t, alike }: n.Row): m.Thing[] {
  if (!t) return [];
  if (i.type === "class") return n.besidesClass(st.tree.value, t as m.Node, alike);
  return n.besides(i.type === "word" ? wordsOf.value.get(i.kind)?.words ?? [] : ms.memberRows.value.filter((x) => x.kind === (t as m.Member).kind), t, alike);
}
/** 分類の個体の数（下の分類も）。 */
export const membersIn = (c: m.Node): number => ms.memberRows.value.filter((x) => x.kind === c.key || x.kind.startsWith(`${c.key} > `)).length;

// ---- 一覧 --------------------------------------------------------------------------------------------------

/** 並べるもの: 未確認か確認済み、種類（"" はすべて）、似た名前のないものだけ。 */
export const side = signal<"news" | "kept">("news");
export const type = signal<Type | "">("");
export const plain = signal(false);
export const rows = computed<n.Row<Item | Kept>[]>(() => n.rowsOf<Item | Kept>(news.value?.[side.value] ?? [], lookup.value));
export const shown = computed(() => n.shownOf(rows.value, { type: type.value, plain: plain.value }));

/** 選んだときの、次に開く順。 */
const trail = signal<string[]>([]);
export const current = computed(() => n.currentOf(shown.value, trail.value));
export function open(key: string): void {
  batch(() => {
    leave();
    trail.value = n.trailOf(shown.peek(), key);
  });
}

const chosen = signal<ReadonlySet<string>>(new Set());
/** 選んだもの（出ている行の中で）。 */
export const picked = computed(() => shown.value.filter((r) => chosen.value.has(r.key)));
export function pick(key: string, on: boolean): void {
  const next = new Set(chosen.peek());
  if (on) next.add(key);
  else next.delete(key);
  chosen.value = next;
}
export const pickAll = (on: boolean): void => { chosen.value = new Set(on ? shown.peek().map((r) => r.key) : []); };
// 並べるものを変えたら、選んだものは外す
effect(() => { void [side.value, type.value, plain.value]; chosen.value = new Set(); });

// ---- 使っている人と最近の記録 -----------------------------------------------------------------------------------

/** 開いた項目の中身（読み直すまで持つ）。文字は、読めなかった理由。 */
export const abouts = signal<ReadonlyMap<string, About | string>>(new Map());
let of = 0;
const asking = new Set<string>();
async function look(key: string, i: Item): Promise<void> {
  if (asking.has(key)) return;
  asking.add(key);
  const now = of;
  const v = await api.about(i).catch(st.said);
  asking.delete(key);
  if (now === of) abouts.value = new Map(abouts.peek()).set(key, v);
}
export function lookAgain(): void {
  const r = current.peek();
  if (!r) return;
  abouts.value = new Map([...abouts.peek()].filter(([key]) => key !== r.key));
}
effect(() => {
  const now = st.readings.value;
  if (now === of) return;
  of = now;
  asking.clear();
  abouts.value = new Map();
});
effect(() => {
  const r = current.value;
  if (st.page.value === "news" && r && !abouts.value.has(r.key)) void look(r.key, r.i);
});

// ---- 統合 --------------------------------------------------------------------------------------------------

const merging = signal<Merge | null>(null);
/** 右の欄に出す統合（指定・実行中・結果）。チェックを外して 1 つになったら、項目に戻る。 */
export const pane = computed(() => {
  const x = merging.value;
  return x && (st.half.value || st.ended.value?.kind === x.spec.kind || x.checked.value.length > 1) ? x : null;
});
const KIND: Record<Type, Merge> = { class: ms.classes, word: ms.activities, member: ms.individuals };
/** 開いている項目を、今ある target に統合する（残すのは target）。 */
export function mergeInto(r: n.Row, target: m.Thing): void {
  const x = KIND[r.i.type];
  batch(() => {
    if (r.i.type === "word") ms.setRange(r.i.kind);
    x.checkOnly([target.id, r.t!.id]);
    x.keeping.value = target.id;
    merging.value = x;
  });
}
/** 統合の欄を閉じて、項目に戻る。 */
export function leave(): void {
  const x = merging.peek();
  if (!x) return;
  batch(() => {
    merging.value = null;
    x.clear();
  });
}
// ほかの画面に移ったら、右の欄だけ戻す（チェックは統合の画面に残る）
effect(() => { if (st.page.value !== "news") merging.value = null; });

// ---- 決める --------------------------------------------------------------------------------------------------

/** MIKAGE が一度に受ける数。 */
const MOST = 1000;
/** 一覧を読み直さずに、決めた項目を未確認と確認済みの間で動かす。 */
function moved(items: readonly api.Key[], to: "news" | "kept", d: { by: string; at: number }): void {
  const v = news.peek();
  if (!v) return;
  const keys = new Set(items.map(n.keyOf));
  const [from, into] = to === "kept" ? [v.news, v.kept] : [v.kept, v.news];
  const rest = from.filter((i) => !keys.has(n.keyOf(i)));
  const going = from.filter((i) => keys.has(n.keyOf(i)));
  news.value = to === "kept" ? { ...v, news: rest, kept: [...going.map((i): Kept => ({ ...i, how: "keep", decidedBy: d.by, decidedAt: d.at })), ...v.kept] }
    : { ...v, kept: rest as Kept[], news: [...going.map(({ type, id, name, kind, typed, by, team, at }) => ({ type, id, name, kind, typed, by, team, at })), ...into].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)) };
}
const decide = (what: string, to: "news" | "kept", ask: (items: readonly api.Key[]) => Promise<api.Decided>, items: readonly api.Key[]): Promise<void> => st.act(what, async () => {
  for (let at = 0; at < items.length; at += MOST) {
    const part = items.slice(at, at + MOST);
    const d = await ask(part);
    batch(() => {
      moved(d.items, to, d);
      const done = new Set(part.map(n.keyOf));
      chosen.value = new Set([...chosen.peek()].filter((k) => !done.has(k)));
    });
    // ほかの人が統合・削除したものがあった: 今の一覧に
    if (d.items.length < part.length) list.again();
  }
});
export const keep = (items: readonly api.Key[]): Promise<void> => decide("「このまま」の保存", "kept", api.keep, items);
export const back = (items: readonly api.Key[]): Promise<void> => decide("未確認に戻す操作", "news", api.back, items);
export const start = (days: number): Promise<void> => st.act("開始", async () => { news.value = await api.start(days); });

// 未確認の数（左の並びと ☰ メニュー）: この画面で読んだもの。ほかの画面で統合したときは、数だけ聞く
effect(() => { if (news.value) unseen.value = news.value.started ? news.value.news.length : 0; });
st.finished.add(() => { if (st.page.peek() !== "news") void countUnseen(); });
hooks.dataNews = { news, rows, current };
