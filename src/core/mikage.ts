// MIKAGE から開いたとき（MIKAGE の「解析・処理 ▸ 統合データ分析（ブラウザ）」。MIKAGE の中の小さな Web サーバー、127.0.0.1）:
// 設定ファイルは MIKAGE が使っているもの。サーバーへの読み込みは、MIKAGE にもらったトークンでこのページから直接（core/direct.ts）。
// 直接読めないレイヤーは MIKAGE を通す（MIKAGE のサインイン・プロキシ・時間帯の設定のまま）。
// MIKAGE の側（QGIS_SKYWATCH の mikage/core/analysis_server.py）は、設定ファイルの表のレイヤーの情報と query しか通さず、
// トークンもそのレイヤーにしか渡さない。
// アドレスはいつも同じ（http://127.0.0.1:<analysisPort>/）。QGIS を閉じて起動し直したら、開いたままのページは自動でつなぎ直す
// （core/link.ts・ui/reconnect.ts）。

export const mikage = {
  /** MIKAGE から開いている。 */
  on: false,
  /** MIKAGE の設定ファイルの名前。 */
  name: "",
  /** QGIS の地図へ送れる（MIKAGE のプラグインから開いた。MIKAGE なしで立てたサーバーは不可）。 */
  map: false,
  /** ダッシュボードの「言葉で作る」が使えるか（MIKAGE の生成 AI「ミカゲと話す」の設定あり）。 */
  words: false,
  /** ダッシュボードの「どう見せたい？」が使えるか（MIKAGE の生成 AI「部品の提案」の設定あり。dash/propose.ts）。 */
  propose: false,
  /** 新規チケットの「文章から仮入力」で、生成 AI に種類と題名を頼めるか（MIKAGE の生成 AI「チケットの下書き」の設定あり。tickets/from-text/）。 */
  ticketDraft: false,
  /** サーバーをこのページから直接読むか（設定ファイルの analysisDirect。core/direct.ts）。 */
  direct: false,
  /** ダッシュボードの入力の部品が使えるか（MIKAGE の入力の窓口 mikage/input。dash/input-api.ts）。 */
  inputs: false,
  /** ダッシュボードの表示の部品が MIKAGE に聞けるか（MIKAGE の表示の窓口 mikage/view。dash/views.ts）。 */
  views: false,
  /** 空間 ETL が使えるか（MIKAGE の空間 ETL の窓口 mikage/etl。etl/api.ts）。 */
  etl: false,
  /** ログ分析が使えるか（ポータルの「開発者グループ」の人が開いた。MIKAGE の窓口 mikage/view/logs。logs/api.ts）。 */
  logs: false,
  /** チケットが使えるか（設定ファイルに tickets がある。MIKAGE の窓口 mikage/input/tickets。tickets/api.ts）。 */
  tickets: false,
  /** ナレッジが使えるか（設定ファイルに knowledge がある。MIKAGE の窓口 mikage/input/knowledge。knowledge/api.ts）。 */
  knowledge: false,
  /** データ管理が使えるか（設定ファイルに dataChanges があり、開いた人が分類体系を編集できる管理者。MIKAGE の窓口 mikage/input/data_manage。manage/api.ts）。 */
  dataManage: false,
  /** 外形の入力が使えるか（設定ファイルに観測記録の保存先がある。MIKAGE の窓口 mikage/input/outline。outline/api.ts）。 */
  outline: false,
  /** クエリの履歴をこの PC に残すか（MIKAGE の窓口 mikage/history。ui/sql/history.ts）。 */
  history: false,
  /** つないでいる MIKAGE の起動の印（QGIS を起動し直すと変わる。core/link.ts）。"" はまだつないでいない。 */
  server: "",
  /** ページを開いたときの起動の印（ブラウザが 1 時間覚える新着画像のサムネイルの住所に。feed/api.ts）。 */
  run: "",
};

