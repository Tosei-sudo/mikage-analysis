// 「記録の付け直し」の状態: 条件 → 対象物の一覧（MIKAGE に聞く） → 選んだ対象物と付け直す先 → 件数の確認 → 実行。計算は relabel-model.ts。
// 条件・並べ替えは終わっても残し、選んだものと付け直す先は外す。
import { batch, computed, effect, signal } from "@preact/signals-react";
import * as api from "./relabel-api";
import type { Found, RelabelAsk, RelabelPreview, Where } from "./relabel-api";
import { askOn } from "./asking";
import { listed } from "./listed";
import { knownOf, wordsWanted } from "./merges";
import * as m from "./model";
import * as rm from "./relabel-model";
import * as st from "./state";
import type { Use } from "./uses";

export const KIND = "CLASS_RELABEL";

// ---- 条件 --------------------------------------------------------------------------------------------------

export const conds = signal<rm.Conds>(rm.NONE);
/** 開いている札（"" はなし）。 */
export const editing = signal<rm.Key | "">("");
/** 条件の候補（地域・衛星・記録者・確度）。 */
export const options = listed(() => st.page.value === "relabel", api.conditions);
export const areas = computed(() => rm.areaKeys(options.value.value?.areas ?? []));
export const wrong = computed(() => (conds.value.areas.length && !options.value.value ? "" : rm.wrongOf(conds.value, areas.value)));

export function edit(key: rm.Key | ""): void {
  if (key === "activities") wordsWanted.value = true;
  editing.value = key;
}
export function put(patch: Partial<rm.Conds>): void {
  conds.value = { ...conds.peek(), ...patch };
  st.writeHash();
}
export function drop(key: rm.Key): void {
  batch(() => {
    if (editing.peek() === key) editing.value = "";
    conds.value = rm.without(conds.peek(), key);
    if (!rm.any(conds.peek())) picks.value = new Set();
  });
  st.writeHash();
}

// ---- 対象物の一覧 --------------------------------------------------------------------------------------------

/** どの読み直しで聞くか（画面を出している間だけ進む。地域の番号は候補と同じ読み直しのものを使う）。 */
const turn = signal(0);
effect(() => { if (st.page.value === "relabel") turn.value = conds.value.areas.length ? options.at.value : st.readings.value; });
const due = computed(() => {
  const where = !turn.value || wrong.value ? null : rm.whereOf(conds.value, areas.value);
  return where ? JSON.stringify([where, turn.value]) : "";
});
/** 出ている一覧と、それを聞いた条件。 */
export const found = askOn<Found & { where: Where }>(due, async (ask) => {
  const [where] = JSON.parse(ask) as [Where, number];
  return { ...(await api.records(where, KIND)), where };
}, { said: st.said, got: (v) => {
  // 条件から外れたものは、選んだままにしない
  const here = new Set(v.things.map((t) => t.id));
  if ([...picks.peek()].some((id) => !here.has(id))) picks.value = new Set([...picks.peek()].filter((id) => here.has(id)));
} });

export const look = signal<"cards" | "table">("cards");
export const sort = signal<{ key: rm.SortKey; back: boolean }>({ key: "length", back: false });
export const sortBy = (key: rm.SortKey): void => { sort.value = { key, back: sort.peek().key === key && !sort.peek().back }; };
export const rows = computed(() => rm.sorted(found.value.value?.things ?? [], sort.value.key, sort.value.back));
/** 分類がいくつもあるか（1 つなら、どの対象物も同じなので出さない）。 */
export const mixed = computed(() => new Set(rows.value.map((t) => t.classId || t.kind)).size > 1);

// ---- 選んだ対象物 --------------------------------------------------------------------------------------------

