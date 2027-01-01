// 表示の部品「AI 結果」（A16）: 外部 AI の結果（TBL_AI_RESULT。検出の枠）を、画像ごとの検出の数・確信度の分布と、
// 観測記録（正解）との照合（正検出・誤検出・見落とし）・適合率・再現率・F1・AP、モデルごとの推移で見せる。
// 照合は MIKAGE の「AI 検出の精度評価」（core/ai/accuracy.py・qgis_io/accuracy_io.py）と同じ決め方:
// - 正解は観測記録のうち、生きている・在・不可でない・数量 1 の記録。幅と向きと長さがあれば外形、なければ点
// - 「点検で自動継続」の記録（人が 1 件ずつ見ていない、AI の答えのまま）は正解にせず、その場所の検出も正誤に数えない
// - 同じ画像（画像 ID）の検出と正解のうち、面どうしは IoU がしきい値以上、点と面は点が面の中、点どうしは近いもの
// - 確信度の高い検出から、まだ取られていない正解のうち重なりのいちばんよいものと 1 対 1（COCO と同じ）。クラス整合では
//   クラスが同じか、片方がもう片方の上（AI「船舶」と記録「船舶 > 貨物船」）のときだけ
// - PR カーブは検出の確信度ごとの段、AP は精度の包絡の下の面積（すべての点）
// 面積は画像ごとの真ん中で平らに見た m（数百 m の範囲なので、正距方位と変わらない）。DOM なし（単体テストが読む）。
import polygonClipping from "polygon-clipping";
import { parseShape } from "../sql/geo";
import { presentOf } from "./obs";
import { timeOf } from "../map/time";
import { dayText, msAt, partsOf } from "../core/zone";

export const TP = "正検出";
export const FP = "誤検出";
export const FN = "見落とし";
export type Judgement = typeof TP | typeof FP | typeof FN;
/** 重なったのに 1 対 1 にならなかった理由。 */
export const DUPLICATE = "重複";
export const OTHER_CLASS = "クラス違い";
export const NO_CLASS = "（クラスなし）";

type Pt = [number, number];

/** AI の結果の列（データの列の名前。"" はなし）。 */
export interface AiCols {
  id: string;
  image: string;
  cls: string;
  /** 種別（AI の結果に入っていれば、クラスより先にこれで比べる。MIKAGE の kind_for）。 */
  kind: string;
  score: string;
  model: string;
  /** 実行の ID（ジョブ ID。設定ファイルの fields.jobId の列か、編集で選んだ列。あれば同じモデルの前の実行は数えない）。 */
  job: string;
  time: string;
  shape: string;
}
export type AiRole = keyof AiCols;
/** 列の名前の見当（MIKAGE の TBL_AI_RESULT の属性名・別名）。 */
export const AI_NAMES: Record<AiRole, string[]> = {
  id: ["RESULT_ID", "結果ID"],
  image: ["IMAGE_ID", "画像ID"],
  cls: ["CLASS", "クラス"],
  kind: ["KIND", "種別"],
  score: ["SCORE", "確信度", "AI_SCORE"],
  model: ["MODEL", "モデル", "AI_MODEL"],
  job: [],
  time: ["DETECTED_AT", "検出日時", "AI_DETECTED_AT"],
  shape: ["SHAPE", "形状"],
};
export const AI_ROLES = Object.keys(AI_NAMES) as AiRole[];
export const AI_ROLE_LABEL: Record<AiRole, string> = { id: "結果 ID", image: "画像 ID", cls: "クラス", kind: "種別", score: "確信度", model: "モデル", job: "ジョブ ID", time: "検出日時", shape: "形状（枠）" };

/** 正解（観測記録）の列。 */
export interface TruthCols {
  image: string;
  kind: string;
  present: string;
  unseen: string;
  deleted: string;
  quantity: string;
  /** 継続の判定（AI_CONTINUATION）。 */
  continuation: string;
  length: string;
  width: string;
  heading: string;
  shape: string;
  lon: string;
  lat: string;
}
type TruthRole = keyof TruthCols;
const TRUTH_NAMES: Record<TruthRole, string[]> = {
  image: ["IMAGE_ID", "画像ID"],
  kind: ["KIND", "種別", "分類"],
  present: ["PRESENT", "在不在"],
  unseen: ["UNSEEN_REASON", "不可の理由"],
  deleted: ["DELETED_AT", "削除日時"],
  quantity: ["QUANTITY", "数量"],
  continuation: ["AI_CONTINUATION", "継続の判定"],
  length: ["LENGTH_M", "長さ"],
  width: ["WIDTH_M", "幅"],
  heading: ["HEADING", "向き"],
  shape: ["SHAPE", "形状"],
  lon: ["LON", "LONGITUDE", "経度"],
  lat: ["LAT", "LATITUDE", "緯度"],
};

