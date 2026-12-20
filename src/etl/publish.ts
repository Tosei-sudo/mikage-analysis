// Web ツールの公開（空間 ETL。tsudo 2026-12-20「動作確認後、ブラウザから直接公開したい」）。
//
// このツールで ArcGIS に書き込むのは、このファイルだけ（「読むだけ」の決まりの例外。README の「読むだけ」と
// tests/unit/readonly.test.ts）。書くのは次の 3 つだけで、どれも公開の窓の「公開する」を押したときだけ動く:
//   1. サービス定義（.sd。MIKAGE が ArcGIS Pro で作ったもの）をフェデレーションしたサーバーの
//      System/PublishingTools/GPServer/uploads/upload へ上げる
//   2. 同じサーバーの Publish Service Definition（submitJob）で Web ツールとして公開する（ポータルのアイテムもできる）
//   3. ポータルのアイテムを選んだグループに共有する（sharing/rest/content/users/<所有者>/items/<ID>/share）
// ほかはサーバー・ポータルの情報を読むだけ（フェデレーションしたサーバー・フォルダ・グループ・同じ名前のサービスの有無・ジョブの様子）。
//
// トークンは MIKAGE がこのページ用に出したもの（mikage/etl/portal。統合 Windows 認証のポータル）か、貼り付けたもの（SAML など）。
// フォームの中に入れ（URL には入れない）、このページのメモリにだけ置く。ポータルとサーバーの CORS の許可（このページのオリジン）が要る。

/** 公開に使うポータルとトークン。 */
export interface Session {
  portal: string;
  token: string;
  user: string;
  /** トークンの期限（ms。0 は不明）。 */
  expires: number;
}

/** 公開の途中で断られた・届かなかったとき（理由は利用者の言葉で）。 */
export class PublishError extends Error {
  code: number;
  constructor(message: string, code = 0) {
    super(message);
    this.code = code;
  }
}

/** フェデレーションしたサーバー（ポータルの portals/self/servers）。 */
export interface Server {
  id: string;
  name: string;
  url: string;
  role: string;
  func: string;
  hosted: boolean;
}

export interface Group {
  id: string;
  title: string;
}

/** 使う fetch（テストで差し替える）。 */
export let fetcher: typeof fetch = (...a) => fetch(...a);
export function useFetch(f: typeof fetch): void {
  fetcher = f;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const trim = (u: string) => u.replace(/\/+$/, "");

/** ArcGIS REST の答えの JSON（error があれば PublishError）。form は x-www-form-urlencoded、FormData はそのまま。 */
async function call(url: string, body: Record<string, string> | FormData, s: Session | null, what: string): Promise<Record<string, unknown>> {
  let data: URLSearchParams | FormData;
  if (body instanceof FormData) {
    data = body;
    data.set("f", "json");
    if (s?.token) data.set("token", s.token);
  } else {
    data = new URLSearchParams({ ...body, f: "json" });
    if (s?.token) data.set("token", s.token);
  }
  let res: Response;
  try {
    res = await fetcher(url, { method: "POST", body: data, cache: "no-store", credentials: "omit" });
  } catch {
    throw new PublishError(`${what}: ${new URL(url).host} に接続不可（このページのオリジンの CORS の許可か、ネットワーク）`);
  }
  const text = await res.text();
  let v: Record<string, unknown>;
  try {
    v = JSON.parse(text);
  } catch {
    throw new PublishError(`${what}: 応答が JSON 以外（HTTP ${res.status}${res.status === 401 || res.status === 403 ? "。サインインか権限が必要" : ""}）`, res.status);
  }
  const err = v && typeof v === "object" ? (v.error as { code?: number; message?: string; details?: unknown } | undefined) : undefined;
  if (err) {
    const details = Array.isArray(err.details) ? err.details.filter((x) => typeof x === "string" && x) : [];
    const code = Number(err.code) || res.status;
    const why = code === 498 ? "トークンが無効か期限切れ" : code === 499 ? "トークンが必要" : code === 403 ? "権限なし" : "";
    throw new PublishError(`${what}: ${err.message || "エラー"}${details.length ? `（${details.join(" / ")}）` : ""}${why ? `（${why}）` : ""}`, code);
  }
  return v;
}

// ---- 読む（公開の窓を開いたとき） -------------------------------------------------------------------------

/** ポータルの利用者（名前とグループ）。 */
export async function whoAmI(s: Session): Promise<{ user: string; groups: Group[]; privileges: string[] }> {
  const v = await call(`${trim(s.portal)}/sharing/rest/community/self`, {}, s, "ポータルの利用者");
  const user = typeof v.username === "string" ? v.username : s.user;
  let groups = Array.isArray(v.groups) ? v.groups : null;
  if (!groups && user) {
    const me = await call(`${trim(s.portal)}/sharing/rest/community/users/${encodeURIComponent(user)}`, {}, s, "ポータルの利用者");
    groups = Array.isArray(me.groups) ? me.groups : [];
  }
  const out = (groups ?? [])
    .filter((g): g is { id: string; title: string } => Boolean(g) && typeof (g as Group).id === "string")
    .map((g) => ({ id: g.id, title: String(g.title ?? g.id) }))
    .sort((a, b) => a.title.localeCompare(b.title, "ja"));
  const privileges = Array.isArray(v.privileges) ? v.privileges.filter((x): x is string => typeof x === "string") : [];
  if (!user) throw new PublishError("ポータルの利用者: サインインしていない（トークンなし）");
  return { user, groups: out, privileges };
}

/** Web ツールを公開できる権限（ポータルの「サーバー サービスの公開」）。権限の一覧がなければ分からない（null）。 */
export function canPublish(privileges: string[]): boolean | null {
  if (!privileges.length) return null;
  return privileges.includes("portal:publisher:publishServerGPServices") || privileges.includes("portal:publisher:publishServerServices")
    || privileges.includes("portal:admin:publishServerServices");
}

/** フェデレーションしたサーバー（Web ツールを置けるもの: 汎用のサーバーを先に）。 */
export async function federatedServers(s: Session): Promise<Server[]> {
  const v = await call(`${trim(s.portal)}/sharing/rest/portals/self/servers`, {}, s, "フェデレーションしたサーバー");
  const list = Array.isArray(v.servers) ? v.servers : [];
  const out: Server[] = list
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && typeof (x as { url?: unknown }).url === "string")
    .filter((x) => !x.serverType || String(x.serverType).toUpperCase() === "ARCGIS")
    .map((x) => ({
      id: String(x.id ?? ""), name: String(x.name ?? x.url), url: trim(String(x.url)), role: String(x.serverRole ?? ""),
      func: String(x.serverFunction ?? ""), hosted: x.isHosted === true || String(x.serverRole ?? "") === "HOSTING_SERVER",
    }));
  // 汎用（serverFunction が空）を先に、その中ではホスティング サーバーを先に
  return out.sort((a, b) => Number(Boolean(a.func)) - Number(Boolean(b.func)) || Number(b.hosted) - Number(a.hosted));
}

