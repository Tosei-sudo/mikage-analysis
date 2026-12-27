import { SC, STORE_LOGIN, type TableSpec } from "./schema";
import { el, isNum, quote, store, type Child } from "./util";
import { signInRuleFor, type SignInRule } from "./config";
import { S, note } from "./data";
import type { LayerField, LayerInfo, Source } from "./sources";
import { MIKAGE_GONE, mikage } from "./mikage";
import { readFromMikage, showWays } from "./direct";
import { readFailed } from "./web-log";
import { pushStatus, signState, type StatusMessage } from "../ui/graph/state";
import { buttonVariants } from "@/components/ui/button";

// ---------------------------------------------------------------- ArcGIS REST（読むだけ）

export class EsriError extends Error {
  declare code: number;
  constructor(message: string, code = 0) { super(message); this.code = code; }
}
/** サインインで得たトークン（サーバーごと。expires は切れる時刻、0 は分からない）。 */
export const tokens = new Map<string, { token: string; user: string; expires: number }>();
export let sendCredentials = false;
export function serverRoot(url: string): string {
  const m = url.match(/^(.*?)\/rest\/services(\/|$)/i);
  if (m) return m[1];
  try { return new URL(url).origin; } catch (e) { return url; }
}
export const pendingSignIns = new Map<string, Promise<boolean>>();
/** 同じサーバーへ同時に送る要求の数（サーバーに負担をかけない）。 */
export const PER_SERVER = 4;
const slots = new Map<string, { n: number; queue: (() => void)[] }>();
async function acquire(root: string): Promise<void> {
  const s = slots.get(root) || { n: 0, queue: [] };
  slots.set(root, s);
  if (s.n < PER_SERVER) { s.n++; return; }
  await new Promise<void>((resolve) => s.queue.push(resolve));
}
function release(root: string): void {
  const s = slots.get(root)!;
  const next = s.queue.shift();
  if (next) next(); else s.n--;
}
/** 要求の仕方: トークンを付けない・ブラウザの資格情報を付ける・サインインのあとのやり直しか。 */
export interface AskOptions { noToken?: boolean; windows?: boolean; retry?: boolean }
/**
 * ArcGIS REST への要求（POST の form）。トークンがない・切れた（499・498）ときはサインインを出して 1 度だけやり直す。同じサーバーへは PER_SERVER 個まで。
 * query の答えの名前は、横の ID の行のいまの名前に（name-links.ts）。失敗は監査ログに残す（web-log.ts）。
 */