function guess<R extends string>(names: Record<R, string[]>, columns: string[], given: Partial<Record<R, string>> = {}): Record<R, string> {
  const upper = new Map(columns.map((c) => [c.toUpperCase(), c]));
  const out = {} as Record<R, string>;
  for (const role of Object.keys(names) as R[]) {
    const g = given[role];
    out[role] = g !== undefined && (g === "" || columns.includes(g)) ? g : names[role].map((n) => upper.get(n.toUpperCase())).find(Boolean) ?? "";
  }
  return out;
}
/** データの列から AI の結果の列の見当（given は決めた列）。 */
export const aiColumns = (columns: string[], given: Partial<AiCols> = {}): AiCols => guess(AI_NAMES, columns, given);
export const truthColumns = (columns: string[], given: Partial<TruthCols> = {}): TruthCols => guess(TRUTH_NAMES, columns, given);
/** AI の結果として読めるか（画像 ID と確信度かクラスの列がある）。 */
export const isAiData = (columns: string[]) => {
  const c = aiColumns(columns);
  return Boolean(c.image && (c.score || c.cls));
};

/**
 * AI のクラス → 観測記録の種別（設定ファイルの aiResultSources・aiModels の kinds。同じ名前、なければ大文字・小文字を問わず。
 * なければクラスのまま。MIKAGE の kind_for・detected_kind と同じ）。
 */
export function kindOfClass(cls: string, kinds: Record<string, string>): string {
  const name = cls.trim();
  if (!name) return "";
  if (name in kinds) return kinds[name];
  const lower = name.toLowerCase();
  return Object.entries(kinds).find(([k]) => k.toLowerCase() === lower)?.[1] ?? name;
}

// ---- 読む -------------------------------------------------------------------------------------------

