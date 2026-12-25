// 表示の部品「画像を見る」の計算（DOM なし。単体テストが読む）: 補正の組み立て（MIKAGE の画像補正と同じ書き方
// {op, …} の並び。プリセット・DRA・スライダー）、影から高さ（WGS 84 の楕円体の上の距離 × tan(太陽高度)、影の向きへの吸着）、
// スペクトルの線（CSV・目盛り）、窓口の答えの形。画素そのものは MIKAGE が GDAL で読んで補正して渡す（mikage/view/image_view/…）。

const rad = (d: number) => (d * Math.PI) / 180;

/** 補正の 1 段（MIKAGE の core/enhance の ops と同じ形）。 */
export type Op = { op: string } & Record<string, unknown>;

/** プリセット（MIKAGE の画像補正と同じ。窓口の state が渡す）。 */
export interface Preset {
  id: string;
  label: string;
  ops: Op[];
}

/** 窓口の様子（GET mikage/view/state の image_view）。 */
export interface ImageViewState {
  presets: Preset[];
  /** 複素数の SAR 画像の見せ方（dB・amplitude、"" はそのまま）。 */
  complex: string;
}

/** 開いた画像（POST open の答え）。 */
export interface Opened {
  handle: string;
  name: string;
  image: string;
  catalog: string;
  files: string[];
  file: number;
  bands: string[];
  types: string[];
  eight: boolean;
  complex: string;
  placed: string;
  size: [number, number];
  footprint: number[][] | null;
  box: [number, number, number, number];
  resolution: number | null;
  time: number | null;
  sun: Sun | null;
  look: { bands: number[]; ops: Op[] | null; noData: number[]; from: "" | "layer" | "rule"; rule?: string; note?: string };
  /** 置き方の知らせ（位置ずらし・クイック幾何補正で QGIS と同じ位置に置いた など）。 */
  note?: string;
  /** 観測記録での画像 ID（結合画像のシーンのレイヤーは結合画像の ID。"" は画像 ID のないレイヤー）。 */
  record?: string;
}

export interface Sun {
  elevation: number;
  azimuth: number | null;
  /** metadata（画像のメタデータ）・time（撮像日時と場所から計算）・manual（入力）。 */
  origin: "metadata" | "time" | "manual";
  item?: string;
}

/** QGIS で開いている画像（GET layers）。 */
export interface OpenLayer {
  layer: string;
  name: string;
  image: string;
  time: number | null;
}

/** 画像の選び方: 画像カタログの画像 ID か、QGIS のレイヤー。 */
export type Source = { kind: "image"; id: string } | { kind: "layer"; id: string };

export const sourceKey = (s: Source | null): string => (s ? `${s.kind}:${s.id}` : "");
export function sourceOf(key: string): Source | null {
  const m = /^(image|layer):(.+)$/s.exec(key);
  return m ? { kind: m[1] as Source["kind"], id: m[2] } : null;
}

/** 地図上の位置の決め方の言葉。 */
export const PLACED_TEXT: Record<string, string> = { geotransform: "座標", gcps: "GCP", rpc: "RPC" };

/** タイルを頼む最大のズーム（画素の大きさの半分まで。それより寄れば地図が拡大する）。解像度が不明なら 22。 */
export function maxZoomFor(resolution: number | null, lat: number): number {
  if (!resolution || !Number.isFinite(resolution) || resolution <= 0) return 22;
  const z = Math.ceil(Math.log2((2 * 156543.03392804097 * Math.cos(rad(Math.max(-85, Math.min(85, lat))))) / resolution));
  return Math.max(1, Math.min(24, z));
}

/** 画像の説明の 1 行（名前・撮像日時・解像度・位置の決め方・補正の出どころ）。 */
export function openedText(o: Opened, timeText: (ms: number) => string): string {
  const parts = [o.name];
  if (o.time !== null) parts.push(`撮像 ${timeText(o.time)}`);
  if (o.resolution) parts.push(`約 ${o.resolution < 10 ? o.resolution.toFixed(2) : o.resolution.toFixed(0)} m/画素`);
  parts.push(`${o.size[0].toLocaleString("en-US")}×${o.size[1].toLocaleString("en-US")}`);
  if (PLACED_TEXT[o.placed] && o.placed !== "geotransform") parts.push(`位置 ${PLACED_TEXT[o.placed]}`);
  if (o.complex) parts.push(`複素数（${o.complex}）`);
  return parts.join("・");
}

// ---- 補正 -------------------------------------------------------------------------------------------

