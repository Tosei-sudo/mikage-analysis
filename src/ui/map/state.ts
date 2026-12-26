// 地図の状態: 層（結果の行 + 決め方）・背景地図・時間の帯。
import { batch, effect, signal, untracked } from "@preact/signals-react";
import { S } from "../../core/data.js";
import { status } from "../../core/esri.js";
import { store } from "../../core/util.js";
import { type Followed, FOLLOW_NAME, autoLayer, carrySpec, missingColumns, named, type LayerSpec } from "../../map/spec";
import { titleOf } from "../../history/model";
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

// ---- 現在の結果のレイヤー ----------------------------------------------------------------------------

/** 今の結果に付いていくレイヤーの ID（実行し直すと、その行に入れ替わる）。 */
export const follow = signal<number | null>(null);
/** 今の結果を地図に出せない理由（位置の列なし）。 */
export const noPlace = signal("");
/** 付いていくレイヤーの決め方の元。レイヤーがなくなっても（位置の列のない結果の間）覚えておき、次に出すときに使う。 */
let followed: Followed | null = null;
/** パネルから渡された決め方（この時刻より後の結果に使う）。 */
let seed: { specs: LayerSpec[]; after: number } | null = null;
let holding = false;

/** 地図に出すときの今の結果のレイヤー（なければ作り、あれば行を入れ替える。描き方は使えるだけ引き継ぐ）。 */
function followResult(r: sql.Outcome): void {
  noPlace.value = "";
  if (seed && r.at !== seed.after) {
    const specs = seed.specs.filter((x) => !missingColumns(x, r.columns).length);
    seed = null;
    if (specs.length) {
      showSpecs(specs, r);
      return;
    }
  }
  if (layers.value.some((l) => !l.analysis && l.data.at === r.at)) return;
  const cur = layers.value.find((l) => l.id === follow.value);
  if (cur && followed) followed = { ...followed, spec: cur.spec };
  const auto = autoLayer(FOLLOW_NAME, r.columns, r.rows);
  if (typeof auto === "string") {
    noPlace.value = auto;
    if (cur) dropLayer(cur.id);
    follow.value = null;
    return;
  }
  const next = carrySpec(followed, auto, r.columns, r.rows.length > 0);
  const data = dataOf(r);
  const spec = withValues(next.spec, data, valueIcons(), true)?.spec ?? next.spec;
  // 自動のまま（変えていない）なら、覚えてある記号を足したあとも自動のまま
  followed = { ...next, spec, base: sameLook(next.spec, next.base) ? spec : next.base };
  if (cur && cur.spec.draw === spec.draw) {
    layers.value = layers.value.map((l) => (l.id === cur.id ? { ...l, spec, data } : l));
    if (usesAreas(spec)) void loadAreas();
    return;
  }
  // 描き方が変わった: 重なりの順（面は点の下）を決め直す
  const open = !cur || editing.value === cur.id;
  if (cur) dropLayer(cur.id);
  follow.value = addLayer(spec, data).id;
  if (!open) editing.value = null;
}

// 地図を出している間（出したときも）、今の結果に合わせる
effect(() => {
  const r = sql.result.value;
  if (r && sql.resultTab.value === "map" && !holding) untracked(() => followResult(r));
});

/** 「残す」: 今の行のまま残し、次の結果は新しいレイヤーに。仮の名前のままなら、問いの 1 行目のコメントから付ける。変えた名前 [前, 後] を返す（変えなければ null）。 */
export function keepFollowed(): [string, string] | null {
  const l = layers.value.find((x) => x.id === follow.value);
  follow.value = null;
  followed = null;
  if (!l || l.spec.name !== FOLLOW_NAME) return null;
  const want = titleOf(l.data.text) || `結果 ${l.id}`;
  let name = want;
  for (let i = 2; layers.value.some((x) => x.spec.name === name); i++) name = `${want}（${i}）`;
  updateSpec(l.id, { name });
  return [FOLLOW_NAME, name];
}

/** 決め方を決めて今の結果を地図にする（分析ノートの項目・パネルの問い）。1 つ目が、今の結果に付いていくレイヤーになる。 */
export function showSpecs(specs: LayerSpec[], r: sql.Outcome): void {
  batch(() => {
    const names = new Set(specs.map((x) => x.name));
    for (const l of layers.value) if (l.id === follow.value || names.has(l.spec.name)) dropLayer(l.id);
    const added = specs.map((spec) => addLayer({ ...spec }, dataOf(r)));
    follow.value = added[0]?.id ?? null;
    followed = added.length ? { spec: added[0].spec, base: added[0].spec, draw: null } : null;
  });
}

/** この間、今の結果に合わせない（実行してから、決めた描き方で出すとき）。 */
export async function withoutFollow<T>(go: () => Promise<T>): Promise<T> {
  holding = true;
  try {
    return await go();
  } finally {
    holding = false;
    const r = sql.result.peek();
    if (r && sql.resultTab.peek() === "map") batch(() => followResult(r));
  }
}

/** パネルの問いを直すとき: これから実行する結果は、パネルの描き方で地図に出す（空でやめる）。 */
export function seedFollow(specs: LayerSpec[]): void {
  seed = specs.length ? { specs, after: sql.result.peek()?.at ?? 0 } : null;
}

/** 結果 r のレイヤーの決め方（ノート・パネルに渡す）。title: 仮の名前「現在の結果」の代わり。chosen: 自分で決めたものだけ（自動のままなら空）。 */
export function specsOf(r: sql.Outcome, { title = "", chosen = false } = {}): LayerSpec[] {
  return layers.peek().filter((l) => !l.analysis && l.data.at === r.at)
    .filter((l) => !chosen || l.id !== follow.peek() || !followed || !sameLook(l.spec, followed.base))
    .map((l) => named(l.spec, title));
}
const sameLook = (a: LayerSpec, b: LayerSpec) => JSON.stringify({ ...a, visible: true }) === JSON.stringify({ ...b, visible: true });
const usesAreas = (s: LayerSpec) => s.place.kind === "area" || s.place2?.kind === "area";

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
  if (usesAreas(spec)) void loadAreas();
  return layer;
}

export function updateSpec(id: number, patch: Partial<LayerSpec>): void {
  if (patch.icons) rememberValueIcons(patch.icons);
  layers.value = layers.value.map((l) => (l.id === id ? { ...l, spec: { ...l.spec, ...patch } } : l));
  const l = layers.value.find((x) => x.id === id);
  if (l && usesAreas(l.spec)) void loadAreas();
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
  // 付いていくレイヤーを消した: 次に出すときは、描き方も決め直す
  if (follow.value === id) {
    follow.value = null;
    followed = null;
  }
  dropLayer(id);
}

function dropLayer(id: number): void {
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
