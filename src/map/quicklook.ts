// 地図の描き方「画像のクイックルック」（B9）: 画像カタログのフットプリントの四隅に、カタログのサムネイルを合わせて貼る。
// 四隅: フットプリントの外周が 4 つの角ならそのまま、ほかは凸包のいちばん小さい長方形の角。向きは
// north（北西の角を左上にして時計回り。既定）か ring（外周の 1 点目を左上にして時計回り）。
// 貼り方: 四隅を 2 つの三角形に分け、それぞれ画像の三角形からのアフィン変換で描く（Canvas の 2D だけ。WebGL なし）。
import type { FeatureLike } from "ol/Feature";
import Polygon from "ol/geom/Polygon";
import { Fill, Stroke, Style, Text } from "ol/style";
import type { State } from "ol/render";

type Pt = [number, number];
/** 四隅の向き。 */
export type QlOrder = "north" | "ring";
export const QL_ORDERS: [QlOrder, string][] = [["north", "北西の角を左上に（時計回り）"], ["ring", "外周の 1 点目を左上に（時計回り）"]];

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const signedArea = (r: Pt[]) => r.reduce((s, p, i) => s + (r[(i + r.length - 1) % r.length][0] * p[1] - p[0] * r[(i + r.length - 1) % r.length][1]), 0) / 2;

/** 閉じた点・同じ点・一直線の点を除いた外周。 */
function corners(ring: Pt[]): Pt[] {
  let r = ring.filter((p, i) => i === 0 || p[0] !== ring[i - 1][0] || p[1] !== ring[i - 1][1]);
  if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
  const span = Math.max(1e-12, ...r.map((p) => Math.abs(p[0] - r[0][0]) + Math.abs(p[1] - r[0][1])));
  let changed = true;
  while (changed && r.length > 3) {
    changed = false;
    for (let i = 0; i < r.length; i++) {
      const a = r[(i + r.length - 1) % r.length];
      const b = r[i];
      const c = r[(i + 1) % r.length];
      const len = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1e-12;
      if (Math.abs(cross(a, b, c)) / len < span * 1e-6) {
        r = r.filter((_, k) => k !== i);
        changed = true;
        break;
      }
    }
  }
  return r;
}