/** スライダー（MIKAGE の画像補正ドックと同じ名前・範囲。値のない段は既定）。 */
export const SLIDERS: { op: string; key: string; label: string; min: number; max: number; step: number; base: number }[] = [
  { op: "brightness", key: "amount", label: "明るさ", min: -1, max: 1, step: 0.01, base: 0 },
  { op: "contrast", key: "amount", label: "コントラスト", min: -1, max: 1, step: 0.01, base: 0 },
  { op: "gamma", key: "gamma", label: "ガンマ", min: 0.1, max: 3, step: 0.01, base: 1 },
  { op: "saturation", key: "amount", label: "彩度", min: -1, max: 1, step: 0.01, base: 0 },
  { op: "sharpen", key: "amount", label: "シャープ", min: 0, max: 3, step: 0.05, base: 0 },
];

/** 段の値（なければスライダーの既定）。 */
export function sliderValue(ops: Op[], op: string): number {
  const s = SLIDERS.find((x) => x.op === op);
  const found = ops.find((x) => x.op === op);
  const v = found && s ? found[s.key] : undefined;
  return typeof v === "number" && Number.isFinite(v) ? v : (s?.base ?? 0);
}

/** 最初の段を変える（なければ足す。MIKAGE の Pipeline.set と同じ）。 */
export function setOp(ops: Op[], op: string, params: Record<string, unknown>): Op[] {
  const i = ops.findIndex((x) => x.op === op);
  return i >= 0 ? ops.map((x, k) => (k === i ? { ...x, ...params, op } : x)) : [...ops, { ...params, op }];
}

/** スライダーの値を段に（既定の値（効かない値）に戻したら段ごと外す）。 */
export function setSlider(ops: Op[], op: string, value: number): Op[] {
  const s = SLIDERS.find((x) => x.op === op);
  if (!s) return ops;
  if (value === s.base) return ops.filter((x) => x.op !== op);
  return setOp(ops, op, { [s.key]: value });
}

/** DRA（表示範囲で自動レンジ）を付ける・外す。付けるのは先頭（MIKAGE の画像補正と同じ: DRA は補正の 1 段目）。 */
export function withDra(ops: Op[], on: boolean): Op[] {
  const has = ops.some((x) => x.op === "autoStretch");
  if (on) return has ? ops : [{ op: "autoStretch" }, ...ops];
  return ops.filter((x) => x.op !== "autoStretch");
}

export const hasDra = (ops: Op[]): boolean => ops.some((x) => x.op === "autoStretch");

/** 見せるバンドの既定（3 つ以上は 1・2・3、それ未満は 1 を白黒）。 */
export const defaultBands = (count: number): number[] => (count >= 3 ? [0, 1, 2] : [0]);

// ---- 影から高さ -----------------------------------------------------------------------------------

const A = 6378137;
const F = 1 / 298.257223563;
const B = A * (1 - F);

/** WGS 84 の楕円体の上の 2 点の距離（m。Vincenty の逆解法。MIKAGE の影から高さと同じ楕円体）。 */
export function geodesicMetres(a: [number, number], b: [number, number]): number {
  const L = rad(b[0] - a[0]);
  const U1 = Math.atan((1 - F) * Math.tan(rad(a[1])));
  const U2 = Math.atan((1 - F) * Math.tan(rad(b[1])));
  const sinU1 = Math.sin(U1), cosU1 = Math.cos(U1), sinU2 = Math.sin(U2), cosU2 = Math.cos(U2);
  let lambda = L;
  let sinSigma = 0, cosSigma = 1, sigma = 0, cos2Alpha = 1, cos2SigmaM = 0;
  for (let i = 0; i < 200; i++) {
    const sinL = Math.sin(lambda), cosL = Math.cos(lambda);
    sinSigma = Math.hypot(cosU2 * sinL, cosU1 * sinU2 - sinU1 * cosU2 * cosL);
    if (sinSigma === 0) return 0;
    cosSigma = sinU1 * sinU2 + cosU1 * cosU2 * cosL;
    sigma = Math.atan2(sinSigma, cosSigma);
    const sinAlpha = (cosU1 * cosU2 * sinL) / sinSigma;
    cos2Alpha = 1 - sinAlpha * sinAlpha;
    cos2SigmaM = cos2Alpha !== 0 ? cosSigma - (2 * sinU1 * sinU2) / cos2Alpha : 0;
    const C = (F / 16) * cos2Alpha * (4 + F * (4 - 3 * cos2Alpha));
    const prev = lambda;
    lambda = L + (1 - C) * F * sinAlpha * (sigma + C * sinSigma * (cos2SigmaM + C * cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)));
    if (Math.abs(lambda - prev) < 1e-12) break;
  }
  const u2 = (cos2Alpha * (A * A - B * B)) / (B * B);
  const AA = 1 + (u2 / 16384) * (4096 + u2 * (-768 + u2 * (320 - 175 * u2)));
  const BB = (u2 / 1024) * (256 + u2 * (-128 + u2 * (74 - 47 * u2)));
  const dSigma = BB * sinSigma * (cos2SigmaM + (BB / 4) * (cosSigma * (-1 + 2 * cos2SigmaM * cos2SigmaM)
    - (BB / 6) * cos2SigmaM * (-3 + 4 * sinSigma * sinSigma) * (-3 + 4 * cos2SigmaM * cos2SigmaM)));
  return B * AA * (sigma - dSigma);
}

