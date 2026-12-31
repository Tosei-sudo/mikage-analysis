// 影響範囲の確認（表・列・共通の指標を変える前に、影響を受けるダッシュボードとパネルを挙げる。設計
// https://claude.ai/artifact/WE4i2w6nZSGvZ95tKHa4AG）。DOM なし（単体テストが読む）。
//
// 調べ方: ページの中の SQLite に、行のない表を「今の列」と「変えたあとの列」で作り、ダッシュボードの SQL を準備させて比べる
// （文字で名前を探すのではないので、SELECT * や別名で受け取った列、ID の列・グラフの項目の指定も分かり、ほかの表の同じ名前の列は挙げない）。
// サーバーの表は変えず、業務の記録も読まない。
//   データの SQL が動かない                         → データごと止まる（data）
//   パネルの SQL・グラフの項目・つなぐ列などが動かない → エラーになる（error）
//   表をそのまま出しているだけ                       → 列が消えるだけ（less）
//   列は残して中の値や意味を変える・指標の定義を変える  → 値が変わる（value。SQLite に、読む列を聞く）
//   SPARQL・ビュー・MIKAGE の部品・式（JavaScript）   → 要確認（maybe。列までは分からない）
import { Database, sqlite, sqlMessage, withAuthorizer } from "../sql/engine";
import type { Table } from "../sql/esri-read";
import { fold, referenced, selectsAll, words } from "../sql/text";
import { outputsOf } from "../sql/tree";
import { analyze, picks } from "../sparql/query";
import { partTables } from "./impact-parts";
import { inputPart, targetColumn } from "./inputs";
import { type Metric, expandMetrics, metricRefs, metricsFor } from "./metrics";
import { type DataDef, type Layout, type Panel, LAYER_SEP, OBS_KINDS, isLayerId, selectorSql, withLayers } from "./model";
import { obsColumns } from "./obs";
import { viewPart } from "./views";

// ---- 決め方 ------------------------------------------------------------------------------------------

/** 調べるダッシュボード（api.layouts。hidden: ほかの人の「自分だけ」のもの。題名は空で、作成者と件数だけを出す）。 */
export interface Board {
  id: string;
  title: string;
  owner: string;
  mine: boolean;
  layout: Layout;
  hidden?: boolean;
}

/** SQL で使える表。columns は形状（SHAPE）も（情報を読めない表は空）。from は、ビューのもとの表の種類（ビューのビューもたどったもの）。 */
export interface ImpactTable extends Pick<Table, "name" | "title" | "kind" | "roles" | "columns"> {
  from?: string[];
}

/**
 * 変えるもの。gone: 消す・名前を変える、meaning: 列は残して、中の値や意味を変える。metric: 共通の指標か共通のデータの定義
 * （ダッシュボードの控えの shared.id で見分ける）。now: 何も変えず、今の表ですでに動かないものを挙げる。
 */
export type Change =
  | { kind: "column"; table: string; column: string; how: "gone" | "meaning" }
  | { kind: "table"; table: string }
  | { kind: "metric"; id: string }
  | { kind: "now" };

export type Effect = "data" | "error" | "value" | "maybe" | "less";
/** 重い順の並び。 */
export const EFFECTS: [Effect, string, string][] = [
  ["data", "データごと停止", "データの SQL に名前があり、そのデータを使用するパネルがすべて停止"],
  ["error", "エラー", "パネルの SQL・グラフの項目・結合する列などに名前があり、その部分のみ停止"],
  ["value", "値の変化", "動作はするが、表示される値が変化"],
  ["maybe", "要確認", "使用しているが、列までは特定不可（ビュー・SPARQL・MIKAGE の部品・式）"],
  ["less", "列の欠落のみ", "表をそのまま表示しているため、パネルは動作"],
];
export const effectLabel = (e: Effect): string => EFFECTS.find(([k]) => k === e)![1];
const weight = (e: Effect): number => EFFECTS.findIndex(([k]) => k === e);
/** 動かなくなるもの。 */
export const stops = (e: Effect): boolean => e === "data" || e === "error";

/** 影響の 1 つ（使っているところごと）。 */
export interface Hit {
  /** 使っているところ（「データ「採用した依頼」の SQL」）。 */
  at: string;
  effect: Effect;
  /** 影響を受けるパネルの id（つなぐ列などパネルでないものは空）。 */
  panels: string[];
  /** 理由（SQL の誤りなど）。 */
  why: string;
}

