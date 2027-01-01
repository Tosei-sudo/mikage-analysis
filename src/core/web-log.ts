// エラーと主な操作を、MIKAGE の監査ログに残す（tsudo 2026-12-24「web側のログって残せてる？無かったらミカゲ経由で収集しよう」、
// 「エラーと主な操作」）。送り方は保存・コピーと同じ（core/audit.ts → 窓口 mikage/audit、MIKAGE の core/page_audit.py）で、
// 「ログ分析」に「Web」の行として並ぶ。MIKAGE から開いていないときは何もしない。
//
// - web-read   サーバーの読み込みの失敗（core/esri.ts の esri() と新着画像の検索。どの画面の読み込みでも、ここを通る）。
//              QGIS は動いているのに MIKAGE に届かなかったとき（通信の途切れ）も、届かなかった窓口の名前で
// - web-shown  画面に赤で出た知らせ（components/app.tsx の Notice・右下の知らせ）のうち、上の失敗でも MIKAGE の答えでもないもの
// - web-script プログラムの誤り（受け止められなかった誤りと、パネルの描画の誤り）
// - web-dashboard・web-publish・web-daily  開いたダッシュボード・Web ツールの公開・日次の計算の実行
//
// MIKAGE に頼んで断られたもの（窓口の 400・500）は、MIKAGE が自分で残す（ここでは送らない）。残さないもの: 表の中身・実行した SQL の
// 文（文の中の値は「…」に）・トークン（MIKAGE が伏せる）・成功した読み込み・取消・QGIS を閉じている間の「接続不可」。
//
// 同じエラーは、はじめの 1 回をすぐ、続きは QUIET_MS ごとに回数だけ（開いたままのダッシュボードが更新のたびに失敗しても、ログが
// あふれない）。送る前に WAIT_MS 待ち、その失敗を出したパネルの名前を足す。
import { tell, tellAll, type ToldEvent } from "./audit";
import { MIKAGE_GONE, mikage, refusals } from "./mikage";

/** 画面の様子（main.ts が入れる: ここから画面の部品を読まないため）。 */
export const place = {
  /** いま出している画面（「ダッシュボード「朝の確認」」など）。 */
  screen: (): string => "",
  /** レイヤーの URL → 表の名前（分からなければ ""）。 */
  table: (_url: string): string => "",
};

export const QUIET_MS = 10 * 60_000;
export const WAIT_MS = 2_000;
/** 覚えておく違うエラーの数（これより多く続いたら、残さない）。 */
const MOST = 200;
const MOST_PANELS = 20;

/** QGIS は動いているのに、MIKAGE に届かなかったときの理由。 */
export const CUT = "MIKAGE への通信の途切れ（QGIS は起動したまま。ネットワークの切り替わりなど）";

type Wrong = Extract<ToldEvent, { kind: "error" }>;
interface Kept { event: Wrong; at: number; sent: boolean; more: number; last: number; timer: ReturnType<typeof setTimeout> }
const kept = new Map<string, Kept>();

/** エラーではない、画面の案内（取消・入力の途中・読み込みの確かめ・使わない設定）。「題: 」が付くこともある。 */
const ASIDE = /^(?:[^:：\n]{1,80}[:：] )?(?:取消|取り消した|値を入力|値が未入力|SQL が空|問いなし|読み込みが多い)/;
const GUIDE = /を入力|を選択|個まで（「データ…」|は使わない（|は使用しない（|開いたときだけ|開いたときのみ/;
/** ブラウザの、害のない知らせ。 */
const HARMLESS = /^ResizeObserver loop/;

/** 文の中の値（SQL の文字の値・SQLite が引いた文のかけら）を伏せる。列や表の名前は残す。 */
export function noValues(text: string): string {
  return text
    .replace(/unrecognized token: "[\s\S]*"/g, 'unrecognized token: "…"')
    .replace(/near "([\s\S]*?)": syntax error/g, (all, x: string) => (/^[\w.,;()*=<>+/-]*$/.test(x) && !/^\d/.test(x) ? all : 'near "…": syntax error'))
    .replace(/'(?:[^']|'')*'/g, "'…'");
}