/** 影の長さと太陽高度（度）からの高さ（MIKAGE の core/shadow.height_from_shadow と同じ）。 */
export const heightFromShadow = (shadow: number, elevation: number): number => shadow * Math.tan(rad(elevation));

/** 影の落ちる向き（太陽と反対。北から時計回りの度）。 */
export const shadowAzimuth = (sunAzimuth: number): number => (((sunAzimuth + 180) % 360) + 360) % 360;

/**
 * 2 点目を影の向きに吸着（Web メルカトルの座標で。等角なので向きはその場の方位のまま）: 根元から影の向きの半直線で
 * いちばん近い点（根元より後ろには戻らない）。
 */
export function snapToShadow(foot: [number, number], azimuth: number, tip: [number, number]): [number, number] {
  const ux = Math.sin(rad(azimuth)), uy = Math.cos(rad(azimuth));
  const t = Math.max(0, (tip[0] - foot[0]) * ux + (tip[1] - foot[1]) * uy);
  return [foot[0] + ux * t, foot[1] + uy * t];
}

/** 長さ・高さの見せ方（MIKAGE の format_metres と同じ: 12.3 m・1.234 km）。 */
export function formatMetres(v: number): string {
  if (v < 1000) return `${v.toFixed(1)} m`;
  const km = v / 1000;
  return `${km.toLocaleString("en-US", { minimumFractionDigits: km < 100 ? 3 : 1, maximumFractionDigits: km < 100 ? 3 : 1 })} km`;
}

/** 測った影 1 つ。 */
export interface ShadowLine {
  n: number;
  foot: [number, number];
  tip: [number, number];
  shadow: number;
  height: number;
  elevation: number;
  azimuth: number | null;
}

export function measureShadow(n: number, foot: [number, number], tip: [number, number], sun: Sun): ShadowLine {
  const shadow = geodesicMetres(foot, tip);
  return { n, foot, tip, shadow, height: heightFromShadow(shadow, sun.elevation), elevation: sun.elevation, azimuth: sun.azimuth };
}

/** 太陽の出どころの説明。 */
export function sunText(sun: Sun | null, time: number | null, timeText: (ms: number) => string): string {
  if (!sun) return "太陽高度が不明（メタデータ・撮像日時なし）。太陽高度を入力";
  const angles = `太陽高度 ${sun.elevation.toFixed(1)}°${sun.azimuth !== null ? `・方位 ${sun.azimuth.toFixed(1)}°` : ""}`;
  if (sun.origin === "metadata") return `${angles}（画像のメタデータ${sun.item ? ` ${sun.item}` : ""}）`;
  if (sun.origin === "time") return `${angles}（撮像日時 ${time !== null ? timeText(time) : ""} と位置から計算）`;
  return `${angles}（入力）`;
}

// ---- スペクトル --------------------------------------------------------------------------------------

/** 線の数の上限と色（MIKAGE のスペクトルと同じ）。 */
export const MAX_LINES = 8;
export const LINE_COLORS = ["#3e7bfa", "#e5484d", "#30a46c", "#f5a524", "#8e4ec6", "#12a5b0", "#d6409f", "#7c5d3a"];

export interface BandStat {
  mean: number | null;
  min: number | null;
  max: number | null;
  std: number | null;
  count: number;
}

/** スペクトルの線 1 本: 点の値か、範囲の統計。 */
export interface SpectrumLine {
  n: number;
  color: string;
  label: string;
  /** 点: [lon, lat]、範囲: [西, 南, 東, 北]。 */
  where: number[];
  /** 帯ごと（点は mean だけ・count 1）。 */
  bands: BandStat[];
  pixels: number;
}

/** 線を足す（上限を超えたら古いものから消す）。番号はこれまでの続き。 */
export function addLine(lines: SpectrumLine[], line: Omit<SpectrumLine, "n" | "color">): SpectrumLine[] {
  const n = (lines.at(-1)?.n ?? 0) + 1;
  return [...lines, { ...line, n, color: LINE_COLORS[(n - 1) % LINE_COLORS.length] }].slice(-MAX_LINES);
}

