// SPARQL の読み込み計画: 問いに出てくる名前から読む表と列を決め、件数を聞き、読む。読み方（Esri への問い合わせ・キャッシュ・
// 同じサーバーへは 4 つずつ）は SQL と同じ（sql/esri-read.ts の readEsri）。
import { rowLevelColumns } from "../core/classification";
import { type Limit, sift, tableOver } from "../core/limit";
import * as cache from "../sql/cache";
import { AnalysisError } from "../sql/engine";
import { type Client, type LayerInfo, type Table, esriColumns, readEsri } from "../sql/esri-read";
import { PAGE, ago, base, countOf, fmt } from "../sql/plan";
import { fold } from "../sql/text";
import type { Analysis, Pick } from "./query";
import { picks } from "./query";
import type { RdfTable } from "./rdf";
import { workTable } from "../work/store";

export interface SparqlRead {
  pick: Pick;
  info: LayerInfo | null;
  /** レイヤーの情報を読めなかった理由。 */
  problem: string;
  count: number | null;
  /** 足した読み込み条件（ダッシュボード: 画像カタログの直近 90 日）。 */
  condition?: string;
  /** どの行も表示の上限を超えるので、読まない（0 行とする）。 */
  over?: boolean;
}

/** 読む表を決め、レイヤーの情報と件数を聞く（表のデータは読まない）。 */
export async function prepareSparql(client: Client, a: Analysis, tables: Table[], opt: {
  conditions?: Record<string, string>; cacheMinutes?: number;
  /** 表ごとに足す読み込み条件（"" は足さない）。 */
  narrow?: (t: Table, info: LayerInfo) => string;
  /** 表示の上限（ダッシュボード）。どの行も超える表は読まない。 */
  over?: Limit | null;
} = {}): Promise<SparqlRead[]> {
  const conditions = opt.conditions ?? {};
  const minutes = opt.cacheMinutes ?? 0;
  // 属性: の名前があれば、どの表の列かをレイヤーの情報で確かめる（役割の既定の名前だけでは足りない）
  const known = new Map<Table, string[]>();
  if (a.names.attributes.size && !a.everything) {
    await Promise.all(tables.map(async (t) => {
      try {
        known.set(t, esriColumns(t, (await client.layer(t.url)).fields).map((c) => c.name));
      } catch { /* 読めない表は役割の名前だけで */ }
    }));
  }
  const columnsOf = (t: Table) => known.get(t) ?? (t.columns.length ? t.columns.map((c) => c.name) : Object.values(t.roles));
  const chosen = picks(a, tables, columnsOf);
  return Promise.all(chosen.map(async (pick): Promise<SparqlRead> => {
    if (opt.over && tableOver(opt.over, pick.table)) return { pick, info: null, problem: "", count: 0, over: true };
    let info: LayerInfo | null = null;
    let problem = "";
    let count: number | null = null;
    let condition = conditions[pick.table.name] ?? "";
    try {
      info = await client.layer(pick.table.url, true);
      condition ||= opt.narrow?.(pick.table, info) ?? "";
      const clauses = base(pick.table, condition);
      if (clauses) count = await countOf(client, pick.table, clauses, cache.stampOf(info.raw), minutes);
    } catch (e) {
      problem = (e as Error).message;
    }
    return { pick, info, problem, count, ...(condition ? { condition } : {}) };
  }));
}

/** サーバーへの要求の見込み（表ごとに ページの数）。 */
export function sparqlEstimate(reads: SparqlRead[], limit: number): number {
  let n = 0;
  for (const r of reads) {
    if (!r.info || workTable(r.pick.table)) continue;
    const page = Math.max(1, Math.min(PAGE, r.info.maxRecordCount || PAGE));
    n += r.count === null ? 1 : Math.max(1, Math.ceil(Math.min(r.count, limit) / page));
  }
  return n;
}

