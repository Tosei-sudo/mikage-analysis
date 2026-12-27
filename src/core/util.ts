// ---------------------------------------------------------------- 小道具

/** 要素の属性: class・text・onclick などの動き・そのほかは要素の値か属性。undefined・null・false は付けない。 */
export interface Attrs {
  [on: `on${string}`]: ((e: any) => unknown) | undefined;
  [name: string]: unknown;
}
/** 要素の中に入れるもの（null・undefined・false は飛ばす）。 */
export type Child = Node | string | number | null | undefined | false | readonly Child[];

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v as string;
    else if (k === "text") e.textContent = v as string;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v as EventListener);
    else if (k in e && typeof v !== "string") (e as unknown as Record<string, unknown>)[k] = v;
    else e.setAttribute(k, v === true ? "" : v as string);
  }
  for (const c of children.flat() as Child[]) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
export const isObj = (v: unknown): v is Record<string, any> => v !== null && typeof v === "object" && !Array.isArray(v);
export const isName = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_.]+$/.test(v);
export const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
export const jsString = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
export const text = (v: unknown): string => jsString(v).trim();
export const plain = (v: unknown): string => jsString(v).normalize("NFKC").toLowerCase().replace(/\s+/g, "");
export const fmt = (n: unknown): string => Number(n).toLocaleString("ja-JP");
export const pad = (n: unknown, w = 2): string => String(n).padStart(w, "0");
export function localTime(ms: unknown): string {
  if (!isNum(ms)) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function utcText(ms: number): string {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
/** 属性の値（名前の大文字・小文字は区別しない）。 */
export function attr(a: Record<string, any> | null | undefined, name: string | null | undefined): any {
  if (!name || !a) return undefined;
  if (name in a) return a[name];
  const low = name.toLowerCase();
  for (const k of Object.keys(a)) if (k.toLowerCase() === low) return a[k];
  return undefined;
}
export const store = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k: string, v: string | null): void { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* 残せなくても動く */ } },
};
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
export const quote = (v: unknown): string => `'${String(v).replace(/'/g, "''")}'`;

/** JSONC（コメント・末尾のカンマつき）の JSON（プラグインの strip_jsonc と同じ扱い）。 */
export function stripJsonc(src: string): string {
  let out = "", i = 0, inStr = false;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (inStr) {
      out += c;
      if (c === "\\" && i + 1 < n) { out += src[i + 1]; i += 2; continue; }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i++; }
    else if (src.startsWith("//", i)) { const e = src.indexOf("\n", i); i = e < 0 ? n : e; }
    else if (src.startsWith("/*", i)) {
      const e = src.indexOf("*/", i + 2);
      if (e < 0) throw new Error("閉じていないコメント");
      out += "\n".repeat((src.slice(i, e).match(/\n/g) || []).length);
      i = e + 2;
    } else { out += c; i++; }
  }
  let res = "";
  inStr = false;
  for (let j = 0; j < out.length; j++) {
    const c = out[j];
    if (inStr) {
      res += c;
      if (c === "\\" && j + 1 < out.length) { res += out[++j]; continue; }
      if (c === '"') inStr = false;
    } else if (c === '"') { inStr = true; res += c; }
    else if (c === ",") {
      let k = j + 1;
      while (k < out.length && " \t\r\n".includes(out[k])) k++;
      if (k < out.length && "}]".includes(out[k])) continue;
      res += c;
    } else res += c;
  }
  return res;
}
export function loadJsonc(src: string): unknown {
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  try {
    return JSON.parse(stripJsonc(src));
  } catch (e) {
    throw new Error(`JSON として読み込み不可（${(e as Error).message}）`);
  }
}
/** token を除いた写し（ブラウザに控えるとき）。 */
export function withoutTokens(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutTokens);
  if (!isObj(v)) return v;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) if (k !== "token") out[k] = withoutTokens(x);
  return out;
}

