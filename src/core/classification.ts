// 機密区分（設定ファイルの classification）: レベル 1 つと情報の種類いくつでも（秘密・営業情報・技術情報）の一覧と、表ごとの区分。使った表の
// うち、いちばん高いレベルに情報の種類をすべて足したものを、画面の帯と保存するものに付ける（tsudo 2026-12-24「高いレベルに全種類」）。
// 計算は MIKAGE の core/classification.py と同じ（tests/compare/classification.test.ts で比べる）。設定がなければ何も出さない。見せない
// ようにする・保存を止めるものではない。DOM なし。
import { computed, signal } from "@preact/signals-react";
import { tablesOfView, viewNamed } from "../schema/views";

/** レベルと情報の種類に共通のもの。 */
interface Entry {
  name: string;
  /** レベル: ファイル名の頭に付ける印（【機2】。"" のレベルはどこにも出さない。監査ログには残る）。情報の種類: 印のかっこの中の短い言い方（"" は名前）。 */
  mark: string;
  /** 低い順・設定の順の番号（はじめが 0）。 */
  rank: number;
  /** 列に入れる符号（"" は名前のまま入れる）。 */
  code: string;
  /** 英語の名前（"" はなし）。書き出すときの読み替えだけに使い、英語から区分には戻さない（ちがう区分と同じ英語でもよい）。 */
  en: string;
}
/** レベル（秘密・極秘 など）。 */
export interface Level extends Entry {
  color: string;
  /** 取扱いの一文（複製・転送は許可制）。 */
  note: string;
}
/** 情報の種類（営業情報・技術情報・特許 など）。 */
export type Category = Entry;

/** 区分: レベル 1 つと情報の種類（設定の順）。name・mark などは、人が見る形（marking で作る）。 */
export interface Marking {
  level: Level;
  categories: Category[];
  /** 秘密・営業情報・技術情報 */
  name: string;
  /** 【秘・営業・技術】（"" はどこにも出さない）。 */
  mark: string;
  color: string;
  note: string;
  rank: number;
}

export interface Classification {
  levels: Level[];
  categories: Category[];
  /** tables にない表の区分。 */
  default: Marking | null;
  /** 表の名前（大文字）→ 区分。 */
  tables: Map<string, Marking>;
}

