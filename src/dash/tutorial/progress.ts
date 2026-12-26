// チュートリアルの進み具合。このブラウザに残すのは、コースごとの手順の番号と「済み」だけ。
import { signal } from "@preact/signals-react";
import { store } from "../../core/util.js";

export const STORE_TUTORIAL = "mikage.analysis.tutorial";

/** at: 今の手順（0 から）。done: 最後まで終えた。 */
export interface Progress { at: number; done: boolean }
export type Book = Record<string, Progress>;

export function readBook(raw: string | null): Book {
  const out: Book = {};
  try {
    const v = JSON.parse(raw || "null") as Record<string, unknown> | null;
    if (!v || typeof v !== "object" || Array.isArray(v)) return out;
    for (const [id, x] of Object.entries(v)) {
      const p = x as Partial<Progress> | null;
      if (!/^[a-z0-9-]{1,32}$/.test(id) || !p || typeof p !== "object") continue;
      const at = Number.isInteger(p.at) && p.at! > 0 && p.at! < 100 ? p.at! : 0;
      if (at || p.done === true) out[id] = { at, done: p.done === true };
    }
  } catch { /* 読めなければ、はじめから */ }
  return out;
}

export const book = signal<Book>(readBook(store.get(STORE_TUTORIAL)));

function put(next: Book): void {
  book.value = next;
  store.set(STORE_TUTORIAL, Object.keys(next).length ? JSON.stringify(next) : null);
}

/** 手順 at まで来た。 */
export function reach(id: string, at: number): void {
  const was = book.peek()[id];
  if (was?.at !== at) put({ ...book.peek(), [id]: { at, done: was?.done ?? false } });
}

/** 最後まで終えた。 */
export function finish(id: string): void {
  put({ ...book.peek(), [id]: { at: 0, done: true } });
}
