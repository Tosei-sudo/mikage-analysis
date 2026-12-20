// 部品の設定の候補: 接続・フォルダの中の一覧、読む部品の列（MIKAGE に聞いて覚える。このページを閉じれば消える）、
// MIKAGE の表（表の定義から）、部品の入力の列（最後の試し実行から）。
import { signal } from "@preact/signals-react";
import SCHEMA from "../schema/mikage-schema.json";
import * as api from "./api";
import { inputsOf, type EtlNode, type FieldInfo, type Pipeline, type TryAnswer } from "./model";

/** 接続・フォルダの中の一覧（"場所|中のパス" → 一覧）。 */
export const listings = signal<Map<string, api.Item[]>>(new Map());
/** 読む部品の列・件数（source の JSON → 答え）。 */
export const described = signal<Map<string, api.SourceInfo>>(new Map());
/** 聞いている最中のもの（同じ鍵）と、失敗の理由。 */
export const asking = signal<Set<string>>(new Set());
export const lookupError = signal<Map<string, string>>(new Map());

const listKey = (place: string, path: string) => `${place}|${path}`;
export const sourceKey = (src: unknown) => JSON.stringify(src);

function mark(key: string, on: boolean, error = ""): void {
  const a = new Set(asking.peek());
  if (on) a.add(key);
  else a.delete(key);
  asking.value = a;
  const e = new Map(lookupError.peek());
  if (error) e.set(key, error);
  else e.delete(key);
  lookupError.value = e;
}

export function listingOf(place: string, path = ""): api.Item[] | undefined {
  return listings.value.get(listKey(place, path));
}

/** 一覧を聞く（覚えていれば聞かない。again で聞き直す）。 */
export async function loadListing(place: string, path = "", again = false): Promise<api.Item[]> {
  const key = listKey(place, path);
  const kept = listings.peek().get(key);
  if (kept && !again) return kept;
  mark(key, true);
  try {
    const items = await api.listPlace(place, path);
    listings.value = new Map(listings.peek()).set(key, items);
    mark(key, false);
    return items;
  } catch (e) {
    mark(key, false, (e as Error).message);
    return [];
  }
}

export const listingBusy = (place: string, path = "") => asking.value.has(listKey(place, path));
export const listingError = (place: string, path = "") => lookupError.value.get(listKey(place, path)) ?? "";

/** 読む部品の列を聞く。 */
export async function loadSource(src: unknown): Promise<api.SourceInfo | null> {
  const key = sourceKey(src);
  mark(key, true);
  try {
    const info = await api.describeSource(src);
    described.value = new Map(described.peek()).set(key, info);
    mark(key, false);
    return info;
  } catch (e) {
    mark(key, false, (e as Error).message);
    return null;
  }
}

// ---- MIKAGE の表 ----------------------------------------------------------------------------------------

interface SchemaTable {
  title: string;
  geometry?: string | null;
  fields: { name: string; alias?: string; type?: string }[];
}
const TABLES = (SCHEMA as unknown as { tables: Record<string, SchemaTable> }).tables;

/** MIKAGE の表（TBL_ の名前・題名・形）。 */
export const MIKAGE_TABLES: { name: string; title: string; geometry: string }[] = Object.entries(TABLES)
  .map(([name, t]) => ({ name, title: t.title, geometry: t.geometry ?? "" }))
  .sort((a, b) => a.title.localeCompare(b.title, "ja"));

/** 表の名前（所有者つきでも）が MIKAGE の表なら、その名前（TBL_…）。 */
export function mikageTableOf(name: string): string {
  const bare = name.split("/").pop()!.split(".").pop()!.toUpperCase();
  return bare in TABLES ? bare : "";
}

/** MIKAGE の表の列（表の定義から。形・OBJECTID は除く）。 */
export function mikageFields(table: string): FieldInfo[] {
  return (TABLES[table]?.fields ?? []).map((f) => ({ name: f.name, alias: f.alias, type: f.type }));
}

/** 接続の一覧の中で、MIKAGE の表の本当の名前（所有者つき）。一覧になければ表の名前のまま。 */
export function realName(items: api.Item[] | undefined, table: string): string {
  const hit = items?.find((i) => i.name.split("/").pop()!.split(".").pop()!.toUpperCase() === table);
  return hit?.name ?? table;
}

// ---- 部品の列 -------------------------------------------------------------------------------------------

/** 部品が出す列（最後の試し実行。なければ読む部品は聞いた列か MIKAGE の表の定義）。 */
export function fieldsOut(p: Pipeline, answer: TryAnswer | null, id: string, seen = new Set<string>()): FieldInfo[] {
  const got = answer?.nodes?.[id]?.fields;
  if (got?.length) return got;
  const n = p.nodes.find((x) => x.id === id);
  if (!n || seen.has(id)) return [];
  seen.add(id);
  if (n.kind === "read") {
    const src = n.source as Record<string, unknown> | undefined;
    const info = described.value.get(sourceKey(src));
    if (info?.fields?.length) return info.fields;
    if (src?.type === "sde" && typeof src.name === "string") {
      const t = mikageTableOf(src.name);
      if (t) return mikageFields(t);
    }
    return [];
  }
  // 試し実行の前は、列を変えない部品なら入力の列のまま
  if (["filter", "project", "buffer", "centroid", "clip", "dedupe"].includes(n.kind)) {
    const first = inputsOf(n)[0];
    return first ? fieldsOut(p, answer, first[1], seen) : [];
  }
  if (n.kind === "calc") {
    const first = inputsOf(n)[0];
    const base = first ? fieldsOut(p, answer, first[1], seen) : [];
    return typeof n.field === "string" && n.field ? [...base, { name: n.field, type: String(n.type ?? "") }] : base;
  }
  return [];
}

/** 部品の口 port につながった部品の列。 */
export function fieldsIn(p: Pipeline, answer: TryAnswer | null, n: EtlNode, port = "in"): FieldInfo[] {
  const src = inputsOf(n).find(([x]) => x === port)?.[1];
  return src ? fieldsOut(p, answer, src) : [];
}
