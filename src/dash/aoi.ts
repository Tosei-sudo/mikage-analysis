// 地図の見えている範囲（AOI）でデータを絞る（地図の「表示範囲で絞り込む」）。行の値ではなく四角（経度・緯度）で絞る:
// 位置の列（形状の WKT・経度と緯度・地域の ID や地名）のあるデータは、範囲に少しでも重なる記録だけ。位置のないデータは、
// つなぐ列で一番近い、位置のあるデータから（state/answers.ts の aoiFor）。範囲に記録がなければ 0 件（全件に戻さない）。
// 条件「地域」で選んだ AOI（関心地域・描いた形。IN_AOI と同じ並び）でも、同じしくみで絞る。
// 範囲に入る記録は、地図を動かすたびにここで 1 回だけ調べ、行の番号を置き場（data.ts）の表に入れる。どのパネルもその表で絞る。
// DOM なし（単体テストが読む）。
import { parseShape, shapesIntersect, shapeOf } from "../sql/geo";
import { aoiTest } from "../sql/aoi";
import { columnRoles } from "../map/spec";

/** 経度・緯度の四角 [西, 南, 東, 北]。 */
export type Box = [number, number, number, number];

/**
 * 地図の見えている範囲を、経度 -180〜180 の四角 1 つか 2 つに。渡すのは西が -180〜180、日付変更線をまたぐと東が 180 を超える
 * 四角（[170, 20, 200, 40] → 170〜180 と -180〜-160）。幅 360 度以上は経度のすべて。
 */
export function splitBox([w, s, e, n]: Box): Box[] {
  if (e - w >= 360) return [[-180, s, 180, n]];
  return e > 180 ? [[w, s, 180, n], [-180, s, e - 360, n]] : [[w, s, e, n]];
}

/** データの位置: 形状（WKT）の列・経度と緯度の列・地域の ID か地名の列。 */
export type At = { kind: "wkt"; col: string } | { kind: "lonlat"; lon: string; lat: string } | { kind: "area"; col: string };

/** 地域の ID・地名 → 形の WKT（なければ null）。 */
export type AreaWkt = (key: string) => string | null;

/** データの位置の列（地図の自動の描き方と同じ順: 形状 → 経度と緯度 → 地域。なければ null）。 */
export function atOf(columns: string[], rows: unknown[][]): At | null {
  const r = columnRoles(columns, rows);
  if (r.wkt.length) return { kind: "wkt", col: r.wkt[0] };
  if (r.lon.length && r.lat.length) return { kind: "lonlat", lon: r.lon[0], lat: r.lat[0] };
  return r.area.length ? { kind: "area", col: r.area[0] } : null;
}

/** 位置の列の名前。 */
export const atColumns = (at: At): string[] => (at.kind === "lonlat" ? [at.lon, at.lat] : [at.col]);

/** 記録の位置（行ごとの外接の四角。位置のない記録は NaN。点でない形は WKT も持ち、端にかかるものだけ形で確かめる）。 */
export interface Spots {
  boxes: Float64Array;
  wkts: (string | null)[] | null;
}

/**
 * 位置の列の値 → 記録の位置（rows は atColumns の順の値）。地域の列で、地域の形が半分も見つからないときは null
 * （名前がたまたま似た列: 位置とみなさない）。
 */
export function spotsOf(at: At, rows: unknown[][], areas: AreaWkt | null = null): Spots | null {
  const boxes = new Float64Array(rows.length * 4).fill(NaN);
  if (at.kind === "lonlat") {
    rows.forEach(([x, y], i) => {
      if (typeof x === "number" && typeof y === "number") boxes.set([x, y, x, y], i * 4);
    });
    return { boxes, wkts: null };
  }
  const wkts: (string | null)[] = new Array(rows.length).fill(null);
  // 同じ形（地域）は 1 回だけ読む
  const seen = new Map<string, Box | null>();
  let filled = 0;
  let found = 0;
  rows.forEach(([v], i) => {
    if (v === null || v === undefined || v === "") return;
    filled++;
    const wkt = at.kind === "area" ? areas?.(String(v).trim()) ?? null : typeof v === "string" ? v : null;
    if (!wkt) return;
    let box = seen.get(wkt);
    if (box === undefined) {
      box = parseShape(wkt)?.box ?? null;
      if (at.kind === "area") seen.set(wkt, box);
    }
    if (!box) return;
    found++;
    boxes.set(box, i * 4);
    if (box[0] !== box[2] || box[1] !== box[3]) wkts[i] = wkt;
  });
  if (at.kind === "area" && found * 2 < filled) return null;
  return { boxes, wkts };
}

const rectWkt = ([w, s, e, n]: Box) => `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;

/**
 * 四角の並びのどれかに少しでも重なる記録の番号（1 から: 置き場の表の行の番号）。経度は 360 度ずれた所も見る
 * （日付変更線をまたぐ形は経度が 180 を超えて入っていることがある）。
 */
export function inside(spots: Spots, boxes: Box[]): number[] {
  const all = boxes.flatMap(([w, s, e, n]) => [0, -360, 360].map((d): Box => [w + d, s, e + d, n]));
  const rects = all.map((b) => parseShape(rectWkt(b)));
  const out: number[] = [];
  const b = spots.boxes;
  for (let i = 0, k = 0; k < b.length; i++, k += 4) {
    const w = b[k], s = b[k + 1], e = b[k + 2], n = b[k + 3];
    if (w !== w) continue;
    for (let j = 0; j < all.length; j++) {
      const a = all[j];
      if (w > a[2] || e < a[0] || s > a[3] || n < a[1]) continue;
      // すっぽり入るものはそのまま。端にかかるものは形で（外接の四角だけ重なる記録を入れない）
      if (!(w >= a[0] && e <= a[2] && s >= a[1] && n <= a[3])) {
        const wkt = spots.wkts?.[i];
        const shape = wkt ? shapeOf(wkt) : null;
        if (shape && rects[j] && !shapesIntersect(shape, rects[j]!)) continue;
      }
      out.push(i + 1);
      break;
    }
  }
  return out;
}

/** 選んだ AOI（IN_AOI と同じ並びと、まわりの km）に重なる記録の番号。見つからない名前があれば Error。 */
export function insideAoi(spots: Spots, list: string, km: number): number[] {
  const hit = aoiTest(list, km);
  const out: number[] = [];
  const b = spots.boxes;
  // 同じ形（地域の列など）は 1 回だけ確かめる
  const seen = new Map<string, boolean>();
  for (let i = 0, k = 0; k < b.length; i++, k += 4) {
    const box: Box = [b[k], b[k + 1], b[k + 2], b[k + 3]];
    if (box[0] !== box[0]) continue;
    const wkt = spots.wkts?.[i] ?? null;
    let on = wkt === null ? undefined : seen.get(wkt);
    if (on === undefined) {
      on = hit(box, () => (wkt === null ? { points: [[box[0], box[1]]], lines: [], polys: [], box } : parseShape(wkt)));
      if (wkt !== null) seen.set(wkt, on);
    }
    if (on) out.push(i + 1);
  }
  return out;
}

export const sameRows = (a: number[] | null | undefined, b: number[] | null | undefined): boolean =>
  a === b || Boolean(a && b && a.length === b.length && a.every((v, i) => v === b[i]));
