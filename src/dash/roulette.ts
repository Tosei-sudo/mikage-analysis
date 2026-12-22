// ダッシュボードの隠し部品「ルーレット」（遊び心、2026-12-19）。DOM なし（単体テストが読む）。
// 出し方: ダッシュボードの編集中に ↑↑↓↓←→←→BA（SECRET）と押すと、「パネルを追加」の一番下に（あみだくじ amida.ts といっしょに）出る。出したことはブラウザに
// 残さない（ページを開き直すとまた隠れる）。置いたルーレットはほかのパネルと同じにダッシュボードへ残り、見る人も回せる。
// ヘルプには載せない（隠し部品のため。tsudo 2026-12-19）。
// 候補は手で書く（1 行 1 つ。「佐藤 *2」で当たりやすさ 2 倍）か、データの列の値（ほかのパネルの選択で絞ったあとの値。重みは件数・列の合計）。
// 当たりは偏りのない乱数（crypto）で先に決め、扇の大きさは重みに比例。回すのはその扇の中に止まるように。
import { quoteName } from "../sql/text";

export type RouletteFrom = "hand" | "data";
/** 重み: "" は等しく、count は件数、sum は of の列の合計。 */
export type RouletteWeigh = "" | "count" | "sum";
export type RouletteSpeed = "short" | "normal" | "long";

export interface RouletteSpec {
  from: RouletteFrom;
  /** 手で書いた候補（1 行 1 つ。「名前 *2」で重み 2）。 */
  items: string;
  /** データの候補の列。 */
  column: string;
  weigh: RouletteWeigh;
  /** 重みの合計を取る列（weigh が sum のとき）。 */
  of: string;
  /** 当たりでほかのパネルを絞り込む（データの候補のとき）。 */
  link: boolean;
  /** 当たりを次から外す（順番決め。外したものは「戻す」まで画面の中だけ）。 */
  drop: boolean;
  speed: RouletteSpeed;
}

export const ROULETTE_FROMS: [RouletteFrom, string][] = [["hand", "手で書く"], ["data", "データの列から"]];
export const ROULETTE_WEIGHS: [RouletteWeigh, string][] = [["", "なし（等しく）"], ["count", "件数（多い値ほど当たりやすく）"], ["sum", "列の合計"]];
/** 回る時間（ミリ秒）と回る数。 */
export const ROULETTE_SPEEDS: [RouletteSpeed, string, number, number][] = [["short", "短い", 2000, 3], ["normal", "ふつう", 4500, 6], ["long", "じらす", 8000, 9]];
/** 動きを減らす設定のパソコンでの回る時間（ミリ秒）。 */
export const CALM_MS = 600;
/** 手で書く候補の長さの上限（文字）。 */
export const MAX_ITEMS_TEXT = 4000;
/** 扇の数の上限（これより多いときは先頭から）。 */
export const MAX_SLICES = 500;
/** これまでの当たりを覚える数（画面の中だけ）。 */
export const MAX_HISTORY = 10;
/** データの候補の問いの重みの列（データの列と重ならない名前。選択の連動は候補の列だけで）。 */
export const WEIGHT_COLUMN = "ルーレットの重み";

/** 隠しコマンド（KeyboardEvent.code。かな入力・大文字でも同じ）。 */
export const SECRET = ["ArrowUp", "ArrowUp", "ArrowDown", "ArrowDown", "ArrowLeft", "ArrowRight", "ArrowLeft", "ArrowRight", "KeyB", "KeyA"] as const;

/** 押したキーを足す（最後の 10 個だけ持つ）。open: 隠しコマンドがそろった。 */
export function secretStep(typed: readonly string[], code: string): { typed: string[]; open: boolean } {
  const next = [...typed, code].slice(-SECRET.length);
  return { typed: next, open: next.length === SECRET.length && next.every((c, i) => c === SECRET[i]) };
}

export const newRoulette = (): RouletteSpec => ({ from: "hand", items: "", column: "", weigh: "", of: "", link: true, drop: false, speed: "normal" });

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");

/** 読み込んだ値 → ルーレットの決め方（読めない値は既定）。 */
export function rouletteOf(v: unknown): RouletteSpec {
  const d = newRoulette();
  if (!isObj(v)) return d;
  return {
    from: ROULETTE_FROMS.some(([k]) => k === v.from) ? (v.from as RouletteFrom) : d.from,
    items: text(v.items, MAX_ITEMS_TEXT),
    column: text(v.column, 200),
    weigh: ROULETTE_WEIGHS.some(([k]) => k === v.weigh) ? (v.weigh as RouletteWeigh) : d.weigh,
    of: text(v.of, 200),
    link: v.link !== false,
    drop: v.drop === true,
    speed: ROULETTE_SPEEDS.some(([k]) => k === v.speed) ? (v.speed as RouletteSpeed) : d.speed,
  };
}

/** 扇 1 つ。row はデータの候補のとき、パネルの答えの行（当たりの選択に使う）。 */
export interface Slice {
  label: string;
  weight: number;
  row?: number;
}

