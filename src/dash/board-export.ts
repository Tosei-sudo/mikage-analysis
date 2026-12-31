// ダッシュボード全体を書き出す（2026-12-19 第 4 弾）: PNG（画面のまま 1 枚）と PowerPoint（全体 1 枚 + パネルごと 1 枚）。
// 題の下に条件（共通の条件の値・選択・期間など）、下に書き出した時刻を書き込む。
//
// 画面の絵は、パネルの DOM を写して（計算した見た目を style に書き込み、canvas は画像に）SVG の foreignObject で描く。
// グラフは PowerPoint のグラフ（あとで直せる）、表は PowerPoint の表、ほかのパネルは画面の絵を貼る。
import type PptxGenJS from "pptxgenjs";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { levelFor } from "../core/audit";
import { shown, type Marking } from "../core/classification";
import { drawHandling, drawTag } from "../export/figure";
import { hexColor } from "../icons/picker";
import { scaleOf } from "../core/look";
import { cellText } from "../sql/csv";
import { timeText } from "../core/zone";
import { pptxMaker } from "../export/parts";
import { fileStamp, safeName, saveBlob, saveCanvas, type Source } from "../export/save";
import { chartFromNote } from "../notes/note";
import { autoSpec, build } from "../ui/sql/chart-model";
import { CHART_POINT_LIMIT, chartDeckOf, chartPoints } from "../ui/sql/chart-deck";
import { KIND_LABEL, docked, type Panel } from "./model";

// ---- 条件の文字（DOM なし） ------------------------------------------------------------------------

export interface BoardState {
  title: string;
  /** 共通の条件の値（空は書かない）。 */
  values: Record<string, string>;
  /** 選択（パネルの選択の文字）。 */
  selections: string[];
  /** ほかの条件（期間・ドリルダウンなど）。 */
  extra: string[];
}

/** 題の下に書く条件（「:種類 = 船舶・選択: 舞鶴・期間: 直近 7 日」。なければ "条件なし"）。 */
export function conditionText(s: Pick<BoardState, "values" | "selections" | "extra">): string {
  const parts = [
    ...Object.entries(s.values).filter(([, v]) => v !== "").map(([k, v]) => `:${k} = ${v}`),
    ...s.selections.map((x) => `選択: ${x}`),
    ...s.extra.filter(Boolean),
  ];
  return parts.length ? parts.join("・") : "条件なし";
}

/** 下に書く文字（書き出した時刻）。 */
export const footText = (at: number) => `MIKAGE 統合データ分析・ダッシュボード・${timeText(at)} 時点`;

/** PowerPoint に表で入れる行・列の上限（多い分は省く）。 */
export const TABLE_ROWS = 18;
export const TABLE_COLS = 8;

/** パネルの並び（上から、左から。上の欄・左の欄の条件と、重ねたタブは除く）。 */
export const boardOrder = (panels: Panel[]) => panels.filter((p) => !docked(p)).sort((a, b) => a.y - b.y || a.x - b.x);

// ---- 画面の絵 ------------------------------------------------------------------------------------

/** 絵に入れない、画面で押すためのもの（パネルの「…」・地図の道具と拡大縮小。場所は空けておく）。 */
const SCREEN_ONLY = "[data-screen-only], .mapTools, .ol-zoom, .ol-rotate";

/** 計算した見た目をすべて style に書き込んだ複製（canvas・img は data URL の画像に、入力欄は値を）。 */
function cloneStyled(src: Node): Node | null {
  if (src.nodeType === Node.TEXT_NODE) return src.cloneNode();
  if (src.nodeType !== Node.ELEMENT_NODE) return null;
  const el = src as Element;
  const cs = getComputedStyle(el);
  if (cs.display === "none") return null;
  let out: Element;
  if (el instanceof HTMLCanvasElement) {
    const img = document.createElement("img");
    try { img.src = el.toDataURL("image/png"); } catch { /* 画像にできない（よそのタイル）: 空のまま */ }
    out = img;
  } else if (el instanceof HTMLImageElement) {
    out = document.createElement("img");
    (out as HTMLImageElement).src = dataUrlOf(el) ?? "";
  } else if (el instanceof SVGElement && el.tagName.toLowerCase() === "svg") {
    // 絵記号（lucide）: currentColor を解いて、そのまま写す
    out = el.cloneNode(true) as Element;
    out.setAttribute("color", cs.color);
    const k = scaleOf(el);
    out.setAttribute("width", String(el.getBoundingClientRect().width / k || cs.width));
    out.setAttribute("height", String(el.getBoundingClientRect().height / k || cs.height));
  } else {
    out = el.cloneNode(false) as Element;
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) out.setAttribute("value", el.value);
    if (el instanceof HTMLSelectElement) {
      // 選んだ値の文字だけ（選ぶ欄の中身は出さない）
      const span = document.createElement("span");
      span.textContent = el.selectedOptions[0]?.textContent ?? "";
      out = span;
    } else if (!el.matches(SCREEN_ONLY)) for (const c of [...el.childNodes]) {
      const k = cloneStyled(c);
      if (k) out.appendChild(k);
    }
  }
  let css = "";
  for (let i = 0; i < cs.length; i++) {
    const name = cs[i];
    css += `${name}:${cs.getPropertyValue(name)};`;
  }
  (out as HTMLElement).style.cssText = css;
  if (el instanceof HTMLSelectElement) (out as HTMLElement).style.setProperty("appearance", "none");
  if (el.matches(SCREEN_ONLY)) (out as HTMLElement).style.setProperty("visibility", "hidden");
  // スクロールしている欄は、見えているところを出す
  if ((el.scrollTop || el.scrollLeft) && !(el instanceof HTMLCanvasElement)) {
    for (const child of [...out.children] as HTMLElement[]) {
      const pos = child.style.getPropertyValue("position");
      if (pos === "static" || pos === "relative" || pos === "") {
        child.style.setProperty("position", "relative");
        child.style.setProperty("top", `${(parseFloat(child.style.getPropertyValue("top")) || 0) - el.scrollTop}px`);
        child.style.setProperty("left", `${(parseFloat(child.style.getPropertyValue("left")) || 0) - el.scrollLeft}px`);
      } else {
        child.style.setProperty("translate", `${-el.scrollLeft}px ${-el.scrollTop}px`);
      }
    }
  }
  return out;
}