export interface BoardImpact {
  board: Board;
  /** 重い順。 */
  hits: Hit[];
  /** 影響を受けるパネル（重ねたレイヤーは、その地図のパネルとして 1 つに）。 */
  panels: string[];
  /** そのうち動かなくなるパネル。 */
  stopped: string[];
  worst: Effect;
}

/** 控えにある共通の定義の ID（共通の指標・共通のデータ）。 */
const sharedId = (x: DataDef | Metric): string => (x as { shared?: { id?: string } }).shared?.id ?? "";

// ---- SQL を準備してみる ---------------------------------------------------------------------------------

interface Prepared {
  /** 結果の列（同じ名前の 2 つ目からは「名前_2」も）。 */
  columns: string[];
  error: string;
  /** 読む表の列（「表 U+0000 列」を fold したもの）。 */
  reads: Set<string>;
}

const SEP = "\u0000";
const readKey = (table: string, column: string) => `${fold(table)}${SEP}${fold(column)}`;
const nothing = (error = ""): Prepared => ({ columns: [], error, reads: new Set() });

/** SQL を準備だけする（実行しない。行もない）。 */
function prepare(db: Database, text: string): Prepared {
  const c = sqlite().capi;
  const reads = new Set<string>();
  const auth = (action: number, a: string | 0, b: string | 0): number => {
    if (action === c.SQLITE_READ && a && b) reads.add(readKey(a, b));
    return c.SQLITE_OK;
  };
  try {
    return withAuthorizer(db.db, auth, () => {
      const st = db.db.prepare(text.trim().replace(/;+\s*$/, ""));
      try {
        return { columns: unique(st.getColumnNames()), error: st.columnCount ? "" : "結果を返す SELECT 文でない", reads };
      } finally {
        st.finalize();
      }
    });
  } catch (e) {
    return nothing(sqlMessage(e));
  }
}

/** 結果の列の名前（同じ名前が 2 つあれば「名前_2」…も。読んだ値が違うときの名前。data.ts の uniqueColumns）。 */
function unique(names: string[]): string[] {
  const out: string[] = [];
  const taken = new Set<string>();
  for (const name of names) {
    let use = name;
    for (let n = 2; taken.has(fold(use)); n++) use = `${name}_${n}`;
    taken.add(fold(use));
    out.push(use);
  }
  return out;
}

const text = (name: string) => ({ name, type: "TEXT" as const });

/** 行のない表。 */
function fill(db: Database, tables: { name: string; columns: string[] }[]): void {
  for (const t of tables) if (t.columns.length) db.add(t.name, unique(t.columns).map(text), []);
}

// ---- 1 つのダッシュボード ---------------------------------------------------------------------------------

/** パネルの SQL（条件のパネルは候補を読む問い）。 */
const sqlOf = (p: Panel, columns: string[]): string => p.text.trim() || (p.kind === "selector" && p.data && p.selector ? selectorSql(p.data, p.selector, columns) : "");

interface Run {
  /** データ（SPARQL のものは列が分からないので入れない）。 */
  data: Map<string, Prepared>;
  /** パネル（問いのないもの・列の分からないデータを使うものは入れない）。 */
  panels: Map<string, Prepared>;
}

/** 表 db に、ダッシュボードのデータとパネルの SQL を準備させる。made はデータの表を入れるところ。 */
function runBoard(l: Layout, panels: Panel[], db: Database, made: Database): Run {
  const out: Run = { data: new Map(), panels: new Map() };
  const names = l.data.map((d) => d.name);
  const blind = new Set(l.data.filter((d) => d.lang !== "sql").map((d) => d.name));
  try {
    for (const d of l.data) {
      if (blind.has(d.name)) continue;
      const r = d.text.trim() ? prepare(db, d.text) : nothing("問いなし");
      if (!r.error) {
        for (const c of d.calc ?? []) {
          const has = (n: string) => !n || r.columns.some((x) => fold(x) === fold(n));
          if (has(c.from) && has(c.to) && has(c.by) && !r.columns.some((x) => fold(x) === fold(c.name))) r.columns.push(c.name);
        }
        fill(made, [{ name: d.name, columns: r.columns }]);
      }
      out.data.set(d.name, r);
    }
    for (const p of panels) {
      if (p.lang !== "sql") continue;
      const own = sqlOf(p, out.data.get(p.data)?.columns ?? []);
      if (!own || (p.data && [p.data, ...referenced(own, names)].some((n) => blind.has(n)))) continue;
      let sql: string;
      try {
        sql = expandMetrics(own, metricsFor(l.metrics ?? [], p.data));
      } catch (e) {
        out.panels.set(p.id, nothing((e as Error).message));
        continue;
      }
      out.panels.set(p.id, prepare(p.data ? made : db, sql));
    }
  } finally {
    for (const n of made.tables.keys()) made.db.exec(`DROP TABLE IF EXISTS "${n.replace(/"/g, '""')}"`);
    made.tables.clear();
  }
  return out;
}

