// チケットにつなぐ MIKAGE のデータを、SQL の画面と同じ読み方で探す（読むだけ）。
import type { Table } from "../../sql/esri-read";
import { query, tables } from "../../ui/sql/state";
import { type ItemKind, MOST, TABLE, findSql } from "./items";

export interface FoundItem { kind: ItemKind; id: string; name: string }

const tablesOf = (kind: ItemKind): Table[] => tables.value.filter((t) => t.kind === TABLE[kind] && t.url && t.roles.id);
export const canFind = (kind: ItemKind): boolean => tablesOf(kind).length > 0;

/** ID か名前に言葉を含むデータ（表がいくつもあれば順に、合わせて 8 件まで）。 */
export async function findItems(kind: ItemKind, word: string): Promise<FoundItem[]> {
  const out: FoundItem[] = [];
  for (const t of tablesOf(kind)) {
    const a = await query("sql", findSql(t, kind, word), {}, { force: true });
    for (const [id, label] of a.rows) if (id !== null && !out.some((x) => x.id === String(id))) out.push({ kind, id: String(id), name: label === null ? "" : String(label) });
    if (out.length >= MOST) break;
  }
  return out.slice(0, MOST);
}
