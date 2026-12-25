// 建物の立体が ArcGIS から読むもの（読むだけ: query とレイヤーの情報）: 建物の 3D の表の行（マルチパッチ。
// multipatchOption=stripMaterials・returnZ。知らないサーバーには付けずに聞き直す。MIKAGE の core/building_3d.py と同じ）、
// 開口部、選んだ建物の変更記録。建物台帳の行はパネルのデータ（SQL の答え）から。読んだものはこのページのメモリだけに持つ。
import { limit, tableOver } from "../core/limit";
import { browserClient } from "../sql/client";
import type { Client, Feature, Table } from "../sql/esri-read";
import * as sql from "../ui/sql/state";
import { multipatchPolygons } from "./patches";
import { type Change, type LedgerBuilding, type LedgerNames, type OpeningRow, type ThreeDRow, LEDGER_DEFAULTS, centreOf, ledgerOf } from "./scene";
import { type P2, localOf } from "./shape";

/** 一度に聞く建物の数・覚えておく 3D の建物の数（LOD3 の行は 1 つで数百 kB になる）・1 棟の変更記録の上限。 */
const BATCH = 25;
const KEEP = 300;
const MOST_CHANGES = 2000;

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;
const whereOf = (t: Table, w: string) => (t.where ? `(${t.where}) AND (${w})` : w);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

/** 設定ファイルの表（種類で）。どの行も表示の上限（core/limit.ts）を超える表は、ないものとする（建物の表に行ごとの区分はない）。 */
export function tableOf(kind: string): Table | null {
  const t = sql.tables.peek().find((x) => x.kind === kind);
  return t && !(limit.peek() && tableOver(limit.peek()!, t)) ? t : null;
}

/** 属性（大文字・小文字を問わない）。 */
function attr(f: Feature, name: string | undefined): unknown {
  if (!name) return undefined;
  const a = f.attributes ?? {};
  if (name in a) return a[name];
  const k = Object.keys(a).find((x) => x.toUpperCase() === name.toUpperCase());
  return k === undefined ? undefined : a[k];
}

let client: Client | null = null;
const clientOf = () => (client ??= browserClient());

/** 建物 ID ごとの 3D の行（形はサーバーの答えのまま。URL ごと）。 */
const kept3d = new Map<string, Feature[]>();

async function ask(url: string, params: Record<string, string>): Promise<Feature[]> {
  const r = await clientOf().ask(`${url}/query`, params);
  return (r.features ?? []) as Feature[];
}

/** ids の建物の 3D の行（形つき）。表がなければ空。 */
async function features3d(t: Table, ids: string[]): Promise<Map<string, Feature[]>> {
  const idName = t.roles.id ?? "BUILDING_ID";
  const out = new Map<string, Feature[]>();
  const wanted = ids.filter((id) => {
    const k = `${t.url}|${id}`;
    if (kept3d.has(k)) out.set(id, kept3d.get(k) as Feature[]);
    return !kept3d.has(k);
  });
  for (let i = 0; i < wanted.length; i += BATCH) {
    const chunk = wanted.slice(i, i + BATCH);
    const base = { where: whereOf(t, `${idName} IN (${chunk.map(quote).join(",")})`), outFields: "*", returnGeometry: "true", outSR: "4326", returnZ: "true" };
    let found: Feature[];
    try {
      found = await ask(t.url, { ...base, multipatchOption: "stripMaterials" });
    } catch {
      // この聞き方を知らないサーバー: 付けずに聞き直す
      found = await ask(t.url, base);
    }
    const by = new Map<string, Feature[]>(chunk.map((id) => [id, []]));
    for (const f of found) by.get(text(attr(f, idName)))?.push(f);
    for (const [id, list] of by) {
      if (kept3d.size >= KEEP) kept3d.delete(kept3d.keys().next().value as string);
      kept3d.set(`${t.url}|${id}`, list);
      out.set(id, list);
    }
  }
  return out;
}

