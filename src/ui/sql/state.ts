// SQL の画面の状態（signals）と、実行のながれ（読み込み計画 → 確認 → 読む → SQLite で実行）。
import { computed, signal } from "@preact/signals";
import { S } from "../../core/data.js";
import { KINDS } from "../../core/schema.js";
import { modal } from "../../core/esri.js";
import { el } from "../../core/util.js";
import * as cache from "../../sql/cache";
import { AnalysisError, Column, DEFAULT_TABLE_LIMIT, Result, col } from "../../sql/engine";
import { Table } from "../../sql/esri-read";
import { browserClient } from "../../sql/client";
import { loadSqlite } from "../../sql/load";
import { LocalReader, Read, describe, prepareReads, readTables, requestEstimate, runOn } from "../../sql/plan";
import { Source, sqlTables } from "../../sql/tables";
import { parameters, referenced, wantsShape } from "../../sql/text";
import { Builder, newBuilder } from "../../sql/builder";

/** 実行の前に確かめる、要求の数（これより多ければ聞く）。 */
export const CONFIRM_REQUESTS = 50;

export const tables = signal<Table[]>([]);
export const sql = signal("");
export const values = signal<Record<string, string>>({});
/** 表ごとの読み込み条件（Esri の WHERE）。 */
export const conditions = signal<Record<string, string>>({});
export const tableLimit = signal(DEFAULT_TABLE_LIMIT);
export const mode = signal<"sql" | "builder">("sql");
export const builder = signal<Builder>(newBuilder());
export const running = signal(false);
export const progress = signal("");
export const error = signal("");
export interface Outcome extends Result {
  sql: string;
  /** 表ごとの [行数, サーバーでしたこと]。 */
  reads: [string, number, string][];
  at: number;
}
export const result = signal<Outcome | null>(null);
/** 結果で選んだ行（元の行の番号）。 */
export const selected = signal<Set<number>>(new Set());
/** 選んだ行だけを見る。 */
export const onlySelected = signal(false);
export const cacheMinutes = signal(cache.DEFAULT_MINUTES);
/** 表の列（レイヤーの情報を聞いたあと）。表の名前 → 列。 */
export const columnsOf = signal<Record<string, Column[]>>({});

export const askedParameters = computed(() => parameters(sql.value));

let cancelFlag = false;
export const cancel = () => {
  cancelFlag = true;
};

/** 設定ファイルを開いたとき: 表の一覧を作り直す。 */
export function configChanged(): void {
  const cfg = S.cfg as { srcs: Map<string, Source[]>; raw?: Record<string, unknown> } | null;
  tables.value = cfg ? sqlTables(cfg.srcs) : [];
  const minutes = cfg?.raw?.analysisCacheMinutes;
  cacheMinutes.value = typeof minutes === "number" && minutes >= 0 ? minutes : cache.DEFAULT_MINUTES;
  columnsOf.value = {};
  cache.clear();
}

// ---- このページの中の表（ネットワーク図に読んだ点と線） --------------------------------------------

export const LOCAL_TABLES: { name: string; title: string; columns: Column[] }[] = [
  { name: "RECORDS", title: "ネットワーク図の点（読んだ行）", columns: [col("ID"), col("KIND"), col("KIND_NAME"), col("KEY"), col("LABEL"), col("SUB"), col("LINKS", "INTEGER"), col("SHOWN", "INTEGER")] },
  { name: "LINKS", title: "ネットワーク図の線（つながり）", columns: [col("FROM_ID"), col("FROM_KIND"), col("TO_ID"), col("TO_KIND"), col("RELATION"), col("N", "INTEGER")] },
];

function localReader(name: string): LocalReader {
  const spec = LOCAL_TABLES.find((t) => t.name === name)!;
  return {
    columns: spec.columns,
    read: () => {
      const nodes = S.nodes as Map<string, any>;
      const edges = S.edges as Map<string, any>;
      const adj = S.adj as Map<string, Set<string>>;
      if (name === "RECORDS") {
        const rows = [...nodes.values()].map((n) => [n.id, n.kind, (KINDS as any)[n.kind]?.label ?? n.kind, n.key, n.label || null, n.sub || null, adj.get(n.id)?.size ?? 0, S.shown.has(n.id) ? 1 : 0]);
        return { columns: spec.columns, rows };
      }
      const rows: unknown[][] = [];
      for (const e of edges.values()) {
        const [a, b] = [nodes.get(e.a), nodes.get(e.b)];
        for (const [label, n] of e.labels as Map<string, number>) rows.push([e.a, a?.kind ?? null, e.b, b?.kind ?? null, label, n]);
      }
      return { columns: spec.columns, rows };
    },
  };
}