/** MIKAGE の設定（mikage/config）の値を受け取る。 */
export function takeSettings(m: MikageSettings): void {
  mikage.on = true;
  mikage.name = m.name;
  mikage.map = m.qgisMap === true;
  mikage.words = m.words === true;
  mikage.propose = m.propose === true;
  mikage.ticketDraft = m.ticketDraft === true;
  mikage.direct = m.direct === true;
  mikage.inputs = m.inputs === true;
  mikage.views = m.views === true;
  mikage.etl = m.etl === true;
  mikage.logs = m.logs === true;
  mikage.tickets = m.tickets === true;
  mikage.knowledge = m.knowledge === true;
  mikage.dataManage = m.dataManage === true;
  mikage.outline = m.outline === true;
  mikage.history = m.history === true;
  mikage.server = m.server ?? "";
  mikage.run ||= mikage.server;
}

/** ダッシュボードの「MIKAGE の地図で見る」を出すか。 */
export const canShowOnMap = (): boolean => mikage.on && mikage.map;

/** MIKAGE が出したページか（http の 127.0.0.1。開発用のサーバーとテストの localhost は違う）。 */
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
  /** 「どう見せたい？」が使えるか（古い MIKAGE にはない: 使えない）。 */
  propose?: boolean;
  /** 「文章から仮入力」で生成 AI に頼めるか（古い MIKAGE にはない: 言葉の手がかりだけ）。 */
  ticketDraft?: boolean;
  /** サーバーをこのページから直接読むか（古い MIKAGE にはない: MIKAGE 経由）。 */
  direct?: boolean;
  /** 入力の窓口があるか（古い MIKAGE にはない: 入力の部品は使えない）。 */
  inputs?: boolean;
  /** 表示の窓口があるか（古い MIKAGE にはない: MIKAGE に聞く表示の部品は使えない）。 */
  views?: boolean;
  /** 空間 ETL の窓口があり、設定ファイルに spatialEtl があるか（古い MIKAGE にはない: メニューに出さない）。 */
  etl?: boolean;
  /** ログ分析の窓口があり、開いた人がポータルの「開発者グループ」か（古い MIKAGE にはない: メニューに出さない）。 */
  logs?: boolean;
  /** チケットの窓口があり、設定ファイルに tickets があるか（古い MIKAGE にはない: メニューに出さない）。 */
  tickets?: boolean;
  /** ナレッジの窓口があり、設定ファイルに knowledge があるか（古い MIKAGE にはない: メニューに出さない）。 */
  knowledge?: boolean;
  /** データ管理の窓口があり、設定ファイルに dataChanges があり、開いた人が分類体系を編集できる管理者か（古い MIKAGE にはない: メニューに出さない）。 */
  dataManage?: boolean;
  /** 外形の入力の窓口があり、記録を残せるか（古い MIKAGE にはない: メニューに出さない）。 */
  outline?: boolean;
  /** クエリの履歴の窓口があるか（古い MIKAGE にはない: ページを閉じるまでの履歴）。 */
  history?: boolean;
  /** MIKAGE の起動の印（起動し直すと変わる）。 */
  server?: string;
}

/** 窓口に届かなかったことを、つながりの見張り（core/link.ts の watchLink が入れる）に知らせる。 */
export const reach = {
  /** 起動待ちとわかっているか（聞き直しても届かない）。 */
  away: (): boolean => false,
  missed: (_address: string): void => {},
};

/** 届かなかった読み込みを、もう 1 度だけ聞くまで。 */
export const AGAIN_MS = 500;
/** POST でも読むだけの窓口（2 度聞いてもよい）。ほかの POST は書くものがあるので、聞き直さない。 */
const READS = /^mikage\/(view\/|esri$|token$|feed\/(plan|marks|details)$)/;

/**
 * MIKAGE の窓口への fetch（どの窓口もこれで）。届かなければ、読むだけの頼みは少し待って 1 度だけ聞き直す。
 * QGIS が動いていても、PC のネットワークが切り替わると（VPN・Wi-Fi）、Chrome・Edge は順番を待っている要求を 127.0.0.1 あての
 * ものまで取り消す（net::ERR_NETWORK_CHANGED）。聞き直しても届かなければ core/link.ts に知らせ、つながったときに聞き直させる。
 */
