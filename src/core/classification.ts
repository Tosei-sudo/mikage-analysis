// 機密区分（設定ファイルの classification）: 区分の一覧と、表ごとの区分。使った表のうち、いちばん高い区分を画面の帯と保存するもの
// に付ける。計算は MIKAGE の core/classification.py と同じ（tests/compare/classification.test.ts で比べる）。設定がなければ何も出さ
// ない。見せないようにする・保存を止めるものではない。DOM なし。
import { computed, signal } from "@preact/signals-react";
import { tablesOfView, viewNamed } from "../schema/views";

export interface Level {
  name: string;
  /** ファイル名の頭に付ける印（【機2】）。"" の区分はどこにも出さない（監査ログには残る）。 */
  mark: string;
  color: string;
  /** 取扱いの一文（複製・転送は許可制）。 */
  note: string;
  /** 低い順の番号（いちばん低いものが 0）。 */
  rank: number;
  /** 列 SECURITY_LEVEL に入れる符号（"" は名前のまま入れる）。 */
  code: string;
  /** 英語の名前（"" はなし）。 */
  en: string;
}

export interface Classification {
  levels: Level[];
  /** tables にない表の区分。 */
  default: Level | null;
  /** 表の名前（大文字）→ 区分。 */
  tables: Map<string, Level>;
}

