// @ts-nocheck — data_network.html（QGIS_SKYWATCH）から移したコード。型は付けていない


// ---------------------------------------------------------------- 小道具

export function el(tag, attrs, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k === "text") e.textContent = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k in e && typeof v !== "string") e[k] = v;
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
export const $ = (id) => document.getElementById(id);
export const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
export const isName = (v) => typeof v === "string" && /^[A-Za-z0-9_.]+$/.test(v);
export const isNum = (v) => typeof v === "number" && Number.isFinite(v);
export const jsString = (v) => (v === null || v === undefined ? "" : String(v));
export const text = (v) => jsString(v).trim();
export const plain = (v) => jsString(v).normalize("NFKC").toLowerCase().replace(/\s+/g, "");
export const fmt = (n) => Number(n).toLocaleString("ja-JP");
export const pad = (n, w = 2) => String(n).padStart(w, "0");
export function localTime(ms) {
  if (!isNum(ms)) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function utcText(ms) {
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}
/** 属性の値（名前の大文字・小文字は区別しない）。 */
export function attr(a, name) {
  if (!name || !a) return undefined;
  if (name in a) return a[name];
  const low = name.toLowerCase();
  for (const k of Object.keys(a)) if (k.toLowerCase() === low) return a[k];
  return undefined;
}
export const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* 残せなくても動く */ } },
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const quote = (v) => `'${String(v).replace(/'/g, "''")}'`;

/** JSONC（コメント・末尾のカンマつき）の JSON（プラグインの strip_jsonc と同じ扱い）。 */
export function stripJsonc(src) {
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
export function loadJsonc(src) {
  if (src.charCodeAt(0) === 0xfeff) src = src.slice(1);
  try {
    return JSON.parse(stripJsonc(src));
  } catch (e) {
    throw new Error(`JSON として読み込み不可（${e.message}）`);
  }
}
/** token を除いた写し（ブラウザに控えるとき）。 */
export function withoutTokens(v) {
  if (Array.isArray(v)) return v.map(withoutTokens);
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (k !== "token") out[k] = withoutTokens(x);
  return out;
}

