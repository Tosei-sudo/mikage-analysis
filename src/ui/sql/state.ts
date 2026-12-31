// SQL の画面の状態（signals）と、実行のながれ（読み込み計画 → 確認 → 読む → SQLite で実行）。
import { batch, computed, effect, signal } from "@preact/signals-react";
import { S, graphUsed } from "../../core/data";
import { NONE, type Used, classificationOf, current, levelOf, rowLevelColumns, satelliteSaid, usedAll, usedOf } from "../../core/classification";
import { type Limit, type Tally, clipped, limit as boardLimit, noteTallies, satelliteUsed, tallyOf, under } from "../../core/limit";
import { KINDS } from "../../core/schema";
import { modal } from "../../core/esri";
import { el } from "../../core/util";
import * as cache from "../../sql/cache";
import { AnalysisError, Column, DEFAULT_TABLE_LIMIT, RESULT_LIMIT, Result, asOf, col } from "../../sql/engine";
import { Table } from "../../sql/esri-read";
import { browserClient } from "../../sql/client";
import { loadSqlite } from "../../sql/load";
import { KeptQuery, LocalReader, PrepareOptions, Read, Reading, describe, prepareReads, readTables, requestEstimate, runLight, runOn } from "../../sql/plan";
import { type Span, type Want, narrower, sparqlNarrower } from "../../sql/narrow";
import { sqlTables } from "../../sql/tables";
import { code, fold, parameters, referenced, selectsAll, wantsShape } from "../../sql/text";
import { dateNames } from "../../sql/dates";
import { guessColumns } from "./words";
import { Builder, newBuilder } from "../../sql/builder";
import * as sparqlEngine from "../../sparql/engine";
import { prologue } from "../../sparql/names";
import { describeSparql, prepareSparql, readSparql, sparqlEstimate } from "../../sparql/plan";
import { analyze, picks, tokens } from "../../sparql/query";
import { sparqlExamples } from "../../sparql/examples";
import { fingerprint, toRdf } from "../../sparql/rdf";
import { projection, tableOf } from "../../sparql/results";
import { sparqlMessage } from "../../sparql/trouble";
import type { Plain } from "../../sparql/terms";
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import type { ChartSpec } from "./chart-model";
import { remember } from "./history";
import { type WorkTable, tablesOfWork, work, workTable } from "../../work/store";
import { reachReady, usesReach } from "../../orbit/reach";
import { aoiParams, aoiReady } from "../../sql/aoi";
import { usesClouds, withClouds } from "../../orbit/cloud-point";

/** 実行の前に確かめる、要求の数（これより多ければ聞く）。 */
export const CONFIRM_REQUESTS = 50;

