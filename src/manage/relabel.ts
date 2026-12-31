// 「記録の付け直し」の状態: 条件 → 一覧（分類は対象物、活動は記録。MIKAGE に聞く） → 選んだものと付け直す先 → 件数の確認 → 実行。計算は relabel-model.ts。
// 条件・並べ替えは終わっても残し、選んだものと付け直す先は外す。条件は、分類と活動で同じものを使う。
import { batch, computed, effect, signal } from "@preact/signals-react";
import * as api from "./relabel-api";
import type { ClassAsk, Found, RelabelAsk, RelabelPreview, Where } from "./relabel-api";
import { askOn } from "./asking";
import { handed } from "./handed";
import { listed } from "./listed";
import { knownOf, wordList, wordsWanted } from "./merges";
import * as m from "./model";
import * as rm from "./relabel-model";
import * as st from "./state";
import type { Use } from "./uses";

/** 付け直すもの（分類か活動）。 */
export const what = signal<rm.What>("class");
export const kind = computed(() => rm.KIND_OF[what.value]);
/** 分類と活動を切り替える（選んだものは別のもの（対象物・記録）なので外す）。 */
export function turnTo(next: rm.What): void {
  if (what.peek() === next) return;
  batch(() => {
    if (next === "word") wordsWanted.value = true;
    what.value = next;
    found.value.value = null;
    st.ended.value = null;
    forget();
  });
  st.writeHash();
}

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

// ---- 一覧 --------------------------------------------------------------------------------------------------

/** どの読み直しで聞くか（画面を出している間だけ進む。地域の番号は候補と同じ読み直しのものを使う）。 */
const turn = signal(0);
effect(() => { if (st.page.value === "relabel") turn.value = conds.value.areas.length ? options.at.value : st.readings.value; });
const due = computed(() => {
  const where = !turn.value || wrong.value ? null : rm.whereOf(conds.value, areas.value);
  return where ? JSON.stringify([where, kind.value.kind, turn.value]) : "";
});
/** 出ている一覧と、それを聞いた条件。 */
export const found = askOn<Omit<Found, "things" | "records"> & { rows: rm.Row[]; where: Where }>(due, async (ask) => {
  const [where, of] = JSON.parse(ask) as [Where, string];
  const v = await api.records(where, of);
  return { total: v.total, over: v.over, rows: rm.rowsOf(v), where };
}, { said: st.said, got: (v) => {
  // 条件から外れたものは、選んだままにしない
  const here = new Set(v.rows.map((t) => t.id));
  if ([...picks.peek()].some((id) => !here.has(id))) picks.value = new Set([...picks.peek()].filter((id) => here.has(id)));
} });

type Look = rm.Kind["look"];
/** 見せ方と並べ替え（分類と活動で別に覚える）。 */
const looks = signal<Partial<Record<rm.What, Look>>>({});
export const look = computed(() => looks.value[what.value] ?? kind.value.look);
export const lookAs = (next: Look): void => { looks.value = { ...looks.peek(), [what.peek()]: next }; };
interface Sort { key: rm.SortKey; back: boolean }
const sorts = signal<Partial<Record<rm.What, Sort>>>({});
export const sort = computed<Sort>(() => sorts.value[what.value] ?? { key: kind.value.sorts[0][0], back: false });
export const sortAs = (next: Sort): void => { sorts.value = { ...sorts.peek(), [what.peek()]: next }; };
export const sortBy = (key: rm.SortKey): void => sortAs({ key, back: sort.peek().key === key && !sort.peek().back });
export const rows = computed(() => rm.sorted(found.value.value?.rows ?? [], sort.value.key, sort.value.back));
/** 分類がいくつもあるか（1 つなら、どれも同じなので出さない）。 */
export const mixed = computed(() => new Set(rows.value.map((t) => t.classId || t.kind)).size > 1);

// ---- 選んだもの --------------------------------------------------------------------------------------------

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
/** 選んだものの分類の名前。 */
const kinds = computed(() => [...new Set(rows.value.filter((t) => picks.value.has(t.id)).map((t) => t.kind))]);
export const parent = computed(() => above.value ?? st.tree.value.by.get(rm.parentFor(kinds.value))?.id ?? "");
/** 同じ対象物の、条件の外の記録も。 */
export const rest = signal(true);
export const reason = signal("");
/** 付け直す先の活動の候補（選んだ記録の大分類のもの。記録の多い順）。 */
export const wordChoices = computed(() => {
  const roots = new Set(kinds.value.map((k) => m.pathOf(k)[0]));
  return m.wordsIn((wordList.value.value?.activities ?? []).filter((a) => !a.root || roots.has(a.root)), "").sort((a, b) => b.rows - a.rows);
});
/** 付け直す先の活動（"" は記入なし、null は選んでいない）。 */
export const word = signal<string | null>(null);
/** 付け直す先の名前（"" はまだ）。 */
export const destination = computed(() => {
  if (what.value === "word") return word.value === "" ? m.NO_WORD : wordChoices.value.find((w) => w.id === word.value)?.name ?? "";
  return way.value === "make" ? name.value.trim() : st.tree.value.ids.get(target.value)?.name ?? "";
});

function forget(): void {
  batch(() => {
    picks.value = new Set();
    way.value = "pick";
    target.value = "";
    name.value = "";
    above.value = null;
    word.value = null;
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
  const ask = { kind: kind.value.kind, where: at.where };
  if (what.value === "word") return JSON.stringify({ ...ask, records: [...picks.value], activity: word.value! } satisfies RelabelAsk);
  const to: Partial<ClassAsk> = way.value === "make" ? { make: { name: name.value.trim(), parent: parent.value } } : { target: target.value };
  return JSON.stringify({ ...ask, things: [...picks.value], ...to, ...(rest.value ? {} : { rest: false }) } satisfies RelabelAsk);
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
st.finished.add((c) => { if (st.isRelabel(c)) forget(); });

/** 前の分類・活動の名前が出てくるダッシュボード・共通の指標（null は、まだ読んでいない）。分類は、ID が書いてある所も。 */
export const usesOf = ({ kind: of, before, after }: Pick<RelabelPreview, "kind" | "before" | "after">): Use[] | null =>
  st.look(m.namesBefore(before, after).map((x) => ({ name: x, id: of === rm.KIND_OF.class.kind ? st.tree.value.by.get(x)?.id : undefined })), after);

// ---- アドレス・渡された記録 --------------------------------------------------------------------------------------

/** この条件だけにして、はじめから。 */
const startWith = (patch: Partial<rm.Conds>): void => batch(() => { st.ended.value = null; editing.value = ""; picks.value = new Set(); conds.value = { ...rm.NONE, ...patch }; });
/** 活動のアドレスの続き（分類の ID と区別する）。 */
const WORD = "activity";
st.under.relabel = () => (what.peek() === "word" ? `/${WORD}` : "");
// #data-manage/relabel: 分類、#data-manage/relabel/activity: 活動、#data-manage/relabel/<分類 ID>: その分類だけに絞って開く
st.pointed.relabel = (ids) => {
  turnTo(ids[0] === WORD ? "word" : "class");
  const classes = ids.length && ids[0] !== WORD ? knownOf(ids, st.tree.peek().ids, "分類") : [];
  if (classes.length) startWith({ classes });
};
// SQL の結果から渡された記録
effect(() => {
  const ids = handed.value;
  if (!ids) return;
  handed.value = null;
  startWith({ records: [...ids] });
});
/** 分類の候補（木の順）。 */
export const classList = computed(() => m.linesOf(st.tree.value, new Set(st.tree.value.ids.keys()), "").map((l) => l.n));