export const NONE: Classification = { levels: [], categories: [], default: null, tables: new Map() };
/** 色の書いていない区分の色（白い文字が読める）。 */
export const COLOR = "#334155";
const NOT_IN_NAMES = /[\\/:*?"<>|\x00-\x1f]/g;
const TABLE = /^[\p{L}_][\p{L}\p{N}_]*$/u;
/** 2 つの列を 1 つの文にするときの、レベルと情報の種類の間（join）と、情報の種類どうしの間。 */
const PARTS = "//";
const LIST = /[,、;]/;

const textOf = (v: unknown): string => String(v ?? "").trim();
/** 区分の名前を比べる形（全角・半角・大文字・小文字・前後の空白は問わない: 機密性２ = 機密性2）。 */
const keyOf = (name: unknown): string => String(name ?? "").normalize("NFKC").trim().toLowerCase();

/** 値や設定で、それとみなすもの: 名前と符号。 */
const keysOf = (x: Entry): string[] => [keyOf(x.name), keyOf(x.code)].filter(Boolean);

/** 列 SECURITY_LEVEL・SECURITY_CATEGORY の値を 1 つの文に（レベル//種類,種類。MIKAGE に渡す形もこれ）。 */
export const join = (level: unknown, categories: unknown = ""): string => (textOf(categories) ? `${textOf(level)}${PARTS}${textOf(categories)}` : textOf(level));

/** 区分の文を 2 つの列の値に（なければ ""）。 */
export function split(value: unknown): [string, string] {
  const text = textOf(value);
  const at = text.indexOf(PARTS);
  return at < 0 ? [text, ""] : [text.slice(0, at).trim(), text.slice(at + PARTS.length).trim()];
}

/** 記録に入れる値（符号。なければ名前）。 */
export const valueOf = (x: Entry): string => x.code || x.name;

/** 言い方（"name" 日本語・"en" 英語・"code" 符号。なければ名前）。 */
export const saidIn = (x: Entry, words: string): string => (words === "en" ? x.en : words === "code" ? x.code : "") || x.name;

/** 情報の種類をいくつか並べるときの間（言い方ごと）。 */
const between = (words: string): string => (words === "en" ? ", " : words === "code" ? "," : "・");

/** 区分の言い方。part: レベルだけ・情報の種類だけ。 */
export function saidOf(m: Pick<Marking, "level" | "categories">, words = "name", part: "" | "level" | "category" = ""): string {
  const categories = m.categories.map((c) => saidIn(c, words));
  if (part === "level") return saidIn(m.level, words);
  if (part === "category") return categories.join(between(words));
  return [saidIn(m.level, words), ...categories].join("・");
}

/** 区分を記録に入れる文（join）に。 */
export const markingValue = (m: Marking): string => join(valueOf(m.level), m.categories.map(valueOf).join(","));

/** レベルの印のかっこの中に、情報の種類を（【秘】と営業・技術 → 【秘・営業・技術】）。 */
function markWith(level: Level, categories: Category[]): string {
  if (!level.mark || !categories.length) return level.mark;
  const chars = [...level.mark];
  let end = chars.length;
  while (end && !/[\p{L}\p{N}]/u.test(chars[end - 1])) end--;
  end ||= chars.length;
  return [...chars.slice(0, end), ...categories.map((c) => `・${c.mark || c.name}`), ...chars.slice(end)].join("");
}

/** 区分を作る。 */
export const marking = (level: Level, categories: Category[] = []): Marking =>
  ({ level, categories, name: saidOf({ level, categories }), mark: markWith(level, categories), color: level.color, note: level.note, rank: level.rank });

/** 設定の順（一覧にないものは後ろに、名前の順）。 */
const inOrder = (list: Iterable<Category>): Category[] =>
  [...list].map((c) => [c, keyOf(c.name)] as const).sort(([a, x], [b, y]) => a.rank - b.rank || (x < y ? -1 : x > y ? 1 : 0)).map(([c]) => c);

/** その名前か符号のレベル（区分の文ならそのレベル。一覧にない値は null）。 */
export function findLevel(c: Classification, value: unknown): Level | null {
  const key = keyOf(split(value)[0]);
  return key ? c.levels.find((x) => keysOf(x).includes(key)) ?? null : null;
}

const findCategory = (c: Classification, word: string): Category | undefined => {
  const key = keyOf(word);
  return key ? c.categories.find((x) => keysOf(x).includes(key)) : undefined;
};

/** 1 語の情報の種類: 1 つか、人が読む形で並べたもの（営業情報・技術情報。長い名前から当てる）。一覧にないものは書いたまま。 */
function readCategories(c: Classification, word: string): Category[] {
  const parts = word.split("・").filter((p) => keyOf(p));
  const out: Category[] = [];
  let rest: string[] = [];
  const written = () => {
    const name = rest.join("・").trim();
    rest = [];
    if (name) out.push({ name, mark: "", rank: c.categories.length, code: "", en: "" });
  };
  for (let i = 0; i < parts.length;) {
    let j = parts.length;
    while (j > i && !findCategory(c, parts.slice(i, j).join("・"))) j--;
    if (j === i) rest.push(parts[i++]);
    else {
      written();
      out.push(findCategory(c, parts.slice(i, j).join("・"))!);
      i = j;
    }
  }
  written();
  return out;
}

/** 列 SECURITY_CATEGORY の値（名前か符号。「,」「、」「;」区切り、人が読む「・」でも）の情報の種類（1 つずつ、設定の順）。 */
export function categoriesOf(c: Classification, value: unknown): Category[] {
  const found = new Map<string, Category>();
  for (const word of textOf(value).split(LIST)) for (const x of readCategories(c, word)) if (!found.has(keyOf(x.name))) found.set(keyOf(x.name), x);
  return inOrder(found.values());
}

/** 区分の文を、人が見る名前に（一覧にない値はそのまま）。 */
export function labelOf(c: Classification, value: unknown): string {
  const [level, categories] = split(value);
  return [findLevel(c, level)?.name ?? level, ...categoriesOf(c, categories).map((x) => x.name)].filter(Boolean).join("・");
}

/** SQL の LEVEL_NAME(値[, 'en'|'code']): 区分の値の、日本語の名前・英語・符号（空は NULL、一覧にない値はそのまま）。 */
export function levelName(value: unknown, words: unknown): string | null {
  const x = findLevel(current.value, value);
  return x ? saidIn(x, keyOf(words)) : keyOf(value) ? String(value) : null;
}

/** SQL の CATEGORY_NAME(値[, 'en'|'code']): 情報の種類の値の、日本語の名前・英語・符号（空は NULL、一覧にない種類はそのまま）。 */
export function categoryName(value: unknown, words: unknown): string | null {
  const said = keyOf(words);
  return categoriesOf(current.value, value).map((x) => saidIn(x, said)).join(between(said)) || null;
}

/** SQL の HAS_CATEGORY(値, '営業情報'): その情報の種類（名前か符号。いくつかなら、そのすべて）が付いているか。 */
export function hasCategory(value: unknown, wanted: unknown): boolean {
  const there = new Set(categoriesOf(current.value, value).map((x) => keyOf(x.name)));
  const asked = categoriesOf(current.value, wanted);
  return asked.length > 0 && asked.every((x) => there.has(keyOf(x.name)));
}

/** いくつかを重ねた区分: いちばん高いレベルに、情報の種類をすべて。 */
export function highest(list: Iterable<Marking | null | undefined>): Marking | null {
  const given = [...list].filter((x): x is Marking => Boolean(x));
  if (!given.length) return null;
  const top = given.reduce((a, b) => (b.rank > a.rank ? b : a));
  const all = new Map(given.flatMap((m) => m.categories.map((c) => [keyOf(c.name), c] as const)));
  // 足すものがなければ、そのもの（画面を描き直さない）
  return given.find((m) => m.rank === top.rank && m.categories.length === all.size) ?? marking(top.level, inOrder(all.values()));
}

/** over が base より高いレベルか、base にない情報の種類を持つか（重ねると変わるか）。 */
export const adds = (over: Marking | null, base: Marking | null): boolean => Boolean(over) && highest([base, over])!.name !== base?.name;

/** 画面・図・報告書に出す区分か（印のない区分は出さない）。 */
export const shown = (x: Marking | null | undefined): x is Marking => Boolean(x?.level.mark);

/** 区分の色の上の文字の色: 白（薄い色の上は黒）。 */
export function inkOn(x: Pick<Marking, "color">): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(x.color.slice(i, i + 2), 16));
  return 0.299 * r + 0.587 * g + 0.114 * b < 150 ? "#ffffff" : "#111111";
}

