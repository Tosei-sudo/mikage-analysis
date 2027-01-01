import "ol/ol.css";
import "./styles.css";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { S } from "./core/data";
import { status } from "./core/esri";
import { openFromMikage, start } from "./ui/ui";
import { resize } from "./graph/graph";
import * as graph from "./graph/graph";
import * as graphData from "./core/data";
import * as layout from "./graph/layout-ctl";
import * as sql from "./ui/sql/state";
import * as sqlHistory from "./ui/sql/history";
import * as map from "./ui/map/state";
import * as mapCtl from "./ui/map/ctl";
import * as an from "./ui/map/analysis";
import * as notes from "./ui/sql/Side";
import * as sparqlEngine from "./sparql/engine";
import { VIEW_LABEL, currentView, views, type View } from "./ui/views";
import { configReady, etlOn, etlShown, feedShown, logsOn, logsShown, ticketsOn, ticketsShown, knowledgeOn, knowledgeShown, manageOn, manageShown, outlineOn, outlineShown } from "./ui/graph/state";
import * as etl from "./etl/state";
import * as logs from "./logs/state";
import { work } from "./work/store";
import { layerKey } from "./core/direct";
import { mikage, mikageSettings, servedByMikage } from "./core/mikage";
import { away, watchLink } from "./core/link";
import * as webLog from "./core/web-log";
import { watchEditing } from "./dash/together";
import { watchVersion } from "./dash/watch";
import { askMissed, reconnect } from "./ui/reconnect";
import * as feed from "./feed/state";
import * as feedMap from "./feed/feed-map";
import * as dash from "./dash/state";
import { parseHash } from "./dash/model";
import * as zone from "./core/zone";
import { App } from "./app/App";
import "./dash/aoi-setup";
import "./orbit/reach-setup";
import "./manage/count";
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

