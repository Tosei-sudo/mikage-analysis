// 建物の立体の場面: 建物台帳の行・建物の 3D の表の行・開口部から、建物ごとの面（MIKAGE の「建物」の「立体」タブと同じ決め方。
// core/building_3d.py の model_of・shown_faces・_kinds、core/plan/sight_data.py の lift_roof）。
// 屋根の形があれば数値から、なければいちばん詳しい（LOD の大きい）3D の行をそのまま、なければ外形と高さの箱。解体済み・高さの
// ないものは出さない。変更記録（TBL_BUILDING_CHANGE）から、ある変更の前と後の値に戻した建物も作る（変化の前後）。
// 座標は場面の真ん中（選んだ建物の真ん中）のまわりの m、z は建物の足元から。DOM なし（単体テストが読む）。
import { leastOf, mostOf } from "../many";
import type { Polygon } from "./patches";
import {
  type Door, type Face, type FaceKind, type P2, type P3, DIRECTED, frameOf, localOf, newell, onWall, outlineRings, shapeKey, volumeFaces,
} from "./shape";

/** 状態（BUILDING_STATE。MIKAGE の core/buildings.py）と、その色（MIKAGE の建物の地図の色）。 */
const IN_USE = "使用中", BUILDING_UP = "建設中";
export const DEMOLISHED = "解体済み", UNKNOWN = "不明";
export const STATE_COLORS: Record<string, string> = { [IN_USE]: "#2563eb", [BUILDING_UP]: "#f59e0b", [DEMOLISHED]: "#9ca3af", [UNKNOWN]: "#7c3aed" };
/** 1 階の高さ（階数だけのとき）・屋根の勾配（tan 30°）と上がりの上限・高さが分からない建物の高さ（MIKAGE と同じ）。 */
const LEVEL_M = 3;
const ROOF_SLOPE = Math.tan((30 * Math.PI) / 180);
const ROOF_RISE = 6;
const HEIGHT = 10;
const LOWEST = 1, HIGHEST = 1000;
/** 屋根を上げ下げしない差（m）。 */
const LIFT_MIN = 0.05;
/** MIKAGE が数値から作った 3D の行の出典（SOURCE の頭）。 */
const MIKAGE_SOURCE = "MIKAGE";
/** 面の種類を決めるとき、下に重なる面を調べる平らな面の数の上限（多い LOD3 は屋根のまま）。 */
const MOST_COVER = 3000;

/** 建物台帳の行（形は経度・緯度の輪。はじめが外の輪）。 */
export interface LedgerBuilding {
  id: string;
  name: string;
  state: string;
  height: number | null;
  eave: number | null;
  levels: number | null;
  roofShape: string;
  roofDirection: number | null;
  rings: P2[][];
}

/** 建物の 3D の表の行（多角形は場面の m、z は表のまま）。 */
export interface ThreeDRow {
  building: string;
  lod: number;
  base: number | null;
  source: string;
  polygons: Polygon[];
}

/** 開口部の表の行（線は経度・緯度）。 */
export interface OpeningRow {
  building: string;
  kind: string;
  state: string;
  bottom: number;
  top: number;
  line: [P2, P2] | null;
}

/** 建物の面と、その形のもと。 */
export interface Shown {
  id: string;
  name: string;
  state: string;
  faces: Face[];
  lod: number;
  /** 形のもと（MIKAGE の「形のもと」と同じ言い方）。 */
  from: string;
  /** 足元から上の高さ（m。面がなければ null）。 */
  top: number | null;
  /** 外形（場面の m。地面に線で引く）。 */
  outline: P2[];
}

const round1 = (x: number) => Math.round(x * 10) / 10;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 外形の真ん中（経度・緯度。外の輪の頂点の範囲の真ん中）。 */
export function centreOf(rings: P2[][]): P2 | null {
  const outer = rings[0];
  if (!outer?.length) return null;
  const xs = outer.map((p) => p[0]);
  const ys = outer.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}

/** 屋根の形が分からないときの上がり: 外形の短い辺の半分 × tan 30°（6 m まで）。 */
export function defaultRise(outer: P2[]): number {
  const f = frameOf(outer);
  return f ? round1(Math.min(ROOF_RISE, Math.min(f.hu, f.hv) * ROOF_SLOPE)) : 0;
}

const allPoints = (polygons: Polygon[]) => polygons.flatMap((poly) => poly.flat());
const zOf = (p: P3) => p[2];

/** いちばん詳しい（LOD の大きい）面のある 3D の行（同じなら先のもの）。 */
export function shownRow(rows: ThreeDRow[]): ThreeDRow | null {
  let best: ThreeDRow | null = null;
  for (const r of rows) if (r.polygons.length && (best === null || r.lod > best.lod)) best = r;
  return best;
}

