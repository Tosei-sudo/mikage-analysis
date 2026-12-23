// 地図の画面の状態: 層（結果の行 + 決め方）・背景地図・時間の帯。
import { signal } from "@preact/signals-react";
import { S } from "../../core/data.js";
import { status } from "../../core/esri.js";
import { store } from "../../core/util.js";
import { autoLayer, missingColumns, type LayerSpec } from "../../map/spec";
import type { AreaShapes, LayerData } from "../../map/build";
import { baseMapsOf, type BaseMap } from "../../map/basemap";
import { browserClient } from "../../sql/client";
import { readEsri } from "../../sql/esri-read";
import { loadSqlite } from "../../sql/load";
import WKT from "ol/format/WKT";
import * as sql from "../sql/state";
import { type Used, usedAll, usedTables } from "../../core/classification";
import { csvText } from "../../sql/csv";
import { fileStamp, safeName, saveCsv } from "../../export/save";
import type { IconSpec } from "../../icons/icons";
import { rememberValueIcons, setValueSource, valueIcons } from "../../icons/prefs";

export interface MapLayer {
  id: number;
  spec: LayerSpec;
  data: LayerData;
  /** 空間・時空間の分析の答えの層（分析の元にしない。ノートにも残さない）。 */
  analysis?: boolean;
  /** 地図で押したとき（分析の答えの層: 行を選ぶ代わりに）。 */
  onPick?: (row: number) => void;
}

export const STORE_BASEMAP = "mikage.analysis.baseMap";

export const layers = signal<MapLayer[]>([]);
/** 決め方を開いている層。 */
export const editing = signal<number | null>(null);
/** 背景地図（"" はなし）。 */
export const baseMap = signal<string>("");
/** 表示する時間（null はすべて）。 */
export const timeWindow = signal<[number, number] | null>(null);
/** 再生のとき、通った跡を残す（始まりからの累積）。 */
export const cumulative = signal(false);
export const playing = signal(false);
/** 端から端までの秒数。 */
export const speed = signal(20);
/** 地域の ID → 形（地域の ID で位置を取る層のため。読むまで null）。 */
export const areaShapes = signal<AreaShapes | null>(null);
export const areaProblem = signal("");

let nextId = 1;
let baseChosen = false;

/** 設定ファイルの背景地図の一覧。 */
export function baseMaps(): BaseMap[] {
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw;
  return baseMapsOf(raw).list;
}

/** 背景地図のはじめ: 前に選んだもの（表示の好み）、なければ設定ファイルの defaultBaseMap。 */
export function initialBaseMap(): string {
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw;
  const { list, initial } = baseMapsOf(raw);
  const kept = store.get(STORE_BASEMAP);
  if (kept !== null && (kept === "" || list.some((b) => b.id === kept))) return kept;
  return initial;
}

export function chooseBaseMap(id: string, remember = true): void {
  baseMap.value = id;
  baseChosen = true;
  if (remember) store.set(STORE_BASEMAP, id);
}

/** 設定ファイルを開いたとき（背景地図の一覧が変わる）。 */
export function configChanged(): void {
  if (!baseChosen || !baseMaps().some((b) => b.id === baseMap.value)) baseMap.value = initialBaseMap();
  areaShapes.value = null;
  areaProblem.value = "";
}

export const dataOf = (r: sql.Outcome): LayerData => ({ columns: r.columns, rows: r.rows, at: r.at, text: r.sql, used: r.used });

/** 層が使う表と機密区分（地域の ID で位置を取る層は、地域の表も）。 */
export const usedOfLayer = (l: MapLayer): Used => usedAll([l.data.used, l.spec.place.kind === "area" || l.spec.place2?.kind === "area" ? usedTables(["TBL_NAMED_AREA"]) : null]);
/** 見えている層が使う表と機密区分。 */
export const usedOnMap = (): Used => usedAll(layers.value.filter((l) => l.spec.visible).map(usedOfLayer));

