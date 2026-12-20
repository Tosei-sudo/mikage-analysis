// 依頼の範囲のうち撮像済み・撮像待ちのところ（MIKAGE の mikage/core/request/covered.py のうち、サービスに聞くところを除いたもの）。
// 撮像済み（taken）: 依頼の行を撮像済みにした画像の外形。撮像待ち（waiting）: 前の日に出してまだ照合していないもの（採用・未判定、
// 不採用と答えられていない）の撮像の外形、なければ行の範囲。期間内1回・1 日 1 回・範囲の依頼（subtracts）だけが数える。
// 割合は範囲に散らした点（samplesOf。passes.targetOf の升と同じ散らし方）で測る。DOM なし。
import { type ImagingRequest, bboxOf, centerOf, inRings, timesOf } from "./model";
import { gridCells } from "./passes";
import { type Day, dayParts } from "./py";
import type { HistoryRow } from "./quota";

/** 撮れたとする範囲の割合（撮像計画の目標と同じ）。 */
export const GOAL = 0.95;
/** 範囲の割合を測る点の数（およそ）。 */
export const SHARE_CELLS = 400;

/** 外形 1 つ（リングの並び、経度・緯度）。 */
export type Outline = number[][][];

/** 依頼の範囲のうち撮像済み（taken）と、前の日に出してまだ照合していない撮像待ち（waiting）の外形。 */
export interface Covered {
  taken: Outline[];
  waiting: Outline[];
  waitingDays: string[];
}

export const newCovered = (): Covered => ({ taken: [], waiting: [], waitingDays: [] });

export const isArea = (r: ImagingRequest): boolean => r.shapeKind !== "点" && r.rings.length > 0;

/** 撮った範囲を後の日に除くか: 期間内1回・1 日 1 回・範囲。 */
export const subtracts = (r: ImagingRequest): boolean => r.achieve === "期間内1回" && timesOf(r)[1] <= 1 && isArea(r);

/** 撮像済みと、それ以外の撮像待ち（範囲の割合 0〜1）。 */
export interface Shares {
  taken: number;
  waiting: number;
}

export const noShares = (): Shares => ({ taken: 0, waiting: 0 });
export const both = (s: Shares): number => s.taken + s.waiting;

export const percent = (share: number): number => Math.trunc(Math.floor(share * 100 + 0.5));

/** "2026-11-10" → 「11/10」。 */
export function shortDay(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day;
  const [, m, d] = dayParts(day);
  return `${m}/${d}`;
}

/** 依頼の範囲に散らした、割合を測る点（経度・緯度）。地点は真ん中。 */
export function samplesOf(req: ImagingRequest, most = SHARE_CELLS): [number, number][] {
  if (!req.rings.length) return [];
  const mid = centerOf(req.rings);
  if (!isArea(req)) return mid ? [mid] : [];
  const cells = gridCells(req.rings, most);
  if (!cells.length) return mid ? [mid] : [];
  return cells;
}

type Boxed = [[number, number, number, number], Outline][];

/** 外形とその箱（点は入りうる外形だけを試す）。 */
function boxed(outlines: readonly Outline[]): Boxed {
  const out: Boxed = [];
  for (const rings of outlines) {
    const box = bboxOf(rings);
    if (box !== null) out.push([box, rings]);
  }
  return out;
}

function insideAny(b: Boxed, x: number, y: number): boolean {
  for (const [[w, s, e, n], rings] of b) if (w <= x && x <= e && s <= y && y <= n && inRings(rings, x, y)) return true;
  return false;
}

/** 点ごとに、どれかの外形の中なら 1、でなければ 0。 */
export function maskOf(points: readonly (readonly number[])[], outlines: readonly Outline[]): Uint8Array {
  const b = boxed(outlines);
  return Uint8Array.from(points, (p) => (b.length && insideAny(b, p[0], p[1]) ? 1 : 0));
}