/** 点の答えをバンドの統計に。 */
export const pointStats = (values: (number | null)[]): BandStat[] =>
  values.map((v) => ({ mean: v, min: v, max: v, std: v === null ? null : 0, count: v === null ? 0 : 1 }));

const quote = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
/** CSV の数（Python の f"{v:.7g}" と同じ。指数は e-5・e+7）。 */
function num(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "";
  if (v === 0) return "0";
  const [m, e] = v.toExponential(6).split("e");
  const exp = Number(e);
  if (exp < -4 || exp >= 7) return `${m.includes(".") ? m.replace(/0+$/, "").replace(/\.$/, "") : m}e${exp < 0 ? "-" : "+"}${Math.abs(exp)}`;
  const t = v.toFixed(Math.max(0, 6 - exp));
  return t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t;
}

/** CSV（MIKAGE のスペクトルの「CSV で保存」と同じ: バンドごとの行・線ごとの列。範囲は最小・最大・標準偏差も）。 */
export function spectrumCsv(lines: SpectrumLine[], labels: string[]): string {
  const head = ["band"];
  for (const l of lines) {
    const name = `${l.n} ${l.label}`;
    head.push(name);
    if (l.pixels > 1) head.push(`${name} min`, `${name} max`, `${name} std`);
  }
  const rows = [head.map(quote).join(",")];
  labels.forEach((label, b) => {
    const row = [quote(label)];
    for (const l of lines) {
      const s = l.bands[b];
      row.push(num(s?.mean ?? null));
      if (l.pixels > 1) row.push(num(s?.min ?? null), num(s?.max ?? null), num(s?.std ?? null));
    }
    rows.push(row.join(","));
  });
  return `${rows.join("\n")}\n`;
}

/** 値の見せ方（MIKAGE のスペクトルと同じ）。 */
export function formatValue(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  if (a !== 0 && (a < 0.01 || a >= 1e6)) return v.toExponential(2);
  const t = v.toFixed(a < 10 ? 4 : a < 1000 ? 2 : 0);
  return t.includes(".") ? t.replace(/0+$/, "").replace(/\.$/, "") : t;
}

/** 値の軸（最小・最大・刻み。丸い刻みに）。描くものがなければ null。 */
export function axisRange(lines: SpectrumLine[]): [number, number, number] | null {
  const vals: number[] = [];
  for (const l of lines) for (const s of l.bands) for (const v of l.pixels > 1 ? [s.min, s.max] : [s.mean]) if (v !== null && Number.isFinite(v)) vals.push(v);
  if (!vals.length) return null;
  let lo = Math.min(...vals), hi = Math.max(...vals);
  if (hi - lo < 1e-9) {
    const pad = Math.abs(hi) * 0.1 || 1;
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  const step = (n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10) * p;
  return [Math.floor(lo / step) * step, Math.ceil(hi / step) * step, step];
}

// ---- パネルの見え方 ----------------------------------------------------------------------------------

/** パネルの見え方（p.view.opts）。 */
export interface ImageOpts {
  /** はじめのプリセット（"" は補正なし）。画像のレイヤーの補正・画像ルールがあればそちらが先。 */
  preset: string;
  /** はじめの DRA。 */
  dra: boolean;
  /** 背景地図（"" は地図の画面と同じ、"-" はなし）。 */
  base: string;
}

export const IMAGE_OPTS: ImageOpts = { preset: "auto", dra: true, base: "" };

export function imageOpts(o: Record<string, unknown>): ImageOpts {
  return {
    preset: typeof o.preset === "string" ? o.preset : IMAGE_OPTS.preset,
    dra: typeof o.dra === "boolean" ? o.dra : IMAGE_OPTS.dra,
    base: typeof o.base === "string" ? o.base : IMAGE_OPTS.base,
  };
}

/** 保存する見え方（既定の値は書かない）。 */
export function optsOf(o: ImageOpts): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (o.preset !== IMAGE_OPTS.preset) out.preset = o.preset;
  if (o.dra !== IMAGE_OPTS.dra) out.dra = o.dra;
  if (o.base !== IMAGE_OPTS.base) out.base = o.base;
  return out;
}

/** 開いた画像の補正のはじめ: レイヤーの補正・画像ルール（DRA はその補正のまま）、なければパネルのプリセットと DRA。 */
export function firstOps(opened: Opened, presets: Preset[], opts: ImageOpts): { ops: Op[]; preset: string } {
  if (opened.look.ops) return { ops: opened.look.ops, preset: opened.look.from === "layer" ? "~layer" : "~rule" };
  const p = presets.find((x) => x.id === opts.preset);
  return { ops: withDra(p ? p.ops : [], opts.dra), preset: p ? p.id : "" };
}