/** 前にあって、あとにない列。 */
const lost = (before: string[] | undefined, after: string[] | undefined): string[] => {
  const now = new Set((after ?? []).map(fold));
  return (before ?? []).filter((c) => !now.has(fold(c)));
};

/** 列の名前を書かない項目（名前・文・決まった言葉・条件の値）。 */
const NOT_COLUMN = new Set(["id", "title", "note", "text", "body", "script", "empty", "data", "kind", "lang", "link", "dock", "stack", "host", "look", "compare", "part",
  "name", "values", "initial", "colors", "icons", "style", "mode", "unit", "legend"]);

/** パネルの決め方（グラフの項目・色のルール・題の {列名} …）が、これらの列のどれかを使うか。 */
function uses(v: unknown, columns: Set<string>, key = ""): boolean {
  if (typeof v === "string") return columns.has(v) || (v.includes("{") && [...columns].some((c) => v.includes(`{${c}}`)));
  if (Array.isArray(v)) return v.some((x) => uses(x, columns, key));
  if (!v || typeof v !== "object") return false;
  return Object.entries(v).some(([k, x]) => !NOT_COLUMN.has(k) && !(key === "rules" && k === "value") && uses(x, columns, k));
}

/** 列の名前から見当を付けて使う部品（観測記録の見方・入力と表示の部品の対象）が、これらの列のどれかを使うか。 */
function guesses(p: Panel, columns: string[], gone: Set<string>, tables: ImpactTable[]): boolean {
  if (OBS_KINDS.has(p.kind) || p.map.some((m) => m.draw === "obs")) return Object.values(obsColumns(columns, p.obs ?? {})).some((c) => gone.has(c));
  const target = p.kind === "input" ? inputPart(p.input?.part)?.target : p.kind === "view" ? viewPart(p.view?.part)?.target : null;
  if (!target) return false;
  const role = tables.find((t) => t.kind === target.kind)?.roles[target.role] ?? "";
  return gone.has(targetColumn(columns, (p.input ?? p.view)?.column ?? "", "", role, target.guesses));
}

/** 答えの列をそのまま見せる種類（列が消えれば、見えるものが減る）。 */
const SHOWS_ALL = new Set<Panel["kind"]>(["table", "list", "details", "map", "map3d", "calendar"]);

/** 使っているところごとに、パネルをまとめる。 */
class Hits {
  readonly list: Hit[] = [];
  add(at: string, effect: Effect, why: string, ...panels: string[]): void {
    let h = this.list.find((x) => x.at === at && x.effect === effect);
    if (!h) this.list.push((h = { at, effect, panels: [], why }));
    for (const p of panels) {
      const id = isLayerId(p) ? p.slice(0, p.indexOf(LAYER_SEP)) : p;
      if (!h.panels.includes(id)) h.panels.push(id);
    }
  }
  /** このパネルに、これより軽くない影響がもうあるか。 */
  has(panel: string, effect: Effect = "less"): boolean {
    const id = isLayerId(panel) ? panel.slice(0, panel.indexOf(LAYER_SEP)) : panel;
    return this.list.some((h) => h.panels.includes(id) && weight(h.effect) <= weight(effect));
  }
}

const dataAt = (d: DataDef): string => (sharedId(d) ? `共通のデータ「${d.name}」` : `データ「${d.name}」`);
const metricAt = (m: Metric): string => (sharedId(m) ? `共通の指標「${m.name}」` : `指標「${m.name}」`);

/** この SQL が使う指標（指標の式の中の指標も）。 */
function metricsIn(sql: string, metrics: Metric[]): Metric[] {
  const out: Metric[] = [];
  const add = (t: string) => {
    for (const n of metricRefs(t)) {
      const m = metrics.find((x) => x.name === n);
      if (m && !out.includes(m)) {
        out.push(m);
        add(m.expr);
      }
    }
  };
  add(sql);
  return out;
}