const textOf = (e: unknown): string => (e instanceof Error ? e.message || e.name : typeof e === "string" ? e : String((e as { message?: unknown } | null)?.message ?? e)).trim();
const isAside = (text: string): boolean => !text || ASIDE.test(text) || text.includes(MIKAGE_GONE);
/** レイヤーの URL（query と問いを除く）。 */
const layerOf = (url: string): string => url.split(/[?#]/)[0].replace(/\/+$/, "").replace(/\/query$/i, "");

function send(k: Kept): void {
  if (k.sent) return;
  k.sent = true;
  void tell(k.event, k.at);
}
/** 続いた回数を送る。 */
function close(key: string, k: Kept): void {
  clearTimeout(k.timer);
  kept.delete(key);
  send(k);
  if (k.more) void tell({ ...k.event, repeated: k.more }, k.last);
}

function wrong(event: Wrong, panel = ""): void {
  const key = [event.action, event.name ?? "", event.message].join("\n");
  const now = Date.now();
  const k = kept.get(key);
  if (k) {
    k.more++;
    k.last = now;
    addPanel(k, panel);
    return;
  }
  if (kept.size >= MOST) return;
  const screen = place.screen();
  const made: Kept = {
    event: { ...event, ...(screen ? { screen } : {}), version: __MIKAGE_ANALYSIS_VERSION__ }, at: now, sent: false, more: 0, last: now,
    timer: setTimeout(() => close(key, made), QUIET_MS),
  };
  kept.set(key, made);
  addPanel(made, panel);
  setTimeout(() => send(made), WAIT_MS);
}
function addPanel(k: Kept, panel: string): void {
  if (k.sent || !panel || k.event.panels?.includes(panel) || (k.event.panels?.length ?? 0) >= MOST_PANELS) return;
  k.event = { ...k.event, panels: [...(k.event.panels ?? []), panel] };
}

/** この文が言っている、もう残した（残す）失敗。同じ理由の失敗がいくつもあれば、表の名前の合うもの、なければ新しいもの。 */
function known(text: string): Kept | null {
  const found = [...kept.values()].filter((k) => k.event.message.length > 3 && text.includes(k.event.message)).sort((a, b) => b.last - a.last);
  const named = found.find((k) => {
    const table = k.event.name ? place.table(k.event.name) : "";
    return table !== "" && text.includes(table);
  });
  return named ?? found[0] ?? null;
}

/** サーバーの読み込みの失敗。ms: かかった時間。 */
export function readFailed(url: string, error: unknown, ms: number): void {
  const message = noValues(textOf(error));
  if (!mikage.on || isAside(message)) return;
  wrong({ kind: "error", action: "web-read", name: layerOf(url), message, ms: Math.round(ms) });
}

/** QGIS は動いているのに、窓口への頼み（address）が届かなかった。1 度だけの途切れでは残さない（mikage.ts の mikageFetch が聞き直して届く）。 */
export function cutOff(address: string): void {
  if (mikage.on) wrong({ kind: "error", action: "web-read", name: address.split("?")[0], message: CUT });
}

/** ほかの読み方でやり直す失敗（だめなら、やり直しの失敗が残る）: なかったことにする。 */
export function readAgain(url: string, error: unknown): void {
  const key = ["web-read", layerOf(url), noValues(textOf(error))].join("\n");
  const k = kept.get(key);
  if (!k) return;
  if (k.more) k.more--;
  else if (!k.sent) {
    clearTimeout(k.timer);
    kept.delete(key);
    k.sent = true;
  }
}

/** 画面に赤で出た知らせ（panel: 出したパネルの名前）。 */
export function shown(said: string, panel = ""): void {
  const text = noValues(said.trim());
  if (!mikage.on || isAside(text) || GUIDE.test(text) || refusals.some((m) => said.includes(m))) return;
  const k = known(text);
  if (k) addPanel(k, panel);
  else wrong({ kind: "error", action: "web-shown", message: text }, panel);
}

/** プログラムの誤り（panel: 描けなかったパネルの名前、where: React の部品の並び）。 */
export function broke(error: unknown, panel = "", where = ""): void {
  const message = noValues(textOf(error));
  if (!mikage.on || isAside(message) || HARMLESS.test(message) || (error as { name?: string } | null)?.name === "AbortError") return;
  // 受け止められなかった読み込みの失敗・MIKAGE の断り: もう残している
  if (known(message) || refusals.some((m) => message.includes(m))) return;
  const stack = error instanceof Error ? error.stack ?? "" : "";
  const trace = noValues([stack, where.trim()].filter(Boolean).join("\n"));
  wrong({ kind: "error", action: "web-script", message, ...(trace ? { trace } : {}) }, panel);
}

/** 開いたダッシュボード。 */
export function opened(title: string, id: string): void {
  if (mikage.on) void tell({ kind: "open", action: "web-dashboard", name: title, id });
}

type Operation = "web-publish" | "web-daily";
/** 公開・計算をした（name: Web ツールの URL か、計算した所。ms: かかった時間。message: 失敗・取消の理由）。 */
export function did(action: Operation, name: string, ms: number, result: "ok" | "error" = "ok", message = ""): void {
  if (mikage.on) void tell({ kind: "edit", action, name, result, ...(message ? { message } : {}), ms: Math.round(ms) });
}
/** ArcGIS へこのページから頼む操作（公開・計算）をして、結果を残す。aside: 失敗ではないとき（取消）。MIKAGE が断ったものは MIKAGE が残す。 */
export async function operate<T>(action: Operation, name: string, work: () => Promise<T>, aside: (e: unknown) => boolean = () => false): Promise<T> {
  const started = performance.now();
  try {
    const value = await work();
    did(action, name, performance.now() - started);
    return value;
  } catch (e) {
    did(action, name, performance.now() - started, aside(e) ? "ok" : "error", noValues(textOf(e)));
    // 画面にも同じ理由が出る: 2 つに数えない
    if (mikage.on) refusals.add(textOf(e));
    throw e;
  }
}

/** 待っているものをすべて送る（ページを閉じるとき）。 */
export function sendAll(): void {
  for (const [key, k] of [...kept]) close(key, k);
  tellAll();
}

/** 受け止められなかった誤りと、ページを閉じるときを見る（ページの始めに 1 度）。 */
export function watchErrors(): void {
  window.addEventListener("error", (e) => {
    // ブラウザの拡張機能の誤りは、このページのものではない
    if (e.filename && !e.filename.startsWith(location.origin) && !e.filename.startsWith("blob:") && !e.filename.startsWith("file:")) return;
    broke(e.error ?? e.message);
  });
  window.addEventListener("unhandledrejection", (e) => broke(e.reason));
  window.addEventListener("pagehide", sendAll);
}
