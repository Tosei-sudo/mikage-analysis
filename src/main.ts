import "ol/ol.css";
import "./styles.css";
import "./ui/sql/sql.css";
import "./ui/map/map.css";
import { h, render } from "preact";
import { S } from "./core/data.js";
import { about, openFromMikage, start } from "./ui/ui.js";
import { resize } from "./graph/graph.js";
import * as graph from "./graph/graph.js";
import * as graphData from "./core/data.js";
import * as layout from "./graph/layout-ctl";
import * as cyr from "./graph/cy-render";
import { SqlView } from "./ui/sql/SqlView";
import { MapView } from "./ui/map/MapView";
import * as sql from "./ui/sql/state";
import * as map from "./ui/map/state";
import * as mapCtl from "./ui/map/ctl";
import * as an from "./ui/map/analysis";
import * as notes from "./ui/sql/Side";
import * as sparqlEngine from "./sparql/engine";
import { views, type View } from "./ui/views";
import { work } from "./work/store";
import { mikage } from "./core/mikage";

const $ = (id: string) => document.getElementById(id)!;
const TABS: [string, View][] = [["viewGraph", "graph"], ["viewSql", "sql"], ["viewMap", "map"]];

/** 画面を切り替える（ネットワーク図・SQL・地図）。 */
export function showView(view: View): void {
  views.current = view;
  $("toolbar").classList.toggle("hidden", view !== "graph");
  $("graphView").classList.toggle("hidden", view !== "graph");
  $("sqlView").classList.toggle("hidden", view !== "sql");
  $("mapView").classList.toggle("hidden", view !== "map");
  for (const [id, v] of TABS) {
    $(id).classList.toggle("on", v === view);
    $(id).setAttribute("aria-selected", String(v === view));
  }
  // 隠れていた間は図の大きさが 0 なので、出したらすぐ測り直す（このあとの「寄せる」が正しい大きさで動くように）。
  if (view === "graph") { resize(); S.dirty = true; }
  if (view === "map") mapCtl.updateSize();
}
views.show = showView;

start();
$("btnAbout").addEventListener("click", about);
for (const [id, v] of TABS) $(id).addEventListener("click", () => showView(v));
window.addEventListener("mikage:config", () => { sql.configChanged(); map.configChanged(); });
map.configChanged();
render(h(SqlView, { showGraph: () => showView("graph"), showMap: () => showView("map") }), $("sqlView"));
render(h(MapView, {}), $("mapView"));
(window as unknown as { __analysis: unknown }).__analysis = { S, sql, map, mapCtl, an, notes, work, showView, sparqlEngine, mikage, graph, graphData, layout, cyr };
// MIKAGE から開いたとき（127.0.0.1）は、MIKAGE の設定ファイルですぐ開く。
void openFromMikage();
