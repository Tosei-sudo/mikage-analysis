// ArcGIS へ直接（2026-12-19 tsudo「今ダッシュボードの通信、ミカゲ経由じゃん、あれ画像カタログの検索とか回るとミカゲ側が
// ちと重くなる」「最初のトークン取るとこ以外、直接通信できないかな」「ArcGIS側は管理者なのでクロスオリジンも設定できる」）:
// MIKAGE から開いたとき、表の読み込み（レイヤーの情報と query）は、このページから ArcGIS へ直接送る。MIKAGE に聞くのは
// レイヤーごとの通り道とトークンだけ（mikage/token。MIKAGE の core/analysis_direct.py）。
//
// - 統合 Windows 認証のポータル: MIKAGE がこのページ用のトークンを発行（ページのオリジンに結び付け、1 時間）。期限の 4 分前と、
//   サーバーが 498・499 で断ったときに聞き直す。トークンはフォームの中に入れ（URL には入れない）、このページのメモリにだけ置く。
// - サインインなしのサーバー: トークンなしで直接。
// - 日時の時間帯の直しのある表（設定ファイルの timeZone・timeZones。2026-12-22 tsudo「タイムゾーン変換があるやつ、今ミカゲ経由
//   だけどこれ直接できない？」）: MIKAGE が答えた時間帯で、このページが MIKAGE と同じ直しをして直接（core/time-zone.ts）。
//   サービスの時間帯を知るため、レイヤーの情報をページを開いている間に 1 度だけ読む。
// - MIKAGE が「MIKAGE 経由」と答えたレイヤー（SAML・個人の認証設定・オフライン作業中・analysisDirect が false）: これまで
//   どおり MIKAGE を通す（mikage/esri）。
// - 直接つながらないサーバー（CORS の許可なし・ネットワーク）: 10 分は MIKAGE を通し、そのあと直接を試し直す。
//
// どの道で読んだかは、☰ メニューの下（signState）と「このツールについて」に出す。

import { signal } from "@preact/signals-react";
import { mikage, mikageFetch, viaMikage } from "./mikage";
import { type LayerTimes, type ZoneNames, fromService, layerTimes, toService, zonedQuery } from "./time-zone";

/**
 * MIKAGE の答え: 直接読むか（token が空ならトークンなし。expires は期限のミリ秒、0 は不明。zone は日時の時間帯の直しのある表の
 * 時間帯、なければ null）、MIKAGE 経由とその理由。
 */
export interface Route {
  direct: boolean;
  token: string;
  expires: number;
  why: string;
  zone?: ZoneNames | null;
  /** 聞いた時刻（直接でない道は RETRY_MS ごとに聞き直す: QGIS の起動の途中に聞いた答えを使い続けない）。 */
  at?: number;
}

/** トークンを聞き直す、期限までの残り（MIKAGE は残り 5 分を切ったものを作り直す）。 */
export const RENEW_MS = 4 * 60_000;
/** 直接つながらなかったサーバーを MIKAGE 経由にしておく時間。 */
export const RETRY_MS = 10 * 60_000;
/** 直接つながらないときの理由。 */
export const CANNOT_REACH = "直接の接続不可（サーバーの CORS の許可か、ネットワーク）";
/** 日時の時間帯の直しに要るものがそろわないときの理由（MIKAGE が直す）。 */
export const NO_TIMES = "日時の時間帯の補正に必要なレイヤーの情報か時間帯の名前が読み込み不可（MIKAGE が補正）";

/** 読み込みの答え（ArcGIS の JSON の文字）。 */
export interface Answer {
  status: number;
  text: string;
}

