// 撮像依頼の台帳と、日次の計算（上限シミュレーション・撮れそうにない依頼）が読む表を、このページで読む
// （MIKAGE の ui/limit_sim_dialog.py の _load と同じもの: 依頼・出力履歴の開いた行・年間撮像上限とその年のショット・
// チームの配分とチームの木）。ArcGIS へは query とレイヤーの情報だけ。読んだものはメモリにだけ持つ。
import { esri, layerInfo } from "../core/esri.js";
import { S } from "../core/data.js";
import { lookAheadDays } from "./chances";
import { horizonDays } from "./simulate";
import type { ImagingRequest } from "./model";
import { QuotaData, quotasOf, windowOf, type HistoryRow, type ShotRow } from "./quota";
import { historyRowOf, requestOf, requestOrder, shotRowOf, teamTree, teamsOf } from "./rows";
import { sharesOf, teamKey } from "./shares";
import { exportSystemsOf, type ExportSystem } from "./systems";
import type { Day } from "./py";

/** 設定ファイルの表の読み先（core/sources.js の sourcesOf の形）。 */
interface Src {
  url: string;
  at: string;
  label: string;
  fields: Record<string, string>;
  where: string | null;
  info?: { fields?: unknown[] } | null;
  oidField?: string;
  paging?: boolean;
  pageSize?: number;
  error?: string | null;
}

/** 撮像依頼の台帳（requestStores の 1 つ）と、その表。 */
export interface RequestStore {
  /** requestStores の何番目か。 */
  index: number;
  label: string;
  requests: Src;
  history: Src | null;
  shots: Src | null;
  quotas: Src | null;
  shares: Src | null;
  groups: Src | null;
  /** 期間内1回の残りの撮像機会を見る日数（lookAheadDays。0 は見ない）。 */
  lookAhead: number;
}

const sourcesOf = (kind: string): Src[] =>
  ((S.cfg as { srcs?: Map<string, Src[]> } | null)?.srcs?.get(kind) ?? []) as Src[];

const STORE_AT = /^requestStores\[(\d+)\]/;

/** 設定ファイルの撮像依頼の台帳（URL のあるもの、設定ファイルの順）。 */
export function requestStores(): RequestStore[] {
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw ?? {};
  const given = Array.isArray(raw.requestStores) ? (raw.requestStores as unknown[]) : [];
  const lookAhead = (index: number) => {
    const v = given[index];
    return lookAheadDays(v && typeof v === "object" ? (v as Record<string, unknown>).lookAheadDays : undefined);
  };
  const of = (kind: string, index: number) => sourcesOf(kind).find((s) => STORE_AT.exec(s.at)?.[1] === String(index)) ?? null;
  return sourcesOf("TBL_IMAGING_REQUEST").flatMap((requests) => {
    const m = STORE_AT.exec(requests.at);
    if (!m) return [];
    const index = Number(m[1]);
    return [{
      index, label: requests.label || `撮像依頼の台帳 ${index + 1}`, requests,
      history: of("TBL_REQUEST_HISTORY", index), shots: of("TBL_REQUEST_SHOT", index), quotas: of("TBL_IMAGING_QUOTA", index),
      shares: of("TBL_QUOTA_SHARE", index), groups: of("TBL_REQUEST_GROUP", index), lookAhead: lookAhead(index),
    }];
  });
}

/** 設定ファイルの出力するシステム（requestExports）と、読めなかったところ。 */
export function exportSystems(): { systems: ExportSystem[]; problems: string[] } {
  const raw = (S.cfg as { raw?: Record<string, unknown> } | null)?.raw ?? {};
  const problems: string[] = [];
  const systems = "requestExports" in raw ? exportSystemsOf(raw.requestExports, problems) : [];
  return { systems, problems };
}

/** 読むのを止めた。 */
export class Stopped extends Error {}

interface Feature {
  attributes: Record<string, unknown>;
  geometry?: unknown;
}

