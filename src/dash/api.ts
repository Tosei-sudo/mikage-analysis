// ダッシュボードの窓口。MIKAGE から開いたときは MIKAGE（mikage/dashboards/…。QGIS_SKYWATCH の mikage/core/dashboards.py）が
// 表 TBL_DASHBOARD を読み書きする（このツールは ArcGIS へ query しか送らない）。
// 設定ファイルを開いて使うときは、共有のダッシュボードを query で読んで見るだけ。
import { MIKAGE_GONE, canShowOnMap, refusals, servedByMikage } from "../core/mikage";
import { esri } from "../core/esri";
import { S } from "../core/data";
import { type DashItem, type Layout, parseLayout } from "./model";
import { type Comment, type NewComment, viewStateFrom } from "./comments";
import type { Board } from "./impact";
import type { Asked, Publishing } from "./review";
import type { Past } from "./revisions";
import type { Member } from "./sharing";
import type { Draft, SharedBook, SharedItem } from "./shared";

/** 頼みが通らなかったとき（MIKAGE の理由をそのまま。id は MIKAGE のエラーの番号: E301 ほかの人が先に変更・E302 ほかの人が削除済み）。 */
export class DashError extends Error {
  constructor(message: string, readonly id = "") {
    super(message);
  }
}

export interface Listing {
  /** 表が使えるか（設定ファイルに dashboards があるか）。 */
  ready: boolean;
  why: string;
  /** サインインのユーザー名（自分のものを見分ける）。 */
  user: string;
  items: DashItem[];
  /** 見るだけ（設定ファイルを開いて使うとき）。 */
  readOnly: boolean;
  /** コメント・変更履歴の表があるか（前の MIKAGE は言わない = なし）。 */
  comments?: boolean;
  revisions?: boolean;
  /** 共有の相手を選べるか（表に SHARED_WITH の列があるか）。 */
  sharing?: boolean;
  /** ほかの人のダッシュボードの作成者も変えられるか（担当「管理者」）。 */
  administers?: boolean;
  /** 「承認してから公開」を選べるか（表に公開の列があるか。review.ts）。 */
  reviews?: boolean;
  /** 一覧に出せなかったものの理由。 */
  note?: string;
  /** 共通の指標の表があるか。 */
  metrics?: boolean;
}

const BASE = "mikage/dashboards/";

async function call<T>(path: string, body?: unknown, keepalive = false): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store", keepalive });
  } catch {
    throw new DashError(MIKAGE_GONE);
  }
  const text = await res.text();
  let value: unknown = null;
  try {
    value = JSON.parse(text);
  } catch { /* JSON 以外の答え */ }
  const { message, id } = (value as { error?: { message?: string; id?: string } } | null)?.error ?? {};
  if (!res.ok && message) refusals.add(message);
  if (res.status === 404) throw new DashError(message && message !== "ない" ? message : MIKAGE_GONE);
  if (!res.ok) throw new DashError(message || `MIKAGE から応答なし（${res.status}）`, id);
  return value as T;
}

/** MIKAGE の答えの 1 件（構成は読み直す）。 */
function itemOf(v: DashItem, problems: string[] = []): DashItem {
  return v.layout === undefined ? v : { ...v, layout: parseLayout(v.layout, problems) };
}

// ---- 設定ファイルを開いて使うとき（見るだけ） -----------------------------------------------------------

const FIELDS = { id: "DASHBOARD_ID", title: "TITLE", description: "DESCRIPTION", layout: "LAYOUT", owner: "OWNER_USER", shared: "SHARED", revision: "REVISION" };
const METRIC_FIELDS = {
  id: "METRIC_ID", revision: "REVISION", kind: "ITEM_KIND", name: "METRIC_NAME", source: "SOURCE_ID", definition: "DEFINITION", key: "KEY_COLUMN", time: "TIME_COLUMN",
  unit: "UNIT_NAME", digits: "DECIMAL_PLACES", note: "DESCRIPTION", status: "STATUS", reason: "REASON", user: "SAVED_USER", at: "SAVED_AT",
};

