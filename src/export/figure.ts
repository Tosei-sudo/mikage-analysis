// 図を PNG にする: 画面の SVG（グラフ・分析の図）や表を、題・凡例・出どころつきの Canvas に描く（2 倍の細かさ）。
import { drawMark, type IconSpec } from "../icons/icons";
import { inkOn, lineOf, shown, type Marking } from "../core/classification";
import { timeText } from "../core/zone";

export interface LegendItem { label: string; color: string; icon?: IconSpec; dash?: boolean }
export interface FigureText {
  title: string;
  /** 題の下の小さな文字（条件など）。 */
  subtitle?: string;
  legend?: LegendItem[];
  /** 下に小さく（出どころ・作った時刻）。 */
  note?: string;
  /** 機密区分（右上の印と、下の右の 1 行。印のない区分・区分の設定なしは出ない）。 */
  level: Marking | null;
}

const css = (name: string, fallback: string) => (typeof document === "undefined" ? fallback : getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback);
export const surface = () => css("--surface", "#ffffff");
export const ink = () => css("--foreground", "#1d2433");
export const muted = () => css("--muted-foreground", "#5b6478");
const FONT = "system-ui, 'Segoe UI', 'Meiryo UI', 'Yu Gothic UI', sans-serif";

/** SVG を書き出すときに、計算した見た目を要素に書き込む（CSS のクラス・変数は画像の中では効かない）。 */
const PROPS = ["fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray", "stroke-opacity", "stroke-linecap", "stroke-linejoin", "opacity", "font-size", "font-family", "font-weight", "text-anchor", "dominant-baseline", "visibility", "display"];
/** 書き出さない要素（マウスで選ぶための透明な四角・ドラッグの枠・指した所の線）。 */
const SKIP = ".hit, .brush, .cross";

export function inlineSvg(svg: SVGSVGElement): { text: string; w: number; h: number } {
  const box = svg.getBoundingClientRect();
  const w = Math.max(1, Math.round(box.width)), h = Math.max(1, Math.round(box.height));
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const src = [svg, ...svg.querySelectorAll("*")];
  const dst = [copy, ...copy.querySelectorAll("*")];
  src.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const out = dst[i] as SVGElement;
    out.setAttribute("style", PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";"));
    out.removeAttribute("class");
  });
  // 消すのは書き写したあと（並びがずれないように）
  src.forEach((el, i) => { if (el !== svg && el.matches(SKIP)) dst[i].remove(); });
  copy.querySelectorAll("title").forEach((t) => t.remove());
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(w));
  copy.setAttribute("height", String(h));
  return { text: new XMLSerializer().serializeToString(copy), w, h };
}

function loadSvg(text: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error("図の画像化に失敗"));
    im.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(text);
  });
}

/** 文字を幅で折り返す。 */
export function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const ch of para) {
      if (line && g.measureText(line + ch).width > width) {
        out.push(line);
        line = "";
      }
      line += ch;
    }
    out.push(line);
  }
  return out;
}

/** 幅に入る分だけの文字（はみ出したら …）。 */
function clip(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text;
  let out = "";
  for (const ch of text) {
    if (g.measureText(`${out}${ch}…`).width > width) break;
    out += ch;
  }
  return `${out}…`;
}

/** 機密区分の印の大きさ（g の単位）。 */
export const TAG_H = 20;

/** 機密区分の印（右端 right・上端 top）。答えは幅。 */
export function drawTag(g: CanvasRenderingContext2D, level: Marking, right: number, top: number): number {
  g.save();
  g.font = `700 12px ${FONT}`;
  const w = Math.ceil(g.measureText(level.name).width) + 20;
  g.fillStyle = level.color;
  g.beginPath();
  g.roundRect(right - w, top, w, TAG_H, 3);
  g.fill();
  g.fillStyle = inkOn(level);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(level.name, right - w / 2, top + TAG_H / 2 + 0.5);
  g.restore();
  return w;
}

