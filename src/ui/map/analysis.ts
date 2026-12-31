// 空間・時空間の分析の状態と実行: 地図の層から点（平面 m）・時刻・種類を取り出し、ワーカーで計算し、答えを地図の層にもする。
import { signal } from "@preact/signals-react";
import { status } from "../../core/esri";
import { build, centerOf, geometryOf } from "../../map/build";
import type { LayerSpec } from "../../map/spec";
import { timeOf, DAY } from "../../map/time";
import Polygon from "ol/geom/Polygon";
import MultiPolygon from "ol/geom/MultiPolygon";
import { Win, convexHull, fromPlane, mercatorToLonLat, originOf, toPlane, type Origin, type Ring } from "../../stats/geom";
import { defaultRs, type KResult } from "../../stats/kfunc";
import type { KnoxResult, MantelResult } from "../../stats/knox";
import { HOT_LABEL, patternName, type Cube, type Emerging } from "../../stats/hotspot";
import type { CoResult, ItemResult } from "../../stats/colocation";
import { Cancelled, runJob, stopJob } from "../../stats/run";
import { AN_LABEL, DEFAULT_PARAMS, type AnParams } from "../../stats/params";
import * as ms from "./state";
import { type Used, usedAll } from "../../core/classification";
import { msAt, partsOf, valueText } from "../../core/zone";

export { AN_HINT, AN_LABEL, AN_ORDER, fromNote, type AnKind, type AnParams } from "../../stats/params";

export type AnValue =
  | { kind: "k"; k: KResult; aLabel: string; bLabel: string }
  | { kind: "knox"; knox: KnoxResult }
  | { kind: "mantel"; mantel: MantelResult }
  | { kind: "hotspot" | "emerging"; cube: Cube; emerging: Emerging | null; layerId: number | null; stepMs: number }
  | { kind: "coloc"; co: CoResult; names: string[]; layerName: string; sourceRows: number[]; lonlat: [number, number][] }
  | { kind: "items"; items: ItemResult; names: string[] };

export interface AnResult {
  params: AnParams;
  value: AnValue;
  /** 使った点の数・外した点の数など。 */
  note: string;
  seconds: number;
  /** 使った層（B の層・範囲の層も）が読んだ表と機密区分。 */
  used: Used;
  /** 分析した層の行の時刻（層の行が入れ替わったら、前の行での答え）。 */
  at: number;
}

export const params = signal<AnParams>({ ...DEFAULT_PARAMS });
export const running = signal(false);
export const progress = signal(0);
export const error = signal("");
export const result = signal<AnResult | null>(null);
/** エマージングで押した格子（場所の番号）。 */
export const picked = signal<number | null>(null);
/** 共起（場所）で地図に出している組の番号。 */
export const shownPattern = signal<number | null>(null);

export const setParams = (patch: Partial<AnParams>) => { params.value = { ...params.value, ...patch }; };

/** まとまりの列を「時刻の列の日」にするときの印（"day:IMAGE_TIME"）。 */
export const DAY_PREFIX = "day:";
/** ホットスポットで自動で選んだ時間の帯（ほかの分析を流すとき、そのままなら外す）。 */
let autoWindow: [number, number] | null = null;

// ---- 点を取り出す -------------------------------------------------------------------------------

export const layerByName = (name: string) => ms.layers.value.find((l) => l.spec.name === name) ?? null;

/** 「残す」: 今の結果のレイヤーを、今の行のまま残す（分析の条件が指すレイヤーの名前も合わせる）。 */
export function keepLayer(): void {
  const names = ms.keepFollowed();
  if (!names) return;
  const [from, to] = names;
  const renamed = (p: AnParams): AnParams => ({ ...p, layer: p.layer === from ? to : p.layer, area: p.area === from ? to : p.area, b: p.b === `l:${from}` ? `l:${to}` : p.b });
  params.value = renamed(params.value);
  if (result.value) result.value = { ...result.value, params: renamed(result.value.params) };
}

/** 分析に使える層（結果の行から作った層。分析の答えの層は外す）。 */
export const sourceLayers = () => ms.layers.value.filter((l) => !l.analysis);
/** 範囲に使える面の層。 */
export const areaLayers = () => ms.layers.value.filter((l) => !l.analysis && l.spec.draw === "area");

