// ダッシュボードの問いの欄の、入力の候補の元（ui/sql/hints）: データの名前を表として（列は、データの SQL を読んで、読み込む前から）、:名前 と今の値、
// 指標(名前)。値は、読み込んだデータの置き場（表示の上限を超える行は除いてある）から。なければ、このページで読んだもとの表から（上限のある
// ダッシュボードでは使わない）。
import { limit } from "../core/limit";
import { quoteName } from "../sql/text";
import type { Book, Named } from "../ui/sql/hints/complete";
import { type Col, type TableDef, columnsOfSql } from "../ui/sql/hints/outline";
import type { Place } from "../ui/sql/hints/place";
import type { DataDef } from "./model";
import { type Metric, metricsFor } from "./metrics";
import * as st from "./state";

/** 候補に使うデータ（編集中のもの・共通のデータの控えも）。 */
type Data = Pick<DataDef, "name" | "lang" | "text"> & Partial<Pick<DataDef, "calc">>;
const column = (name: string, alias = "", date = false) => ({ name, type: "TEXT" as const, alias, ...(date ? { date: true as const } : {}) });

/** データを表に: 読み込んであればその列、まだなら SQL から。日本語名は、もとの表の列から（計算した列は式）。 */
function tableOf(d: Data, cols: Col[]): TableDef {
  const by = new Map(cols.map((c) => [c.name, c]));
  const kinds = st.dataKinds(d.name);
  const loaded = st.dataColumns(d.name);
  const names = loaded.length ? loaded : [...by.keys(), ...(d.calc ?? []).map((c) => c.name)];
  return { name: d.name, title: "データ", columns: names.map((n) => column(n, by.get(n)?.note || (by.get(n)?.expr ? `= ${by.get(n)!.expr}` : ""), kinds[n] === "date" || by.get(n)?.date)) };
}

/** データの名前を表として使う候補の元（first: 先頭に出すデータ）。 */
function withData(book: Book, data: readonly Data[], first: string): Book {
  const sorted = [...data].sort((a, b) => Number(b.name === first) - Number(a.name === first));
  const cols = new Map(sorted.map((d) => [d.name, d.lang === "sql" ? columnsOfSql(d.text, book.tables) : []]));
  return {
    ...book, tables: sorted.map((d) => tableOf(d, cols.get(d.name)!)), join: undefined,
    values: (table, name) => {
      const own = st.dataValues(table, name);
      if (own.length) return own;
      const from = cols.get(table)?.find((c) => c.name === name);
      return from?.column ? book.values?.(from.table, from.column) ?? [] : [];
    },
  };
}

/** 表示の上限のあるダッシュボードでは、上限を超える行の値が混ざりうる、もとの表の値を出さない。 */
const capped = (book: Book): Book => (limit.peek() && !limit.peek()!.all ? { ...book, values: undefined } : book);
const named = (metrics: readonly Metric[]): Named[] => metrics.map((m) => ({ name: m.name, note: m.note || m.expr.replace(/\s+/g, " ") }));
const params = (): Named[] => st.params.peek().map((p) => ({ name: p.name, note: st.values.peek()[p.name] ?? "" }));

/** ダッシュボードの問い（data: もとにするデータ。なければ設定ファイルの表）。 */
export const boardPlace = (data: string): Place => (given) => {
  const book = capped(given);
  const { data: defs, metrics = [] } = st.layout.peek();
  return { ...(data ? withData(book, defs, data) : book), params: params(), metrics: named(metricsFor(metrics, data)) };
};
/** ダッシュボードのデータの SQL（設定ファイルの表と :名前）。 */
export const dataPlace: Place = (book) => ({ ...capped(book), params: params() });
/** 指標の式（ほかの指標も使える）。 */
export const metricPlace = (m: Metric, all: readonly Metric[]): Place => (book) => ({
  ...boardPlace(m.data)(book), metrics: named(metricsFor(all.filter((x) => x !== m && x.name), m.data)), around: ["SELECT ", m.data ? ` FROM ${quoteName(m.data)}` : ""],
});
/** 共通の指標の式（もとのデータは、共通のデータ）。 */
export const sharedMetricPlace = (source: { name: string; text: string } | null | undefined): Place => (book) =>
  (source ? { ...withData(book, [{ name: source.name, lang: "sql", text: source.text }], source.name), around: ["SELECT ", ` FROM ${quoteName(source.name)}`] } : { ...book, around: ["SELECT ", ""] });