/** 検出か正解の 1 件（データの行 row）。 */
export interface Item {
  row: number;
  image: string;
  cls: string;
  score: number | null;
  model: string;
  t: number | null;
  /** 面（経度・緯度の輪。外周と穴）か、点。 */
  poly: Pt[][] | null;
  point: Pt | null;
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown): number | null => {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** 形の列の値 → いちばん大きい面か点（読めなければ両方 null）。 */
function placeOf(v: unknown): { poly: Pt[][] | null; point: Pt | null } {
  const s = typeof v === "string" ? parseShape(v) : null;
  if (!s) return { poly: null, point: null };
  if (s.polys.length) {
    const big = s.polys.reduce((a, b) => (Math.abs(ringArea(b[0] ?? [])) > Math.abs(ringArea(a[0] ?? [])) ? b : a));
    if (big[0]?.length >= 3) return { poly: big, point: null };
  }
  if (s.points.length) return { poly: null, point: s.points[0] };
  return { poly: null, point: [(s.box[0] + s.box[2]) / 2, (s.box[1] + s.box[3]) / 2] };
}

/**
 * 同じ画像・同じモデルの、最新でない実行の行（MIKAGE の core/ai_results.py の latest_where と同じ: 最新は検出日時の最も新しい実行、
 * 検出日時がないか同じなら後の行の実行。ジョブ ID が空の行は残す）。ジョブ ID・モデル・画像 ID の列がなければなし。
 */
export function earlierRuns(columns: string[], rows: unknown[][], cols: AiCols): Set<number> {
  const at = (c: string) => (c ? columns.indexOf(c) : -1);
  const [ii, mi, ji, ti] = [cols.image, cols.model, cols.job, cols.time].map(at);
  const out = new Set<number>();
  if (ii < 0 || mi < 0 || ji < 0) return out;
  const keyOf = (r: unknown[]) => JSON.stringify([text(r[ii]), text(r[mi])]);
  const latest = new Map<string, { job: string; t: number }>();
  rows.forEach((r) => {
    const job = text(r[ji]);
    if (!job) return;
    const t = (ti >= 0 ? timeOf(r[ti]) : null) ?? -Infinity;
    const key = keyOf(r);
    const old = latest.get(key);
    if (!old || t >= old.t) latest.set(key, { job, t });
  });
  rows.forEach((r, row) => {
    const job = text(r[ji]);
    if (job && latest.get(keyOf(r))!.job !== job) out.add(row);
  });
  return out;
}

/** データの行 → 検出（画像 ID のない行・確信度が下限より低い行・except の行（前の実行）は除く）。 */
export function detectionsOf(columns: string[], rows: unknown[][], cols: AiCols, minScore = 0, kinds: Record<string, string> = {}, except: ReadonlySet<number> = new Set()): Item[] {
  const at = (c: string) => (c ? columns.indexOf(c) : -1);
  const [ii, ci, si, mi, ti, gi, ki] = [cols.image, cols.cls, cols.score, cols.model, cols.time, cols.shape, cols.kind].map(at);
  const out: Item[] = [];
  rows.forEach((r, row) => {
    const image = ii >= 0 ? text(r[ii]) : "";
    if (!image || except.has(row)) return;
    const score = si >= 0 ? num(r[si]) : null;
    if (minScore > 0 && score !== null && score < minScore) return;
    const kind = ki >= 0 ? text(r[ki]) : "";
    out.push({ row, image, cls: kind || kindOfClass(ci >= 0 ? text(r[ci]) : "", kinds), score, model: mi >= 0 ? text(r[mi]) : "", t: ti >= 0 ? timeOf(r[ti]) : null, ...(gi >= 0 ? placeOf(r[gi]) : { poly: null, point: null }) });
  });
  return out;
}

/** MIKAGE の「点検して完了」の一覧でまとめて継続にした記録の、継続の判定（ai_origin.py の CONTINUED_AT_CHECK）。 */
export const CONTINUED_AT_CHECK = "点検で自動継続";

/** 正解から外した記録の数（理由ごと）。 */
export interface Skipped {
  削除: number;
  不可: number;
  消失・不在: number;
  複数: number;
  位置なし: number;
  点検で自動継続: number;
}

/**
 * データの行 → 正解（images の画像の記録だけ。MIKAGE の record_shapes と同じく、削除・不可・いない・数量 2 以上は除く）。
 * 幅・向き・長さがあれば外形の面、なければ点。unlooked は点検で自動継続の記録（正解にしない。judgeable で、その場所の検出を外す）。
 */
export function truthsOf(columns: string[], rows: unknown[][], cols: TruthCols, images: Set<string>): { items: Item[]; unlooked: Item[]; skipped: Skipped } {
  const at = (c: string) => (c ? columns.indexOf(c) : -1);
  const [ii, ki, pi, ui, di, qi, ci, li, wi, hi, gi, xi, yi] = [cols.image, cols.kind, cols.present, cols.unseen, cols.deleted, cols.quantity, cols.continuation, cols.length, cols.width, cols.heading, cols.shape, cols.lon, cols.lat].map(at);
  const skipped: Skipped = { 削除: 0, 不可: 0, 消失・不在: 0, 複数: 0, 位置なし: 0, 点検で自動継続: 0 };
  const items: Item[] = [];
  const unlooked: Item[] = [];
  rows.forEach((r, row) => {
    const image = ii >= 0 ? text(r[ii]) : "";
    if (!image || !images.has(image)) return;
    if (di >= 0 && text(r[di])) return void skipped.削除++;
    if (ui >= 0 && text(r[ui])) return void skipped.不可++;
    if (pi >= 0 && presentOf(r[pi]) !== true) return void skipped.消失・不在++;
    if (qi >= 0 && (num(r[qi]) ?? 1) >= 2) return void skipped.複数++;
    let point: Pt | null = null;
    if (gi >= 0) {
      const p = placeOf(r[gi]);
      point = p.point ?? (p.poly ? centroid(p.poly[0]) : null);
    }
    if (!point && xi >= 0 && yi >= 0) {
      const [x, y] = [num(r[xi]), num(r[yi])];
      if (x !== null && y !== null) point = [x, y];
    }
    if (!point) return void skipped.位置なし++;
    const ring = outline(point, li >= 0 ? num(r[li]) : null, wi >= 0 ? num(r[wi]) : null, hi >= 0 ? num(r[hi]) : null);
    const nobody = ci >= 0 && text(r[ci]) === CONTINUED_AT_CHECK;
    if (nobody) skipped.点検で自動継続++;
    (nobody ? unlooked : items).push({ row, image, cls: ki >= 0 ? text(r[ki]) : "", score: null, model: "", t: null, poly: ring ? [ring] : null, point: ring ? null : point });
  });
  return { items, unlooked, skipped };
}

// ---- 位置（経度・緯度 → その場の m） ------------------------------------------------------------------

const R = 6_371_008.8;
const rad = Math.PI / 180;
/** 経度・緯度 → 中心 c からの m（平らに見る）。 */
const toLocal = (c: Pt) => (p: Pt): Pt => [(p[0] - c[0]) * rad * R * Math.cos(c[1] * rad), (p[1] - c[1]) * rad * R];

/** 外形の四隅（後端の左・前端の左・前端の右・後端の右。obs.ts の outlineOf と同じ）。 */
function outline(p: Pt, length: number | null, width: number | null, heading: number | null): Pt[] | null {
  if (length === null || width === null || heading === null || !(length > 0) || !(width > 0)) return null;
  const off = (q: Pt, d: number, deg: number): Pt => {
    const a = deg * rad;
    return [q[0] + (d * Math.sin(a)) / (R * Math.cos(q[1] * rad)) / rad, q[1] + (d * Math.cos(a)) / R / rad];
  };
  const out: Pt[] = [];
  for (const [along, side] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const end = off(p, length / 2, along > 0 ? heading : heading + 180);
    out.push(off(end, width / 2, heading + 90 * side));
  }
  return out;
}

function ringArea(r: Pt[]): number {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] + r[i][0]) * (r[j][1] - r[i][1]);
  return a / 2;
}
const polyArea = (poly: Pt[][]) => Math.abs(ringArea(poly[0] ?? [])) - poly.slice(1).reduce((s, h) => s + Math.abs(ringArea(h)), 0);
function centroid(r: Pt[]): Pt {
  const xs = r.map((p) => p[0]);
  const ys = r.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
}
function inRing(p: Pt, r: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const [xi, yi] = r[i];
    const [xj, yj] = r[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
const inPoly = (p: Pt, poly: Pt[][]) => poly.length > 0 && inRing(p, poly[0]) && !poly.slice(1).some((h) => inRing(p, h));
const closed = (r: Pt[]): Pt[] => (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1]) ? [...r, r[0]] : r);

