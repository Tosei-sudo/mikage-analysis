// ダッシュボードの雲量の予報で共通のもの: 設定ファイルの予報・読んだ格子を覚える所と、SQL の関数 CLOUD_COVER の予報の読み方
// （main.ts が 1 度読む）。設定ファイルを開き直したら忘れる。読めたら、読む前に計算したパネルを出し直す。
import { effect } from "@preact/signals-react";
import { status } from "../core/esri";
import { mikage } from "../core/mikage";
import { shown } from "../core/web-log";
import { setSkySteps } from "../icons/sky";
import { forgetClouds, onCloudsRead, setCloudOpener } from "../orbit/cloud-point";
import { askGfs } from "../orbit/gfs";
import { configRaw } from "../orbit/load";
import { type CloudForecastConfig, DEFAULT_CLOUD_FORECAST, cloudForecastOf } from "../orbit/weather";
import { gridForecast, placeForecast } from "./cloud-points";
import { FrameStore, fileSource, gfsSource } from "./cloud-source";
import { wayOf } from "./cloud-views";
import * as st from "./state";
import { viewBlob, viewCall } from "./views";

/** CLOUD_COVER で使える、今日より前の日数。 */
const PAST = 7;

/** 読んだ格子（1 時刻 約 1 MB）を覚えておく所。雲量マップと CLOUD_COVER で共通。 */
export const cloudFrames = new FrameStore(256 * 1024 * 1024);

/** 設定ファイルの雲量の予報（使わないなら null。書いていなければ MIKAGE と同じ既定）。 */
export function cloudConfig(): CloudForecastConfig | null {
  const raw = configRaw();
  if (!raw) return null;
  return "cloudForecast" in raw ? cloudForecastOf(raw.cloudForecast) : DEFAULT_CLOUD_FORECAST;
}

export async function askJson(url: string): Promise<unknown> {
  const r = await fetch(url, { credentials: "omit" });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

/** ページの始めに 1 度。 */
export function setupClouds(): void {
  setCloudOpener(async () => {
    const config = cloudConfig();
    if (!config) throw new Error("雲量予報は使用しない（組織の設定）");
    const way = wayOf(config);
    if (way === "points") return placeForecast(config, askJson, Date.now(), PAST);
    if (way === "gfs") return gridForecast(await gfsSource(askGfs, Date.now(), PAST), cloudFrames);
    if (!(mikage.on && mikage.views)) throw new Error("予報ファイルは MIKAGE から開いたときのみ使用可能");
    return gridForecast(await fileSource(() => viewCall("cloud_map", "info"), async (q) => new Uint8Array(await (await viewBlob("cloud_map", "frame", q)).arrayBuffer())), cloudFrames);
  });
  window.addEventListener("mikage:config", forgetClouds);
  let said = "";
  onCloudsRead((problem) => {
    if (problem && problem !== said) {
      status(`雲量の予報の取得に失敗: ${problem}`, "warn");
      shown(`雲量の予報の取得に失敗: ${problem}`);
    }
    said = problem;
    st.cloudsRead();
  });
  // CLOUD_ICON の段は、開いているダッシュボードのもの
  effect(() => setSkySteps(st.skySteps.value));
}