export const tables = signal<Table[]>([]);
export const sql = signal("");
export const values = signal<Record<string, string>>({});
/** 表ごとの読み込み条件（Esri の WHERE）。 */
export const conditions = signal<Record<string, string>>({});
export const tableLimit = signal(DEFAULT_TABLE_LIMIT);
/** sql・builder（かんたん集計: 表で）・flow（組み立て）は SQL、sparql・links（かんたん集計: つながりで）は SPARQL。 */
export const mode = signal<"sql" | "builder" | "flow" | "sparql" | "links">("sql");
export const lang = computed<"sql" | "sparql">(() => (mode.value === "sparql" || mode.value === "links" ? "sparql" : "sql"));
/** 「組み立て」の図からできた SQL（flow/state.ts が入れる。SQL の入力欄の文とは別）。 */
export const flowSql = signal("");
export const sparql = signal("");
/** つながりで数える: 起点の種類・関係（stepsFrom の番号、-1 はなし）・相手の種類。 */
export const linkPick = signal<{ from: string; step: number; to: string }>({ from: "", step: -1, to: "" });
export const builder = signal<Builder>(newBuilder());
export const running = signal(false);
export const progress = signal("");
export const error = signal("");
export interface Outcome extends Result {
  sql: string;
  lang: "sql" | "sparql";
  /** SPARQL の形（select・ask・construct・describe）。 */
  form?: string;
  /** CONSTRUCT・DESCRIBE の 3 つ組。 */
  triples?: Plain[][];
  /** SPARQL で問うたデータのトリプルの数。 */
  loaded?: number;
  /** 表ごとの [行数, サーバーでしたこと]。 */
  reads: [string, number, string][];
  /** 読んだ表と機密区分。 */
  used: Used;
  at: number;
}
export const result = signal<Outcome | null>(null);
/** 結果の見せ方。 */
export type ResultTab = "table" | "chart" | "map";
export const resultTab = signal<ResultTab>("table");
/** 左の欄: データ（作業データ・分析ノート・表の一覧）か、地図のレイヤー・分析。 */
export type SideTab = "data" | "layers" | "analysis";
export const sideTab = signal<SideTab>("data");
/** 地図のとき、入力欄を 1 行にたたんでいるか（表・グラフのときは、いつも開いている）。 */
export const folded = signal(false);
// たたんだまま問いや入力方法が変わった（表の名前・例・履歴を入れたなど）、実行に失敗した: 見えるように開く
effect(() => {
  void [sql.value, sparql.value, mode.value];
  folded.value = false;
});
effect(() => { if (error.value) folded.value = false; });
/** 地図に戻したときに出す左の欄（最後に使ったほう）。 */
let mapSide: SideTab = "layers";
/** 結果の見せ方を選ぶ: 左の欄もそれに合わせ、地図なら入力欄をたたんで広くする（結果がまだなければ、書けるように開いておく）。 */
export function showResult(tab: ResultTab): void {
  batch(() => {
    if (tab !== resultTab.peek()) sideTab.value = tab === "map" ? mapSide : "data";
    resultTab.value = tab;
    folded.value = tab === "map" && result.peek() !== null;
  });
}
/** 左の欄を選ぶ（レイヤー・分析は地図のもの: 地図を出していなければ、出す）。 */
export function showSide(tab: SideTab): void {
  batch(() => {
    if (tab !== "data") {
      mapSide = tab;
      if (resultTab.peek() !== "map") showResult("map");
    }
    sideTab.value = tab;
  });
}
/** グラフの決め方（null は結果に合わせて決める。新しい結果で null に戻す）。 */
export const chartSpec = signal<ChartSpec | null>(null);
/** 結果で選んだ行（元の行の番号）。 */
export const selected = signal<Set<number>>(new Set());
/** 選んだ行だけを見る。 */
export const onlySelected = signal(false);
/** 選択を解除（選んだ行での絞り込みも）。 */
export function clearSelected(): void {
  batch(() => {
    selected.value = new Set();
    onlySelected.value = false;
  });
}
export const cacheMinutes = signal(cache.DEFAULT_MINUTES);
/** 表の列（レイヤーの情報を聞いたあと）。表の名前 → 列。 */
export const columnsOf = signal<Record<string, Column[]>>({});

export const askedParameters = computed(() => (lang.value === "sql" ? parameters(currentSql()) : []));

let cancelFlag = false;
/** 「取消」を押したか（作業データを最新にするときなど）。 */
export const stopRequested = () => cancelFlag;
export const resetStop = () => { cancelFlag = false; };
export const cancel = () => {
  cancelFlag = true;
  // SPARQL の問いの途中なら、ワーカーごと止める（次の問いで作り直す）
  if (sparqlEngine.busy()) sparqlEngine.stop();
};

/** 設定ファイルを開いたとき: 表の一覧を作り直す。 */
export function configChanged(): void {
  const cfg = S.cfg;
  tables.value = cfg ? sqlTables(cfg.srcs, cfg.extra) : work.value ? tablesOfWork(work.value) : [];
  current.value = cfg ? classificationOf(cfg.raw?.classification, []) : NONE;
  satelliteSaid.value = new Map();
  const minutes = cfg?.raw?.analysisCacheMinutes;
  cacheMinutes.value = typeof minutes === "number" && minutes >= 0 ? minutes : cache.DEFAULT_MINUTES;
  columnsOf.value = Object.fromEntries([...(work.value?.tables.values() ?? [])].map((t) => [t.name, t.columns.filter((c) => c.name.toUpperCase() !== "SHAPE")]));
  cache.clear();
  if (!sparql.value.trim()) sparql.value = sparqlExamples(tables.value)[0]?.text ?? "";
}

