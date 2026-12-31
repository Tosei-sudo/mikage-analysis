// 「削除データの復元」の状態: 期間 → 削除の一覧（MIKAGE に聞く） → 開いた行の中身と選んだもの → 復元。言い方と絞り込みは deleted-model.ts。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { afterWrite } from "../dash/input-api";
import * as sql from "../ui/sql/state";
import * as api from "./deleted-api";
import type { Deleted, Restored, Row, Type } from "./deleted-api";
import { askOn } from "./asking";
import * as dm from "./deleted-model";
import * as st from "./state";

// ---- 一覧 --------------------------------------------------------------------------------------------------

/** 期間（日。0 はすべて）。 */
export const days = signal(30);
/** どの読み直しで聞くか（画面を出している間だけ進む）。 */
const turn = signal(0);
effect(() => { if (st.page.value === "deleted") turn.value = st.readings.value; });
export const list = askOn<Deleted>(computed(() => (turn.value ? JSON.stringify([days.value, turn.value]) : "")), (ask) => {
  const [back] = JSON.parse(ask) as [number];
  return api.deleted(back ? Date.now() - back * 86_400_000 : null);
}, { said: st.said });

export const type = signal<Type | "">("");
/** 削除した人（null はすべて、"" は不明）。 */
export const who = signal<string | null>(null);
export const text = signal("");
export const lines = computed(() => list.value.value?.lines ?? []);
export const people = computed(() => dm.peopleIn(lines.value, who.value));
export const shown = computed(() => dm.narrowed(lines.value, { type: type.value, who: who.value, text: text.value }));

const opened = signal("");
/** 復元したときに、外してあったもの（ID）。 */
let skipped: ReadonlySet<string> = new Set();
export const current = computed(() => shown.value.find((x) => dm.keyOf(x) === opened.value));
export function open(key: string): void {
  skipped = new Set();
  batch(() => { opened.value = key; result.value = null; });
}

// ---- 開いた行の中身 -------------------------------------------------------------------------------------------

const found = askOn<{ key: string; rows: Row[] }>(computed(() => (current.value ? JSON.stringify([dm.keyOf(current.value), dm.firstOf(current.value)]) : "")), async (ask) => {
  const [key, ids] = JSON.parse(ask) as [string, api.Ids];
  return { key, rows: await api.rowsOf(ids) };
}, {
  said: st.said,
  // はじめは、復元できるものを全部選んでおく（外したものは、残りを復元するときも外したまま）
  got: (v) => { picks.value = new Set(v.rows.filter((r) => !r.why && !skipped.has(r.id)).map((r) => r.id)); },
});
export const { error: rowsError, busy: rowsBusy, now: rowsAgain } = found;
/** 開いた行の中身（null は、まだ）。 */
export const rows = computed(() => (current.value && found.value.value?.key === dm.keyOf(current.value) ? found.value.value.rows : null));
/** 選んだもの（ID）。 */
export const picks = signal<ReadonlySet<string>>(new Set());
export function pick(id: string, on: boolean): void {
  const next = new Set(picks.peek());
  if (on) next.add(id);
  else next.delete(id);
  picks.value = next;
}
export const pickAll = (on: boolean): void => { picks.value = new Set(on ? (rows.peek() ?? []).filter((r) => !r.why).map((r) => r.id) : []); };

// ---- 復元 --------------------------------------------------------------------------------------------------

/** 終わった復元（ほかの行を開くまで出す）。what: 復元したものの名前（なければ、その行の見出し）。 */
export const result = signal<(Restored & { what: string }) | null>(null);
/** 復元で書き換わる表。 */
const TOUCHED = new Set(["TBL_OBSERVATION", "TBL_OBSERVATION_AREA"]);
export const restore = (): Promise<void> => st.act("復元", async () => {
  const x = current.peek();
  const ids = dm.idsOf(rows.peek() ?? [], picks.peek());
  if (!x || !(ids.records.length + ids.areas.length)) return;
  const done = await api.restore(ids);
  const back = new Set(done.restored);
  const had = rows.peek() ?? [];
  skipped = new Set(had.filter((r) => !picks.peek().has(r.id)).map((r) => r.id));
  batch(() => {
    result.value = { ...done, what: dm.some([...new Set(had.filter((r) => back.has(r.id)).map((r) => r.name))]) || dm.titleOf(x) };
    // 一覧を読み直す間、復元したものをもう一度押せないように
    found.value.value = { key: dm.keyOf(x), rows: had.filter((r) => !back.has(r.id)) };
  });
  if (done.restored.length) afterWrite(sql.tables.peek().filter((t) => t.url && TOUCHED.has(t.kind)).map((t) => t.url));
  await st.read();
});
