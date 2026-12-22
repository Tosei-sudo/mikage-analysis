// アイコン: 点の形・色・絵（同梱の線の絵か、読み込んだ画像）。ネットワーク図の種類と地図の点の層で使う。
// 描き方は Canvas（図・地図・PNG）と SVG の文字（凡例・選ぶ画面）の 2 つ。PowerPoint は形を図形で、絵は PNG にして重ねる。
import { GLYPHS, type Glyph } from "./glyphs";

export type Shape = "circle" | "square" | "diamond" | "triangle" | "hexagon" | "star";
export const SHAPES: [Shape, string][] = [["circle", "丸"], ["square", "四角"], ["diamond", "ひし形"], ["triangle", "三角"], ["hexagon", "六角形"], ["star", "星"]];

export interface IconSpec {
  shape?: Shape;
  /** 色（#rrggbb）。なければ元の色（ネットワーク図はまとまりの色、地図は層の色分けの色）。 */
  color?: string;
  /** 同梱の絵の id。 */
  glyph?: string;
  /** 読み込んだ画像（PNG の data URL、64 px 四方まで）。 */
  image?: string;
  /** 描く半径の下限（px。天気アイコン。保存しない）。 */
  size?: number;
}

export { GLYPHS };
const GLYPH_BY_ID = new Map<string, Glyph>(GLYPHS.map((g) => [g.id, g]));
export const glyphOf = (id?: string): Glyph | undefined => (id ? GLYPH_BY_ID.get(id) : undefined);

/** 読み込んだ画像の大きさの上限（data URL の文字数）。 */
export const MAX_IMAGE = 200_000;
/** 画像を縮める大きさ（px 四方）。 */
export const IMAGE_PX = 64;
const PNG_URL = /^data:image\/png;base64,[A-Za-z0-9+/]+=*$/;

/** 指定を確かめる（ファイルから読んだ値も）。知らない値は捨て、中身がなければ undefined。 */
export function cleanIcon(v: unknown): IconSpec | undefined {
  if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
  const o = v as Record<string, unknown>;
  const out: IconSpec = {};
  if (typeof o.shape === "string" && SHAPES.some(([s]) => s === o.shape)) out.shape = o.shape as Shape;
  if (typeof o.color === "string" && /^#[0-9a-f]{6}$/i.test(o.color)) out.color = o.color.toLowerCase();
  if (typeof o.glyph === "string" && GLYPH_BY_ID.has(o.glyph)) out.glyph = o.glyph;
  if (typeof o.image === "string" && o.image.length <= MAX_IMAGE && PNG_URL.test(o.image)) out.image = o.image;
  return Object.keys(out).length ? out : undefined;
}

/** 値 → アイコンの表を確かめる（キーは 200 文字まで、読めないアイコンは捨てる）。 */
export function cleanIcons(v: unknown): Record<string, IconSpec> {
  const out: Record<string, IconSpec> = {};
  if (!v || typeof v !== "object" || Array.isArray(v)) return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    const c = cleanIcon(x);
    if (c && k.length <= 200) out[k] = c;
  }
  return out;
}

/** ふつうの丸（形・絵・画像の指定がない）か。 */
export const plainIcon = (i?: IconSpec) => !i || (!i.image && !i.glyph && (i.shape ?? "circle") === "circle");

export const sameIcon = (a?: IconSpec, b?: IconSpec) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});

// ---- 形 ------------------------------------------------------------------------------------------

/** 形の線（Canvas）。r は丸の半径にそろえた大きさ。 */
export function shapePath(g: CanvasRenderingContext2D, shape: Shape | undefined, x: number, y: number, r: number): void {
  g.beginPath();
  const poly = (pts: [number, number][]) => {
    pts.forEach(([px, py], i) => (i ? g.lineTo(x + px, y + py) : g.moveTo(x + px, y + py)));
    g.closePath();
  };
  if (shape === "square") {
    const s = r * 0.88;
    g.rect(x - s, y - s, 2 * s, 2 * s);
  } else if (shape === "diamond") poly(shapePoints("diamond", r));
  else if (shape === "triangle") poly(shapePoints("triangle", r));
  else if (shape === "hexagon") poly(shapePoints("hexagon", r));
  else if (shape === "star") poly(shapePoints("star", r));
  else g.arc(x, y, r, 0, Math.PI * 2);
}

/** 角のある形の頂点（中心からの位置）。 */
export function shapePoints(shape: Shape, r: number): [number, number][] {
  if (shape === "diamond") {
    const s = r * 1.22;
    return [[0, -s], [s, 0], [0, s], [-s, 0]];
  }
  if (shape === "triangle") {
    const s = r * 1.3;
    return [[0, -s], [s * 0.92, s * 0.62], [-s * 0.92, s * 0.62]];
  }
  if (shape === "hexagon") {
    const s = r * 1.08;
    // 上と下が平ら（PowerPoint の六角形と同じ向き）
    return Array.from({ length: 6 }, (_x, i) => [s * Math.cos((i * 60 * Math.PI) / 180), s * Math.sin((i * 60 * Math.PI) / 180)] as [number, number]);
  }
  if (shape === "star") {
    const [o, n] = [r * 1.38, r * 0.62];
    return Array.from({ length: 10 }, (_x, i) => {
      const a = ((i * 36 - 90) * Math.PI) / 180;
      const k = i % 2 ? n : o;
      return [k * Math.cos(a), k * Math.sin(a)] as [number, number];
    });
  }
  const s = r * 0.88;
  return [[-s, -s], [s, -s], [s, s], [-s, s]];
}

