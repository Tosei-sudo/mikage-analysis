// 指定（JSON の文字）が変わったら、少し待って MIKAGE に聞く。遅れて届いた前の答えは捨てる。件数の確認・対象物の一覧・削除データの一覧で使う（何も書かない）。
import { type ReadonlySignal, batch, effect, signal } from "@preact/signals-react";

/** 選び終わるまで待つ時間。 */
const CALM = 350;

/** asked: 指定（"" は聞かない）、said: 断られた理由の言い方、start: 聞き始めるとき、got: 答えが届いたとき（value と同じ batch）。 */
export function askOn<T>(asked: ReadonlySignal<string>, call: (ask: string) => Promise<T>, o: { said: (e: unknown) => string; start?: () => void; got?: (v: T) => void }) {
  const value = signal<T | null>(null);
  const error = signal("");
  const busy = signal(false);
  let round = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  function now(): void {
    clearTimeout(timer);
    const ask = asked.peek();
    const mine = ++round;
    batch(() => {
      o.start?.();
      error.value = "";
      busy.value = Boolean(ask);
      if (!ask) value.value = null;
    });
    if (ask) timer = setTimeout(() => void run(ask, mine), CALM);
  }
  async function run(ask: string, mine: number): Promise<void> {
    try {
      const v = await call(ask);
      if (mine === round) batch(() => { value.value = v; o.got?.(v); });
    } catch (e) {
      if (mine === round) batch(() => { value.value = null; error.value = o.said(e); });
    } finally {
      if (mine === round) busy.value = false;
    }
  }
  effect(() => { void asked.value; now(); });
  return { value, error, busy, now };
}