/** ids の建物の 3D の行（形は origin のまわりの m）。fresh は覚えているものを使わず読み直す。 */
export async function read3d(ids: string[], origin: P2, fresh = false): Promise<Map<string, ThreeDRow[]>> {
  const t = tableOf("TBL_BUILDING_3D");
  const out = new Map<string, ThreeDRow[]>();
  if (!t || !ids.length) return out;
  if (fresh) for (const id of ids) kept3d.delete(`${t.url}|${id}`);
  const toLocal = localOf(origin);
  const got = await features3d(t, ids);
  for (const [id, list] of got) {
    const rows: ThreeDRow[] = [];
    for (const f of list) {
      const lod = attr(f, t.roles.lod ?? "LOD");
      const base = attr(f, t.roles.base ?? "BASE_ELEVATION");
      rows.push({ building: id, lod: isNum(lod) ? lod : 1, base: isNum(base) ? base : null, source: text(attr(f, t.roles.source ?? "SOURCE")),
        polygons: await multipatchPolygons(f.geometry, toLocal) });
    }
    out.set(id, rows);
  }
  return out;
}

/** ids の建物の開口部（線の両端。経度・緯度）。表がなければ空。 */
export async function readOpenings(ids: string[]): Promise<Map<string, OpeningRow[]>> {
  const t = tableOf("TBL_BUILDING_OPENING");
  const out = new Map<string, OpeningRow[]>();
  if (!t || !ids.length) return out;
  const idName = t.roles.building ?? "BUILDING_ID";
  for (let i = 0; i < ids.length; i += BATCH) {
    const chunk = ids.slice(i, i + BATCH);
    const found = await ask(t.url, { where: whereOf(t, `${idName} IN (${chunk.map(quote).join(",")})`), outFields: "*", returnGeometry: "true", outSR: "4326" });
    for (const f of found) {
      const id = text(attr(f, idName));
      const path = (f.geometry?.paths?.[0] ?? []) as number[][];
      const line: [P2, P2] | null = path.length >= 2 ? [[path[0][0], path[0][1]], [path[path.length - 1][0], path[path.length - 1][1]]] : null;
      const bottom = attr(f, t.roles.bottom ?? "BOTTOM_HEIGHT_M");
      const top = attr(f, t.roles.top ?? "TOP_HEIGHT_M");
      if (!isNum(bottom) || !isNum(top)) continue;
      const list = out.get(id) ?? [];
      list.push({ building: id, kind: text(attr(f, t.roles.kind ?? "OPENING_KIND")), state: text(attr(f, t.roles.state ?? "OPEN_STATE")), bottom, top, line });
      out.set(id, list);
    }
  }
  return out;
}

/** 建物の変更記録（形つき: 外形の変更の前の外形）。表がなければ空。 */
export async function readChanges(id: string): Promise<Change[]> {
  const t = tableOf("TBL_BUILDING_CHANGE");
  if (!t || !id) return [];
  const info = await clientOf().layer(t.url);
  const created = text(info.raw.editFieldsInfo?.creationDateField) || "CREATED_DATE";
  const found = await ask(t.url, {
    where: whereOf(t, `${t.roles.building ?? "BUILDING_ID"} = ${quote(id)}`), outFields: "*", returnGeometry: "true", outSR: "4326", resultRecordCount: String(MOST_CHANGES),
  });
  return found.map((f): Change => {
    const at = attr(f, created);
    const rings = ((f.geometry?.rings ?? []) as number[][][]).map((r) => r.map((p): P2 => [p[0], p[1]]));
    return {
      field: text(attr(f, t.roles.field ?? "FIELD_NAME")), old: text(attr(f, t.roles.old ?? "OLD_VALUE")), now: text(attr(f, t.roles.new ?? "NEW_VALUE")),
      at: isNum(at) ? at : null, source: text(attr(f, t.roles.source ?? "CHANGE_SOURCE")), image: text(attr(f, t.roles.image ?? "IMAGE_ID")), rings,
    };
  });
}