const mentioned = (sql: string, columns: Set<string>): boolean => {
  const has = new Set([...columns].map(fold));
  return words(sql).some((w) => has.has(fold(w)));
};

// ---- 調べる ------------------------------------------------------------------------------------------

/** 列・表を消す前と後で、ダッシュボードの問いを準備した結果。 */
interface Compared {
  l: Layout;
  panels: Panel[];
  hits: Hits;
  /** 消す列（"" は表ごと）。 */
  column: string;
  was: Run;
  is: Run;
  /** データごとの、なくなった列。 */
  lostOf: Map<string, Set<string>>;
  /** 動かなくなったデータ。 */
  dead: DataDef[];
}

/** 1 つの変更について、ダッシュボードを 1 つずつ調べる（終わったら close）。 */
export class ImpactCheck {
  private readonly base = new Database();
  private readonly made = new Database();
  private after: Database | null = null;
  /** 変える表。 */
  private readonly table: ImpactTable | null = null;
  /** 変える表をもとにしたビュー。 */
  private readonly views: ImpactTable[] = [];

  constructor(private readonly tables: ImpactTable[], readonly change: Change) {
    fill(this.base, tables.map((t) => ({ name: t.name, columns: t.columns.map((c) => c.name) })));
    if (change.kind !== "column" && change.kind !== "table") return;
    this.table = tables.find((t) => fold(t.name) === fold(change.table)) ?? null;
    if (!this.table) throw new Error(`表 ${change.table} なし`);
    this.views = tables.filter((t) => t.from?.includes(this.table!.kind || this.table!.name));
    if (change.kind === "column" && change.how === "meaning") return;
    this.after = new Database();
    fill(this.after, tables.map((t) => ({ name: t.name, columns: t !== this.table ? t.columns.map((c) => c.name) : change.kind === "table" ? [] : t.columns.map((c) => c.name).filter((c) => fold(c) !== fold(change.column)) })));
  }

  close(): void {
    for (const db of [this.base, this.made, this.after]) db?.close();
    this.after = null;
  }

  /** 影響がなければ null。 */
  one(board: Board): BoardImpact | null {
    const l = board.layout;
    const panels = withLayers(l.panels);
    const hits = new Hits();
    const c = this.change;
    if (c.kind === "now") this.now(l, panels, hits);
    else if (c.kind === "metric") this.metric(l, panels, hits, c.id);
    else {
      if (c.kind === "column" && c.how === "meaning") this.meaning(l, panels, hits, c.column);
      else this.gone(l, panels, hits, c.kind === "column" ? c.column : "");
      this.around(l, panels, hits, c.kind === "column" ? c.column : "");
    }
    if (!hits.list.length) return null;
    const list = [...hits.list].sort((a, b) => weight(a.effect) - weight(b.effect) || b.panels.length - a.panels.length);
    const all = [...new Set(list.flatMap((h) => h.panels))];
    return { board, hits: list, panels: all, stopped: all.filter((p) => list.some((h) => stops(h.effect) && h.panels.includes(p))), worst: list[0].effect };
  }

  /** 表の名前が SQL に出てくるか（出てこなければ準備しない）。 */
  private touches(l: Layout, panels: Panel[]): boolean {
    const name = [this.table!.name];
    return l.data.some((d) => d.lang === "sql" && referenced(d.text, name).length > 0) || panels.some((p) => !p.data && p.lang === "sql" && referenced(p.text, name).length > 0);
  }

  /** 列の分からない表（開くたびに読む Web マップの表・情報を読めない表）を使うなら、その理由。 */
  private unread(sql: string): string {
    if (words(sql).some((w) => /^WM_/i.test(w))) return "Web マップの表を使用しているため確認不可";
    const none = referenced(sql, this.tables.filter((t) => !t.columns.length).map((t) => t.name));
    return none.length ? `${none.join("・")} の列を読み込めないため確認不可` : "";
  }