function fileSource<F extends Record<string, string>>(setting: string, names: F): { url: string; fields: F } | null {
  const raw = S.cfg?.raw?.[setting];
  const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const url = typeof raw === "string" ? raw : isObj(raw) && typeof raw.url === "string" ? raw.url : "";
  if (!/^https?:\/\/.+\/(FeatureServer|MapServer)\/\d+\/?$/i.test(url.split("?")[0])) return null;
  const fields: Record<string, string> = { ...names };
  if (isObj(raw) && isObj(raw.fields)) for (const k of Object.keys(fields)) if (typeof raw.fields[k] === "string") fields[k] = raw.fields[k] as string;
  return { url: url.split("?")[0].replace(/\/+$/, ""), fields: fields as F };
}

async function fileRows(where: string, withLayout: boolean): Promise<DashItem[]> {
  const src = fileSource("dashboards", FIELDS);
  if (!src) return [];
  const f = src.fields;
  const out = [f.id, f.title, f.description, f.owner, f.shared, f.revision, ...(withLayout ? [f.layout] : [])];
  const info = (await esri(src.url, {})) as { fields?: { name: string }[]; editFieldsInfo?: { editDateField?: string } };
  const have = new Set((info.fields ?? []).map((x) => x.name.toUpperCase()));
  const edited = info.editFieldsInfo?.editDateField ?? "";
  const fields = [...out, edited].filter((n) => n && have.has(n.toUpperCase()));
  const got = (await esri(`${src.url}/query`, { where, outFields: fields.join(","), returnGeometry: "false", resultRecordCount: "2000" })) as { features?: { attributes: Record<string, unknown> }[] };
  const items = new Map<string, DashItem>();
  for (const { attributes: a } of got.features ?? []) {
    const id = String(a[f.id] ?? "");
    if (!id) continue;
    let layout: Layout | undefined;
    if (withLayout) {
      try {
        layout = parseLayout(JSON.parse(String(a[f.layout] ?? "")));
      } catch {
        layout = parseLayout(null);
      }
    }
    const updated = typeof a[edited] === "number" ? (a[edited] as number) : null;
    const prev = items.get(id);
    if (prev && (prev.updated ?? 0) >= (updated ?? 0)) continue;
    items.set(id, {
      id, title: String(a[f.title] ?? id), description: String(a[f.description] ?? ""), owner: String(a[f.owner] ?? ""),
      shared: a[f.shared] !== 0, revision: typeof a[f.revision] === "number" ? (a[f.revision] as number) : 0, updated, mine: false, role: "", members: [],
      ...(layout ? { layout } : {}),
    });
  }
  return [...items.values()].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
}

const quote = (s: string) => `'${s.replace(/'/g, "''")}'`;

// ---- 窓口 ---------------------------------------------------------------------------------------

/** 一覧（自分のもの・共有のもの。構成なし）。 */
export async function list(): Promise<Listing> {
  if (servedByMikage()) {
    const v = await call<Omit<Listing, "readOnly">>("list");
    return { ...v, items: v.items.map((x) => itemOf(x)), readOnly: false };
  }
  const src = fileSource("dashboards", FIELDS);
  if (!src) return { ready: false, why: "設定ファイルに dashboards（ダッシュボードの表）なし", user: "", items: [], readOnly: true };
  const f = src.fields;
  return { ready: true, why: "", user: "", items: await fileRows(`${f.shared} <> 0 OR ${f.shared} IS NULL`, false), readOnly: true, metrics: Boolean(fileSource("dashboardMetrics", METRIC_FIELDS)) };
}