/** 名前と取扱いを 1 行に。 */
export const lineOf = (x: Pick<Marking, "name" | "note">): string => (x.note ? `${x.name}（${x.note}）` : x.name);

/** ファイル名の頭に区分の印（1 度だけ）。 */
export const markedName = (name: string, x: Marking | null | undefined): string => (x?.mark && name && !name.startsWith(x.mark) ? x.mark + name : name);

/** 区分の文（join）の区分。一覧にないレベルはいちばん高いもの、情報の種類だけならいちばん低いもの、空は null。 */
export function levelNamed(c: Classification, value: unknown): Marking | null {
  if (!c.levels.length) return null;
  const [level, text] = split(value);
  const categories = categoriesOf(c, text);
  if (!keyOf(level)) return categories.length ? marking(c.levels[0], categories) : null;
  return marking(findLevel(c, level) ?? c.levels[c.levels.length - 1], categories);
}

/** 表の区分（TBL_IMAGE_CATALOG_2 は TBL_IMAGE_CATALOG と同じ。ビューは tables になければ、もとの表を重ねたもの）。 */
export function levelOfTable(c: Classification, table: string): Marking | null {
  const name = table.toUpperCase();
  const own = c.tables.get(name) ?? c.tables.get(name.replace(/_\d+$/, ""));
  if (own) return own;
  const view = viewNamed([name]);
  return (view ? c.tables.get(view) ?? highest(tablesOfView(view).map((t) => levelOfTable(c, t))) : null) ?? c.default;
}

// ---- 画像カタログの言い方と、外部のカタログの対比表 ------------------------------------------------------

/** 対比表の 1 行: 属性 column の値が match（* は任意の文字）なら、レベル（"" は決めない）と情報の種類。 */
export interface Rule { column: string; match: string; level: string; categories: string[] }
/**
 * 画像カタログの区分の言い方（設定ファイルの imageCatalogs の fields と securityLevel）: 職場の名前か符号の入った属性 level・category
 * （"" はなし）、外部のカタログの対比表 rules、どの属性も空の画像の区分 default（"" は表の区分）。
 */