/** 2 つの面の IoU（重ならなければ 0）。 */
export function iouOf(a: Pt[][], b: Pt[][]): number {
  const aa = polyArea(a);
  const ab = polyArea(b);
  if (!(aa > 0) || !(ab > 0)) return 0;
  let inter = 0;
  try {
    for (const p of polygonClipping.intersection(a.map(closed), b.map(closed))) inter += polyArea(p as Pt[][]);
  } catch {
    return 0;
  }
  const union = aa + ab - inter;
  return union > 0 ? inter / union : 0;
}

// ---- 重なり・照合（MIKAGE の accuracy.py の移し） ------------------------------------------------------

/** 1 対 1 にできる検出と正解の組。 */
export interface Overlap {
  det: number;
  truth: number;
  /** IoU（片方が点のときは null）。 */
  iou: number | null;
  /** 位置の間の m（IoU のない組を選ぶとき）。 */
  distance: number;
}
/** よい組を先に: IoU の大きい順、点の組は近い順。 */
const rank = (a: Overlap, b: Overlap) =>
  (a.iou === null ? 1 : 0) - (b.iou === null ? 1 : 0) || (b.iou ?? 0) - (a.iou ?? 0) || a.distance - b.distance;

/** 同じ画像の検出と正解のうち、重なる組（面どうしは IoU が iouMin 以上、点と面は点が中、点どうしは nearM m 以内）。 */
export function pairsOf(dets: Item[], truths: Item[], iouMin = 0.5, nearM = 10): Overlap[] {
  const groups = new Map<string, [number[], number[]]>();
  dets.forEach((d, i) => {
    const g = groups.get(d.image) ?? [[], []];
    g[0].push(i);
    groups.set(d.image, g);
  });
  truths.forEach((t, j) => groups.get(t.image)?.[1].push(j));
  const out: Overlap[] = [];
  for (const [di, tj] of groups.values()) {
    if (!di.length || !tj.length) continue;
    const all = [...di.map((i) => dets[i]), ...tj.map((j) => truths[j])].flatMap((x) => (x.poly ? x.poly[0] : x.point ? [x.point] : []));
    if (!all.length) continue;
    const c: Pt = [(Math.min(...all.map((p) => p[0])) + Math.max(...all.map((p) => p[0]))) / 2, (Math.min(...all.map((p) => p[1])) + Math.max(...all.map((p) => p[1]))) / 2];
    const local = toLocal(c);
    const shape = (x: Item) => ({ poly: x.poly ? x.poly.map((r) => r.map(local)) : null, point: x.point ? local(x.point) : null });
    const ts = tj.map((j) => ({ j, ...shape(truths[j]) }));
    const boxOf = (s: { poly: Pt[][] | null; point: Pt | null }): [number, number, number, number] | null => {
      const ps = s.poly ? s.poly[0] : s.point ? [s.point] : [];
      if (!ps.length) return null;
      return [Math.min(...ps.map((p) => p[0])), Math.min(...ps.map((p) => p[1])), Math.max(...ps.map((p) => p[0])), Math.max(...ps.map((p) => p[1]))];
    };
    const tBoxes = ts.map(boxOf);
    for (const i of di) {
      const d = shape(dets[i]);
      const box = boxOf(d);
      if (!box) continue;
      const dCentre = d.point ?? centroid(d.poly![0]);
      ts.forEach((t, k) => {
        const tb = tBoxes[k];
        if (!tb || tb[0] > box[2] + nearM || tb[2] < box[0] - nearM || tb[1] > box[3] + nearM || tb[3] < box[1] - nearM) return;
        const tCentre = t.point ?? centroid(t.poly![0]);
        const distance = Math.hypot(dCentre[0] - tCentre[0], dCentre[1] - tCentre[1]);
        if (d.point && t.point) {
          if (distance <= nearM) out.push({ det: i, truth: t.j, iou: null, distance });
        } else if (d.point || t.point) {
          const [poly, pt] = d.point ? [t.poly!, d.point] : [d.poly!, t.point!];
          if (inPoly(pt, poly)) out.push({ det: i, truth: t.j, iou: null, distance });
        } else {
          const iou = iouOf(d.poly!, t.poly!);
          if (iou > 0 && iou >= iouMin) out.push({ det: i, truth: t.j, iou, distance });
        }
      });
    }
  }
  return out;
}

