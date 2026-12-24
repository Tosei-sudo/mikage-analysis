// PowerPoint（.pptx）に書き出す: グラフは PowerPoint のグラフ（データも中に入り、あとで直せる）、ネットワーク図・リフトの図は図形、
// 表は PowerPoint の表、ほかは画像を貼る。16:9 の 1 枚に、題と出どころを入れる。DOM を使わない（テストは Node で読む）。
import PptxGenJS from "pptxgenjs";
import JSZip from "jszip";
import type { IconSpec, Shape } from "../icons/icons";
import { alphaOf, rgb } from "../map/colors";
import { offsetMs } from "../core/zone";
import { inkOn, lineOf, shown, type Marking } from "../core/classification";

export const FONT = "Meiryo UI";
const SLIDE = { w: 13.333, h: 7.5 };
const INK = "1D2433";
const MUTED = "5B6478";
const GRID = "E3E6EC";
/** 図形で入れる点・線の上限（超えたら画像を貼る。PowerPoint が重くなる）。 */
export const SHAPE_LIMIT = { nodes: 1500, edges: 4000 };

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

export interface DeckText {
  title: string;
  /** 題の下（条件など）。 */
  subtitle?: string;
  /** 下に小さく（出どころ・作った時刻）。 */
  note?: string;
  /** 機密区分（1 枚ごとの右上の印と、下の右の 1 行。印のない区分・区分の設定なしは出ない）。 */
  level: Marking | null;
}

interface Box { x: number; y: number; w: number; h: number }

/** 文字の幅の見当（インチ）。全角は 1 文字分、半角は 0.6 文字分。 */
const wide = (s: string, pt: number) => [...s].reduce((n, ch) => n + (ch.charCodeAt(0) < 0x2e80 ? 0.6 : 1), 0) * (pt / 72);

/** 空の資料（16:9）。 */
export function newDeck(title: string): PptxGenJS {
  const pptx = new PptxGenJS();
  pptx.layout = "LAYOUT_WIDE";
  pptx.author = "MIKAGE 統合データ分析";
  pptx.title = title;
  pptx.theme = { headFontFace: FONT, bodyFontFace: FONT };
  return pptx;
}

/** 1 枚のスライドと、題・出どころ（into があればその資料の最後に足す）。戻り値の body が中身を置く所（インチ）。 */
function deck(t: DeckText, into?: PptxGenJS): { pptx: PptxGenJS; slide: PptxGenJS.Slide; body: Box } {
  const pptx = into ?? newDeck(t.title);
  const slide = pptx.addSlide();
  const level = shown(t.level) ? t.level : null;
  const tag = level ? Math.min(6, Math.max(1.1, wide(level.name, 14) + 0.4)) : 0;
  const handling = level ? Math.min(SLIDE.w / 2, wide(lineOf(level), 11) + 0.2) : 0;
  slide.addText(t.title, { x: 0.4, y: 0.22, w: SLIDE.w - 0.8 - (tag && tag + 0.2), h: 0.55, fontFace: FONT, fontSize: 22, bold: true, color: INK, margin: 0, valign: "middle" });
  let top = 0.85;
  if (t.subtitle) {
    slide.addText(t.subtitle, { x: 0.4, y: 0.8, w: SLIDE.w - 0.8, h: 0.35, fontFace: FONT, fontSize: 12, color: MUTED, margin: 0, valign: "top" });
    top = 1.2;
  }
  if (level) {
    slide.addText(level.name, {
      shape: pptx.ShapeType.rect, x: SLIDE.w - 0.4 - tag, y: 0.32, w: tag, h: 0.35, fill: { color: hex(level.color) },
      fontFace: FONT, fontSize: 14, bold: true, color: hex(inkOn(level)), align: "center", valign: "middle", margin: 0, fit: "shrink",
    });
    slide.addText(lineOf(level), { x: SLIDE.w - 0.4 - handling, y: SLIDE.h - 0.42, w: handling, h: 0.3, fontFace: FONT, fontSize: 11, bold: true, color: hex(level.color), align: "right", valign: "middle", margin: 0 });
  }
  if (t.note) slide.addText(t.note, { x: 0.4, y: SLIDE.h - 0.42, w: SLIDE.w - 0.8 - (handling && handling + 0.2), h: 0.3, fontFace: FONT, fontSize: 9, color: MUTED, margin: 0, valign: "middle" });
  return { pptx, slide, body: { x: 0.4, y: top, w: SLIDE.w - 0.8, h: SLIDE.h - 0.5 - top - 0.1 } };
}

