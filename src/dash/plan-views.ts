// 撮像計画の表示の部品（撮像の機会・次に撮れる日・入手時間の試算）の、画面に依らないところ: 行・描いた形 → 計画の対象、見え方の
// 決め方（opts）、機会の言い方（MIKAGE の撮像計画の一覧と同じ）、次に撮れる日のまとめ、時間軸の並べ方。DOM なし（単体テストが読む）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { type Opportunity, type PlanTarget } from "../orbit/access";
import { type Delivery, best } from "../orbit/delivery";
import { type SatelliteSpec, platformKey, satelliteLabel } from "../orbit/satellites";
import { type Shape as PlanShape, inPolygon, targetOf } from "../orbit/targets";
import { parseShape } from "../sql/geo";
import { dayText, timeText } from "../core/zone";
import type { Shape as DrawnShape } from "./drawn";

const HOUR = 3600_000;
const DAY = 24 * HOUR;

// ---- 対象 ---------------------------------------------------------------------------------------------

type LonLat = [number, number];

/** WKT → 計画の形（頂点・多角形・中の点）。形でなければ null。 */
export function planShapeOfWkt(wkt: string): PlanShape | null {
  const s = parseShape(wkt);
  if (!s) return null;
  const polygons = s.polys.filter((rings) => rings.length && rings[0].length >= 3).map((rings) => rings.map((r) => r.map((p) => [p[0], p[1]] as LonLat)));
  const vertices: LonLat[] = [...s.points, ...s.lines.flat(), ...polygons.flat(2)].map((p) => [p[0], p[1]]);
  if (!vertices.length) return null;
  return { vertices, polygons, interior: polygons.length === 1 ? interiorOf(polygons[0]) : null };
}

/** 多角形の中の点（外周の重心が中にあればそれ、なければ外周の頂点の間で中に入る点）。 */
export function interiorOf(rings: LonLat[][]): LonLat | null {
  const ring = rings[0];
  // 閉じた輪の終わりの点（はじめと同じ）は数えない
  const closed = ring && ring.length > 3 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1];
  const outer = closed ? ring.slice(0, -1) : ring;
  if (!outer || outer.length < 3) return null;
  let x = 0;
  let y = 0;
  for (const p of outer) {
    x += p[0];
    y += p[1];
  }
  const c: LonLat = [x / outer.length, y / outer.length];
  if (inPolygon(rings, c[0], c[1])) return c;
  for (let i = 0; i < outer.length; i++) {
    for (let j = i + 2; j < outer.length; j++) {
      const m: LonLat = [(outer[i][0] + outer[j][0]) / 2, (outer[i][1] + outer[j][1]) / 2];
      if (inPolygon(rings, m[0], m[1])) return m;
    }
  }
  return null;
}

