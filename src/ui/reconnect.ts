// 起動し直した MIKAGE につなぎ直す（core/link.ts が気付いたとき）。ページは読み直さない: 開いているダッシュボードの編集・選択、
// SQL の画面の問いと結果はそのまま。
//
// - 設定ファイルが同じなら、MIKAGE の機能の有無だけを受け取り直す。変わっていたら開き直す（ネットワーク図は空に戻る）。
// - 起動し直した MIKAGE は、Web マップのレイヤーと背景地図のスタイルの読み先を、このページが 1 度読むまで通さない: 先に読み直す。
// - 届かなかったもの（ダッシュボードの一覧・入力と表示の部品の様子・新着画像・空間 ETL の接続・ログ分析・背景地図）を聞き直し、
//   開いているダッシュボードのデータを読み直す。
import { S } from "../core/data";
import { status } from "../core/esri";
import { forgetRoutes } from "../core/direct";
import { away } from "../core/link";
import { cutOff } from "../core/web-log";
import { MIKAGE_GONE, mikage, mikageSettings, type MikageSettings } from "../core/mikage";
import { retryBases } from "../map/basemap";
import { teachBases } from "../map/base-way";
import * as dash from "../dash/state";
import { inputState, inputStateError, loadInputState, written } from "../dash/input-api";
import { loadViewState, viewState, viewStateError } from "../dash/views";
import { rereadWebMaps } from "../dash/webmaps";
import * as etl from "../etl/state";
import * as feed from "../feed/state";
import * as logs from "../logs/state";
import * as G from "./graph/state";
import { openFromMikage, sameSettings, takeMikage } from "./ui";
import type { ExtraSource } from "../sql/extra";

/** 届かなかったために読めなかったレイヤーを、もう一度読めるように。 */
function forgiveLayers(): void {
  const cfg = S.cfg;
  for (const src of ([...(cfg?.srcs.values() ?? [])].flat() as { error?: string | null }[]).concat((cfg?.extra ?? []) as (ExtraSource & { error?: string })[])) if (src.error === MIKAGE_GONE) src.error = "";
}

/** 設定ファイルを開き直す（表の一覧ができるまで待つ。中身の読み込みは待たない）。 */
async function reopen(m: MikageSettings): Promise<void> {
  await new Promise<void>((done) => {
    window.addEventListener("mikage:config", () => done(), { once: true });
    void openFromMikage(m).finally(done);
  });
}

function askAgain(same: boolean): void {
  if (same && (dash.listing.peek() || dash.listError.peek())) dash.refreshList();
  if (mikage.inputs && (inputState.peek() || inputStateError.peek())) void loadInputState(true);
  // 入力の部品の一覧と、AOI の個人の関心地域（dash/aoi-setup.ts）を読み直させる
  written.value = { at: Date.now(), urls: [] };
  if (mikage.views && (viewState.peek() || viewStateError.peek())) void loadViewState(true);
  if (dash.item.peek()) dash.runAll();
  if (G.feedShown.peek()) {
    if (!feed.state.peek() || feed.problem.peek()) void feed.start();
    else if (feed.shown.peek()) void feed.search(false);
  }
  if (G.etlShown.peek()) void etl.loadPlaces();
  if (G.logsShown.peek() && (!logs.start.peek() || logs.problems.peek().length || logs.usesProblems.peek().length)) void logs.open();
  retryBases();
}

/**
 * QGIS は動いたままで、届かなかった頼みがあった（通信の途切れ。address は届かなかった窓口）: 届かなかったものだけを聞き直す。
 * 表示の部品・まだ読んでいない画面の部品・送っていない記録は、returned を見て自分で聞き直す。
 */
export function askMissed(address: string): void {
  cutOff(address);
  forgiveLayers();
  if (dash.listError.peek()) dash.refreshList();
  if (mikage.inputs && inputStateError.peek()) void loadInputState(true);
  if (mikage.views && viewStateError.peek()) void loadViewState(true);
  // 入力の部品の一覧と、AOI の個人の関心地域
  written.value = { at: Date.now(), urls: [] };
  dash.runMissed();
  if (G.feedShown.peek() && feed.problem.peek()) void feed.start();
  if (G.etlShown.peek() && etl.placesError.peek()) void etl.loadPlaces();
  if (G.logsShown.peek() && logs.startError.peek()) void logs.open();
  retryBases();
}

/** つなぎ直す。MIKAGE がまだ設定ファイルを読んでいなければ false（待って、もう一度）。 */
export async function reconnect(): Promise<boolean> {
  const m = await mikageSettings();
  if (!m) return false;
  if (!m.config) {
    if (S.cfg) return false;
    await openFromMikage(m);
    return true;
  }
  const first = !S.cfg;
  const waited = away.peek();
  const same = sameSettings(m);
  forgetRoutes();
  if (same) {
    takeMikage(m);
    forgiveLayers();
  } else {
    await reopen(m);
  }
  if (first) return true;
  await Promise.all([rereadWebMaps(), teachBases()]);
  askAgain(same);
  if (!same) status("MIKAGE に再接続（設定ファイルの変更を反映）", "ok");
  else if (waited) status("MIKAGE に再接続", "ok");
  return true;
}
