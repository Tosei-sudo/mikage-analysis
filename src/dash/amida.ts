// ダッシュボードの隠し部品「あみだくじ」（遊び心、2026-12-22）。DOM なし（単体テストが読む）。
// 出し方はルーレットと同じ隠しコマンド（roulette.ts の SECRET）。ヘルプには載せない。
// 参加者（2〜20 人。手で書くか、データの列の値）と結果（手で書く。「当番 *2」で 2 本、足りない分は「はずれ」）を縦線で結ぶ。
// 結果の置き場所は偏りのない乱数（crypto）で混ぜる: 横線がどうなっていても（自分で足しても）、どの位置でも当たりやすさは同じ。
import { quoteName } from "../sql/text";
import { ROULETTE_FROMS, parseItems, type RouletteFrom } from "./roulette";

export type AmidaSpeed = "short" | "normal" | "long";

export interface AmidaSpec {
  from: RouletteFrom;
  /** 手で書いた参加者（1 行に 1 人。同じ名前も別の人）。 */
  people: string;
  /** データの参加者の列。 */
  column: string;
  /** 結果（1 行に 1 つ。「当番 *2」で 2 本）。 */
  results: string;
  /** 結果が人数より少ないときの、残りの言葉。 */
  blank: string;
  speed: AmidaSpeed;
}

/** たどる時間（ミリ秒、上から下まで）。 */
export const AMIDA_SPEEDS: [AmidaSpeed, string, number][] = [["short", "短い", 1200], ["normal", "ふつう", 3200], ["long", "じらす", 8000]];
export const MIN_PEOPLE = 2;
export const MAX_PEOPLE = 20;
/** 結果の本数の上限（これより多い分は使わない）。 */
export const MAX_RESULTS = 100;
export const BLANK = "はずれ";
const MAX_TEXT = 4000;

export const newAmida = (): AmidaSpec => ({ from: "hand", people: "", column: "", results: "", blank: BLANK, speed: "normal" });

const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** 読み込んだ値 → あみだくじの決め方（読めない値は既定）。 */
export function amidaOf(v: unknown): AmidaSpec {
  const d = newAmida();
  if (!v || typeof v !== "object" || Array.isArray(v)) return d;
  const x = v as Record<string, unknown>;
  return {
    from: ROULETTE_FROMS.some(([k]) => k === x.from) ? (x.from as RouletteFrom) : d.from,
    people: text(x.people, MAX_TEXT),
    column: text(x.column, 200),
    results: text(x.results, MAX_TEXT),
    blank: text(x.blank, 100).trim() || d.blank,
    speed: AMIDA_SPEEDS.some(([k]) => k === x.speed) ? (x.speed as AmidaSpeed) : d.speed,
  };
}

/** 手で書いた参加者（空の行は飛ばす）。 */
export const parsePeople = (s: string): string[] => s.split(/\r?\n/).map((x) => x.trim()).filter(Boolean);

/** 手で書いた結果 → 1 本ずつ（「当番 *2」は 2 本。書き方はルーレットの候補と同じ）。 */
export const parseResults = (s: string): string[] =>
  parseItems(s).flatMap(({ label, weight }) => Array<string>(Math.min(MAX_RESULTS, Math.floor(weight))).fill(label)).slice(0, MAX_RESULTS);

/** データの参加者の問い（列の値ごとに 1 行。空の値は除く。多すぎるかどうかが分かるよう、上限より 1 つ多く）。 */
export function amidaSql(data: string, spec: Pick<AmidaSpec, "column">): string {
  if (!data || !spec.column) return "";
  const c = quoteName(spec.column);
  return `SELECT DISTINCT ${c} FROM ${quoteName(data)} WHERE ${c} IS NOT NULL AND TRIM(CAST(${c} AS TEXT)) <> '' ORDER BY ${c} LIMIT ${MAX_PEOPLE + 1}`;
}

/** 混ぜる（どの並びも同じ確からしさ。rand は 0 以上 1 未満）。 */
export function shuffle<T>(list: readonly T[], rand: () => number): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** 下に置く結果（n 本。足りない分は blank、多いときはくじで n 本だけ）。 */
export function placeResults(results: readonly string[], n: number, blank: string, rand: () => number): string[] {
  const all = [...results, ...Array<string>(Math.max(0, n - results.length)).fill(blank)];
  return shuffle(all, rand).slice(0, n);
}

/** 横線: gap は左の縦線の番号（gap と gap+1 を結ぶ）、at は上からの位置（0〜1）。 */
export interface Rung {
  gap: number;
  at: number;
}
/** となりどうし（同じ縦線につながる横線）をこれより近づけない（どちらへ曲がるかが見て分かるように）。 */
export const RUNG_APART = 0.025;
/** 横線を引けるところ（上と下は少し空ける）。 */
const TOP = 0.04;
const BOTTOM = 0.96;

/** 1 つの間の横線の、いちばん少ない数。 */
const MIN_RUNGS = 3;