export interface Words { level: string; category: string; rules: Rule[]; default: string }
/** 役割のとおりの列だけの表。 */
export const AS_WRITTEN: Words = { level: "", category: "", rules: [], default: "" };

const patterns = new Map<string, RegExp>();
function meets(rule: Rule, value: string): boolean {
  let re = patterns.get(rule.match);
  if (!re) patterns.set(rule.match, (re = new RegExp(`^(?:${keyOf(rule.match).split("*").map((p) => p.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^]*")})$`, "u")));
  return re.test(keyOf(value));
}

/** 画像の区分の文（join）: 当たった行をすべて重ねる。レベルの決まらない値は、書いてあるまま区分の名前か符号として見る。 */
export function valueByWords(c: Classification, w: Words, get: (column: string) => unknown): string {
  let said = w.level ? textOf(get(w.level)) : "";
  const levels: string[] = [];
  const categories = w.category ? [textOf(get(w.category))] : [];
  for (const rule of w.rules) {
    const word = textOf(get(rule.column));
    if (!word) continue;
    said ||= rule.level ? word : "";
    if (!meets(rule, word)) continue;
    if (rule.level) levels.push(rule.level);
    categories.push(...rule.categories);
  }
  let own: string;
  if (levels.length) {
    const top = highest(levels.map((x) => levelNamed(c, x)));
    own = top ? valueOf(top.level) : levels[0];
  } else {
    const [level, more] = split(said || w.default);
    own = level;
    categories.push(more);
  }
  return join(own, categories.filter(Boolean).join(","));
}

/** どの表も出しうる画面の区分: 設定にある区分を重ねたもの。 */
export const levelOfScreen = (c: Classification): Marking | null => highest([c.default, ...c.tables.values()]);

// ---- 設定ファイル --------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isColumn = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_.]+$/.test(v);

/** レベルか情報の種類の文字の項目（keys。それぞれ 1 行に）。名前がなければ null。 */
function entryFrom(value: unknown, at: string, what: string, keys: string[], problems: string[]): (Record<string, string> & { name: string }) | null {
  const v = typeof value === "string" ? { name: value } : value;
  if (!isObj(v) || typeof v.name !== "string" || !v.name.trim()) {
    problems.push(`${at} は${what}の名前（文字列）か { ${["code", "name", "en", "mark", ...keys.filter((k) => !["code", "en", "mark"].includes(k))].join(", ")} } で指定`);
    return null;
  }
  const out: Record<string, string> & { name: string } = { name: v.name.trim() };
  for (const k of keys) {
    const x = k === "code" && Number.isInteger(v[k]) ? String(v[k]) : v[k];
    if (x === undefined || x === null || k === "color") continue;
    if (typeof x === "string") out[k] = x.split(/\s+/).filter(Boolean).join(" ");
    else problems.push(`${at}.${k} は文字列で指定`);
  }
  const mark = (out.mark ?? "").replace(NOT_IN_NAMES, "");
  if (mark !== (out.mark ?? "")) {
    problems.push(`${at}.mark はファイル名に使える文字で指定（\\ / : * ? " < > | は不可）`);
    out.mark = mark;
  }
  return out;
}

function levelFrom(value: unknown, at: string, rank: number, problems: string[]): Level | null {
  const x = entryFrom(value, at, "区分", ["code", "en", "mark", "note", "color"], problems);
  if (!x) return null;
  for (const k of ["name", "code"]) if (/\/{2,}/.test(x[k] ?? "")) {
    problems.push(`${at}.${k} に「//」は使用不可`);
    x[k] = x[k].replace(/\/{2,}/g, "/");
  }
  const out: Level = { name: x.name, mark: x.mark ?? "", color: COLOR, note: x.note ?? "", rank, code: x.code ?? "", en: x.en ?? "" };
  const color = isObj(value) ? value.color : undefined;
  if (color !== undefined && color !== null) {
    if (typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color.trim())) out.color = color.trim().toLowerCase();
    else problems.push(`${at}.color は #rrggbb で指定`);
  }
  return out;
}

function categoryFrom(value: unknown, at: string, rank: number, problems: string[]): Category | null {
  const x = entryFrom(value, at, "情報の種類", ["code", "en", "mark"], problems);
  if (!x) return null;
  const not = /\/{2,}|[,、;]/;
  for (const k of ["name", "code"]) if (not.test(x[k] ?? "")) {
    problems.push(`${at}.${k} に「,」「、」「;」「//」は使用不可`);
    x[k] = x[k].replace(new RegExp(not, "g"), "・");
  }
  return { name: x.name, mark: x.mark ?? "", rank, code: x.code ?? "", en: x.en ?? "" };
}

