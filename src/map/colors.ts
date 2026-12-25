// 地図の色。種類分け（決まった順の --s1〜 の 3 色 + その他）・値の大きさ（青 1 色の濃淡）・正負（青 ↔ 赤、0 は灰色）。
// 地図はほとんど明るい背景地図の上に描くので、いちばん薄い段も背景と見分けられる段から始める。

/** 種類分けの色の数（地図では隣り合う色がどの組でも見分けられる 3 色まで。ほかは「その他」）。 */
export const CATEGORY_SLOTS = 3;
/** 値の大きさの 5 段（薄い → 濃い）。 */
export const SEQUENTIAL = ["#84b9f3", "#519ced", "#257de0", "#1757ac", "#0e3d7e"];
/** 正負の 5 段（負 ← 灰色 → 正）。 */
export const DIVERGING = ["#1b64be", "#84b9f3", "#c9c9c9", "#f39a92", "#c22b2b"];
/** ヒートマップ（透明 → 青の濃淡）。 */
export const HEAT = ["rgba(132,185,243,0)", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"];
export const OTHER = "#8c95a6";

/** CSS の色の変数（--s1 など。el はその要素での値、なければ画面全体）。テスト（DOM なし）では決まった値。 */
const FALLBACK: Record<string, string> = { "--s1": "#257de0", "--s2": "#f47230", "--s3": "#00b894", "--foreground": "#1d2433", "--muted-foreground": "#5d6677", "--surface": "#ffffff" };
export function cssColor(name: string, el: Element | null = null): string {
  if (typeof document === "undefined") return FALLBACK[name] ?? "#888888";
  return getComputedStyle(el ?? from ?? document.documentElement).getPropertyValue(name).trim() || FALLBACK[name] || "#888888";
}
let from: Element | null = null;
/** fn の間、色の変数をこの要素から読む（ダッシュボードはパネルごとに色を変えられる）。 */
export function colorsFrom<T>(el: Element | null, fn: () => T): T {
  const was = from;
  from = el;
  try {
    return fn();
  } finally {
    from = was;
  }
}

export interface Scale {
  kind: "one" | "category" | "value" | "diverging" | "hotspot" | "emerging";
  /** 値 → 色。 */
  color: (v: unknown) => string;
  /** 凡例（色と言葉）。 */
  legend: [string, string][];
  /** 種類分け: 値 → 凡例の値（名前のある値はその文字、「その他」「値なし」は null）。 */
  key?: (v: unknown) => string | null;
  /** 種類分け: 凡例の並びごとの値（「その他」は null）。 */
  keys?: (string | null)[];
}

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};
export const fmt = (v: number) => (Math.abs(v) >= 1000 || Number.isInteger(v) ? Math.round(v).toLocaleString("ja-JP") : v.toLocaleString("ja-JP", { maximumFractionDigits: 3 }));

/** 1 色（--s1 か、選んだ色）。 */
export const oneColor = (label: string, color?: string): Scale => {
  const c = color || cssColor("--s1");
  return { kind: "one", color: () => c, legend: [[c, label]], keys: [null] };
};

/**
 * 種類分け: 多い順の 3 つに --s1〜--s3、ほかは「その他」。色は層を作ったときの全部の行で決め、時間で絞っても変えない。
 * custom は値ごとに選んだ記号と色: 色を選んだ値はその色に、3 つの外の値も記号か色を選べば凡例に自分の行を持つ。
 */