/** 全ダッシュボードを構成つきで（共通の指標を使っているところ・影響範囲の確認）。ほかの人の「自分だけ」のものは題なし（hidden。作成者と件数だけを出す）。 */
export async function layouts(): Promise<Board[]> {
  const boards = (items: (DashItem & { hidden?: boolean })[]): Board[] =>
    items.map((x) => ({ id: x.id, title: x.title, owner: x.owner, mine: x.mine, layout: x.layout ?? parseLayout(null), ...(x.hidden ? { hidden: true } : {}) }));
  if (servedByMikage()) return boards((await call<{ items: (DashItem & { hidden?: boolean })[] }>("layouts")).items.map((x) => itemOf(x)));
  const src = fileSource("dashboards", FIELDS);
  if (!src) return [];
  const f = src.fields;
  return boards(await fileRows(`${f.shared} <> 0 OR ${f.shared} IS NULL`, true));
}

/** 1 件（構成つき）。problems に読めなかったところ。 */
export async function one(id: string, problems: string[] = []): Promise<DashItem> {
  if (servedByMikage()) {
    const v = await call<{ item: DashItem }>(`one?id=${encodeURIComponent(id)}`);
    return itemOf(v.item, problems);
  }
  const src = fileSource("dashboards", FIELDS);
  if (!src) throw new DashError("設定ファイルに dashboards（ダッシュボードの表）なし");
  const got = await fileRows(`${src.fields.id} = ${quote(id)}`, true);
  if (!got.length) throw new DashError(`ダッシュボード ${id} なし（削除済みか ID の誤り）`);
  return got[0];
}

/** 新しい行の ID（MIKAGE の core/dashboard_text.py の new_id と同じ形: ダッシュボードは DB-、コメントは DC- と 8 文字）。 */
export function newDashId(head = "DB-"): string {
  const letters = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
  return head + [...crypto.getRandomValues(new Uint8Array(8))].map((n) => letters[n & 31]).join("");
}

export interface SaveRequest {
  /** なければ新しいダッシュボード。 */
  id?: string;
  /**
   * 新しいダッシュボードに付ける ID。答えが届かず保存し直すときも同じ ID で頼む
   * （前の頼みがサーバーに届いていれば、MIKAGE は 2 つ目を作らずにそれを書き直す）。
   */
  newId?: string;
  title: string;
  description: string;
  shared: boolean;
  layout: Layout;
  /** 読んだときの版（ほかの人が先に保存していれば断られる）。 */
  revision?: number;
  /** 変更履歴に残す変更点（revisions.ts の describeChanges。1 行に 1 つ）。 */
  changes?: string;
}

/** 保存（MIKAGE が書く。作成者と「編集できる」相手のみ）。note は変更履歴に残せなかった理由（"" は残した・表なし）。 */
export async function save(req: SaveRequest): Promise<{ item: DashItem; note: string }> {
  if (!servedByMikage()) throw new DashError("保存は MIKAGE から開いたときのみ可能");
  const v = await call<{ item: DashItem; note?: string }>("save", req);
  return { item: itemOf(v.item), note: v.note ?? "" };
}

/** 削除（作成者のみ。コメントと変更履歴も）。答えは、消せなかったコメント・変更履歴の理由（"" はなし）。 */
export async function remove(id: string, revision?: number): Promise<string> {
  if (!servedByMikage()) throw new DashError("削除は MIKAGE から開いたときのみ可能");
  return (await call<{ deleted: string; note?: string }>("delete", revision === undefined ? { id } : { id, revision })).note ?? "";
}

/** 共有の相手と「全員の一覧に表示」を変える（作成者のみ）。保存と数えない（版は上がらず、編集中の人の保存を妨げない）。答えは構成なし。 */
export const share = async (id: string, to: { members?: Member[]; shared: boolean }): Promise<DashItem> => (await call<{ item: DashItem }>("share", { id, ...to })).item;
/** 作成者を変える（作成者か担当「管理者」）。前の作成者は「編集できる」相手に残る。答えは構成なし。 */
export const handOver = async (id: string, owner: string): Promise<DashItem> => (await call<{ item: DashItem }>("owner", { id, owner })).item;

// ---- 承認してから公開（MIKAGE から開いたときのみ。決まりは review.ts と MIKAGE の core/dashboard_review.py） --------------