/** 凸包（反時計回り）。 */
function hull(points: Pt[]): Pt[] {
  const ps = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (ps.length < 3) return ps;
  const lower: Pt[] = [];
  for (const p of ps) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Pt[] = [];
  for (const p of ps.reverse()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  return [...lower.slice(0, -1), ...upper.slice(0, -1)];
}

/** 凸包を囲むいちばん小さい長方形の角（辺の向きごとに試す）。 */
function minRect(points: Pt[]): Pt[] {
  const h = hull(points);
  let best: Pt[] = [];
  let area = Infinity;
  for (let i = 0; i < h.length; i++) {
    const a = h[i];
    const b = h[(i + 1) % h.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!len) continue;
    const ux: Pt = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    const uy: Pt = [-ux[1], ux[0]];
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const p of h) {
      const x = p[0] * ux[0] + p[1] * ux[1];
      const y = p[0] * uy[0] + p[1] * uy[1];
      [x0, x1, y0, y1] = [Math.min(x0, x), Math.max(x1, x), Math.min(y0, y), Math.max(y1, y)];
    }
    const s = (x1 - x0) * (y1 - y0);
    if (s < area) {
      area = s;
      const at = (x: number, y: number): Pt => [x * ux[0] + y * uy[0], x * ux[1] + y * uy[1]];
      best = [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
    }
  }
  return best;
}

/**
 * フットプリントの外周 → 画像の四隅 [左上, 右上, 右下, 左下]（地図の座標。y は北が大きい）。読めなければ null。
 */
export function quicklookCorners(ring: Pt[], order: QlOrder = "north"): Pt[] | null {
  const c = corners(ring);
  if (c.length < 3) return null;
  const first = c[0];
  let four = c.length === 4 ? c : minRect(c);
  if (four.length !== 4) return null;
  // 時計回り（y が北向きなので、符号付きの面積が負）
  if (signedArea(four) > 0) four = [four[0], four[3], four[2], four[1]];
  let start = 0;
  if (order === "ring") {
    start = four.reduce((k, p, i) => (Math.hypot(p[0] - first[0], p[1] - first[1]) < Math.hypot(four[k][0] - first[0], four[k][1] - first[1]) ? i : k), 0);
  } else {
    // 北西: 外接の箱の左上にいちばん近い角
    const x0 = Math.min(...four.map((p) => p[0]));
    const y1 = Math.max(...four.map((p) => p[1]));
    const w = Math.max(...four.map((p) => p[0])) - x0 || 1;
    const h = y1 - Math.min(...four.map((p) => p[1])) || 1;
    const d = (p: Pt) => Math.hypot((p[0] - x0) / w, (y1 - p[1]) / h);
    start = four.reduce((k, p, i) => (d(p) < d(four[k]) ? i : k), 0);
  }
  return [0, 1, 2, 3].map((i) => four[(start + i) % 4]);
}

/**
 * 画像の四隅に合わせる 2 つの三角形のアフィン変換（Canvas の setTransform の a〜f）。
 * 画像の (0,0)・(w,0)・(0,h) → 左上・右上・左下、(w,0)・(w,h)・(0,h) → 右上・右下・左下。
 */
export function triangleTransforms(px: Pt[], w: number, h: number): [number, number, number, number, number, number][] {
  const [A, B, D, C] = px;
  return [
    [(B[0] - A[0]) / w, (B[1] - A[1]) / w, (C[0] - A[0]) / h, (C[1] - A[1]) / h, A[0], A[1]],
    [(D[0] - C[0]) / w, (D[1] - C[1]) / w, -(B[0] - D[0]) / h, -(B[1] - D[1]) / h, C[0] + (B[0] - D[0]), C[1] + (B[1] - D[1])],
  ];
}

/** 三角形を少し外へ広げる（2 つの三角形の継ぎ目に線が見えないように、0.5 画素）。 */
function grow(tri: Pt[], by = 0.5): Pt[] {
  const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3;
  const cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
  return tri.map(([x, y]) => {
    const d = Math.hypot(x - cx, y - cy) || 1;
    return [x + ((x - cx) / d) * by, y + ((y - cy) / d) * by];
  });
}

/** 四隅（画素）に画像を貼る。 */
export function drawQuad(ctx: CanvasRenderingContext2D, img: CanvasImageSource & { width: number; height: number }, px: Pt[], alpha: number): void {
  const w = img.width;
  const h = img.height;
  if (!w || !h) return;
  const [A, B, D, C] = px;
  const tris = [grow([A, B, C]), grow([B, D, C])];
  triangleTransforms(px, w, h).forEach((m, i) => {
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.beginPath();
    tris[i].forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.clip();
    ctx.transform(...m);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
  });
}

/** サムネイルの様子（読めた画像・読んでいる・なし）。 */
export type Thumb = HTMLImageElement | "loading" | "none" | null;

/**
 * クイックルックの形: サムネイルを四隅に貼り（読めた行だけ）、フットプリントの縁を細く。選んだものは太い縁。
 * サムネイルのないものは薄く塗る（選んだものには「サムネイルなし」。重なった画像の字が重ならないように）。
 */
export function quicklookStyles(f: FeatureLike, thumb: Thumb, color: string, sel: boolean, alpha: number, ink: string, resolution: number): Style[] {
  const corners = f.get("ql") as Pt[] | undefined;
  const out: Style[] = [];
  if (thumb && typeof thumb !== "string" && corners) {
    out.push(new Style({
      geometry: new Polygon([[...corners, corners[0]]]),
      renderer: (coords, state: State) => {
        const ring = (coords as number[][][])[0] as Pt[];
        if (ring?.length >= 4) drawQuad(state.context, thumb, ring.slice(0, 4), alpha);
      },
      zIndex: sel ? 10 : 1,
    }));
  }
  const empty = !thumb || typeof thumb === "string";
  out.push(new Style({
    fill: empty ? new Fill({ color: withAlpha(color, 0.12 * alpha) }) : undefined,
    stroke: new Stroke({ color: sel ? ink : withAlpha(color, alpha), width: sel ? 3 : 1.2, lineDash: thumb === "loading" ? [4, 4] : undefined }),
    text: empty && sel && resolution < 200 ? new Text({ text: thumb === "loading" ? "読み込み中…" : "サムネイルなし", font: "11px system-ui, sans-serif", fill: new Fill({ color: withAlpha(color, Math.max(alpha, 0.6)) }), overflow: false }) : undefined,
    zIndex: sel ? 11 : 2,
  }));
  return out;
}

function withAlpha(color: string, a: number): string {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${Math.round(a * 1000) / 1000})`;
}
