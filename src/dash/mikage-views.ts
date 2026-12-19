// 「パネルを追加 ▸ MIKAGE」の見せ方の部品（衛星の状況・画像のカード）を今のダッシュボードに足す。
// データは同じ問いのものがあれば使い、なければ足す。衛星の条件・データ「衛星」とは衛星の列でつなぐ（選んだ衛星で絞る）。
import { status } from "../core/esri.js";
import { S } from "../core/data.js";
import * as sql from "../ui/sql/state";
import { panelId, type DataDef } from "./model";
import type { DataLink } from "./link";
import { satelliteData } from "./templates";
import { satStatusData, satStatusPanel } from "./satstatus";
import { type CatalogSource, type CatalogTable, catalogLabel, catalogOfText, imageCardsPanel, imageData } from "./image-cards";
import * as st from "./state";

/** データを足す（同じ問いのデータがあればその名前。名前が重なれば 2・3 … を付ける）。 */
function useData(made: DataDef): { name: string; data: DataDef[] } {
  const l = st.layout.peek();
  const had = l.data.find((d) => d.text === made.text);
  if (had) return { name: had.name, data: l.data };
  let name = made.name;
  for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${made.name}${n}`;
  return { name, data: [...l.data, { ...made, name }] };
}

/** 衛星の条件のデータ（その衛星の列）と、データ「衛星」（衛星の位置）を、新しいデータの「衛星」とつなぐ。 */
function satelliteLinks(name: string, links: DataLink[]): DataLink[] {
  const l = st.layout.peek();
  const out = [...links];
  const linked = (a: string, b: string) => out.some((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
  for (const p of l.panels) {
    const s = p.kind === "selector" ? p.selector : undefined;
    if (!s || s.mode !== "satellite" || !p.data || p.data === name || !s.column || linked(p.data, name)) continue;
    out.push({ from: p.data, fromColumn: s.column, to: name, toColumn: "衛星" });
  }
  const sats = satelliteData(st.resolver());
  for (const d of l.data) {
    if (d.text === sats.text && d.name !== name && !linked(d.name, name)) out.push({ from: d.name, fromColumn: "衛星", to: name, toColumn: "衛星" });
  }
  return out;
}

/** 「衛星の状況」を足す（障害情報の表は先に読んで列を確かめる: ない列は問いに入れない）。 */
export async function addSatelliteStatus(): Promise<void> {
  if (!st.resolver().has("TBL_SATELLITE")) {
    status("設定ファイルに衛星カタログ（satelliteCatalogs）なし", "bad");
    return;
  }
  const outage = sql.tables.peek().find((t) => t.kind === "TBL_SATELLITE_OUTAGE");
  if (outage && !outage.columns.length) {
    status("衛星の障害情報の列を確認中…");
    await sql.query("sql", `SELECT * FROM ${outage.name}`, {}).catch(() => null);
  }
  const { name, data } = useData(satStatusData(st.resolver()));
  const links = satelliteLinks(name, st.layout.peek().links);
  if (data.length !== st.layout.peek().data.length || links.length !== st.layout.peek().links.length) st.setDataDefs(data, links);
  st.putPanel(satStatusPanel(panelId(st.layout.peek().panels.map((p) => p.id)), name, [0, 0, 6, 7]));
  status("「衛星の状況」を追加（パネルの編集で変更）");
}

/** 設定ファイルの画像カタログ（URL・名前・設定ファイルのどこか）。 */
export function catalogSources(): CatalogSource[] {
  const srcs = (S.cfg as { srcs?: Map<string, { url: string; label: string; at?: string }[]> } | null)?.srcs?.get("TBL_IMAGE_CATALOG") ?? [];
  return srcs.map((s) => ({ url: s.url, label: s.label, at: s.at }));
}

/** SQL の画面の表のうち画像カタログ。 */
export const catalogTables = (): CatalogTable[] => sql.tables.peek().filter((t) => t.kind === "TBL_IMAGE_CATALOG");

/** パネルのデータが読む画像カタログと、MIKAGE がそれを呼ぶ名前。 */
export function catalogOfData(data: string): { table: CatalogTable; label: string } | null {
  const d = st.layout.peek().data.find((x) => x.name === data);
  const table = catalogOfText(d?.text ?? "", catalogTables());
  return table ? { table, label: catalogLabel(table, catalogSources()) } : null;
}

/** 「画像のカード」を足す（画像カタログを読むデータがあればそれ、なければデータ「画像」を足す）。 */
export function addImageCards(): void {
  const tables = catalogTables();
  if (!tables.length) {
    status("設定ファイルに画像カタログ（imageCatalogs）なし", "bad");
    return;
  }
  const l = st.layout.peek();
  // 画像カタログをそのまま読むデータ（ひな形「新着画像」など）があれば、それを使う
  const plain = new Set(tables.map((t) => `SELECT * FROM ${t.name}`.toLowerCase()));
  const had = l.data.find((d) => plain.has(d.text.trim().replace(/\s+/g, " ").toLowerCase()));
  const table = had ? catalogOfText(had.text, tables)! : tables[0];
  const { name, data } = had ? { name: had.name, data: l.data } : useData(imageData(table));
  if (data.length !== l.data.length) st.setDataDefs(data, l.links);
  st.putPanel(imageCardsPanel(panelId(st.layout.peek().panels.map((p) => p.id)), name, table, [0, 0, 8, 8]));
  status("「画像のカード」を追加（パネルの編集で変更）");
}