  /** 列（"" は表ごと）を消す・名前を変える。 */
  private gone(l: Layout, panels: Panel[], hits: Hits, column: string): void {
    if (!this.touches(l, panels)) return;
    const was = runBoard(l, panels, this.base, this.made);
    const is = runBoard(l, panels, this.after!, this.made);
    const x: Compared = {
      l, panels, hits, column, was, is,
      lostOf: new Map(l.data.map((d) => [d.name, new Set(lost(was.data.get(d.name)?.columns, is.data.get(d.name)?.columns))])),
      dead: l.data.filter((d) => was.data.get(d.name)?.error === "" && is.data.get(d.name)?.error),
    };
    this.goneData(x);
    for (const p of panels) {
      const a = was.panels.get(p.id);
      if (!p.data && this.broken(a, p.text, column)) hits.add("パネルの SQL", "maybe", this.why(p.text, a!.error), p.id);
      if (hits.has(p.id, "data") || a?.error) continue;
      this.gonePanel(x, p);
    }
    this.pieces(l, panels, hits, "error", (data, col) => (x.dead.some((d) => d.name === data) ? false : x.lostOf.get(data)?.has(col) ?? false), (p, col) => lost(was.panels.get(p)?.columns, is.panels.get(p)?.columns).includes(col));
  }

  /** 前から動かない（か、確かめられない）もので、この表と列を使うものか。 */
  private broken(r: Prepared | undefined, sql: string, column: string): boolean {
    return Boolean(r?.error) && referenced(sql, [this.table!.name]).length > 0 && (!column || mentioned(sql, new Set([column])));
  }
  private why(sql: string, error: string): string {
    return this.unread(sql) || `既に動作不可（${error}）`;
  }

  /** 列を消したときの、データ（SQL・計算する列・期間の日時・ID の列）への影響。 */
  private goneData({ l, panels, hits, column, was, is, lostOf, dead }: Compared): void {
    const names = l.data.map((d) => d.name);
    for (const d of dead) hits.add(`${dataAt(d)}の SQL`, "data", is.data.get(d.name)!.error, ...panels.filter((p) => p.data && [p.data, ...referenced(sqlOf(p, []), names)].includes(d.name)).map((p) => p.id));
    const own = (d: DataDef) => panels.filter((p) => p.data === d.name).map((p) => p.id);
    for (const d of l.data) {
      const gone = lostOf.get(d.name)!;
      if (dead.includes(d) || !gone.size) continue;
      for (const x of d.calc ?? []) if (gone.has(x.name)) hits.add(`${dataAt(d)}の計算する列「${x.name}」`, "error", "元の列なし");
      if (d.time && gone.has(d.time)) hits.add(`${dataAt(d)}の期間の日時`, "value", "期間での絞り込みが不可", ...own(d));
      if (d.key && gone.has(d.key)) hits.add(`${dataAt(d)}の ID の列`, "maybe", "行の選択方法が変化");
    }
    for (const d of l.data) if (this.broken(was.data.get(d.name), d.text, column)) hits.add(`${dataAt(d)}の SQL`, "maybe", this.why(d.text, was.data.get(d.name)!.error), ...own(d));
  }

  /** 列を消したときの、今は動くパネル 1 つへの影響。 */
  private gonePanel({ l, hits, column, was, is, lostOf }: Compared, p: Panel): void {
    const [a, b] = [was.panels.get(p.id), is.panels.get(p.id)];
    // このパネルの読むデータ（元のデータと、SQL に書いたほかのデータ）でなくなった列
    const read = p.data ? l.data.filter((x) => x.name === p.data || referenced(p.text, [x.name]).length > 0) : [];
    const gone = new Set([...read.flatMap((x) => [...lostOf.get(x.name)!]), ...lost(a?.columns, b?.error ? a?.columns : b?.columns)]);
    const d = read.find((x) => lostOf.get(x.name)!.size) ?? read[0];
    const at = d ? dataAt(d) : "パネルの SQL";
    if (b?.error) {
      const names = d ? gone : new Set([column || this.table!.name]);
      const m = metricsIn(p.text, metricsFor(l.metrics ?? [], p.data)).find((x) => mentioned(x.expr, names));
      hits.add(m ? metricAt(m) : at, "error", b.error, p.id);
    } else if (gone.size && (uses(p, gone) || guesses(p, a?.columns ?? [], gone, this.tables))) {
      hits.add(at, "error", `列 ${[...gone].join("・")} なし`, p.id);
    } else if (gone.size && mentioned(p.script, gone)) {
      hits.add("式（JavaScript）", "maybe", "式の中に列の名前あり", p.id);
    } else if (lost(a?.columns, b?.columns).length && (SHOWS_ALL.has(p.kind) || (p.kind === "chart" && !p.chart))) {
      hits.add("表をそのまま（SELECT *）", "less", "", p.id);
    }
  }

