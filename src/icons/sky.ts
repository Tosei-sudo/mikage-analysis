// 天気のアイコン（SQL の関数 CLOUD_ICON の中身）: 雲量（%）を段で分けて、段ごとの文字（☀️ など）を返す。段の数・区切り・文字は
// ダッシュボードごとに決める（「設定…」の「天気アイコン」。layout.sky）。
// 段に絵（同梱の天気の絵か、読み込んだ画像）も選ぶと、表・リスト・詳細・地図の点では文字の代わりに絵を出す（書き出しは文字）。
// DOM なし（単体テストが読む）。
import { type IconSpec, cleanIcon } from "./icons";

export type SkyArt = "sun" | "sunCloud" | "cloudSun" | "cloud" | "clouds";

/** 1 つの段。 */
export interface SkyStep {
  /** この雲量（%）まで。最後の段は 100。 */
  to: number;
  /** CLOUD_ICON が返す文字（段ごとに違う文字）。 */
  text: string;
  /** 同梱の天気の絵。 */
  art?: SkyArt;
  /** 読み込んだ画像（PNG の data URL。art より先）。 */
  image?: string;
}

export const MAX_SKY_STEPS = 10;
export const MAX_SKY_TEXT = 12;

/** はじめの段。 */
export const DEFAULT_SKY: readonly SkyStep[] = [{ to: 20, text: "☀️" }, { to: 50, text: "🌤️" }, { to: 80, text: "⛅" }, { to: 100, text: "☁️" }];

/** 段の組（「天気アイコン」で選ぶと、段を入れ替える）。 */
export const SKY_SETS: [string, readonly SkyStep[]][] = [
  ["絵文字", DEFAULT_SKY],
  ["天気の絵", [{ to: 20, text: "☀️", art: "sun" }, { to: 50, text: "🌤️", art: "sunCloud" }, { to: 80, text: "⛅", art: "cloudSun" }, { to: 100, text: "☁️", art: "cloud" }]],
  ["◎○△×", [{ to: 20, text: "◎" }, { to: 50, text: "○" }, { to: 80, text: "△" }, { to: 100, text: "×" }]],
];

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** 保存した段を読む（形の違うもの・区切りが前の段以下のもの・同じ文字のものは落とす。使える段がない・はじめの段と同じなら undefined）。 */
export function skyStepsOf(v: unknown): SkyStep[] | undefined {
  const out: SkyStep[] = [];
  for (const x of Array.isArray(v) ? v : []) {
    if (!isObj(x) || typeof x.to !== "number" || !Number.isFinite(x.to) || typeof x.text !== "string") continue;
    const text = x.text.trim();
    if (!text || text.length > MAX_SKY_TEXT || out.some((s) => s.text === text) || x.to < 0 || x.to > 100 || (out.length && x.to <= out[out.length - 1].to)) continue;
    const image = cleanIcon({ image: x.image })?.image;
    const art = typeof x.art === "string" && x.art in ART ? (x.art as SkyArt) : undefined;
    out.push({ to: x.to, text, ...(image ? { image } : art ? { art } : {}) });
    if (out.length >= MAX_SKY_STEPS) break;
  }
  if (!out.length) return undefined;
  out[out.length - 1].to = 100;
  return JSON.stringify(out) === JSON.stringify(DEFAULT_SKY) ? undefined : out;
}

/** 段の誤り（なければ ""）。 */
export function skyProblem(steps: readonly SkyStep[], i: number): string {
  const s = steps[i];
  const text = s.text.trim();
  if (!text) return "文字が空";
  if (text.length > MAX_SKY_TEXT) return `文字は ${MAX_SKY_TEXT} 字まで`;
  if (steps.some((x, k) => k < i && x.text.trim() === text)) return "同じ文字の段あり";
  if (i < steps.length - 1 && !(s.to >= 0 && s.to < 100)) return "0〜99 % で指定";
  if (i > 0 && i < steps.length - 1 && !(s.to > steps[i - 1].to)) return "前の段より大きい値で指定";
  return "";
}

// ---- 今の段 -----------------------------------------------------------------------------------------

let steps: readonly SkyStep[] = DEFAULT_SKY;
/** 今の段（開いているダッシュボードのもの）を入れ替える。 */
export function setSkySteps(next: readonly SkyStep[]): void {
  steps = next;
}

/** 雲量 → 段。 */
export const stepFor = (cover: number, list: readonly SkyStep[] = steps): SkyStep => list.find((s) => cover <= s.to) ?? list[list.length - 1];

/** SQL の CLOUD_ICON(雲量): 段の文字（数でない・NULL は NULL）。 */
export function cloudIcon(v: unknown): string | null {
  const n = typeof v === "bigint" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) ? stepFor(n).text : null;
}

/** 文が CLOUD_ICON を使うか。 */
export const usesSky = (text: string): boolean => /\bCLOUD_ICON\s*\(/i.test(text);

// ---- 絵 ---------------------------------------------------------------------------------------------

const SUN = "#f59e0b";
const rays = (x: number, y: number, a: number, b: number) => Array.from({ length: 8 }, (_v, i) => {
  const [c, s] = [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)];
  const at = (r: number) => `${(x + c * r).toFixed(2)} ${(y + s * r).toFixed(2)}`;
  return `M${at(a)}L${at(b)}`;
}).join("");
const sun = (x: number, y: number, r: number) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${SUN}"/><path d="${rays(x, y, r * 1.45, r * 2.1)}" stroke="${SUN}" stroke-width="${(r * 0.42).toFixed(2)}" stroke-linecap="round"/>`;
/** 雲（幅 20・高さ 13 ほど）を (x, y) から k 倍で。 */
const cloud = (x: number, y: number, k: number, fill: string, line: string) =>
  `<path transform="translate(${x} ${y}) scale(${k})" d="M5 13a4.3 4.3 0 0 1-.5-8.57A5.6 5.6 0 0 1 15 3.6a4.75 4.75 0 0 1 .4 9.4z" fill="${fill}" stroke="${line}" stroke-width="${(1.3 / k).toFixed(2)}" stroke-linejoin="round"/>`;