export const NONE: Classification = { levels: [], default: null, tables: new Map() };
/** 色の書いていない区分の色（白い文字が読める）。 */
export const COLOR = "#334155";
const NOT_IN_NAMES = /[\\/:*?"<>|\x00-\x1f]/g;
const TABLE = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/** 区分の名前を比べる形（全角・半角・大文字・小文字・前後の空白は問わない: 機密性２ = 機密性2）。 */
const keyOf = (name: unknown): string => String(name ?? "").normalize("NFKC").trim().toLowerCase();

/** 値や設定で、その区分とみなすもの: 名前・符号・英語。 */
const keysOf = (x: Level): string[] => [keyOf(x.name), keyOf(x.code), keyOf(x.en)].filter(Boolean);

/** 記録に入れる値（符号。なければ名前）。 */
export const valueOf = (x: Level): string => x.code || x.name;

/** 言い方（"name" 日本語・"en" 英語・"code" 符号。なければ名前）。 */
export const saidIn = (x: Level, words: string): string => (words === "en" ? x.en : words === "code" ? x.code : "") || x.name;

/** その名前・符号・英語の区分（一覧にない値は null）。 */
export function findLevel(c: Classification, value: unknown): Level | null {
  const key = keyOf(value);
  return key ? c.levels.find((x) => keysOf(x).includes(key)) ?? null : null;
}

/** 値を、人が見る区分の名前に（一覧にない値はそのまま）。 */
export const labelOf = (c: Classification, value: unknown): string => findLevel(c, value)?.name ?? String(value ?? "").trim();

/** SQL の LEVEL_NAME(値[, 'en'|'code']): 区分の値の、日本語の名前・英語・符号（空は NULL、一覧にない値はそのまま）。 */
export function levelName(value: unknown, words: unknown): string | null {
  const x = findLevel(current.value, value);
  return x ? saidIn(x, keyOf(words)) : keyOf(value) ? String(value) : null;
}

export const highest = (levels: Iterable<Level | null | undefined>): Level | null => {
  let out: Level | null = null;
  for (const x of levels) if (x && (!out || x.rank > out.rank)) out = x;
  return out;
};

/** 画面・図・報告書に出す区分か（印のない区分は出さない）。 */
export const shown = (x: Level | null | undefined): x is Level => Boolean(x?.mark);

/** 区分の色の上の文字の色: 白（薄い色の上は黒）。 */
export function inkOn(x: Level): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(x.color.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 150 ? "#ffffff" : "#111111";
}

/** 名前と取扱いを 1 行に。 */
export const lineOf = (x: Level): string => (x.note ? `${x.name}（${x.note}）` : x.name);

/** ファイル名の頭に区分の印（1 度だけ）。 */
export const markedName = (name: string, x: Level | null | undefined): string => (x?.mark && name && !name.startsWith(x.mark) ? x.mark + name : name);

/** その名前（符号・英語でも）の区分。一覧にない値はいちばん高い区分、空は null。 */
export function levelNamed(c: Classification, value: unknown): Level | null {
  if (!keyOf(value) || !c.levels.length) return null;
  return findLevel(c, value) ?? c.levels[c.levels.length - 1];
}

/** 表の区分（TBL_IMAGE_CATALOG_2 は TBL_IMAGE_CATALOG と同じ。ビューは tables になければ、もとの表のうちいちばん高いもの）。 */
export function levelOfTable(c: Classification, table: string): Level | null {
  const name = table.toUpperCase();
  const own = c.tables.get(name) ?? c.tables.get(name.replace(/_\d+$/, ""));
  if (own) return own;
  const view = viewNamed([name]);
  return (view ? c.tables.get(view) ?? highest(tablesOfView(view).map((t) => levelOfTable(c, t))) : null) ?? c.default;
}

/**
 * 画像カタログの区分の言い方（設定ファイルの imageCatalogs の securityLevel）: カタログの値 → 区分の名前か符号と、値のない画像
 * （空の値・区分の列のないカタログ）の区分（"" は表の区分）。
 */
export interface Words { values: Record<string, string>; default: string }
/** 値が区分の名前そのもののカタログ。 */
export const AS_WRITTEN: Words = { values: {}, default: "" };

/** カタログの値の、区分の名前か符号（values にない値はそのまま）。 */
export function nameByWords(w: Words | undefined, value: unknown): string {
  const key = keyOf(value);
  if (!key) return w?.default ?? "";
  return Object.entries(w?.values ?? {}).find(([word]) => keyOf(word) === key)?.[1] ?? String(value).trim();
}

/** どの表も出しうる画面の区分: 設定にある区分のうちいちばん高いもの。 */
export const levelOfScreen = (c: Classification): Level | null => highest([c.default, ...c.tables.values()]);

// ---- 設定ファイル --------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function levelFrom(value: unknown, at: string, rank: number, problems: string[]): Level | null {
  const v = typeof value === "string" ? { name: value } : value;
  if (!isObj(v) || typeof v.name !== "string" || !v.name.trim()) {
    problems.push(`${at} は区分の名前（文字列）か { code, name, en, mark, color, note } で指定`);
    return null;
  }
  const out: Level = { name: v.name.trim(), mark: "", color: COLOR, note: "", rank, code: "", en: "" };
  for (const k of ["code", "en", "mark", "note"] as const) {
    const x = k === "code" && Number.isInteger(v[k]) ? String(v[k]) : v[k];
    if (x === undefined || x === null) continue;
    if (typeof x === "string") out[k] = x.split(/\s+/).filter(Boolean).join(" ");
    else problems.push(`${at}.${k} は文字列で指定`);
  }
  const mark = out.mark.replace(NOT_IN_NAMES, "");
  if (mark !== out.mark) {
    problems.push(`${at}.mark はファイル名に使える文字で指定（\\ / : * ? " < > | は不可）`);
    out.mark = mark;
  }
  if (v.color !== undefined && v.color !== null) {
    if (typeof v.color === "string" && /^#[0-9a-f]{6}$/i.test(v.color.trim())) out.color = v.color.trim().toLowerCase();
    else problems.push(`${at}.color は #rrggbb で指定`);
  }
  return out;
}

/** classification: { levels: [{ code, name, en, mark, color, note }]（低い順）, default, tables: { TBL_…: 区分の名前か符号 } }（false・なしは区分なし）。 */
export function classificationOf(value: unknown, problems: string[]): Classification {
  if (value === undefined || value === null || value === false) return NONE;
  if (!isObj(value) || !Array.isArray(value.levels)) {
    problems.push("classification は { levels, default, tables } で指定（levels は区分を低い順に並べた配列）");
    return NONE;
  }
  const levels: Level[] = [];
  value.levels.forEach((v, i) => {
    const x = levelFrom(v, `classification.levels[${i}]`, levels.length, problems);
    if (!x) return;
    if (levels.some((o) => keyOf(o.name) === keyOf(x.name))) {
      problems.push(`classification.levels の「${x.name}」が重複`);
      return;
    }
    for (const [k, word] of [["code", "符号"], ["en", "英語"]] as const) {
      const other = keyOf(x[k]) ? levels.find((o) => keysOf(o).includes(keyOf(x[k]))) : undefined;
      if (!other) continue;
      problems.push(`classification.levels の「${x.name}」の ${k}（${word}）「${x[k]}」が「${other.name}」と重複。使わない`);
      x[k] = "";
    }
    const clash = levels.find((o) => keysOf(o).includes(keyOf(x.name)));
    if (clash) problems.push(`classification.levels の「${x.name}」が「${clash.name}」の符号か英語と重複`);
    else levels.push(x);
  });
  if (!levels.length) {
    problems.push("classification.levels に区分なし");
    return NONE;
  }
  for (const [k, said] of [["code", "符号）なし。この区分は名前のまま登録する"], ["en", "英語）なし。書き出しの英語の列には日本語の名前を書く"]] as const) {
    const without = levels.filter((x) => !x[k]);
    if (without.length && without.length < levels.length) problems.push(`classification.levels の${without.map((x) => `「${x.name}」`).join("・")}に ${k}（${said}`);
  }
  const top = levels[levels.length - 1];
  const all: Classification = { levels, default: null, tables: new Map() };
  const named = (name: unknown, at: string): Level => {
    const found = typeof name === "string" ? findLevel(all, name) : null;
    if (!found) problems.push(`${at} は levels の名前か符号（${levels.map((x) => x.name).join("・")}）で指定。いちばん高い「${top.name}」として扱う`);
    return found ?? top;
  };
  const out: Classification = { levels, default: named(value.default, "classification.default"), tables: new Map() };
  if (isObj(value.tables)) {
    for (const [table, name] of Object.entries(value.tables)) {
      if (!TABLE.test(table)) problems.push(`classification.tables の「${table}」は表の名前（TBL_OBSERVATION など）で指定`);
      else out.tables.set(table.toUpperCase(), named(name, `classification.tables.${table}`));
    }
  } else if (value.tables !== undefined && value.tables !== null) problems.push("classification.tables は { 表の名前: 区分の名前 } で指定");
  return out;
}

/** imageCatalogs の securityLevel: { values: { カタログの値: 区分の名前 }, default: 区分の名前 }。 */
export function wordsOf(value: unknown, problems: string[], at: string): Words {
  if (value === undefined || value === null) return AS_WRITTEN;
  if (!isObj(value)) {
    problems.push(`${at} は { values: { カタログの値: 区分の名前 }, default: 区分の名前 } で指定`);
    return AS_WRITTEN;
  }
  const out: Words = { values: {}, default: "" };
  if (isObj(value.values)) {
    for (const [word, name] of Object.entries(value.values)) {
      if (!keyOf(word)) problems.push(`${at}.values の空の値は ${at}.default で指定`);
      else if (typeof name !== "string" || !name.trim()) problems.push(`${at}.values の「${word}」は区分の名前（文字列）で指定`);
      else out.values[word.trim()] = name.trim();
    }
  } else if (value.values !== undefined && value.values !== null) problems.push(`${at}.values は { カタログの値: 区分の名前 } で指定`);
  if (typeof value.default === "string") out.default = value.default.trim();
  else if (value.default !== undefined && value.default !== null) problems.push(`${at}.default は区分の名前（文字列）で指定`);
  return out;
}

/** 言い方のうち、区分の一覧と合わないところ（一覧がない・一覧にない名前）。 */
export function wordsProblems(c: Classification, w: Words, at: string): string[] {
  const names = Object.entries(w.values).map(([word, name]) => [`${at}.values の「${word}」`, name]);
  if (w.default) names.push([`${at}.default`, w.default]);
  if (!names.length) return [];
  if (!c.levels.length) return [`${at} は classification（機密区分の表示）がないため使わない`];
  const top = c.levels[c.levels.length - 1].name;
  return names.filter(([, name]) => !findLevel(c, name))
    .map(([where]) => `${where} は classification.levels の名前か符号（${c.levels.map((x) => x.name).join("・")}）で指定。いちばん高い「${top}」として扱う`);
}

// ---- 今の設定 ------------------------------------------------------------------------------------

/** 開いている設定ファイルの区分（設定ファイルを開いたときに入れる: ui/sql/state.ts の configChanged）。 */
export const current = signal<Classification>(NONE);
/** どの表も開ける画面（ネットワーク図・SQL・地図・新着画像・空間 ETL・ダッシュボードの一覧）の区分。 */
export const screenLevel = computed(() => levelOfScreen(current.value));

// ---- 使った表 ------------------------------------------------------------------------------------

/** 使った表の名前 → 区分（読んだ行の 1 件ごとの区分も入れたもの。区分の設定がなければ null）。監査ログにも表の名前を書く。 */
export type Used = ReadonlyMap<string, Level | null>;
export const NOTHING: Used = new Map();

/** 表をまとめて（行は見ずに）。 */
export const usedTables = (names: Iterable<string>): Used => new Map([...names].map((n) => [n, levelOfTable(current.value, n)]));

/** 使った表をまとめる（同じ表は高いほうの区分）。 */
export function usedAll(list: Iterable<Used | null | undefined>): Used {
  const out = new Map<string, Level | null>();
  for (const u of list) for (const [name, x] of u ?? []) out.set(name, highest([out.get(name), x]));
  return out;
}

/** 使った表のうち、いちばん高い区分。 */
export const levelOf = (u: Used | null | undefined): Level | null => highest(u?.values() ?? []);

/** 1 件ごとの区分の役割（値は区分の符号か名前、空は表の区分）。 */
export const ROW_LEVEL = "securityLevel";
/** 値をそのまま使う表（連携元が付けた区分。表の区分より低いこともある）。ほかの表の値は、表の区分より上げるだけ。 */
const AS_GIVEN = new Set(["TBL_IMAGE_CATALOG"]);

/** 1 件ごとの区分を読む表なら、その属性名（区分の設定がない・その役割のない表は ""）。 */
export const rowLevelColumn = (t: { roles: Record<string, string> }): string => (current.value.levels.length ? t.roles[ROW_LEVEL] ?? "" : "");

/**
 * サーバーから読んだ行の区分の値を、区分の名前に（MIKAGE の row_label と同じ）: 符号・英語・カタログの言い方で入っていても、SQL の
 * 答えにもグラフにも名前で出し、符号の行と名前の行を同じ区分として数える。空・一覧にない値はそのまま。読み替えるものがなければ null。
 * サーバーの値とは違う文字になるので、この列の条件とつなぐ列の値はサーバーへ送らない（sql/plan.ts）。
 */
export function rowLabel(t: { roles: Record<string, string>; words?: Words }): { column: string; say: (value: unknown) => unknown } | null {
  const c = current.value;
  const column = rowLevelColumn(t);
  if (!column || !(c.levels.some((x) => x.code || x.en) || Object.keys(t.words?.values ?? {}).length)) return null;
  return { column: column.toLowerCase(), say: (v) => (keyOf(v) ? labelOf(c, nameByWords(t.words, v)) : v) };
}

/** 行に付いた区分の値（空は表の区分）から（MIKAGE の of_image・of_item と同じ決め方）。値がなければ表の区分。 */
export function levelOfValues(table: string, values: Iterable<unknown>): Level | null {
  const c = current.value;
  const own = levelOfTable(c, table);
  const given = AS_GIVEN.has(table);
  const found = [...values].map((v) => (given ? levelNamed(c, v) ?? own : highest([own, levelNamed(c, v)])));
  return found.length ? highest(found) : own;
}

/** SQL・SPARQL が読む表（sql/esri-read.ts の Table のうち、ここで見るもの）。 */
interface TableLike { name: string; kind: string; roles: Record<string, string>; words?: Words }

/** 読んだ行の区分（値は rowLabel で読み替えたもの）。 */
export function levelOfRows(t: TableLike, columns: readonly { name: string }[], rows: readonly (readonly unknown[])[]): Level | null {
  const column = rowLevelColumn(t).toLowerCase();
  const at = column ? columns.findIndex((x) => x.name.toLowerCase() === column) : -1;
  // 区分の列のないカタログは、どの画像も「値なし」（words.default）。列があるのに読んでいないときは表の区分
  const values = at >= 0 ? [...new Set(rows.map((r) => r[at] ?? ""))] : !column && rows.length && t.words?.default ? [""] : [];
  return levelOfValues(t.kind || t.name, values.map((v) => (keyOf(v) ? v : t.words?.default ?? "")));
}

/** 読んだ表（readTables・readSparql の答え）から。 */
export const usedOf = (reads: Iterable<{ table: TableLike; columns: readonly { name: string }[]; rows: readonly (readonly unknown[])[] }>): Used =>
  usedAll([...reads].map((r) => new Map([[r.table.name, levelOfRows(r.table, r.columns, r.rows)]])));
