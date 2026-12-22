// ダッシュボードの見た目（文字の大きさ・色・枠）: 全体（layout.look）と、パネルごと（panel.look。決めた所だけ全体より優先）。
// 決めた色から、画面の色の変数（src/styles.css と同じ名前）をひとそろい作る。文字の色を決めなければ、背景で読める色を選ぶ。
// DOM なし（単体テストが読む）。
import { contrast, rgb } from "../map/colors";

/** グラフの配色（8 色。明るい背景・暗い背景で同じ色相）。 */
export type PaletteId = "standard" | "deep" | "blue" | "distinct";

/** 見た目（なしは標準。色は #rrggbb）。 */
export interface PanelLook {
  /** 本文・題の文字の大きさ（%）。 */
  text?: number;
  head?: number;
  /** 背景・文字・題・枠線。 */
  bg?: string;
  ink?: string;
  title?: string;
  line?: string;
  chart?: PaletteId;
  /** false は題の行を出さない（マウスを乗せたときに、メニューだけ出す）。true は、全体で出さないときもこのパネルは出す。 */
  header?: boolean;
  /** false は枠線なし。true は、全体でなしのときもこのパネルはあり。 */
  frame?: boolean;
  /** 角の丸み（px）。 */
  round?: number;
}
/** 全体の見た目: パネルの見た目の既定と、画面の背景・強調の色（ボタン・選択）。 */
export interface BoardLook extends PanelLook {
  page?: string;
  accent?: string;
}

/** 文字の大きさ（%）・角の丸み（px）の範囲。 */
export const TEXT_RANGE: [number, number] = [60, 250];
export const ROUND_RANGE: [number, number] = [0, 32];
export const ROUND_PX = 8;

const PANEL_COLORS = ["bg", "ink", "title", "line"] as const;
export type ColorKey = (typeof PANEL_COLORS)[number] | "page" | "accent";
const HEX = /^#[0-9a-f]{6}$/i;

/** 読み込んだ値 → 見た目（読めない所・標準と同じ所は残さない。なければ undefined）。board: 全体の見た目。 */
export function lookOf(v: unknown, board: true): BoardLook | undefined;
export function lookOf(v: unknown, board?: false): PanelLook | undefined;
export function lookOf(v: unknown, board = false): BoardLook | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const x = v as Record<string, unknown>;
  const out: BoardLook = {};
  const num = (n: unknown, [lo, hi]: [number, number]) => (typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : undefined);
  // パネルごとの値は、標準と同じでも残す（全体を変えたパネルだけ標準に、ができるように）
  const text = num(x.text, TEXT_RANGE), head = num(x.head, TEXT_RANGE), round = num(x.round, ROUND_RANGE);
  if (text !== undefined && !(board && text === 100)) out.text = text;
  if (head !== undefined && !(board && head === 100)) out.head = head;
  if (round !== undefined && !(board && round === ROUND_PX)) out.round = round;
  for (const k of board ? ([...PANEL_COLORS, "page", "accent"] as const) : PANEL_COLORS) if (typeof x[k] === "string" && HEX.test(x[k])) out[k] = x[k].toLowerCase();
  if (PALETTES.some((p) => p.id === x.chart) && !(board && x.chart === "standard")) out.chart = x.chart as PaletteId;
  if (x.header === false || (!board && x.header === true)) out.header = x.header;
  if (x.frame === false || (!board && x.frame === true)) out.frame = x.frame;
  return Object.keys(out).length ? out : undefined;
}

// ---- 色の計算 ---------------------------------------------------------------------------------------

