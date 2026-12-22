// 「パネルを追加 ▸ MIKAGE」の見せ方の部品（衛星の状況・画像のカード・入力・表示）を今のダッシュボードに足す。
// データは同じ問いのものがあれば使い、なければ足す。衛星の条件・データ「衛星」とは衛星の列でつなぐ（選んだ衛星で絞る）。
import { status } from "../core/esri.js";
import { S } from "../core/data.js";
import * as sql from "../ui/sql/state";
import { panelId, type DataDef, type Panel } from "./model";
import type { DataLink } from "./link";
import { SATELLITE_TABLES, satelliteData } from "./templates";
import { satStatusData, satStatusPanel } from "./satstatus";
import { type CatalogSource, type CatalogTable, catalogLabel, catalogOfText, imageCardsPanel, imageData } from "./image-cards";
import { type InputTarget, inputPart } from "./inputs";
import { dataNameOf, viewPart } from "./views";
import { quoteName, referenced } from "../sql/text";
import * as st from "./state";

/** データを足す（同じ問いのデータがあればその名前。名前が重なれば 2・3 … を付ける）。 */
export function useData(made: DataDef): { name: string; data: DataDef[] } {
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

/** 「衛星の状況」を足す（衛星カタログ・障害情報・衛星名の対応表の列を先に確かめる: ない列は問いに入れない）。 */
export async function addSatelliteStatus(): Promise<void> {
  if (!st.resolver().has("TBL_SATELLITE")) {
    status("設定ファイルに衛星カタログ（satelliteCatalogs）なし", "bad");
    return;
  }
  await st.learnColumns(SATELLITE_TABLES);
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
  // 画像カタログをそのまま読むデータ（テンプレート「新着画像」など）があれば、それを使う
  const plain = new Set(tables.map((t) => `SELECT * FROM ${t.name}`.toLowerCase()));
  const had = l.data.find((d) => plain.has(d.text.trim().replace(/\s+/g, " ").toLowerCase()));
  const table = had ? catalogOfText(had.text, tables)! : tables[0];
  const { name, data } = had ? { name: had.name, data: l.data } : useData(imageData(table));
  if (data.length !== l.data.length) st.setDataDefs(data, l.links);
  st.putPanel(imageCardsPanel(panelId(st.layout.peek().panels.map((p) => p.id)), name, table, [0, 0, 8, 8]));
  status("「画像のカード」を追加（パネルの編集で変更）");
}

/**
 * 部品の対象の表を読むデータ（あればそれ、なければ足す）とその時刻の列。表がなく部品も出せなければ null（理由は下の欄に）。
 * 一覧を自分で出す部品（scope）は、表がなくても出す（ほかのパネルの選択で絞らないだけ）。入力と表示の部品で共通。
 */
export function targetData(t: InputTarget): { data: string; time: string } | null {
  const l = st.layout.peek();
  const tables = sql.tables.peek().filter((x) => x.kind === t.kind);
  if (!tables.length) {
    if (t.scope) return { data: "", time: "" };
    status(`設定ファイルに${t.word}の表なし`, "bad");
    return null;
  }
  const plain = new Set(tables.map((x) => `select * from ${x.name}`.toLowerCase()));
  const had = l.data.find((d) => plain.has(d.text.trim().replace(/\s+/g, " ").toLowerCase())) ?? l.data.find((d) => referenced(d.text, tables.map((x) => x.name)).length);
  if (had) return { data: had.name, time: had.time && had.time !== "-" ? had.time : "" };
  const made: DataDef = t.kind === "TBL_IMAGE_CATALOG" ? imageData(tables[0]) : { name: dataNameOf(t.word), lang: "sql", text: `SELECT * FROM ${tables[0].name}`, key: tables[0].roles[t.role] ?? "" };
  const u = useData(made);
  st.setDataDefs(u.data, l.links);
  return { data: u.name, time: made.time ?? "" };
}

/** 部品のパネルを足す（データの行を新しい順に。ほかのパネルで選ぶと、その行が対象に）。 */
function putPartPanel(label: string, hint: string, size: [number, number], target: InputTarget | null, spec: Pick<Panel, "kind" | "input" | "view">): void {
  const found = target ? targetData(target) : { data: "", time: "" };
  if (!found) return;
  const { data, time } = found;
  const [w, h] = size;
  st.putPanel({
    id: panelId(st.layout.peek().panels.map((p) => p.id)), title: label, x: 0, y: 0, w, h, lang: "sql",
    text: data ? `SELECT * FROM ${quoteName(data)}${time ? ` ORDER BY ${quoteName(time)} DESC` : ""}` : "",
    chart: null, map: [], number: null, body: "", script: "", pick: null, data, link: "filter", build: null, note: hint, ...spec,
  });
  status(`「${label}」を追加${target ? `（ほかのパネルで${target.word}を選ぶと対象に）` : ""}`);
}

/** 入力の部品を足す（対象のある部品は、その表を読むデータを使い、なければ足す）。 */
export function addInput(id: string): void {
  const part = inputPart(id);
  if (part) putPartPanel(part.label, part.hint, part.size, part.target, { kind: "input", input: { part: part.id } });
}

/** 表示の部品を足す（対象のある部品は、その表を読むデータを使い、なければ足す）。 */
export function addView(id: string): void {
  const part = viewPart(id);
  if (part) putPartPanel(part.label, part.hint, part.size, part.target, { kind: "view", view: { part: part.id } });
}