/** 範囲 [西, 南, 東, 北]（経度・緯度）の建物台帳の建物（3D マップ。真ん中が範囲の中のものだけ。most を超えたら打ち切る）。 */
export async function ledgerIn(box: [number, number, number, number], most: number): Promise<LedgerBuilding[]> {
  const t = tableOf("TBL_BUILDING");
  if (!t) return [];
  const info = await clientOf().layer(t.url);
  const names = ledgerNames();
  const [id, name] = [t.roles.id ?? "BUILDING_ID", t.roles.name ?? "BUILDING_NAME"];
  const wanted = [id, name, ...Object.values(names)].map((n) => n.toUpperCase());
  const fields = (info.raw.fields as { name: string }[]).map((f) => f.name).filter((n) => wanted.includes(n.toUpperCase()));
  const oid = String(info.raw.objectIdField || "OBJECTID");
  const [xmin, ymin, xmax, ymax] = box;
  const params = {
    where: whereOf(t, "1=1"), outFields: fields.join(","), returnGeometry: "true", outSR: "4326", inSR: "4326", orderByFields: oid,
    geometry: JSON.stringify({ xmin, ymin, xmax, ymax, spatialReference: { wkid: 4326 } }), geometryType: "esriGeometryEnvelope", spatialRel: "esriSpatialRelIntersects",
  };
  const size = Math.min(2000, info.maxRecordCount || 1000);
  const num = (v: unknown): number | null => (isNum(v) ? v : null);
  const out: LedgerBuilding[] = [];
  for (let from = 0; from < most; from += size) {
    const r = await clientOf().ask(`${t.url}/query`, { ...params, resultOffset: String(from), resultRecordCount: String(size) });
    const found = (r.features ?? []) as Feature[];
    for (const f of found) {
      const rings = ((f.geometry?.rings ?? []) as number[][][]).map((q) => q.map((p): P2 => [p[0], p[1]]));
      const c = centreOf(rings);
      if (!c || c[0] < xmin || c[0] >= xmax || c[1] < ymin || c[1] >= ymax) continue;
      out.push({
        id: text(attr(f, id)), name: text(attr(f, name)), state: text(attr(f, names.state)), height: num(attr(f, names.height)), eave: num(attr(f, names.eave)),
        levels: num(attr(f, names.levels)), roofShape: text(attr(f, names.roofShape)), roofDirection: num(attr(f, names.roofDirection)), rings,
      });
    }
    if (found.length < size && !r.exceededTransferLimit) break;
    if (!found.length) break;
  }
  return out;
}

/** 建物台帳の属性名（設定ファイルの役割。なければ MIKAGE の既定）。 */
export function ledgerNames(): LedgerNames {
  const r = tableOf("TBL_BUILDING")?.roles ?? {};
  return {
    state: r.state ?? LEDGER_DEFAULTS.state, height: r.height ?? LEDGER_DEFAULTS.height, eave: r.eave ?? LEDGER_DEFAULTS.eave,
    levels: r.levels ?? LEDGER_DEFAULTS.levels, roofShape: r.roofShape ?? LEDGER_DEFAULTS.roofShape, roofDirection: r.roofDirection ?? LEDGER_DEFAULTS.roofDirection,
  };
}

/** パネルのデータの行 → 建物台帳の建物（列は設定ファイルの役割の属性名か MIKAGE の既定）。 */
export function ledgerRows(columns: string[], rows: unknown[][], idColumn: string, parse: (wkt: string) => P2[][] | null): LedgerBuilding[] {
  return ledgerOf(columns, rows, idColumn, parse, { ...ledgerNames(), name: tableOf("TBL_BUILDING")?.roles.name ?? "BUILDING_NAME" });
}