/** 機密区分の名前と取扱い（右端 right・ベースライン base）。 */
export function drawHandling(g: CanvasRenderingContext2D, level: Marking, right: number, base: number): void {
  g.save();
  g.font = `700 11px ${FONT}`;
  g.textAlign = "right";
  g.fillStyle = level.color;
  g.fillText(lineOf(level), right, base);
  g.restore();
}

/** 画面をそのまま描いた図（地図・ネットワーク図）の隅に機密区分: 右上に印、右下に名前と取扱い（下から up px の高さに）。 */
export function drawCorners(g: CanvasRenderingContext2D, level: Marking | null, w: number, h: number, up = 0): void {
  if (!shown(level)) return;
  drawTag(g, level, w - 10, 10);
  g.save();
  g.font = `700 11px ${FONT}`;
  const text = g.measureText(lineOf(level)).width;
  g.globalAlpha = 0.88;
  g.fillStyle = "#ffffff";
  g.fillRect(w - text - 18, h - up - 24, text + 12, 18);
  g.restore();
  drawHandling(g, level, w - 12, h - up - 11);
}

/** 題・凡例・本体・出どころを縦に並べた Canvas。body は (g, x, y) で描く（幅 w・高さ h）。 */
export function compose(t: FigureText, w: number, h: number, body: (g: CanvasRenderingContext2D, x: number, y: number) => void, scale = 2): HTMLCanvasElement {
  const pad = 16;
  const W = Math.max(w + pad * 2, 360);
  const probe = document.createElement("canvas").getContext("2d")!;
  const level = shown(t.level) ? t.level : null;
  probe.font = `700 12px ${FONT}`;
  const tag = level ? Math.ceil(probe.measureText(level.name).width) + 20 + 12 : 0;
  probe.font = `700 11px ${FONT}`;
  const handling = level ? Math.ceil(probe.measureText(lineOf(level)).width) : 0;
  probe.font = `12px ${FONT}`;
  // 凡例の並び（幅で折り返す）
  const items = (t.legend ?? []).map((l) => ({ ...l, w: 22 + probe.measureText(l.label).width + 14 }));
  const rows: (typeof items)[] = [];
  for (const it of items) {
    const row = rows[rows.length - 1];
    if (row && row.reduce((s, x) => s + x.w, 0) + it.w <= W - pad * 2) row.push(it);
    else rows.push([it]);
  }
  probe.font = `11px ${FONT}`;
  // 下の右に機密区分の 1 行（出どころと並ばないほど長ければ、その下に）
  const beside = Boolean(level) && handling + 12 <= (W - pad * 2) / 2;
  const noteLines = t.note ? wrap(probe, t.note, W - pad * 2 - (beside ? handling + 12 : 0)) : [];
  const foot = Math.max(noteLines.length, beside ? 1 : 0) + (level && !beside ? 1 : 0);
  probe.font = `12px ${FONT}`;
  const subLines = t.subtitle ? wrap(probe, t.subtitle, W - pad * 2) : [];
  const head = pad + 20 + subLines.length * 16 + (rows.length ? 6 + rows.length * 20 : 0) + 8;
  const H = head + h + (foot ? 8 + foot * 15 : 0) + pad;
  const c = document.createElement("canvas");
  c.width = Math.round(W * scale);
  c.height = Math.round(H * scale);
  const g = c.getContext("2d")!;
  g.scale(scale, scale);
  g.fillStyle = surface();
  g.fillRect(0, 0, W, H);
  g.textBaseline = "alphabetic";
  g.fillStyle = ink();
  g.font = `600 15px ${FONT}`;
  g.fillText(tag ? clip(g, t.title, W - pad * 2 - tag) : t.title, pad, pad + 14);
  if (level) drawTag(g, level, W - pad, pad - 2);
  let y = pad + 20;
  g.font = `12px ${FONT}`;
  g.fillStyle = muted();
  for (const l of subLines) {
    g.fillText(l, pad, y + 12);
    y += 16;
  }
  if (rows.length) {
    y += 6;
    for (const row of rows) {
      let x = pad;
      for (const it of row) {
        if (it.icon) drawMark(g, it.icon, x + 8, y + 8, 6, { fill: it.color, edge: surface() });
        else if (it.dash) {
          g.strokeStyle = it.color;
          g.lineWidth = 2;
          g.setLineDash([4, 3]);
          g.beginPath();
          g.moveTo(x, y + 8);
          g.lineTo(x + 16, y + 8);
          g.stroke();
          g.setLineDash([]);
        } else {
          g.fillStyle = it.color;
          g.fillRect(x + 2, y + 2, 12, 12);
        }
        g.fillStyle = ink();
        g.font = `12px ${FONT}`;
        g.fillText(it.label, x + 22, y + 12);
        x += it.w;
      }
      y += 20;
    }
  }
  body(g, pad, head);
  if (noteLines.length) {
    g.font = `11px ${FONT}`;
    g.fillStyle = muted();
    let ny = head + h + 8;
    for (const l of noteLines) {
      g.fillText(l, pad, ny + 11);
      ny += 15;
    }
  }
  if (level) drawHandling(g, level, W - pad, head + h + 8 + (foot - 1) * 15 + 11);
  return c;
}