/** 1 の数（撮った点の数）。 */
export function cellsTaken(cells: ArrayLike<number>): number {
  let n = 0;
  for (let i = 0; i < cells.length; i++) n += cells[i];
  return n;
}
const sum = cellsTaken;

/** どれかの外形の中の点の割合（点がなければ 0）。 */
export function shareOf(points: readonly (readonly number[])[], outlines: readonly Outline[]): number {
  if (!points.length) return 0;
  return sum(maskOf(points, outlines)) / points.length;
}

/** 依頼の範囲の撮像済みと撮像待ちの割合（撮像待ちは撮像済みでないところだけ）。 */
export function sharesOf(req: ImagingRequest, covered: Covered | null, points: readonly (readonly number[])[] | null = null): Shares {
  if (covered === null || !(covered.taken.length || covered.waiting.length)) return noShares();
  const pts = points === null ? samplesOf(req) : points;
  const taken = shareOf(pts, covered.taken);
  const all = covered.waiting.length ? shareOf(pts, [...covered.taken, ...covered.waiting]) : taken;
  return { taken, waiting: Math.max(0, all - taken) };
}

// ---------------------------------------------------------------- 出力履歴と撮像（読むのは呼ぶ側）

/** 撮像待ちを知るための出力履歴の行（範囲と分担の番号つき）。 */
export interface WaitingRow extends HistoryRow {
  /** 行を書いた範囲（リング）。 */
  rings?: number[][][];
  /** 分担の何番目（0 は範囲全体）。 */
  part?: number;
}

/** day より前に出してまだ照合していない行（採用・未判定、不採用と答えられていない）のうち、撮った範囲を数える依頼の行。 */
export function waitingRows<R extends WaitingRow>(history: readonly R[], requests: ReadonlyMap<string, ImagingRequest>, day: Day): R[] {
  const out: R[] = [];
  for (const r of history) {
    const req = requests.get(r.requestId);
    if (req === undefined || !subtracts(req) || r.result !== "採用" || !(r.captured === "" || r.captured === "未判定")
      || r.adoption === "不採用" || !r.day || r.day >= day) continue;
    out.push(r);
  }
  return out;
}

/**
 * 依頼 → まだ照合していない行の外形: その撮像の（shots: SHOT_ID → 撮像の外形のリング）、なければ行を書いた範囲、なければ依頼の。
 */
export function waitingOutlines(rows: readonly WaitingRow[], requests: ReadonlyMap<string, ImagingRequest>,
  shots: ReadonlyMap<string, { rings?: number[][][] | null }>): Map<string, Outline[]> {
  const out = new Map<string, Outline[]>();
  for (const r of rows) {
    const shot = r.shotId ? shots.get(r.shotId) : undefined;
    let outlines: Outline[];
    if (shot !== undefined && shot.rings && shot.rings.length) outlines = shot.rings.map((ring) => [ring]);
    else if (r.rings && r.rings.length) outlines = r.part ? r.rings.map((ring) => [ring]) : [r.rings];
    else {
      const req = requests.get(r.requestId);
      outlines = req !== undefined && req.rings.length ? [req.rings] : [];
    }
    if (!out.has(r.requestId)) out.set(r.requestId, []);
    out.get(r.requestId)!.push(...outlines);
  }
  return out;
}

/** Esri の多角形のリング（経度・緯度。3 点に満たないリングは除く）。ほかは []。 */
export function ringsOfEsri(geometry: unknown): number[][][] {
  const rings = geometry !== null && typeof geometry === "object" ? (geometry as { rings?: unknown }).rings : null;
  if (!Array.isArray(rings)) return [];
  const out: number[][][] = [];
  for (const ring of rings) {
    if (!Array.isArray(ring)) continue;
    const pts = ring.filter((p): p is number[] => Array.isArray(p) && p.length >= 2
      && p.slice(0, 2).every((v) => typeof v === "number" && Number.isFinite(v))).map((p) => [Number(p[0]), Number(p[1])]);
    if (pts.length >= 3) out.push(pts);
  }
  return out;
}