function dataUrlOf(img: HTMLImageElement): string | null {
  try {
    if (!img.naturalWidth) return null;
    const c = document.createElement("canvas");
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    c.getContext("2d")!.drawImage(img, 0, 0);
    return c.toDataURL("image/png");
  } catch {
    return null;
  }
}

const loadImage = (src: string) => new Promise<HTMLImageElement>((res, rej) => {
  const img = new Image();
  img.onload = () => res(img);
  img.onerror = () => rej(new Error("画面の画像は作成不可"));
  img.src = src;
});

/** 要素の今の見た目の絵（scale 倍）。 */
export async function snapshot(el: HTMLElement, scale = 2, background = ""): Promise<HTMLCanvasElement> {
  const r = el.getBoundingClientRect();
  const w = Math.max(1, Math.ceil(r.width));
  const h = Math.max(1, Math.ceil(r.height));
  const clone = cloneStyled(el) as HTMLElement;
  clone.style.setProperty("margin", "0");
  clone.style.setProperty("position", "relative");
  clone.style.setProperty("inset", "auto");
  clone.style.setProperty("left", "0");
  clone.style.setProperty("top", "0");
  clone.style.setProperty("transform", "none");
  clone.setAttribute("xmlns", "http://www.w3.org/1999/xhtml");
  const xml = new XMLSerializer().serializeToString(clone);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject x="0" y="0" width="${w}" height="${h}">${xml}</foreignObject></svg>`;
  const img = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  const g = c.getContext("2d")!;
  g.scale(scale, scale);
  if (background) {
    g.fillStyle = background;
    g.fillRect(0, 0, w, h);
  }
  g.drawImage(img, 0, 0, w, h);
  return c;
}

const cssVar = (name: string, fallback: string, el: Element = document.documentElement) => getComputedStyle(el).getPropertyValue(name).trim() || fallback;

/** 題・条件・時刻を上と下に描いた 1 枚（level: 機密区分を右上と右下に）。 */
export function framed(body: HTMLCanvasElement, s: BoardState, at: number, level: Marking | null, scale = 2): HTMLCanvasElement {
  const pad = 16, head = 54, foot = 24;
  const w = body.width / scale, h = body.height / scale;
  const c = document.createElement("canvas");
  c.width = Math.round((w + pad * 2) * scale);
  c.height = Math.round((h + head + foot + pad) * scale);
  const g = c.getContext("2d")!;
  g.scale(scale, scale);
  const font = getComputedStyle(document.body).fontFamily || "sans-serif";
  g.fillStyle = cssVar("--background", "#ffffff");
  g.fillRect(0, 0, w + pad * 2, h + head + foot + pad);
  g.fillStyle = cssVar("--foreground", "#1d2433");
  g.font = `600 18px ${font}`;
  g.textBaseline = "top";
  const mark = shown(level) ? level : null;
  const tag = mark ? drawTag(g, mark, pad + w, 12) + 12 : 0;
  g.fillText(clipText(g, s.title, w - tag), pad, 12);
  g.fillStyle = cssVar("--muted-foreground", "#5b6478");
  g.font = `12px ${font}`;
  g.fillText(clipText(g, conditionText(s), w), pad, 36);
  g.drawImage(body, pad, head, w, h);
  g.fillText(footText(at), pad, head + h + 6);
  g.textBaseline = "alphabetic";
  if (mark) drawHandling(g, mark, pad + w, head + h + 17);
  return c;
}

function clipText(g: CanvasRenderingContext2D, text: string, width: number): string {
  if (g.measureText(text).width <= width) return text;
  let out = text;
  while (out && g.measureText(`${out}…`).width > width) out = out.slice(0, -1);
  return `${out}…`;
}

// ---- 書き出す ------------------------------------------------------------------------------------

export interface PanelAnswer {
  columns: string[];
  rows: SqlValue[][];
}

export interface BoardSource {
  state: BoardState;
  panels: Panel[];
  /** パネルの答え（今の絞り込みのまま）。 */
  answers: Record<string, PanelAnswer | undefined>;
  /** パネルの題（{…} を差し込んだもの）。 */
  titleOf: (p: Panel) => string;
  /** 並べた格子（.dashGrid）。 */
  grid: HTMLElement;
  /** 使う表と機密区分。 */
  source: Source;
}

/** 全体の絵（題・条件・時刻つき）。 */
export async function boardCanvas(src: BoardSource, at = Date.now()): Promise<HTMLCanvasElement> {
  const body = await snapshot(src.grid, 2, cssVar("--board", "#ffffff"));
  return framed(body, src.state, at, levelFor(src.source));
}

export async function boardPng(src: BoardSource): Promise<void> {
  const c = await boardCanvas(src);
  await saveCanvas(`${safeName(src.state.title)}_${fileStamp()}.png`, c, src.source);
}

/** パネル 1 枚分のスライド。 */
async function panelSlide(make: Awaited<ReturnType<typeof pptxMaker>>, pptx: PptxGenJS, src: BoardSource, p: Panel, sub: string, note: string): Promise<boolean> {
  const title = src.titleOf(p) || KIND_LABEL[p.kind];
  const a = src.answers[p.id];
  const el = src.grid.querySelector<HTMLElement>(`section[data-shown="${CSS.escape(p.id)}"]`);
  const t = { title, subtitle: [p.note?.trim() ?? "", sub].filter(Boolean).join("・"), note, level: levelFor(src.source) };
  // 分けて並べたグラフは、並んだ画面の絵で
  if (p.kind === "chart" && a?.rows.length && !p.facet) {
    const spec = (p.chart ? chartFromNote(p.chart, a.columns) : null) ?? autoSpec(a.columns, a.rows);
    const model = build(a.columns, a.rows, a.rows.map((_r, i) => i), spec);
    if (model && model.kind !== "heat" && chartPoints(model) <= CHART_POINT_LIMIT) {
      make.chartDeck(chartDeckOf(model, a.columns, spec, (c) => hexColor(c, el)), { ...t, subtitle: [t.subtitle, model.note].filter(Boolean).join("・") }, pptx);
      return true;
    }
  }
  if (p.kind === "table" && a) {
    const cols = a.columns.filter((c) => !/^SHAPE$/i.test(c)).slice(0, TABLE_COLS);
    const at = cols.map((c) => a.columns.indexOf(c));
    const { rows, colW } = make.fitTable(cols, a.rows.slice(0, TABLE_ROWS).map((r) => at.map((i) => cellText(r[i]))));
    const more = a.rows.length > rows.length ? `先頭の ${rows.length} 行（全 ${a.rows.length.toLocaleString("ja-JP")} 行）` : "";
    make.tableDeck(cols, rows, { ...t, subtitle: [t.subtitle, more].filter(Boolean).join("・") }, undefined, pptx, colW);
    return true;
  }
  // ほかは画面の絵（見えているパネルだけ）
  if (!el) return false;
  const pic = await snapshot(el, 2, cssVar("--card", "#ffffff", el));
  make.pictureDeck(pic.toDataURL("image/png"), pic.width, pic.height, t, pptx);
  return true;
}

/** 全体 1 枚 + パネルごと 1 枚の PowerPoint。 */
export async function boardPptx(src: BoardSource): Promise<{ slides: number }> {
  const make = await pptxMaker();
  const at = Date.now();
  const sub = conditionText(src.state);
  const note = footText(at);
  const pptx = make.newDeck(src.state.title);
  const whole = await snapshot(src.grid, 2, cssVar("--board", "#ffffff"));
  make.pictureDeck(whole.toDataURL("image/png"), whole.width, whole.height, { title: src.state.title, subtitle: sub, note, level: levelFor(src.source) }, pptx);
  let slides = 1;
  for (const p of boardOrder(src.panels)) if (await panelSlide(make, pptx, src, p, sub, note)) slides++;
  const bytes = await make.pptxBytes(pptx);
  saveBlob(`${safeName(src.state.title)}_${fileStamp()}.pptx`, new Blob([bytes as BlobPart], { type: make.PPTX_TYPE }), src.source);
  return { slides };
}
