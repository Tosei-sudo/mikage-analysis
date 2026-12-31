// 統合の種類: 分類・活動・個体。それぞれの一覧（活動と個体は、その画面を出したときに読む）と、似た名前の組。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { status } from "../core/esri";
import { hooks } from "../core/hooks";
import * as api from "./api";
import { type Merge, mergeOf } from "./merge";
import * as m from "./model";
import { groupsOf, similarOf, similarWords } from "./similar";
import * as st from "./state";

// ---- 分類 --------------------------------------------------------------------------------------------------

const keyOf = (t: m.Thing): string => (t as m.Node).key;
export const classes = mergeOf({
  kind: "CLASS_MERGE", noun: "分類", page: "merge", aliases: true,
  things: computed(() => st.tree.value.ids), groups: computed(() => similarOf(st.tree.value)),
  blocked: (t, picked) => m.blocked(t as m.Node, picked as m.Node[]),
  gone: (t) => ({ name: keyOf(t), id: t.id }), after: keyOf,
});

/** 開いている段（分類の ID。null はまだ選んでいない: はじめの開き方）。 */
const opened = signal<ReadonlySet<string> | null>(null);
/** はじめは、出る行が多すぎなければ大分類を全部、多ければ 1 つだけ開く。 */
export const open = computed<ReadonlySet<string>>(() => {
  if (opened.value) return opened.value;
  const roots = st.tree.value.roots.filter((r) => r.below.length);
  const rows = st.tree.value.roots.reduce((n, r) => n + 1 + r.below.length, 0);
  return new Set((rows <= 60 ? roots : roots.slice(0, 1)).map((r) => r.id));
});
export function flip(id: string): void {
  const next = new Set(open.peek());
  if (!next.delete(id)) next.add(id);
  opened.value = next;
}
/** 分類だけをチェックし、見えるように上の段を開く。 */
export function checkClasses(ids: string[]): void {
  const nodes = ids.flatMap((id) => st.tree.peek().ids.get(id) ?? []);
  opened.value = new Set([...open.peek(), ...nodes.flatMap((n) => m.aboves(n).map((a) => a.id))]);
  classes.checkOnly(ids);
}
/** アドレスの ID を、一覧（things）で探してチェックする。 */
function pointAt(x: Merge, ids: readonly string[], check: (ids: string[]) => void): void {
  const here = ids.filter((id) => x.spec.things.peek().has(id));
  if (here.length < ids.length) status(`アドレスの${x.spec.noun}${here.length ? "のうち、今の分類体系にないものあり" : "は、今の分類体系になし"}`, "warn");
  if (!here.length) return;
  batch(() => {
    x.tab.value = "all";
    x.query.value = "";
    check(here);
  });
}
st.pointed.merge = (ids) => pointAt(classes, ids, checkClasses);

// ---- 一覧を読む ----------------------------------------------------------------------------------------------

/** 画面を出したときに読み、変更のあとや「更新」のあとに読み直す一覧。読み直す間は、前のものを出しておく。 */
export function listed<T>(pages: readonly st.Page[], read: () => Promise<T>) {
  const value = signal<T | null>(null);
  const error = signal("");
  let of = 0;
  const load = async (now: number): Promise<void> => {
    of = now;
    try {
      const v = await read();
      if (of === now) batch(() => { value.value = v; error.value = ""; });
    } catch (e) {
      if (of === now) error.value = st.said(e);
    }
  };
  effect(() => {
    const now = st.readings.value;
    if (pages.includes(st.page.value) && now && now !== of) void load(now);
  });
  return { value, error, again: () => void load(st.readings.peek()) };
}

// ---- 活動 --------------------------------------------------------------------------------------------------

export const wordList = listed(["activities", "news"], api.activities);
/** 範囲の大分類（"" はすべて）。 */
export const range = signal("");
/** 選べる範囲（活動のある大分類）。 */
export const ranges = computed(() => [...new Set((wordList.value.value?.activities ?? []).map((a) => a.root).filter(Boolean))]);
const words = computed(() => new Map(m.wordsIn(wordList.value.value?.activities ?? [], range.value).map((w) => [w.id, w])));
export const wordRows = computed(() => [...words.value.values()]);
export const activities = mergeOf({
  kind: "ACTIVITY_MERGE", noun: "活動", page: "activities", open: true, things: words, groups: computed(() => similarWords(wordRows.value)),
  more: computed(() => ({ root: range.value })), gone: (t) => ({ name: t.name }), after: (t) => t.name,
});
export function setRange(root: string): void {
  batch(() => {
    st.ended.value = null;
    range.value = root;
    // 新しい範囲にない言葉のチェックは外す
    activities.checked.value = activities.checked.peek().filter((id) => words.peek().has(id));
  });
}

// ---- 個体 --------------------------------------------------------------------------------------------------

export const memberList = listed(["individuals", "news"], api.individuals);
export const members = computed(() => new Map((memberList.value.value?.individuals ?? []).map((x) => [x.id, m.memberOf(x)])));
export const memberRows = computed(() => [...members.value.values()]);
export const individuals = mergeOf({
  kind: "MEMBER_MERGE", noun: "個体", page: "individuals", aliases: true, things: members, groups: computed(() => groupsOf(memberList.value.value?.alike ?? [], members.value)),
  gone: (t) => ({ name: t.name, id: t.id }), after: (t) => t.name,
});

/** アドレスの個体（一覧を読み終えたらチェックする）。 */
const wanted = signal<string[]>([]);
st.pointed.individuals = (ids) => { wanted.value = ids; };
effect(() => {
  if (!memberList.value.value || !wanted.value.length) return;
  const ids = wanted.peek();
  wanted.value = [];
  pointAt(individuals, ids, individuals.checkOnly);
});

effect(() => {
  st.names.value = { words: (wordList.value.value?.activities ?? []).map((a) => a.word), members: memberRows.value.flatMap((x) => [x.name, ...x.aliases]) };
});
Object.assign(hooks.manage as object, { classes, activities, individuals });