interface Picked {
  rows: number[];
  lon: number[];
  lat: number[];
  t: number[];
}

/** 層の行 → 代表の点（経度・緯度）と時刻（なければ NaN）。期間で絞ることもできる。 */
function pointsOf(layer: ms.MapLayer, onlyWindow: boolean, filter?: (row: unknown[]) => boolean): Picked {
  const { spec, data } = layer;
  const cols = new Map(data.columns.map((c, i) => [c, i]));
  const idx = (c: string) => cols.get(c) ?? -1;
  const ti = spec.time ? idx(spec.time) : -1;
  const win = onlyWindow ? ms.timeWindow.value : null;
  const out: Picked = { rows: [], lon: [], lat: [], t: [] };
  data.rows.forEach((r, i) => {
    if (filter && !filter(r)) return;
    const t = ti >= 0 ? timeOf(r[ti]) : null;
    if (win && (t === null || t < win[0] || t > win[1])) return;
    const g = geometryOf(spec.place, r, idx, ms.areaShapes.value ?? undefined);
    if (!g) return;
    const [x, y] = centerOf(g);
    const [lon, lat] = mercatorToLonLat(x, y);
    out.rows.push(i);
    out.lon.push(lon);
    out.lat.push(lat);
    out.t.push(t ?? NaN);
  });
  return out;
}

/** 面の層の形 → 範囲の輪（平面 m）。 */
function areaRings(layer: ms.MapLayer, o: Origin): Ring[] {
  const built = build(layer.spec, layer.data, ms.areaShapes.value ?? undefined);
  const rings: Ring[] = [];
  const add = (coords: number[][][]) => {
    for (const ring of coords) rings.push(ring.map(([x, y]) => toPlane(...mercatorToLonLat(x, y), o)));
  };
  for (const f of built.features) {
    const g = f.getGeometry();
    if (g instanceof Polygon) add(g.getCoordinates());
    else if (g instanceof MultiPolygon) for (const p of g.getCoordinates()) add(p);
  }
  return rings;
}

interface Plane {
  o: Origin;
  x: Float64Array;
  y: Float64Array;
  t: Float64Array;
  rows: number[];
  win: Win;
  /** 範囲の外で外した点の数。 */
  outside: number;
  /** 使う点の番号（範囲の中）。 */
  keep: number[];
}

/** 点を平面にし、範囲（凸包か面の層）を決め、範囲の外を外す。 */
function toPlaneSet(p: Picked, area: string): Plane {
  if (!p.rows.length) throw new Error("位置を取得可能な行なし");
  const o = originOf(p.lon, p.lat);
  const xs = new Float64Array(p.rows.length);
  const ys = new Float64Array(p.rows.length);
  p.lon.forEach((lon, i) => { [xs[i], ys[i]] = toPlane(lon, p.lat[i], o); });
  let win: Win;
  if (area) {
    const al = layerByName(area);
    if (!al) throw new Error(`範囲のレイヤー「${area}」が地図になし`);
    const rings = areaRings(al, o);
    if (!rings.length) throw new Error(`範囲のレイヤー「${area}」に面なし`);
    win = new Win(rings);
  } else {
    const hull = convexHull(xs, ys);
    if (hull.length < 3) throw new Error("点が一直線に並ぶため、範囲（凸包）の作成不可");
    win = new Win([hull]);
  }
  const keep: number[] = [];
  for (let i = 0; i < xs.length; i++) if (!area || win.contains(xs[i], ys[i])) keep.push(i);
  return {
    o, win, outside: p.rows.length - keep.length, keep,
    x: Float64Array.from(keep, (i) => xs[i]), y: Float64Array.from(keep, (i) => ys[i]), t: Float64Array.from(keep, (i) => p.t[i]),
    rows: keep.map((i) => p.rows[i]),
  };
}

