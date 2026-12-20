// 前回と同じ撮り方（MIKAGE の mikage/core/request/geometry.py を移したもの。決まりは同じ。サービスに聞く read_last_looks は除く）:
// 定点の依頼は画像どうしで比べるので、前の画像と同じ撮り方を先にする: 同じ衛星（モード）、同じ軌道方向（昇交・降交）と
// 観測方向（右・左）、入射角が SAME_INCIDENCE 度の中。前の撮り方は、計画する日の前 LOOK_BACK_DAYS 日の撮像済みの行の撮像
// （TBL_REQUEST_SHOT）の衛星・モード・方向・入射角。順だけで、止めはしない。違う撮り方になったらメモで言う（lookText）。DOM なし。
import { lookAt } from "../orbit/access";
import type { Opportunity } from "../orbit/access";
import { type ImagingRequest, occursOn } from "./model";
import type { SatelliteSpec } from "./plan";
import { type Day, dayOfText, dayParts, pyRound } from "./py";
import type { Placement, Shot } from "./shots";

/** 定点の依頼の前の画像を何日さかのぼって探すか。 */
export const LOOK_BACK_DAYS = 120;
/** この差（度）までの入射角は同じとみなす。 */
export const SAME_INCIDENCE = 3.0;
/** 一度に聞く出力履歴の行（依頼 ID）・撮像（撮像 ID）の数。 */
export const IDS_PER_QUERY = 200;

/** 定点の依頼の前の画像の撮り方（その撮像の）。 */
export interface LastLook {
  /** JST の日「2026-11-08」。 */
  day: string;
  satellite: string;
  mode: string;
  /** 昇交・降交、右・左（撮像が言わなければ ""）。 */
  orbitDir: string;
  lookSide: string;
  incidence: number | null;
}

/** 置き場所が依頼をどう撮るか。 */
export interface Look {
  ascending: boolean;
  side: string;
  incidence: number;
}

export const orbitDirOf = (l: Look): string => (l.ascending ? "昇交" : "降交");

/** 置き場所（shots.Placement）が依頼をどう撮るか: 最初の新しい撮像の、または入る撮像の（入ったあとの）。 */
export function lookOf(p: Placement): Look | null {
  if (p.into !== null) {
    if (!p.window) return null;
    const mid = (p.window[0] + p.window[1]) / 2;
    return { ascending: p.into.ascending, side: mid > 0 ? "左" : "右", incidence: lookAt(mid, p.into.radius).incidence };
  }
  if (!p.shots.length) return null;
  const first = p.shots[0];
  return { ascending: first.ascending, side: first.side, incidence: first.look.incidence };
}

/** パス（撮像機会）が対象をどう見るか。 */
export const passLook = (op: Opportunity): Look => ({ ascending: Boolean(op.ascending), side: op.side === "left" ? "左" : "右", incidence: Number(op.incidence) });

/** 軌道で割り当てた候補がどう撮られるか（最初の撮像の）。数え方なら null。 */
export function shotLook(c: { shots: readonly Shot[] }): Look | null {
  if (!c.shots.length) return null;
  const first = c.shots[0];
  return { ascending: first.ascending, side: first.side, incidence: first.look.incidence };
}

/** 0: 前と同じ衛星とモード、1: 前と同じ衛星の別のモード、2: ほか（前の撮り方なしも）。 */
export function satelliteRank(last: LastLook | null, sat: SatelliteSpec): number {
  if (last === null || !last.satellite || sat.name !== last.satellite) return 2;
  return !last.mode || (sat.mode || "") === last.mode ? 0 : 1;
}

/**
 * 撮り方が前からどれだけ離れるか（小さいほうが先）: 方向・観測方向の違い、次に入射角の SAME_INCIDENCE を超える差（度の切り上げ）。
 * 前の撮り方か撮り方がなければ (0, 0)。
 */
export function mismatch(last: LastLook | null, look: Look | null): [number, number] {
  if (last === null || look === null) return [0, 0];
  const turned = Number(Boolean(last.orbitDir) && last.orbitDir !== orbitDirOf(look)) + Number(Boolean(last.lookSide) && last.lookSide !== look.side);
  let off = 0;
  if (last.incidence !== null && Number.isFinite(last.incidence)) {
    const d = Math.abs(look.incidence - last.incidence);
    off = d <= SAME_INCIDENCE ? 0 : Math.ceil(d);
  }
  return [turned, off];
}