/** 3D の行の足元（地面の z）: いちばん低い点から 0.5 m 以内なら BASE、でなければその点。 */
function footOf(row: ThreeDRow): number {
  const low = leastOf(allPoints(row.polygons), zOf);
  return row.base !== null && Math.abs(row.base - low) < 0.5 ? row.base : low;
}

/** 3D の建物の軒と屋根を上げ下げして、足元 low から height の高さに（MIKAGE の lift_roof）。 */
export function liftRoof(polygons: Polygon[], low: number, height: number): Polygon[] {
  const pts = allPoints(polygons);
  if (!pts.length) return polygons;
  const top = mostOf(pts, zOf);
  let delta = height - (top - low);
  if (Math.abs(delta) < LIFT_MIN) return polygons;
  const roofs = polygons.filter((poly) => poly.length && poly[0].length >= 3 && Math.abs(newell(poly[0])[2]) > 0.3 && leastOf(poly[0], zOf) > low + 0.3)
    .flatMap((poly) => poly[0].map((p) => p[2]));
  const eave = roofs.length ? leastOf(roofs, (z) => z) : top;
  const cut = eave - 0.05;
  const floor = Math.max(low, mostOf(pts, (p) => (p[2] < cut && p[2] > low + 0.05 ? p[2] : -Infinity))) + 0.3;
  delta = Math.max(delta, floor - eave);
  if (Math.abs(delta) < LIFT_MIN) return polygons;
  return polygons.map((poly) => poly.map((ring) => ring.map((p): P3 => [p[0], p[1], p[2] >= cut ? p[2] + delta : p[2]])));
}

