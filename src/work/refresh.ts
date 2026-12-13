// 作業データを最新にする（「最新にする」）: 変わった行だけを読み直す。
// - レイヤーが編集の日時の列（editFieldsInfo.editDateField）を言えば、その日時が前に読んだときより後の行だけを読み、
//   今ある OBJECTID の一覧（returnIdsOnly）にない行は消す
// - 言わない・列が変わった表は、まるごと読み直す
// 読み込み条件は、作業データを作ったときのもの。
import { AnalysisError } from "../sql/engine";
import { type Client, type Table, readEsri } from "../sql/esri-read";
import { base } from "../sql/plan";
import { SHAPE } from "../sql/text";
import type { Work, WorkTable } from "./store";

/** 前に読んだ時刻から、さかのぼって読む幅（サーバーの時刻のずれ・時間帯の違いを含める）。 */
export const MARGIN_MS = 2 * 86_400_000;

export interface Refreshed {
  name: string;
  /** whole: まるごと読み直した。changed: 変わった行だけ。 */
  how: "whole" | "changed";
  /** 読み直した行（変わった行、まるごとならすべて）。 */
  read: number;
  /** 消えた行。 */
  removed: number;
  rows: number;
}

export const tableOfWork = (t: WorkTable): Table => ({
  name: t.name, title: t.title, kind: t.kind, url: t.url, where: t.where, roles: t.roles, spatial: Boolean(t.info.geometryType), columns: [],
});

const pad = (n: number) => String(n).padStart(2, "0");
/** Esri の日時の書き方（UTC）。 */
export function utcTimestamp(ms: number): string {
  const d = new Date(ms);
  return `TIMESTAMP '${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}'`;
}

const sameColumns = (a: { name: string }[], b: { name: string }[]) => a.length === b.length && a.every((c, i) => c.name === b[i].name);

/** 1 つの表を最新に（client はサーバーに聞くもの: ignoreWork）。新しい WorkTable と、したこと。 */
export async function refreshTable(client: Client, t: WorkTable, opt: { limit: number; cancelled?: () => boolean; now?: number }): Promise<[WorkTable, Refreshed]> {
  const started = opt.now ?? Date.now();
  const info = await client.layer(t.url, true);
  const table = tableOfWork(t);
  const shape = t.columns.some((c) => c.name.toUpperCase() === SHAPE);
  const oid = info.objectIdField;
  const editField = typeof info.raw.editFieldsInfo?.editDateField === "string" ? info.raw.editFieldsInfo.editDateField as string : "";
  const oidAt = t.columns.findIndex((c) => c.name === oid);
  const known = editField && info.fieldTypes.has(editField) && oidAt >= 0;
  const whole = async (): Promise<[WorkTable, Refreshed]> => {
    const got = await readEsri(client, table, t.condition, { shape, limit: opt.limit, cancelled: opt.cancelled, cacheMinutes: 0 });
    return [{ ...t, info, columns: got.columns, rows: got.rows, readAt: started },
      { name: t.name, how: "whole", read: got.rows.length, removed: 0, rows: got.rows.length }];
  };
  if (!known) return whole();
  const clauses = base(table, t.condition);
  if (!clauses) throw new AnalysisError(`${t.name} の読み込み条件を使用できない: ${t.condition}`);
  const where = clauses.join(" AND ") || "1=1";
  const idsAnswer = await client.ask(`${t.url}/query`, { where, returnIdsOnly: "true" });
  const ids = new Set<unknown>((idsAnswer.objectIds || []).map((n: unknown) => Number(n)));
  if (ids.size > opt.limit) throw new AnalysisError(`${t.name}: 件数が上限（${opt.limit.toLocaleString("en-US")} 行）を超過`, "E_TOO_MANY");
  const since = utcTimestamp(t.readAt - MARGIN_MS);
  const got = await readEsri(client, table, t.condition, {
    shape, limit: opt.limit, cancelled: opt.cancelled, cacheMinutes: 0, pushed: [`${editField} >= ${since}`],
  });
  if (!sameColumns(got.columns, t.columns)) return whole(); // 表の列が変わった
  const changed = new Map(got.rows.map((r) => [Number(r[oidAt]), r]));
  const rows: unknown[][] = [];
  let removed = 0;
  const seen = new Set<number>();
  for (const r of t.rows) {
    const id = Number(r[oidAt]);
    if (!ids.has(id)) {
      removed++;
      continue;
    }
    seen.add(id);
    rows.push(changed.get(id) ?? r);
  }
  for (const [id, r] of changed) if (!seen.has(id) && ids.has(id)) rows.push(r);
  return [{ ...t, info, rows, readAt: started }, { name: t.name, how: "changed", read: got.rows.length, removed, rows: rows.length }];
}

/** 作業データのすべての表を最新に（読めない表があれば止める）。 */
export async function refreshWork(client: Client, w: Work, opt: { limit: number; cancelled?: () => boolean; progress?: (name: string) => void }): Promise<[Work, Refreshed[]]> {
  const tables = new Map(w.tables);
  const done: Refreshed[] = [];
  for (const t of w.tables.values()) {
    if (opt.cancelled?.()) throw new AnalysisError("取消");
    opt.progress?.(t.name);
    const [next, what] = await refreshTable(client, t, opt);
    tables.set(t.name, next);
    done.push(what);
  }
  return [{ ...w, tables }, done];
}
