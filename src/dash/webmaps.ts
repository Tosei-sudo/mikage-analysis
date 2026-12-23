// Web マップを読んで、中のフィーチャレイヤーを SQL の表にする（dash/webmap.ts の読み方で）。読み方は表と同じ esri():
// MIKAGE から開いたときは mikage/token で道を聞いてこのページから ArcGIS へ直接（MIKAGE は Web マップの JSON を 1 度読んで、
// 名前の出るレイヤーだけを通す）。直接読めないときだけ MIKAGE 経由。読むのはアイテムの情報と JSON、レイヤーの情報と query だけ。
import { S } from "../core/data.js";
import { esri } from "../core/esri.js";
import { tables } from "../ui/sql/state";
import { uniqueName } from "../sql/tables";
import type { Table } from "../sql/esri-read";
import { type WebMapLayer, type WebMapRef, configPortals, webMapItemUrl, webMapLayers, webMapTableName } from "./webmap";

/** 読んだ Web マップ（アイテムの URL の小文字 → 題名とレイヤー）。ページを開いているあいだだけ。 */
const read = new Map<string, Promise<{ title: string; layers: WebMapLayer[] }>>();
/** 読み終えた Web マップの重ねられるレイヤーの URL（表がそろっているかを見る）。 */
const done = new Map<string, string[]>();

/** 設定ファイルのポータル（ID だけの入力に）。 */
export const portals = (): string[] => configPortals((S.cfg as { raw?: unknown } | null)?.raw);

/** 読んだ Web マップを読み直す（起動し直した MIKAGE は、Web マップを 1 度読むまで、その中のレイヤーを通さない）。 */
export async function rereadWebMaps(): Promise<void> {
  const urls = [...read.keys()];
  read.clear();
  done.clear();
  await Promise.all(urls.map((u) => readWebMap(u).catch(() => null)));
}

/** 入力した Web マップ → アイテムの URL（読めなければ理由を投げる）。 */
export function itemUrlOf(text: string): string {
  const url = webMapItemUrl(text, portals());
  if (url) return url;
  throw new Error(/^[0-9a-f]{32}$/i.test(text.trim()) ? "ID だけのときは設定ファイルの arcgisPortals か signIn のポータルが必要（URL で入力）"
    : "Web マップのアイテムのページ・Map Viewer の URL か、アイテムの ID で入力");
}

/** Web マップを読む（アイテムの情報で Web マップか確かめ、JSON のレイヤーを）。1 つの Web マップは 1 度だけ。 */
export function readWebMap(itemUrl: string): Promise<{ title: string; layers: WebMapLayer[] }> {
  const key = itemUrl.toLowerCase();
  let p = read.get(key);
  if (!p) {
    p = (async () => {
      // JSON から（MIKAGE は JSON の道を聞かれたときにレイヤーを覚える）。題名はアイテムの情報から
      const data = await esri(`${itemUrl}/data`, {});
      const item = await esri(itemUrl, {});
      if (item?.type !== "Web Map") throw new Error(`Web マップ以外のアイテム（種類: ${item?.type || "不明"}）`);
      const layers = webMapLayers(data);
      done.set(key, layers.filter((l) => !l.why).map((l) => l.url));
      return { title: String(item.title || "Web マップ"), layers };
    })();
    read.set(key, p);
    p.catch(() => read.delete(key));
  }
  return p;
}

/** レイヤーの表（URL が同じ表。設定ファイルの表ならその名前）。 */
export const tableOfUrl = (url: string): Table | undefined => tables.peek().find((t) => t.url.toLowerCase() === url.toLowerCase());

/** Web マップの重ねられるレイヤーを表にする（すでにある URL はそのまま）。足した表の数。 */
export function addTables(title: string, layers: WebMapLayer[]): number {
  const now = tables.peek();
  const taken = new Set(now.map((t) => t.name.toLowerCase()));
  const add: Table[] = [];
  for (const l of layers) {
    if (l.why || now.some((t) => t.url.toLowerCase() === l.url.toLowerCase()) || add.some((t) => t.url === l.url)) continue;
    add.push({ name: uniqueName(webMapTableName(l.title), taken), title: `${l.title}（Web マップ「${title}」）`, kind: "", url: l.url, where: l.where,
      roles: {}, spatial: null, columns: [], at: `Web マップ「${title}」`, extra: true });
  }
  if (add.length) tables.value = [...now, ...add];
  return add.length;
}

/** ダッシュボードの Web マップを読んで表にする（開いたとき）。読めなかったものの理由。 */
export async function ensureWebMaps(refs: WebMapRef[] | undefined): Promise<string[]> {
  const said: string[] = [];
  await Promise.all((refs ?? []).map(async (r) => {
    try {
      const m = await readWebMap(r.url);
      addTables(m.title, m.layers);
    } catch (e) {
      said.push(`Web マップ「${r.title}」を読めない: ${(e as Error).message}`);
    }
  }));
  return said;
}

/** ダッシュボードの Web マップの表がそろっているか（なければ開く前に読む）。 */
export function webMapsReady(refs: WebMapRef[] | undefined): boolean {
  return (refs ?? []).every((r) => done.get(r.url.toLowerCase())?.every((u) => tableOfUrl(u)) ?? false);
}
