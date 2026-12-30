// 「データの点検」の状態: 点検の進み具合と結果（MIKAGE が持つものの写し）、開いている項目とその行、選んだ行、直す前に確かめること。
// 読んだものはこのページのメモリの中だけ。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { hooks } from "../core/hooks";
import * as api from "./check-api";
import type { Checked, Fix, Item, Line } from "./check-api";
import * as st from "./state";

/** 点検の結果（null はまだ点検していない、undefined はまだ聞いていない）。 */
export const result = signal<Checked | null | undefined>(undefined);
export const problem = signal("");
/** 開いている項目。 */
export const at = signal("");
export const items = computed<Item[]>(() => result.value?.groups.flatMap((g) => g.checks) ?? []);
export const item = computed(() => items.value.find((i) => i.key === at.value) ?? null);

export const lines = signal<{ key: string; total: number; rows: Line[] } | null>(null);
export const linesError = signal("");
/** 選んだ行の id。 */
export const picked = signal<ReadonlySet<string>>(new Set());
/** 一度に選んで直せる行の数（MIKAGE の決まり。全部なら数えない）。 */
export const MOST = 200;

/** 直す前に確かめているもの。rows: 選んだ行（null は全部）。 */
export interface Asking { item: Item; fix: Fix; rows: Line[] | null }
export const asking = signal<Asking | null>(null);

let timer: ReturnType<typeof setTimeout> | undefined;
/** 点検の様子を聞く（実行中は、終わるまで。直したあとは、MIKAGE がその表の項目だけをもう一度点検する）。 */
export async function read(ask: () => Promise<Checked | null> = api.checked): Promise<void> {
  clearTimeout(timer);
  try {
    const v = await ask();
    const was = result.peek();
    batch(() => {
      result.value = v;
      problem.value = "";
      if (v && was && v.at !== was.at) forget();
    });
    if (v?.running) timer = setTimeout(() => void read(), v.done < v.total / 2 ? 1000 : 400);
    else show(item.peek()?.key ?? items.peek().find((i) => i.lines)?.key ?? "");
  } catch (e) {
    problem.value = st.said(e);
  }
}
export const start = (): Promise<void> => {
  st.ended.value = null;
  return read(api.start);
};
function forget(): void {
  batch(() => { at.value = ""; lines.value = null; linesError.value = ""; picked.value = new Set(); });
}

/** 項目を開く（行ははじめの 100 行）。 */
export function show(key: string): void {
  batch(() => {
    at.value = key;
    picked.value = new Set();
    linesError.value = "";
    if (lines.peek()?.key !== key) lines.value = null;
  });
  if (item.peek()?.lines) void load(0);
  else lines.value = { key, total: 0, rows: [] };
}
export const more = (): Promise<void> => load(lines.peek()?.rows.length ?? 0);
async function load(from: number): Promise<void> {
  const key = at.peek();
  try {
    const v = await api.lines(key, from);
    if (key !== at.peek()) return;
    lines.value = { key, total: v.total, rows: from ? [...(lines.peek()?.rows ?? []), ...v.rows] : v.rows };
  } catch (e) {
    if (key === at.peek()) linesError.value = st.said(e);
  }
}

export function pick(id: string, on: boolean): void {
  const next = new Set(picked.peek());
  if (on) next.add(id);
  else next.delete(id);
  picked.value = next;
}
/** 出ている行をすべて選ぶ・外す。 */
export const pickAll = (on: boolean): void => { picked.value = new Set(on ? (lines.peek()?.rows ?? []).map((l) => l.id) : []); };
/** 点検のあとに終わった統合（一覧が古い）。 */
export const stale = computed(() => Boolean(result.value && !result.value.running && st.home.value?.changes.some((x) => st.isMerge(x) && (x.undoneAt ?? x.doneAt ?? 0) > (result.value!.endedAt ?? Infinity))));
export const chosen = computed<Line[]>(() => lines.value?.rows.filter((l) => picked.value.has(l.id)) ?? []);

export const fix = (a: Asking, to: string, reason: string): Promise<void> => st.act("データの修正", async () => {
  batch(() => { asking.value = null; st.ended.value = null; });
  st.begun(await api.fix({ key: a.item.key, how: a.fix.how, ...(a.rows ? { rows: a.rows.map((l) => l.id) } : {}), ...(to ? { to } : {}), reason }));
});

// 直し終わった・元に戻した: MIKAGE がもう一度点検した行を読む
effect(() => { if (st.ended.value && st.isFix(st.ended.value) && result.peek()) void read(); });
hooks.dataCheck = { result, items, lines };
