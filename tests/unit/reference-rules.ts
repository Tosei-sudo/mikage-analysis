// SQL と SPARQL のリファレンスに共通の決まり（reference.test.ts・reference-sparql.test.ts）。
import { expect } from "vitest";
import { type Book, grouped } from "../../src/reference/find";
import { CHAPTERS } from "../../src/reference/types";

/** id と語に重なりがなく、関連と章が正しい。文末・用語の決まり。 */
export function checkBook(book: Book): void {
  const { items } = book;
  expect(new Set(items.map((x) => x.id)).size).toBe(items.length);
  const keys = items.flatMap((x) => x.keys ?? []);
  expect(keys.filter((k, i) => keys.indexOf(k) !== i)).toEqual([]);
  expect(keys.filter((k) => k !== k.toUpperCase())).toEqual([]);
  for (const x of items) {
    expect(x.id).toMatch(/^[a-z0-9_]+$/);
    for (const s of x.see ?? []) expect(book.byId.has(s) && s !== x.id, `${x.id} の関連 ${s}`).toBe(true);
    expect(x.short, x.id).not.toMatch(/。$/);
    const text = JSON.stringify(x);
    expect(text, x.id).not.toMatch(/——|できる|できない|できます|いちばん|ようす/);
    for (const b of [...(x.body ?? []), ...(x.notes ?? [])]) expect(b, x.id).toMatch(/[。`」]$/);
  }
  expect(grouped(book.lang, items).map((c) => c.chapter)).toEqual(CHAPTERS[book.lang].map(([k]) => k));
}