/** 画面のアドレス（ネットワーク図は # なし）。 */
const OWN_HASH: Record<View, string> = { graph: "", sql: "#sql", feed: "#feed", dashboard: "#dashboard", etl: "#etl", logs: "#logs", tickets: "#tickets", knowledge: "#knowledge", manage: "#data-manage", outline: "#outline" };
const KNOWN_HASH = /^#(sql|feed|dashboard|etl|logs|tickets|knowledge|data-manage|outline)/;
/** 画面を切り替える（ネットワーク図・SQL・地図（1 つの画面）・新着画像・ダッシュボード・空間 ETL・ログ分析・チケット・ナレッジ・データ管理・外形の入力）。 */
export function showView(view: View): void {
  if (view === "feed" && !servedByMikage()) return;
  if (view === "etl" && !etlOn.peek()) return;
  if (view === "logs" && !logsOn.peek()) return;
  if (view === "tickets" && !ticketsOn.peek()) return;
  if (view === "knowledge" && !knowledgeOn.peek()) return;
  if (view === "manage" && !manageOn.peek()) return;
  if (view === "outline" && !outlineOn.peek()) return;
  // 空間 ETL は MIKAGE が窓口を持つときだけ（mikage/config の etl）。はじめて出すときに作り、接続・フォルダを聞く。
  if (view === "etl") etlShown.value = true;
  // ログ分析はポータルの「開発者グループ」だけ（mikage/config の logs）。はじめて出すときに作り、今日のログを読む。
  if (view === "logs") logsShown.value = true;
  // チケットは設定ファイルに tickets があるとき（mikage/config の tickets）。はじめて出すときに作り、プロジェクトと一覧を読む。
  if (view === "tickets") ticketsShown.value = true;
  // ナレッジは設定ファイルに knowledge があるとき（mikage/config の knowledge）。はじめて出すときに作り、記事の一覧を読む。
  if (view === "knowledge") knowledgeShown.value = true;
  // データ管理は分類体系を編集できる管理者だけ（mikage/config の dataManage）。はじめて出すときに作り、分類と変更の記録を読む。
  if (view === "manage") manageShown.value = true;
  // 外形の入力は、MIKAGE から開き、観測記録を残せるとき（mikage/config の outline）。はじめて出すときに作り、幅のない記録の一覧を読む。
  if (view === "outline") outlineShown.value = true;
  // 新着画像は MIKAGE から開いたときだけ（MIKAGE が検索し、開く）。はじめて出すときに作る。
  if (view === "feed") feedShown.value = true;
  currentView.value = view;
  feed.active.value = view === "feed";
  // アドレスを今の画面に: ダッシュボード（#dashboard/<ID>）・チケット（#tickets/…）・ナレッジ（#knowledge/…）・データ管理（#data-manage/…）の続きは、それぞれの state が書く
  const own = view === "logs" ? logs.ownHash() : OWN_HASH[view];
  if (own ? !location.hash.startsWith(own) : KNOWN_HASH.test(location.hash)) history.replaceState(null, "", own || location.pathname + location.search);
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
// ---- アドレスの画面 ----------------------------------------------------------------------------------------
// #sql・#feed・#outline・#etl・#logs・#dashboard/<ID>・#tickets/…・#knowledge/…・#data-manage/…（共有のリンク http://127.0.0.1:<ポート>/dashboard/<ID> は MIKAGE が
// #dashboard/<ID> に送り直す）。アドレスはいつも今の画面のものなので、何度呼んでもよい。
/** アドレスの画面（ネットワーク図・知らないものは null）。 */
function viewOfHash(): View | null {
  const h = location.hash;
  if (h === "#sql") return "sql";
  if (h === "#feed") return "feed";
  if (h === "#etl") return "etl";
  if (h === "#outline") return "outline";
  if (h.startsWith("#logs")) return "logs";
  if (h.startsWith("#dashboard")) return "dashboard";
  if (h.startsWith("#knowledge")) return "knowledge";
  if (h.startsWith("#data-manage")) return "manage";
  return h.startsWith("#tickets") ? "tickets" : null;
}
/** アドレスの画面を出せない理由。 */
const NOT_HERE: Partial<Record<View, string>> = {
  feed: "MIKAGE から起動したときのみ",
  etl: "MIKAGE の設定ファイルに spatialEtl なし",
  logs: "ポータルの「開発者グループ」のみ",
  tickets: "MIKAGE の設定ファイルに tickets なし",
  knowledge: "MIKAGE の設定ファイルに knowledge なし",
  manage: "分類体系を編集できる管理者のみ（MIKAGE の設定ファイルの dataChanges も必要）",
  outline: "MIKAGE から起動し、設定ファイルに観測記録の保存先があるときのみ",
};
/** アドレスの画面を出す（changed: アドレスが変わった。ほかのときは、もう開いているダッシュボードを替えない）。 */
function showFromHash(changed = false): void {
  const view = viewOfHash();
  if (!view) return;
  showView(view);
  // 設定ファイルを読む前: 出せない画面とダッシュボードの中身は、読み終えたとき（mikage:config）にもう一度
  if (!configReady.peek()) return;
  if (currentView.peek() !== view) return status(`アドレスの画面「${VIEW_LABEL[view]}」は使用不可: ${NOT_HERE[view]}`, "warn");
  if (view === "dashboard") void openDashOfHash(changed);
  // 稼働状況（#logs/uptime。メールのリンク）は、開いたままのログ分析にも
  if (view === "logs" && changed && location.hash === "#logs/uptime") logs.show("uptime");
}
/** アドレスのダッシュボードを、その値で開く（もうそのとおりに出していれば、そのまま）。 */
async function openDashOfHash(changed: boolean): Promise<void> {
  const want = parseHash(location.hash);
  if (!want || (!changed && dash.item.peek()) || dash.isShown(want.id, want.values)) return;
  await dash.open(want.id, want.values);
  // 書きかけがあって開くのをやめた: アドレスを出しているものに戻す
  if (dash.item.peek()) dash.syncHash();
}
showFromHash();
window.addEventListener("hashchange", () => showFromHash(true));
// ダッシュボードの保存していない直しがあるまま、タブを閉じる・読み直す・前のページへ戻る: ブラウザが確かめる（「一覧」「やめる」と同じ）
window.addEventListener("beforeunload", (e) => { if (dash.dirty.peek()) e.preventDefault(); });
// MIKAGE の起動待ちが終わった: 待ちの間に開けなかったダッシュボードを開く
away.subscribe((waiting) => { if (!waiting && currentView.peek() === "dashboard") showFromHash(); });
window.addEventListener("mikage:config", () => {
  // 設定ファイルが変わった: ダッシュボードの一覧を読み直す（表の場所が変わりうる）
  dash.listing.value = null;
  showFromHash();
  if (currentView.peek() === "dashboard" && !dash.opening.peek()) dash.shown();
});
// 空間 ETL・ログ分析・チケット・ナレッジ・データ管理は、MIKAGE の答え（etl・logs・tickets・knowledge・dataManage・outline）で使えるとわかったらすぐ。基礎情報を読み終えるのは待たない
// （tsudo 2026-12-28「URL指定しても最初の画面に行く」: 待っている間は最初の画面のままで、QGIS の起動の途中に開くと切り替わらなかった）
for (const on of [etlOn, logsOn, ticketsOn, knowledgeOn, manageOn, outlineOn]) on.subscribe((yes) => { if (yes) showFromHash(); });
// MIKAGE から開いたとき（127.0.0.1）は、MIKAGE の設定ファイルですぐ開く。
// そのあとは MIKAGE とのつながりを見て、QGIS を起動し直したら自動でつなぎ直す（core/link.ts）。
async function startWithMikage(): Promise<void> {
  if (!servedByMikage()) return;
  const m = await mikageSettings();
  if (m) void openFromMikage(m);
  const link = watchLink({ settled: () => Boolean(S.cfg), back: reconnect, again: askMissed, version: __MIKAGE_ANALYSIS_VERSION__ });
  // 部品が読めなかった: MIKAGE の様子（閉じた・更新した）をすぐ見て、頭に出す
  onPartGone.tell = () => void link.look();
}
void startWithMikage();
watchEditing();
watchVersion();
// まだ読んでいない画面の部品を、落ち着いてから先に読んでおく（QGIS を閉じている間も開けるように）
window.addEventListener("load", () => setTimeout(() => void prefetchParts(), 5000));