// ---- このページの中の表（ネットワーク図に読んだ点と線） --------------------------------------------

export const LOCAL_TABLES: { name: string; title: string; columns: Column[] }[] = [
  { name: "RECORDS", title: "ネットワーク図の点（取得した行）", columns: [col("ID"), col("KIND"), col("KIND_NAME"), col("KEY"), col("LABEL"), col("SUB"), col("LINKS", "INTEGER"), col("SHOWN", "INTEGER")] },
  { name: "LINKS", title: "ネットワーク図の線（つながり）", columns: [col("FROM_ID"), col("FROM_KIND"), col("TO_ID"), col("TO_KIND"), col("RELATION"), col("N", "INTEGER")] },
];

/** ほかの画面が読んだ行の表（ログ分析の LOGS。その画面が読んだときに入れる。src/logs/table.ts）。 */
export interface PageTable {
  name: string;
  title: string;
  columns: Column[];
  rows: () => unknown[][];
  /** 出ている行の表と機密区分。 */
  used: () => Used;
}
export const pageTables = signal<PageTable[]>([]);
/** このページの中の表すべて。 */
export const localTables = (): { name: string; title: string; columns: Column[] }[] => [...LOCAL_TABLES, ...pageTables.value];

function localReader(name: string): LocalReader {
  const page = pageTables.peek().find((t) => t.name === name);
  if (page) return { columns: page.columns, read: () => ({ columns: page.columns, rows: page.rows() }), level: () => levelOf(page.used()) };
  const spec = LOCAL_TABLES.find((t) => t.name === name)!;
  return {
    columns: spec.columns,
    level: () => levelOf(graphUsed()),
    read: () => {
      const nodes = S.nodes;
      const edges = S.edges;
      const adj = S.adj;
      if (name === "RECORDS") {
        const rows = [...nodes.values()].map((n) => [n.id, n.kind, KINDS[n.kind]?.label ?? n.kind, n.key, n.label || null, n.sub || null, adj.get(n.id)?.size ?? 0, S.shown.has(n.id) ? 1 : 0]);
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

/** 問いに出る表（読む前に分かる分。SPARQL は 種類:・関係:・属性: から）。 */
export function tablesIn(language: "sql" | "sparql", text: string): Table[] {
  if (!text.trim()) return [];
  if (language === "sql") {
    const names = new Set(referenced(text, tables.value.map((t) => t.name)));
    return tables.value.filter((t) => names.has(t.name));
  }
  try {
    return picks(analyze(text), tables.value, (t) => columnsOf.value[t.name]?.map((c) => c.name) ?? Object.values(t.roles)).map((x) => x.table);
  } catch {
    return []; // 書きかけの問い
  }
}

/** 読んだ表と機密区分（ネットワーク図の点と線は、図に読んだ表。ほかの画面の行の表は、その行の表。SAT_REACH は衛星カタログも）。over: 表示の上限。 */
const usedIn = (text: string, reads: { table: Table; columns: Column[]; rows: unknown[][] }[], over: Limit | null = null): Used => {
  const page = (t: Table) => (t.url ? undefined : pageTables.peek().find((x) => x.name === t.name));
  const local = (t: Table) => !t.url && LOCAL_TABLES.some((x) => x.name === t.name);
  return clipped(usedAll([usedOf(reads.filter((r) => !local(r.table) && !page(r.table))), ...(reads.some((r) => local(r.table)) ? [graphUsed()] : []), ...reads.map((r) => page(r.table)?.used()),
    usesReach(text) ? satelliteUsed(over) : null]), over);
};

/** 問いに出る表の、今の読み込み条件（履歴に残す分）。 */
export const conditionsIn = (language: "sql" | "sparql", text: string): Record<string, string> =>
  Object.fromEntries(tablesIn(language, text).map((t) => [t.name, conditions.value[t.name] ?? ""]).filter(([, v]) => v));

const localTable = (name: string): Table => {
  const spec = localTables().find((t) => t.name === name)!;
  return { name, title: spec.title, kind: "", url: "", where: null, roles: {}, spatial: false, columns: spec.columns };
};

// ---- 実行 --------------------------------------------------------------------------------------

function prepared(text: string): [Table, LocalReader | null][] {
  const names = [...tables.value.map((t) => t.name), ...localTables().map((t) => t.name)];
  const used = referenced(text, names);
  return used.map((n) => {
    const t = tables.value.find((x) => x.name === n);
    if (!t) return [localTable(n), localReader(n)];
    const saved = workTable(t);
    return [t, saved ? workReader(saved) : null];
  });
}

/** 作業データの表（サーバーに聞かない）。 */
const workReader = (x: WorkTable): LocalReader => ({ columns: x.columns, label: "作業データから", read: () => ({ columns: x.columns, rows: x.rows }) });

/** 空のまま実行してよい :名前（IN_AOI の並びと km: 空の並びは指定なし）。 */
const mayBeBlank = (text: string): Set<string> => {
  const { list, km } = aoiParams(text);
  return new Set([...list, ...km]);
};
const valuesOf = (text: string, from: Record<string, string> = values.value) => {
  const blank = mayBeBlank(text);
  return Object.fromEntries(parameters(text).map((n) => [n, from[n] ?? ""]).filter(([n, v]) => v !== "" || blank.has(n)));
};

async function planFor(text: string, vals: Record<string, string> = valuesOf(text), conds: Record<string, string> = conditions.value, shape = wantsShape(text),
  more: Pick<PrepareOptions, "clock" | "narrow" | "over"> = {}) {
  await loadSqlite();
  // IN_AOI は関心地域を先に読んでおく（SQL の関数は待てない）
  await aoiReady(text, vals);
  const client = browserClient();
  const reading = await prepareReads(client, prepared(text), text, {
    values: vals, conditions: conds, shape, countAll: true, cacheMinutes: cacheMinutes.value, also: rowLevelColumns, ...more,
  });
  // 一覧に列を出す（聞いたレイヤーの情報から）。
  const known = { ...columnsOf.value };
  for (const r of reading.tables) if (r.columns.length && r.reader === null) known[r.table.name] = r.columns;
  columnsOf.value = known;
  return { client, reading };
}

/**
 * この画面で実行する SQL の計画。* で全部の列を選んでいれば、形状（SHAPE）も入れて、そのまま地図に出せるようにする（tsudo 2026-12-28
 * 「＊でシェイプも取得する」。ダッシュボードのパネルは query の shape のとおり）。入れると列の数が合わない SQL（形状のない表との UNION
 * など）と、名前の同じ列どうしをつなぐ NATURAL JOIN は、入れずに。
 */
async function planScreen(text: string) {
  if (wantsShape(text) || !selectsAll(text) || /\bNATURAL\b/i.test(code(text))) return planFor(text);
  try {
    return await planFor(text, undefined, undefined, true);
  } catch (e) {
    if (e instanceof AnalysisError) return planFor(text);
    throw e;
  }
}

/** 「読み込み計画」: 実行せずに、何をサーバーへ送るかを見せる。 */
export async function showPlan(): Promise<void> {
  if (lang.value === "sparql") return showSparqlPlan();
  const text = currentSql();
  if (!text) return;
  error.value = "";
  running.value = true;
  progress.value = "読み込み計画を作成中…";
  try {
    const { reading } = await planScreen(text);
    const words = describe(reading, conditions.value, cacheMinutes.value, tableLimit.value);
    const n = requestEstimate(reading, tableLimit.value);
    running.value = false;
    progress.value = "";
    await modal("読み込み計画", [el("pre", { class: "plan", text: words }),
      el("p", { class: "note", text: `サーバーへの要求の見込み: 約 ${n.toLocaleString("ja-JP")} 回（同じサーバーへは 4 件ずつ並行して送信）` })],
      [{ label: "閉じる", value: null }]);
  } catch (e) {
    error.value = (e as Error).message;
  } finally {
    running.value = false;
    progress.value = "";
  }
}

/** SQL に出てくる設定ファイルの表の、日時の列（読んだ列、まだなら MIKAGE の表の定義からの見込み）。 */
export function dateColumnsIn(text: string): string[] {
  const used = new Set(referenced(text, tables.value.map((t) => t.name)).map(fold));
  return tables.value.filter((t) => used.has(fold(t.name))).flatMap((t) => (columnsOf.value[t.name] ?? guessColumns(t)).filter((c) => c.date).map((c) => c.name));
}
/** dateColumnsIn の名前か。 */
export const isDateIn = (text: string) => dateNames(dateColumnsIn(text));

/** 今の SQL・SPARQL（「かんたん集計」なら組み立てたもの）。 */
export function currentSql(): string {
  return (lang.value === "sparql" ? sparql.value : mode.value === "flow" ? flowSql.value : sql.value).trim();
}

/** 実行: 読み込み計画を立て、要求が多ければ確かめ、表を読んで SQLite で実行する。 */
export async function run(): Promise<void> {
  if (lang.value === "sparql") return runSparql();
  const text = currentSql();
  if (!text || running.value) return;
  const blank = mayBeBlank(text);
  const missing = parameters(text).filter((n) => !blank.has(n) && !(values.value[n] ?? "").trim());
  if (missing.length) {
    error.value = `値を入力: ${missing.map((n) => ":" + n).join("、")}`;
    return;
  }
  error.value = "";
  running.value = true;
  cancelFlag = false;
  const cancelled = () => cancelFlag;
  const started = performance.now();
  const asked = { lang: "sql", text, values: valuesOf(text), conditions: conditionsIn("sql", text) } as const;
  try {
    progress.value = "読み込み計画を作成中…";
    const { client, reading } = await planScreen(text);
    const n = requestEstimate(reading, tableLimit.value);
    if (n > CONFIRM_REQUESTS) {
      const ok = await modal("読み込みが多い", [
        el("p", { text: `この SQL の実行で、サーバーへ約 ${n.toLocaleString("ja-JP")} 回の要求を送信（同じサーバーへは 4 件ずつ）` }),
        el("p", { class: "note", text: "表の読み込み条件か SQL の WHERE で絞り込むと減少。表ごとの件数は「読み込み計画」で確認" }),
      ], [{ label: "取消", value: null }, { label: "実行", value: true, cls: "primary" }]);
      if (!ok) return;
    }
    const reads: Read[] = await readTables(client, reading, {
      conditions: conditions.value, limit: tableLimit.value, cancelled, cacheMinutes: cacheMinutes.value,
      progress: (_p, t) => { progress.value = `${t.name} を取得中…`; },
    });
    progress.value = "SQL を実行中…";
    const r = await withClouds(() => runLight(reads, text, valuesOf(text), cancelled), cancelled);
    chartSpec.value = null;
    result.value = { ...r, sql: text, lang: "sql", reads: reads.map((x) => [x.table.name, x.rows.length, x.note]), used: usedIn(text, reads), seconds: (performance.now() - started) / 1000, at: Date.now() };
    remember({ ...asked, seconds: result.value.seconds, rows: r.rows.length, error: "" });
    selected.value = new Set();
    onlySelected.value = false;
  } catch (e) {
    error.value = e instanceof AnalysisError ? e.message : `エラー: ${(e as Error).message}`;
    remember({ ...asked, seconds: (performance.now() - started) / 1000, rows: null, error: error.value });
    result.value = null;
    selected.value = new Set();
  } finally {
    running.value = false;
    progress.value = "";
  }
}

// ---- 画面の外から問う（ダッシュボードのパネル） ------------------------------------------------------

/** 読み込みが多い（パネルの「このまま実行」で force）。 */
export class ManyReads extends Error {
  constructor(public requests: number) {
    super(`読み込みが多い（サーバーへ約 ${requests.toLocaleString("ja-JP")} 回の要求）`);
  }
}

export interface Answer {
  columns: string[];
  rows: SqlValue[][];
  cut: boolean;
  at: number;
  /** 読んだ表と機密区分（1 件ごとの区分も見る）。 */
  used?: Used;
  /** どの行も表示の上限を超えて、読まなかった表（題名）。all: 使う表がすべてそう。 */
  over?: { tables: string[]; all: boolean };
  /** 画像カタログを範囲を決めて読んだとき、その範囲（なければすべて読んだ）と、データの日時の列（"" は値からの見当）。 */
  span?: Span;
  time?: string;
}

/**
 * SQL の画面の状態を変えずに問う（ダッシュボードのパネル）。:名前 の値は渡したもの（なければ ''）、表の読み込み条件はなし。
 * 要求が多ければ ManyReads（force で読む）。誤りは画面と同じ言葉の Error。shape: SQL が SHAPE と書かなくても形状を読む
 * （ダッシュボードのデータの SELECT * に形状を入れ、地図のパネルで使えるように）。want: 画像カタログは要る範囲だけ読む（sql/narrow.ts）。
 * over: 表示の上限（既定は、開いているダッシュボードのもの。null は、除かずに読んで、使う所で除くときだけ）。
 */
export async function query(language: "sql" | "sparql", text: string, vals: Record<string, string>,
  opt: { force?: boolean; cancelled?: () => boolean; shape?: boolean; keep?: (k: KeptQuery) => void; stamps?: (s: string) => void; want?: Want; over?: Limit | null; now?: number | null } = {}): Promise<Answer> {
  /** 問いの中の「今」（ms。ダッシュボードのページの時刻。なしは実際の時刻）。 */
  const now = opt.now ?? null;
  const cancelled = opt.cancelled ?? (() => false);
  const limit = DEFAULT_TABLE_LIMIT;
  const over = opt.over === undefined ? boardLimit.peek() : opt.over;
  try {
    if (language === "sql") {
      // SAT_REACH は衛星カタログを先に読んでおく（SQL の関数は待てない）
      await reachReady(text);
      // 空の値は '' のまま渡す（(:種類 = '' OR KIND = :種類) のように「指定なしはすべて」と書ける）
      const own = Object.fromEntries(parameters(text).map((n) => [n, vals[n] ?? ""]));
      const range = opt.want ? narrower(text, opt.want) : null;
      // 読んだ表を持っておく問いは、NOW() などを始めの時刻で送らない（計算し直すたびに時刻が進む）
      const { client, reading } = await planFor(text, own, {}, opt.shape || wantsShape(text), { clock: !opt.keep && (now ?? true), over, ...(range ? { narrow: range.narrow } : {}) });
      const n = requestEstimate(reading, limit);
      if (n > CONFIRM_REQUESTS && !opt.force) throw new ManyReads(n);
      const reads = await readTables(client, reading, { conditions: {}, limit, cancelled, cacheMinutes: cacheMinutes.value, over, now });
      if (cancelled()) throw new Stopped();
      opt.stamps?.(stampsFrom(reading));
      // 更新の間隔のあるパネル: 読んだ表を入れたままにして、あとはサーバーへ聞かずに計算し直す
      let kept: KeptQuery | null = null;
      try {
        // CLOUD_COVER を使う問いも、予報を読んだら計算し直すので、表を入れたまま
        kept = opt.keep || usesClouds(text) ? new KeptQuery(reads, text, own, over) : null;
        const run = () => asOf(now, () => (kept ? kept.run(cancelled) : under(over, () => runOn(reads, text, own, cancelled))));
        const r = await withClouds(run, cancelled);
        if (cancelled()) throw new Stopped();
        if (kept && opt.keep) {
          opt.keep(kept);
          kept = null;
        }
        const span = range?.result.span();
        return { columns: r.columns, rows: r.rows, cut: r.cut, at: Date.now(), used: usedIn(text, reads, over), ...leftOut(reading.tables, reads), ...(span ? { span } : {}), ...(range?.result.time ? { time: range.result.time } : {}) };
      } finally {
        kept?.close();
      }
    }
    const a = analyze(text);
    const client = browserClient();
    const range = opt.want ? sparqlNarrower(text, a.names.attributes, opt.want) : null;
    const reads = await prepareSparql(client, a, tables.value, { conditions: {}, cacheMinutes: cacheMinutes.value, over, ...(range ? { narrow: range.narrow } : {}) });
    const n = sparqlEstimate(reads, limit);
    if (n > CONFIRM_REQUESTS && !opt.force) throw new ManyReads(n);
    const { tables: read } = await readSparql(client, reads, { conditions: {}, limit, cancelled, cacheMinutes: cacheMinutes.value, also: rowLevelColumns, over });
    if (cancelled()) throw new Stopped();
    const rdf = toRdf(read);
    await sparqlEngine.load(fingerprint(rdf.chunks), () => rdf.chunks);
    const raw = await sparqlEngine.query(`${prologue()}\n${text}`, a.form, RESULT_LIMIT);
    if (a.form === "construct" || a.form === "describe") throw new AnalysisError("CONSTRUCT・DESCRIBE はパネルに表示不可（SELECT で記述）");
    const t = tableOf(a.form, raw, a.form === "select" ? projection(tokens(text)) : null);
    const span = range?.span();
    return { columns: t.columns, rows: t.rows, cut: t.cut, at: Date.now(), used: clipped(usedOf(read), over), ...leftOut(reads.map((r) => ({ table: r.pick.table, over: Boolean(r.over) })), read), ...(span ? { span } : {}) };
  } catch (e) {
    if (e instanceof ManyReads) throw e;
    if (e instanceof Stopped || e instanceof sparqlEngine.Cancelled) throw new Error("取消");
    if (e instanceof AnalysisError) throw e;
    throw new Error(language === "sparql" ? sparqlMessage((e as Error).message, text) : `エラー: ${(e as Error).message}`);
  }
}

/** 読まなかった表と、読んだ行の区分ごとの数（「この上限で出なくなるもの」）。 */
function leftOut(planned: { table: Table; over: boolean }[], reads: { table: Table; columns: Column[]; rows: unknown[][]; dropped?: string[] }[]): Pick<Answer, "over"> {
  if (!current.peek().levels.length) return {};
  const tallies: Tally[] = reads.filter((r) => r.table.url && !planned.find((p) => p.table === r.table)?.over).map((r) => tallyOf(r.table, r.columns, r.rows, r.dropped));
  noteTallies(tallies);
  const over = planned.filter((p) => p.over).map((p) => p.table.title || p.table.name);
  return over.length ? { over: { tables: over, all: over.length === planned.length } } : {};
}

/** 表の更新日時の組（表の名前の順の JSON）。 */
const stampKey = (list: [string, number | null][]) => JSON.stringify(list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));

/** 読んだ ArcGIS の表の更新日時の組（読んだときのもの。stampsOf と比べる）。 */
function stampsFrom(reading: Reading): string {
  return stampKey(reading.tables.filter((r) => !r.reader).map((r) => [r.table.name, r.info ? cache.stampOf(r.info.raw) : null]));
}

/**
 * SQL が読む ArcGIS の表の、今の更新日時の組（レイヤーの情報だけを表ごとに 1 回聞く。行は読まない）と、更新日時を言わない表の URL。
 * データの「読み直す間隔」で、変わったときだけ読み直すために。
 */
export async function stampsOf(text: string): Promise<{ key: string; unknown: string[] }> {
  const client = browserClient();
  const list: [string, number | null][] = [];
  const unknown: string[] = [];
  for (const [t, reader] of prepared(text)) {
    if (reader) continue; // 作業データ・PC の表（このページの中で変わらない）
    const stamp = cache.stampOf((await client.layer(t.url, true)).raw);
    list.push([t.name, stamp]);
    if (stamp === null) unknown.push(t.url);
  }
  return { key: stampKey(list), unknown };
}

/** 覚えた答えを忘れる（表の URL ごと。次は読み直す）。 */
export const forgetTables = (urls: string[]) => { for (const u of urls) cache.forget(u); };

// ---- SPARQL --------------------------------------------------------------------------------------

/** 「取消」 */
class Stopped extends Error {}

async function sparqlPlan(text: string) {
  const a = analyze(text);
  const client = browserClient();
  const reads = await prepareSparql(client, a, tables.value, { conditions: conditions.value, cacheMinutes: cacheMinutes.value });
  return { a, client, reads };
}

async function showSparqlPlan(): Promise<void> {
  const text = sparql.value.trim();
  if (!text) return;
  error.value = "";
  running.value = true;
  progress.value = "読み込み計画を作成中…";
  try {
    const { a, reads } = await sparqlPlan(text);
    const words = describeSparql(a, reads, conditions.value, cacheMinutes.value, tableLimit.value);
    const n = sparqlEstimate(reads, tableLimit.value);
    running.value = false;
    progress.value = "";
    await modal("読み込み計画", [el("pre", { class: "plan", text: words }),
      el("p", { class: "note", text: `サーバーへの要求の見込み: 約 ${n.toLocaleString("ja-JP")} 回（同じサーバーへは 4 件ずつ並行して送信）` })],
      [{ label: "閉じる", value: null }]);
  } catch (e) {
    error.value = e instanceof AnalysisError ? e.message : (e as Error).message;
  } finally {
    running.value = false;
    progress.value = "";
  }
}

/** SPARQL の実行: 出てくる名前から読む表を決め、読んで RDF にし、Oxigraph（ワーカー）で問う。 */
export async function runSparql(): Promise<void> {
  const text = sparql.value.trim();
  if (!text || running.value) return;
  error.value = "";
  running.value = true;
  cancelFlag = false;
  const cancelled = () => cancelFlag;
  const started = performance.now();
  const asked = { lang: "sparql", text, values: {}, conditions: conditionsIn("sparql", text) } as const;
  try {
    progress.value = "読み込み計画を作成中…";
    const { a, client, reads } = await sparqlPlan(text);
    const n = sparqlEstimate(reads, tableLimit.value);
    if (n > CONFIRM_REQUESTS) {
      const ok = await modal("読み込みが多い", [
        el("p", { text: `この SPARQL の実行で、サーバーへ約 ${n.toLocaleString("ja-JP")} 回の要求を送信（同じサーバーへは 4 件ずつ）` }),
        el("p", { class: "note", text: "種類:・関係: を指定すると取得する表が減少。表の読み込み条件（SQL の表の一覧）でも絞り込み可能。表ごとの件数は「読み込み計画」で確認" }),
      ], [{ label: "取消", value: null }, { label: "実行", value: true, cls: "primary" }]);
      if (!ok) return;
    }
    const { tables: read, notes } = await readSparql(client, reads, {
      conditions: conditions.value, limit: tableLimit.value, cancelled, cacheMinutes: cacheMinutes.value,
      progress: (t) => { progress.value = `${t.name} を取得中…`; }, also: rowLevelColumns,
    });
    if (cancelled()) throw new Stopped();
    progress.value = "RDF に変換中…";
    const rdf = toRdf(read);
    progress.value = "SPARQL を実行中…";
    await sparqlEngine.load(fingerprint(rdf.chunks), () => rdf.chunks);
    if (cancelled()) throw new Stopped();
    const raw = await sparqlEngine.query(`${prologue()}\n${text}`, a.form, RESULT_LIMIT);
    const t = tableOf(a.form, raw, a.form === "select" ? projection(tokens(text)) : null);
    chartSpec.value = null;
    result.value = {
      columns: t.columns, rows: t.rows, cut: t.cut, triples: t.triples, lang: "sparql", form: a.form, loaded: rdf.triples,
      sql: text, reads: notes, used: usedOf(read), seconds: (performance.now() - started) / 1000, at: Date.now(),
    };
    remember({ ...asked, seconds: result.value.seconds, rows: t.rows.length, error: "" });
    selected.value = new Set();
    onlySelected.value = false;
  } catch (e) {
    error.value = e instanceof Stopped || e instanceof sparqlEngine.Cancelled ? "取消"
      : e instanceof AnalysisError ? e.message : sparqlMessage((e as Error).message, text);
    remember({ ...asked, seconds: (performance.now() - started) / 1000, rows: null, error: error.value });
    result.value = null;
    selected.value = new Set();
  } finally {
    running.value = false;
    progress.value = "";
  }
}