export async function esri(url: string, params: Record<string, unknown> = {}, opt: AskOptions = {}): Promise<any> {
  const at = { sent: performance.now() };
  try {
    const names = S.cfg?.names;
    if (!names) return await request(url, params, opt, at);
    const [form, named] = await names.asked(url, params);
    const answer = await request(url, form, opt, at);
    names.learn(url, answer);
    await names.put(answer, named);
    return answer;
  } catch (e) {
    readFailed(url, e, performance.now() - at.sent);
    throw e;
  }
}
/** at.sent: 送った時刻（順番を待った時間を除く）を入れる。 */
async function request(url: string, params: Record<string, unknown>, opt: AskOptions, at: { sent: number }): Promise<any> {
  const root = serverRoot(url);
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...params, f: "json" })) if (v !== undefined && v !== null) form.set(k, typeof v === "string" ? v : JSON.stringify(v));
  const signed = tokens.get(root);
  const token = opt.noToken ? null : (signed && (!signed.expires || signed.expires > Date.now() + 30000) ? signed.token : null);
  if (token) form.set("token", token);
  let res: { status: number }, body: string;
  await acquire(root);
  at.sent = performance.now();
  try {
    if (mikage.on) {
      // MIKAGE から開いたとき: MIKAGE にもらったトークンでこのページから直接、できなければ MIKAGE が自分のサインインで読む
      // （トークンも f も core/direct.ts か MIKAGE が付ける）。
      form.delete("token");
      form.delete("f");
      const r = await readFromMikage(url, Object.fromEntries(form));
      if (!r) throw new EsriError(MIKAGE_GONE, 0);
      res = { status: r.status };
      body = r.text;
    } else {
      res = await fetch(url, { method: "POST", body: form, credentials: sendCredentials || opt.windows ? "include" : "same-origin", cache: "no-store" });
      body = await (res as Response).text();
    }
  } catch (e) {
    if (e instanceof EsriError) throw e;
    throw new EsriError(`サーバーに接続不可（${url}）。URL とネットワーク、サーバーの CORS の設定（このページからの要求を許可しているか）を確認`);
  } finally {
    release(root);
  }
  let json;
  try { json = JSON.parse(body); } catch (e) {
    throw new EsriError(`応答が JSON 以外（HTTP ${res.status}${res.status === 401 || res.status === 403 ? "。サインインが必要な可能性" : ""}）`, res.status);
  }
  if (json && json.error) {
    const code = Number(json.error.code) || res.status;
    const details = Array.isArray(json.error.details) ? json.error.details.filter(Boolean) : [];
    const message = `${json.error.message || "エラー"}${details.length ? `（${details.join(" / ")}）` : ""}`;
    if ((code === 498 || code === 499) && opt.retry !== false && !opt.noToken && !mikage.on) {
      if (await signIn(root, code === 498 ? "トークンが無効か期限切れ" : "トークンが必要", url)) return esri(url, params, { ...opt, retry: false });
    }
    throw new EsriError(message, code);
  }
  return json;
}
/** レイヤーの情報（属性の一覧）。役割の属性がないものは missing に。 */
export async function layerInfo(src: Source): Promise<LayerInfo | null> {
  if (src.info || src.error) return src.info;
  try {
    const info = await esri(src.url, {});
    if (!Array.isArray(info.fields)) throw new EsriError("レイヤーの情報に fields なし。表の URL か確認");
    src.info = info;
    src.byLower = new Map(info.fields.map((f: LayerField) => [f.name.toLowerCase(), f]));
    src.oidField = info.objectIdField || (info.fields.find((f: LayerField) => f.type === "esriFieldTypeOID") || {}).name || "OBJECTID";
    src.paging = Boolean(info.advancedQueryCapabilities && info.advancedQueryCapabilities.supportsPagination);
    src.pageSize = Math.max(1, Math.min(2000, info.maxRecordCount || 1000));
    src.missing = usedRoles(src.spec).filter((r) => src.fields[r] && !src.byLower.has(src.fields[r].toLowerCase()));
    if (src.missing.length) note("warn", `${src.spec.t}（${src.at}）に ${src.missing.map((r) => src.fields[r]).join("・")} がないため、その線は省略`);
  } catch (e) {
    src.error = (e as Error).message;
    note("bad", `${src.spec.t}（${src.at}）の取得に失敗: ${(e as Error).message}`);
  }
  return src.info;
}
/** 表の読み方が使う役割。 */
export function usedRoles(spec: TableSpec): string[] {
  const out = new Set<string>();
  if (spec.key) out.add(spec.key);
  if (spec.pathRole) out.add(spec.pathRole);
  for (const r of spec.label || []) out.add(r);
  for (const r of spec.refs || []) { out.add(r.role); if (r.fallback) out.add(r.fallback.role); }
  for (const e of spec.edges || []) {
    out.add(e.from[1]);
    if (e.to) out.add(e.to[1]);
    if (e.typed) { out.add(e.typed.type); out.add(e.typed.item); }
    if (e.labelRole) out.add(e.labelRole);
  }
  if (spec.detailOf) out.add(spec.detailOf.role);
  if (spec.time) out.add(spec.time);
  if (spec.ends) out.add(spec.ends);
  if (spec.alive) out.add(spec.alive);
  return [...out];
}
/** 役割の属性名（レイヤーにあるときだけ）。 */
export function fieldName(src: Source, role: string): string | null {
  const name = src.fields[role];
  if (!name) return null;
  const f = src.byLower.get(name.toLowerCase());
  return f ? f.name : (src.info ? null : name);
}
export function fieldType(src: Source, role: string): string {
  const name = fieldName(src, role);
  const f = name && src.byLower.get(name.toLowerCase());
  return f ? f.type : "";
}
export const NUMBER_TYPES = new Set(["esriFieldTypeOID", "esriFieldTypeInteger", "esriFieldTypeSmallInteger", "esriFieldTypeBigInteger", "esriFieldTypeDouble", "esriFieldTypeSingle"]);
export const DATE_TYPES = new Set(["esriFieldTypeDate", "esriFieldTypeTimestampOffset", "esriFieldTypeDateOnly"]);
/** 「属性 IN (…)」（数の属性は引用符なし）。 */
export function inClause(src: Source, field: string, values: readonly unknown[], numeric: boolean): string {
  const vals = values.map((v) => (numeric ? String(Number(v)) : quote(v)));
  return vals.length === 1 ? `${field} = ${vals[0]}` : `${field} IN (${vals.join(", ")})`;
}
/** 読んだ行。more: cap 件より多い（total: 全部の件数）。 */
export interface Rows { rows: Record<string, any>[]; more: boolean; total?: number }
/** where に合う行（cap 件まで。order の役割があれば新しい順）。{ rows, more } */
export async function queryRows(src: Source, where: string | null, cap: number, orderRole?: string): Promise<Rows> {
  if (!(await layerInfo(src))) return { rows: [], more: false };
  const parts = [where || "1=1"];
  if (src.where) parts.push(`(${src.where})`);
  const w = parts.length > 1 ? parts.map((p) => `(${p})`).join(" AND ") : parts[0];
  const order = orderRole && fieldName(src, orderRole) ? `${fieldName(src, orderRole)} DESC` : src.oidField;
  const size = src.pageSize!;
  const rows: Record<string, any>[] = [];
  let more = false;
  if (src.paging) {
    for (let offset = 0; rows.length < cap;) {
      const n = Math.min(size, cap - rows.length);
      const r = await esri(`${src.url}/query`, { where: w, outFields: "*", returnGeometry: "false", orderByFields: order, resultOffset: String(offset), resultRecordCount: String(n) });
      const feats = r.features || [];
      rows.push(...feats.map((f: { attributes?: Record<string, any> }) => f.attributes || {}));
      offset += feats.length;
      if (!feats.length) break;
      if (!(r.exceededTransferLimit || feats.length >= n)) break;
      if (rows.length >= cap) { more = true; break; }
    }
    if (more) {
      // 本当にまだあるか（ちょうど cap 件のこともある）。
      const c = await esri(`${src.url}/query`, { where: w, returnCountOnly: "true" });
      more = isNum(c.count) && c.count > rows.length;
      if (more) return { rows, more, total: c.count };
    }
  } else {
    const r = await esri(`${src.url}/query`, { where: w, returnIdsOnly: "true" });
    const ids = ((r.objectIds || []) as number[]).slice().sort((a, b) => b - a);
    more = ids.length > cap;
    const take = ids.slice(0, cap);
    for (let i = 0; i < take.length; i += size) {
      const q = await esri(`${src.url}/query`, { objectIds: take.slice(i, i + size).join(","), outFields: "*", returnGeometry: "false" });
      rows.push(...(q.features || []).map((f: { attributes?: Record<string, any> }) => f.attributes || {}));
    }
    if (more) return { rows, more, total: ids.length };
  }
  return { rows, more: false };
}

