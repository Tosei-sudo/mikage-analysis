// 統合の種類: 分類・活動・個体。それぞれの一覧（活動と個体は、その画面を出したときに読む）と、似た名前の組。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { status } from "../core/esri";
import { hooks } from "../core/hooks";
import * as api from "./api";
import { listed } from "./listed";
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
/** アドレスの ID のうち、今あるもの（ないものは知らせる）。 */
export function knownOf(ids: readonly string[], things: ReadonlyMap<string, unknown>, noun: string): string[] {
  const here = ids.filter((id) => things.has(id));
  if (here.length < ids.length) status(`アドレスの${noun}${here.length ? "のうち、現在の分類体系にないものあり" : "は、現在の分類体系になし"}`, "warn");
  return here;
}
/** アドレスの ID を、一覧（things）で探してチェックする。 */
function pointAt(x: Merge, ids: readonly string[], check: (ids: string[]) => void): void {
  const here = knownOf(ids, x.spec.things.peek(), x.spec.noun);
  if (!here.length) return;
  batch(() => {
    x.tab.value = "all";
    x.query.value = "";
    check(here);
  });
}
st.pointed.merge = (ids) => pointAt(classes, ids, checkClasses);

// ---- 活動 --------------------------------------------------------------------------------------------------

/** 「記録の付け直し」の条件で、活動の言葉を選ぶ。 */
export const wordsWanted = signal(false);
export const wordList = listed(() => st.page.value === "activities" || st.page.value === "news" || (st.page.value === "relabel" && wordsWanted.value), api.activities);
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

export const memberList = listed(() => st.page.value === "individuals" || st.page.value === "news", api.individuals);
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