// ---- グラフ --------------------------------------------------------------------------------------

export interface ChartSeries { name: string; values: (number | null)[]; color: string }
export type ChartDeck = (
  /** 棒（horizontal で横向き。ヒストグラムは縦で隙間を狭く）。 */
  | { kind: "bar"; horizontal: boolean; hist?: boolean; categories: string[]; series: ChartSeries[]; xTitle: string; yTitle: string; stack?: "stack" | "percent" }
  /** 円（donut は内側の半径 %。0 で円）。 */
  | { kind: "pie"; categories: string[]; series: ChartSeries[]; colors: string[]; donut: number; xTitle: string; yTitle: string }
  /** 時刻の折れ線（日付の軸。area で面）。times はミリ秒。 */
  | { kind: "time"; times: number[]; series: ChartSeries[]; xTitle: string; yTitle: string; withTime: boolean; markers: boolean; area?: boolean; stack?: "stack" | "percent" }
  /** 数の横軸（散布図、lines で線をつなぐ）。 */
  | { kind: "xy"; xs: number[]; series: ChartSeries[]; xTitle: string; yTitle: string; lines: boolean }
) & {
  /** 凡例（なければ系列が 2 つ以上のとき）。 */
  legend?: boolean;
};

/** ミリ秒 → Excel の日付の数（時刻の表示の時刻: 日本時間・UTC、core/zone.ts）。 */
export const excelDate = (ms: number) => (ms + offsetMs()) / 86400000 + 25569;

export function chartDeck(c: ChartDeck, t: DeckText, into?: PptxGenJS): PptxGenJS {
  const { pptx, slide, body } = deck(t, into);
  const many = c.legend ?? c.series.length > 1;
  const common = {
    ...body,
    chartColors: c.series.map((s) => hex(s.color)),
    showLegend: many, legendPos: "t" as const, legendFontFace: FONT, legendFontSize: 11, legendColor: INK,
    catAxisLabelFontFace: FONT, valAxisLabelFontFace: FONT, catAxisLabelFontSize: 11, valAxisLabelFontSize: 11,
    catAxisLabelColor: MUTED, valAxisLabelColor: MUTED,
    showCatAxisTitle: Boolean(c.xTitle), catAxisTitle: c.xTitle, catAxisTitleFontFace: FONT, catAxisTitleFontSize: 11, catAxisTitleColor: MUTED,
    showValAxisTitle: Boolean(c.yTitle), valAxisTitle: c.yTitle, valAxisTitleFontFace: FONT, valAxisTitleFontSize: 11, valAxisTitleColor: MUTED,
    valGridLine: { color: GRID, size: 0.75 }, catGridLine: { style: "none" as const },
    lang: "ja-JP",
  };
  if (c.kind === "bar") {
    slide.addChart(pptx.ChartType.bar, c.series.map((s) => ({ name: s.name, labels: c.categories, values: s.values.map((v) => v ?? 0) })), {
      ...common,
      barDir: c.horizontal ? "bar" : "col",
      // 横向きは上から表と同じ順に
      ...(c.horizontal ? { catAxisOrientation: "maxMin" as "minMax", valAxisCrossesAt: "autoZero" as const } : {}),
      barGapWidthPct: c.hist ? 6 : 60,
      barGrouping: c.stack === "percent" ? "percentStacked" : c.stack ? "stacked" : "clustered",
      ...(c.stack ? { barOverlapPct: 100 } : {}),
    });
  } else if (c.kind === "pie") {
    slide.addChart(c.donut > 0 ? pptx.ChartType.doughnut : pptx.ChartType.pie, [{ name: c.series[0]?.name ?? "", labels: c.categories, values: (c.series[0]?.values ?? []).map((v) => v ?? 0) }], {
      ...common,
      chartColors: c.colors.map(hex),
      showLegend: true, legendPos: "r" as const,
      showPercent: true, dataLabelColor: INK, dataLabelFontFace: FONT, dataLabelFontSize: 10,
      ...(c.donut > 0 ? { holeSize: c.donut } : {}),
    });
  } else if (c.kind === "time") {
    slide.addChart(c.area ? pptx.ChartType.area : pptx.ChartType.line, c.series.map((s) => ({ name: s.name, labels: c.times.map((ms) => String(Number(excelDate(ms).toFixed(6)))), values: s.values as number[] })), {
      ...common,
      ...(c.area ? { barGrouping: c.stack === "percent" ? "percentStacked" : c.stack ? "stacked" : "standard" } : {}),
      catLabelFormatCode: c.withTime ? "m/d h:mm" : "yyyy/m/d",
      catAxisBaseTimeUnit: c.withTime ? undefined : "days",
      lineSize: 2,
      lineDataSymbol: c.markers ? "circle" : "none",
      lineDataSymbolSize: 6,
      displayBlanksAs: "span",
    });
  } else {
    slide.addChart(pptx.ChartType.scatter, [{ name: c.xTitle || "X", values: c.xs }, ...c.series.map((s) => ({ name: s.name, values: s.values as number[] }))], {
      ...common,
      lineSize: c.lines ? 2 : 0,
      lineDataSymbol: c.lines ? "none" : "circle",
      lineDataSymbolSize: 6,
      displayBlanksAs: "span",
    });
  }
  return pptx;
}

