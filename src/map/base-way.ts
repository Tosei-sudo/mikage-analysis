// 背景地図を直接（2026-12-19、設計 https://claude.ai/artifact/CYW2B6q2p49s8tdKo5rv4D の 2 段目。tsudo の答え
// 「新着画像の検索も直接」= 読み込み・背景地図・新着画像の 3 つとも直接）: MIKAGE から開いたとき、背景地図のスタイル・
// タイルをこのページから地図のサーバーへ直接読む。
//
// - 読む前に MIKAGE に地図の道を聞く（mikage/token の base。設定ファイルの baseMaps の地図だけ）。ポータルのサインインが要る
//   社内の地図には、表と同じページ用のトークンをもらい、地図の URL と同じオリジンへの要求にだけ URL の token= で付ける
//   （タイルは GET なので URL に入れるしかない。ArcGIS の JavaScript API と同じ）。
// - オリジンごとに、直接で 1 つも読めないうちに届かなかった（CORS の許可なし・ネットワーク）か断られた（401・403・498・499）
//   ときは、その地図をその場で MIKAGE 経由（mikage/base）に切り替え、10 分は MIKAGE 経由。1 つでも読めたオリジンの失敗は
//   そのタイルだけのこと: 届かなかったタイルは MIKAGE に聞く（「ない」（404）の答えに CORS の許可を付けないサーバーでは、
//   ブラウザには届かなかったとしか分からない）。
// - タイルは fetch で読んでページの中の blob にするので、直接でも地図ごと画像・PowerPoint にできる。
import { signal } from "@preact/signals-react";
import { mikage } from "../core/mikage";
import { CANNOT_REACH, RETRY_MS, noteWay, routeFor, serverOf } from "../core/direct";
import { type BaseMap, type Way, resolveUrl, viaMikageUrl } from "./basemap";

/** 地図ごとの読み方（地図の画面の注記）: id → 直接か、MIKAGE 経由の理由。 */
export const baseWays = signal<Record<string, { direct: boolean; why: string }>>({});
/** MIKAGE 経由にした地図 → いつまで。 */
const viaUntil = new Map<string, number>();
/** はじめから MIKAGE 経由で読んでいる地図（MIKAGE につなぎ直したら、読み先を覚えさせ直す）。 */
const through = new Map<string, BaseMap>();

function shown(b: BaseMap, url: string, direct: boolean, why = ""): void {
  noteWay(`base:${b.id}`, serverOf(url), direct, why);
  const old = baseWays.value[b.id];
  if (!old || old.direct !== direct || old.why !== why) baseWays.value = { ...baseWays.value, [b.id]: { direct, why } };
}

/** 断られたか（498・499 はトークン。JSON の答えの中の error.code も見る）。0 は断られていない。 */
async function refusedBy(res: Response): Promise<number> {
  if ([401, 403, 498, 499].includes(res.status)) return res.status;
  if (!(res.headers.get("Content-Type") ?? "").includes("json")) return 0;
  const text = await res.clone().text();
  if (text.length > 4096) return 0;
  try {
    const code = Number((JSON.parse(text) as { error?: { code?: unknown } })?.error?.code);
    return [401, 403, 498, 499].includes(code) ? code : 0;
  } catch {
    return 0;
  }
}

function withToken(url: string, token: string): string {
  if (!token) return url;
  const u = new URL(url);
  u.searchParams.set("token", token);
  return u.href;
}

/** MIKAGE を通して読み直す前に MIKAGE に読ませる所（スタイルが名指す読み先を MIKAGE が覚える）。 */
function roots(b: BaseMap, url: string): string[] {
  if (b.type === "style") return [url];
  if (b.type !== "esri") return [];
  const server = url.split("?", 1)[0].replace(/\/+$/, "");
  return [(b.style && resolveUrl(b.style)) || `${server}/resources/styles/root.json`, `${server}?f=json`];
}