export async function mikageFetch(address: string, init: RequestInit = {}): Promise<Response> {
  let again = ((init.method ?? "GET") === "GET" || READS.test(address)) && !reach.away();
  for (;;) {
    try {
      return await fetch(address, init);
    } catch (e) {
      if (init.signal?.aborted) throw e;
      if (!again) {
        reach.missed(address);
        throw e;
      }
    }
    again = false;
    await new Promise((r) => setTimeout(r, AGAIN_MS));
  }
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
export const MIKAGE_GONE = "MIKAGE に接続不可（QGIS の終了か、MIKAGE の再読み込み）。QGIS で MIKAGE を起動すると自動で再接続";

/** 窓口からの 404 の理由。「ない」は、MIKAGE は動いているがその窓口を知らないとき（ページのほうが新しい）。理由がなければ MIKAGE ではない相手。 */
export const notThere = (message = ""): string =>
  message === "ない" ? "この MIKAGE にない機能（MIKAGE の更新が必要。更新済みの場合は QGIS を再起動）" : message || MIKAGE_GONE;

/** MIKAGE が設定ファイルを読んでいる間の答えか（部品の様子の problem。読み終えるまで READING_MS ごとに聞き直す）。 */
export const stillReading = (problem: string): boolean => problem.includes("設定ファイルを読み込み中");
export const READING_MS = 3_000;

/** MIKAGE が断った理由（新しい 50 個）。残すべきものは MIKAGE が監査ログに残しているので、画面に出ても重ねて送らない（core/web-log.ts）。 */
export const refusals = {
  list: [] as string[],
  add(message: string): void {
    if (message.length < 4 || message === MIKAGE_GONE) return;
    refusals.list = [...refusals.list.filter((m) => m !== message), message].slice(-50);
  },
  some: (f: (message: string) => boolean): boolean => refusals.list.some(f),
};

/**
 * MIKAGE の窓口（mikage/input/…・mikage/view/…）への頼み（body なしは GET、ありは JSON の POST）。答えはそのまま。
 * 届かなければ fail(MIKAGE_GONE)、断られたら fail(MIKAGE の理由のまま)。keepalive: ページを閉じても送り終える。
 */
export async function windowFetch(address: string, body: unknown, fail: (message: string) => Error, keepalive = false): Promise<Response> {
  let res: Response;
  try {
    res = await mikageFetch(address, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store", keepalive });
  } catch {
    throw fail(MIKAGE_GONE);
  }
  if (res.ok) return res;
  let message = "";
  try {
    message = (JSON.parse(await res.text()) as { error?: { message?: string } } | null)?.error?.message ?? "";
  } catch { /* JSON でない答え */ }
  refusals.add(message);
  if (res.status === 404) throw fail(notThere(message));
  throw fail(message || `MIKAGE から応答なし（${res.status}）`);
}

/** MIKAGE の窓口の JSON の答え（JSON でなければ null）。 */
export async function windowJson<T>(address: string, body: unknown, fail: (message: string) => Error): Promise<T> {
  const text = await (await windowFetch(address, body, fail)).text();
  try {
    return JSON.parse(text) as T;
  } catch {
    return null as T;
  }
}

/** MIKAGE を通した読み込み（ArcGIS の JSON。断られたときも {error: {code, message}}）。届かなければ null。 */
export async function viaMikage(url: string, params: Record<string, string>): Promise<{ status: number; text: string } | null> {
  try {
    const res = await mikageFetch("mikage/esri", {
      method: "POST",
      body: JSON.stringify({ url, params }),
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
    });
    // 窓口のない相手（MIKAGE ではない）: 届かないのと同じ。
    if (res.status === 404) return null;
    return { status: res.status, text: await res.text() };
  } catch {
    return null;
  }
}