/** 画面の SVG を、題・凡例つきの PNG 用の Canvas に。 */
export async function svgFigure(svg: SVGSVGElement, t: FigureText, scale = 2): Promise<HTMLCanvasElement> {
  const { text, w, h } = inlineSvg(svg);
  const im = await loadSvg(text);
  return compose(t, w, h, (g, x, y) => g.drawImage(im, x, y, w, h), scale);
}

/** Canvas（ネットワーク図・地図）を題つきで。 */
export function canvasFigure(src: HTMLCanvasElement, w: number, h: number, t: FigureText, scale = 2): HTMLCanvasElement {
  return compose(t, w, h, (g, x, y) => g.drawImage(src, x, y, w, h), scale);
}

export interface TableFigure {
  head: string[];
  /** 1 列目を見出し（太字）にする。 */
  rowHead?: boolean;
  rows: string[][];
  /** ますの塗り（なければ背景のまま）。 */
  fill?: (r: number, c: number) => string | null;
}

/** 表を Canvas に（ノックス検定の表など）。 */
export function tableFigure(tb: TableFigure, t: FigureText, scale = 2): HTMLCanvasElement {
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = `12px ${FONT}`;
  const lines = (s: string) => s.split("\n");
  const widths = tb.head.map((h, c) => Math.min(260, Math.max(...[h, ...tb.rows.map((r) => r[c] ?? "")].flatMap(lines).map((s) => probe.measureText(s).width)) + 16));
  const rowH = (r: string[]) => Math.max(1, ...r.map((s) => lines(s).length)) * 15 + 8;
  const headH = 24;
  const w = widths.reduce((s, x) => s + x, 0);
  const h = headH + tb.rows.reduce((s, r) => s + rowH(r), 0);
  return compose(t, w, h, (g, x0, y0) => {
    const edge = css("--border", "#d5d9e0");
    g.font = `600 12px ${FONT}`;
    let x = x0;
    tb.head.forEach((hd, c) => {
      g.fillStyle = ink();
      g.fillText(hd, x + 8, y0 + 16);
      x += widths[c];
    });
    let y = y0 + headH;
    tb.rows.forEach((r, i) => {
      const rh = rowH(r);
      let cx = x0;
      r.forEach((cell, c) => {
        const f = tb.fill?.(i, c);
        if (f) {
          g.fillStyle = f;
          g.fillRect(cx, y, widths[c], rh);
        }
        g.font = `${c === 0 && tb.rowHead ? "600 " : ""}12px ${FONT}`;
        g.fillStyle = ink();
        lines(cell).forEach((s, k) => g.fillText(s, cx + 8, y + 15 + k * 15));
        cx += widths[c];
      });
      g.strokeStyle = edge;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x0, y);
      g.lineTo(x0 + w, y);
      g.stroke();
      y += rh;
    });
  }, scale);
}

/** 出どころの文字（設定ファイルの名前と時刻）。 */
export function sourceNote(file: string, extra = ""): string {
  const at = timeText(Date.now());
  return ["MIKAGE 統合データ分析", file, extra, `${at} に作成`].filter(Boolean).join("・");
}
