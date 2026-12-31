// 表示の部品「衛星パス」（MIKAGE の「衛星パス」ドックと同じ: 時点の前後・期間の地上軌跡と撮像可能な範囲）の、画面に依らないところ:
// 見え方の決め方（opts）、描く衛星の選び方、地図に重ねる行。計算は src/orbit/track.ts（MIKAGE と比べる）。DOM なし（単体テストが読む）。
import { type SatelliteSpec, platformKey, satelliteLabel } from "../orbit/satellites";
import { type SatelliteTrack, MAX_DAYS, TRACK_COLORS, sampleAt, trackShapes, trackTicks } from "../orbit/track";
import { timeText } from "../core/zone";
import { pickSats } from "./plan-views";
import type { Look } from "./script";
import { lineWkt, pointWkt, polygonWkt } from "./view-layers";

/** 時点の前後の時間（分。MIKAGE のドックと同じ）。 */
export const PASS_WINDOWS: [number, string][] = [[5, "5 分"], [15, "15 分"], [50, "50 分（約半周）"], [100, "100 分（約 1 周）"]];
/** 期間の長さ（日）。 */
export const PASS_DAYS = [1, 2, 3, 5, MAX_DAYS];
/** 一度に描く衛星の数（色の数）。 */
export const MAX_PASS_SATS = TRACK_COLORS.length;

export interface PassOpts {
  /** at 時点の前後、range 期間。 */
  mode: "at" | "range";
  /** 時点の前後（分）。 */
  window: number;
  /** 期間の長さ（日）。 */
  days: number;
  /** オフナディア角の上限（null は衛星の上限）。 */
  maxOffNadir: number | null;
  /** 日照条件: 日中だけ撮る衛星は太陽高度がこれ以上のところだけ（null は考慮なし）。 */
  minSun: number | null;
  /** 軌跡に時刻を表示。 */
  ticks: boolean;
  /** 今の時刻に追従（30 秒ごと）。 */
  follow: boolean;
  /** 種別・衛星名で絞る（選んだ衛星がなければ）。 */
  kinds: string[];
  satellites: string;
  /** 衛星カタログ（satelliteCatalogs の何番目）。 */
  catalog: number;
}

export const DEFAULT_PASS_OPTS: PassOpts = { mode: "at", window: 50, days: 1, maxOffNadir: null, minSun: null, ticks: true, follow: true, kinds: [], satellites: "", catalog: 0 };

/** p.view.opts → 見え方（読めない値は既定）。 */
export function passOptsOf(opts: Record<string, unknown>): PassOpts {
  const d = DEFAULT_PASS_OPTS;
  const n = (v: unknown, lo: number, hi: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  return {
    mode: opts.mode === "range" ? "range" : "at",
    window: PASS_WINDOWS.some(([m]) => m === opts.window) ? (opts.window as number) : d.window,
    days: PASS_DAYS.includes(opts.days as number) ? (opts.days as number) : d.days,
    maxOffNadir: n(opts.maxOffNadir, 0, 80) || null,
    minSun: opts.minSun === 0 || opts.minSun === 10 ? opts.minSun : null,
    ticks: typeof opts.ticks === "boolean" ? opts.ticks : d.ticks,
    follow: typeof opts.follow === "boolean" ? opts.follow : d.follow,
    kinds: Array.isArray(opts.kinds) ? opts.kinds.filter((x): x is string => typeof x === "string" && x.length > 0).slice(0, 20) : d.kinds,
    satellites: typeof opts.satellites === "string" ? opts.satellites.slice(0, 500) : d.satellites,
    catalog: n(opts.catalog, 0, 50) ?? d.catalog,
  };
}

/** 見え方 → p.view.opts（既定と同じものは書かない）。 */
export function passOptsValue(o: PassOpts): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (JSON.stringify(v) !== JSON.stringify((DEFAULT_PASS_OPTS as unknown as Record<string, unknown>)[k])) out[k] = v;
  return out;
}

/** 描く期間（時点は前後、期間はその時刻から）。 */
export function passSpan(o: Pick<PassOpts, "mode" | "window" | "days">, at: number): [number, number] {
  return o.mode === "at" ? [at - o.window * 60_000, at + o.window * 60_000] : [at, at + o.days * 86_400_000];
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/**
 * 描く衛星: 1 機 1 つ（モードのある衛星はいつものモード）。ほかのパネルで選んだ衛星（名前・ID・別名）があればそれ、なければ見え方の
 * 種別・衛星名で絞ったもの。多ければはじめの MAX_PASS_SATS 機（more に残りの数）。
 */
export function passSats(all: SatelliteSpec[], picked: string[], o: Pick<PassOpts, "kinds" | "satellites">): { sats: SatelliteSpec[]; more: number; unknown: string[] } {
  const seen = new Set<string>();
  const one = all.filter((s) => {
    if (s.primary === false) return false;
    const k = platformKey(s);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  let list: SatelliteSpec[];
  const unknown: string[] = [];
  if (picked.length) {
    list = [];
    for (const name of picked) {
      const want = plain(name);
      const hit = one.filter((s) => [s.name, s.id, ...(s.aliases ?? [])].some((x) => plain(x) === want));
      if (!hit.length) unknown.push(name);
      for (const s of hit) if (!list.includes(s)) list.push(s);
    }
  } else list = pickSats(one, o);
  return { sats: list.slice(0, MAX_PASS_SATS), more: Math.max(0, list.length - MAX_PASS_SATS), unknown };
}

/** 衛星の色（描く順）。 */
export const passColor = (i: number): string => TRACK_COLORS[i % TRACK_COLORS.length];

/** 地図に重ねる行（種類: 地上軌跡・撮像可能な範囲・前後に振って撮れる範囲・衛星の位置・時刻）と、行ごとの見た目（時刻・名前の文字）。 */
export function passLayer(tracks: SatelliteTrack[], at: number | null, ticks: boolean): { columns: string[]; rows: unknown[][]; looks: (Look | null)[]; colors: Record<string, string> } {
  const rows: unknown[][] = [];
  const looks: (Look | null)[] = [];
  const colors: Record<string, string> = {};
  tracks.forEach((t, k) => {
    const name = satelliteLabel(t.sat);
    const color = passColor(k);
    colors[name] = color;
    const { lines, rings } = trackShapes(t);
    for (const ring of rings) {
      const w = polygonWkt([ring]);
      if (w) {
        rows.push([w, "撮像可能な範囲", name, ""]);
        looks.push({ opacity: 0.55 });
      }
    }
    for (const ring of t.squint) {
      const w = polygonWkt([ring]);
      if (w) {
        rows.push([w, "前後に振って撮像可能な範囲", name, ""]);
        looks.push({ opacity: 0.8 });
      }
    }
    for (const line of lines) {
      const w = lineWkt(line);
      if (w) {
        rows.push([w, "地上軌跡", name, ""]);
        looks.push({ size: 2.5 });
      }
    }
    if (ticks) {
      for (const [i, ms] of trackTicks(t, at)) {
        rows.push([pointWkt(t.track[i]), "時刻", name, timeText(ms)]);
        looks.push({ size: 2.5, label: timeText(ms).slice(11, 16) });
      }
    }
    const i = at === null ? -1 : sampleAt(t, at);
    if (i >= 0) {
      rows.push([pointWkt(t.track[i]), "衛星の位置", name, timeText(t.times[i])]);
      looks.push({ size: 7, label: name });
    }
  });
  return { columns: ["SHAPE", "種類", "衛星", "時刻"], rows, looks, colors };
}