/**
 * 正誤を決められる検出（kept）と、対象外の検出（left）。点検で自動継続の記録だけがある場所の検出は、AI の答えを AI の
 * 正解にすることになるので、正検出にも誤検出にもしない（MIKAGE の精度評価と同じ。ほかの正解と重なる検出は残す）。
 */
export function judgeable(dets: Item[], truths: Item[], unlooked: Item[], iouMin = 0.5, nearM = 10): { kept: Item[]; left: Item[] } {
  if (!unlooked.length) return { kept: dets, left: [] };
  const there = new Set(pairsOf(dets, unlooked, iouMin, nearM).map((p) => p.det));
  if (there.size) for (const p of pairsOf(dets, truths, iouMin, nearM)) there.delete(p.det);
  return there.size ? { kept: dets.filter((_, i) => !there.has(i)), left: dets.filter((_, i) => there.has(i)) } : { kept: dets, left: [] };
}

const pathOf = (cls: string) => String(cls ?? "").split(/\s*[>›＞]\s*/).map((s) => s.trim()).filter(Boolean);
/** クラスが合うか（同じか、片方がもう片方の上。大文字・小文字は区別しない。クラスなしはどれとも合わない）。 */
export function classesAgree(a: string, b: string): boolean {
  const pa = pathOf(a).map((s) => s.toLowerCase());
  const pb = pathOf(b).map((s) => s.toLowerCase());
  if (!pa.length || !pb.length) return false;
  const n = Math.min(pa.length, pb.length);
  return pa.slice(0, n).every((s, i) => s === pb[i]);
}
/** 表に書くクラス（道を > でつなぐ）。 */
export const labelOf = (cls: string) => pathOf(cls).join(" > ") || NO_CLASS;

/** 1 件の判定。 */
export interface Judged {
  judgement: Judgement;
  why: "" | typeof DUPLICATE | typeof OTHER_CLASS;
  /** 組んだ（理由があれば重なった）相手の番号。 */
  other: number | null;
  iou: number | null;
}

/** 数（クラスごと・全体）。 */
export interface Counts {
  truths: number;
  detections: number;
  tp: number;
  found: number;
  ious: number[];
  ap: number | null;
}
const newCounts = (): Counts => ({ truths: 0, detections: 0, tp: 0, found: 0, ious: [], ap: null });
export const ratio = (a: number, b: number): number | null => (b ? a / b : null);
export const precisionOf = (c: Counts) => ratio(c.tp, c.detections);
export const recallOf = (c: Counts) => ratio(c.found, c.truths);
export function f1Of(p: number | null, r: number | null): number | null {
  if (p === null || r === null) return null;
  return p + r === 0 ? 0 : (2 * p * r) / (p + r);
}
export const meanIou = (c: Counts) => (c.ious.length ? c.ious.reduce((a, b) => a + b, 0) / c.ious.length : null);

/** PR カーブの 1 段（確信度 score 以上の検出）。 */
export interface PrPoint {
  score: number;
  detections: number;
  tp: number;
  found: number;
  truths: number;
}
export const prPrecision = (p: PrPoint) => ratio(p.tp, p.detections);
export const prRecall = (p: PrPoint) => ratio(p.found, p.truths);

export interface Evaluation {
  detections: Judged[];
  truths: Judged[];
  total: Counts;
  /** クラスごと（正解の多い順）。組んだ検出は正解のクラスで数える。 */
  byClass: [string, Counts][];
  /** 全体の PR カーブ（確信度の高い順。確信度がなければ空）。 */
  curve: PrPoint[];
  curves: Record<string, PrPoint[]>;
  /** 確信度のない検出の数（カーブに入れない）。 */
  unscored: number;
}

