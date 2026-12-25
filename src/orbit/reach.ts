// 衛星の見える範囲（SQL の関数 SAT_REACH の中身）: MIKAGE の「衛星パス」と同じ撮像可能な範囲（見られる側・最小〜最大の
// オフナディア角・前後の傾き・日中だけ撮る衛星の日照）を、時点はその瞬間に見える範囲、期間はその間に見える範囲の合計で。
// 衛星は衛星カタログ（撮像計画と同じ読み方・別名・撮像モード）を名前で引く。SQL の関数は待てないので、衛星カタログは
// ページが先に読んで setReachSatellites で渡す（setReachLoader の読み方で。reachReady が問いの前に待つ）。DOM なし。
import polygonClipping, { type MultiPolygon, type Polygon } from "polygon-clipping";
import { satrecOf } from "./access";
import { levelOfValue } from "../core/classification";
import { askingLimit, nameOver, overText } from "../core/limit";
import { type Orbit, sunElevation } from "./earth";
import { plain } from "./names";
import { type SatelliteSpec, platformKey, satelliteLabel, sunLimit } from "./satellites";
import { groundStateAt } from "./scene";
import { spanOf } from "./span";
import { MAX_DAYS, bandRings, reachAngles, satelliteTrack, squintReach, wrapLine, wrapPolygon } from "./track";

type LonLat = [number, number];

/** 日中だけ撮る衛星の太陽高度の下限（衛星・撮像モードの MIN_SUN_ELEVATION がなければ。MIKAGE の日次の計算と同じ 10°）。 */
export const REACH_MIN_SUN = 10;
/** 期間の最長（日。衛星パスと同じ）。 */
export const REACH_MAX_DAYS = MAX_DAYS;
/** 読んだ衛星カタログを使う間（ms。撮像計画の部品と同じ 5 分）。読めなかったときは 30 秒で読み直す。 */
const KEEP_MS = 5 * 60_000;
const RETRY_MS = 30_000;
/** 時点の帯（前後に傾けない衛星）の線の点の数。 */
const LINE_POINTS = 16;
/** 期間の答えを覚えておく数（衛星ごと）。 */
const MAX_KEPT = 50;
/** 面をまとめるときに一度に足す帯の切れの数。 */
const UNION_GROUP = 20;

// ---- 衛星カタログ -------------------------------------------------------------------------------------

let book: { sats: SatelliteSpec[]; at: number; byName: Map<string, SatelliteSpec | null> } | null = null;
let loader: (() => Promise<SatelliteSpec[]>) | null = null;
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();
/** 期間の答え（衛星 → 期間 → WKT）。衛星カタログを読み直すと新しい衛星になる。 */
let kept = new WeakMap<SatelliteSpec, Map<string, string | null>>();

/** SAT_REACH が引く衛星（撮像計画の読み方の、撮像モードごとの衛星）。 */
export function setReachSatellites(sats: SatelliteSpec[], at: number = Date.now()): void {
  book = { sats, at, byName: new Map() };
  kept = new WeakMap();
}

/** 衛星カタログの読み方（ページの始めに 1 回。テストは渡さない）。 */
export function setReachLoader(f: (() => Promise<SatelliteSpec[]>) | null): void {
  loader = f;
}

/** 衛星カタログを読み終えたら呼ぶ（読む前に問うた答えを出し直す）。外すときは返した関数を呼ぶ。 */
export function onReachLoaded(f: () => void): () => void {
  listeners.add(f);
  return () => listeners.delete(f);
}