  /** 列は残して、中の値や意味を変える。 */
  private meaning(l: Layout, panels: Panel[], hits: Hits, column: string): void {
    if (!this.touches(l, panels)) return;
    const t = this.table!;
    const key = readKey(t.name, column);
    const now = runBoard(l, panels, this.base, this.made);
    /** データごとの、値の変わる列（すべてなら null）。 */
    const changed = new Map<string, Set<string> | null>();
    for (const d of l.data) {
      const r = now.data.get(d.name);
      if (!r?.reads.has(key)) continue;
      const some = carried(d.text, t, this.tables, column, r.columns);
      if (some) for (const x of d.calc ?? []) if ([x.from, x.to, x.by].some((n) => n && some.has(n))) some.add(x.name);
      changed.set(d.name, some && d.time && some.has(d.time) ? null : some);
    }
    for (const p of panels) {
      const r = now.panels.get(p.id);
      if (!p.data) {
        if (r?.reads.has(key)) hits.add("パネルの SQL", "value", "", p.id);
        continue;
      }
      for (const d of l.data) {
        if (!changed.has(d.name)) continue;
        const some = changed.get(d.name)!;
        const reads = r ? [...r.reads].filter((x) => x.startsWith(readKey(d.name, ""))).map((x) => x.split(SEP)[1]) : [];
        const uses1 = some === null ? p.data === d.name || reads.length > 0 : [...some].some((x) => reads.includes(fold(x))) || (p.data === d.name && uses(p, some));
        if (uses1) hits.add(dataAt(d), "value", "", p.id);
      }
    }
    this.pieces(l, panels, hits, "value", (data, col) => changed.get(data)?.has(col) ?? false, () => false);
  }

  /** 共通の指標・共通のデータの定義を変える。 */
  private metric(l: Layout, panels: Panel[], hits: Hits, id: string): void {
    const names = l.data.map((d) => d.name);
    for (const d of l.data) if (sharedId(d) === id) hits.add(dataAt(d), "value", "", ...panels.filter((p) => p.data && [p.data, ...referenced(sqlOf(p, []), names)].includes(d.name)).map((p) => p.id));
    for (const p of panels) for (const m of metricsIn(p.text, metricsFor(l.metrics ?? [], p.data))) if (sharedId(m) === id) hits.add(metricAt(m), "value", "", p.id);
  }

  /** 今の表で、すでに動かないもの。 */
  private now(l: Layout, panels: Panel[], hits: Hits): void {
    const r = runBoard(l, panels, this.base, this.made);
    const names = l.data.map((d) => d.name);
    const dead = new Set<string>();
    for (const d of l.data) {
      const got = r.data.get(d.name);
      if (!got) continue;
      if (got.error) {
        dead.add(d.name);
        const unread = this.unread(d.text);
        hits.add(`${dataAt(d)}の SQL`, unread ? "maybe" : "data", unread || got.error, ...panels.filter((p) => p.data && [p.data, ...referenced(sqlOf(p, []), names)].includes(d.name)).map((p) => p.id));
        continue;
      }
      const none = (n: string | undefined) => Boolean(n) && n !== "-" && !got.columns.some((x) => fold(x) === fold(n!));
      for (const x of d.calc ?? []) if (none(x.name)) hits.add(`${dataAt(d)}の計算する列「${x.name}」`, "error", "元の列なし");
      if (none(d.time)) hits.add(`${dataAt(d)}の期間の日時`, "value", `列 ${d.time} なし。期間での絞り込み不可`, ...panels.filter((p) => p.data === d.name).map((p) => p.id));
      if (none(d.key)) hits.add(`${dataAt(d)}の ID の列`, "maybe", `列 ${d.key} なし`);
    }
    for (const p of panels) {
      const got = r.panels.get(p.id);
      if (!got?.error || (p.data && [p.data, ...referenced(sqlOf(p, []), names)].some((n) => dead.has(n)))) continue;
      const unread = p.data ? "" : this.unread(p.text);
      hits.add(p.data ? `データ「${p.data}」のパネル` : "パネルの SQL", unread ? "maybe" : "error", unread || got.error, p.id);
    }
    this.pieces(l, panels, hits, "error", (data, col) => {
      const got = r.data.get(data);
      return Boolean(got && !got.error) && !got!.columns.some((x) => fold(x) === fold(col));
    }, () => false);
  }