/** 公開の仕方を変える（作成者のみ）。答えは構成なし。 */
export const publishHow = async (id: string, publishing: Publishing): Promise<DashItem> => (await call<{ item: DashItem }>("mode", { id, publishing })).item;
/** 確認用の公開を申請する・申請を取り消す・差し戻す（note は申請のメモ・差し戻しの理由）。答えは確認用（構成なし）。 */
export const askReview = async (id: string, revision: number, note: string): Promise<DashItem> => (await call<{ item: DashItem }>("ask", { id, revision, note })).item;
export const unaskReview = async (id: string): Promise<DashItem> => (await call<{ item: DashItem }>("unask", { id })).item;
export const sendBack = async (id: string, revision: number, note: string): Promise<DashItem> => (await call<{ item: DashItem }>("return", { id, revision, note })).item;
/** 確認用を公開中に写す（承認して。alone は作成者が承認なしで）。revision・published は、見ていた確認用と公開中の版。答えは公開中（構成つき）。 */
export async function publish(id: string, revision: number, published: number, changes: string, alone = false): Promise<{ item: DashItem; note: string }> {
  const v = await call<{ item: DashItem; note?: string }>("publish", { id, revision, published, changes, ...(alone ? { alone } : {}) });
  return { item: itemOf(v.item), note: v.note ?? "" };
}
/** 公開中を前の版に戻す（承認済みだった版なので、すぐ反映）。 */
export async function restore(id: string, revision: number, version: number, changes: string): Promise<{ item: DashItem; note: string }> {
  const v = await call<{ item: DashItem; note?: string }>("restore", { id, revision, version, changes });
  return { item: itemOf(v.item), note: v.note ?? "" };
}

// ---- コメント・変更履歴（MIKAGE から開いたときのみ。決まりは comments.ts・revisions.ts） ----------------------------

/** コメントの窓口はどれも、終わったあとのダッシュボードのコメント（古い順）を返す。 */
const talk = async (path: string, body?: unknown): Promise<Comment[]> => (await call<{ items: Comment[] }>(path, body)).items.map((c) => ({ ...c, state: viewStateFrom(c.state) }));
export const comments = (id: string): Promise<Comment[]> => talk(`comments?id=${encodeURIComponent(id)}`);

/** 書けたか分からないコメントの ID（所と文ごと）。 */
const unsure = new Map<string, string>();
/**
 * コメントを書く。答えが届かず書き直しても 2 つにならないよう、書けるまで同じ所・同じ文は同じ ID で頼む。
 * 所か文が違えば別のコメント（前のものは届いているかもしれないので、同じ ID では捨てられる）。
 */
export async function addComment(dashboard: string, c: NewComment): Promise<Comment[]> {
  const key = JSON.stringify([dashboard, c.parent, c.panel, c.body]);
  const newId = unsure.get(key) ?? newDashId("DC-");
  unsure.set(key, newId);
  const got = await talk("comment", { dashboard, newId, ...c });
  unsure.delete(key);
  return got;
}
export const resolveComment = (dashboard: string, id: string, done: boolean): Promise<Comment[]> => talk("comment-done", { dashboard, id, done });
export const deleteComment = (dashboard: string, id: string): Promise<Comment[]> => talk("comment-delete", { dashboard, id });

/** 変更履歴（新しい順。構成なし）。 */
export const revisions = async (id: string): Promise<Past[]> => (await call<{ items: Past[] }>(`revisions?id=${encodeURIComponent(id)}`)).items;
/** 1 つの版（構成つき）。 */
export async function revision(id: string, n: number, problems: string[] = []): Promise<Past & { description: string; layout: Layout }> {
  const { item } = await call<{ item: Past & { description: string; layout: unknown } }>(`revision?id=${encodeURIComponent(id)}&revision=${n}`);
  return { ...item, layout: parseLayout(item.layout, problems) };
}

// ---- 編集中の人（MIKAGE から開いたときのみ。決まりは together.ts） ----------------------------------------------

