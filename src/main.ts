import "ol/ol.css";
import "./styles.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { S } from "./core/data.js";
import { openFromMikage, start } from "./ui/ui.js";
import { resize } from "./graph/graph.js";
import * as graph from "./graph/graph.js";
import * as graphData from "./core/data.js";
import * as layout from "./graph/layout-ctl";
import * as sql from "./ui/sql/state";
import * as sqlHistory from "./ui/sql/history";
import * as map from "./ui/map/state";
import * as mapCtl from "./ui/map/ctl";
import * as an from "./ui/map/analysis";
import * as notes from "./ui/sql/Side";
import * as sparqlEngine from "./sparql/engine";
import { VIEW_LABEL, currentView, views, type View } from "./ui/views";
import { etlOn, etlShown, feedShown, logsOn, logsShown, ticketsOn, ticketsShown } from "./ui/graph/state";
import * as etl from "./etl/state";
import * as logs from "./logs/state";
import { work } from "./work/store";
import { layerKey } from "./core/direct";
import { mikage, mikageSettings, servedByMikage } from "./core/mikage";
import { watchLink } from "./core/link";
import * as webLog from "./core/web-log";
import { watchEditing } from "./dash/together";
import { watchVersion } from "./dash/watch";
import { reconnect } from "./ui/reconnect";
import * as feed from "./feed/state";
import * as feedMap from "./feed/feed-map";
import * as dash from "./dash/state";
import { parseHash } from "./dash/model";
import * as zone from "./core/zone";
import { App } from "./app/App";
import "./dash/aoi-setup";
import "./orbit/reach-setup";
import { setupClouds } from "./dash/cloud-setup";
import { forceGl } from "./map/gpu";
import { followExtent } from "./dash/follow";
import { open3d } from "./map3d/open";
import { hooks } from "./core/hooks";
import { onPartGone, prefetchParts } from "./core/parts";

setupClouds();
// エラーを MIKAGE の監査ログに（core/web-log.ts）: どの画面・どの表のものか
webLog.place.screen = () => {
  const view = currentView.peek();
  const board = view === "dashboard" ? dash.item.peek()?.title : "";
  return board ? `${VIEW_LABEL[view]}「${board}」` : VIEW_LABEL[view];
};
webLog.place.table = (url) => sql.tables.peek().find((t) => layerKey(t.url) === layerKey(url))?.name ?? "";
webLog.watchErrors();

/** 画面を切り替える（ネットワーク図・SQL・地図（1 つの画面）・新着画像・ダッシュボード・空間 ETL・ログ分析・チケット）。 */
export function showView(view: View): void {
  if (view === "feed" && !servedByMikage()) return;
  if (view === "etl" && !etlOn.peek()) return;
  if (view === "logs" && !logsOn.peek()) return;
  if (view === "tickets" && !ticketsOn.peek()) return;
  // 空間 ETL は MIKAGE が窓口を持つときだけ（mikage/config の etl）。はじめて出すときに作り、接続・フォルダを聞く。
  if (view === "etl") etlShown.value = true;
  // ログ分析はポータルの「開発者グループ」だけ（mikage/config の logs）。はじめて出すときに作り、今日のログを読む。
  if (view === "logs") logsShown.value = true;
  // チケットは設定ファイルに tickets があるとき（mikage/config の tickets）。はじめて出すときに作り、プロジェクトと一覧を読む。
  if (view === "tickets") ticketsShown.value = true;
  // 新着画像は MIKAGE から開いたときだけ（MIKAGE が検索し、開く）。はじめて出すときに作る。
  if (view === "feed") feedShown.value = true;
  currentView.value = view;
  feed.active.value = view === "feed";
  // アドレスの #: 新着画像は #feed、空間 ETL は #etl、ログ分析は #logs、ダッシュボードは #dashboard/<ID>、チケットは #tickets/…（続きは tickets/state.ts。ほかの画面では外す）
  const own = view === "feed" ? "#feed" : view === "etl" ? "#etl" : view === "logs" ? "#logs" : view === "dashboard" ? (location.hash.startsWith("#tickets") ? "#dashboard" : null) : view === "tickets" ? (location.hash.startsWith("#tickets") ? null : "#tickets") : "";
  if (own !== null && location.hash !== own && (own || location.hash === "#feed" || location.hash === "#etl" || location.hash === "#logs" || location.hash.startsWith("#dashboard") || location.hash.startsWith("#tickets"))) {
    history.replaceState(null, "", own || location.pathname + location.search);
  }
}
views.show = showView;
/** 出した画面の大きさを測り直す（隠れていた間は 0 なので）。 */
views.shown = (view) => {
  if (view === "graph") { resize(); S.dirty = true; }
  if (view === "sql") mapCtl.updateSize();
  if (view === "feed") feedMap.updateFeedMapSize();
  if (view === "dashboard") dash.shown();
};