/** 検出と正解を 1 対 1 に（確信度の高い検出から、まだ取られていない正解のうち重なりのよいもの）。 */
export function match(dets: Item[], truths: Item[], pairs: Overlap[], sameClass = true): Evaluation {
  const byDet = new Map<number, Overlap[]>();
  const byTruth = new Map<number, Overlap[]>();
  for (const p of pairs) {
    byDet.set(p.det, [...(byDet.get(p.det) ?? []), p]);
    byTruth.set(p.truth, [...(byTruth.get(p.truth) ?? []), p]);
  }
  for (const list of [...byDet.values(), ...byTruth.values()]) list.sort(rank);
  const order = dets.map((_, i) => i).sort((a, b) => (dets[a].score === null ? 1 : 0) - (dets[b].score === null ? 1 : 0) || (dets[b].score ?? 0) - (dets[a].score ?? 0) || a - b);
  const fits = (p: Overlap) => !sameClass || classesAgree(dets[p.det].cls, truths[p.truth].cls);
  const taken = new Map<number, Overlap>();
  const chosen = new Map<number, Overlap>();
  for (const i of order) {
    for (const p of byDet.get(i) ?? []) {
      if (!taken.has(p.truth) && fits(p)) {
        taken.set(p.truth, p);
        chosen.set(i, p);
        break;
      }
    }
  }
  const judgedDets: Judged[] = dets.map((_, i) => {
    const p = chosen.get(i);
    if (p) return { judgement: TP, why: "", other: p.truth, iou: p.iou };
    const near = byDet.get(i) ?? [];
    const twin = near.find(fits);
    if (twin) return { judgement: FP, why: DUPLICATE, other: twin.truth, iou: twin.iou };
    if (near.length) return { judgement: FP, why: OTHER_CLASS, other: near[0].truth, iou: near[0].iou };
    return { judgement: FP, why: "", other: null, iou: null };
  });
  const judgedTruths: Judged[] = truths.map((_, j) => {
    const p = taken.get(j);
    if (p) return { judgement: TP, why: "", other: p.det, iou: p.iou };
    const near = byTruth.get(j) ?? [];
    return near.length ? { judgement: FN, why: OTHER_CLASS, other: near[0].det, iou: near[0].iou } : { judgement: FN, why: "", other: null, iou: null };
  });
  const total: Counts = { ...newCounts(), truths: truths.length, detections: dets.length, tp: chosen.size, found: taken.size, ious: [...chosen.values()].flatMap((p) => (p.iou === null ? [] : [p.iou])) };
  const detLabel = (i: number) => labelOf(chosen.has(i) ? truths[chosen.get(i)!.truth].cls : dets[i].cls);
  const classes = new Map<string, Counts>();
  const counts = (k: string) => {
    let c = classes.get(k);
    if (!c) classes.set(k, (c = newCounts()));
    return c;
  };
  truths.forEach((t, j) => {
    const c = counts(labelOf(t.cls));
    c.truths++;
    const p = taken.get(j);
    if (p) {
      c.found++;
      if (p.iou !== null) c.ious.push(p.iou);
    }
  });
  dets.forEach((_, i) => {
    const c = counts(detLabel(i));
    c.detections++;
    if (chosen.has(i)) c.tp++;
  });
  const byClass = [...classes.entries()].sort((a, b) => b[1].truths - a[1].truths || b[1].detections - a[1].detections || a[0].localeCompare(b[0], "ja"));
  const ev: Evaluation = { detections: judgedDets, truths: judgedTruths, total, byClass, curve: [], curves: {}, unscored: 0 };
  addCurves(ev, dets, truths, detLabel);
  return ev;
}

/** 昇順の並びのうち s 以上の数。 */
function atLeast(asc: number[], s: number): number {
  let lo = 0;
  let hi = asc.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (asc[mid] < s) lo = mid + 1;
    else hi = mid;
  }
  return asc.length - lo;
}

/** PR カーブ（検出の確信度ごとに、高い順）。detections: [確信度, 組んだか]、found: 正解を見つけた検出の確信度。 */
export function prCurve(detections: [number, boolean][], found: number[], truths: number): PrPoint[] {
  const scores = detections.map((d) => d[0]).sort((a, b) => a - b);
  const hits = detections.filter((d) => d[1]).map((d) => d[0]).sort((a, b) => a - b);
  const got = [...found].sort((a, b) => a - b);
  return [...new Set(scores)].sort((a, b) => b - a).map((s) => ({ score: s, detections: atLeast(scores, s), tp: atLeast(hits, s), found: atLeast(got, s), truths }));
}

/** AP: 精度の包絡（その再現率以上での最大の精度）の下の面積（すべての点）。正解がなければ null。 */
export function averagePrecision(curve: PrPoint[]): number | null {
  if (!curve.length || !curve[0].truths) return null;
  const steps = curve.flatMap((p) => {
    const r = prRecall(p);
    const pr = prPrecision(p);
    return r === null || pr === null ? [] : [[r, pr] as [number, number]];
  });
  if (!steps.length) return 0;
  const best = new Array<number>(steps.length);
  let m = 0;
  for (let k = steps.length - 1; k >= 0; k--) best[k] = m = Math.max(m, steps[k][1]);
  let area = 0;
  let prev = 0;
  steps.forEach(([r], k) => {
    if (r > prev) {
      area += (r - prev) * best[k];
      prev = r;
    }
  });
  return area;
}

function addCurves(ev: Evaluation, dets: Item[], truths: Item[], detLabel: (i: number) => string): void {
  const scored = dets.flatMap((d, i) => (d.score === null ? [] : [[i, d.score] as [number, number]]));
  ev.unscored = dets.length - scored.length;
  if (!scored.length) return;
  const foundScores = (js: number[]) => js.flatMap((j) => {
    const t = ev.truths[j];
    const s = t.judgement === TP && t.other !== null ? dets[t.other].score : null;
    return s === null ? [] : [s];
  });
  ev.curve = prCurve(scored.map(([i, s]) => [s, ev.detections[i].judgement === TP]), foundScores(truths.map((_, j) => j)), truths.length);
  ev.total.ap = averagePrecision(ev.curve);
  for (const [label, c] of ev.byClass) {
    const mine = scored.filter(([i]) => detLabel(i) === label).map(([i, s]) => [s, ev.detections[i].judgement === TP] as [number, boolean]);
    const js = truths.flatMap((t, j) => (labelOf(t.cls) === label ? [j] : []));
    const curve = prCurve(mine, foundScores(js), js.length);
    ev.curves[label] = curve;
    c.ap = mine.length ? averagePrecision(curve) : js.length ? 0 : null;
  }
}

