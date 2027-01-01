// 入力の候補の元（SQL の画面）: 設定ファイルの表・ページの中の表、MIKAGE の表の関係、読み込み済みの値、よく使う順（リファレンスの例と、自分の履歴）。
// 値は、このページで読んだ答えか作業データからだけ。候補のためにサーバーへは聞かない。
import { computed, signal } from "@preact/signals-react";
import SCHEMA from "../../../schema/mikage-schema.json";
import { type Marking, current, highest, levelOfRows, levelOfValues, levelTable, rowSays, rowValue } from "../../../core/classification";
import { part } from "../../../core/parts";
import * as cache from "../../../sql/cache";
import { suggestJoin } from "../../../sql/builder";
import { type Table, shapeColumn } from "../../../sql/esri-read";
import { fold } from "../../../sql/text";
import { workTable } from "../../../work/store";
import { mikage } from "../../../core/mikage";
import * as history from "../history";
import * as st from "../state";
import { guessColumns } from "../words";
import type { Book } from "./complete";
import type { TableDef } from "./outline";

const schema = SCHEMA.tables as Record<string, { geometry?: string | null }>;

/** 設定ファイルの表: 列は聞いたもの（なければ見込み）、日本語名はレイヤーの別名か MIKAGE の表の定義から。 */
function defOf(t: Table, known: TableDef["columns"] | undefined): TableDef {
  const guess = guessColumns({ ...t, columns: [] });
  const names = new Map(guess.map((c) => [fold(c.name), c.alias]));
  const columns = (known ?? (t.columns.length ? t.columns : guess)).map((c) => (c.alias && c.alias !== c.name ? c : { ...c, alias: names.get(fold(c.name)) ?? "" }));
  const shape = (t.spatial ?? Boolean(schema[t.kind]?.geometry)) && !columns.some((c) => c.name.toUpperCase() === "SHAPE");
  return { name: t.name, title: t.title, columns: shape ? [...columns, shapeColumn()] : columns };
}
const tables = computed<TableDef[]>(() => [...st.tables.value.map((t) => defOf(t, st.columnsOf.value[t.name])), ...st.localTables()]);
const tableOf = (name: string): Table | undefined => st.tables.peek().find((t) => fold(t.name) === fold(name));

/** 名前が同じでも、つなぐ列にはならないもの。 */
const LOOSE = /^(NOTE|KIND|STATUS|SOURCE|SECURITY_LEVEL|SECURITY_CATEGORY)$/i;
const joins = computed(() => {
  void st.tables.value;
  return new Map<string, [string, string] | null>();
});
function join(left: string, right: string): [string, string] | null {
  const key = `${left}|${right}`;
  const known = joins.value;
  if (!known.has(key)) {
    const [l, r] = [tableOf(left), tableOf(right)];
    const pair = l && r ? suggestJoin({ ...l, columns: guessColumns(l) }, { ...r, columns: guessColumns(r) }) : null;
    known.set(key, pair && !LOOSE.test(pair[0]) ? pair : null);
  }
  return known.get(key)!;
}

// ---- 値 ------------------------------------------------------------------------------------------------

/** 値の候補: 少しの間は同じものを使う（打つたびに、読んだ行をすべて数え直さない）。 */
const KEEP = 10_000;
let kept = { key: "", at: 0, values: [] as string[], level: null as Marking | null };
/** 候補に出した値の機密区分（行ごとの区分も）。 */
let shown: Marking | null = null;
/** 候補を 1 回並べる間に使った値の機密区分。 */
export function levelDuring<T>(run: () => T): [T, Marking | null] {
  shown = null;
  const out = run();
  return [out, shown];
}

function read(t: Table, column: string): { values: string[]; level: Marking | null } {
  // 機密区分の列は、行を見ずに設定ファイルの一覧から（レイヤーの値は符号のことがあり、SQL の答えは名前）
  const said = rowSays(t)?.columns.get(fold(column));
  if (said) return { values: current.value[said === "level" ? "levels" : "categories"].map((x) => x.name), level: null };
  const own = workTable(t);
  if (own) {
    const i = own.columns.findIndex((c) => fold(c.name) === fold(column));
    const counts = new Map<string, number>();
    for (const r of i < 0 ? [] : own.rows) if (typeof r[i] === "string" && r[i] && (r[i] as string).length <= 60) counts.set(r[i] as string, (counts.get(r[i] as string) ?? 0) + 1);
    return { values: [...counts].sort((a, b) => b[1] - a[1]).slice(0, 200).map(([v]) => v), level: counts.size ? levelOfRows(t, own.columns, own.rows) : null };
  }
  const found = cache.valuesIn(t.url, column, (get) => rowValue(t, get));
  return { values: found.values, level: found.values.length ? levelOfValues(levelTable(t), found.said) : null };
}

function values(table: string, column: string): readonly string[] {
  const t = tableOf(table);
  if (!t) return [];
  const key = `${t.url}|${t.name}|${column}`;
  const now = Date.now();
  if (kept.key !== key || now - kept.at > KEEP) kept = { key, at: now, ...read(t, column) };
  shown = highest([shown, kept.level]);
  return kept.values;
}

// ---- よく使う順 --------------------------------------------------------------------------------------------

/** リファレンスの例に出てくる回数（本文を読んだあと）。 */
const examples = signal<ReadonlyMap<string, number>>(new Map());
/** 履歴の 1 件を、例の何回分に数えるか。 */
const OWN = 3;
const NAME = /[\p{L}_][\p{L}\p{M}\p{N}_]+/gu;
const count = (into: Map<string, number>, text: string, n: number) => { for (const w of new Set(text.toUpperCase().match(NAME))) into.set(w, (into.get(w) ?? 0) + n); };
const weights = computed(() => {
  const out = new Map(examples.value);
  for (const x of history.items.value) if (x.lang === "sql" && !x.error) count(out, x.text, OWN);
  return out;
});

let asked = false;
/** はじめて入力欄を使うとき: リファレンスの例と、履歴を読む。 */
export function readWeights(): void {
  if (asked) return;
  asked = true;
  if (mikage.history && !history.items.peek().length) void history.load();
  void part(() => import("../../../reference/sql")).then(({ SQL }) => {
    const out = new Map<string, number>();
    for (const x of SQL) for (const e of x.examples ?? []) count(out, e.code, 1);
    examples.value = out;
  }, () => { asked = false; });
}

/** SQL の画面の候補の元。 */
export const book = (): Book => ({
  tables: tables.value, join, values, weight: (name) => weights.value.get(name) ?? 0,
  params: Object.entries(st.values.value).filter(([, v]) => v).map(([name, note]) => ({ name, note })),
});