// ---- 図形（ネットワーク図・リフトの図） -----------------------------------------------------------

export interface SceneNode {
  /** 中心と大きさ（図の px）。 */
  x: number; y: number; r: number;
  icon: IconSpec;
  color: string;
  /** 白抜き（ID だけの点）。 */
  hollow?: boolean;
  /** 形の上に重ねる絵の PNG（data URL）。 */
  glyphPng?: string;
  /** 読み込んだ画像のアイコン（data URL）。 */
  imagePng?: string;
}
export interface SceneText { text: string; x: number; y: number; w: number; size: number; color: string; bold?: boolean; align?: "left" | "center" }
export interface SceneEdge { x1: number; y1: number; x2: number; y2: number; width: number; color: string }
export interface SceneLegend { label: string; icon: IconSpec; color: string; glyphPng?: string; imagePng?: string }
export interface Scene { w: number; h: number; background: string; nodes: SceneNode[]; edges: SceneEdge[]; texts: SceneText[]; legend: SceneLegend[] }

const PRESET: Record<Shape, string> = { circle: "ellipse", square: "rect", diamond: "diamond", triangle: "triangle", hexagon: "hexagon", star: "star5" };

/** 形の外枠（中心からの左上と幅・高さ、px）。icons.ts の shapePoints と同じ大きさ。 */
export function shapeFrame(shape: Shape | undefined, r: number): { dx: number; dy: number; w: number; h: number } {
  switch (shape) {
    case "square": return { dx: -0.88 * r, dy: -0.88 * r, w: 1.76 * r, h: 1.76 * r };
    case "diamond": return { dx: -1.22 * r, dy: -1.22 * r, w: 2.44 * r, h: 2.44 * r };
    case "triangle": return { dx: -1.196 * r, dy: -1.3 * r, w: 2.392 * r, h: 2.106 * r };
    case "hexagon": return { dx: -1.08 * r, dy: -0.935 * r, w: 2.16 * r, h: 1.87 * r };
    case "star": { const o = 1.38 * r; return { dx: -0.951 * o, dy: -o, w: 1.902 * o, h: 1.809 * o }; }
    default: return { dx: -r, dy: -r, w: 2 * r, h: 2 * r };
  }
}
const GLYPH_FIT: Record<Shape, [number, number]> = {
  circle: [1.5, 0], square: [1.55, 0], diamond: [1.3, 0], triangle: [1.05, 0.22], hexagon: [1.55, 0], star: [0.95, 0.08],
};

