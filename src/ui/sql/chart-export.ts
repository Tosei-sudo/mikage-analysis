// 結果のグラフの保存: PNG（題・凡例つき）と PowerPoint（PowerPoint のグラフ。点が多すぎるときは画像）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { S } from "../../core/data.js";
import { status } from "../../core/esri.js";
import { hexColor } from "../../icons/picker";
import { sourceNote, svgFigure, type FigureText } from "../../export/figure";
import { PPTX_TYPE, chartDeck, pictureDeck, pptxBytes } from "../../export/pptx";
import { fileStamp, safeName, saveBlob, saveCanvas } from "../../export/save";
import { build, type ChartSpec } from "./Chart";
import { CHART_POINT_LIMIT, chartDeckOf, chartLegend, chartPoints, chartTitle } from "./chart-deck";

export interface ChartSource {
  columns: string[];
  rows: SqlValue[][];
  view: number[];
  spec: ChartSpec;
  lang: "sql" | "sparql";
}

const chartSvg = () => document.querySelector<SVGSVGElement>(".chartPane .chartBox svg");

function texts(src: ChartSource) {
  const model = build(src.columns, src.rows, src.view, src.spec);
  if (!model) return null;
  const title = chartTitle(model, src.columns, src.spec);
  const subtitle = [`${src.view.length.toLocaleString("ja-JP")} 行（${src.lang === "sparql" ? "SPARQL" : "SQL"} の結果）`, model.note].filter(Boolean).join("・");
  const legend = chartLegend(model).map((l) => ({ label: l.label, color: hexColor(l.color) }));
  return { model, t: { title, subtitle, legend, note: sourceNote(S.fileName) } as FigureText };
}

function ready(src: ChartSource) {
  const svg = chartSvg();
  const x = texts(src);
  if (!svg || !x) {
    status("描いたグラフがない（グラフの形と列を選ぶ）", "warn");
    return null;
  }
  return { svg, ...x };
}

export async function chartPng(src: ChartSource): Promise<void> {
  const r = ready(src);
  if (!r) return;
  const c = await svgFigure(r.svg, r.t);
  await saveCanvas(`${safeName(r.t.title)}_${fileStamp()}.png`, c);
}

export async function chartPptx(src: ChartSource): Promise<void> {
  const r = ready(src);
  if (!r) return;
  const deckText = { title: r.t.title, subtitle: r.t.subtitle, note: r.t.note };
  let pptx;
  if (chartPoints(r.model) > CHART_POINT_LIMIT) {
    const pic = await svgFigure(r.svg, { title: "", legend: r.t.legend });
    pptx = pictureDeck(pic.toDataURL("image/png"), pic.width, pic.height, { ...deckText, note: `${deckText.note}・点が ${CHART_POINT_LIMIT.toLocaleString("ja-JP")} を超えるので画像で入れた` });
    status(`点が ${CHART_POINT_LIMIT.toLocaleString("ja-JP")} を超えるので、PowerPoint にはグラフの画像を入れた`, "warn");
  } else {
    pptx = chartDeck(chartDeckOf(r.model, src.columns, src.spec, hexColor), deckText);
  }
  const bytes = await pptxBytes(pptx);
  saveBlob(`${safeName(r.t.title)}_${fileStamp()}.pptx`, new Blob([bytes as BlobPart], { type: PPTX_TYPE }));
}
