// SPARQL のリファレンスの例を動かす見本の記録（「はじめに ▸ 例で使う見本の記録」に中身を載せる）。
// 地域・観測記録・撮像依頼は SQL の見本の表（reference-sample.ts）と同じで、対象物・組織・分類・イベントとのつながりを足す。
import { SC } from "../../src/core/schema.js";
import type { Column } from "../../src/sql/engine";
import type { Table } from "../../src/sql/esri-read";
import { type RdfTable, toRdf } from "../../src/sparql/rdf";
import { TABLES } from "./reference-sample";

const DATES = new Set(["IMAGE_TIME", "CREATED_AT", "START_AT", "END_AT"]);
type Rows = (string | number | null)[][];

function rdfTable(name: string, names: string[], rows: Rows): RdfTable {
  const table: Table = { name, title: name, kind: name, url: `https://gis.example/${name}/FeatureServer/0`, where: null, roles: { ...(SC.tables as Record<string, Record<string, string>>)[name] }, spatial: false, columns: [] };
  const columns: Column[] = [{ name: "OBJECTID", type: "INTEGER", oid: true }, ...names.map((n): Column => ({ name: n, type: "TEXT", oid: false }))];
  return { table, columns, rows: rows.map((r, i) => [i + 1, ...r]), dates: new Set(names.filter((n) => DATES.has(n))) };
}
/** SQL の見本の表から（形は除き、列を足す）。 */
function shared(name: string, more: string[] = [], add: (row: Rows[number]) => Rows[number] = () => []): RdfTable {
  const [, columns, rows] = TABLES.find(([n]) => n === name)!;
  const at = columns.map(([n], i) => [n, i] as const).filter(([n]) => n !== "SHAPE");
  return rdfTable(name, [...at.map(([n]) => n), ...more], rows.map((r) => [...at.map(([, i]) => r[i]), ...add(r)]));
}

/** 観測記録 → 対象物の ID・名前、地域の OBJECTID。 */
const SEEN: Record<string, [string, string, number | null]> = {
  "R-01": ["T-1", "あさひ丸", 2], "R-02": ["T-2", "はやて丸", null], "R-03": ["T-3", "第八タンカー", 1], "R-04": ["T-4", "トラック隊", 4],
  "R-05": ["T-1", "あさひ丸", 3], "R-06": ["T-3", "第八タンカー", null], "R-07": ["T-5", "輸送機 A", 5], "R-08": ["T-4", "トラック隊", 5],
  "R-09": ["T-1", "あさひ丸", 4], "R-10": ["T-2", "はやて丸", 1],
};

export const RDF_TABLES: RdfTable[] = [
  shared("TBL_NAMED_AREA"),
  shared("TBL_OBSERVATION", ["OBJECT_ID", "OBJECT_NAME", "NAMED_AREA_OBJECTID"], (r) => SEEN[String(r[0])]),
  shared("TBL_IMAGING_REQUEST", ["NAMED_AREA_ID"], (r) => [{ "Q-1": "NA-2", "Q-2": "NA-4", "Q-3": "NA-5" }[String(r[0])]!]),
  rdfTable("TBL_TAXONOMY", ["CLASS_ID", "PATH"], [
    ["C-1", "船舶"], ["C-2", "船舶 > 貨物船"], ["C-3", "船舶 > タンカー"], ["C-4", "車両"], ["C-5", "車両 > トラック"], ["C-6", "航空機"], ["C-7", "航空機 > 輸送機"],
  ]),
  rdfTable("TBL_ORGANIZATION", ["ORG_ID", "ORG_NAME", "ORG_KIND", "PARENT_ID"], [
    ["ORG-1", "東部輸送隊", "部隊", null], ["ORG-2", "第1船隊", "船隊", "ORG-1"], ["ORG-3", "第2船隊", "船隊", "ORG-1"], ["ORG-4", "整備班", "班", "ORG-2"],
  ]),
  rdfTable("TBL_ORG_LINK", ["ORG_ID", "ITEM_TYPE", "ITEM_ID", "ITEM_LABEL", "LINK_KIND", "START_AT"], [
    ["ORG-2", "thing", "T-1", "あさひ丸", "所属", "2026-04-01 00:00:00"], ["ORG-2", "thing", "T-2", "はやて丸", "所属", "2026-04-01 00:00:00"],
    ["ORG-3", "thing", "T-3", "第八タンカー", "所属", "2026-10-01 00:00:00"], ["ORG-2", "namedArea", "NA-2", "横須賀港", "拠点", null],
    ["ORG-3", "namedArea", "NA-4", "木更津港", "拠点", null],
  ]),
  rdfTable("TBL_REQUEST_HISTORY", ["REQ_ID", "IMAGE_ID", "RESULT"], [["Q-1", "IMG-1", "出力"], ["Q-1", "IMG-3", "出力"], ["Q-2", "IMG-5", "出力"]]),
  rdfTable("TBL_EVENT", ["EVENT_ID", "EVENT_NAME", "EVENT_KIND", "START_AT", "END_AT"], [["E-1", "合同訓練", "訓練", "2026-12-01 00:00:00", "2026-12-10 00:00:00"]]),
  rdfTable("TBL_EVENT_LINK", ["EVENT_ID", "ITEM_TYPE", "ITEM_ID", "ITEM_LABEL"], [["E-1", "observation", "R-05", null], ["E-1", "observation", "R-07", null], ["E-1", "image", "IMG-3", null]]),
];
export const NTRIPLES = toRdf(RDF_TABLES).chunks;
