// 1 種類の統合（分類・活動・個体）の指定: チェックしたもの・残すもの・件数の確認・選ぶこと。種類ごとのちがいは merges.ts。
import { type ReadonlySignal, batch, computed, effect, signal } from "@preact/signals-react";
import * as api from "./api";
import type { ChangeKind, MergeAsk, Preview } from "./api";
import * as m from "./model";
import type { Group } from "./similar";
import * as st from "./state";
import type { Gone, Use } from "./uses";

export interface Spec {
  kind: ChangeKind;
  /** 「分類」「活動」「個体」。 */
  noun: string;
  page: st.Page;
  things: ReadonlySignal<ReadonlyMap<string, m.Thing>>;
  groups: ReadonlySignal<Group<m.Thing>[]>;
  /** 残せない理由（"" は残せる）。 */
  blocked?: (t: m.Thing, picked: readonly m.Thing[]) => string;
  /** 残すものに、まだない言葉も書ける（活動。1 つだけなら、名前の変更になる）。 */
  open?: boolean;
  /** 前の名前を別名に残せる。 */
  aliases?: boolean;
  /** 指定に足すもの（活動の範囲）。 */
  more?: ReadonlySignal<Partial<MergeAsk>>;
  /** 手で直すものを探すときの名前と ID。 */
  gone: (t: m.Thing) => Gone;
  after: (t: m.Thing) => string;
}

/** 選び終わるまで待つ時間。 */
const CALM = 350;
const none = (): string => "";

export function mergeOf(spec: Spec) {
  const query = signal("");
  const tab = signal<"all" | "similar">("all");
  /** チェックしたものの ID（残すものも。チェックした順）。 */
  const checked = signal<string[]>([]);
  /** 選んだ「残すもの」の ID（"" は記録がいちばん多いもの）。 */
  const keeping = signal("");
  /** 残すものに書いた、ほかの言葉（null は書かない）。 */
  const other = signal<string | null>(null);
  const choices = signal<Record<string, string>>({});
  const keepNames = signal(true);
  const together = signal(false);
  const reason = signal("");
  const why = spec.blocked ?? none;

  const picked = computed(() => checked.value.map((id) => spec.things.value.get(id)).filter((t): t is m.Thing => Boolean(t)));
  const kept = computed<m.Thing | undefined>(() => {
    if (other.value === null) return m.keptOf(picked.value, keeping.value, why);
    const word = other.value.trim();
    return word ? spec.things.value.get(word) ?? { id: word, name: word, say: word, rows: 0, last: null, aliases: [] } : undefined;
  });
  const sources = computed(() => picked.value.filter((t) => t.id !== kept.value?.id));

  function forget(): void {
    batch(() => {
      keeping.value = "";
      other.value = null;
      choices.value = {};
      keepNames.value = true;
      together.value = false;
      reason.value = "";
    });
  }
  function check(id: string, on: boolean): void {
    batch(() => {
      st.ended.value = null;
      checked.value = on ? [...checked.peek().filter((x) => x !== id), id] : checked.peek().filter((x) => x !== id);
      if (!checked.peek().length) forget();
    });
    st.writeHash();
  }
  /** これだけをチェックする（似た名前の組・アドレスから）。 */
  function checkOnly(ids: string[]): void {
    batch(() => {
      st.ended.value = null;
      forget();
      checked.value = ids.filter((id) => spec.things.peek().has(id));
    });
  }
  const clear = (): void => { checkOnly([]); st.writeHash(); };

  // ---- 件数の確認
  const preview = signal<Preview | null>(null);
  const previewError = signal("");
  const counting = signal(false);
  /** 押したときに件数が変わっていた（まだ書いていない。新しい件数を出している）。 */
  const moved = signal(false);
  const asked = computed(() => {
    const target = kept.value?.id ?? "";
    const from = sources.value.map((t) => t.id);
    if (!target || !from.length || from.length > m.MOST || st.half.value) return "";
    return JSON.stringify({ kind: spec.kind, sources: from, target, ...(together.value ? { together: true } : {}), ...spec.more?.value } satisfies MergeAsk);
  });
  let round = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** 件数を数える（何も書かない）。 */
  function countNow(): void {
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
        const p = await api.preview(JSON.parse(ask) as MergeAsk);
        if (mine === round) preview.value = p;
      } catch (e) {
        if (mine === round) batch(() => { preview.value = null; previewError.value = st.said(e); });
      } finally {
        if (mine === round) counting.value = false;
      }
    })(), CALM);
  }
  effect(() => { void asked.value; countNow(); });
  st.recount.add(countNow);

  /** 選んだ中身（選んでいなければ MIKAGE の既定）。 */
  const chosenOf = (c: api.Choice): string => choices.value[c.key] ?? c.chosen;

  // ---- 実行
  const run = (): Promise<void> => st.act(`${spec.noun}の統合`, async () => {
    const p = preview.peek();
    if (!p || !asked.peek()) return;
    const picks = Object.fromEntries(p.choices.filter((c) => c.key in choices.peek()).map((c) => [c.key, choices.peek()[c.key]]));
    const gone = sources.peek().map(spec.gone);
    const v = await api.merge({ ...(JSON.parse(asked.peek()) as MergeAsk), ...(spec.aliases ? { keepNames: keepNames.peek() } : {}), choices: picks, reason: reason.peek().trim(), expect: p.expect });
    if (v.preview) batch(() => { preview.value = v.preview!; moved.value = true; });
    else if (v.change) st.begun(v.change, gone);
  });
  /** この種類の変更が終わった: チェックを外す。 */
  st.finished.add((c) => {
    if (c.kind === spec.kind) batch(() => { checked.value = []; forget(); });
  });

  /** 今の指定で、手で直すもの（null は、まだ読んでいない）。 */
  const uses = computed<Use[] | null>(() => (kept.value && sources.value.length ? st.look(sources.value.map(spec.gone), spec.after(kept.value)) : []));

  return { spec, query, tab, checked, keeping, other, choices, keepNames, together, reason, why, picked, kept, sources, check, checkOnly, clear, preview, previewError, counting, moved, countNow, chosenOf, run, uses };
}
export type Merge = ReturnType<typeof mergeOf>;