const [LIGHT, LIGHT_LINE, DARK, DARK_LINE] = ["#e2e8f0", "#7c8a9c", "#94a3b8", "#526173"];

/** 同梱の天気の絵（24 × 24 の SVG の中身）。 */
const ART: Record<SkyArt, [label: string, body: string]> = {
  sun: ["晴れ", sun(12, 12, 5)],
  sunCloud: ["晴れ、雲が少し", sun(10.5, 10.5, 4.6) + cloud(10.5, 13, 0.62, LIGHT, LIGHT_LINE)],
  cloudSun: ["くもり、晴れ間あり", sun(15.6, 8, 3.6) + cloud(1.6, 8, 0.92, LIGHT, LIGHT_LINE)],
  cloud: ["くもり", cloud(1.6, 5, 1.04, LIGHT, LIGHT_LINE)],
  clouds: ["厚い雲", cloud(7.6, 3.6, 0.76, DARK, DARK_LINE) + cloud(1, 8.4, 0.92, DARK, DARK_LINE)],
};
export const SKY_ARTS: [SkyArt, string][] = (Object.keys(ART) as SkyArt[]).map((k) => [k, ART[k][0]]);

const svgUrl = (body: string) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 24 24">${body}</svg>`)}`;
const urls = new Map<string, string>();
const kept = (key: string, make: () => string): string => {
  let u = urls.get(key);
  if (u === undefined) urls.set(key, (u = make()));
  return u;
};
export const artUrl = (art: SkyArt): string => kept(art, () => svgUrl(ART[art][1]));

/** 段の絵（絵を選んでいなければ ""）。 */
export const pictureOf = (s: Pick<SkyStep, "art" | "image">): string => s.image ?? (s.art ? artUrl(s.art) : "");

const escape = (s: string) => s.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!);
/** 文字を絵に（地図の点。長い文字は小さく）。 */
const textUrl = (text: string) => kept(`text:${text}`, () => {
  const n = [...text.replace(/[\uFE0E\uFE0F\u200D]/g, "")].length;
  return svgUrl(`<text x="12" y="12.5" text-anchor="middle" dominant-baseline="central" font-size="${(n > 1 ? 22 / n : 19).toFixed(1)}" font-family="system-ui, 'Segoe UI Emoji', 'Noto Color Emoji', sans-serif" font-weight="700" fill="#1f2937" stroke="#ffffff" stroke-width="${n > 1 ? 1.5 : 2}" paint-order="stroke">${escape(text)}</text>`);
});

/** 地図の点の記号: 色の列の値が段の文字なら、その絵か文字の記号（値 → 記号。1 つもなければ null）。 */
export function skyMarks(values: Iterable<unknown>, list: readonly SkyStep[]): Record<string, IconSpec> | null {
  const by = new Map(list.map((s) => [s.text, s]));
  const out: Record<string, IconSpec> = {};
  for (const v of values) {
    const s = typeof v === "string" ? by.get(v) : undefined;
    if (s && !(s.text in out)) out[s.text] = { image: pictureOf(s) || textUrl(s.text), color: SKY_COLOR, size: SKY_SIZE };
  }
  return Object.keys(out).length ? out : null;
}
/** 記号の色の代わり（画像を読むまでの丸・3D マップの縦線）と、地図での大きさ（半径の px）。 */
const SKY_COLOR = "#64748b";
const SKY_SIZE = 12;

/** 凡例の行: 名前が段の文字なら、その記号・雲量の範囲・段の順（なければ null）。 */
export function skyKey(name: string, list: readonly SkyStep[]): { url: string; label: string; at: number } | null {
  const i = list.findIndex((s) => s.text === name);
  if (i < 0) return null;
  const s = list[i];
  return { url: pictureOf(s) || textUrl(s.text), label: `雲量 ${i ? list[i - 1].to : 0}〜${s.to} %`, at: i };
}

// ---- 文字の中の段の文字を絵に ------------------------------------------------------------------------

export type SkyPart = string | SkyStep;

/**
 * 文字を、段の文字の所で分ける関数（絵のある段だけ。1 つもなければ null）。字や数字を含む段の文字（「晴」）は、前後が字・数字でない所だけ
 * （「晴海」の「晴」は分けない）。
 */
export function skySplitter(list: readonly SkyStep[]): ((text: string) => SkyPart[] | null) | null {
  const drawn = list.filter((s) => pictureOf(s)).sort((a, b) => b.text.length - a.text.length);
  if (!drawn.length) return null;
  const W = "[\\p{L}\\p{N}]";
  const find = new RegExp(drawn.map(({ text }) => {
    const t = text.replace(/[.*+?^${}()|[\]\\/-]/g, "\\$&");
    return /[\p{L}\p{N}]/u.test(text) ? `(?<!${W})${t}(?!${W})` : t;
  }).join("|"), "gu");
  const by = new Map(drawn.map((s) => [s.text, s]));
  return (text) => {
    const out: SkyPart[] = [];
    let at = 0;
    for (const m of text.matchAll(find)) {
      if (m.index > at) out.push(text.slice(at, m.index));
      out.push(by.get(m[0])!);
      at = m.index + m[0].length;
    }
    if (!at) return null;
    if (at < text.length) out.push(text.slice(at));
    return out;
  };
}