  /** つなぐ列・知らせ・条件の組（パネルの外の決め方）。 */
  private pieces(l: Layout, panels: Panel[], hits: Hits, effect: Effect, inData: (data: string, column: string) => boolean, inPanel: (panel: string, column: string) => boolean): void {
    for (const x of l.links) {
      const bad = [[x.from, x.fromColumn], [x.to, x.toColumn]].filter(([d, c]) => inData(d, c));
      if (bad.length) hits.add(`結合する列「${x.from}」と「${x.to}」`, effect, bad.map(([d, c]) => `${d} の ${c}`).join("・"));
    }
    for (const a of l.alerts ?? []) {
      const p = panels.find((q) => q.id === a.panel);
      if (p && a.column && inPanel(p.id, a.column) && !hits.has(p.id, "error")) hits.add("通知", effect, `列 ${a.column}`, p.id);
    }
    for (const b of l.bookmarks ?? []) {
      const bad = b.sels.some((s) => s.dims?.some((c) => inData(panels.find((p) => p.id === s.panel)?.data ?? "", c)));
      if (bad) hits.add(`条件の組「${b.name}」`, effect, "選択した値の列");
    }
  }

  /** SQL の外（SPARQL・ビュー・MIKAGE の部品）: 列までは分からない。 */
  private around(l: Layout, panels: Panel[], hits: Hits, column: string): void {
    const t = this.table!;
    const names = l.data.map((d) => d.name);
    const of = (d: DataDef) => panels.filter((p) => p.data && [p.data, ...referenced(sqlOf(p, []), names)].includes(d.name)).map((p) => p.id);
    const viewNames = this.views.map((v) => v.name);
    const view = (sql: string, ids: string[]) => {
      for (const v of referenced(sql, viewNames)) hits.add(`ビュー ${v}`, "maybe", `${t.title}を元にしたビュー`, ...ids);
    };
    const sparql = (text: string, at: string, ids: string[]) => {
      const why = sparqlUses(text, t, this.tables, column);
      if (why) hits.add(at, "maybe", why, ...ids);
    };
    for (const d of l.data) {
      if (d.lang === "sql") view(d.text, of(d));
      else sparql(d.text, `${dataAt(d)}の SPARQL`, of(d));
    }
    for (const p of panels) {
      if (!p.data && p.text.trim()) {
        if (p.lang === "sql") view(p.text, [p.id]);
        else sparql(p.text, "SPARQL のパネル", [p.id]);
      }
      const [name, used] = partTables(p);
      if (used.includes(t.kind)) hits.add(`MIKAGE の部品「${name}」`, "maybe", "部品の中でこの表を使用", p.id);
    }
  }
}

/** SPARQL がこの表を読むなら、その理由（読まなければ ""）。 */
function sparqlUses(text: string, t: ImpactTable, tables: ImpactTable[], column: string): string {
  try {
    const a = analyze(text);
    const got = picks(a, tables as Table[], (x) => x.columns.map((c) => c.name)).find((x) => x.table === (t as Table));
    if (!got) return "";
    if (!column || !got.fields) return got.why.join("・");
    // 読む列が分かっていて、その中になければ関わらない
    return [...got.fields].some((f) => fold(f) === fold(column)) ? got.why.join("・") : "";
  } catch {
    return "";
  }
}

/**
 * データの SQL が表の列をそのまま渡すだけなら、その値の入る結果の列（条件・計算・まとめ方にも使うなら null = 行ごと変わりうる）。
 */
function carried(sql: string, t: ImpactTable, tables: ImpactTable[], column: string, columns: string[]): Set<string> | null {
  const times = words(sql).filter((w) => fold(w) === fold(column)).length;
  if (selectsAll(sql)) return times ? null : new Set(columns.filter((c) => fold(c) === fold(column) || fold(c).startsWith(`${fold(column)}_`)));
  const out = outputsOf(sql, tables.filter((x) => referenced(sql, [x.name]).length));
  if (!out) return null;
  const same = [...out.values()].filter((x): x is NonNullable<typeof x> => Boolean(x) && x![1] === t.name && fold(x![2]) === fold(column));
  return same.length && same.length === times ? new Set(same.map((x) => x[0])) : null;
}

// ---- まとめ ------------------------------------------------------------------------------------------

/** 息継ぎの間隔（ms）。 */
const BREATH = 30;

export interface ImpactOptions {
  cancelled?: () => boolean;
  /** 調べた数。 */
  progress?: (done: number, all: number) => void;
}

