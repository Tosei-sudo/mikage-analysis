// チケットにつなぐ MIKAGE のデータ（画像・観測記録・撮像依頼・イベント・建物）: 種類の言葉と、ID・名前で探す SQL（DOM なし。探すのは find-items.ts）。
import { sqlQuote } from "../../sql/text";
import type { Table } from "../../sql/esri-read";

export type ItemKind = "IMAGE" | "OBSERVATION" | "REQUEST" | "EVENT" | "BUILDING";
export const ITEM_KINDS: [ItemKind, string][] = [["IMAGE", "画像"], ["OBSERVATION", "観測記録"], ["REQUEST", "撮像依頼"], ["EVENT", "イベント"], ["BUILDING", "建物"]];
export const itemWord = (kind: string): string => ITEM_KINDS.find(([k]) => k === kind)?.[1] ?? "データ";

export const TABLE: Record<ItemKind, string> = { IMAGE: "TBL_IMAGE_CATALOG", OBSERVATION: "TBL_OBSERVATION", REQUEST: "TBL_IMAGING_REQUEST", EVENT: "TBL_EVENT", BUILDING: "TBL_BUILDING" };
/** 名前に使う列（役割の順）。 */
const NAMES: Record<ItemKind, string[]> = { IMAGE: [], OBSERVATION: ["objectName", "kind"], REQUEST: ["name", "managementNo"], EVENT: ["name"], BUILDING: ["name"] };

export const MOST = 8;

const name = (s: string) => `"${s.replace(/"/g, '""')}"`;
/** 検索の SQL（ID か名前に言葉を含む行）。 */
export function findSql(t: Pick<Table, "name" | "roles">, kind: ItemKind, word: string): string {
  const id = name(t.roles.id);
  const label = NAMES[kind].map((r) => t.roles[r]).filter(Boolean).map(name);
  const like = sqlQuote(`%${word.replace(/[\\%_]/g, "\\$&")}%`);
  return `SELECT ${id} AS 識別子, ${label[0] ?? id} AS 名前 FROM ${name(t.name)} WHERE ${[id, ...label].map((c) => `${c} LIKE ${like} ESCAPE '\\'`).join(" OR ")} LIMIT ${MOST}`;
}
