import "./styles.css";
import "./ui/sql/sql.css";
import { h, render } from "preact";
import { S } from "./core/data.js";
import { start } from "./ui/ui.js";
import { resize } from "./graph/graph.js";
import { SqlView } from "./ui/sql/SqlView";
import * as sql from "./ui/sql/state";
import * as sparqlEngine from "./sparql/engine";

type View = "graph" | "sql";
const $ = (id: string) => document.getElementById(id)!;

/** 画面を切り替える（ネットワーク図・SQL）。 */
export function showView(view: View): void {
  const graph = view === "graph";
  $("toolbar").classList.toggle("hidden", !graph);
  $("graphView").classList.toggle("hidden", !graph);
  $("sqlView").classList.toggle("hidden", graph);
  for (const [id, v] of [["viewGraph", "graph"], ["viewSql", "sql"]] as const) {
    $(id).classList.toggle("on", v === view);
    $(id).setAttribute("aria-selected", String(v === view));
  }
  // 隠れていた間は図の大きさが 0 なので、出したらすぐ測り直す（このあとの「寄せる」が正しい大きさで動くように）。
  if (graph) { resize(); S.dirty = true; }
}

start();
$("viewGraph").addEventListener("click", () => showView("graph"));
$("viewSql").addEventListener("click", () => showView("sql"));
window.addEventListener("mikage:config", () => sql.configChanged());
render(h(SqlView, { showGraph: () => showView("graph") }), $("sqlView"));
(window as unknown as { __analysis: unknown }).__analysis = { S, sql, showView, sparqlEngine };