/** 前の画像と同じ撮り方か: 衛星・方向・観測方向・（分かれば）入射角。 */
export function same(last: LastLook | null, sat: SatelliteSpec | null, look: Look | null): boolean {
  if (last === null || sat === null || look === null || satelliteRank(last, sat) >= 2) return false;
  const [a, b] = mismatch(last, look);
  return a === 0 && b === 0;
}

const short = (day: string): string => {
  const d = dayOfText(day);
  if (d === null || d !== day) return day;
  const [, m, dd] = dayParts(d);
  return `${m}/${dd}`;
};

/**
 * 軌道で、前の画像と違う撮り方になった定点の依頼の言い方（違うところだけ）:
 * 「前回（11/8）と違う撮り方（降交・入射角 32° → 昇交・入射角 41°）」。同じ・分からない・撮らないなら ""。
 */
export function lookText(c: { lastLook: LastLook | null; shots: readonly Shot[]; satellite: SatelliteSpec | null }): string {
  const last = c.lastLook;
  const look = shotLook(c);
  if (last === null || look === null || c.satellite === null || same(last, c.satellite, look)) return "";
  const pairs: [string, string][] = [];
  const rank = satelliteRank(last, c.satellite);
  if (rank === 2) pairs.push([last.satellite, c.satellite.name]);
  else if (rank === 1) pairs.push([last.mode, c.satellite.mode || ""]);
  if (last.orbitDir && last.orbitDir !== orbitDirOf(look)) pairs.push([last.orbitDir, orbitDirOf(look)]);
  if (last.lookSide && last.lookSide !== look.side) pairs.push([last.lookSide, look.side]);
  if (mismatch(last, look)[1]) pairs.push([`入射角 ${pyRound(last.incidence!)}°`, `入射角 ${pyRound(look.incidence)}°`]);
  const before = pairs.map(([a]) => a).filter(Boolean).join("・") || "—";
  const now = pairs.map(([, b]) => b).filter(Boolean).join("・") || "—";
  return `前回（${short(last.day)}）と違う撮り方（${before} → ${now}）`;
}

/** 前の撮り方を聞く依頼: 定点・有効・その日に撮る。 */
export const wanted = (requests: readonly ImagingRequest[], day: Day): ImagingRequest[] =>
  requests.filter((r) => r.category === "定点" && r.status === "有効" && occursOn(r, day));

/** 前の撮り方を求める出力履歴の行。 */
export interface LookRow {
  requestId: string;
  day: string;
  captured: string;
  shotId: string;
  runDate?: number | null;
}

/** 前の撮り方を求める撮像の行。 */
export interface LookShot {
  shotId: string;
  day: string;
  satellite: string;
  mode?: string | null;
  orbitDir?: string | null;
  lookSide?: string | null;
  incidence?: number | null;
}

/**
 * 依頼 → 前の撮り方: 撮像を名指す撮像済みの行（依頼ごとにいちばん後の日、その日のいちばん後に書いたもの）とその撮像から。
 * 撮像が見つからない依頼はなし。
 */
export function lastLooksOf(rows: readonly LookRow[], shots: readonly LookShot[]): Map<string, LastLook> {
  // Python の {s.shot_id: s}: 同じ ID は後のもの
  const byId = new Map<string, LookShot>();
  for (const s of shots) if (s.shotId) byId.set(s.shotId, s);
  const latest = new Map<string, [[string, number], string]>();
  for (const r of rows) {
    if (r.captured !== "撮像済み" || !r.shotId || !byId.has(r.shotId)) continue;
    const key: [string, number] = [r.day, r.runDate || 0];
    const was = latest.get(r.requestId);
    if (was === undefined || key[0] > was[0][0] || (key[0] === was[0][0] && key[1] > was[0][1])) latest.set(r.requestId, [key, r.shotId]);
  }
  const out = new Map<string, LastLook>();
  for (const [requestId, [, shotId]] of latest) {
    const s = byId.get(shotId)!;
    if (!s.satellite) continue;
    out.set(requestId, {
      day: s.day, satellite: s.satellite, mode: s.mode || "", orbitDir: s.orbitDir || "", lookSide: s.lookSide || "",
      incidence: s.incidence !== null && s.incidence !== undefined && Number.isFinite(s.incidence) ? s.incidence : null,
    });
  }
  return out;
}
