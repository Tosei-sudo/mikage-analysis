// 設定ファイルの Esri の表を、SQL の名前で（MIKAGE の analysis.py の esri_tables と同じ: TBL_…、同じ種類の 2 つ目は TBL_…_2）。
import SCHEMA from "../schema/mikage-schema.json";
import { type Words, analysisRoles } from "../core/classification";
import type { Table } from "./esri-read";
import type { ExtraSource } from "./extra";

/** 設定ファイルを読んだ表の読み先（core/sources.js の sourcesOf の形）。 */
export interface Source {
  spec: { t: string };
  url: string;
  at: string;
  label: string;
  fields: Record<string, string>;
  where: string | null;
  /** 画像カタログの機密区分の言い方（securityLevel）。 */
  words?: Words;
}

/** base か、base_2・base_3 …（大文字・小文字は問わない）の空いているもの。taken に足す。 */
export function uniqueName(base: string, taken: Set<string>): string {
  let name = base;
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `${base}_${n}`;
  taken.add(name.toLowerCase());
  return name;
}

const titles = SCHEMA.tables as Record<string, { title: string }>;

/** このページの表の名前（ui/sql/state.ts の LOCAL_TABLES と、ログ分析の LOGS。analysisTables の表はこの名前にしない）。 */
const LOCAL_NAMES = ["RECORDS", "LINKS", "LOGS"];

/** 設定ファイルのすべての Esri の表（MIKAGE の表の定義の順）と、そのあとに analysisTables の表（ビューなど）。 */
export function sqlTables(srcs: Map<string, Source[]>, extra: ExtraSource[] = []): Table[] {
  const out: Table[] = [];
  const taken = new Set<string>();
  for (const t of Object.keys(titles)) {
    for (const src of srcs.get(t) ?? []) {
      const what = titles[t].title;
      const name = uniqueName(t, taken);
      out.push({
        name, title: src.label && src.label !== what ? `${what}（${src.label}）` : what, kind: t, url: src.url, where: src.where || null,
        roles: analysisRoles(Object.fromEntries(Object.entries(src.fields || {}).filter(([, v]) => typeof v === "string" && v)), src.words), spatial: null, columns: [], at: src.at,
        ...(src.words ? { words: src.words } : {}),
      });
    }
  }
  // analysisTables: MIKAGE の表の名前（設定ファイルにないものも）・このページの表の名前とは重ねない。
  for (const n of [...Object.keys(titles), ...LOCAL_NAMES]) taken.add(n.toLowerCase());
  for (const x of extra) {
    out.push({ name: uniqueName(x.name, taken), title: x.title, kind: "", url: x.url, where: x.where, roles: {}, spatial: null, columns: [], at: x.at, extra: true });
  }
  return out;
}