/** いちばん F1 の高い段（同じなら確信度の低い・見つけた多いほう）。 */
export function bestStep(curve: PrPoint[]): PrPoint | null {
  let best: PrPoint | null = null;
  let bf = -1;
  for (const p of curve) {
    const f = f1Of(prPrecision(p), prRecall(p));
    if (f === null) continue;
    if (f > bf || (f === bf && best && p.score < best.score)) {
      best = p;
      bf = f;
    }
  }
  return best;
}

// ---- 画像ごと・モデルごとの推移 ------------------------------------------------------------------------

/** 確信度の分布のます（0〜1 を 10 に）。 */
export const SCORE_BINS = 10;

export interface ImageRow {
  image: string;
  detections: number;
  /** 確信度の分布（0〜0.1 … 0.9〜1。1 を超える値は最後、負は最初）。 */
  bins: number[];
  meanScore: number | null;
  truths: number;
  tp: number;
  fp: number;
  fn: number;
  /** 画像の検出の中で最初の検出日時。 */
  t: number | null;
  models: string[];
  /** 検出の行（データの行の番号）。 */
  rows: number[];
}

/** 確信度 → ますの番号。 */
export const binOf = (s: number) => Math.max(0, Math.min(SCORE_BINS - 1, Math.floor(s * SCORE_BINS)));

/** 画像ごとの数（検出の多い順。ev がなければ照合の数は 0）。left は対象外の検出（検出の数と確信度の分布にだけ入れる）。 */
export function byImage(dets: Item[], truths: Item[], ev: Evaluation | null, left: Item[] = []): ImageRow[] {
  const rows = new Map<string, ImageRow>();
  const get = (image: string) => {
    let r = rows.get(image);
    if (!r) rows.set(image, (r = { image, detections: 0, bins: new Array(SCORE_BINS).fill(0), meanScore: null, truths: 0, tp: 0, fp: 0, fn: 0, t: null, models: [], rows: [] }));
    return r;
  };
  const sums = new Map<string, [number, number]>();
  [...dets, ...left].forEach((d, i) => {
    const r = get(d.image);
    r.detections++;
    r.rows.push(d.row);
    if (d.model && !r.models.includes(d.model)) r.models.push(d.model);
    if (d.t !== null && (r.t === null || d.t < r.t)) r.t = d.t;
    if (d.score !== null) {
      r.bins[binOf(d.score)]++;
      const s = sums.get(d.image) ?? [0, 0];
      sums.set(d.image, [s[0] + d.score, s[1] + 1]);
    }
    if (ev && i < dets.length) ev.detections[i].judgement === TP ? r.tp++ : r.fp++;
  });
  truths.forEach((t, j) => {
    const r = get(t.image);
    r.truths++;
    if (ev && ev.truths[j].judgement === FN) r.fn++;
  });
  for (const [image, [s, n]] of sums) get(image).meanScore = n ? s / n : null;
  return [...rows.values()].sort((a, b) => b.detections - a.detections || b.fn - a.fn || a.image.localeCompare(b.image));
}

/** 推移の区切り。 */
export type TrendBin = "day" | "week" | "month";
export const TREND_BINS: [TrendBin, string][] = [["day", "日ごと"], ["week", "週ごと（月曜から）"], ["month", "月ごと"]];

