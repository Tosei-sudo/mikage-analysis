// 画面を出したときに読み、変更のあとや「更新」のあとに読み直す一覧。読み直す間は、前のものを出しておく。
import { batch, effect, signal } from "@preact/signals-react";
import * as st from "./state";

/** on: 今その一覧が要るか。at: どの読み直し（st.readings）のものか。 */
export function listed<T>(on: () => boolean, read: () => Promise<T>) {
  const value = signal<T | null>(null);
  const error = signal("");
  const at = signal(0);
  let of = 0;
  const load = async (now: number): Promise<void> => {
    of = now;
    try {
      const v = await read();
      if (of === now) batch(() => { value.value = v; error.value = ""; at.value = now; });
    } catch (e) {
      if (of === now) error.value = st.said(e);
    }
  };
  effect(() => {
    const now = st.readings.value;
    if (on() && now && now !== of) void load(now);
  });
  return { value, error, at, again: () => void load(st.readings.peek()) };
}