/** a に b を t（0〜1）だけ混ぜる。 */
export function mix(a: string, b: string, t: number): string {
  const [p, q] = [rgb(a), rgb(b)];
  return "#" + p.map((v, i) => Math.round(v + (q[i] - v) * t).toString(16).padStart(2, "0")).join("");
}
/** その色の上で読める文字の色（いつもの文字の色で足りなければ、黒か白）。 */
export function readable(bg: string): string {
  const [dark, light] = [STANDARD.light["--foreground"], STANDARD.dark["--foreground"]];
  const best = contrast(bg, dark) >= contrast(bg, light) ? dark : light;
  if (contrast(bg, best) >= 4.5) return best;
  return contrast(bg, "#000000") >= contrast(bg, "#ffffff") ? "#000000" : "#ffffff";
}
/** 暗い背景か（明るい文字のほうが読めるか）。 */
export const isDarkColor = (bg: string) => contrast(bg, "#ffffff") > contrast(bg, "#111111");
/** 背景から fg へ、比が need になるまで to を混ぜる。 */
function until(color: string, to: string, bg: string, need: number): string {
  for (let t = 0; t < 1; t += 0.1) {
    const c = mix(color, to, t);
    if (contrast(c, bg) >= need) return c;
  }
  return to;
}

// ---- 色のひとそろい ----------------------------------------------------------------------------------

export type Tokens = Record<string, string>;
const series = (list: string) => Object.fromEntries(list.split(" ").map((c, i) => [`--s${i + 1}`, c]));

/** 標準の色（src/styles.css と同じ。単体テストで照らす）。 */
export const STANDARD: Record<"light" | "dark", Tokens> = {
  light: {
    "--background": "#ffffff", "--foreground": "#1d2433", "--card": "#ffffff", "--card-foreground": "#1d2433", "--popover": "#ffffff", "--popover-foreground": "#1d2433",
    "--primary": "#2257c9", "--primary-foreground": "#ffffff", "--secondary": "#f0f2f5", "--secondary-foreground": "#1d2433", "--muted": "#f0f2f5", "--muted-foreground": "#5d6677",
    "--accent": "#e7eefc", "--accent-foreground": "#1d2433", "--destructive": "#c62828", "--border": "#d8dce3", "--input": "#c9ced8", "--ring": "#2257c9",
    "--warning": "#9a6200", "--success": "#1b7f3b", "--page": "#f6f7f9", "--board": "#ffffff", "--surface": "#ffffff", "--edge": "rgba(60, 66, 80, 0.28)", "--edge-strong": "#191919",
    ...series("#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17 #6a4ce2 #ec4647"),
  },
  dark: {
    "--background": "#2b2b2b", "--foreground": "#f0f0f0", "--card": "#2b2b2b", "--card-foreground": "#f0f0f0", "--popover": "#363636", "--popover-foreground": "#f0f0f0",
    "--primary": "#56ade8", "--primary-foreground": "#141414", "--secondary": "#404040", "--secondary-foreground": "#f0f0f0", "--muted": "#363636", "--muted-foreground": "#b8b8b8",
    "--accent": "#2b465f", "--accent-foreground": "#f0f0f0", "--destructive": "#fe7863", "--border": "#4a4a4a", "--input": "#616161", "--ring": "#56ade8",
    "--warning": "#f0b05a", "--success": "#74cf8a", "--page": "#212121", "--board": "#212121", "--surface": "#2b2b2b", "--edge": "rgba(235, 235, 235, 0.22)", "--edge-strong": "#f0f0f0",
    ...series("#4c90df #dd7445 #41a78c #c8913c #d8608e #42ab45 #9b8fe3 #e17170"),
  },
};

/** 配色（light・dark は背景の明暗ごと）。deep・distinct は色覚の見分けと背景とのコントラスト 3:1 を計算で確かめたもの。 */
export const PALETTES: { id: PaletteId; label: string; light: string; dark: string }[] = [
  { id: "standard", label: "標準", light: "#257de0 #f47230 #00b894 #f2a600 #ee7fac #008a17 #6a4ce2 #ec4647", dark: "#4c90df #dd7445 #41a78c #c8913c #d8608e #42ab45 #9b8fe3 #e17170" },
  { id: "deep", label: "深い色", light: "#008571 #99481e #0088b7 #845200 #8861a4 #75881e #577acb #be5f69", dark: "#00a48e #bb663e #0596c6 #a87430 #ab83c9 #8ea33e #5b7fd0 #c1626c" },
  { id: "blue", label: "青の濃淡", light: "#0e3d7e #257de0 #84b9f3 #5b7796 #1757ac #519ced #a9b9cc #39506b", dark: "#84b9f3 #338ced #1f5fae #a7bbd1 #cfe2fa #519ced #7790ab #2a6fc4" },
  { id: "distinct", label: "見分けやすい色", light: "#3398f9 #573600 #00846a #81035e #00409b #bf4301 #af9300 #8d58ba", dark: "#91edff #ffd240 #00c080 #ea87e8 #1f7da1 #c44c46 #bb8c00 #8d70e4" },
];
export const paletteColors = (id: PaletteId | undefined, dark: boolean): string[] => (PALETTES.find((p) => p.id === id) ?? PALETTES[0])[dark ? "dark" : "light"].split(" ");