/** 文が SAT_REACH を使うか。 */
export const usesReach = (text: string): boolean => /\bSAT_REACH\s*\(/i.test(text);

const fresh = () => book !== null && Date.now() - book.at < (book.sats.length ? KEEP_MS : RETRY_MS);

function load(): Promise<void> {
  if (!loader) return Promise.resolve();
  loading ??= (async () => {
    let sats: SatelliteSpec[] = [];
    try {
      sats = await loader!();
    } catch {
      /* 読めなかった: 衛星なし（しばらくして読み直す） */
    }
    setReachSatellites(sats);
    for (const f of listeners) {
      try {
        f();
      } catch {
        /* 出し直しの失敗はほかに広げない */
      }
    }
  })().finally(() => { loading = null; });
  return loading;
}

/** 文が SAT_REACH を使っていれば、衛星カタログを読んでおく（読んで 5 分のうちは読まない）。 */
export async function reachReady(...texts: string[]): Promise<void> {
  if (!loader || fresh() || !texts.some(usesReach)) return;
  await load();
}

/** 名前（衛星名・ID・別名。「衛星名（撮像モード）」はそのモード）→ 衛星。大文字小文字・記号は問わない。問いの表示の上限を超える衛星は null。 */
export function reachSatellite(name: unknown): SatelliteSpec | null {
  const over = askingLimit();
  if (over && nameOver(over, "TBL_SATELLITE")) throw new Error(`SAT_REACH の衛星カタログ: ${overText(over)}`);
  const hit = satelliteNamed(name);
  return hit && over && !over.allows(levelOfValue("TBL_SATELLITE", hit.said ?? "")) ? null : hit;
}
function satelliteNamed(name: unknown): SatelliteSpec | null {
  if (!book) return null;
  const want = plain(name);
  if (!want) return null;
  if (book.byName.has(want)) return book.byName.get(want)!;
  // 1 機 1 つ（いつものモード）。衛星パスの描く衛星と同じ
  const seen = new Set<string>();
  const one = book.sats.filter((s) => {
    if (s.primary === false) return false;
    const k = platformKey(s);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const hit = one.find((s) => [s.name, s.id, ...(s.aliases ?? [])].some((x) => plain(x) === want))
    ?? book.sats.find((s) => s.mode && plain(satelliteLabel(s)) === want) ?? null;
  book.byName.set(want, hit);
  return hit;
}

// ---- 形 -----------------------------------------------------------------------------------------------

const orbits = new WeakMap<SatelliteSpec, Orbit | null>();
function orbitOf(sat: SatelliteSpec): Orbit | null {
  if (!orbits.has(sat)) {
    const o = satrecOf(sat);
    orbits.set(sat, typeof o === "string" ? null : o);
  }
  return orbits.get(sat)!;
}

const round = (v: number) => Math.round(v * 1e5) / 1e5;
const pair = (p: readonly number[]) => `${round(p[0])} ${round(p[1])}`;

/** 線（±180° の中の切れ）→ LINESTRING・MULTILINESTRING（なければ null）。 */
function linesWkt(lines: LonLat[][]): string | null {
  const ok = lines.filter((l) => l.length > 1);
  if (!ok.length) return null;
  const one = (l: LonLat[]) => `(${l.map(pair).join(", ")})`;
  return ok.length === 1 ? `LINESTRING ${one(ok[0])}` : `MULTILINESTRING (${ok.map(one).join(", ")})`;
}

/**
 * 輪（±180° の中の切れ、閉じた輪）を 1 つの面にまとめる（重なりは 1 つに）→ POLYGON・MULTIPOLYGON（なければ null）。
 * 帯の切れを UNION_GROUP 個ずつ足していく（一度にまとめるより速く、重なりの多い長い期間でも止まらない）。まとめられない切れは重なったまま。
 */
export function unionWkt(rings: LonLat[][]): string | null {
  const ok = rings.filter((r) => r.length > 3).map((r): Polygon => [r]);
  if (!ok.length) return null;
  let acc: MultiPolygon = [];
  const left: Polygon[] = [];
  for (let i = 0; i < ok.length; i += UNION_GROUP) {
    const group = ok.slice(i, i + UNION_GROUP);
    try {
      acc = polygonClipping.union(acc, ...group);
    } catch {
      for (const p of group) {
        try {
          acc = polygonClipping.union(acc, p);
        } catch {
          left.push(p);
        }
      }
    }
  }
  const polys = [...acc, ...left];
  if (!polys.length) return null;
  const poly = (p: Polygon) => `(${p.map((r) => `(${r.map(pair).join(", ")})`).join(", ")})`;
  return polys.length === 1 ? `POLYGON ${poly(polys[0])}` : `MULTIPOLYGON (${polys.map(poly).join(", ")})`;
}

/** 日中だけ撮る衛星が、ms に真下が暗くて撮れないか。 */
function dark(sat: SatelliteSpec, lonLat: readonly number[], ms: number, minSun: number): boolean {
  return Boolean(sat.daylight) && sunElevation(lonLat, ms) < sunLimit(sat, minSun);
}

/**
 * ms の瞬間に見える範囲（WKT）。前後に傾けられる衛星は帯ごとの面（MIKAGE の衛星パスの「時点」と同じ）、
 * 傾けない衛星は真横の線（見られる側ごとに最小〜最大のオフナディア角。左右とも見られて最小がなければ真下をまたぐ 1 本）。
 * 日中だけ撮る衛星は真下が暗ければなし（null）。
 */
export function reachAt(sat: SatelliteSpec, ms: number, minSun: number = REACH_MIN_SUN): string | null {
  const orbit = orbitOf(sat);
  if (!orbit) return null;
  const g = groundStateAt(orbit, ms, []);
  if (!g || dark(sat, g.lonLat, ms, minSun)) return null;
  if (sat.maxSquint > 0) return unionWkt(squintReach(sat, orbit, ms).flatMap((r) => wrapPolygon(r)));
  const lines: LonLat[][] = [];
  for (const [, inner, outer] of reachAngles(sat)) {
    const angles = Array.from({ length: LINE_POINTS + 1 }, (_, i) => inner + ((outer - inner) * i) / LINE_POINTS);
    const at = groundStateAt(orbit, ms, angles);
    if (at) lines.push(...wrapLine(at.across));
  }
  return linesWkt(lines);
}

/**
 * start〜end（ms）の間に見える範囲の合計（WKT の面）: 撮像可能な範囲の帯（日中だけ撮る衛星は撮れるところだけ）と、
 * 前後に傾けられる衛星は始めと終わりの瞬間に傾けて見える範囲も足して、1 つの面に。
 */
export function reachDuring(sat: SatelliteSpec, start: number, end: number, minSun: number = REACH_MIN_SUN): string | null {
  if (!(end > start)) return null;
  const key = `${start}\n${end}\n${minSun}`;
  let mine = kept.get(sat);
  if (!mine) kept.set(sat, (mine = new Map()));
  if (mine.has(key)) return mine.get(key)!;
  const track = satelliteTrack(sat, start, end, { minSun });
  const orbit = orbitOf(sat);
  let out: string | null = null;
  if (track && orbit) {
    const rings = track.bands.flatMap((band) => bandRings(band).flatMap((r) => wrapPolygon(r)));
    if (sat.maxSquint > 0) {
      for (const t of [start, end]) {
        const g = groundStateAt(orbit, t, []);
        if (g && !dark(sat, g.lonLat, t, minSun)) rings.push(...squintReach(sat, orbit, t).flatMap((r) => wrapPolygon(r)));
      }
    }
    out = unionWkt(rings);
  }
  if (mine.size >= MAX_KEPT) mine.delete(mine.keys().next().value!);
  mine.set(key, out);
  return out;
}

// ---- SQL の関数 ---------------------------------------------------------------------------------------

/**
 * SAT_REACH(衛星名[, 時間の引数]) 見える範囲（WKT）。時間の引数は span.ts の spanOf: なし・日時だけならその瞬間（今・その時刻）、
 * 分なら前後（SAT_REACH(名, 0, 60) は今から 60 分、SAT_REACH(名, 30, 60, 日時) はその日時の 30 分前から 60 分後）、
 * 始めと終わりの日時ならその間の合計。衛星カタログにない衛星・読めない時刻・撮れないときは NULL。期間が 7 日より長ければ誤り。
 * now: 今の時刻（文を実行し始めた時刻）。衛星カタログを読む前なら読み始めて NULL（読めたら onReachLoaded で出し直す）。
 */
export function satReach(now: number, name: unknown, ...args: unknown[]): string | null {
  if (!fresh() && loader && !loading) setTimeout(() => void load(), 0);
  const sat = reachSatellite(name);
  if (!sat) return null;
  const span = spanOf(args, now);
  if (!span) return null;
  if ("at" in span || span.end === span.start) return reachAt(sat, "at" in span ? span.at : span.start);
  if (span.end - span.start > REACH_MAX_DAYS * 86_400_000) throw new Error(`SAT_REACH の期間は ${REACH_MAX_DAYS} 日まで`);
  return reachDuring(sat, span.start, span.end);
}