/** 形の中に絵を描く大きさ（r に掛ける）と、下へずらす量（三角は重心が下）。 */
const GLYPH_FIT: Record<Shape, [number, number]> = {
  circle: [1.5, 0], square: [1.55, 0], diamond: [1.3, 0], triangle: [1.05, 0.22], hexagon: [1.55, 0], star: [0.95, 0.08],
};
export const glyphBox = (shape: Shape | undefined, r: number): [number, number] => {
  const [k, dy] = GLYPH_FIT[shape ?? "circle"];
  return [r * k, r * dy];
};

// ---- 絵（Canvas） -------------------------------------------------------------------------------

const paths = new Map<string, Path2D[]>();
function glyphPaths(id: string): Path2D[] | null {
  let p = paths.get(id);
  if (!p) {
    const g = GLYPH_BY_ID.get(id);
    if (!g || typeof Path2D === "undefined") return null;
    paths.set(id, (p = g.d.map((d) => new Path2D(d))));
  }
  return p;
}

/** 絵を (x, y) を中心に size 四方で描く（線の絵、24 の升目で線の太さ width）。 */
export function drawGlyph(g: CanvasRenderingContext2D, id: string, x: number, y: number, size: number, color: string, width = 2): void {
  const list = glyphPaths(id);
  if (!list) return;
  g.save();
  g.translate(x - size / 2, y - size / 2);
  g.scale(size / 24, size / 24);
  g.lineWidth = width;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = color;
  for (const p of list) g.stroke(p);
  g.restore();
}

// ---- 画像 ----------------------------------------------------------------------------------------

const images = new Map<string, HTMLImageElement>();
const ready = new Set<() => void>();
/** 画像が読めたら呼ぶ（描き直す）。 */
export function onImageReady(fn: () => void): () => void {
  ready.add(fn);
  return () => ready.delete(fn);
}
/** data URL の画像（読めていれば）。まだなら読み始めて null。 */
export function imageOf(src: string): HTMLImageElement | null {
  let im = images.get(src);
  if (!im) {
    im = new Image();
    im.onload = () => { for (const f of ready) f(); };
    im.src = src;
    images.set(src, im);
  }
  return im.complete && im.naturalWidth ? im : null;
}
/** 画像が読めるまで待つ（PowerPoint・PNG に書き出す前）。 */
export function loadImages(srcs: Iterable<string>): Promise<void> {
  return Promise.all([...new Set(srcs)].map((s) => {
    const im = images.get(s) ?? (imageOf(s), images.get(s)!);
    return im.complete ? Promise.resolve() : new Promise<void>((res) => { im.addEventListener("load", () => res(), { once: true }); im.addEventListener("error", () => res(), { once: true }); });
  })).then(() => undefined);
}