export function categoryScale(values: unknown[], custom: Record<string, { color?: string }> = {}): Scale {
  const count = new Map<string, number>();
  let empty = 0;
  for (const v of values) {
    if (v === null || v === undefined || v === "") empty++;
    else count.set(String(v), (count.get(String(v)) ?? 0) + 1);
  }
  const top = [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ja")).slice(0, CATEGORY_SLOTS).map(([k]) => k);
  const extra = [...count.keys()].filter((k) => !top.includes(k) && custom[k]).sort((a, b) => count.get(b)! - count.get(a)! || a.localeCompare(b, "ja"));
  const named = [...top, ...extra];
  const colors = new Map(named.map((k, i) => [k, custom[k]?.color || (i < top.length ? cssColor(`--s${i + 1}`) : OTHER)]));
  const legend: [string, string][] = named.map((k) => [colors.get(k)!, k]);
  const keys: (string | null)[] = [...named];
  const rest = count.size - named.length;
  if (rest || empty) {
    legend.push([OTHER, [rest ? `その他（${rest.toLocaleString("ja-JP")} 種類）` : "", empty ? "値なし" : ""].filter(Boolean).join("・")]);
    keys.push(null);
  }
  return {
    kind: "category",
    color: (v) => (v === null || v === undefined || v === "" ? OTHER : colors.get(String(v)) ?? OTHER),
    key: (v) => (v === null || v === undefined || v === "" || !colors.has(String(v)) ? null : String(v)),
    legend, keys,
  };
}

/** 段の区切り（等間隔。外れ値に引っ張られないよう、2%〜98% の範囲で）。 */
export function breaks(values: number[], n: number): number[] {
  const s = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return [];
  const q = (p: number) => s[Math.min(s.length - 1, Math.max(0, Math.round(p * (s.length - 1))))];
  const lo = s.length >= 50 ? q(0.02) : s[0];
  const hi = s.length >= 50 ? q(0.98) : s[s.length - 1];
  if (hi === lo) return [];
  return Array.from({ length: n - 1 }, (_x, i) => lo + ((hi - lo) * (i + 1)) / n);
}

const step = (v: number, cuts: number[]) => {
  let i = 0;
  while (i < cuts.length && v >= cuts[i]) i++;
  return i;
};

/** 値の大きさ: 5 段の青（値がみな整数なら、区切りも整数にして「3〜4」のように出す）。 */
export function valueScale(values: unknown[], label = ""): Scale {
  const nums = values.map(num).filter((v): v is number => v !== null);
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of nums) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  const ints = nums.length > 0 && nums.every(Number.isInteger);
  let cuts = breaks(nums, SEQUENTIAL.length);
  if (ints) cuts = [...new Set(cuts.map(Math.ceil))].filter((c) => c > lo && c <= hi);
  if (!cuts.length) {
    return { kind: "value", color: (v) => (num(v) === null ? OTHER : SEQUENTIAL[2]), legend: [[SEQUENTIAL[2], nums.length ? `${label}${fmt(lo)}${hi > lo ? ` 〜 ${fmt(hi)}` : ""}` : "値なし"]] };
  }
  const n = cuts.length + 1;
  const colorAt = (k: number) => SEQUENTIAL[n === 1 ? 2 : Math.round((k * (SEQUENTIAL.length - 1)) / (n - 1))];
  const legend: [string, string][] = Array.from({ length: n }, (_x, k) => {
    const a = k === 0 ? lo : cuts[k - 1];
    const b = k === n - 1 ? hi : cuts[k];
    if (!ints) return [colorAt(k), `${fmt(a)} 〜 ${fmt(b)}`];
    const top = k === n - 1 ? b : b - 1;
    return [colorAt(k), top <= a ? fmt(a) : `${fmt(a)} 〜 ${fmt(top)}`];
  });
  return { kind: "value", color: (v) => { const x = num(v); return x === null ? OTHER : colorAt(step(x, cuts)); }, legend };
}

/** 正負: 0 を灰色に、正と負で同じ幅の段。 */
export function divergingScale(values: unknown[]): Scale {
  const nums = values.map(num).filter((v): v is number => v !== null);
  const s = nums.map(Math.abs).sort((a, b) => a - b);
  const m = s.length ? s[Math.min(s.length - 1, Math.round(0.98 * (s.length - 1)))] || s[s.length - 1] : 0;
  const near = m / 5; // 0 のまわり（灰色）
  const color = (v: unknown) => {
    const x = num(v);
    if (x === null) return OTHER;
    if (Math.abs(x) <= near) return DIVERGING[2];
    if (x < 0) return x < -3 * near ? DIVERGING[0] : DIVERGING[1];
    return x > 3 * near ? DIVERGING[4] : DIVERGING[3];
  };
  const legend: [string, string][] = m ? [
    [DIVERGING[0], `${fmt(-3 * near)} より下`], [DIVERGING[1], `${fmt(-3 * near)} 〜 ${fmt(-near)}`], [DIVERGING[2], `±${fmt(near)}`],
    [DIVERGING[3], `${fmt(near)} 〜 ${fmt(3 * near)}`], [DIVERGING[4], `${fmt(3 * near)} より上`],
  ] : [[DIVERGING[2], "0"]];
  return { kind: "diverging", color, legend };
}

/** 色の値（#rgb・#rrggbb・#rrggbbaa・rgb()・rgba()）→ [r, g, b]。 */
export function rgb(hex: string): [number, number, number] {
  const short = /^#?([0-9a-f])([0-9a-f])([0-9a-f])[0-9a-f]?$/i.exec(hex.trim());
  if (short) return [parseInt(short[1] + short[1], 16), parseInt(short[2] + short[2], 16), parseInt(short[3] + short[3], 16)];
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
  if (!m) {
    const r = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(hex);
    return r ? [Number(r[1]), Number(r[2]), Number(r[3])] : [136, 136, 136];
  }
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}
/** 色の不透明度（rgba() と #rrggbbaa・#rgba の分。なければ 1）。 */
export function alphaOf(color: string): number {
  const c = color.trim();
  const fn = /rgba\([^)]*,\s*([\d.]+)\s*\)/.exec(c);
  if (fn) return Number(fn[1]);
  const h8 = /^#[0-9a-f]{6}([0-9a-f]{2})$/i.exec(c);
  if (h8) return parseInt(h8[1], 16) / 255;
  const h4 = /^#[0-9a-f]{3}([0-9a-f])$/i.exec(c);
  return h4 ? parseInt(h4[1] + h4[1], 16) / 255 : 1;
}
export const withAlpha = (hex: string, a: number) => {
  const [r, g, b] = rgb(hex);
  return `rgba(${r},${g},${b},${a})`;
};