/** サーバーのフォルダ（System・Utilities は除く）。 */
export async function serverFolders(s: Session, server: string): Promise<string[]> {
  const v = await call(`${trim(server)}/rest/services`, {}, s, "サーバーのフォルダ");
  return (Array.isArray(v.folders) ? v.folders : []).filter((f): f is string => typeof f === "string" && !/^(System|Utilities)$/i.test(f));
}

/** サーバーの版（11.3 など。分からなければ 0）。 */
export async function serverVersion(s: Session, server: string): Promise<number> {
  try {
    const v = await call(`${trim(server)}/rest/info`, {}, s, "サーバーの情報");
    return Number(v.currentVersion) || 0;
  } catch {
    return 0;
  }
}

/** Web ツールの URL（フォルダが空ならルート）。 */
export function toolUrl(server: string, folder: string, name: string): string {
  return `${trim(server)}/rest/services/${folder ? `${encodeURIComponent(folder)}/` : ""}${encodeURIComponent(name)}/GPServer`;
}

/** 同じ名前の Web ツールがもうあるか（あれば上書きになる）。 */
export async function toolExists(s: Session, server: string, folder: string, name: string): Promise<boolean> {
  try {
    const v = await call(toolUrl(server, folder, name), {}, s, "同じ名前の Web ツール");
    return Array.isArray(v.tasks) || typeof v.executionType === "string";
  } catch (e) {
    if (e instanceof PublishError && (e.code === 498 || e.code === 499)) throw e;
    return false;
  }
}

// ---- 書く（公開する） -----------------------------------------------------------------------------------

const PUBLISHING = (server: string) => `${trim(server)}/rest/services/System/PublishingTools/GPServer`;
const TASK = "Publish%20Service%20Definition";

/** 1. .sd をサーバーへ上げる（答えはアップロードしたものの ID）。 */
export async function uploadSd(s: Session, server: string, sd: Blob, fileName: string): Promise<string> {
  const form = new FormData();
  form.set("file", sd, fileName);
  form.set("description", "MIKAGE 空間 ETL の Web ツール");
  const v = await call(`${PUBLISHING(server)}/uploads/upload`, form, s, ".sd のアップロード");
  const item = v.item as { itemID?: string } | undefined;
  if (!v.success || !item?.itemID) throw new PublishError(".sd のアップロード: サーバーの答えにアップロードの ID がない");
  return item.itemID;
}

export type JobState = "esriJobNew" | "esriJobSubmitted" | "esriJobWaiting" | "esriJobExecuting" | "esriJobSucceeded" | "esriJobFailed"
  | "esriJobTimedOut" | "esriJobCancelling" | "esriJobCancelled";

