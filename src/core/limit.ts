// ダッシュボードの「表示の上限」（tsudo 2026-12-25「設定しだいでは、機密区分を設定しておいて、それを超えるデータは出さない」→「1 件ごとに
// 除く」）: 上限を決めたダッシュボードでは、読んだ行のうち上限を超えるものを、集計・グラフ・地図・書き出しの前に除く。行ごとの区分のない表は、表の
// 区分が上限を超えれば表ごと。判定できないとき（一覧にない区分・設定ファイルに区分がない）は超えるとみなす。
//
// - 読む所（sql/plan.ts の readTables・sparql/plan.ts の readSparql）は上限（over）を渡されて行を除く。渡さない画面（SQL・地図・ネットワーク図…）は
//   今までどおり。
// - ダッシュボードの問い（ui/sql/state.ts の query）は、いつも limit（開いているダッシュボードの上限）で読む。上限によらず読んで、あとで除く所
//   （dash/masters.ts の基礎情報など）だけ over: null。
// - ブラウザの中で除くだけで、アクセス制御ではない（ArcGIS の権限があれば、SQL の画面では見える）。
// DOM なし。
import { computed, signal } from "@preact/signals-react";
import {
  type Classification, type Marking, type TableLike, type Used, categoriesOf, current, findLevel, givenByRow, highest, levelOfTable, levelOfValue, levelTable, satelliteSaid, sayerOf,
} from "./classification";

/** 構成に書く上限: レベル（符号か名前）と、出してよい情報の種類（なしはすべて）。 */
export interface Cap { level: string; categories?: string[] }

/** 今の設定ファイルで読んだ上限。 */
export interface Limit {
  /** 同じ上限か比べる鍵（MIKAGE に渡す形: レベル か レベル//情報の種類,…。// があれば、書いた種類だけ）。 */
  key: string;
  /** 「秘密まで」「秘密まで（営業情報のみ）」 */
  name: string;
  /** 上限のレベルの名前（題の横の「秘密まで表示」）。 */
  level: string;
  /** 判定できない理由（"" は判定できる。判定できなければ、どの行も出さない）。 */
  problem: string;
  /** 何も除かない上限か（いちばん高いレベルまで・情報の種類を問わない）。 */
  all: boolean;
  /** 出してよい区分か。 */
  allows: (x: Marking | null) => boolean;
}

const LONGEST = 200;
/** 読み込んだ値 → 上限（なければ null。形の違うものは、判定できない上限 = どの行も出さない）。 */
export function capOf(v: unknown): Cap | null {
  if (v === undefined || v === null) return null;
  const x = typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const level = typeof x.level === "string" ? x.level.trim().slice(0, LONGEST) : "";
  if (!("categories" in x)) return { level };
  return { level, categories: Array.isArray(x.categories) ? x.categories.filter((c): c is string => typeof c === "string" && Boolean(c.trim())).map((c) => c.trim().slice(0, LONGEST)) : [] };
}

/** 比べる・MIKAGE に渡す文。 */
export const capKey = (cap: Cap): string => (cap.categories ? `${cap.level}//${cap.categories.join(",")}` : cap.level);

/** 上限を今の区分の一覧で読む。 */
export function limitOf(c: Classification, cap: Cap): Limit {
  const top = findLevel(c, cap.level);
  const kinds = cap.categories ? categoriesOf(c, cap.categories.join(",")) : null;
  const names = new Set(kinds?.map((x) => x.name));
  const problem = !c.levels.length ? "設定ファイルに機密区分（classification）がなく、上限を判定不可" : !top ? `上限の区分「${cap.level}」が設定ファイルの一覧になし` : "";
  return {
    key: capKey(cap), problem, all: !problem && !kinds && top!.rank === Math.max(...c.levels.map((x) => x.rank)),
    level: top?.name ?? (cap.level || "不明"),
    name: `${top?.name ?? (cap.level || "不明")}まで${kinds ? (kinds.length ? `（情報の種類は${kinds.map((x) => x.name).join("・")}のみ）` : "（情報の種類の付いたものは除く）") : ""}`,
    allows: (x) => Boolean(!problem && x && x.rank <= top!.rank && (!kinds || x.categories.every((k) => names.has(k.name)))),
  };
}

/** 上限の名前（「秘密まで」・「なし」）。 */
export const capName = (cap: Cap | undefined): string => (cap ? limitOf(current.value, cap).name : "なし");

/** 開いているダッシュボードの上限（dash/state.ts が入れる。null はなし）。 */
export const boardCap = signal<Cap | null>(null);
export const limit = computed<Limit | null>(() => (boardCap.value ? limitOf(current.value, boardCap.value) : null));

/** MIKAGE の窓口への頼みに付ける上限（"" は付けない）。 */
export const sentCap = (x: Limit | null): string => (x && !x.all ? x.key || "不明" : "");

/** 「表示の上限（秘密）を超えるため表示なし」 */
export const overText = (x: Limit): string => (x.problem ? `表示なし: ${x.problem}` : `表示の上限（${x.name}）を超えるため表示なし`);

/** どの行も上限を超える表か（読まなくてよい）。行の値をそのまま使う画像カタログは、読むまで分からない。 */
export const tableOver = (x: Limit, t: TableLike): boolean => // ほかの表の行の値は、表の区分より上げる・足すだけ
  Boolean(x.problem) || (!givenByRow(t) && !x.allows(levelOfValue(levelTable(t), sayerOf(t, [])?.([]) ?? "")));