/** 一覧（それぞれ自分だけの名前と符号を持つ）。 */
function entries<E extends Entry>(values: unknown[], at: string, make: (v: unknown, at: string, rank: number, problems: string[]) => E | null, problems: string[]): E[] {
  const out: E[] = [];
  values.forEach((v, i) => {
    const x = make(v, `${at}[${i}]`, out.length, problems);
    if (!x) return;
    if (out.some((o) => keyOf(o.name) === keyOf(x.name))) {
      problems.push(`${at} の「${x.name}」が重複`);
      return;
    }
    const other = x.code ? out.find((o) => keysOf(o).includes(keyOf(x.code))) : undefined;
    if (other) {
      problems.push(`${at} の「${x.name}」の code（符号）「${x.code}」が「${other.name}」と重複。使わない`);
      x.code = "";
    }
    const clash = out.find((o) => keysOf(o).includes(keyOf(x.name)));
    if (clash) problems.push(`${at} の「${x.name}」が「${clash.name}」の符号と重複`);
    else out.push(x);
  });
  for (const [k, said] of [["code", "符号）なし。名前のまま登録する"], ["en", "英語）なし。書き出しの英語の列には日本語の名前を書く"]] as const) {
    const without = out.filter((x) => !x[k]);
    if (without.length && without.length < out.length) problems.push(`${at} の${without.map((x) => `「${x.name}」`).join("・")}に ${k}（${said}`);
  }
  return out;
}

const namesOf = (list: Entry[]): string => list.map((x) => x.name).join("・");

/** 設定に書いた区分（レベルの名前か { level, categories }）を 1 つの文に（どちらでもなければ null）。 */
function markingText(value: unknown): string | null {
  if (typeof value === "string") return value.trim();
  if (!isObj(value)) return null;
  const level = "level" in value ? value.level : "";
  const categories = "categories" in value ? value.categories : [];
  if (typeof level !== "string" || !Array.isArray(categories) || !categories.every((c) => typeof c === "string" && keyOf(c))) return null;
  return join(level, categories.map((c: string) => c.trim()).join(","));
}

/** 設定に書いた区分のうち、一覧にないもの。 */
function unlisted(c: Classification, text: string, at: string): string[] {
  const [level, categories] = split(text);
  const out: string[] = [];
  if (!findLevel(c, level)) out.push(`${at} は classification.levels の名前か符号（${namesOf(c.levels)}）で指定。いちばん高い「${c.levels[c.levels.length - 1].name}」として扱う`);
  const known = new Set(c.categories.flatMap(keysOf));
  for (const x of categoriesOf(c, categories)) {
    if (!known.has(keyOf(x.name))) out.push(`${at} の情報の種類「${x.name}」は classification.categories（${namesOf(c.categories) || "なし"}）になし。書いたまま表示する`);
  }
  return out;
}

const MARKING = "区分の名前か { level: 区分の名前, categories: [情報の種類の名前] }";

/**
 * classification: { levels: [{ code, name, en, mark, color, note }]（低い順）, categories: [{ code, name, en, mark }], default,
 * tables: { TBL_…: 区分の名前か符号、または { level, categories } } }（false・なしは区分なし）。
 */
export function classificationOf(value: unknown, problems: string[]): Classification {
  if (value === undefined || value === null || value === false) return NONE;
  if (!isObj(value) || !Array.isArray(value.levels)) {
    problems.push("classification は { levels, categories, default, tables } で指定（levels は区分を低い順に並べた配列）");
    return NONE;
  }
  const levels = entries(value.levels, "classification.levels", levelFrom, problems);
  if (!levels.length) {
    problems.push("classification.levels に区分なし");
    return NONE;
  }
  const given = value.categories ?? null;
  if (given !== null && !Array.isArray(given)) problems.push("classification.categories は情報の種類の配列で指定");
  const categories = Array.isArray(given) ? entries(given, "classification.categories", categoryFrom, problems) : [];
  const top = levels[levels.length - 1];
  const all: Classification = { levels, categories, default: null, tables: new Map() };
  const named = (said: unknown, at: string): Marking => {
    const text = markingText(said);
    if (text === null && said !== null && said !== undefined) problems.push(`${at} は${MARKING} で指定。いちばん高い「${top.name}」として扱う`);
    else problems.push(...unlisted(all, text ?? "", at));
    return marking(findLevel(all, text) ?? top, categoriesOf(all, split(text)[1]));
  };
  const out: Classification = { ...all, default: named(value.default, "classification.default") };
  if (isObj(value.tables)) {
    for (const [table, said] of Object.entries(value.tables)) {
      if (!TABLE.test(table)) problems.push(`classification.tables の「${table}」は表の名前（TBL_OBSERVATION など）で指定`);
      else out.tables.set(table.toUpperCase(), named(said, `classification.tables.${table}`));
    }
  } else if (value.tables !== undefined && value.tables !== null) problems.push("classification.tables は { 表の名前: 区分の名前 } で指定");
  return out;
}