const LON = /^(LON|LNG|LONGITUDE|経度)$|_(LON|LNG|LONGITUDE)$/i;
const LAT = /^(LAT|LATITUDE|緯度)$|_(LAT|LATITUDE)$/i;
const WKT = /^\s*(POINT|MULTIPOINT|LINESTRING|MULTILINESTRING|POLYGON|MULTIPOLYGON)\s*(Z|M|ZM)?\s*\(/i;
const NAME = /^(NAME|PLACE_NAME|AREA_NAME|名前|地名|TITLE)$|_NAME$/i;

const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "bigint" ? Number(v) : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

/** 行の名前（名前らしい列、なければ ID）。 */
export function rowLabel(row: Record<string, SqlValue>, id: string): string {
  const k = Object.keys(row).find((c) => NAME.test(c) && typeof row[c] === "string" && String(row[c]).trim());
  return k ? `${String(row[k]).trim()}${id && id !== String(row[k]).trim() ? `（${id}）` : ""}` : id;
}

/** 行 → 計画の対象（SHAPE などの WKT の列、なければ経度・緯度の列）。位置がなければ null。 */
export function targetOfRow(row: Record<string, SqlValue>, label: string): PlanTarget | null {
  const cols = Object.keys(row);
  const wktCol = cols.find((c) => /^SHAPE$/i.test(c) && typeof row[c] === "string") ?? cols.find((c) => typeof row[c] === "string" && WKT.test(String(row[c])));
  if (wktCol) {
    const s = planShapeOfWkt(String(row[wktCol]));
    const t = s ? targetOf([s], label) : null;
    if (t) return t;
  }
  const lon = cols.find((c) => LON.test(c));
  const lat = cols.find((c) => LAT.test(c));
  const x = lon ? num(row[lon]) : null;
  const y = lat ? num(row[lat]) : null;
  if (x === null || y === null || Math.abs(x) > 180 || Math.abs(y) > 90) return null;
  return { label, center: [x, y], points: [], cells: null };
}

/** 地図で置いた点・描いた範囲 → 計画の対象。 */
export function targetOfDrawn(shape: DrawnShape | null, label: string): PlanTarget | null {
  if (!shape) return null;
  if (shape.kind === "point" && shape.point) return { label, center: [shape.point[0], shape.point[1]], points: [], cells: null };
  const rings = (shape.rings ?? []).filter((r) => r.length >= 3).map((r) => [...r.map((p) => [p[0], p[1]] as LonLat), [r[0][0], r[0][1]] as LonLat]);
  if (!rings.length) return null;
  // 1 か所ずつの多角形（穴は扱わない: 描いた範囲は外周だけ）
  const shapes: PlanShape[] = rings.map((r) => ({ vertices: r, polygons: [[r]], interior: interiorOf([r]) }));
  return targetOf(shapes, label);
}

/** 「139.7, 35.3」「35.3N 139.7E」のような経度・緯度の文字 → 点（読めなければ null）。 */
export function lonLatOfText(text: string): LonLat | null {
  const t = text.trim();
  if (!t) return null;
  const hemi = /^([0-9.]+)\s*([NS北南])[,\s、]+([0-9.]+)\s*([EW東西])$/i.exec(t);
  if (hemi) {
    const lat = Number(hemi[1]) * (/[S南]/i.test(hemi[2]) ? -1 : 1);
    const lon = Number(hemi[3]) * (/[W西]/i.test(hemi[4]) ? -1 : 1);
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 ? [lon, lat] : null;
  }
  const m = /^(-?[0-9.]+)\s*[,\s、]\s*(-?[0-9.]+)$/.exec(t);
  if (!m) return null;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  // 経度, 緯度（緯度が 90 を超えれば逆に書いたもの）
  if (Math.abs(a) <= 180 && Math.abs(b) <= 90) return [a, b];
  if (Math.abs(b) <= 180 && Math.abs(a) <= 90) return [b, a];
  return null;
}

// ---- 見え方（p.view.opts） -----------------------------------------------------------------------------

/** 期間の選び方（日）。 */
export const PLAN_DAYS = [1, 2, 3, 5, 7, 10, 14];

export interface PlanOpts {
  /** 期間（今から、日）。 */
  days: number;
  /** 衛星の種別で絞る（[] はすべて）。 */
  kinds: string[];
  /** 衛星名・シリーズで絞る（空はすべて。カンマ区切り）。 */
  satellites: string;
  /** オフナディア角の上限（null は衛星の上限）。 */
  maxOffNadir: number | null;
  /** 日照条件: optical 日中のみ撮る衛星は日中だけ、none 考慮なし。 */
  daylight: "optical" | "none";
  /** 太陽高度の下限（度）。 */
  minSun: number;
  /** 雲量の予報を見る（設定ファイルの cloudForecast があれば）。 */
  clouds: boolean;
  /** 撮れるとみなす雲量の上限（%。次に撮れる日の光学）。 */
  cloudMax: number;
  /** 衛星カタログ（satelliteCatalogs の何番目）。 */
  catalog: number;
  /** 地図に重ねる。 */
  map: boolean;
}

export const DEFAULT_PLAN_OPTS: PlanOpts = { days: 3, kinds: [], satellites: "", maxOffNadir: null, daylight: "optical", minSun: 10, clouds: true, cloudMax: 30, catalog: 0, map: true };

/** p.view.opts → 見え方（読めない値は既定）。 */
export function planOptsOf(opts: Record<string, unknown>, defaults: Partial<PlanOpts> = {}): PlanOpts {
  const d = { ...DEFAULT_PLAN_OPTS, ...defaults };
  const n = (v: unknown, lo: number, hi: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : fallback);
  return {
    days: PLAN_DAYS.includes(opts.days as number) ? (opts.days as number) : d.days,
    kinds: Array.isArray(opts.kinds) ? opts.kinds.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 20) : d.kinds,
    satellites: typeof opts.satellites === "string" ? opts.satellites.slice(0, 500) : d.satellites,
    maxOffNadir: opts.maxOffNadir === null || opts.maxOffNadir === undefined ? d.maxOffNadir : n(opts.maxOffNadir, 0, 80, 0) || null,
    daylight: opts.daylight === "none" ? "none" : opts.daylight === "optical" ? "optical" : d.daylight,
    minSun: n(opts.minSun, -18, 90, d.minSun),
    clouds: typeof opts.clouds === "boolean" ? opts.clouds : d.clouds,
    cloudMax: n(opts.cloudMax, 0, 100, d.cloudMax),
    catalog: n(opts.catalog, 0, 50, d.catalog),
    map: typeof opts.map === "boolean" ? opts.map : d.map,
  };
}