/** 図形のスライド（点が多すぎるときは picture を貼る）。戻り値の shapes は図形で入れたか。 */
export function sceneDeck(s: Scene, t: DeckText, picture?: { png: string; w: number; h: number }): { pptx: PptxGenJS; shapes: boolean } {
  if (picture && (s.nodes.length > SHAPE_LIMIT.nodes || s.edges.length > SHAPE_LIMIT.edges)) {
    return { pptx: pictureDeck(picture.png, picture.w, picture.h, { ...t, note: [t.note, `点が ${SHAPE_LIMIT.nodes.toLocaleString("ja-JP")} を超えるため画像で保存`].filter(Boolean).join("・") }), shapes: false };
  }
  const { pptx, slide, body } = deck(t);
  const legendW = s.legend.length ? 2.3 : 0;
  const area = { x: body.x, y: body.y, w: body.w - legendW - (legendW ? 0.2 : 0), h: body.h };
  const k = Math.min(area.w / s.w, area.h / s.h);
  const ox = area.x + (area.w - s.w * k) / 2, oy = area.y + (area.h - s.h * k) / 2;
  const X = (px: number) => ox + px * k, Y = (py: number) => oy + py * k;
  const bg = hex(s.background);
  slide.addShape(pptx.ShapeType.rect, { x: ox, y: oy, w: s.w * k, h: s.h * k, fill: { color: bg }, line: { color: GRID, width: 0.5 } });
  for (const e of s.edges) {
    const [x1, y1, x2, y2] = [X(e.x1), Y(e.y1), X(e.x2), Y(e.y2)];
    slide.addShape(pptx.ShapeType.line, {
      x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.max(0.001, Math.abs(x2 - x1)), h: Math.max(0.001, Math.abs(y2 - y1)),
      flipH: (x2 < x1) !== (y2 < y1),
      line: { color: hex(e.color), width: Math.max(0.5, e.width * 0.75) },
    });
  }
  for (const n of s.nodes) addMark(pptx, slide, n, X(n.x), Y(n.y), n.r * k, bg);
  for (const tx of s.texts) {
    slide.addText(tx.text, { x: X(tx.x), y: Y(tx.y), w: Math.max(0.3, tx.w * k + 0.08), h: Math.max(0.16, tx.size * 1.4 * k), fontFace: FONT, fontSize: Math.max(6, Math.round(tx.size * 0.75 * 2) / 2), color: hex(tx.color), bold: tx.bold, align: tx.align ?? "left", margin: 0, valign: "middle", fit: "none", wrap: false });
  }
  if (s.legend.length) {
    const lx = area.x + area.w + 0.2;
    slide.addText("凡例", { x: lx, y: body.y, w: legendW, h: 0.3, fontFace: FONT, fontSize: 11, bold: true, color: INK, margin: 0 });
    s.legend.slice(0, 26).forEach((l, i) => {
      const y = body.y + 0.38 + i * 0.27;
      addMark(pptx, slide, { x: 0, y: 0, r: 0, icon: l.icon, color: l.color, glyphPng: l.glyphPng, imagePng: l.imagePng }, lx + 0.1, y + 0.1, 0.075, bg);
      slide.addText(l.label, { x: lx + 0.28, y, w: legendW - 0.3, h: 0.2, fontFace: FONT, fontSize: 10, color: INK, margin: 0, valign: "middle" });
    });
  }
  return { pptx, shapes: true };
}