/**
 * imageCatalogs の securityLevel: { rules: [{ field, match, level, categories }], default: 区分 }。level・category はカタログの
 * fields.securityLevel（field を省いた行もこれを見る）・fields.securityCategory。
 */
export function wordsOf(value: unknown, problems: string[], at: string, level = "", category = ""): Words {
  const out: Words = { level, category, rules: [], default: "" };
  if (value === undefined || value === null) return out;
  if (!isObj(value)) {
    problems.push(`${at} は { rules: [{ field, match, level, categories }], default } で指定`);
    return out;
  }
  const given = value.rules ?? null;
  if (given !== null && !Array.isArray(given)) problems.push(`${at}.rules は { field, match, level, categories } の配列で指定`);
  (Array.isArray(given) ? given : []).forEach((r: unknown, i: number) => {
    const here = `${at}.rules[${i}]`;
    if (!isObj(r)) {
      problems.push(`${here} は { field, match, level, categories } で指定`);
      return;
    }
    const column = r.field || level;
    const match = Number.isInteger(r.match) ? String(r.match) : r.match;
    const said = markingText(Object.fromEntries(["level", "categories"].filter((k) => r[k] !== undefined && r[k] !== null).map((k) => [k, r[k]])));
    if (!isColumn(column)) problems.push(`${here}.field はカタログの属性名で指定（省略は fields.securityLevel があるときだけ可能）`);
    else if (typeof match !== "string" || !keyOf(match)) problems.push(`${here}.match はカタログの値で指定（* は任意の文字。空の値は ${at}.default で指定）`);
    else if (!said) problems.push(`${here} に level（区分の名前）か categories（情報の種類の名前の配列）を指定`);
    else {
      const [own, more] = split(said);
      out.rules.push({ column, match: match.trim(), level: own, categories: more.split(LIST).filter(Boolean) });
    }
  });
  if (value.default !== undefined && value.default !== null) {
    const said = markingText(value.default);
    if (said === null) problems.push(`${at}.default は${MARKING} で指定`);
    out.default = said ?? "";
  }
  return out;
}

/** 言い方のうち、区分の一覧と合わないところ（一覧がない・一覧にない名前）。 */
export function wordsProblems(c: Classification, w: Words, at: string): string[] {
  if (!w.rules.length && !w.default) return [];
  if (!c.levels.length) return [`${at} は classification（機密区分の表示）がないため使わない`];
  // （情報の種類だけの行は、レベルを言わない）
  const out = w.rules.flatMap((r) => unlisted(c, join(r.level || c.levels[0].name, r.categories.join(",")), `${at}.rules の「${r.match}」`));
  return [...out, ...(w.default ? unlisted(c, w.default, `${at}.default`) : [])];
}

// ---- 今の設定 ------------------------------------------------------------------------------------

/** 開いている設定ファイルの区分（設定ファイルを開いたときに入れる: ui/sql/state.ts の configChanged）。 */
export const current = signal<Classification>(NONE);
/** どの表も開ける画面（ネットワーク図・SQL・地図・新着画像・空間 ETL・ダッシュボードの一覧）の区分。 */
export const screenLevel = computed(() => levelOfScreen(current.value));

// ---- 使った表 ------------------------------------------------------------------------------------

/** 使った表の名前 → 区分（読んだ行の 1 件ごとの区分も入れたもの。区分の設定がなければ null）。監査ログにも表の名前を書く。 */
export type Used = ReadonlyMap<string, Marking | null>;
export const NOTHING: Used = new Map();

