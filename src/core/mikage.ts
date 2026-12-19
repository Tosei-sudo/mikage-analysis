// MIKAGE から開いたとき（MIKAGE の「解析・処理 ▸ 統合データ分析（ブラウザ）」。MIKAGE の中の小さな Web サーバー、127.0.0.1）:
// 設定ファイルは MIKAGE が使っているもの。サーバーへの読み込みは、MIKAGE にもらったトークンでこのページから直接（core/direct.ts）。
// 直接読めないレイヤーは MIKAGE を通す（MIKAGE のサインイン・プロキシ・時間帯の設定のまま）。
// MIKAGE の側（QGIS_SKYWATCH の mikage/core/analysis_server.py）は、設定ファイルの表のレイヤーの情報と query しか通さず、
// トークンもそのレイヤーにしか渡さない。

export const mikage = {
  /** MIKAGE から開いている。 */
  on: false,
  /** MIKAGE の設定ファイルの名前。 */
  name: "",
  /** QGIS の地図へ送れる（MIKAGE のプラグインから開いた。MIKAGE なしで立てたサーバーは不可）。 */
  map: false,
  /** ダッシュボードの「言葉で作る」が使えるか（MIKAGE の生成 AI「ミカゲと話す」の設定あり）。 */
  words: false,
  /** サーバーをこのページから直接読むか（設定ファイルの analysisDirect。core/direct.ts）。 */
  direct: false,
  /** ダッシュボードの入力の部品が使えるか（MIKAGE の入力の窓口 mikage/input。dash/input-api.ts）。 */
  inputs: false,
};

/** ダッシュボードの「MIKAGE の地図で見る」を出すか。 */
export const canShowOnMap = (): boolean => mikage.on && mikage.map;

/** MIKAGE が出したページか（http の 127.0.0.1。ファイルとして開いたときは違う）。 */
export function servedByMikage(loc: { protocol: string; hostname: string } = location): boolean {
  return loc.protocol === "http:" && loc.hostname === "127.0.0.1";
}

export interface MikageSettings {
  name: string;
  config: unknown;
  problem: string;
  /** MIKAGE の個人設定「時刻の表示」（"jst"・"utc"。古い MIKAGE にはない: 日本時間）。ページを開いたときのものを使う。 */
  timeZone?: string;
  /** QGIS の地図へ送れる（MIKAGE のプラグイン。古い MIKAGE・MIKAGE なしのサーバーにはない）。 */
  qgisMap?: boolean;
  /** 「言葉で作る」が使えるか（古い MIKAGE にはない: 使えない）。 */
  words?: boolean;
  /** サーバーをこのページから直接読むか（古い MIKAGE にはない: MIKAGE 経由）。 */
  direct?: boolean;
  /** 入力の窓口があるか（古い MIKAGE にはない: 入力の部品は使えない）。 */
  inputs?: boolean;
}

/** MIKAGE の設定ファイル（MIKAGE から開いていなければ null）。 */
export async function mikageSettings(): Promise<MikageSettings | null> {
  if (!servedByMikage()) return null;
  try {
    const res = await fetch("mikage/config", { cache: "no-store" });
    if (!res.ok) return null;
    const v = await res.json();
    return v && typeof v === "object" && "config" in v ? (v as MikageSettings) : null;
  } catch {
    return null;
  }
}

/** MIKAGE に届かないとき（QGIS を閉じた・MIKAGE を読み込み直した）。 */
export const MIKAGE_GONE = "MIKAGE に接続不可（QGIS の終了か、MIKAGE の再読み込み）。MIKAGE のメニュー「解析・処理 ▸ 統合データ分析（ブラウザ）」から再度開く";

/** MIKAGE を通した読み込み（ArcGIS の JSON。断られたときも {error: {code, message}}）。届かなければ null。 */
export async function viaMikage(url: string, params: Record<string, string>): Promise<{ status: number; text: string } | null> {
  try {
    const res = await fetch("mikage/esri", {
      method: "POST",
      body: JSON.stringify({ url, params }),
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
    });
    // 合言葉が違う（MIKAGE が新しく立てたサーバー）: 届かないのと同じ。
    if (res.status === 404) return null;
    return { status: res.status, text: await res.text() };
  } catch {
    return null;
  }
}