/** 表の名前（TBL_…）だけで（行ごとの区分は見ない）。 */
export const nameOver = (x: Limit, table: string): boolean => Boolean(x.problem) || !x.allows(levelOfTable(current.value, table));

/** 読んだ行のうち、上限を超えないもの。dropped は、除いた行の区分の文（行の数だけ）。 */
export function sift(x: Limit, t: TableLike, columns: readonly { name: string }[], rows: unknown[][]): { rows: unknown[][]; dropped: string[] } {
  const say = sayerOf(t, columns) ?? (() => "");
  const known = new Map<string, boolean>();
  const dropped: string[] = [];
  const kept = rows.filter((r) => {
    const text = say(r);
    let ok = known.get(text);
    if (ok === undefined) known.set(text, (ok = x.allows(levelOfValue(levelTable(t), text))));
    if (!ok) dropped.push(text);
    return ok;
  });
  return { rows: dropped.length ? kept : rows, dropped };
}

/** 上限を超える区分は言わない（1 件も出していないので、画面の区分に入れない）。 */
export const clipped = (used: Used, x: Limit | null): Used => (x ? new Map([...used].map(([name, m]) => [name, x.allows(m) ? m : null])) : used);

/** 部品と SAT_REACH が中で使う衛星の区分（上限を超える衛星は使わない）。 */
export function satelliteUsed(x: Limit | null): Used {
  const out = new Map<string, Marking | null>();
  for (const [name, said] of satelliteSaid.value) {
    const all = (said.length ? said : [""]).map((text) => levelOfValue("TBL_SATELLITE", text));
    out.set(name, highest(x ? all.filter((m) => x.allows(m)) : all));
  }
  return out;
}

/** 読んだ衛星カタログの区分を覚える。all: 除かずにすべて読んだ（前のものと置き換える）。 */
export function noteSatellites(t: TableLike, columns: readonly { name: string }[], rows: readonly (readonly unknown[])[], all: boolean): void {
  const say = sayerOf(t, columns);
  const said = say ? rows.map(say) : [];
  satelliteSaid.value = new Map([...satelliteSaid.peek(), [t.name, [...new Set([...(all ? [] : satelliteSaid.peek().get(t.name) ?? []), ...said])]]]);
}

// ---- SQL の関数 --------------------------------------------------------------------------------------

/** SQL の関数（SAT_REACH）は、だれの問いかを引数で受け取れない: 計算している間だけ、その問いの上限を入れておく。 */
let asking: Limit | null = null;
export const askingLimit = (): Limit | null => asking;
export function under<T>(x: Limit | null, work: () => T): T {
  const had = asking;
  asking = x;
  try {
    return work();
  } finally {
    asking = had;
  }
}

// ---- 件数（編集する人に「この上限で出なくなるもの」を見せる） ----------------------------------------------

/** 読んだ表の、区分の文ごとの行の数（除いた行も）。 */
export interface Tally { table: TableLike; title: string; by: ReadonlyMap<string, number> }

export function tallyOf(t: TableLike & { title?: string }, columns: readonly { name: string }[], rows: readonly (readonly unknown[])[], dropped: readonly string[] = []): Tally {
  const say = sayerOf(t, columns);
  const by = new Map<string, number>();
  const add = (text: string, n = 1) => by.set(text, (by.get(text) ?? 0) + n);
  if (say) for (const r of rows) add(say(r));
  else if (rows.length) add("", rows.length);
  for (const text of dropped) add(text);
  return { table: t, title: t.title || t.name, by };
}
const total = (t: Tally): number => [...t.by.values()].reduce((a, b) => a + b, 0);

/** 開いているダッシュボードが読んだ表（表の名前 → いちばん多く読んだときの数）。 */
export const seen = signal<ReadonlyMap<string, Tally>>(new Map());
export function noteTallies(list: Tally[]): void {
  const more = list.filter((t) => { const had = seen.peek().get(t.table.name); return !had || total(t) > total(had); });
  if (more.length) seen.value = new Map([...seen.peek(), ...more.map((t) => [t.table.name, t] as const)]);
}

/** この上限で出なくなるもの。whole: 表ごと。level: 出なくなるものの区分（いちばん高いもの）。 */
export interface Hidden { name: string; title: string; level: Marking | null; whole: boolean; over: number; total: number }

/** 使う表（読む前のものは names に）のうち、この上限で出なくなるもの。高い区分から。 */
export function hiddenBy(x: Limit, tables: Iterable<TableLike & { title?: string }>): Hidden[] {
  const out: Hidden[] = [];
  for (const t of tables) {
    const had = seen.value.get(t.name);
    const title = t.title || t.name;
    if (tableOver(x, t)) {
      out.push({ name: t.name, title, level: levelOfTable(current.value, levelTable(t)), whole: true, over: 0, total: had ? total(had) : 0 });
      continue;
    }
    const over = [...(had?.by ?? [])].map(([text, n]) => [levelOfValue(levelTable(t), text), n] as const).filter(([m]) => !x.allows(m));
    if (over.length) out.push({ name: t.name, title, level: highest(over.map(([m]) => m)), whole: false, over: over.reduce((a, [, n]) => a + n, 0), total: total(had!) });
  }
  return out.sort((a, b) => (b.level?.rank ?? 0) - (a.level?.rank ?? 0));
}