const colIndex = (layer: ms.MapLayer, c: string) => layer.data.columns.indexOf(c);
const textOf = (v: unknown) => (v === null || v === undefined || v === "" ? "" : String(v));
const fmt = (n: number) => n.toLocaleString("ja-JP");
/** 表の値の日時（時刻の表示の時刻、印なし）。 */
export const timeText = (ms_: number) => valueText(ms_);
const numList = (s: string) => [...new Set(s.split(/[,\s、]+/).map(Number).filter((v) => Number.isFinite(v) && v > 0))].sort((a, b) => a - b);

/** 層の列の値（多い順、上限つき）。 */
export function valuesOf(layer: ms.MapLayer, col: string, limit = 200): [string, number][] {
  const i = colIndex(layer, col);
  if (i < 0) return [];
  const count = new Map<string, number>();
  for (const r of layer.data.rows) {
    const v = textOf(r[i]);
    if (v) count.set(v, (count.get(v) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).slice(0, limit);
}

/** 平面の輪 → WKT の POLYGON（経度・緯度）。 */
function ringWkt(r: Ring, o: Origin): string {
  const pts = [...r, r[0]].map(([x, y]) => fromPlane(x, y, o).map((v) => v.toFixed(7)).join(" "));
  return `POLYGON ((${pts.join(", ")}))`;
}

const analysisLayerSpec = (name: string, patch: Partial<LayerSpec>): LayerSpec => ({
  name, draw: "area", place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "", colorMode: "category",
  size: "", weight: "", radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: 0.75, visible: true, ...patch,
});

/** 分析が使う層（点の層・B の層・範囲の層）が読んだ表と機密区分。 */
const usedBy = (p: AnParams): Used => usedAll([p.layer, p.kind === "k" && p.b.startsWith("l:") ? p.b.slice(2) : "", p.area]
  .flatMap((name) => { const l = name ? layerByName(name) : null; return l ? [ms.usedOfLayer(l)] : []; }));

/** 前の分析の答えの層（同じ名前）を外して足す。 */
function putLayer(spec: LayerSpec, columns: string[], rows: unknown[][], text: string, used: Used, onPick?: (row: number) => void): ms.MapLayer {
  const same = ms.layers.value.find((l) => l.analysis && l.spec.name === spec.name);
  if (same) ms.removeLayer(same.id);
  // ほかの分析の答えの層は隠す（層の一覧に残る）
  ms.layers.value = ms.layers.value.map((l) => (l.analysis && l.spec.visible ? { ...l, spec: { ...l.spec, visible: false } } : l));
  const layer = ms.addLayer(spec, { columns, rows, at: -Date.now(), text, used }, { analysis: true, onPick });
  ms.editing.value = null;
  return layer;
}

// ---- 実行 ----------------------------------------------------------------------------------------

/** 分析を実行する。 */
export async function run(): Promise<void> {
  const p = params.value;
  const layer = layerByName(p.layer);
  error.value = "";
  if (!layer) {
    error.value = "分析するレイヤーを選択（位置の列のある結果がレイヤーになる）";
    return;
  }
  if (autoWindow && ms.timeWindow.value === autoWindow && !p.onlyWindow) {
    ms.playing.value = false;
    ms.timeWindow.value = null;
  }
  autoWindow = null;
  // 前の分析の答えの層は隠す（層の一覧に残る）
  if (ms.layers.value.some((l) => l.analysis && l.spec.visible)) ms.layers.value = ms.layers.value.map((l) => (l.analysis && l.spec.visible ? { ...l, spec: { ...l.spec, visible: false } } : l));
  running.value = true;
  progress.value = 0;
  picked.value = null;
  shownPattern.value = null;
  const started = performance.now();
  const used = usedBy(p);
  const onProgress = (f: number) => { progress.value = f; };
  try {
    const value = await compute(p, layer, onProgress);
    result.value = { params: p, value: value.value, note: value.note, seconds: (performance.now() - started) / 1000, used, at: layer.data.at };
  } catch (e) {
    if (e instanceof Cancelled) status("分析を取消");
    else error.value = (e as Error).message;
  } finally {
    running.value = false;
  }
}

export const cancel = () => stopJob();

interface Answer { value: AnValue; note: string }
/** 分析 1 回の条件（seed・nsim は読める数に直したもの）。 */
interface Job { p: AnParams; layer: ms.MapLayer; onProgress: (f: number) => void; seed: number; nsim: number }

/** 文字に番号を付ける（出てきた順）。 */
class Codes {
  readonly names: string[] = [];
  private readonly code = new Map<string, number>();
  /** 番号（most 個を超える新しい文字は undefined）。 */
  of(name: string, most = Infinity): number | undefined {
    const known = this.code.get(name);
    if (known !== undefined || this.names.length >= most) return known;
    this.code.set(name, this.names.length);
    return this.names.push(name) - 1;
  }
}

/** 層の行が「期間のみ」の期間に入るか（期間で絞らなければ、いつも true）。 */
function windowOf(layer: ms.MapLayer, only: boolean): (row: unknown[]) => boolean {
  const win = only ? ms.timeWindow.value : null;
  if (!win) return () => true;
  const at = layer.spec.time ? colIndex(layer, layer.spec.time) : -1;
  return (row) => {
    const t = at >= 0 ? timeOf(row[at]) : null;
    return t !== null && t >= win[0] && t <= win[1];
  };
}

/** 共起（まとまり）: まとまりごとの種類の並びから。 */
async function itemsAnswer({ p, layer, onProgress }: Job): Promise<Answer> {
  const byDay = p.groupCol.startsWith(DAY_PREFIX);
  const gi = colIndex(layer, byDay ? p.groupCol.slice(DAY_PREFIX.length) : p.groupCol), ti = colIndex(layer, p.typeCol);
  if (gi < 0 || ti < 0) throw new Error("まとまりの列と種類の列を選択");
  const groupOf = (v: unknown) => {
    if (!byDay) return textOf(v);
    const t = timeOf(v);
    return t === null ? "" : timeText(t).slice(0, 10);
  };
  const codes = new Codes();
  const baskets = new Map<string, number[]>();
  const inWindow = windowOf(layer, p.onlyWindow);
  for (const r of layer.data.rows) {
    if (!inWindow(r)) continue;
    const g = groupOf(r[gi]), k = textOf(r[ti]);
    if (!g || !k) continue;
    const c = codes.of(k)!;
    const b = baskets.get(g);
    if (b) b.push(c);
    else baskets.set(g, [c]);
  }
  if (!baskets.size) throw new Error("まとまりの列と種類の列の両方に値のある行なし");
  const { names } = codes;
  const items = await runJob<ItemResult>({ op: "items", input: { baskets: [...baskets.values()], names, minSupport: p.minSupport, minConfidence: p.minConfidence, maxSize: p.maxSize } }, onProgress);
  return { value: { kind: "items", items, names }, note: `まとまり ${fmt(items.baskets)}・種類 ${fmt(names.length)}` };
}

/** K 関数の B の点（同じ層の値か、ほかの層。なければ null）。 */
function otherOf(p: AnParams, layer: ms.MapLayer, at: number): { points: Picked; label: string } | null {
  if (p.b.startsWith("v:")) {
    const v = p.b.slice(2);
    if (at < 0) throw new Error("B を値で選択するには、種類の列を選択");
    if (v === p.a) throw new Error("A と B に同じ値を選択中（A どうしなら B を「なし」に）");
    return { points: pointsOf(layer, p.onlyWindow, (r) => textOf(r[at]) === v), label: v };
  }
  if (p.b.startsWith("l:")) {
    const other = layerByName(p.b.slice(2));
    if (!other) throw new Error(`B のレイヤー「${p.b.slice(2)}」が地図になし`);
    return { points: pointsOf(other, p.onlyWindow, () => true), label: other.spec.name };
  }
  return null;
}

/** 点の集まり方（K 関数。A だけか、A と B）。 */
async function kAnswer({ p, layer, onProgress, seed, nsim }: Job): Promise<Answer> {
  const at = colIndex(layer, p.typeCol);
  const B = otherOf(p, layer, at);
  const A = pointsOf(layer, p.onlyWindow, (r) => !p.a || (at >= 0 && textOf(r[at]) === p.a));
  const b = B?.points ?? { rows: [], lon: [], lat: [], t: [] };
  const pl = toPlaneSet({ rows: [...A.rows, ...b.rows], lon: [...A.lon, ...b.lon], lat: [...A.lat, ...b.lat], t: [...A.t, ...b.t] }, p.area);
  const type = Uint8Array.from(pl.keep, (i) => (i < A.rows.length ? 0 : 1));
  const rs = defaultRs(pl.win, 40, p.rmax > 0 ? p.rmax : undefined);
  const k = await runJob<KResult>({ op: "k", win: pl.win.rings, input: { x: pl.x, y: pl.y, type, mode: B ? "cross" : "uni", rs, nsim, seed } }, onProgress);
  const notes = [
    `A ${fmt(k.nA)} 点`, B ? `B ${fmt(k.nB)} 点` : "", `範囲 ${(k.area / 1e6).toLocaleString("ja-JP", { maximumFractionDigits: 1 })} km²`,
    pl.outside ? `範囲の外の ${fmt(pl.outside)} 点を除外` : "",
  ];
  return { value: { kind: "k", k, aLabel: p.a || layer.spec.name, bLabel: B?.label ?? "" }, note: notes.filter(Boolean).join("・") };
}

/** 1 つの層の点（平面）と、「使った点・外した点」の言葉。 */
interface Dots { pl: Plane; used: string }

/** 時刻のある点だけ。 */
function timedOf(all: Picked): Picked {
  const out: Picked = { rows: [], lon: [], lat: [], t: [] };
  all.rows.forEach((r, i) => {
    if (!Number.isFinite(all.t[i])) return;
    out.rows.push(r);
    out.lon.push(all.lon[i]);
    out.lat.push(all.lat[i]);
    out.t.push(all.t[i]);
  });
  return out;
}

function dotsOf({ p, layer }: Job, needTime: boolean): Dots {
  const all = pointsOf(layer, p.onlyWindow);
  const pick = needTime ? timedOf(all) : all;
  const noTime = all.rows.length - pick.rows.length;
  const pl = toPlaneSet(pick, p.area);
  const dropped = [noTime ? `時刻のない ${fmt(noTime)} 点` : "", pl.outside ? `範囲の外の ${fmt(pl.outside)} 点` : ""].filter(Boolean).join("・");
  return { pl, used: `${fmt(pl.x.length)} 点${dropped ? `（${dropped}を除外）` : ""}` };
}

async function knoxAnswer({ p, onProgress, seed, nsim }: Job, { pl, used }: Dots): Promise<Answer> {
  const ds = numList(p.dsList), dt = numList(p.dtList).map((d) => d * DAY);
  if (!ds.length || !dt.length) throw new Error("場所の近さ（m）と時間の近さ（日）を 1 つ以上入力");
  if (ds.length * dt.length > 64) throw new Error("近さの組み合わせは 64 まで");
  const knox = await runJob<KnoxResult>({ op: "knox", input: { x: pl.x, y: pl.y, t: pl.t, ds, dt, nsim, seed } }, onProgress);
  return { value: { kind: "knox", knox }, note: used };
}

async function mantelAnswer({ p, onProgress, seed, nsim }: Job, { pl, used }: Dots): Promise<Answer> {
  const mantel = await runJob<MantelResult>({ op: "mantel", input: { x: pl.x, y: pl.y, t: pl.t, nsim, seed, maxN: Math.max(10, Math.floor(p.maxN)) } }, onProgress);
  return { value: { kind: "mantel", mantel }, note: `${used}${mantel.n < mantel.total ? `。${fmt(mantel.total)} 点から ${fmt(mantel.n)} 点を抽出して計算` : ""}` };
}

/** 点の重み（列の値。数でなければ 0。列を選んでいなければ null）。 */
function weightsOf({ p, layer }: Job, rows: number[]): Float64Array | null {
  const wi = p.weight ? colIndex(layer, p.weight) : -1;
  if (wi < 0) return null;
  return Float64Array.from(rows, (r) => { const v = Number(layer.data.rows[r][wi]); return Number.isFinite(v) ? v : 0; });
}

/** ホットスポット・エマージング（格子と時間の箱）。答えは地図の層にもする。 */
async function hotspotAnswer(job: Job, kind: "hotspot" | "emerging", { pl, used }: Dots): Promise<Answer> {
  const { p, onProgress } = job;
  const w = weightsOf(job, pl.rows);
  const stepMs = p.step * (p.stepUnit === "hour" ? 3600000 : DAY);
  if (!(stepMs > 0)) throw new Error("時間の幅は 0 より大きい値で入力");
  let tmax = -Infinity;
  for (const t of pl.t) tmax = Math.max(tmax, t);
  // 最後の箱が最後の点の日（時間）の終わりで終わるように
  const d = partsOf(tmax);
  const end = p.stepUnit === "day" ? msAt(d.year, d.month, d.day + 1) : msAt(d.year, d.month, d.day, d.hour + 1);
  const cell = p.cellKm * 1000;
  const near = p.nearKm > 0 ? p.nearKm * 1000 : cell * 1.01;
  const out = await runJob<{ cube: Cube; emerging: Emerging | null }>({ op: "hotspot", input: { x: pl.x, y: pl.y, t: pl.t, w, cell, shape: p.shape, step: stepMs, end, near, back: Math.max(0, Math.floor(p.back)) }, emerging: kind === "emerging" }, onProgress);
  const layerId = hotspotLayer(p, out.cube, out.emerging, pl.o, stepMs);
  const short = out.cube.T < 10 && kind === "emerging" ? "。時間の区切りが 10 未満のため、傾向の判定の信頼性は低い" : "";
  return { value: { kind, cube: out.cube, emerging: out.emerging, layerId, stepMs }, note: `${used}・格子 ${fmt(out.cube.L)}・時間 ${fmt(out.cube.T)} 区切り${short}` };
}

/** 共起（場所）: 近くにある種類の組。 */
async function colocAnswer({ p, layer, onProgress, seed, nsim }: Job, { pl, used }: Dots): Promise<Answer> {
  const ti = colIndex(layer, p.typeCol);
  if (ti < 0) throw new Error("種類の列を選択");
  const codes = new Codes();
  const { names } = codes;
  // 255 = 種類なし（254 種類まで）
  const type = Uint8Array.from(pl.rows, (r) => { const v = textOf(layer.data.rows[r][ti]); return (v ? codes.of(v, 254) : undefined) ?? 255; });
  const near = p.dtDays > 0;
  const co = await runJob<CoResult>({ op: "coloc", input: { x: pl.x, y: pl.y, t: near ? pl.t : null, type, names, d: p.dist, dt: near ? p.dtDays * DAY : null, minPI: p.minPI, maxSize: Math.min(4, Math.max(2, Math.floor(p.maxSize))), nsim, seed } }, onProgress);
  const lonlat = Array.from(pl.x, (x, i) => fromPlane(x, pl.y[i], pl.o));
  return { value: { kind: "coloc", co, names, layerName: layer.spec.name, sourceRows: pl.rows, lonlat }, note: `${used}・種類 ${fmt(names.length)}` };
}

/** 時刻が要る分析。 */
const TIMED = new Set<AnParams["kind"]>(["knox", "mantel", "hotspot", "emerging"]);

async function compute(p: AnParams, layer: ms.MapLayer, onProgress: (f: number) => void): Promise<Answer> {
  const needTime = TIMED.has(p.kind) || (p.kind === "coloc" && p.dtDays > 0);
  if (needTime && !layer.spec.time) throw new Error(`「${AN_LABEL[p.kind]}」には時刻が必要。レイヤーの設定で時刻の列を選択`);
  const job: Job = { p, layer, onProgress, seed: Math.max(0, Math.floor(p.seed)) || 1, nsim: Math.max(0, Math.floor(p.nsim)) };
  if (p.kind === "items") return itemsAnswer(job);
  if (p.kind === "k") return kAnswer(job);
  // ここからは 1 つの層の点
  const dots = dotsOf(job, needTime);
  if (p.kind === "knox") return knoxAnswer(job, dots);
  if (p.kind === "mantel") return mantelAnswer(job, dots);
  if (p.kind === "hotspot" || p.kind === "emerging") return hotspotAnswer(job, p.kind, dots);
  return colocAnswer(job, dots);
}

/** ホットスポット（箱ごと）・エマージング（場所ごと）の答えを地図の層にする。 */
function hotspotLayer(p: AnParams, c: Cube, e: Emerging | null, o: Origin, stepMs: number): number {
  const wkts = c.rings.map((r) => ringWkt(r, o));
  const cellId = (l: number) => `格子 ${l + 1}`;
  if (e) {
    const rows = Array.from({ length: c.L }, (_x, l) => [
      cellId(l), patternName(e.pattern[l], e.hot[l]), round(e.trendZ[l], 3), round(e.trendP[l], 4), e.hotSteps[l], e.coldSteps[l],
      HOT_LABEL[c.level[l * c.T + c.T - 1]], wkts[l],
    ]);
    const layer = putLayer(analysisLayerSpec("エマージングホットスポット", { color: "種類", colorMode: "emerging" }),
      ["格子", "種類", "傾向の z", "傾向の p", "ホットの回数", "コールドの回数", "最後の判定", "SHAPE"], rows,
      `エマージングホットスポット（${p.layer}、格子 ${p.cellKm} km・${p.step} ${p.stepUnit === "day" ? "日" : "時間"}ごと・${c.T} 区切り）`, usedBy(p),
      (row) => { picked.value = row; });
    return layer.id;
  }
  const rows: unknown[][] = [];
  for (let l = 0; l < c.L; l++) for (let t = 0; t < c.T; t++) {
    const b = l * c.T + t;
    if (!c.count[b] && !c.level[b]) continue;
    rows.push([cellId(l), timeText(c.starts[t]), c.count[b], round(c.value[b], 3), round(c.z[b], 3), round(c.p[b], 5), c.level[b], HOT_LABEL[c.level[b]], wkts[l]]);
  }
  const layer = putLayer(analysisLayerSpec("時空間ホットスポット", { color: "段", colorMode: "hotspot", time: "時間" }),
    ["格子", "時間", "点の数", "値", "Gi* の z", "p 値", "段", "判定", "SHAPE"], rows,
    `時空間ホットスポット（${p.layer}、格子 ${p.cellKm} km・${p.step} ${p.stepUnit === "day" ? "日" : "時間"}ごと・${c.T} 区切り）`, usedBy(p));
  // はじめは最後の時間の箱を見せる
  ms.playing.value = false;
  ms.timeWindow.value = autoWindow = [c.starts[c.T - 1], c.starts[c.T - 1] + stepMs - 1];
  return layer.id;
}

const round = (v: number, d: number) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);

/** 共起の組の例を地図に出す（点どうしを線で結ぶ）。 */
export function showPattern(k: number): void {
  const r = result.value;
  if (!r || r.value.kind !== "coloc") return;
  const { co, lonlat, sourceRows, names } = r.value;
  const pat = co.patterns[k];
  const label = pat.types.map((t) => names[t]).join(" + ");
  const rows = co.examples[k].map((inst, n) => {
    const [x0, y0] = lonlat[inst[0]];
    const lines = inst.slice(1).map((i) => `(${x0.toFixed(7)} ${y0.toFixed(7)}, ${lonlat[i][0].toFixed(7)} ${lonlat[i][1].toFixed(7)})`);
    return [label, n + 1, inst.map((i) => `${sourceRows[i] + 1}`).join("・"), `MULTILINESTRING (${lines.join(", ")})`];
  });
  putLayer(analysisLayerSpec("共起の例", { opacity: 0.9 }), ["組", "例", "元の行（番号）", "SHAPE"], rows,
    `共起パターン「${label}」の例（${r.value.layerName}、${co.examples[k].length < pat.instances ? `${fmt(pat.instances)} のうち先頭 ${fmt(co.examples[k].length)}` : `${fmt(pat.instances)}`}）`, r.used);
  shownPattern.value = k;
}

/** 分析ノートに残す形（層は名前）。今の結果から作った層 names を分析したときだけ。 */
export function forNote(names: string[]): AnParams | null {
  const r = result.value;
  return r && names.includes(r.params.layer) ? { ...r.params } : null;
}