/** すべてのダッシュボードを調べる（重い順）。画面が止まらないよう、ときどき息継ぎする。取り消したら null。SQLite は先に準備しておく。 */
export async function impactOf(change: Change, boards: Board[], tables: ImpactTable[], opt: ImpactOptions = {}): Promise<BoardImpact[] | null> {
  const check = new ImpactCheck(tables, change);
  try {
    const out: BoardImpact[] = [];
    let at = performance.now();
    for (let i = 0; i < boards.length; i++) {
      if (performance.now() - at > BREATH) {
        opt.progress?.(i, boards.length);
        await new Promise((r) => setTimeout(r));
        if (opt.cancelled?.()) return null;
        at = performance.now();
      }
      let got: BoardImpact | null;
      try {
        got = check.one(boards[i]);
      } catch (e) {
        got = { board: boards[i], hits: [{ at: "ダッシュボードの構成", effect: "maybe", panels: [], why: `確認不可（${(e as Error).message}）` }], panels: [], stopped: [], worst: "maybe" };
      }
      if (got) out.push(got);
    }
    return out.sort((a, b) => weight(a.worst) - weight(b.worst) || b.stopped.length - a.stopped.length || b.panels.length - a.panels.length);
  } finally {
    check.close();
  }
}

/** まとめの数。要確認だけのもの（maybe）は別に数える。 */
export interface Totals {
  boards: number;
  panels: number;
  stopped: number;
  maybe: number;
}
export function totals(list: BoardImpact[]): Totals {
  const sure = list.filter((b) => b.worst !== "maybe");
  const panels = sure.map((b) => new Set(b.hits.filter((h) => h.effect !== "maybe").flatMap((h) => h.panels)).size);
  return { boards: sure.length, panels: panels.reduce((a, n) => a + n, 0), stopped: sure.reduce((a, b) => a + b.stopped.length, 0), maybe: list.length - sure.length };
}

/** 一覧の 1 行（使っているところごと）。hidden: ほかの人の「自分だけ」のものを、作成者ごとに 1 行にまとめたもの。 */
export interface ImpactRow {
  board: Board | null;
  /** まとめたものの数（board があれば 1）。 */
  count: number;
  owner: string;
  at: string;
  why: string;
  /** 影響を受けるパネルの題。 */
  panels: string[];
  /** 影響を受けるパネルの数。 */
  n: number;
  effect: Effect;
}

/** 一覧の行（同じダッシュボードの行は続ける。自分だけのものは最後に、中身を出さずに）。 */
export function rowsOf(list: BoardImpact[], titleOf: (p: Panel) => string): ImpactRow[] {
  const out: ImpactRow[] = [];
  const hidden = new Map<string, ImpactRow>();
  for (const b of list) {
    if (b.board.hidden) {
      const row = hidden.get(b.board.owner);
      if (!row) hidden.set(b.board.owner, { board: null, count: 1, owner: b.board.owner, at: "", why: "", panels: [], n: b.panels.length, effect: b.worst });
      else {
        row.count++;
        row.n += b.panels.length;
        if (weight(b.worst) < weight(row.effect)) row.effect = b.worst;
      }
      continue;
    }
    for (const h of b.hits) {
      const panels = h.panels.flatMap((id) => b.board.layout.panels.filter((p) => p.id === id)).map(titleOf);
      out.push({ board: b.board, count: 1, owner: b.board.owner, at: h.at, why: h.why, panels, n: panels.length, effect: h.effect });
    }
  }
  return [...out, ...[...hidden.values()].sort((a, b) => weight(a.effect) - weight(b.effect) || b.n - a.n)];
}

/** 作成者へのコメント: 書いた文のあとに、そのダッシュボードの影響を受けるところ（most 文字まで）。 */
export function commentOf(text: string, b: BoardImpact, titleOf: (p: Panel) => string, most = 2000): string {
  const lines = rowsOf([{ ...b, board: { ...b.board, hidden: false } }], titleOf).map((r) => `・${r.at}: ${effectLabel(r.effect)}${r.panels.length ? `（${r.panels.join("、")}）` : ""}`);
  let out = `${text.trim()}\n\n影響を受ける箇所`;
  for (let i = 0; i < lines.length; i++) {
    const rest = `\n・ほか ${lines.length - i} か所`;
    if (out.length + lines[i].length + 1 + (i < lines.length - 1 ? rest.length : 0) > most) return out.length + rest.length <= most ? out + rest : out.slice(0, most);
    out += `\n${lines[i]}`;
  }
  return out;
}