// ---------------------------------------------------------------- サインイン

export function signIn(root: string, reason: string, url: string): Promise<boolean> {
  if (pendingSignIns.has(root)) return pendingSignIns.get(root)!;
  const rule = signInRuleFor(url || root);
  const p = (async () => {
    if (rule && rule.method === "iwa" && !windowsTried.has(root)) {
      try { await windowsToken(root, rule); showSignState(); return true; } catch (e) { windowsTried.add(root); reason = `${reason}。統合 Windows 認証での取得に失敗: ${(e as Error).message}`; }
    }
    return signInDialog(root, reason, rule);
  })().finally(() => pendingSignIns.delete(root));
  pendingSignIns.set(root, p);
  return p;
}
export const windowsTried = new Set<string>();
export async function windowsToken(root: string, rule: SignInRule): Promise<void> {
  const r = await esri(`${rule.portal}/sharing/rest/generateToken`, { request: "getToken", client: "requestip", expiration: "240" }, { noToken: true, windows: true });
  if (!r.token) throw new Error("トークンの発行に失敗");
  let user = "Windows";
  try {
    const me = await esri(`${rule.portal}/sharing/rest/community/self`, { token: r.token }, { noToken: true, windows: true });
    if (me && me.username) user = me.username;
  } catch (e) { /* 名前は出さないだけ */ }
  tokens.set(root, { token: r.token, user, expires: isNum(r.expires) ? r.expires : 0 });
}
export async function signInDialog(root: string, reason: string, rule: SignInRule | null): Promise<boolean> {
  const remembered = store.get(STORE_LOGIN) || "";
  const user = el("input", { type: "text", value: remembered, autocomplete: "username" });
  const pass = el("input", { type: "password", autocomplete: "current-password" });
  const pasted = el("textarea", { rows: 3, placeholder: "ポータルなどで発行したトークン" });
  const how = el("div", { class: "choices" });
  const panes = {
    password: el("div", {}, field2("ユーザー名", user), field2("パスワード", pass),
      el("p", { class: "note", text: "サーバー（またはポータル）の generateToken でトークンを発行。パスワードの保存なし。トークンはこのページを閉じると消去" })),
    token: el("div", { class: "hidden" }, field2("トークン", pasted)),
    browser: el("div", { class: "hidden" }, el("p", { class: "note", text: "ブラウザがサインイン済みの資格情報（統合 Windows 認証・Cookie）を要求に付加。サーバーの CORS の設定で、このページの許可が必要" })),
  };
  let mode = rule && rule.method === "iwa" ? "browser" : rule && rule.method === "saml" ? "token" : "password";
  for (const [n, p] of Object.entries(panes)) p.classList.toggle("hidden", n !== mode);
  for (const [k, label] of [["password", "ユーザー名とパスワード"], ["token", "トークンを貼り付け"], ["browser", "ブラウザの資格情報（統合 Windows 認証など）"]]) {
    how.append(el("label", {}, el("input", { type: "radio", name: "how", value: k, checked: k === mode, onchange: () => { mode = k; for (const [n, p] of Object.entries(panes)) p.classList.toggle("hidden", n !== k); } }), label));
  }
  setTimeout(() => (remembered ? pass : user).focus(), 30);
  const ok = await modal("サインイン", [
    el("p", {}, el("b", { text: root }), reason ? el("span", { class: "note", text: `（${reason}）` }) : null),
    rule ? el("p", { class: "note", text: rule.method === "saml"
      ? `設定ファイルの signIn「${rule.label}」は SAML。ポータル（${rule.portal}）にブラウザでサインインし、発行したトークンを貼り付け`
      : `設定ファイルの signIn「${rule.label}」（${SC.signInMethods.find(([k]) => k === rule.method)![1]}）` }) : null,
    how, panes.password, panes.token, panes.browser,
  ], [{ label: "取消", value: null }, { label: "サインイン", value: true, cls: "primary" }], async () => {
    if (mode === "token") {
      if (!pasted.value.trim()) throw new Error("トークンを貼り付け");
      tokens.set(root, { token: pasted.value.trim(), user: "（トークン）", expires: 0 });
      return true;
    }
    if (mode === "browser") {
      if (rule && rule.method === "iwa") { await windowsToken(root, rule); return true; }
      sendCredentials = true; tokens.delete(root); return true;
    }
    if (!user.value.trim() || !pass.value) throw new Error("ユーザー名とパスワードを入力");
    const info = await esri(`${root}/rest/info`, {}, { noToken: true });
    const auth = info.authInfo || {};
    if (!auth.tokenServicesUrl) throw new Error(auth.isTokenBasedSecurity === false ? "このサーバーはトークンでのサインインを使用しない設定。「ブラウザの資格情報」で再試行" : "サーバーの情報にトークンの発行先（tokenServicesUrl）なし");
    const tokenUrl = new URL(auth.tokenServicesUrl, `${root}/`).href;
    const r = await esri(tokenUrl, { username: user.value.trim(), password: pass.value, client: "requestip", expiration: "240" }, { noToken: true });
    if (!r.token) throw new Error("トークンの発行に失敗");
    tokens.set(root, { token: r.token, user: user.value.trim(), expires: isNum(r.expires) ? r.expires : 0 });
    store.set(STORE_LOGIN, user.value.trim());
    return true;
  });
  showSignState();
  return Boolean(ok);
}
export function field2(label: string, input: Child): HTMLElement {
  return el("div", { class: "fld" }, el("div", { class: "lab", text: label }), input);
}
export function showSignState(): void {
  if (mikage.on) { showWays(); return; }
  const parts = [...tokens.entries()].map(([root, t]) => `${t.user}（${root.replace(/^https?:\/\//, "")}）`);
  if (sendCredentials) parts.push("ブラウザの資格情報");
  signState.value = parts.length ? `サインイン: ${parts.join("・")}` : "";
}
/** 右下の知らせ（ok・warn・bad。bad と sticky は閉じるまで出す）。 */
export function status(msg: string, level: StatusMessage["level"] = "ok", sticky = false): void {
  pushStatus(msg, level, sticky);
}
/** ダイアログのボタンの見た目（primary・danger・ほか）。 */
const BUTTON: Record<string, "default" | "destructive"> = { primary: "default", danger: "destructive" };
/** ダイアログのボタン。value が null のボタンは、何もせずに閉じる。 */
export interface ModalButton { label: string; value: any; cls?: string }
/** 待つダイアログ（ボタンの値を返す。act があれば押したときに実行し、失敗すれば開いたまま理由を出す）。 */
export function modal(title: string, content: Child[], buttons: ModalButton[], act?: (value: any, msg: HTMLElement) => any): Promise<any> {
  return new Promise((resolve) => {
    // 見た目は shadcn/ui の Dialog に合わせる（中の入力などは styles.css の dialog.modal）
    const d = el("dialog", { class: "modal" });
    const msg = el("div", { class: "err" });
    const bar = el("div", { class: "bar" });
    let busy = false;
    const finish = (v: unknown) => { d.close(); d.remove(); resolve(v); };
    for (const b of buttons) {
      bar.append(el("button", {
        type: "button", class: `${b.cls || ""} ${buttonVariants({ variant: BUTTON[b.cls!] || "outline" })}`, text: b.label,
        onclick: async () => {
          if (busy) return;
          if (b.value === null || !act) return finish(b.value);
          busy = true;
          msg.textContent = "";
          d.classList.add("busy");
          try {
            const r = await act(b.value, msg);
            if (r !== false) finish(r === undefined ? b.value : r);
          } catch (e) {
            msg.textContent = (e as Error).message;
          } finally {
            busy = false;
            d.classList.remove("busy");
          }
        },
      }));
    }
    d.addEventListener("cancel", (e) => { e.preventDefault(); if (!busy) finish(null); });
    d.append(el("h3", { text: title }), ...content.filter(Boolean) as (Node | string)[], msg, bar);
    document.body.append(d);
    d.showModal();
  });
}

