// ブラウザのサーバーへの道（core/esri.js の esri() を、読み込み計画の Client に）。
import { S } from "../core/data.js";
import { EsriError, esri, serverRoot, tokens } from "../core/esri.js";
import type { NameLinks } from "../core/name-links";
import { Client, EsriFailure, LayerInfo } from "./esri-read";
import { workOfUrl } from "../work/store";
import { readAgain } from "../core/web-log";

/** レイヤーの情報を覚えておく秒数（refresh でも、これより新しければ聞き直さない）。 */
const FRESH_SECONDS = 60;

function failure(e: unknown): EsriFailure {
  if (e instanceof EsriFailure) return e;
  const err = e as { message?: string; code?: number };
  const code = err.code ?? 0;
  // つながらない・サインインできない: 読み方を変えても直らない。
  const fatal = code === 0 || code === 498 || code === 499 || code === 401 || code === 403;
  return new EsriFailure(err.message ?? String(e), code, fatal);
}

/** ignoreWork: 開いている作業データを使わず、いつもサーバーに聞く。 */
export function browserClient(opt: { ignoreWork?: boolean } = {}): Client {
  const kept = new Map<string, { at: number; info: LayerInfo }>();
  return {
    ignoreWork: Boolean(opt.ignoreWork),
    async layer(url: string, refresh = false) {
      const saved = opt.ignoreWork ? null : workOfUrl(url);
      if (saved) return saved.info;
      const k = kept.get(url);
      if (k && (!refresh || performance.now() / 1000 - k.at < FRESH_SECONDS)) return k.info;
      try {
        const raw = await esri(url, {});
        if (!Array.isArray(raw.fields)) throw new EsriError("レイヤーの情報に fields なし。表の URL か確認");
        const info = new LayerInfo(raw);
        kept.set(url, { at: performance.now() / 1000, info });
        return info;
      } catch (e) {
        throw failure(e);
      }
    },
    async ask(url: string, params: Record<string, string>) {
      try {
        return await esri(url, params);
      } catch (e) {
        throw failure(e);
      }
    },
    shown: async (url: string, columns: string[]) => (await (S.cfg as { names?: NameLinks } | null)?.names?.shown(url, columns)) ?? new Map(),
    again: readAgain,
    tokenOf: (url: string) => tokens.get(serverRoot(url))?.token ?? "",
  };
}
