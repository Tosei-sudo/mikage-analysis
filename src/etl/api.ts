// 空間 ETL の MIKAGE の窓口（MIKAGE の mikage/etl/<what>。QGIS_SKYWATCH の core/spatial_etl_jobs.py、取り決めは docs/spatial-etl.md）。
// MIKAGE が設定ファイルの ArcGIS Pro の Python で実行部を動かす（試し実行・一覧・.sd 作り）。MIKAGE が書くことはない（試しだけ）。
import { MIKAGE_GONE, refusals, windowFetch, windowJson } from "../core/mikage";
import type { FieldInfo, Pipeline, Problem } from "./model";

/** 窓口が断ったとき（MIKAGE の理由のまま。組み立ての問題なら problems も）。 */
export class EtlError extends Error {
  problems: Problem[] = [];
}

const BASE = "mikage/etl/";
const fail = (m: string) => new EtlError(m);

/** POST の頼み（断られたときの理由は windowFetch と同じ読み方。組み立ての問題の 400 は problems も拾う）。 */
async function post<T>(what: string, body: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + what, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, cache: "no-store" });
  } catch {
    throw new EtlError(MIKAGE_GONE);
  }
  const text = await res.text();
  let v: unknown = null;
  try {
    v = JSON.parse(text);
  } catch { /* JSON でない */ }
  if (res.ok) {
    if (v === null) throw new EtlError("MIKAGE の答えが JSON でない");
    return v as T;
  }
  const refused = v as { error?: { message?: string }; problems?: Problem[] } | null;
  const message = refused?.error?.message ?? "";
  refusals.add(message);
  // 窓口のない MIKAGE
  if (res.status === 404) throw new EtlError(message && message !== "ない" ? message : MIKAGE_GONE);
  const e = new EtlError(message || (res.status === 400 ? "組み立てに直すところがある" : `MIKAGE から応答なし（${res.status}）`));
  if (Array.isArray(refused?.problems)) e.problems = refused!.problems!;
  throw e;
}

export interface Place {
  name: string;
  kind: "sde" | "folder";
}

export interface Places {
  ready: boolean;
  why: string;
  places: Place[];
  tryLimit: number;
  portal: string;
  portalWhy: string;
}

/** 使える接続・フォルダと、動かせるか（ArcGIS Pro の Python の設定）。 */
export function places(): Promise<Places> {
  return windowJson<Places>(BASE + "places", undefined, fail).then((v) => ({
    ready: Boolean(v?.ready), why: v?.why ?? "", places: Array.isArray(v?.places) ? v.places : [], tryLimit: Number(v?.tryLimit) || 500,
    portal: v?.portal ?? "", portalWhy: v?.portalWhy ?? "",
  }));
}

/** 組み立ての問題（Pro なしですぐ）。 */
export async function check(pipeline: Pipeline): Promise<Problem[]> {
  const v = await post<{ problems?: Problem[] }>("check", { pipeline });
  return Array.isArray(v?.problems) ? v.problems : [];
}

export interface Item {
  name: string;
  kind: "features" | "table" | "gdb" | "folder" | "file";
  geometry?: string;
}

export interface SourceInfo {
  fields: FieldInfo[];
  count: number;
  geometry?: string;
  wkid?: number;
}

export interface StageAnswer {
  name: string;
  warnings: string[];
  size: number;
}

export interface Progress {
  node: string;
  label: string;
  state: string;
  count?: number;
}

export interface Job<T = unknown> {
  id: string;
  what: string;
  state: "running" | "done" | "failed" | "cancelled";
  seconds?: number;
  progress?: Progress[];
  answer?: T;
  error?: string;
}

/** 仕事を始める（describe・try・stage）。答えは job の id。 */
async function start(what: "describe" | "try" | "stage", body: unknown): Promise<string> {
  const v = await post<{ job?: string }>(what, body);
  if (!v?.job) throw new EtlError("MIKAGE が仕事を受け付けない");
  return v.job;
}

export function job<T>(id: string): Promise<Job<T>> {
  return windowJson<Job<T>>(`${BASE}job?id=${encodeURIComponent(id)}`, undefined, fail);
}

export async function cancel(id: string): Promise<boolean> {
  const v = await post<{ cancelled?: boolean }>("cancel", { id });
  return Boolean(v?.cancelled);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * 仕事の終わりまで待つ（onProgress に途中の様子）。失敗・取り消しは EtlError。stop() が true になったら取り消して止める。
 */
export async function follow<T>(id: string, onProgress: (j: Job<T>) => void, stop: () => boolean = () => false): Promise<T> {
  let wait = 300;
  for (;;) {
    if (stop()) {
      await cancel(id).catch(() => false);
      throw new EtlError("取り消した");
    }
    const j = await job<T>(id);
    onProgress(j);
    if (j.state === "done") return j.answer as T;
    if (j.state === "failed") throw new EtlError(j.error || "失敗");
    if (j.state === "cancelled") throw new EtlError("取り消した");
    await sleep(wait);
    wait = Math.min(1500, wait + 200);
  }
}

/** 接続・フォルダの中の一覧（path はフォルダ・ジオデータベースの中）。 */
export async function listPlace(place: string, path = "", onProgress: (j: Job) => void = () => {}): Promise<Item[]> {
  const v = await follow<{ items?: Item[] }>(await start("describe", path ? { place, path } : { place }), onProgress);
  return Array.isArray(v?.items) ? v.items : [];
}

/** 読む部品の列・件数・形。 */
export async function describeSource(source: unknown, onProgress: (j: Job) => void = () => {}): Promise<SourceInfo> {
  return follow<SourceInfo>(await start("describe", { source }), onProgress);
}

/** 試し実行を始める（job の id）。 */
export function startTry(pipeline: Pipeline, values: Record<string, unknown>, limit?: number): Promise<string> {
  return start("try", limit ? { pipeline, values, limit } : { pipeline, values });
}

export interface ServiceSpec {
  name: string;
  folder?: string;
  summary?: string;
  tags?: string;
  sync?: boolean;
  overwrite?: boolean;
  maxUsageTime?: number;
  maxInstances?: number;
}

/** Web ツールのサービス定義（.sd）作りを始める（job の id）。試し実行が通っていない組み立ては 409。 */
export function startStage(pipeline: Pipeline, service: ServiceSpec): Promise<string> {
  return start("stage", { pipeline, service });
}

/** 終わった stage の .sd。 */
export async function sdFile(id: string): Promise<Blob> {
  const res = await windowFetch(`${BASE}sd?id=${encodeURIComponent(id)}`, undefined, fail);
  return res.blob();
}

export interface PortalAccess {
  portal: string;
  user: string;
  token: string;
  expires: number;
  why: string;
}

/** 公開先のポータルと、このページ用のトークン（MIKAGE が出せないときは why）。 */
export async function portalAccess(renew = false): Promise<PortalAccess> {
  const v = await post<Partial<PortalAccess>>("portal", { renew });
  return { portal: v?.portal ?? "", user: v?.user ?? "", token: v?.token ?? "", expires: Number(v?.expires) || 0, why: v?.why ?? "" };
}