/** 「読み込み計画」の文。 */
export function describeSparql(a: Analysis, reads: SparqlRead[], conditions: Record<string, string> = {}, cacheMinutes = 0, limit = 100_000): string {
  const lines = ["読み込み計画（SPARQL。問いに含まれる 種類:・関係:・属性: から、読み込む表と列を決定）", ""];
  if (a.everything) lines.push(`・${a.why}のため、すべての表のすべての列を読み込み。`, "");
  if (!reads.length) lines.push("読み込む表なし（設定ファイルにない種類・関係のみ）。");
  reads.forEach((r, n) => {
    const t = r.pick.table;
    lines.push(`${n + 1}. ${t.title && t.title !== t.name ? `${t.name}（${t.title}）` : t.name}`);
    lines.push(`   読み込む理由: ${r.pick.why.join("、")}`);
    const saved = workTable(t);
    if (saved) {
      lines.push(`   作業データから読み込み: ${fmt(saved.rows.length)} 行（サーバーへの問い合わせなし）`, "");
      return;
    }
    if (!r.info) lines.push(`   レイヤーの情報の取得に失敗: ${r.problem}`);
    else {
      if (r.count !== null) lines.push(`   件数: ${fmt(r.count)} 行（サーバーの応答）${r.count > limit ? `。上限 ${fmt(limit)} 行を超過（読み込み条件での絞り込みが必要）` : ""}`);
      const where = (base(t, conditions[t.name] ?? "") ?? []).join(" AND ") || "なし（すべての行）";
      lines.push(`   サーバーへ送る WHERE: ${where}`);
      const all = esriColumns(t, r.info.fields);
      if (r.pick.fields) {
        const wanted = new Set([...r.pick.fields].map(fold));
        const cols = all.filter((c) => wanted.has(fold(c.name)) || c.oid).map((c) => c.name);
        lines.push(`   読み込む列: ${cols.length} / ${all.length}（${cols.join(", ")}）`);
      } else lines.push(`   読み込む列: すべて（${all.length}）`);
      const got = cache.age(t.url, cache.stampOf(r.info.raw), cacheMinutes);
      if (got !== null) lines.push(`   キャッシュ: ${ago(got)}に取得した結果あり（同じ問い合わせはサーバーに送信しない）`);
    }
    lines.push("");
  });
  return lines.join("\n").trimEnd() + "\n";
}

/** 表を読む（同じサーバーへは esri.ts が 4 つずつ）。読めない表があれば止める。 */
export async function readSparql(client: Client, reads: SparqlRead[], opt: {
  conditions?: Record<string, string>; limit: number; cancelled?: () => boolean; cacheMinutes?: number; progress?: (t: Table) => void;
  /** 表ごとに、問いに出なくても読む列（1 件ごとの機密区分と情報の種類）。 */
  also?: (t: Table) => string[];
  /** 表示の上限（ダッシュボード）。超える行は、読んですぐ除く。 */
  over?: Limit | null;
}): Promise<{ tables: (RdfTable & { dropped?: string[] })[]; notes: [string, number, string][] }> {
  const out: (RdfTable & { dropped?: string[] })[] = [];
  const notes: [string, number, string][] = [];
  await Promise.all(reads.map(async (r) => {
    const t = r.pick.table;
    if (r.over) {
      out.push({ table: t, columns: [], rows: [], dates: new Set() });
      notes.push([t.name, 0, ""]);
      return;
    }
    if (!r.info) throw new AnalysisError(`${t.name} のレイヤーの情報の取得に失敗: ${r.problem}`);
    opt.progress?.(t);
    const got: string[] = [];
    const fields = r.pick.fields ? new Set([...r.pick.fields, ...(opt.also?.(t) ?? []), ...(opt.over ? rowLevelColumns(t) : [])].map(fold)) : null;
    const { columns, rows: all } = await readEsri(client, t, r.condition ?? opt.conditions?.[t.name] ?? "", {
      fields, limit: opt.limit, cancelled: opt.cancelled, cacheMinutes: opt.cacheMinutes ?? 0, notes: got,
    });
    const dates = new Set(r.info.fields.filter((f) => String(f.type ?? "").toLowerCase() === "esrifieldtypedate").map((f) => f.name as string));
    const { rows, dropped } = opt.over ? sift(opt.over, t, columns, all) : { rows: all, dropped: [] };
    out.push({ table: t, columns, rows, dates, dropped });
    const ages = got.filter((n) => n.startsWith("cache:")).map((n) => Number(n.split(":")[1]));
    const parts = got.includes("work") ? ["作業データから"] : [...(columns.length < t.columns.length ? [`サーバーで絞り込み: 列 ${columns.length}/${t.columns.length}`] : []),
      ...(ages.length ? [got.includes("read") ? "一部キャッシュ" : `キャッシュ（${ago(Math.max(...ages))}）`] : [])];
    notes.push([t.name, rows.length, parts.join("、")]);
  }));
  const order = new Map(reads.map((r, i) => [r.pick.table.name, i]));
  out.sort((x, y) => order.get(x.table.name)! - order.get(y.table.name)!);
  notes.sort((x, y) => order.get(x[0])! - order.get(y[0])!);
  return { tables: out, notes };
}