/** 背景・文字・枠線・強調・配色 → 色のひとそろい（決めていない所は標準のまま。背景か文字を決めたら、薄い字・線・面もそれに合わせる）。 */
export function tokensOf(l: BoardLook, dark: boolean): Tokens {
  const std = STANDARD[dark ? "dark" : "light"];
  const out: Tokens = { ...std };
  const bg = l.bg ?? std["--card"];
  const own = Boolean(l.bg || l.ink);
  const ink = l.ink ?? (l.bg ? readable(bg) : std["--foreground"]);
  if (own) {
    for (const k of ["--background", "--card", "--surface", "--board"]) out[k] = bg;
    for (const k of ["--foreground", "--card-foreground", "--popover-foreground", "--secondary-foreground", "--accent-foreground", "--edge-strong"]) out[k] = ink;
    out["--popover"] = mix(bg, ink, dark ? 0.06 : 0);
    out["--muted"] = out["--secondary"] = mix(bg, ink, 0.07);
    out["--border"] = mix(bg, ink, 0.17);
    out["--input"] = mix(bg, ink, 0.28);
    // 薄い字: 文字の色を背景へ寄せる（読める差が残るところまで）
    out["--muted-foreground"] = until(mix(ink, bg, 0.35), ink, bg, 4.5);
    for (const k of ["--destructive", "--warning", "--success"]) out[k] = until(std[k], ink, bg, 3);
  }
  if (l.line) out["--border"] = l.line;
  if (l.accent || own) {
    const primary = l.accent ?? until(std["--primary"], ink, bg, 3);
    out["--primary"] = out["--ring"] = primary;
    out["--primary-foreground"] = contrast(primary, "#ffffff") >= 3.5 ? "#ffffff" : "#141414";
    out["--accent"] = mix(bg, primary, dark ? 0.28 : 0.13);
  }
  // 配色: 決めた背景に沈む色は、文字の色へ寄せる
  paletteColors(l.chart, dark).forEach((c, i) => { out[`--s${i + 1}`] = l.bg ? until(c, ink, bg, 2) : c; });
  return out;
}

const COLORED = ["bg", "ink", "line", "chart", "accent", "page"] as const;
const colored = (l: BoardLook | undefined) => Boolean(l && COLORED.some((k) => l[k]));

/** 画面全体（上の欄・窓・パネルの外）の明暗と色。tokens は標準と違うときだけ。 */
export function boardShown(look: BoardLook | undefined, dark: boolean): { dark: boolean; tokens: Tokens | null } {
  const d = look?.page ? isDarkColor(look.page) : dark;
  if (!look || !(look.page || look.accent || look.chart)) return { dark: d, tokens: null };
  const tokens = tokensOf({ bg: look.page, line: look.page ? look.line : undefined, accent: look.accent, chart: look.chart }, d);
  if (look.page) tokens["--page"] = look.page;
  return { dark: d, tokens };
}

/** パネルに当てる見た目。 */
export interface Shown {
  /** 色のひとそろい（グラフなど canvas に描くものが読む）。 */
  tokens: Tokens;
  /** 画面全体と違う色か（パネルの要素に変数を当てる）。 */
  own: boolean;
  dark: boolean;
  /** 本文・題の倍率（1 が標準）。 */
  text: number;
  head: number;
  /** 題の色（"" は文字の色）。 */
  title: string;
  header: boolean;
  frame: boolean;
  round: number;
  /** 色の組の名前（変わったら canvas を描き直す）。 */
  key: string;
}