const throughMikage = (u: string) => fetch(viaMikageUrl(u), { credentials: "same-origin" });
/** 地図のスタイルを MIKAGE に読ませる（失敗はそのまま: タイルの読み込みで分かる）。 */
const teach = (b: BaseMap, url: string) => Promise.all(roots(b, url).map((r) => throughMikage(r).catch(() => null)));

/** 起動し直した MIKAGE に、MIKAGE 経由で読んでいる地図の読み先を覚えさせる（スタイルの名指す読み先は、読ませるまで断られる）。 */
export async function teachBases(): Promise<void> {
  await Promise.all([...through.values()].map((b) => {
    const url = resolveUrl(b.url);
    return url ? teach(b, url) : null;
  }));
}

/** 背景地図の読み方（MIKAGE から開いたときだけ。ほかは undefined = URL のまま）。 */
export async function baseWay(b: BaseMap, now: () => number = Date.now): Promise<Way | undefined> {
  if (!mikage.on) return undefined;
  const url = resolveUrl(b.url);
  const via = (): Way => {
    through.set(b.id, b);
    return { via: viaMikageUrl };
  };
  if (!url || !mikage.direct) return via();
  const until = viaUntil.get(b.id) ?? 0;
  if (until > now()) {
    shown(b, url, false, CANNOT_REACH);
    return via();
  }
  const first = await routeFor(url, false, now, true);
  if (!first?.direct) {
    shown(b, url, false, first?.why || "MIKAGE に接続不可");
    return via();
  }
  const tokenOrigin = serverOf(url);
  /** 直接で 1 つでも読めたオリジン。 */
  const reached = new Set<string>();
  let direct = true;
  /** MIKAGE に覚えさせている所（MIKAGE の起動ごとに 1 度）。 */
  let learning: { server: string; done: Promise<unknown> } | null = null;
  const learn = (): Promise<unknown> => {
    if (learning?.server !== mikage.server) learning = { server: mikage.server, done: teach(b, url) };
    return learning.done;
  };
  const switchToMikage = async (why: string): Promise<void> => {
    if (direct) {
      direct = false;
      viaUntil.set(b.id, now() + RETRY_MS);
      shown(b, url, false, why);
    }
    await learn();
  };
  const load = async (u: string): Promise<Response> => {
    if (!direct) {
      await learn();
      return throughMikage(u);
    }
    const origin = serverOf(u);
    for (let tried = 0; ; tried++) {
      const route = origin === tokenOrigin ? await routeFor(url, tried > 0, now, true) : null;
      const token = route?.direct ? route.token : "";
      let res: Response;
      try {
        // トークンはページのオリジンに結び付いている。Referer はオリジンだけ
        res = await fetch(withToken(u, token), { mode: "cors", credentials: "omit", referrerPolicy: "origin" });
      } catch {
        if (!reached.has(origin)) await switchToMikage(CANNOT_REACH);
        else await learn();
        return throughMikage(u);
      }
      const code = await refusedBy(res);
      if (!code) {
        if (res.ok && !reached.has(origin)) {
          reached.add(origin);
          if (direct) shown(b, url, true);
        }
        return res;
      }
      // トークンの期限切れ・無効: MIKAGE に新しいものを聞いて 1 度だけやり直す
      if ((code === 498 || code === 499) && token && tried === 0) continue;
      if (reached.has(origin)) return res;
      await switchToMikage(`直接の接続をサーバーが拒否（${code}）`);
      return throughMikage(u);
    }
  };
  return { load };
}

/** 覚えた地図の道を忘れる（テスト）。 */
export function forgetBaseWays(): void {
  viaUntil.clear();
  through.clear();
  baseWays.value = {};
}

/** 地図の画面の注記（MIKAGE から開いたとき）。 */
export function baseWayNote(id: string): string {
  if (!mikage.direct) return "タイルは MIKAGE 経由で取得";
  const w = baseWays.value[id];
  if (w && !w.direct) return `タイルは MIKAGE 経由で取得（${w.why}）`;
  return "タイルは地図のサーバーから直接取得（接続できない場合は MIKAGE 経由）";
}
