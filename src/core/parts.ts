// ページの部品（使うときに読むスクリプト・WebAssembly。ビルドの assets/、MIKAGE が /assets/<名前> で配る）。
//
// - 名前に中身の印が入るので、ブラウザは 1 度読んだ部品をずっと控える。開いたあとに残りも先に読んでおく（prefetchParts）ので、
//   QGIS を閉じている間も、まだ開いていない画面を開ける。
// - 控えのない部品が読めないのは、QGIS を閉じているか、MIKAGE が更新されてこの版の部品がなくなったとき。すぐ MIKAGE の様子を見て
//   （core/link.ts）、「MIKAGE の起動待ち」か「MIKAGE の更新あり」を頭に出す。
// - ブラウザは、import() で一度読めなかったスクリプトを、開いている間ずっと「読めない」と覚えることがある（HTML の仕様。QGIS を
//   起動し直しても読めない）。そこで import() の前に、要るファイルがすべて届くかを fetch で確かめる（loadPart。fetch の失敗は残らない）。
import { mikageFetch } from "./mikage";

export const PART_GONE = "画面の部品を読み込み不可（QGIS の終了か、MIKAGE の更新あり）。QGIS で MIKAGE を起動し、解消しない場合はページを再読み込み";

/** 部品が読めなかった。 */
export class PartGone extends Error {
  constructor(cause?: unknown) {
    super(PART_GONE, { cause });
    this.name = "PartGone";
  }
}

/** 部品が読めなかったときにすること（main.ts が、MIKAGE の様子をすぐ見るようにする）。 */
export const onPartGone: { tell: () => void } = { tell: () => {} };

function gone(cause: unknown): never {
  onPartGone.tell();
  throw new PartGone(cause);
}

/** ブラウザの「スクリプトを読めない」の文（Chrome・Edge／Firefox／Safari）と、ビルドの「CSS を読めない」の文。 */
const NOT_READ = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

/** 部品のスクリプトを読む（`part(() => import("…"))`）。2 回目からはすぐ。読めたのに動かないとき（不具合）は、その理由のまま投げる。 */
export async function part<T>(load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (e) {
    if (e instanceof PartGone) throw e;
    if (e instanceof Error && NOT_READ.test(e.message)) return gone(e);
    console.error(e);
    throw e;
  }
}

/** 届いたファイル（もう確かめない）。はじめは index.html が読んだもの。 */
let here: Map<string, Promise<unknown>> | null = null;

/** ファイルが届くのを待つ（中身はブラウザの控えに入り、続く import() はそこから読む）。 */
function arrive(url: string): Promise<unknown> {
  here ??= new Map([...document.querySelectorAll<HTMLElement>("script[type=module][src], link[rel=modulepreload], link[rel=stylesheet]")]
    .map((e) => [e instanceof HTMLScriptElement ? e.src : (e as HTMLLinkElement).href, Promise.resolve()]));
  let file = here.get(url);
  if (!file) {
    file = mikageFetch(url, { cache: "force-cache" }).then(async (r) => {
      if (!r.ok) throw new Error(`HTTP ${r.status}: ${url}`);
      await r.arrayBuffer();
    });
    here.set(url, file);
    file.catch(() => here!.delete(url));
  }
  return file;
}

/** 部品の CSS をページに足す（足してあればそのまま）。 */
function style(url: string): Promise<void> | void {
  if ([...document.querySelectorAll<HTMLLinkElement>("link[rel=stylesheet]")].some((l) => l.href === url)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = url;
  return new Promise((ok, fail) => {
    link.onload = () => ok();
    link.onerror = () => {
      link.remove();
      fail(new Error(`Unable to preload CSS for ${url}`));
    };
    document.head.append(link);
  });
}

/**
 * ビルドした import() が呼ぶもの（Vite の preload の代わり。vite.config.ts の partLoader）。
 * files はその部品が要るスクリプトと CSS の名前（ほかに要るものがない部品は空なので、import() の文から読む）、from は読む側のアドレス。
 */
export async function loadPart<T>(load: () => Promise<T>, files: string[] | undefined, from: string): Promise<T> {
  const own = /import\((["'`])(.+?)\1\)/.exec(String(load))?.[2];
  const urls = [...new Set([...(files ?? []), ...(own ? [own] : [])].map((name) => new URL(name, from).href))];
  try {
    await Promise.all(urls.map(arrive));
  } catch (e) {
    return gone(e);
  }
  await Promise.all(urls.filter((url) => url.endsWith(".css")).map(style));
  return load();
}

/** 部品のファイル（WebAssembly。`import url from "….wasm?url"`）を読む。 */
export async function partFile(url: string): Promise<Response> {
  let res: Response;
  try {
    res = await mikageFetch(url);
  } catch (e) {
    return gone(e);
  }
  return res.ok ? res : gone(new Error(`HTTP ${res.status}: ${url}`));
}

/** ワーカーが止まった理由（onerror の中で使う）。ワーカーのスクリプトそのものが読めなかったときは、文のない Event が来る。 */
export function workerError(what: string, e: Event): Error {
  if (e instanceof ErrorEvent) return new Error(`${what}が停止: ${e.message || "原因不明（メモリ不足の可能性）"}`);
  onPartGone.tell();
  return new PartGone();
}

/** まだ読んでいない部品を、手のあいたときに 1 つずつ先に読んでおく（ブラウザの控えに入れるだけ。一覧はビルドが index.html に書く）。 */
export async function prefetchParts(): Promise<void> {
  const names = JSON.parse(document.getElementById("parts")?.textContent || "[]") as string[];
  for (const name of names) {
    await new Promise<void>((next) => ("requestIdleCallback" in window ? requestIdleCallback(() => next(), { timeout: 5000 }) : setTimeout(next, 50)));
    try {
      const res = await fetch(name, { cache: "force-cache", priority: "low" });
      await res.arrayBuffer();
    } catch {
      return; // QGIS を閉じた: 使うときにまた読む
    }
  }
}