/** 画像のファイルを 64 px 四方に縮めた PNG の data URL に（縦横の比はそのまま、余りは透明）。 */
export async function readImageFile(file: File): Promise<string> {
  if (file.size > 5_000_000) throw new Error("画像のサイズが過大（5 MB まで）");
  if (!/^image\//.test(file.type) && !/\.(png|jpe?g|gif|webp|svg|bmp|ico)$/i.test(file.name)) throw new Error("画像以外のファイル（PNG・JPEG・SVG など）");
  const url = URL.createObjectURL(file);
  try {
    const im = new Image();
    await new Promise<void>((res, rej) => {
      im.onload = () => res();
      im.onerror = () => rej(new Error("画像として読み込み不可"));
      im.src = url;
    });
    const w = im.naturalWidth || IMAGE_PX, h = im.naturalHeight || IMAGE_PX;
    const k = Math.min(IMAGE_PX / w, IMAGE_PX / h);
    const c = document.createElement("canvas");
    c.width = IMAGE_PX;
    c.height = IMAGE_PX;
    const g = c.getContext("2d")!;
    g.imageSmoothingQuality = "high";
    g.drawImage(im, (IMAGE_PX - w * k) / 2, (IMAGE_PX - h * k) / 2, w * k, h * k);
    const out = c.toDataURL("image/png");
    if (out.length > MAX_IMAGE) throw new Error("縮小しても画像のサイズが過大");
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---- 点を描く（Canvas） --------------------------------------------------------------------------

export interface MarkStyle {
  /** 塗りの色。 */
  fill: string;
  /** 縁の色（背景の色）。 */
  edge: string;
  /** 白抜き（ID だけの点）: 背景の色で塗り、縁と絵を塗りの色で。 */
  hollow?: boolean;
  /** 白抜きの縁の破線。 */
  dash?: number[];
}

/** 1 つの点を描く: 画像なら画像を、そうでなければ形を塗って絵を白で重ねる。r が小さいと絵は描かない。 */
export function drawMark(g: CanvasRenderingContext2D, icon: IconSpec, x: number, y: number, r: number, s: MarkStyle): void {
  if (icon.image) {
    const im = imageOf(icon.image);
    if (im) {
      const box = r * 2.4;
      const k = Math.min(box / im.naturalWidth, box / im.naturalHeight);
      const [w, h] = [im.naturalWidth * k, im.naturalHeight * k];
      const a = g.globalAlpha;
      if (s.hollow) g.globalAlpha = a * 0.45;
      g.drawImage(im, x - w / 2, y - h / 2, w, h);
      g.globalAlpha = a;
      return;
    }
  }
  shapePath(g, icon.shape, x, y, r);
  if (s.hollow) {
    g.fillStyle = s.edge;
    g.fill();
    g.lineWidth = 1.6;
    g.strokeStyle = s.fill;
    g.setLineDash(s.dash ?? []);
    g.stroke();
    g.setLineDash([]);
  } else {
    g.fillStyle = s.fill;
    g.fill();
    g.lineWidth = 1.5;
    g.strokeStyle = s.edge;
    g.stroke();
  }
  if (icon.glyph && r >= 5) {
    const [size, dy] = glyphBox(icon.shape, r);
    drawGlyph(g, icon.glyph, x, y + dy, size, s.hollow ? s.fill : "#ffffff", 2.2);
  }
}

/** 点を描いた Canvas（地図の記号・PowerPoint の画像）。px は 1 倍の大きさ、scale 倍で描く。 */
export function markCanvas(icon: IconSpec, r: number, s: MarkStyle & { ring?: string; ringWidth?: number }, scale = 2): HTMLCanvasElement {
  const pad = 3 + (s.ring ? (s.ringWidth ?? 2) + 2 : 0);
  const half = Math.ceil(r * 1.4 + pad);
  const c = document.createElement("canvas");
  c.width = c.height = Math.ceil(half * 2 * scale);
  const g = c.getContext("2d")!;
  g.scale(scale, scale);
  if (s.ring && !icon.image) {
    shapePath(g, icon.shape, half, half, r + 2.5);
    g.lineWidth = s.ringWidth ?? 2;
    g.strokeStyle = s.ring;
    g.stroke();
  }
  drawMark(g, icon, half, half, r, s);
  if (s.ring && icon.image) {
    g.beginPath();
    g.arc(half, half, r * 1.25 + 2, 0, Math.PI * 2);
    g.lineWidth = s.ringWidth ?? 2;
    g.strokeStyle = s.ring;
    g.stroke();
  }
  return c;
}

/** 絵だけを PNG に（PowerPoint で形の上に重ねる）。 */
export function glyphPng(id: string, color = "#ffffff", px = 96): string {
  const c = document.createElement("canvas");
  c.width = c.height = px;
  drawGlyph(c.getContext("2d")!, id, px / 2, px / 2, px, color, 2.2);
  return c.toDataURL("image/png");
}

// ---- SVG の文字（凡例・選ぶ画面） -----------------------------------------------------------------

const n = (v: number) => Number(v.toFixed(2));
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** 点の SVG（または画像）の文字。color は CSS の色（var(--s1) も可）。 */
export function iconMarkup(icon: IconSpec, color: string, size = 16, hollow = false, label = ""): string {
  const title = label ? ` role="img" aria-label="${esc(label)}"` : ` aria-hidden="true"`;
  if (icon.image) return `<img class="ico" src="${icon.image}" width="${size}" height="${size}" alt="${esc(label)}"${hollow ? ` style="opacity:.45"` : ""}>`;
  const r = 5.6;
  const shape = icon.shape ?? "circle";
  const paint = hollow ? `fill:var(--surface);stroke:${color};stroke-width:1.4` : `fill:${color}`;
  let body: string;
  if (shape === "circle") body = `<circle r="${r}" style="${paint}"/>`;
  else body = `<polygon points="${shapePoints(shape, r).map(([x, y]) => `${n(x)},${n(y)}`).join(" ")}" style="${paint}"/>`;
  const g = glyphOf(icon.glyph);
  if (g) {
    const [box, dy] = glyphBox(shape, r);
    const k = box / 24;
    body += `<g transform="translate(${n(-box / 2)} ${n(-box / 2 + dy)}) scale(${n(k)})" style="fill:none;stroke:${hollow ? color : "#fff"};stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round">${g.d.map((d) => `<path d="${d}"/>`).join("")}</g>`;
  }
  return `<svg class="ico" width="${size}" height="${size}" viewBox="-8 -8 16 16"${title}>${body}</svg>`;
}

/** iconMarkup を DOM の要素に。 */
export function iconElement(icon: IconSpec, color: string, size = 16, hollow = false, label = ""): Element {
  const t = document.createElement("template");
  t.innerHTML = iconMarkup(icon, color, size, hollow, label);
  return t.content.firstElementChild!;
}
