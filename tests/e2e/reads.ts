import type { Request } from "playwright";

/** ArcGIS への要求のうち、読み取り（レイヤーの情報・query）でないもの、URL にトークンを入れたものの説明（なければ ""）。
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
  if (url.endsWith("mikage/esri") && !/"url":"[^"]*\/(query|FeatureServer\/\d+|MapServer\/\d+)"/.test(body)) return body;
  return "";
}
