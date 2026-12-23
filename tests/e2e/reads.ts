import type { APIResponse, Request, Route } from "playwright";

/** 止めた MIKAGE への頼みを、ページの頼みのまま送る（route.fetch はブラウザの外から送るので、ブラウザの付ける Sec-Fetch-Site がなく断られる）。 */
export const fetchAsPage = (route: Route): Promise<APIResponse> =>
  route.fetch({ headers: { ...route.request().headers(), "sec-fetch-site": "same-origin" } });

/** ArcGIS への要求のうち、読み取り（レイヤーの情報・query、Web マップのアイテム）でないもの、URL にトークンを入れたものの説明（なければ ""）。
 * ページは MIKAGE からトークンをもらって ArcGIS へ直接読む（2026-12-19）。直接でも MIKAGE 経由（`mikage/esri`）でも読み取りだけ。 */
export function notARead(r: Request): string {
  const url = r.url();
  const body = r.postData() ?? "";
  if (/\/(FeatureServer|MapServer)\//.test(url)) {
    const path = url.split("?")[0];
    if (!/\/(FeatureServer|MapServer)\/\d+(\/query)?$/.test(path)) return url;
    if (/[?&]token=/.test(url)) return `URL にトークン: ${url}`;
    if (r.method() !== "POST" && r.method() !== "GET") return `${r.method()} ${url}`;
  }
  // Web マップ（設定ファイルのポータルのアイテムの情報と JSON。2026-12-20 重ねるレイヤー）: それ以外のポータルのページは読まない
  if (/\/sharing\/rest\//.test(url)) {
    const path = url.split("?")[0];
    if (!/\/sharing\/rest\/content\/items\/[0-9a-f]{32}(\/data)?$/i.test(path)) return url;
    if (/[?&]token=/.test(url)) return `URL にトークン: ${url}`;
  }
  // 読むだけの例外: Web ツール「日次の計算」（MIKAGE の dailyService）への材料のアップロード・計算・結果・アップロードの削除だけ
  if (/\/GPServer(\/|$)/i.test(url)) {
    const path = url.split("?")[0];
    if (!/\/GPServer\/(uploads\/upload|uploads\/[^/]+\/delete|DailyPlan\/submitJob|DailyPlan\/jobs\/[^/]+(\/results\/result|\/cancel)?)$/.test(path)) return url;
    if (/[?&]token=/.test(url)) return `URL にトークン: ${url}`;
  }
  if (url.endsWith("mikage/esri") && !/"url":"[^"]*\/(query|FeatureServer\/\d+|MapServer\/\d+|items\/[0-9a-f]{32}(\/data)?)"/.test(body)) return body;
  return "";
}