/** レイヤーの目印（query・URL の後ろの問い・末尾の / を除き、小文字）。 */
export function layerKey(url: string): string {
  return url.split(/[?#]/)[0].replace(/\/+$/, "").replace(/\/query$/i, "").toLowerCase();
}

/** サーバー（オリジン）。 */
export function serverOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

const kept = new Map<string, Route>();
/** 日時の時間帯の直しのある表の、直し方（レイヤーごと。ページを開いている間）。 */
const timesKept = new Map<string, LayerTimes>();
const asking = new Map<string, Promise<Route | null>>();
/** 直接つながらなかったサーバー → いつまで MIKAGE を通すか・理由。 */
const blocked = new Map<string, { until: number; why: string }>();
/** Referer を付けるとトークンが通らなかったサーバー（付けずに送る）。 */
const noReferer = new Set<string>();
/** レイヤーごとに最後に読んだ道（表示用。blocked: つながらなかったサーバーなので MIKAGE 経由）。 */
const ways = new Map<string, { server: string; direct: boolean; why: string; blocked: boolean }>();

/** 道の表示: ☰ メニューの下の 1 行と、サーバーごとの行（変わるたびに更新）。 */
export const wayText = signal("");
export const wayLines = signal<string[]>([]);

function shown(): void {
  if (!mikage.on) return;
  if (!mikage.direct) {
    wayText.value = "通信: MIKAGE 経由";
    wayLines.value = ["すべて MIKAGE 経由（設定ファイルの analysisDirect が false か、MIKAGE が直接の取得に未対応）"];
    return;
  }
  const byServer = new Map<string, { direct: number; why: Set<string> }>();
  for (const w of ways.values()) {
    const s = byServer.get(w.server) ?? { direct: 0, why: new Set<string>() };
    if (w.direct) s.direct++;
    else s.why.add(w.why);
    byServer.set(w.server, s);
  }
  const all = [...byServer.values()];
  const direct = all.filter((s) => s.direct > 0).length;
  const via = all.filter((s) => s.why.size > 0).length;
  wayText.value = !all.length ? "通信: ArcGIS へ直接" : !via ? "通信: ArcGIS へ直接" : !direct ? "通信: MIKAGE 経由" : "通信: 直接・一部 MIKAGE 経由";
  wayLines.value = [...byServer.entries()].map(([server, s]) => {
    const host = server.replace(/^https?:\/\//, "");
    if (!s.why.size) return `${host}: 直接`;
    return `${host}: ${s.direct ? "直接・一部 " : ""}MIKAGE 経由（${[...s.why].join("。")}）`;
  });
}

function wentBy(url: string, direct: boolean, why = "", byBlock = false): void {
  noteWay(layerKey(url), serverOf(url), direct, why, byBlock);
}

/** 読んだ道を表示に足す（key: レイヤー・背景地図の目印、server: そのオリジン）。 */
export function noteWay(key: string, server: string, direct: boolean, why = "", byBlock = false): void {
  const old = ways.get(key);
  if (old && old.direct === direct && old.why === why) return;
  ways.set(key, { server, direct, why, blocked: byBlock });
  // また直接つながった: そのサーバーの、つながらなかったための MIKAGE 経由の印は消す
  if (direct) for (const [k, w] of ways) if (w.server === server && w.blocked) ways.delete(k);
  shown();
}

/** MIKAGE に聞く（届かなければ null）。base: 背景地図の URL（設定ファイルの baseMaps）。 */
async function ask(url: string, renew: boolean, base: boolean): Promise<Route | null> {
  let res: Response;
  try {
    res = await mikageFetch("mikage/token", {
      method: "POST",
      // zones: このページは日時の時間帯の直しができる（できないページには、MIKAGE はこれまでどおり「MIKAGE 経由」と答える）
      body: JSON.stringify(base ? { url, renew, base } : { url, renew, zones: true }),
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
    });
  } catch {
    return null;
  }
  // 窓口のない相手（MIKAGE ではない）: 届かないのと同じ。
  if (res.status === 404) return null;
  let v: { direct?: unknown; token?: unknown; expires?: unknown; why?: unknown; zone?: { data?: unknown; service?: unknown }; error?: { message?: unknown } } = {};
  try {
    v = await res.json();
  } catch { /* 下で MIKAGE 経由に */ }
  if (!res.ok) return { direct: false, token: "", expires: 0, why: String(v.error?.message || `HTTP ${res.status}`) };
  const z = v.zone;
  return {
    direct: v.direct === true,
    token: typeof v.token === "string" ? v.token : "",
    expires: typeof v.expires === "number" && Number.isFinite(v.expires) ? v.expires : 0,
    why: typeof v.why === "string" ? v.why : "",
    zone: z && typeof z.data === "string" && z.data ? { data: z.data, service: typeof z.service === "string" ? z.service : "" } : null,
  };
}

/** レイヤーの道（覚えたもの。トークンが期限に近い・renew のときは聞き直す）。MIKAGE に届かなければ null。base: 背景地図の URL。 */
export async function routeFor(url: string, renew = false, now: () => number = Date.now, base = false): Promise<Route | null> {
  const key = (base ? "base:" : "") + layerKey(url);
  const k = kept.get(key);
  if (k && !renew && !(k.direct ? k.token && k.expires && k.expires - now() < RENEW_MS : now() - (k.at ?? 0) > RETRY_MS)) return k;
  const pending = asking.get(key);
  if (pending) return pending;
  const p = ask(url, renew, base)
    .then((r) => {
      if (r) kept.set(key, { ...r, at: now() });
      return r;
    })
    .finally(() => asking.delete(key));
  asking.set(key, p);
  return p;
}

/** 断られたか: 498・499（トークン）、または JSON でない 401・403（サーバーの前でサインインを求められた）。0 は断られていない。 */
export function refusal(a: Answer): number {
  if (a.text.length < 4096) {
    try {
      const code = Number((JSON.parse(a.text) as { error?: { code?: unknown } })?.error?.code);
      if (code === 498 || code === 499) return code;
      return 0;
    } catch { /* JSON でない */ }
  }
  return a.status === 401 || a.status === 403 ? a.status : 0;
}

async function sendDirect(url: string, form: Record<string, string>, route: Route, server: string): Promise<Answer> {
  const body = new URLSearchParams(form);
  body.set("f", "json");
  body.delete("token");
  if (route.token) body.set("token", route.token);
  const res = await fetch(url, {
    method: "POST",
    body,
    mode: "cors",
    credentials: "omit",
    cache: "no-store",
    // トークンはページのオリジンに結び付いている。オリジンだけを送る（ページの住所の # の中は送らない）
    referrerPolicy: route.token && !noReferer.has(server) ? "origin" : "no-referrer",
  });
  return { status: res.status, text: await res.text() };
}

function block(server: string, why: string, now: () => number): void {
  blocked.set(server, { until: now() + RETRY_MS, why });
}

/** レイヤーの情報の答えから、時間帯の直しのある表の直し方を覚える（そろわなければ null）。 */
function keepTimes(layer: string, a: Answer, zone: ZoneNames): LayerTimes | null {
  let info: unknown;
  try {
    info = JSON.parse(a.text);
  } catch {
    return null;
  }
  if (!info || typeof info !== "object" || "error" in info) return null;
  const times = layerTimes(info, zone);
  if (times) timesKept.set(layerKey(layer), times);
  return times;
}

/** 時間帯の直しのある表の直し方（読んだレイヤーの情報から。まだなら 1 度読む。直接、できなければ MIKAGE 経由で）。そろわなければ null。 */
async function timesOf(layer: string, zone: ZoneNames, now: () => number): Promise<LayerTimes | null> {
  const k = timesKept.get(layerKey(layer));
  if (k) return k;
  const a = await readFromMikage(layer, {}, now);
  return a ? keepTimes(layer, a, zone) : null;
}

/** 答えの日付を本当の時刻に（JSON でなければ、直すものがなければそのまま）。 */
function fromServiceText(a: Answer, times: LayerTimes): Answer {
  let value: unknown;
  try {
    value = JSON.parse(a.text);
  } catch {
    return a;
  }
  return fromService(value, times) ? { status: a.status, text: JSON.stringify(value) } : a;
}

/**
 * MIKAGE から開いたときの読み込み（form は token・f を除いた問い）: 直接か MIKAGE 経由。MIKAGE に届かなければ null。
 */
export async function readFromMikage(url: string, form: Record<string, string>, now: () => number = Date.now): Promise<Answer | null> {
  const throughMikage = async (why: string, byBlock = false): Promise<Answer | null> => {
    if (mikage.direct) wentBy(url, false, why, byBlock);
    return viaMikage(url, form);
  };
  if (!mikage.direct) return throughMikage("");
  const server = serverOf(url);
  const b = blocked.get(server);
  if (b && b.until > now()) return throughMikage(b.why, true);
  let route = await routeFor(url, false, now);
  if (!route) return null;
  const zoned = zonedQuery(url);
  for (let tried = 0; ; tried++) {
    if (!route.direct) return throughMikage(route.why || "MIKAGE が担当");
    // 日時の時間帯の直しのある表の query: 条件の日時をサービスの時計に（答えは下で本当の時刻に）
    let times: LayerTimes | null = null;
    if (route.zone && zoned) {
      times = await timesOf(zoned, route.zone, now);
      if (!times) return throughMikage(NO_TIMES);
    }
    let a: Answer;
    try {
      a = await sendDirect(url, times ? toService(form, times) : form, route, server);
    } catch {
      block(server, CANNOT_REACH, now);
      return throughMikage(CANNOT_REACH, true);
    }
    const code = refusal(a);
    if (!code) {
      blocked.delete(server);
      wentBy(url, true);
      if (times) return fromServiceText(a, times);
      // 時間帯の直しのある表のレイヤーの情報: 直し方を覚えておく（あとの query で読み直さない）
      if (route.zone && !zoned && zonedQuery(`${url.split(/[?#]/)[0].replace(/\/+$/, "")}/query`)) keepTimes(url, a, route.zone);
      return a;
    }
    if ((code === 498 || code === 499) && route.token) {
      if (tried === 0) {
        // 期限切れか無効: MIKAGE に新しいものを聞いて 1 度だけやり直す
        route = await routeFor(url, true, now);
        if (!route) return null;
        continue;
      }
      if (tried === 1 && !noReferer.has(server)) {
        // 新しいトークンでも断られた: Referer を付けずに 1 度だけ（Referer なしの要求はポータルのトークンで通る）
        noReferer.add(server);
        continue;
      }
    }
    const why = `直接の接続をサーバーが拒否（${code}）`;
    block(server, why, now);
    return throughMikage(why, true);
  }
}

/** 覚えた道を忘れる（テスト・MIKAGE につなぎ直したとき）。 */
export function forgetRoutes(): void {
  kept.clear();
  timesKept.clear();
  asking.clear();
  blocked.clear();
  noReferer.clear();
  ways.clear();
  shown();
}

/** 道の表示を今の状態に（MIKAGE から開いたとき）。 */
export function showWays(): void {
  shown();
}