/** 時刻 → 区切りの始まりの日（YYYY-MM-DD。表示の時間帯で）。 */
export function binStart(t: number, bin: TrendBin): string {
  const p = partsOf(t);
  if (bin === "month") return `${p.year}-${String(p.month).padStart(2, "0")}-01`;
  if (bin === "week") {
    // 月曜から（選んだ時刻の日の曜日）
    const back = (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7;
    return dayText(msAt(p.year, p.month, p.day - back));
  }
  return dayText(msAt(p.year, p.month, p.day));
}

/** モデルの 1 区切りの数。 */
export interface TrendPoint {
  at: string;
  detections: number;
  tp: number;
  truths: number;
  found: number;
}
export interface ModelTrend {
  model: string;
  points: TrendPoint[];
  total: Counts;
}
/** モデルの名前がないとき。 */
export const NO_MODEL = "（モデルなし）";

/**
 * モデルごとの推移: モデルごとに、そのモデルが見た画像の正解と照合し、画像の最初の検出日時の区切りで足す。
 * 日時のない画像は数えない。
 */
export function trends(dets: Item[], truths: Item[], pairsFor: (d: Item[], t: Item[]) => Overlap[], sameClass: boolean, bin: TrendBin): ModelTrend[] {
  const models = new Map<string, number[]>();
  dets.forEach((d, i) => {
    const k = d.model || NO_MODEL;
    models.set(k, [...(models.get(k) ?? []), i]);
  });
  const out: ModelTrend[] = [];
  for (const [model, idx] of models) {
    const md = idx.map((i) => dets[i]);
    const images = new Set(md.map((d) => d.image));
    const mt = truths.filter((t) => images.has(t.image));
    const ev = match(md, mt, pairsFor(md, mt), sameClass);
    const when = new Map<string, number>();
    for (const d of md) if (d.t !== null && (!when.has(d.image) || d.t < when.get(d.image)!)) when.set(d.image, d.t);
    const points = new Map<string, TrendPoint>();
    const point = (image: string) => {
      const t = when.get(image);
      if (t === undefined) return null;
      const at = binStart(t, bin);
      let p = points.get(at);
      if (!p) points.set(at, (p = { at, detections: 0, tp: 0, truths: 0, found: 0 }));
      return p;
    };
    md.forEach((d, i) => {
      const p = point(d.image);
      if (!p) return;
      p.detections++;
      if (ev.detections[i].judgement === TP) p.tp++;
    });
    mt.forEach((t, j) => {
      const p = point(t.image);
      if (!p) return;
      p.truths++;
      if (ev.truths[j].judgement === TP) p.found++;
    });
    out.push({ model, points: [...points.values()].sort((a, b) => a.at.localeCompare(b.at)), total: ev.total });
  }
  return out.sort((a, b) => b.total.detections - a.total.detections || a.model.localeCompare(b.model, "ja"));
}

/** 数の文字（0.842。割れないときは —）。 */
export const numberText = (v: number | null, digits = 3) => (v === null ? "—" : v.toFixed(digits));

/** 1 行のまとめ（正解 120・検出 134 → 正検出 101・誤検出 33・見落とし 19 / 適合率 0.754・再現率 0.842・F1 0.795）。 */
export function summary(ev: Evaluation): string {
  const t = ev.total;
  const p = precisionOf(t);
  const r = recallOf(t);
  let s = `正解 ${t.truths.toLocaleString()}・検出 ${t.detections.toLocaleString()} → ${TP} ${t.tp.toLocaleString()}・${FP} ${(t.detections - t.tp).toLocaleString()}・${FN} ${(t.truths - t.found).toLocaleString()} / `
    + `適合率 ${numberText(p)}・再現率 ${numberText(r)}・F1 ${numberText(f1Of(p, r))}`;
  const m = meanIou(t);
  if (m !== null) s += `・平均 IoU ${numberText(m)}`;
  if (t.ap !== null) s += `・AP ${numberText(t.ap)}`;
  return s;
}

// ---- 部品の決め方 -------------------------------------------------------------------------------------

/** 部品の見え方（パネルの opts。表示の窓口の部品が自分で読む）。 */
export interface AiOpts {
  /** 正解のデータ（観測記録を読むデータの名前。"" は照合しない）。 */
  truth: string;
  /** IoU のしきい値（0.05〜0.95）。 */
  iou: number;
  /** 点どうしを同じとみなす距離（m）。 */
  near: number;
  /** クラス整合。 */
  sameClass: boolean;
  /** 確信度の下限（これより低い検出は数えない）。 */
  minScore: number;
  bin: TrendBin;
  /** はじめに出すタブ。 */
  tab: AiTab;
  /** 列（見当と違うときだけ）。 */
  cols?: Partial<AiCols>;
}
export type AiTab = "images" | "match" | "trend";
export const AI_TABS: [AiTab, string][] = [["images", "画像ごと"], ["match", "照合"], ["trend", "モデルの推移"]];
export const newAiOpts = (): AiOpts => ({ truth: "", iou: 0.5, near: 10, sameClass: true, minScore: 0, bin: "week", tab: "images" });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const clamp = (v: unknown, d: number, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);

/** 読み込んだ値 → 見え方（読めないところは既定）。 */
export function aiOptsOf(v: unknown): AiOpts {
  const x = isObj(v) ? v : {};
  const d = newAiOpts();
  const cols: Partial<AiCols> = {};
  if (isObj(x.cols)) for (const r of AI_ROLES) if (typeof x.cols[r] === "string") cols[r] = (x.cols[r] as string).slice(0, 200);
  return {
    truth: typeof x.truth === "string" ? x.truth.slice(0, 200) : "",
    iou: clamp(x.iou, d.iou, 0.05, 0.95),
    near: clamp(x.near, d.near, 0, 1000),
    sameClass: x.sameClass !== false,
    minScore: clamp(x.minScore, 0, 0, 1),
    bin: TREND_BINS.some(([k]) => k === x.bin) ? (x.bin as TrendBin) : d.bin,
    tab: AI_TABS.some(([k]) => k === x.tab) ? (x.tab as AiTab) : d.tab,
    ...(Object.keys(cols).length ? { cols } : {}),
  };
}