/** 全体とパネルの見た目 → そのパネルに当てるもの。dark は決めた明るさ（パソコンの設定）で暗いか。 */
export function panelShown(board: BoardLook | undefined, panel: PanelLook | undefined, dark: boolean): Shown {
  const root = boardShown(board, dark);
  const l: BoardLook = { ...board, ...panel };
  // 背景だけを決めたパネルは、全体の文字・枠線の色を引き継がない（その背景に合う色に）
  if (panel?.bg && !panel.ink) delete l.ink;
  if (panel?.bg && !panel.line) delete l.line;
  const d = l.bg ? isDarkColor(l.bg) : root.dark;
  if (panel?.bg && !panel.title && l.title && contrast(l.title, panel.bg) < 3) delete l.title;
  const own = colored(board) || colored(panel) || d !== root.dark;
  const tokens = tokensOf(l, d);
  return {
    tokens, own, dark: d, text: (l.text ?? 100) / 100, head: (l.head ?? 100) / 100, title: l.title ?? "", header: l.header !== false, frame: l.frame !== false,
    round: l.round ?? ROUND_PX, key: own ? Object.values(tokens).join() : d ? "dark" : "light",
  };
}

/** 中身を拡大しないパネル（地図・3D マップ・立体・カレンダー: 絵を大きくしても読みやすくならない・置く所を px で測る）。文字の大きさの変数だけを当てる。 */
export const plainBody = (p: { kind: string; view?: { part: string } | null }): boolean =>
  p.kind === "map" || p.kind === "map3d" || p.kind === "calendar" || (p.kind === "view" && ["image_view", "moving", "spatial", "building_3d"].includes(p.view?.part ?? ""));

/** 文字の大きさの変数（Tailwind の text-xs など）。 */
export const textVars = (k: number): Tokens => (k === 1 ? {} : { "--fs": String(k), "--text-xs": `calc(0.75rem * ${k})`, "--text-sm": `calc(0.875rem * ${k})`, "--text-base": `calc(1rem * ${k})`, "--text-lg": `calc(1.125rem * ${k})` });

// ---- テンプレート -----------------------------------------------------------------------------------------

/** 全体のテンプレート（色だけ。文字の大きさ・枠はそのまま）。標準は色を消す。 */
export const PRESETS: { id: string; label: string; look: Pick<BoardLook, ColorKey | "chart"> }[] = [
  { id: "standard", label: "標準", look: {} },
  { id: "navy", label: "紺", look: { page: "#0c1a30", bg: "#13284a", line: "#294873", accent: "#5cb8ee", chart: "standard" } },
  { id: "cream", label: "生成り", look: { page: "#f4eee2", bg: "#fffdf7", line: "#dccfb6", accent: "#0f766e", chart: "deep" } },
  { id: "contrast", label: "強い対比", look: { page: "#000000", bg: "#0d0d0d", ink: "#ffffff", line: "#8c8c8c", accent: "#ffd400", chart: "distinct" } },
];
const PRESET_KEYS = [...PANEL_COLORS, "page", "accent", "chart"] as const;
/** テンプレートの色に入れ替える（文字の大きさ・枠は残す）。 */
export function withPreset(look: BoardLook | undefined, id: string): BoardLook | undefined {
  const rest: BoardLook = { ...look };
  for (const k of PRESET_KEYS) delete rest[k];
  return lookOf({ ...rest, ...PRESETS.find((p) => p.id === id)?.look }, true);
}
/** 今の色のテンプレート（どれとも違えば ""）。 */
export function presetOf(look: BoardLook | undefined): string {
  const sig = (l: BoardLook | undefined) => PRESET_KEYS.map((k) => (k === "chart" && l?.chart === "standard" ? "" : l?.[k] ?? "")).join("|");
  return PRESETS.find((p) => sig(p.look) === sig(look))?.id ?? "";
}