export const picks = signal<ReadonlySet<string>>(new Set());
/** 選んだ数（条件を直している途中で、一覧が出ていない間は 0）。 */
export const chosen = computed(() => (found.value.value ? picks.value.size : 0));
/** 続けて選ぶとき（Shift）の始まり。 */
let anchor = "";
export function pick(next: ReadonlySet<string>): void {
  if (st.half.peek()) return;
  batch(() => { st.ended.value = null; picks.value = next; });
  st.writeHash();
}
export function flip(id: string, range: boolean): void {
  pick(rm.flipped(picks.peek(), rows.peek().map((t) => t.id), id, range ? anchor : ""));
  anchor = id;
}

// ---- 付け直す先 ----------------------------------------------------------------------------------------------

export const way = signal<"pick" | "make">("pick");
/** 今ある分類の ID。 */
export const target = signal("");
export const name = signal("");
/** 新しい分類の上の分類の ID（"" は大分類として。null は選んでいない: 選んだ対象物の分類から決める）。 */
export const above = signal<string | null>(null);
export const parent = computed(() => {
  if (above.value !== null) return above.value;
  const kinds = rows.value.filter((t) => picks.value.has(t.id)).map((t) => t.kind);
  return st.tree.value.by.get(rm.parentFor(kinds))?.id ?? "";
});
/** 同じ対象物の、条件の外の記録も。 */
export const rest = signal(true);
export const reason = signal("");
/** 付け直す先の名前（"" はまだ）。 */
export const destination = computed(() => (way.value === "make" ? name.value.trim() : st.tree.value.ids.get(target.value)?.name ?? ""));

function forget(): void {
  batch(() => {
    picks.value = new Set();
    way.value = "pick";
    target.value = "";
    name.value = "";
    above.value = null;
    rest.value = true;
    reason.value = "";
  });
}

// ---- 件数の確認と実行 ------------------------------------------------------------------------------------------

/** 押したときに中身が変わっていた（まだ書いていない。新しい中身を出している）。 */
export const moved = signal(false);
const asked = computed(() => {
  const at = found.value.value;
  if (!at || !picks.value.size || !destination.value || st.half.value) return "";
  const to: Partial<RelabelAsk> = way.value === "make" ? { make: { name: name.value.trim(), parent: parent.value } } : { target: target.value };
  return JSON.stringify({ kind: KIND, where: at.where, things: [...picks.value], ...to, ...(rest.value ? {} : { rest: false }) } satisfies RelabelAsk);
});
export const preview = askOn<RelabelPreview>(asked, (ask) => api.preview(JSON.parse(ask) as RelabelAsk), { said: st.said, start: () => { moved.value = false; } });
st.recount.add(preview.now);

export const run = (): Promise<void> => st.act("記録の付け直し", async () => {
  const p = preview.value.peek();
  if (!p || !asked.peek()) return;
  const v = await api.relabel({ ...(JSON.parse(asked.peek()) as RelabelAsk), reason: reason.peek().trim(), expect: p.expect });
  if (v.preview) batch(() => { preview.value.value = v.preview!; moved.value = true; });
  else if (v.change) st.begun(v.change);
});
st.finished.add((c) => { if (c.kind === KIND) forget(); });

/** 前の分類の名前が出てくるダッシュボード・共通の指標（null は、まだ読んでいない）。 */
export const usesOf = (before: readonly string[], after: string): Use[] | null =>
  st.look(before.filter((x) => x !== after).map((x) => ({ name: x, id: st.tree.value.by.get(x)?.id })), after);

// #data-manage/relabel/<分類 ID>: その分類だけに絞って開く
st.pointed.relabel = (ids) => {
  const classes = knownOf(ids, st.tree.peek().ids, "分類");
  if (classes.length) batch(() => { st.ended.value = null; editing.value = ""; picks.value = new Set(); conds.value = { ...rm.NONE, classes }; });
};
/** 分類の候補（木の順）。 */
export const classList = computed(() => m.linesOf(st.tree.value, new Set(st.tree.value.ids.keys()), "").map((l) => l.n));