window.addEventListener("mikage:config", () => { sql.configChanged(); map.configChanged(); });
map.configChanged();
createRoot(document.getElementById("app")!).render(createElement(App));
start();
(window as unknown as { __analysis: unknown }).__analysis = Object.assign(hooks, { S, sql, sqlHistory, map, mapCtl, an, notes, work, showView, sparqlEngine, mikage, graph, graphData, layout, feed, zone, dash, etl, logs, daily: () => import("./daily/material"), forceGl, followExtent, open3d });
// 新着画像（MIKAGE の「画像 ▸ 新着画像（ブラウザ）」は #feed で開く）
if (servedByMikage()) {
  if (location.hash === "#feed") showView("feed");
  window.addEventListener("hashchange", () => { if (location.hash === "#feed") showView("feed"); });
}
// ダッシュボード（共有のリンク http://127.0.0.1:<ポート>/dashboard/<ID> は MIKAGE が #dashboard/<ID> に送り直す）。
// 設定ファイルを読み終えてから開く（パネルの問いが表を使うため）。
let dashWanted = parseHash(location.hash);
function openDashFromHash(): void {
  const want = parseHash(location.hash);
  if (!want && location.hash !== "#dashboard") return;
  showView("dashboard");
  if (!want) return;
  if (!S.cfg) {
    dashWanted = want;
    return;
  }
  if (dash.item.peek()?.id !== want.id) void dash.open(want.id, want.values);
}
window.addEventListener("hashchange", openDashFromHash);
window.addEventListener("mikage:config", () => {
  // 設定ファイルが変わった: 一覧を読み直す（表の場所が変わりうる）
  dash.listing.value = null;
  // （一覧を読み直す。開いたときに出すダッシュボードは、設定ファイルを読んでから開く）
  if (currentView.peek() === "dashboard" && !dashWanted) dash.shown();
  else if (currentView.peek() === "dashboard") void dash.loadList();
  if (!dashWanted) return;
  const want = dashWanted;
  dashWanted = null;
  showView("dashboard");
  void dash.open(want.id, want.values);
});
if (dashWanted || location.hash === "#dashboard") showView("dashboard");
// MIKAGE から開いたとき（127.0.0.1）は、MIKAGE の設定ファイルですぐ開く。空間 ETL（#etl）・ログ分析（#logs）・チケット（#tickets/…）は MIKAGE の答え（etl・logs・tickets）を待ってから。
// そのあとは MIKAGE とのつながりを見て、QGIS を起動し直したら自動でつなぎ直す（core/link.ts）。
const showFromHash = () => { if (location.hash === "#etl") showView("etl"); else if (location.hash === "#logs") showView("logs"); else if (location.hash.startsWith("#tickets")) showView("tickets"); };
async function startWithMikage(): Promise<void> {
  if (!servedByMikage()) return;
  const m = await mikageSettings();
  if (m) void openFromMikage(m).then(showFromHash);
  const link = watchLink({ settled: () => Boolean(S.cfg), back: reconnect, version: __MIKAGE_ANALYSIS_VERSION__ });
  // 部品が読めなかった: MIKAGE の様子（閉じた・更新した）をすぐ見て、頭に出す
  onPartGone.tell = () => void link.look();
}
void startWithMikage();
watchEditing();
watchVersion();
window.addEventListener("hashchange", showFromHash);
// まだ読んでいない画面の部品を、落ち着いてから先に読んでおく（QGIS を閉じている間も開けるように）
window.addEventListener("load", () => setTimeout(() => void prefetchParts(), 5000));