function inXy(x: number, y: number, ring: readonly (readonly number[])[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if (a[1] > y !== b[1] > y && x < ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function zAt(ring: readonly P3[], x: number, y: number): number {
  const n = newell(ring);
  if (Math.abs(n[2]) < 1e-9) return mostOf(ring, zOf);
  const p = ring[0];
  return p[2] - (n[0] * (x - p[0]) + n[1] * (y - p[1])) / n[2];
}

/**
 * 3D の面の種類（マルチパッチは種類を持たず、輪の向きもまちまち）: 約 70° より急なら壁。緩やかなものは、地面の上（0.3 m 以内）か、
 * おおむね建物のほかの面の下（屋根の下のテラス・軒裏）なら床、ほかは屋根（MIKAGE の _kinds）。
 */
export function kindsOf(polygons: Polygon[]): FaceKind[] {
  const flat = polygons.map((poly) => Math.abs(newell(poly[0])[2]) > 0.3);
  // 重なりは、まず外の輪の平面の範囲（西・南・東・北）で外す（複雑な建物は面の数の 2 乗だけ調べるので）
  const covers = flat.filter(Boolean).length <= MOST_COVER ? polygons.flatMap((poly, j) => {
    if (!flat[j]) return [];
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [x, y] of poly[0]) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    return [{ j, ring: poly[0], x0, y0, x1, y1 }];
  }) : [];
  return polygons.map((poly, i): FaceKind => {
    if (!flat[i]) return "wall";
    const ring = poly[0];
    if (mostOf(ring, zOf) < 0.3) return "floor";
    if (!covers.length) return "roof";
    const xy = ring.map((p): P2 => [p[0], p[1]]);
    const cx = xy.reduce((s, p) => s + p[0], 0) / xy.length;
    const cy = xy.reduce((s, p) => s + p[1], 0) / xy.length;
    const step = Math.max(1, Math.floor(xy.length / 12));
    let probes: P2[] = [[cx, cy], ...xy.filter((_, k) => k % step === 0).map((p): P2 => [(cx + p[0]) / 2, (cy + p[1]) / 2])];
    probes = probes.filter((q) => inXy(q[0], q[1], xy));
    if (!probes.length) probes = [[cx, cy]];
    let under = 0;
    for (const [qx, qy] of probes) {
      const z = zAt(ring, qx, qy);
      if (covers.some((o) => o.j !== i && qx >= o.x0 && qx <= o.x1 && qy >= o.y0 && qy <= o.y1 && inXy(qx, qy, o.ring) && zAt(o.ring, qx, qy) > z + 0.3)) under++;
    }
    return under * 2 > probes.length ? "floor" : "roof";
  });
}

/** 開口部の板（壁の中。場面の m）。 */
function boards(openings: OpeningRow[], toLocal: (lon: number, lat: number) => P2): Face[] {
  const out: Face[] = [];
  for (const o of openings) {
    if (!o.line || o.top - o.bottom < 0.05) continue;
    const a = toLocal(...o.line[0]);
    const b = toLocal(...o.line[1]);
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 0.05) continue;
    out.push({ kind: "opening", rings: [[[a[0], a[1], o.bottom], [b[0], b[1], o.bottom], [b[0], b[1], o.top], [a[0], a[1], o.top]]], what: o.kind, state: o.state });
  }
  return out;
}

/**
 * 建物の面（場面の真ん中 origin のまわりの m、z は足元から）: 屋根の形があれば数値から（開口部は壁の穴と板）、なければいちばん
 * 詳しい 3D の行（数値から作った MIKAGE の行は屋根を台帳の高さに）と開口部の板、なければ外形と高さの箱。
 */
export function shownOf(b: LedgerBuilding, rows: ThreeDRow[], openings: OpeningRow[], origin: P2): Shown {
  const toLocal = localOf(origin);
  const [outer, inners] = outlineRings(b.rings.map((r) => r.map((p) => toLocal(p[0], p[1]))));
  const none = (from: string): Shown => ({ id: b.id, name: b.name, state: b.state, faces: [], lod: 0, from, top: null, outline: outer });
  if (b.state === DEMOLISHED) return none("なし（解体済み）");
  const roof = shapeKey(b.roofShape);
  const row = shownRow(rows);
  if (!roof && row) {
    const foot = footOf(row);
    let polygons = row.polygons.map((poly) => poly.map((ring) => ring.map((p): P3 => [p[0], p[1], p[2] - foot])));
    if (b.height && row.source.startsWith(MIKAGE_SOURCE)) polygons = liftRoof(polygons, 0, b.height);
    const kinds = kindsOf(polygons);
    const faces: Face[] = polygons.map((rings, k) => ({ kind: kinds[k], rings }));
    const top = mostOf(allPoints(polygons), zOf);
    return { ...none(`3D の表（${row.source || "出典なし"}）`), faces: [...faces, ...boards(openings, toLocal)], lod: row.lod, top: Math.round(top * 100) / 100 };
  }
  if (outer.length < 3) return none("なし（外形なし）");
  if (!roof && !b.height) return none(rows.length ? "なし（高さなし。3D の表に行はあるが、形は読み込み不可）" : "なし（高さなし）");
  const shape = roof ?? "flat";
  const rise = shape !== "flat" ? defaultRise(outer) : 0;
  let height = b.height;
  if (height === null) {
    const tops = rows.filter((r) => r.polygons.length).map((r) => {
      const pts = allPoints(r.polygons);
      return mostOf(pts, zOf) - leastOf(pts, zOf);
    });
    height = tops.length ? Math.round(Math.max(...tops) * 100) / 100 : b.levels ? b.levels * LEVEL_M + rise : HEIGHT;
  }
  height = clamp(height, LOWEST, HIGHEST);
  const eave = b.eave !== null ? Math.min(b.eave, height) : shape !== "flat" ? round1(Math.max(0.5, height - rise)) : height;
  const eaveUsed = shape === "flat" ? height : Math.min(eave, height);
  const doors: Door[] = [];
  for (const o of openings) {
    if (!o.line) continue;
    const hit = onWall(outer, toLocal(...o.line[0]), toLocal(...o.line[1]));
    if (hit) doors.push({ id: "", edge: hit[0], t: hit[1], width: hit[2], bottom: Math.max(0, o.bottom), top: o.top, what: o.kind, state: o.state });
  }
  const made = volumeFaces(outer, inners, 0, eaveUsed, height, shape, DIRECTED.includes(shape) ? b.roofDirection : null, doors);
  const from = roof ? "数値から作成（屋根の形と高さ）" : `箱（外形と高さ${rows.length ? "。3D の表に行はあるが、形は読み込み不可" : ""}）`;
  return { ...none(from), faces: made.faces.filter((f) => f.kind !== "floor"), lod: made.lod, top: height };
}

// ---- 変化の前後 --------------------------------------------------------------------------------------

/** 変更記録の行（FIELD_NAME は属性名。SHAPE は外形の変更で rings にその前の外形）。 */
export interface Change {
  field: string;
  old: string;
  now: string;
  at: number | null;
  source: string;
  image: string;
  rings: P2[][];
}

/** 形に効く項目（属性名 → 画面の言葉。MIKAGE の core/buildings.py の LABELS）。 */
export interface LedgerNames {
  state: string;
  height: string;
  eave: string;
  levels: string;
  roofShape: string;
  roofDirection: string;
}
export const LEDGER_DEFAULTS: LedgerNames = { state: "BUILDING_STATE", height: "HEIGHT_M", eave: "EAVE_HEIGHT_M", levels: "LEVELS", roofShape: "ROOF_SHAPE", roofDirection: "ROOF_DIRECTION" };
const LABELS: Record<keyof LedgerNames | "shape" | "added", string> = {
  state: "状態", height: "高さ", eave: "軒の高さ", levels: "階数", roofShape: "屋根の形", roofDirection: "棟の向き", shape: "外形", added: "追加",
};
/** 同じ保存とみなす変更記録の時刻の差（ms）。 */
export const SAME_SAVE_MS = 60_000;

/** 変化の時点（同じ保存の変更をまとめたもの）。 */
export interface Moment {
  at: number;
  /** 同じ保存の最後の変更の時刻。 */
  until: number;
  /** 「高さ 9 → 12」の並び。 */
  what: string[];
  source: string;
  image: string;
}

function roleOfField(field: string, names: LedgerNames): keyof typeof LABELS | null {
  const f = field.toUpperCase();
  if (f === "SHAPE") return "shape";
  if (f === "ADDED") return "added";
  for (const k of Object.keys(names) as (keyof LedgerNames)[]) if (names[k].toUpperCase() === f) return k;
  return null;
}

/** 形に効く変更の時点（古い順）。時刻のない変更は数えない。 */
export function momentsOf(changes: Change[], names: LedgerNames = LEDGER_DEFAULTS): Moment[] {
  const rows = changes.filter((c) => c.at !== null && roleOfField(c.field, names) !== null).sort((a, b) => (a.at as number) - (b.at as number));
  const out: Moment[] = [];
  for (const c of rows) {
    const role = roleOfField(c.field, names) as keyof typeof LABELS;
    const text = role === "shape" ? "外形" : role === "added" ? "追加" : `${LABELS[role]} ${c.old || "なし"} → ${c.now || "なし"}`;
    const last = out[out.length - 1];
    if (last && (c.at as number) - last.until <= SAME_SAVE_MS) {
      last.what.push(text);
      last.until = c.at as number;
      if (!last.source) last.source = c.source;
      if (!last.image) last.image = c.image;
    } else out.push({ at: c.at as number, until: c.at as number, what: [text], source: c.source, image: c.image });
  }
  return out;
}

const numberOf = (text: string): number | null => {
  if (!text.trim()) return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
};

/**
 * 時刻 t の時点の建物（t より後の変更を新しい順に前の値へ戻す）。t より後に追加された建物は null。
 */
export function asOf(b: LedgerBuilding, changes: Change[], t: number, names: LedgerNames = LEDGER_DEFAULTS): LedgerBuilding | null {
  const later = changes.filter((c) => c.at !== null && c.at > t).sort((a, b2) => (b2.at as number) - (a.at as number));
  const out: LedgerBuilding = { ...b, rings: b.rings };
  for (const c of later) {
    const role = roleOfField(c.field, names);
    if (role === "added") return null;
    if (role === "shape") {
      if (c.rings.length) out.rings = c.rings;
    } else if (role === "state") out.state = c.old.trim();
    else if (role === "roofShape") out.roofShape = c.old.trim();
    else if (role === "height") out.height = numberOf(c.old);
    else if (role === "eave") out.eave = numberOf(c.old);
    else if (role === "levels") out.levels = numberOf(c.old);
    else if (role === "roofDirection") out.roofDirection = numberOf(c.old);
  }
  return out;
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const textOf = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

/** 表の行 → 建物台帳の建物（列の名前は大文字・小文字を問わない。形は WKT の SHAPE を parse で。形のない行は落とす）。 */
export function ledgerOf(columns: string[], rows: unknown[][], idColumn: string, parse: (wkt: string) => P2[][] | null,
  names: LedgerNames & { name: string }): LedgerBuilding[] {
  const at = (name: string) => columns.findIndex((c) => c.toUpperCase() === name.toUpperCase());
  const iId = at(idColumn);
  const iName = at(names.name);
  const iShape = at("SHAPE");
  const idx = { state: at(names.state), height: at(names.height), eave: at(names.eave), levels: at(names.levels), roofShape: at(names.roofShape), roofDirection: at(names.roofDirection) };
  const num = (row: unknown[], i: number) => (i >= 0 && isNum(row[i]) ? (row[i] as number) : null);
  const str = (row: unknown[], i: number) => (i >= 0 ? textOf(row[i]) : "");
  const out: LedgerBuilding[] = [];
  const seen = new Set<string>();
  if (iId < 0) return out;
  for (const row of rows) {
    const id = str(row, iId);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const rings = iShape >= 0 && typeof row[iShape] === "string" ? parse(row[iShape] as string) : null;
    if (!rings?.length) continue;
    out.push({
      id, name: str(row, iName), state: str(row, idx.state), height: num(row, idx.height), eave: num(row, idx.eave), levels: num(row, idx.levels),
      roofShape: str(row, idx.roofShape), roofDirection: num(row, idx.roofDirection), rings,
    });
  }
  return out;
}