/** 手で書いた候補 → 扇（空の行は飛ばし、同じ名前は重みを足す。「名前 *2」「名前 ×2」「名前 ＊２」で重み 2、0 以下は外す）。 */
export function parseItems(text: string): Slice[] {
  const out: Slice[] = [];
  const at = new Map<string, number>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(.*?)\s*[*＊×]\s*([0-9０-９]+(?:[.．][0-9０-９]+)?)$/.exec(line);
    const label = (m ? m[1] : line).trim();
    const weight = m ? Number(m[2].normalize("NFKC")) : 1;
    if (!label || !Number.isFinite(weight) || weight <= 0) continue;
    const i = at.get(label);
    if (i !== undefined) {
      out[i].weight += weight;
      continue;
    }
    if (out.length >= MAX_SLICES) continue;
    at.set(label, out.length);
    out.push({ label, weight });
  }
  return out;
}

/** データの候補の問い（候補の列の値ごとに 1 行、重みの列つき。空の値は除く）。 */
export function rouletteSql(data: string, spec: Pick<RouletteSpec, "column" | "weigh" | "of">): string {
  if (!data || !spec.column) return "";
  const c = quoteName(spec.column);
  const w = spec.weigh === "sum" && spec.of ? `SUM(${quoteName(spec.of)})` : "COUNT(*)";
  return `SELECT ${c}, ${w} AS ${quoteName(WEIGHT_COLUMN)} FROM ${quoteName(data)} WHERE ${c} IS NOT NULL AND TRIM(CAST(${c} AS TEXT)) <> '' GROUP BY ${c} ORDER BY ${c}`;
}

/** パネルの答え（rouletteSql の結果）→ 扇（重みが 0 以下・数でない値は外す）。 */
export function slicesOfAnswer(columns: string[], rows: unknown[][], weigh: RouletteWeigh): Slice[] {
  const wi = columns.indexOf(WEIGHT_COLUMN);
  const out: Slice[] = [];
  rows.forEach((r, i) => {
    if (out.length >= MAX_SLICES) return;
    const v = r[0];
    if (v === null || v === undefined || String(v).trim() === "") return;
    const weight = weigh ? Number(wi >= 0 ? r[wi] : 1) : 1;
    if (!Number.isFinite(weight) || weight <= 0) return;
    out.push({ label: String(v), weight, row: i });
  });
  return out;
}

/** 扇の角度（上から時計回りの度。重みに比例）。 */
export function sliceAngles(slices: readonly Slice[]): [number, number][] {
  const total = slices.reduce((s, x) => s + x.weight, 0);
  let at = 0;
  return slices.map((x, i) => {
    const start = at;
    at = i === slices.length - 1 ? 360 : at + (x.weight / total) * 360;
    return [start, at];
  });
}

/** 偏りのない 0 以上 1 未満の乱数（53 ビット）。 */
export function fairRandom(): number {
  const a = new Uint32Array(2);
  crypto.getRandomValues(a);
  return (a[0] * 2 ** 21 + (a[1] >>> 11)) / 2 ** 53;
}

/** 重みに比例して 1 つ選ぶ（r は 0 以上 1 未満。候補なしは -1）。 */
export function pickIndex(weights: readonly number[], r: number): number {
  const total = weights.reduce((s, w) => s + (w > 0 ? w : 0), 0);
  if (!(total > 0)) return -1;
  let x = r * total;
  let last = -1;
  for (let i = 0; i < weights.length; i++) {
    if (!(weights[i] > 0)) continue;
    last = i;
    if (x < weights[i]) return i;
    x -= weights[i];
  }
  return last;
}

/** 正の角度（0 以上 360 未満）。 */
export const norm = (deg: number) => ((deg % 360) + 360) % 360;

/**
 * 止める回転（度。時計回り、今より turns 回以上先）: 扇 [start, end) の中（端から 15% より内側、r で決める）が上の矢印に来るところ。
 * 回転 R のとき、上に来るのは扇の角度 a = -R（a + R ≡ 0）。
 */
export function stopAt(current: number, [start, end]: [number, number], turns: number, r: number): number {
  const landing = start + (end - start) * (0.15 + 0.7 * r);
  return current + turns * 360 + norm(-landing - current);
}

/** 回転 rotation のとき上の矢印にある扇（なしは -1）。 */
export function sliceAt(rotation: number, angles: readonly [number, number][]): number {
  const a = norm(-rotation);
  return angles.findIndex(([s, e]) => a >= s && a < e);
}

/** 回り方（0〜1 → 0〜1。じらすは最後をうんとゆっくり）。 */
export function ease(t: number, speed: RouletteSpeed): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - (1 - x) ** (speed === "long" ? 5 : speed === "short" ? 2.5 : 3.5);
}

/** 扇の色（グラフの --s1〜--s8 の番号 0〜7。となり合う扇、最後と最初も同じ色にしない）。 */
export function sliceColors(n: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let c = i % 8;
    if (i === n - 1 && n > 1 && c === out[0]) c = [1, 2, 3, 4, 5, 6, 7].find((k) => k !== out[0] && k !== out[i - 1])!;
    out.push(c);
  }
  return out;
}

/** 扇に書く文字（長いものは … で切る）。 */
export const fitLabel = (label: string, max: number) => ([...label].length <= max ? label : `${[...label].slice(0, Math.max(1, max - 1)).join("")}…`);