/** 点 1 つ（中心 cx, cy、大きさ r はインチ）。 */
function addMark(pptx: PptxGenJS, slide: PptxGenJS.Slide, n: SceneNode, cx: number, cy: number, r: number, bg: string): void {
  if (n.imagePng) {
    const s = r * 2.4;
    slide.addImage({ data: n.imagePng, x: cx - s / 2, y: cy - s / 2, w: s, h: s, transparency: n.hollow ? 55 : 0 });
    return;
  }
  const shape = n.icon.shape ?? "circle";
  const f = shapeFrame(shape, r);
  const color = hex(n.color);
  slide.addShape(PRESET[shape] as PptxGenJS.ShapeType, {
    x: cx + f.dx, y: cy + f.dy, w: f.w, h: f.h,
    fill: { color: n.hollow ? bg : color },
    line: { color: n.hollow ? color : bg, width: n.hollow ? 1 : 0.75 },
  });
  if (n.glyphPng && r >= 0.04) {
    const [kk, dy] = GLYPH_FIT[shape];
    const s = r * kk;
    slide.addImage({ data: n.glyphPng, x: cx - s / 2, y: cy - s / 2 + r * dy, w: s, h: s });
  }
}

// ---- 画像・表 ------------------------------------------------------------------------------------

/** 画像（PNG の data URL）を貼った 1 枚。w・h は画像の比を決める。 */
export function pictureDeck(png: string, w: number, h: number, t: DeckText, into?: PptxGenJS): PptxGenJS {
  const { pptx, slide, body } = deck(t, into);
  const k = Math.min(body.w / w, body.h / h);
  slide.addImage({ data: png, x: body.x + (body.w - w * k) / 2, y: body.y + (body.h - h * k) / 2, w: w * k, h: h * k });
  return pptx;
}

/** 文字の幅の見当（11 ポイントのインチ。全角は 1、英大文字は 0.75、ほかの半角は 0.6 文字分）。 */
const textInch = (s: string) => [...s].reduce((n, ch) => n + (/[A-Z_]/.test(ch) ? 0.75 : ch.charCodeAt(0) < 0x2e80 ? 0.6 : 1), 0) * (11 / 72);
const CELL_PAD = 0.22;
const LINE_H = 0.19;

/**
 * 表を 1 枚のスライドに収める: 列の幅を中身の長さで分け、折り返しを数えて、下にはみ出す前までの行にする
 * （はみ出すと、下の書き出した時刻に重なる）。長い文字は 3 行ほどで省く。
 */
export function fitTable(head: string[], rows: string[][]): { rows: string[][]; colW: number[] } {
  const width = SLIDE.w - 0.8;
  const height = SLIDE.h - 0.6 - 1.2;
  const want = head.map((h, c) => Math.min(3.4, Math.max(0.6, textInch(h) + CELL_PAD, ...rows.map((r) => textInch(r[c] ?? "") + CELL_PAD))));
  const sum = want.reduce((n, x) => n + x, 0);
  const least = Math.min(1, width / head.length);
  // 入りきらなければ、狭い列はそのまま、広い列を縮める
  let colW = want;
  if (sum > width) {
    const slack = want.map((w) => Math.max(0, w - least));
    const over = (sum - width) / (slack.reduce((n, x) => n + x, 0) || 1);
    colW = want.map((w, c) => w - slack[c] * over);
  }
  const room = (c: number) => Math.max(0.2, colW[c] - CELL_PAD);
  const clip = (s: string, c: number) => {
    if (textInch(s) <= room(c) * 2.7) return s;
    let out = "";
    let n = 0;
    for (const ch of s) {
      n += textInch(ch);
      if (n > room(c) * 2.6) break;
      out += ch;
    }
    return `${out}…`;
  };
  const tall = (r: string[]) => Math.max(1, ...r.map((v, c) => Math.ceil(textInch(v) / room(c)))) * LINE_H + 0.1;
  let left = height - tall(head);
  const out: string[][] = [];
  for (const row of rows) {
    const r = row.map(clip);
    left -= tall(r);
    if (left < 0) break;
    out.push(r);
  }
  return { rows: out, colW };
}

