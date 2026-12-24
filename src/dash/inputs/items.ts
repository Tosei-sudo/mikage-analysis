// 入力の部品（参考情報・イベント）が紐付ける項目: ほかのパネルで選んだ行が何の行か（表の種類と列の役割から）と、
// MIKAGE に渡す形（{type, id, label, time, layer}）。言い方は MIKAGE の参考情報・イベントの項目と同じ。DOM なし（単体テストが読む）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { join } from "../../core/classification";
import { msOfText } from "../../core/zone";
import { words } from "../../sql/text";
import { type TargetRow, valueOf } from "../inputs";

/** MIKAGE の項目の種類（image・observation・request・building・event・thing（対象物））。 */
export type ItemType = "image" | "observation" | "request" | "building" | "event" | "thing";

export const ITEM_WORDS: Record<ItemType, string> = {
  image: "画像", observation: "観測記録", request: "撮像依頼", building: "建物", event: "イベント", thing: "対象物",
};

/** MIKAGE に渡す項目。layer: 行を読んだレイヤーの URL（MIKAGE がその種類の表か確かめる）。 */
export interface LinkItem {
  type: ItemType;
  id: string;
  label: string;
  time: number | null;
  layer: string;
  /** その行の機密区分（1 件ごとの区分のある行だけ。イベントとの紐付けに写す）。 */
  level?: string;
}

/** SQL の画面の表（名前・種類・URL・役割 → 列）。 */
export interface TableInfo {
  name: string;
  kind: string;
  url: string;
  roles: Record<string, string>;
}

/** 表の種類 → その行の種類。 */
const TYPE_OF_KIND: Record<string, ItemType> = {
  TBL_IMAGE_CATALOG: "image", TBL_OBSERVATION: "observation", TBL_IMAGING_REQUEST: "request", TBL_BUILDING: "building", TBL_EVENT: "event",
};
/** 行の中のほかの項目の ID の列（役割）→ その種類。 */
const TYPE_OF_ROLE: Record<string, ItemType> = {
  imageId: "image", objectId: "thing", buildingId: "building", requestId: "request", eventId: "event",
};
/** 名前に使う列（役割の順）。 */
const LABEL_ROLES: Record<ItemType, string[]> = {
  image: ["id"], observation: ["objectName", "kind"], request: ["name", "managementNo"], building: ["name"], event: ["name"], thing: ["objectName"],
};
/** 日時の列（役割の順）。 */
const TIME_ROLES: Record<ItemType, string[]> = {
  image: ["acquired"], observation: ["imageTime"], request: ["start"], building: [], event: ["start"], thing: ["imageTime"],
};

const same = (a: string, b: string) => a.toUpperCase() === b.toUpperCase();
const textOf = (v: SqlValue | undefined): string => (v === null || v === undefined ? "" : String(v).trim());

/** データが読む表（MIKAGE の表で最初に出てくるもの。なければ null）。 */
export function tableOfData(text: string, tables: TableInfo[]): TableInfo | null {
  for (const w of words(text)) {
    const hit = tables.find((t) => same(t.name, w));
    if (hit) return hit;
  }
  return null;
}

/**
 * 対象の列（column）の値が何の ID か: 表の ID の列ならその表の種類、行の中のほかの項目の列（画像 ID・対象物 ID…）ならその種類。
 * わからなければ guess（部品の対象の種類）。
 */
export function typeOfColumn(table: TableInfo | null, column: string, guess: ItemType | null): ItemType | null {
  if (table && column) {
    const own = TYPE_OF_KIND[table.kind];
    if (own && table.roles.id && same(table.roles.id, column)) return own;
    for (const [role, type] of Object.entries(TYPE_OF_ROLE)) if (table.roles[role] && same(table.roles[role], column)) return type;
    if (own && !table.roles.id) return own;
  }
  return guess;
}

/** 行の役割の列の値（大文字・小文字は問わない）。 */
function roleValue(t: TargetRow, table: TableInfo | null, role: string): SqlValue | undefined {
  const c = table?.roles[role];
  return c ? valueOf(t.row, c) : undefined;
}

function timeOf(v: SqlValue | undefined): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return v ? msOfText(String(v)) : null;
}

/** 対象の行 → MIKAGE に渡す項目（type の ID は行の ID。thing は行の対象物 ID の列: 空の行は除き、同じものは 1 つ）。 */
export function linkItems(rows: TargetRow[], table: TableInfo | null, type: ItemType, of: "row" | "thing" = "row"): LinkItem[] {
  const out = new Map<string, LinkItem>();
  for (const t of rows) {
    const id = of === "thing" ? textOf(roleValue(t, table, "objectId")) : t.id;
    if (!id || out.has(id)) continue;
    const kind = of === "thing" ? "thing" : type;
    const label = LABEL_ROLES[kind].map((r) => textOf(roleValue(t, table, r))).find(Boolean) ?? "";
    const time = TIME_ROLES[kind].map((r) => timeOf(roleValue(t, table, r))).find((x) => x !== null) ?? null;
    // 表の行のときだけ、その表の URL（行の中のほかの項目は MIKAGE の既定の表）
    const layer = kind === TYPE_OF_KIND[table?.kind ?? ""] ? table?.url ?? "" : "";
    const level = layer ? join(roleValue(t, table, "securityLevel"), roleValue(t, table, "securityCategory")) : "";
    out.set(id, { type: kind, id, label: label && label !== id ? label : id, time, layer, ...(level ? { level } : {}) });
  }
  return [...out.values()];
}

/** 行に対象物 ID があるか（観測記録の行: 「対象物に紐付け」を出す）。 */
export const hasThing = (rows: TargetRow[], table: TableInfo | null): boolean => rows.some((t) => textOf(roleValue(t, table, "objectId")) !== "");