/** 見え方 → p.view.opts（既定と同じものは書かない）。 */
export function planOptsValue(o: PlanOpts, defaults: Partial<PlanOpts> = {}): Record<string, unknown> {
  const d = { ...DEFAULT_PLAN_OPTS, ...defaults } as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (JSON.stringify(v) !== JSON.stringify(d[k])) out[k] = v;
  return out;
}

const plainName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** 見え方で衛星を絞る（種別・衛星名とシリーズ・別名）。 */
export function pickSats(sats: SatelliteSpec[], o: Pick<PlanOpts, "kinds" | "satellites">): SatelliteSpec[] {
  const names = o.satellites.split(/[,、\n]/).map((x) => plainName(x)).filter(Boolean);
  return sats.filter((s) => {
    if (o.kinds.length && !o.kinds.includes(s.kindName)) return false;
    if (!names.length) return true;
    const own = [s.name, s.id, s.series, s.mode ?? "", ...(s.aliases ?? [])].map(plainName).filter(Boolean);
    return names.some((n) => own.some((x) => x === n || x.startsWith(n)));
  });
}

// ---- 機会の言い方（MIKAGE の撮像計画の一覧と同じ） ---------------------------------------------------------

const round = (x: number) => Math.floor(x + 0.5);

export const sideText = (op: Opportunity): string => `${op.side === "right" ? "右" : "左"}・${op.ascending ? "北行" : "南行"}`;

export function squintText(op: Opportunity, sat: SatelliteSpec): string {
  if (sat.maxSquint <= 0) return "—";
  const n = round(Math.abs(op.squint));
  return n === 0 ? "0°" : `${op.squint > 0 ? "前" : "後"} ${n}°`;
}

const percent = (x: number) => `${round(x * 100)}%`;

export function coverText(op: Opportunity): string {
  if (op.cells) return op.coverage >= 0.995 ? "全域" : percent(op.coverage);
  if (op.width === 0 && op.frames <= 1) return "1 シーン";
  if (op.strips * op.frames === 1) return `1 シーン（幅 ${round(op.width)} km）`;
  const parts = (op.strips > 1 ? `横 ${op.strips}` : "") + (op.strips > 1 && op.frames > 1 ? " × " : "") + (op.frames > 1 ? `パス方向 ${op.frames}` : "");
  return `${op.strips * op.frames} シーン（${parts}）`;
}

export const cloudText = (op: Opportunity, sat: SatelliteSpec): string => (sat.sar ? "—" : op.cloud === null || op.cloud === undefined ? "—" : `${round(op.cloud)}%`);

/** 今からの時間（「あと 5 時間」「あと 2 日 3 時間」）。 */
export function waitText(ms: number): string {
  if (ms < HOUR) return `あと ${Math.max(0, round(ms / 60000))} 分`;
  if (ms < DAY) return `あと ${round(ms / HOUR)} 時間`;
  const hours = round(ms / HOUR);
  const d = Math.floor(hours / 24);
  const h = hours - d * 24;
  return h ? `あと ${d} 日 ${h} 時間` : `あと ${d} 日`;
}

/** 機会の 1 行（一覧・地図の値）。 */
export interface OpRow {
  index: number;
  time: string;
  satellite: string;
  kind: string;
  target: string;
  offNadir: string;
  incidence: string;
  /** 衛星からの距離（km）。 */
  range: string;
  side: string;
  squint: string;
  sun: string;
  cloud: string;
  cover: string;
}

export function opRow(op: Opportunity, index: number, sats: SatelliteSpec[], targets: PlanTarget[]): OpRow {
  const sat = sats[op.satellite];
  return {
    index, time: timeText(op.time), satellite: satelliteLabel(sat), kind: sat.kindName, target: targets[op.target]?.label ?? "",
    offNadir: `${round(op.offNadir)}°`, incidence: `${round(op.incidence)}°`, range: `${Math.round(op.range)} km`, side: sideText(op), squint: squintText(op, sat),
    sun: `${round(op.sunElevation)}°`, cloud: cloudText(op, sat), cover: coverText(op),
  };
}

// ---- 次に撮れる日 ----------------------------------------------------------------------------------------

/** 待ちの段（地図の色と凡例）。 */
export const WAIT_CLASSES = ["24 時間以内", "3 日以内", "それより先", "期間内なし"] as const;
export type WaitClass = (typeof WAIT_CLASSES)[number];
export const WAIT_COLORS: Record<WaitClass, string> = { "24 時間以内": "#16a34a", "3 日以内": "#ca8a04", "それより先": "#ea580c", "期間内なし": "#dc2626" };

export function waitClassOf(wait: number | null): WaitClass {
  if (wait === null) return "期間内なし";
  if (wait <= DAY) return "24 時間以内";
  if (wait <= 3 * DAY) return "3 日以内";
  return "それより先";
}