/** 表をまとめて（行は見ずに）。 */
export const usedTables = (names: Iterable<string>): Used => new Map([...names].map((n) => [n, levelOfTable(current.value, n)]));

/** 使った表をまとめる（同じ表は重ねた区分）。 */
export function usedAll(list: Iterable<Used | null | undefined>): Used {
  const out = new Map<string, Marking | null>();
  for (const u of list) for (const [name, x] of u ?? []) out.set(name, highest([out.get(name), x]));
  return out;
}

/** 使った表を重ねた区分。 */
export const levelOf = (u: Used | null | undefined): Marking | null => highest(u?.values() ?? []);

/** 1 件ごとの区分の役割（値は区分の符号か名前、空は表の区分）と、情報の種類の役割。 */
const ROW_LEVEL = "securityLevel";
const ROW_CATEGORY = "securityCategory";
/** 値をそのまま使う表（連携元が付けた区分。表の区分より低いこともある）。ほかの表の値は、表の区分より上げる・足すだけ。 */
const AS_GIVEN = new Set(["TBL_IMAGE_CATALOG"]);

/** SQL・SPARQL の列（外部のカタログの対比表で振り分けたもの。カタログの元の列はそのまま）。 */
const LEVEL_COLUMN = "SECURITY_LEVEL";
const CATEGORY_COLUMN = "SECURITY_CATEGORY";
export const COLUMN_TITLES = { level: "機密区分", category: "情報の種類" } as const;

/** SQL・SPARQL が読む表（sql/esri-read.ts の Table のうち、ここで見るもの）。 */
export interface TableLike { name: string; kind: string; roles: Record<string, string>; words?: Words }

/** SQL・SPARQL の表の役割: 対比表のあるカタログの区分は、振り分けて作る列に。 */
export const analysisRoles = (roles: Record<string, string>, words?: Words): Record<string, string> =>
  (words?.rules.length ? { ...roles, [ROW_LEVEL]: LEVEL_COLUMN, [ROW_CATEGORY]: CATEGORY_COLUMN } : roles);

/** 1 件ごとの区分を読む表なら、その列（区分の設定がない・その役割のない表は []）。 */
export const rowLevelColumns = (t: { roles: Record<string, string> }): string[] =>
  (current.value.levels.length ? [t.roles[ROW_LEVEL], t.roles[ROW_CATEGORY]].filter(Boolean) : []);

/** 表の行の区分の列を、画面に出す値に（rowSays）。 */
export interface Said {
  /** 出す列（小文字）→ レベルか情報の種類か。 */
  columns: Map<string, "level" | "category">;
  /** 作る列（カタログにないもの）の名前。 */
  made: [string, "level" | "category"][];
  /** そのために読む属性。 */
  reads: string[];
  /** 行（get: 属性の値）→ 出す列（小文字）の値。 */
  of: (get: (column: string) => unknown) => Map<string, unknown>;
}

/**
 * サーバーから読んだ行の区分の値を、名前に（MIKAGE の row_says と同じ）: 符号・外部のカタログの決まり（対比表）で入っていても、SQL の答え
 * にもグラフにも名前で出し、符号の行と名前の行を同じ区分として数える。空・一覧にない値はそのまま。読み替えるものがなければ null。
 * サーバーの値とは違う文字になるので、この列の条件とつなぐ列の値はサーバーへ送らない（sql/plan.ts）。
 */
export function rowSays(t: { roles: Record<string, string>; words?: Words }): Said | null {
  const c = current.value;
  if (!c.levels.length) return null;
  const { words } = t;
  const names = (text: unknown) => categoriesOf(c, text).map((x) => x.name).join("・");
  if (words?.rules.length) {
    const reads = [...new Set([words.level, words.category, ...words.rules.map((r) => r.column)].filter(Boolean))];
    return {
      columns: new Map([[LEVEL_COLUMN.toLowerCase(), "level"], [CATEGORY_COLUMN.toLowerCase(), "category"]]), made: [[LEVEL_COLUMN, "level"], [CATEGORY_COLUMN, "category"]], reads,
      of: (get) => {
        const [level, categories] = split(valueByWords(c, words, get));
        return new Map([[LEVEL_COLUMN.toLowerCase(), (findLevel(c, level)?.name ?? level) || null], [CATEGORY_COLUMN.toLowerCase(), names(categories) || null]]);
      },
    };
  }
  const level = c.levels.some((x) => x.code) ? t.roles[ROW_LEVEL] : "";
  const category = t.roles[ROW_CATEGORY];
  const reads = [level, category].filter(Boolean);
  if (!reads.length) return null;
  return {
    columns: new Map([...(level ? [[level.toLowerCase(), "level"] as const] : []), ...(category ? [[category.toLowerCase(), "category"] as const] : [])]), made: [], reads,
    of: (get) => new Map(reads.map((name) => {
      const v = get(name);
      return [name.toLowerCase(), !textOf(v) ? v : name === level ? findLevel(c, v)?.name ?? textOf(v) : names(v)];
    })),
  };
}

