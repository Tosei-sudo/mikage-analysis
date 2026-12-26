// リファレンス（SQL と SPARQL の書き方・関数）の項目の形。本文は sql-*.ts・sparql-*.ts、例の結果は sql-results.json・sparql-results.json
// （tests/unit/reference.test.ts・reference-sparql.test.ts が作り、毎回照合する）。

export type Lang = "sql" | "sparql";
export const LANG_NAME: Record<Lang, string> = { sql: "SQL", sparql: "SPARQL" };

/** 章（右の欄の一覧の並び）。 */
const SQL_CHAPTERS = [
  ["start", "はじめに"],
  ["howto", "やりたいことから"],
  ["statement", "文の書き方"],
  ["condition", "条件と演算子"],
  ["function", "関数"],
  ["mikage", "MIKAGE の関数"],
  ["board", "ダッシュボードでの書き方"],
  ["oracle", "Oracle からの読み替え"],
  ["error", "エラーの直し方"],
] as const;
const SPARQL_CHAPTERS = [
  ["start", "はじめに"],
  ["howto", "やりたいことから"],
  ["statement", "文の書き方"],
  ["path", "つながりのたどり方"],
  ["condition", "条件と組み合わせ"],
  ["function", "関数"],
  ["names", "MIKAGE の名前"],
  ["sqldiff", "SQL からの読み替え"],
  ["error", "エラーの直し方"],
] as const;
export type Chapter = (typeof SQL_CHAPTERS | typeof SPARQL_CHAPTERS)[number][0];
export const CHAPTERS: Record<Lang, readonly (readonly [Chapter, string])[]> = { sql: SQL_CHAPTERS, sparql: SPARQL_CHAPTERS };
export const chapterName = (lang: Lang, c: Chapter): string => CHAPTERS[lang].find(([k]) => k === c)![1];

export interface Example {
  /** 例の前の一言（例が 1 つなら省ける）。 */
  title?: string;
  /** そのまま実行できる文。 */
  code: string;
  /** 書きかけの入力欄のカーソルの所に入れる部分（なければ文ごと置き換える）。 */
  part?: string;
  /** `:名前` の値。 */
  values?: Record<string, string>;
  /** 指標(名前) の式（テストで置き換えて実行する）。 */
  metrics?: Record<string, string>;
  /** 結果を載せない理由（実行した時刻・予報で変わる、など）。 */
  varies?: string;
}

export interface Item {
  /** 項目の名前（リンク・結果の控えの鍵。英小文字・数字・_）。 */
  id: string;
  /** 章の中の見出し。 */
  group: string;
  /** 見出しの名前（関数・構文・やりたいこと）。 */
  name: string;
  /** F1・入力の候補・エラーから引く語（大文字。関数は関数の名前）。 */
  keys?: string[];
  /** 検索の言い換え（空白区切り）。 */
  words?: string;
  /** 1 行の説明（一覧・入力の候補にも出す）。 */
  short: string;
  /** 書き方。 */
  form?: string;
  /** 値（引数・書式と、返す値）。 */
  args?: [name: string, text: string][];
  /** 説明（**太字**・`式`）。 */
  body?: string[];
  examples?: Example[];
  /** 注意。 */
  notes?: string[];
  /** Oracle での書き方。 */
  oracle?: string;
  /** 関連する項目の id。 */
  see?: string[];
}

/** 章つきの項目。 */
export interface Entry extends Item {
  chapter: Chapter;
}

/** 例の結果（列と行）。鍵は「項目の id/例の番号」。 */
export type Results = Record<string, { columns: string[]; rows: (string | number | null)[][] }>;
export const resultKey = (id: string, n: number): string => `${id}/${n}`;