/** where に合うすべての行（cap 件まで。geometry なら経度・緯度の形も）。 */
async function readAll(src: Src, where: string, cap: number, geometry: boolean, cancelled: () => boolean): Promise<Feature[]> {
  if (!(await layerInfo(src))) throw new Error(`${src.label || src.at} を読めない（${src.error ?? "レイヤーの情報なし"}）`);
  const w = src.where ? `(${where}) AND (${src.where})` : where;
  const oid = src.oidField ?? "OBJECTID";
  const size = src.pageSize ?? 1000;
  const shape = geometry ? { returnGeometry: "true", outSR: "4326" } : { returnGeometry: "false" };
  const out: Feature[] = [];
  const check = () => {
    if (cancelled()) throw new Stopped("止めた");
  };
  if (src.paging) {
    for (let offset = 0; out.length < cap;) {
      check();
      const n = Math.min(size, cap - out.length);
      const r = await esri(`${src.url}/query`, { where: w, outFields: "*", orderByFields: oid, resultOffset: String(offset), resultRecordCount: String(n), ...shape });
      const feats = (r.features ?? []) as Feature[];
      out.push(...feats);
      offset += feats.length;
      if (!feats.length || !(r.exceededTransferLimit || feats.length >= n)) break;
    }
  } else {
    const r = await esri(`${src.url}/query`, { where: w, returnIdsOnly: "true" });
    const ids = ((r.objectIds ?? []) as number[]).slice().sort((a, b) => a - b).slice(0, cap);
    for (let i = 0; i < ids.length; i += size) {
      check();
      const q = await esri(`${src.url}/query`, { objectIds: ids.slice(i, i + size).join(","), outFields: "*", ...shape });
      out.push(...((q.features ?? []) as Feature[]));
    }
  }
  check();
  return out;
}

const quote = (v: string) => `'${v.replace(/'/g, "''")}'`;

/** 台帳のすべての依頼（名前・ID の順）。 */
export async function readRequests(store: RequestStore, cancelled: () => boolean = () => false, where = "1=1"): Promise<ImagingRequest[]> {
  const src = store.requests;
  const feats = await readAll(src, where, 50_000, true, cancelled);
  const oid = src.oidField ?? "OBJECTID";
  return requestOrder(feats.map((x) => requestOf(x.attributes ?? {}, x.geometry, src.fields, oid)).filter((r): r is ImagingRequest => r !== null));
}

/** 出力履歴の、まだ追いかける行（採用・未判定）と繰り上げを勧める行（未撮像で、まだ繰り上げていない）。 */
export function openHistoryWhere(f: Record<string, string>): string {
  const { captured, result, boostDone } = f;
  return `((${result} = '採用' AND (${captured} = '未判定' OR ${captured} IS NULL)) OR (${captured} = '未撮像' AND (${boostDone} = 0 OR ${boostDone} IS NULL)))`;
}

async function readHistory(src: Src, where: string, cancelled: () => boolean): Promise<HistoryRow[]> {
  const feats = await readAll(src, where, 100_000, false, cancelled);
  return feats.map((x) => historyRowOf(x.attributes ?? {}, src.fields)).filter((r): r is HistoryRow => r !== null);
}

/** 依頼の ID を一度に聞く数（ショットにチームのない依頼のチーム）。 */
const IDS_PER_QUERY = 500;