/** 行の区分の文（join。属性の値から。対比表のないところは役割の列）。 */
export const rowValue = (t: { roles: Record<string, string>; words?: Words }, get: (column: string) => unknown): string =>
  valueByWords(current.value, t.words ?? { ...AS_WRITTEN, level: t.roles[ROW_LEVEL] ?? "", category: t.roles[ROW_CATEGORY] ?? "" }, get);

/** 行に付いた区分の文（空は表の区分）から（MIKAGE の of_image・of_item と同じ決め方）。 */
export function levelOfValue(table: string, value: unknown): Marking | null {
  const c = current.value;
  const said = levelNamed(c, value);
  return AS_GIVEN.has(table) && keyOf(split(value)[0]) ? said : highest([levelOfTable(c, table), said]);
}
/** 行に付いた区分の文をまとめて。値がなければ表の区分。 */
export function levelOfValues(table: string, values: Iterable<unknown>): Marking | null {
  const found = [...values].map((v) => levelOfValue(table, v));
  return found.length ? highest(found) : levelOfTable(current.value, table);
}

/** SQL・SPARQL の表の、区分を引く名前（TBL_…。ビューなどは表の名前）。 */
export const levelTable = (t: Pick<TableLike, "name" | "kind">): string => t.kind || t.name;

/** 行の区分が、表の区分より低いこともある表か（連携元の値をそのまま使う画像カタログ）。 */
export const givenByRow = (t: TableLike): boolean => AS_GIVEN.has(levelTable(t)) && Boolean(t.roles[ROW_LEVEL]);

/** 読んだ行（値は rowSays で読み替えたもの）の区分の文を引く。行ごとの区分のない表・その列を読んでいないときは null（表の区分）。 */
export function sayerOf(t: TableLike, columns: readonly { name: string }[]): ((row: readonly unknown[]) => string) | null {
  const indexOf = (name: string | undefined) => (name && current.value.levels.length ? columns.findIndex((x) => x.name.toLowerCase() === name.toLowerCase()) : -1);
  const [level, category] = [indexOf(t.roles[ROW_LEVEL]), indexOf(t.roles[ROW_CATEGORY])];
  const [own, more] = split(t.words?.default ?? "");
  if (level < 0 && category < 0 && (t.roles[ROW_LEVEL] || !(own || more))) return null;
  // 値のない画像は、カタログの default（区分の列のないカタログは、どの画像も）。列があるのに読んでいないときは表の区分
  return (r) => {
    const said = level >= 0 ? textOf(r[level]) : "";
    const kinds = category >= 0 ? textOf(r[category]) : "";
    return said ? join(said, kinds) : join(own, [kinds, more].filter(Boolean).join(","));
  };
}

/** 読んだ行の区分。 */
export function levelOfRows(t: TableLike, columns: readonly { name: string }[], rows: readonly (readonly unknown[])[]): Marking | null {
  const say = sayerOf(t, columns);
  return levelOfValues(levelTable(t), say ? new Set(rows.map(say)) : []);
}

/** 読んだ表（readTables・readSparql の答え）から。 */
export const usedOf = (reads: Iterable<{ table: TableLike; columns: readonly { name: string }[]; rows: readonly (readonly unknown[])[] }>): Used =>
  usedAll([...reads].map((r) => new Map([[r.table.name, levelOfRows(r.table, r.columns, r.rows)]])));

/**
 * 読んだ衛星カタログの、衛星に付いた区分の文（表の名前 → 文）: 部品と SAT_REACH が中で使う衛星は、問いの答えの表に出ないため。
 * 区分は core/limit.ts の satelliteUsed（表示の上限を超える衛星は使わないので、入れない）。
 */
export const satelliteSaid = signal<ReadonlyMap<string, readonly string[]>>(new Map());