/** 結果から層を足す（同じ結果の層があればそれを開く）。足せたら true。 */
export function addFromResult(r: sql.Outcome): boolean {
  const same = layers.value.find((l) => l.data.at === r.at);
  if (same) {
    editing.value = same.id;
    return true;
  }
  const spec = autoLayer(`結果 ${nextId}`, r.columns, r.rows);
  if (typeof spec === "string") {
    status(spec, "warn");
    return false;
  }
  addLayer(spec, dataOf(r));
  return true;
}

/** 重なりの順の決まり: 面・格子・ヒートマップは、点や線より下に足す。 */
const UNDER: Record<LayerSpec["draw"], number> = { area: 0, grid: 1, heat: 2, track: 3, pair: 3, point: 3, obs: 3,
  quicklook: 0 };

// ---- 値ごとの記号（アイコンのファイル・ほかの層で選んだもの） -----------------------------------------

/** 種類で色分けした点の層の、色の列の値。 */
function categoryValues(spec: LayerSpec, data: LayerData): Set<string> {
  const i = data.columns.indexOf(spec.color);
  if (spec.draw !== "point" || !spec.color || spec.colorMode !== "category" || i < 0) return new Set();
  const out = new Set<string>();
  for (const r of data.rows) if (r[i] !== null && r[i] !== undefined && r[i] !== "") out.add(String(r[i]));
  return out;
}

/** 層にある値の分だけ記号を足した決め方（足すものがなければ null）。keep は層で選んであるものを残す。 */
function withValues(spec: LayerSpec, data: LayerData, v: Record<string, IconSpec>, keep: boolean): { spec: LayerSpec; n: number } | null {
  const vals = categoryValues(spec, data);
  const add = Object.entries(v).filter(([k]) => vals.has(k) && !(keep && spec.icons?.[k]));
  if (!add.length) return null;
  return { spec: { ...spec, icons: { ...spec.icons, ...Object.fromEntries(add) } }, n: add.length };
}

setValueSource({
  get: () => Object.assign({}, valueIcons(), ...layers.value.filter((l) => !l.analysis).map((l) => l.spec.icons ?? {})),
  apply: (v) => {
    let n = 0;
    layers.value = layers.value.map((l) => {
      const got = l.analysis ? null : withValues(l.spec, l.data, v, false);
      if (!got) return l;
      n += got.n;
      return { ...l, spec: got.spec };
    });
    return n;
  },
});

export function addLayer(spec: LayerSpec, data: LayerData, extra: Pick<MapLayer, "analysis" | "onPick"> = {}): MapLayer {
  if (!extra.analysis) spec = withValues(spec, data, valueIcons(), true)?.spec ?? spec;
  const layer: MapLayer = { id: nextId++, spec, data, ...extra };
  const list = [...layers.value];
  let at = list.length;
  while (at > 0 && UNDER[list[at - 1].spec.draw] > UNDER[spec.draw]) at--;
  list.splice(at, 0, layer);
  layers.value = list;
  editing.value = layer.id;
  if (spec.place.kind === "area" || spec.place2?.kind === "area") void loadAreas();
  return layer;
}

export function updateSpec(id: number, patch: Partial<LayerSpec>): void {
  if (patch.icons) rememberValueIcons(patch.icons);
  layers.value = layers.value.map((l) => (l.id === id ? { ...l, spec: { ...l.spec, ...patch } } : l));
  const l = layers.value.find((x) => x.id === id);
  if (l && (l.spec.place.kind === "area" || l.spec.place2?.kind === "area")) void loadAreas();
}