/** 年間撮像上限と、days の年のショット・チームの配分・チームの木（MIKAGE の read_quota_data と同じ）。 */
export async function readQuotaData(store: RequestStore, days: [Day, Day], cancelled: () => boolean = () => false): Promise<QuotaData> {
  const out = new QuotaData();
  if (!store.quotas) return out;
  const qf = store.quotas.fields;
  const quotaRows = await readAll(store.quotas, "1=1", 10_000, false, cancelled);
  out.quotas = quotasOf(quotaRows.map((x) => x.attributes ?? {}), qf, out.problems, store.quotas.oidField ?? "OBJECTID");
  if (!out.quotas.length) return out;
  if (store.shares) {
    try {
      const rows = await readAll(store.shares, "1=1", 20_000, false, cancelled);
      out.shares = sharesOf(rows.map((x) => x.attributes ?? {}), store.shares.fields, out.problems, store.shares.oidField ?? "OBJECTID");
    } catch (e) {
      if (e instanceof Stopped) throw e;
      out.problems.push(`チームの配分の取得に失敗（チームごとの上限は使わない）: ${(e as Error).message}`);
    }
    if (out.shares.length && store.groups) {
      try {
        const rows = await readAll(store.groups, "1=1", 20_000, false, cancelled);
        teamTree(teamsOf(rows.map((x) => x.attributes ?? {}), store.groups.fields)).forEach(([g], n) => {
          out.order[teamKey(g.name)] = n;
          if (g.parent) out.parents[teamKey(g.name)] = g.parent;
        });
      } catch (e) {
        if (e instanceof Stopped) throw e;
        out.problems.push(`チームの表の取得に失敗: ${(e as Error).message}`);
      }
    }
  }
  if (!store.shots) {
    out.problems.push("撮像の範囲の表がないため、年間撮像上限は当初の消費枚数だけで数える（管理者に連絡: requestStores[].shots）");
    return out;
  }
  const windows = out.quotas.flatMap((q) => days.map((d) => windowOf(d, q.startMonth)));
  const first = windows.map((w) => w.first).sort()[0];
  const last = windows.map((w) => w.end).sort().reverse()[0];
  const sf = store.shots.fields;
  // 年の最後の日（end の前の日）まで
  const shotRows = await readAll(store.shots, `${sf.day} >= ${quote(first)} AND ${sf.day} < ${quote(last)}`, 200_000, false, cancelled);
  out.shots = shotRows.map((x) => shotRowOf(x.attributes ?? {}, sf));
  const open = out.shots.filter((s) => s.captured !== "撮像済み" && s.captured !== "未撮像");
  out.looked = Boolean(store.history);
  if (open.length && store.history) {
    const hf = store.history.fields;
    const a = open.map((s) => s.day).sort()[0];
    const b = open.map((s) => s.day).sort().reverse()[0];
    const wanted = new Set(open.map((s) => s.shotId));
    const where = `${hf.day} >= ${quote(a)} AND ${hf.day} <= ${quote(b)} AND ${hf.shotId} IS NOT NULL AND ${hf.shotId} <> ''`;
    for (const r of await readHistory(store.history, where, cancelled)) {
      if (!wanted.has(r.shotId)) continue;
      if (!out.rows.has(r.shotId)) out.rows.set(r.shotId, []);
      out.rows.get(r.shotId)!.push(r);
    }
  }
  if (out.shares.length) {
    const ids = [...new Set(out.shots.filter((s) => !s.team && s.requestId).map((s) => s.requestId))].sort();
    const f = store.requests.fields;
    try {
      for (let i = 0; i < ids.length; i += IDS_PER_QUERY) {
        const part = ids.slice(i, i + IDS_PER_QUERY);
        for (const r of await readRequests(store, cancelled, `${f.id} IN (${part.map(quote).join(",")})`)) out.requestTeams[r.id] = r.group;
      }
    } catch (e) {
      if (e instanceof Stopped) throw e;
      out.problems.push(`前からの撮像のチームの取得に失敗（未配分として数える）: ${(e as Error).message}`);
    }
  }
  return out;
}

/** 上限シミュレーションの入力（衛星と雲量はほかで読む）。 */
export interface LedgerData {
  store: RequestStore;
  requests: ImagingRequest[];
  history: HistoryRow[];
  quotas: QuotaData;
  /** 読めなかったところ（計算は続ける）。 */
  notes: string[];
  /** 読んだ時刻（ms）。 */
  at: number;
}

/** 依頼・出力履歴の開いた行・年間撮像上限（start から days 日の年）。 */
export async function readLedger(store: RequestStore, start: Day, days: number, cancelled: () => boolean = () => false): Promise<LedgerData> {
  const notes: string[] = [];
  const requests = await readRequests(store, cancelled);
  const history = store.history ? await readHistory(store.history, openHistoryWhere(store.history.fields), cancelled) : [];
  let quotas = new QuotaData();
  if (store.quotas) {
    const run = horizonDays(start, days);
    try {
      quotas = await readQuotaData(store, [run[0], run[run.length - 1]], cancelled);
    } catch (e) {
      if (e instanceof Stopped) throw e;
      notes.push(`年間撮像上限の取得に失敗: ${(e as Error).message}`);
    }
    notes.push(...quotas.problems.slice(0, 3));
  }
  return { store, requests, history, quotas, notes, at: Date.now() };
}

export type { ShotRow };