const localTable = (name: string): Table => {
  const spec = LOCAL_TABLES.find((t) => t.name === name)!;
  return { name, title: spec.title, kind: "", url: "", where: null, roles: {}, spatial: false, columns: spec.columns };
};

// ---- 実行 --------------------------------------------------------------------------------------

function prepared(text: string): [Table, LocalReader | null][] {
  const names = [...tables.value.map((t) => t.name), ...LOCAL_TABLES.map((t) => t.name)];
  const used = referenced(text, names);
  return used.map((n) => {
    const t = tables.value.find((x) => x.name === n);
    return t ? [t, null] : [localTable(n), localReader(n)];
  });
}

const valuesOf = (text: string) => Object.fromEntries(parameters(text).map((n) => [n, values.value[n] ?? ""]).filter(([, v]) => v !== ""));

async function planFor(text: string) {
  await loadSqlite();
  const client = browserClient();
  const reading = await prepareReads(client, prepared(text), text, {
    values: valuesOf(text), conditions: conditions.value, shape: wantsShape(text), countAll: true, cacheMinutes: cacheMinutes.value,
  });
  // 一覧に列を出す（聞いたレイヤーの情報から）。
  const known = { ...columnsOf.value };
  for (const r of reading.tables) if (r.columns.length && r.reader === null) known[r.table.name] = r.columns;
  columnsOf.value = known;
  return { client, reading };
}

/** 「読み込み計画」: 実行せずに、何をサーバーへ送るかを見せる。 */
export async function showPlan(): Promise<void> {
  const text = currentSql();
  if (!text) return;
  error.value = "";
  running.value = true;
  progress.value = "読み込み計画を立てています…";
  try {
    const { reading } = await planFor(text);
    const words = describe(reading, conditions.value, cacheMinutes.value, tableLimit.value);
    const n = requestEstimate(reading, tableLimit.value);
    await modal("読み込み計画", [el("pre", { class: "plan", text: words }),
      el("p", { class: "note", text: `サーバーへの要求の見込み: 約 ${n.toLocaleString("ja-JP")} 回（同じサーバーへは 4 つずつ並べて送る）` })],
      [{ label: "閉じる", value: null }]);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    running.value = false;
    progress.value = "";
  }
}

/** 今の SQL（「かんたん集計」なら組み立てた SQL）。 */
export function currentSql(): string {
  return sql.value.trim();
}

/** 実行: 読み込み計画を立て、要求が多ければ確かめ、表を読んで SQLite で実行する。 */
export async function run(): Promise<void> {
  const text = currentSql();
  if (!text || running.value) return;
  const missing = parameters(text).filter((n) => !(values.value[n] ?? "").trim());
  if (missing.length) {
    error.value = `値が未入力: ${missing.map((n) => ":" + n).join("、")}`;
    return;
  }
  error.value = "";
  running.value = true;
  cancelFlag = false;
  const cancelled = () => cancelFlag;
  const started = performance.now();
  try {
    progress.value = "読み込み計画を立てています…";
    const { client, reading } = await planFor(text);
    const n = requestEstimate(reading, tableLimit.value);
    if (n > CONFIRM_REQUESTS) {
      const ok = await modal("読み込みが多い", [
        el("p", { text: `この SQL のために、サーバーへ約 ${n.toLocaleString("ja-JP")} 回の要求を送る（同じサーバーへは 4 つずつ）。` }),
        el("p", { class: "note", text: "表の読み込み条件や SQL の WHERE で絞ると減る。「読み込み計画」で表ごとの件数を見られる。" }),
      ], [{ label: "やめる", value: null }, { label: "読み込む", value: true, cls: "primary" }]);
      if (!ok) return;
    }
    const reads: Read[] = await readTables(client, reading, {
      conditions: conditions.value, limit: tableLimit.value, cancelled, cacheMinutes: cacheMinutes.value,
      progress: (_p, t) => { progress.value = `${t.name} を読んでいます…`; },
    });
    progress.value = "SQL を実行しています…";
    const r = runOn(reads, text, valuesOf(text), cancelled);
    result.value = { ...r, sql: text, reads: reads.map((x) => [x.table.name, x.rows.length, x.note]), seconds: (performance.now() - started) / 1000, at: Date.now() };
    selected.value = new Set();
    onlySelected.value = false;
  } catch (e) {
    error.value = e instanceof AnalysisError ? e.message : `エラー: ${(e as Error).message}`;
    result.value = null;
    selected.value = new Set();
  } finally {
    running.value = false;
    progress.value = "";
  }
}

/** 「最新にする」: 覚えた答えを忘れる（次の実行はサーバーから読み直す）。 */
export function forgetAnswers(): void {
  cache.clear();
}