/** 縦線 n 本の横線（段に分けて、同じ段ではとなり合わせない。どの間にも MIN_RUNGS 本以上）。 */
export function makeRungs(n: number, rand: () => number): Rung[] {
  if (n < 2) return [];
  const levels = Math.min(16, Math.max(11, 7 + n));
  const on: boolean[][] = [];
  for (let l = 0; l < levels; l++) {
    // 間を決まった順に見ると左の端に片寄るので、段ごとに混ぜた順で
    const row = Array<boolean>(n - 1).fill(false);
    for (const g of shuffle([...row.keys()], rand)) row[g] = !row[g - 1] && !row[g + 1] && rand() < 0.6;
    on.push(row);
  }
  const count = (g: number) => on.reduce((s, row) => s + (row[g] ? 1 : 0), 0);
  for (let g = 0; g < n - 1; g++) {
    // 足りない間に足す。となりの横線がある段では、となりが多いときだけ入れ替える（段は 11 以上、ふさがるのは多くて 6 段なので、必ず足せる）
    for (const l of shuffle([...on.keys()], rand)) {
      if (count(g) >= MIN_RUNGS) break;
      if (on[l][g] || [g - 1, g + 1].some((x) => on[l][x] && count(x) <= MIN_RUNGS)) continue;
      if (g > 0) on[l][g - 1] = false;
      if (g < n - 2) on[l][g + 1] = false;
      on[l][g] = true;
    }
  }
  const step = (BOTTOM - TOP) / levels;
  // 段の中で上下に少しずらす（となりの段とは、段の高さの半分以上空く）
  return on.flatMap((row, l) => row.flatMap((yes, gap) => (yes ? [{ gap, at: TOP + step * (l + 0.5 + (rand() - 0.5) * 0.5) }] : []))).sort((a, b) => a.at - b.at);
}

/** 足す横線の位置（at の近くで、つながる縦線のほかの横線から離れたところ。近くに空きがなければ null）。 */
export function placeRung(rungs: readonly Rung[], gap: number, at: number): Rung | null {
  const near = rungs.filter((r) => Math.abs(r.gap - gap) <= 1).map((r) => r.at);
  const free = (y: number) => y >= TOP && y <= BOTTOM && near.every((x) => Math.abs(x - y) >= RUNG_APART - 1e-9);
  const from = Math.min(BOTTOM, Math.max(TOP, at));
  const tries = [from, ...near.flatMap((x) => [x - RUNG_APART, x + RUNG_APART])].filter(free).sort((a, b) => Math.abs(a - from) - Math.abs(b - from));
  return tries.length && Math.abs(tries[0] - from) <= 3 * RUNG_APART ? { gap, at: tries[0] } : null;
}

/** たどる: 上の start 番目 → 下の何番目か（end）と、通る点（[縦線の番号, 上からの位置]）。 */
export function trace(rungs: readonly Rung[], start: number): { end: number; points: [number, number][] } {
  let at = start;
  const points: [number, number][] = [[at, 0]];
  for (const r of [...rungs].sort((a, b) => a.at - b.at)) {
    if (r.gap !== at && r.gap !== at - 1) continue;
    const next = r.gap === at ? at + 1 : at - 1;
    points.push([at, r.at], [next, r.at]);
    at = next;
  }
  points.push([at, 1]);
  return { end: at, points };
}

/** 折れ線の、長さで k（0〜1）のところまで。 */
export function along(points: readonly [number, number][], k: number): [number, number][] {
  const len = points.slice(1).map(([x, y], i) => Math.hypot(x - points[i][0], y - points[i][1]));
  let left = len.reduce((s, x) => s + x, 0) * Math.min(1, Math.max(0, k));
  const out: [number, number][] = [points[0]];
  for (let i = 0; i < len.length; i++) {
    if (left >= len[i]) {
      out.push(points[i + 1]);
      left -= len[i];
      continue;
    }
    const t = len[i] ? left / len[i] : 0;
    const [[x0, y0], [x1, y1]] = [points[i], points[i + 1]];
    out.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t]);
    break;
  }
  return out;
}

/** 進み方（0〜1 → 0〜1。じらすは下に近づくほどゆっくり）。 */
export function pace(t: number, speed: AmidaSpeed): number {
  const x = Math.min(1, Math.max(0, t));
  return speed === "long" ? 1 - (1 - x) ** 2 : x;
}

/** 名前・結果の書き方: 横に 1 行・横に 2 行・縦書き（widest はいちばん長い文字の幅、gap は縦線の間）。 */
export type LabelMode = "one" | "two" | "tall";
export function labelMode(widest: number, gap: number): LabelMode {
  const room = gap - LABEL_PAD;
  if (widest <= room) return "one";
  return room >= 36 && widest <= room * 1.7 ? "two" : "tall";
}
/** 札の左右の余白・枠・となりとの間（px）。 */
export const LABEL_PAD = 14;
/** 札の高さ（px。縦書きはいちばん長い文字まで、画面の高さの 3 割で切る）。 */
export const labelHeight = (mode: LabelMode, widest: number, h: number): number =>
  mode === "one" ? 26 : mode === "two" ? 40 : Math.round(Math.max(44, Math.min(widest + 16, h * 0.3)));

/** 全員の結果の 1 行（はずれは書かない。はずれがなければ全員）。 */
export function summary(people: readonly string[], got: readonly string[], blank: string): string {
  const rows = people.map((name, i) => [name, got[i]] as const);
  const hits = rows.filter(([, r]) => r !== blank);
  return (hits.length ? hits : rows).map(([name, r]) => `${name}: ${r}`).join("・");
}

/** 写す文字（題と、1 行に 1 人）。 */
export const copyText = (title: string, people: readonly string[], got: readonly string[]): string =>
  [title, ...people.map((name, i) => `${name}: ${got[i]}`)].filter(Boolean).join("\n");
