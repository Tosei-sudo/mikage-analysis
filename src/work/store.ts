// 作業データ: 保存した表の行（.sqlite のファイルから開いたもの）。開いている間は、その表をサーバーに聞かずにここから読む
// （SQL・SPARQL・地図。読み込み計画にもそう出る）。ブラウザには残さない（ページを閉じると消える）。
import { signal } from "@preact/signals-react";
import type { Column } from "../sql/engine";
import { LayerInfo, type Table } from "../sql/esri-read";
import { SHAPE, fold } from "../sql/text";
import { mark, partsOf } from "../core/zone";

export interface WorkTable {
  /** SQL の表の名前（TBL_…）。 */
  name: string;
  title: string;
  /** 設定ファイルの表の種類。 */
  kind: string;
  url: string;
  /** 設定ファイルの where。 */
  where: string | null;
  roles: Record<string, string>;
  /** 読んだときの読み込み条件（Esri の WHERE。なければ ""）。 */
  condition: string;
  /** サーバーから読んだ時刻（ms）。 */
  readAt: number;
  /** レイヤーの情報（属性・OBJECTID・形状の種類・editingInfo）。 */
  info: LayerInfo;
  /** すべての列（形状があれば SHAPE も、WKT）。 */
  columns: Column[];
  rows: unknown[][];
}

export interface Work {
  /** ファイルの名前（まだ保存していなければ ""）。 */
  name: string;
  /** 保存した時刻（ms）。 */
  savedAt: number | null;
  tables: Map<string, WorkTable>;
}

export const work = signal<Work | null>(null);

const trimUrl = (url: string) => (url || "").trim().replace(/\/+$/, "").toLowerCase();

/** 表の作業データ（名前と URL が同じもの）。 */
export function workTable(t: { name: string; url: string }): WorkTable | null {
  const w = work.value;
  if (!w) return null;
  const x = w.tables.get(t.name);
  return x && trimUrl(x.url) === trimUrl(t.url) ? x : null;
}

/** URL の作業データ（レイヤーの情報を作業データから答える）。 */
export function workOfUrl(url: string): WorkTable | null {
  const w = work.value;
  if (!w) return null;
  const u = trimUrl(url);
  for (const x of w.tables.values()) if (trimUrl(x.url) === u) return x;
  return null;
}

/** 作業データの行を、読む列（fold した名前。null は全部）と形状の要不要に合わせて。OBJECTID はいつも。 */
export function project(x: WorkTable, fields: Set<string> | null, shape: boolean): { columns: Column[]; rows: unknown[][] } {
  const keep = x.columns.map((c, i) => [c, i] as const).filter(([c]) =>
    c.name.toUpperCase() === SHAPE ? shape : fields === null || c.oid || fields.has(fold(c.name)));
  if (keep.length === x.columns.length) return { columns: [...x.columns], rows: x.rows };
  return { columns: keep.map(([c]) => c), rows: x.rows.map((r) => keep.map(([, i]) => r[i])) };
}

/** 表示用: 「名前（12/06 17:40 時点・3 表 1,234 行）」。 */
export function workLabel(w: Work): string {
  const rows = [...w.tables.values()].reduce((s, t) => s + t.rows.length, 0);
  const oldest = Math.min(...[...w.tables.values()].map((t) => t.readAt));
  const at = Number.isFinite(oldest) ? stamp(oldest) : "";
  return `${w.name || "（未保存）"}（${at ? `${at} 時点・` : ""}${w.tables.size} 表 ${rows.toLocaleString("ja-JP")} 行）`;
}

/** 12/06 17:40（時刻の表示の時刻。UTC のときは後ろに「 UTC」） */
export function stamp(ms: number): string {
  const d = partsOf(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${p(d.month)}/${p(d.day)} ${p(d.hour)}:${p(d.minute)}${mark()}`;
}

/** このページでサーバーから読んだ表の名前（作業データを保存するときの既定）。 */
export const readThisSession = new Set<string>();

/** 作業データだけで開いたとき（設定ファイルなし）の表の一覧。 */
export const tablesOfWork = (w: Work): Table[] => [...w.tables.values()].map((t) => ({
  name: t.name, title: t.title, kind: t.kind, url: t.url, where: t.where, roles: t.roles, spatial: Boolean(t.info.geometryType),
  columns: t.columns.filter((c) => c.name.toUpperCase() !== SHAPE), at: "作業データ", ...(t.kind ? {} : { extra: true }),
}));