export interface NextShot {
  /** 撮る時刻（ms）と衛星の名前。なければ null。 */
  time: number;
  satellite: string;
  /** 機会の番号（結果の並び）。 */
  index: number;
  cloud: number | null;
  /** 登録までの見込み（いちばん早い地上局。地上局の表がない・受信できないときは null）。 */
  delivery: Delivery | null;
}

export interface AreaNext {
  target: number;
  optical: NextShot | null;
  sar: NextShot | null;
  /** 光学で雲が多くて見送った機会の数（次の光学の回まで。なければ期間内）。 */
  cloudy: number;
  /** 期間内の機会の数（光学・SAR）。 */
  count: { optical: number; sar: number };
}

/**
 * 対象ごとの次の光学・SAR の機会（now より後）。光学は雲量が cloudMax を超える回を飛ばす（雲量の分からない回は撮れるとみなす）。
 * 雲に止められない種別（SAR）とそれ以外（光学・IR …）に分ける。
 */
export function nextShots(ops: Opportunity[], sats: SatelliteSpec[], targets: number, now: number, cloudMax: number): AreaNext[] {
  const out: AreaNext[] = Array.from({ length: targets }, (_, i) => ({ target: i, optical: null, sar: null, cloudy: 0, count: { optical: 0, sar: 0 } }));
  const order = ops.map((op, i) => [op, i] as const).filter(([op]) => op.time >= now).sort((a, b) => a[0].time - b[0].time);
  for (const [op, i] of order) {
    const a = out[op.target];
    if (!a) continue;
    const sat = sats[op.satellite];
    const shot: NextShot = { time: op.time, satellite: satelliteLabel(sat), index: i, cloud: op.cloud ?? null, delivery: best(op.deliveries) };
    if (sat.sar) {
      a.count.sar++;
      if (!a.sar) a.sar = shot;
    } else {
      a.count.optical++;
      if (a.optical) continue;
      if (op.cloud !== null && op.cloud !== undefined && op.cloud > cloudMax) a.cloudy++;
      else a.optical = shot;
    }
  }
  return out;
}

/** 選んだ種別（光学・SAR・早いほう）の待ち時間（ms。なければ null）。 */
export function waitOf(a: AreaNext, by: "any" | "optical" | "sar", now: number): number | null {
  const ts = [by !== "sar" ? a.optical?.time : undefined, by !== "optical" ? a.sar?.time : undefined].filter((x): x is number => typeof x === "number");
  return ts.length ? Math.min(...ts) - now : null;
}

// ---- 時間軸（衛星 × 時刻の帯。MIKAGE の撮像計画の時間軸と同じ並べ方） ---------------------------------------------

export interface TimelineLane {
  key: string;
  label: string;
  /** 帯（早い順）。1 本は同じパスの回の番号（同じ対象・同じ時刻のモード違い。はじめが代表）。 */
  bars: number[][];
}

/** 同じパスとみなす時刻の差（ms）。 */
const SAME_PASS = 60_000;

/** 機会のある衛星（モードはまとめて 1 行）を名前の順に。 */
export function timelineLanes(ops: Opportunity[], sats: SatelliteSpec[]): TimelineLane[] {
  const lanes = new Map<string, { key: string; label: string; ops: number[] }>();
  ops.forEach((op, i) => {
    const sat = sats[op.satellite];
    const key = platformKey(sat);
    if (!lanes.has(key)) lanes.set(key, { key, label: sat.name, ops: [] });
    lanes.get(key)!.ops.push(i);
  });
  const out: TimelineLane[] = [];
  for (const l of lanes.values()) {
    l.ops.sort((a, b) => ops[a].time - ops[b].time || a - b);
    const bars: number[][] = [];
    for (const k of l.ops) {
      let same: number[] | undefined;
      for (let j = bars.length - 1; j >= 0 && ops[k].time - ops[bars[j][0]].time < SAME_PASS; j--) {
        if (ops[bars[j][0]].target === ops[k].target) {
          same = bars[j];
          break;
        }
      }
      if (same) same.push(k);
      else bars.push([k]);
    }
    out.push({ key: l.key, label: l.label, bars });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, "ja", { numeric: true }));
}

/** 時間軸の日の区切り（選んだ時刻の 0 時。x は 0〜1）。 */
export function dayTicks(start: number, end: number, offset: number): { x: number; label: string }[] {
  const out: { x: number; label: string }[] = [];
  let t = Math.floor((start + offset) / DAY) * DAY - offset;
  if (t < start) t += DAY;
  for (; t <= end; t += DAY) out.push({ x: (t - start) / (end - start), label: dayText(t).slice(5).replace("-", "/") });
  return out;
}