const lin = (c: number) => (c <= 0.04045 * 255 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const luminance = (hex: string) => {
  const [r, g, b] = rgb(hex);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
};
/** 明るさの差（WCAG のコントラスト比。1〜21）。 */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** 塗った色（グラフの色）の上に置く字の色: 白。白では読みにくい明るい色の上は濃い字。 */
export const inkOver = (fill: string): string => (contrast(fill, "#ffffff") >= 2.8 ? "#ffffff" : "#18181b");

// ---- 空間・時空間の分析の層 -------------------------------------------------------------------------

/** ホットスポットの段（−3〜3）の色: 赤（ホット）・青（コールド）の 3 段と、有意でない灰色。 */
export const HOTSPOT: Record<number, string> = {
  3: "#c22b2b", 2: "#e8675f", 1: "#f4a59e", 0: "#d5d9e0", [-1]: "#9cc6f5", [-2]: "#4f8fe0", [-3]: "#1757ac",
};
const HOTSPOT_LABEL: Record<number, string> = {
  3: "ホットスポット 99%", 2: "ホットスポット 95%", 1: "ホットスポット 90%", 0: "有意でない",
  [-1]: "コールドスポット 90%", [-2]: "コールドスポット 95%", [-3]: "コールドスポット 99%",
};

/** ホットスポットの段の列で塗る（凡例は出てくる段だけ、強い順）。 */
export function hotspotScale(values: unknown[]): Scale {
  const seen = new Set(values.map(num).filter((v): v is number => v !== null).map((v) => Math.max(-3, Math.min(3, Math.round(v)))));
  const legend = [3, 2, 1, 0, -1, -2, -3].filter((k) => seen.has(k)).map((k) => [HOTSPOT[k], HOTSPOT_LABEL[k]] as [string, string]);
  return {
    kind: "hotspot",
    color: (v) => {
      const x = num(v);
      return x === null ? OTHER : HOTSPOT[Math.max(-3, Math.min(3, Math.round(x)))];
    },
    legend,
  };
}

/** エマージングホットスポットの種類の順と色（ホットは赤の濃い順、コールドは青の濃い順）。 */
export const EMERGING: [string, string][] = [
  ["強まるホットスポット", "#8f1a1a"], ["持続するホットスポット", "#c22b2b"], ["連続するホットスポット", "#d9483f"], ["新しいホットスポット", "#e8675f"],
  ["散発するホットスポット", "#f08a80"], ["振動するホットスポット", "#f4a59e"], ["弱まるホットスポット", "#f7beb8"], ["過去のホットスポット", "#f9d5d1"],
  ["強まるコールドスポット", "#0e3d7e"], ["持続するコールドスポット", "#1757ac"], ["連続するコールドスポット", "#1f6bd0"], ["新しいコールドスポット", "#3d85e0"],
  ["散発するコールドスポット", "#5e9ae6"], ["振動するコールドスポット", "#84b9f3"], ["弱まるコールドスポット", "#a9cdf6"], ["過去のコールドスポット", "#cfe2fa"],
  ["傾向なし", "#e3e6eb"],
];

export function emergingScale(values: unknown[]): Scale {
  const colors = new Map(EMERGING);
  const count = new Map<string, number>();
  for (const v of values) if (typeof v === "string") count.set(v, (count.get(v) ?? 0) + 1);
  const legend = EMERGING.filter(([k]) => count.has(k)).map(([k, c]) => [c, `${k}（${count.get(k)!.toLocaleString("ja-JP")}）`] as [string, string]);
  return { kind: "emerging", color: (v) => colors.get(String(v)) ?? OTHER, legend };
}

/** CSS の色（#rrggbb・#rgb・rgb()）を PowerPoint の 16 進（RRGGBB）に。 */
export function hex(color: string): string {
  return rgb(color).map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("").toUpperCase();
}

/** 半透明の色を背景の上に置いた不透明な色（PowerPoint の線は不透明）。alpha がなければ rgba() の値。 */
export function opaque(color: string, bg: string, alpha?: number): string {
  const k = alpha ?? alphaOf(color);
  const [r, g, b] = rgb(color), [R, G, B] = rgb(bg);
  return `#${[r * k + R * (1 - k), g * k + G * (1 - k), b * k + B * (1 - k)].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
}