export interface Told {
  /** ほかに編集中の人（1 人 1 件、早い順。mine は自分の別の画面。表がなければ空）。 */
  editors: { user: string; mine: boolean; since: number }[];
  /** 今保存してある版と、その保存をした人・時刻（gone: 削除済み）。 */
  revision?: number;
  updated?: number | null;
  updatedBy?: string;
  gone?: boolean;
}
/** 今保存してある版（見ている画面が新しい版に気付くため。構成は読まないので軽い）。asked は確認用の申請。 */
export type Version = Omit<Told, "editors"> & { asked?: Asked | null };
export const version = (id: string): Promise<Version> => call<Version>(`version?id=${encodeURIComponent(id)}`);
/** この画面（windowId）が編集中と伝え（on が false は編集を終えた）、ほかに編集中の人と今の版を聞く。 */
export const editing = (dashboard: string, windowId: string, on = true): Promise<Told> => call<Told>("editing", { dashboard, window: windowId, on }, !on);

// ---- 共通の指標（決まりは shared.ts。足す・変える・廃止は MIKAGE が書く: core/dashboard_metrics.py） --------------------------------

/** 今の定義（廃止したものも）。 */
export async function metrics(): Promise<SharedBook> {
  if (servedByMikage()) return call<SharedBook>("metrics");
  const src = fileSource("dashboardMetrics", METRIC_FIELDS);
  if (!src) throw new DashError("設定ファイルに dashboardMetrics（共通の指標の表）なし");
  const f = src.fields;
  const got = (await esri(`${src.url}/query`, { where: "1=1", outFields: "*", returnGeometry: "false", orderByFields: `${f.id}, ${f.revision} DESC` })) as { features?: { attributes: Record<string, unknown> }[] };
  const items = new Map<string, SharedItem>();
  for (const { attributes: a } of got.features ?? []) {
    const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
    const [id, kind] = [text(a[f.id]), text(a[f.kind])];
    if (!id || items.has(id) || (kind !== "データ" && kind !== "指標")) continue;
    let definition: { text?: unknown } | null = null;
    try {
      definition = JSON.parse(text(a[f.definition])) as { text?: unknown } | null;
    } catch { /* 読めない定義は飛ばす（ダッシュボードの控えで計算する） */ }
    if (typeof definition?.text !== "string") continue;
    items.set(id, {
      id, revision: Number(a[f.revision]) || 0, kind: kind === "データ" ? "data" : "metric", name: text(a[f.name]), source: text(a[f.source]), text: definition.text,
      key: text(a[f.key]), time: text(a[f.time]), unit: text(a[f.unit]), digits: typeof a[f.digits] === "number" ? (a[f.digits] as number) : null, note: text(a[f.note]),
      retired: text(a[f.status]) === "廃止", reason: text(a[f.reason]), user: text(a[f.user]), at: typeof a[f.at] === "number" ? (a[f.at] as number) : null,
    });
  }
  return { canEdit: false, items: [...items.values()] };
}
/** 1 つの定義の変更履歴（新しい順）。 */
export const metricHistory = async (id: string): Promise<SharedItem[]> => (await call<{ items: SharedItem[] }>(`metric-history?id=${encodeURIComponent(id)}`)).items;
/** 足す・変える・廃止にする（担当「管理者」のみ。全部か、なし）。答えは、今の定義の全部。 */
export const saveMetrics = (items: (Draft & { newId?: string })[]): Promise<SharedBook> => call<SharedBook>("metric-save", { items });

/** 記録の形（WKT・緯度経度）を MIKAGE（QGIS）の地図に出して寄せる（MIKAGE から開いたときのみ）。 */
export async function showOnMap(title: string, shapes: string[]): Promise<{ message: string; shown: number }> {
  if (!canShowOnMap()) throw new DashError("MIKAGE の地図で見るのは、MIKAGE（QGIS）から開いたときのみ可能");
  return call<{ message: string; shown: number }>("show", { title, shapes });
}