export interface PublishResult {
  /** Web ツールの REST の URL（サーバーの答え。なければ組み立てた URL）。 */
  url: string;
  messages: string[];
}

/**
 * 2. Publish Service Definition で公開して終わりまで待つ。overwrite: 同じ名前のサービスがある（11.5 からは in_publish_options の
 * overwrite も付ける。11.3 は .sd の種類 Replacement で上書きになる: MIKAGE が .sd を作るときに決める）。
 */
export async function publishSd(s: Session, server: string, itemId: string, opt: { overwrite: boolean; version: number; expectedUrl: string },
  onState: (state: string, messages: string[]) => void = () => {}, waitMs = 2000): Promise<PublishResult> {
  const form: Record<string, string> = { in_sdp_id: itemId, in_config_overwrite: "" };
  if (opt.overwrite && opt.version >= 11.5) form.in_publish_options = JSON.stringify({ overwrite: true });
  const v = await call(`${PUBLISHING(server)}/${TASK}/submitJob`, form, s, "公開");
  const jobId = typeof v.jobId === "string" ? v.jobId : "";
  if (!jobId) throw new PublishError("公開: サーバーの答えにジョブの ID がない");
  for (let i = 0; ; i++) {
    await sleep(i === 0 ? Math.min(500, waitMs) : waitMs);
    const j = await call(`${PUBLISHING(server)}/${TASK}/jobs/${encodeURIComponent(jobId)}`, { returnMessages: "true" }, s, "公開の様子");
    const state = String(j.jobStatus ?? "");
    const messages = (Array.isArray(j.messages) ? j.messages : [])
      .map((m) => (m && typeof m === "object" ? String((m as { description?: unknown }).description ?? "") : ""))
      .filter(Boolean);
    onState(state, messages);
    if (state === "esriJobSucceeded") {
      let url = opt.expectedUrl;
      try {
        const r = await call(`${PUBLISHING(server)}/${TASK}/jobs/${encodeURIComponent(jobId)}/results/out_rest_svc_url`, {}, s, "公開の結果");
        if (typeof r.value === "string" && r.value) url = r.value;
      } catch { /* 組み立てた URL のまま */ }
      return { url: trim(url), messages };
    }
    if (state === "esriJobFailed" || state === "esriJobTimedOut" || state === "esriJobCancelled") {
      const last = messages.filter((m) => !/^(Submitted|Executing|Start Time|Running script|Failed at|Succeeded at)/i.test(m)).slice(-4);
      throw new PublishError(`公開に失敗（${state === "esriJobTimedOut" ? "時間切れ" : state === "esriJobCancelled" ? "取り消し" : "失敗"}）${last.length ? `: ${last.join(" / ")}` : ""}`);
    }
    if (i > 900) throw new PublishError("公開が 30 分たっても終わらない（サーバーの Manager でジョブを確認）");
  }
}

/** URL をそろえる（http/https・大文字小文字・末尾の / を除く）。 */
const sameUrl = (a: string, b: string) => trim(a).replace(/^https?:/i, "").toLowerCase() === trim(b).replace(/^https?:/i, "").toLowerCase();

/** 公開でできたポータルのアイテム（URL で探す。ポータルの検索に載るまで少し待つ）。見つからなければ null。 */
export async function findItem(s: Session, url: string, user: string, tries = 8, waitMs = 2500): Promise<{ id: string; owner: string; title: string } | null> {
  for (let i = 0; i < tries; i++) {
    const v = await call(`${trim(s.portal)}/sharing/rest/search`, {
      q: `owner:"${user.replace(/"/g, "")}" AND type:"Geoprocessing Service"`, sortField: "modified", sortOrder: "desc", num: "100",
    }, s, "ポータルのアイテム");
    const hit = (Array.isArray(v.results) ? v.results : []).find((x) => x && typeof x === "object" && typeof (x as { url?: unknown }).url === "string"
      && sameUrl((x as { url: string }).url, url)) as { id: string; owner: string; title: string } | undefined;
    if (hit) return { id: hit.id, owner: hit.owner || user, title: hit.title };
    if (i < tries - 1) await sleep(waitMs);
  }
  return null;
}

/** 3. アイテムをグループに共有する（答えは共有できなかったグループ）。 */
export async function shareItem(s: Session, item: { id: string; owner: string }, groups: string[]): Promise<string[]> {
  if (!groups.length) return [];
  const v = await call(`${trim(s.portal)}/sharing/rest/content/users/${encodeURIComponent(item.owner)}/items/${encodeURIComponent(item.id)}/share`, {
    groups: groups.join(","),
  }, s, "グループへの共有");
  return Array.isArray(v.notSharedWith) ? v.notSharedWith.filter((x): x is string => typeof x === "string") : [];
}

/** ポータルのアイテムのページ。 */
export const itemPage = (portal: string, id: string) => `${trim(portal)}/home/item.html?id=${encodeURIComponent(id)}`;
