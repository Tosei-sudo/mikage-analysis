// 結果のグラフの保存: PNG（題・凡例つき）と PowerPoint（PowerPoint のグラフ。点が多すぎるときは画像）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { S } from "../../core/data.js";
import { status } from "../../core/esri.js";
import { levelOf, type Used } from "../../core/classification";
import { hexColor } from "../../icons/picker";
import { canvasFigure, sourceNote, type FigureText } from "../../export/figure";
import { pptxMaker } from "../../export/parts";
import { fileStamp, safeName, saveBlob, saveCanvas, type Source } from "../../export/save";
import { build, chartCanvas, type ChartSpec } from "./Chart";
import { CHART_POINT_LIMIT, chartDeckOf, chartLegend, chartPoints, chartTitle } from "./chart-deck";

export interface ChartSource {
  columns: string[];
  rows: SqlValue[][];
  view: number[];
  spec: ChartSpec;
  lang: "sql" | "sparql";
  /** 結果が読んだ表と機密区分。 */
  used: Used;
}

const sourceOf = (src: ChartSource): Source => ({ what: "web-sql", used: src.used, count: src.view.length });

/** 画面のグラフの大きさ（保存する図も同じ大きさで描く）。 */
function chartSize(): { w: number; h: number } {
  const r = document.querySelector(".chartPane .chartBox .echart")?.getBoundingClientRect();
  return r && r.width > 100 && r.height > 80 ? { w: Math.round(r.width), h: Math.round(r.height) } : { w: 960, h: 480 };
}

function texts(src: ChartSource) {
  const model = build(src.columns, src.rows, src.view, src.spec);
  if (!model) return null;
  const title = chartTitle(model, src.columns, src.spec);
  const subtitle = [`${src.view.length.toLocaleString("ja-JP")} 行（${src.lang === "sparql" ? "SPARQL" : "SQL"} の結果）`, model.note].filter(Boolean).join("・");
  const legend = chartLegend(model, src.spec).map((l) => ({ label: l.label, color: hexColor(l.color) }));
  return { model, t: { title, subtitle, legend, note: sourceNote(S.fileName), level: levelOf(src.used) } as FigureText };
}

function ready(src: ChartSource) {
  const x = texts(src);
  if (!x) {
    status("グラフなし。グラフの種類と列を選択", "warn");
    return null;
  }
  return x;
}

/** グラフを題・凡例つきの Canvas に（ECharts で画面に出さずに描く）。 */
function figure(src: ChartSource, model: NonNullable<ReturnType<typeof build>>, t: FigureText): HTMLCanvasElement {
  const { w, h } = chartSize();
  const c = chartCanvas({ model, columns: src.columns, rows: src.rows, spec: src.spec }, w, h);
  return canvasFigure(c, w, h, t);
}

export async function chartPng(src: ChartSource): Promise<void> {
  const r = ready(src);
  if (!r) return;
  const c = figure(src, r.model, r.t);
  await saveCanvas(`${safeName(r.t.title)}_${fileStamp()}.png`, c, sourceOf(src));
}

export async function chartPptx(src: ChartSource): Promise<void> {
  const r = ready(src);
  if (!r) return;
  const { PPTX_TYPE, chartDeck, pictureDeck, pptxBytes } = await pptxMaker();
  const deckText = { title: r.t.title, subtitle: r.t.subtitle, note: r.t.note, level: r.t.level };
  let pptx;
  if (chartPoints(r.model) > CHART_POINT_LIMIT) {
    const pic = figure(src, r.model, { title: "", legend: r.t.legend, level: null });
    pptx = pictureDeck(pic.toDataURL("image/png"), pic.width, pic.height, { ...deckText, note: `${deckText.note}・点が ${CHART_POINT_LIMIT.toLocaleString("ja-JP")} を超えるため画像で保存` });
    status(`点が ${CHART_POINT_LIMIT.toLocaleString("ja-JP")} を超えるため、PowerPoint にはグラフを画像で保存`, "warn");
  } else {
    pptx = chartDeck(chartDeckOf(r.model, src.columns, src.spec, hexColor), deckText);
  }
  const bytes = await pptxBytes(pptx);
  saveBlob(`${safeName(r.t.title)}_${fileStamp()}.pptx`, new Blob([bytes as BlobPart], { type: PPTX_TYPE }), sourceOf(src));
}