/** 表の 1 枚（fill でますを塗る）。 */
export function tableDeck(head: string[], rows: string[][], t: DeckText, fill?: (r: number, c: number) => string | null, into?: PptxGenJS, colW?: number[]): PptxGenJS {
  const { pptx, slide, body } = deck(t, into);
  const cell = (text: string, o: PptxGenJS.TableCellProps = {}) => ({ text, options: { fontFace: FONT, fontSize: 11, color: INK, valign: "middle" as const, ...o } });
  const data: PptxGenJS.TableRow[] = [
    head.map((h) => cell(h, { bold: true, fill: { color: "EEF1F5" } })),
    ...rows.map((r, i) => r.map((v, c) => {
      const f = fill?.(i, c);
      return cell(v, { bold: c === 0, ...(f ? { fill: { color: hex(f) } } : {}) });
    })),
  ];
  const widths = colW ?? head.map(() => Math.min(body.w, head.length * 1.9) / head.length);
  slide.addTable(data, { x: body.x, y: body.y, w: widths.reduce((n, x) => n + x, 0), colW: widths, border: { type: "solid", color: "D5D9E0", pt: 0.75 }, autoPage: false });
  return pptx;
}

// ---- 書き出す ------------------------------------------------------------------------------------

/**
 * .pptx のバイト列。グラフの値のない所（色分けの組にない行など）は、PowerPoint が直しを求めないよう
 * 空の値の点を XML から除く（点がないのは「値なし」の決まった書き方）。
 */
/**
 * グラフの軸を直す（PptxGenJS の書き方の足りないところ）:
 * - 日付の軸・値の軸から、項目の軸だけの要素（lblAlgn・noMultiLvlLbl・tickLblSkip・auto）を外す
 * - 日ごとの日付の軸に目盛りの間隔を足す（期間が長いと毎日・2 日ごとの目盛りで字が詰まる）
 * - 散布図の軸の数字は下と左に置く（値が負のとき、0 の線の上に数字が並ばないように）
 */
export function tidyAxes(xml: string): string {
  const scatter = xml.includes("<c:scatterChart>");
  return xml.replace(/<c:(dateAx|valAx)>[\s\S]*?<\/c:\1>/g, (ax, kind: string) => {
    ax = ax.replace(/\s*<c:(?:lblAlgn|noMultiLvlLbl|tickLblSkip) [^>]*\/>/g, "");
    if (kind === "valAx") {
      ax = ax.replace(/\s*<c:auto [^>]*\/>/g, "");
      return scatter ? ax.replace('<c:tickLblPos val="nextTo"/>', '<c:tickLblPos val="low"/>') : ax;
    }
    if (!ax.includes('<c:baseTimeUnit val="days"/>') || ax.includes("<c:majorUnit")) return ax;
    const days = [...xml.matchAll(/<c:cat>([\s\S]*?)<\/c:cat>/g)].flatMap((m) => [...m[1].matchAll(/<c:v>([-\d.]+)<\/c:v>/g)].map((v) => Number(v[1])));
    if (!days.length) return ax;
    const span = Math.max(...days) - Math.min(...days);
    const unit = span <= 16 ? null
      : span <= 120 ? { n: 7, u: "days" }
      : span <= 900 ? { n: Math.max(1, Math.ceil(span / 30.4 / 10)), u: "months" }
      : { n: Math.max(1, Math.ceil(span / 365.25 / 10)), u: "years" };
    return unit ? ax.replace('<c:baseTimeUnit val="days"/>', `<c:baseTimeUnit val="days"/><c:majorUnit val="${unit.n}"/><c:majorTimeUnit val="${unit.u}"/>`) : ax;
  });
}

export async function pptxBytes(pptx: PptxGenJS): Promise<Uint8Array> {
  const raw = (await pptx.write({ outputType: "uint8array" })) as Uint8Array;
  const zip = await JSZip.loadAsync(raw);
  const charts = Object.keys(zip.files).filter((n) => /^ppt\/charts\/chart\d+\.xml$/.test(n));
  if (!charts.length) return raw;
  for (const n of charts) {
    const xml = await zip.file(n)!.async("string");
    zip.file(n, tidyAxes(xml.replace(/<c:pt idx="\d+"><c:v><\/c:v><\/c:pt>/g, "")));
  }
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

export const PPTX_TYPE = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