/** 層の行を今の結果に入れ替える（決め方はそのまま。列が足りなければ入れ替えない）。 */
export function replaceData(id: number): void {
  const r = sql.result.value;
  const l = layers.value.find((x) => x.id === id);
  if (!r || !l) return;
  const missing = missingColumns(l.spec, r.columns);
  if (missing.length) {
    status(`現在の結果に列なし: ${missing.join("、")}`, "warn");
    return;
  }
  layers.value = layers.value.map((x) => (x.id === id ? { ...x, data: dataOf(r) } : x));
  status(`${l.spec.name} を現在の結果（${r.rows.length.toLocaleString("ja-JP")} 行）に置換`);
}

export function removeLayer(id: number): void {
  layers.value = layers.value.filter((l) => l.id !== id);
  if (editing.value === id) editing.value = null;
}

export function moveLayer(id: number, by: -1 | 1): void {
  const list = [...layers.value];
  const i = list.findIndex((l) => l.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  layers.value = list;
}

/** 層の行を CSV で保存する（全部の行・全部の列。形の列は文字のまま）。 */
export function layerCsv(l: MapLayer): void {
  saveCsv(`${safeName(l.spec.name)}_${fileStamp()}.csv`, csvText(l.data.columns, l.data.rows), { what: l.analysis ? "web-stats" : "web-map", used: usedOfLayer(l), count: l.data.rows.length });
}

/** 層が今の結果のものか（地図で選んだ行が、結果の表でも選ばれる）。 */
export const linked = (l: MapLayer) => sql.result.value?.at === l.data.at;

let areaLoading: Promise<void> | null = null;

/** 地域（TBL_NAMED_AREA）の形を読む（地域の ID の列で位置を取る層のため）。 */
export function loadAreas(): Promise<void> {
  if (areaShapes.value) return Promise.resolve();
  // 表の一覧をまだ読んでいない（設定ファイルを読み込み中）: 読めてから呼び直す
  if (!sql.tables.value.length) return Promise.resolve();
  areaLoading ??= (async () => {
    const t = sql.tables.value.find((x) => x.kind === "TBL_NAMED_AREA");
    if (!t) {
      areaProblem.value = "地域の表がないため、地域の ID から形の取得不可（管理者に連絡: namedAreas）";
      return;
    }
    areaProblem.value = "";
    try {
      await loadSqlite();
      const got = await readEsri(browserClient(), t, sql.conditions.value[t.name] ?? "", { shape: true, limit: sql.tableLimit.value, cacheMinutes: sql.cacheMinutes.value });
      const idCol = (t.roles.id ?? "NAMED_AREA_ID").toUpperCase();
      const ii = got.columns.findIndex((c) => c.name.toUpperCase() === idCol);
      const si = got.columns.findIndex((c) => c.name.toUpperCase() === "SHAPE");
      if (ii < 0 || si < 0) throw new Error(`${t.name} に ${idCol} か形状なし`);
      // 地名でも引けるように（地名の列の層。ID と同じ文字の地名は ID を優先、同じ地名が 2 つなら先のもの）
      const nameCol = (t.roles.name ?? "NAME").toUpperCase();
      const ni = got.columns.findIndex((c) => c.name.toUpperCase() === nameCol);
      const wkt = new WKT();
      const out: AreaShapes = new Map();
      const named: [string, ReturnType<WKT["readGeometry"]>][] = [];
      for (const r of got.rows) {
        const id = r[ii];
        const w = r[si];
        if (id === null || id === undefined || typeof w !== "string") continue;
        try {
          const g = wkt.readGeometry(w, { dataProjection: "EPSG:4326", featureProjection: "EPSG:3857" });
          out.set(String(id).trim(), g);
          const name = ni >= 0 ? r[ni] : null;
          if (typeof name === "string" && name.trim()) named.push([name.trim(), g]);
        } catch {
          /* 読めない形は飛ばす */
        }
      }
      for (const [name, g] of named) if (!out.has(name)) out.set(name, g);
      areaShapes.value = out;
    } catch (e) {
      areaProblem.value = `地域の形の取得に失敗: ${(e as Error).message}`;
    }
  })().finally(() => { areaLoading = null; });
  return areaLoading;
}
