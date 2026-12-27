// ダッシュボードの連動（DOM なし。単体テストが読む）。
// データ = 記録 1 件が 1 行の問い。ページの中の SQLite に表として入れ、データから作ったパネルはその表に問う。
// 選択 = あるパネルで選んだ行 → データの条件（SQL の WHERE）。ほかのパネルは、その条件で絞った表（同じ名前の一時ビュー）に問い直す。
// つなぐ列: データ A の列と B の列を結ぶ。A の選択は B に「B の列 IN (SELECT A の列 FROM 絞った A)」として届く。
// 位置でつなぐ: 「絞った A のどれかと形が重なる B の記録」（ST_INTERSECTS。地域を選ぶと、その中の観測記録に絞る）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { quoteName } from "../sql/text";
import type { SelValue } from "./model";
import { type Bin, binCond } from "../sql/bins";
import { emptySql, isListColumn, isSatColumn, requestColumns } from "../sql/keys";

export { binCond };

export interface DataLink {
  /** データの名前と列（どちら向きでも同じ）。 */
  from: string;
  fromColumn: string;
  to: string;
  toColumn: string;
  /** 位置でつなぐ（列は形状の WKT。形が重なる記録どうしを結ぶ）。 */
  spatial?: boolean;
}

export interface Selection {
  /** 選んだパネル。 */
  panel: string;
  /** そのパネルのデータ。 */
  data: string;
  /** 選んだ行を見分ける列（パネルの結果の列のうち、データにもある列。ID の列があればそれだけ）。 */
  dims: string[];
  /** 選んだ行の dims の値。 */
  tuples: SqlValue[][];
  /** データの条件（SQL）。 */
  where: string;
  /** 上の欄に出す言葉（「種類 = 貨物船 ほか 2」など）。 */
  label: string;
  /** 選んだパネル自身も絞る条件（分類のツリーの「組織」: 木の件数を組織のものに）。 */
  within?: string;
  /** 条件のパネルで選んだ値（パネルの見た目を戻す）。 */
  pick?: SelValue;
  /** 「これを除く」（where は除く条件。tuples は除いた値）。 */
  not?: boolean;
  /** 条件「地域」の「位置」: 選んだ AOI の並びと、まわりの km。位置のあるデータすべてを絞る（where は ""。state/answers.ts の pickedConds）。 */
  zone?: { list: string; km: number };
}

/** 除く条件（値が空の記録は残す）。 */
export const notWhere = (where: string) => `NOT COALESCE((${where}), 0)`;

/** SQL の値の書き方。 */
export function literal(v: SqlValue): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "bigint") return String(v);
  if (v instanceof Uint8Array) return `X'${[...v].map((b) => b.toString(16).padStart(2, "0")).join("")}'`;
  return `'${String(v).replace(/'/g, "''")}'`;
}

/**
 * 日時の頭（年・年月・年月日・時・分）: データの日時をこの長さで切って比べる（「日ごと」のグラフの点でも、その日の記録を選ぶ）。
 * データから作ったパネルは、まとめ方（bins）どおりに比べる（週・四半期・「HH:00」の時は頭では比べられない）。
 */
const DATE_HEAD = /^\d{4}(-\d{2}(-\d{2}([ T]\d{2}(:\d{2})?)?)?)?$/;

/** 1 つの列の条件（値の並び。bin: データから作ったパネルのまとめ方）。 */
function columnCond(col: string, values: SqlValue[], bin: Bin = ""): string {
  const name = quoteName(col);
  const parts: string[] = [];
  const nulls = values.some((v) => v === null || v === undefined);
  const plain: SqlValue[] = [];
  const heads = new Map<number, string[]>();
  for (const v of values) {
    if (v === null || v === undefined) continue;
    const binned = bin !== "" && typeof v === "string" ? binCond(col, v, bin) : null;
    if (binned) parts.push(binned);
    else if (!bin && typeof v === "string" && DATE_HEAD.test(v)) {
      const list = heads.get(v.length) ?? [];
      list.push(literal(v));
      heads.set(v.length, list);
    } else plain.push(v);
  }
  if (plain.length) parts.push(plain.length === 1 ? `${name} = ${literal(plain[0])}` : `${name} IN (${[...new Set(plain.map(literal))].join(", ")})`);
  // 頭が同じでも続きが日付の区切りでないもの（「1234」と「12345」）は別の値
  for (const [n, list] of heads) {
    const set = list.length === 1 ? ` = ${list[0]}` : ` IN (${[...new Set(list)].join(", ")})`;
    parts.push(`${name}${set}`, `(substr(${name}, 1, ${n})${set} AND substr(${name}, ${n + 1}, 1) IN ('-', ' ', 'T', ':'))`);
  }
  if (nulls) parts.push(`${name} IS NULL`);
  return parts.length === 1 ? parts[0] : `(${parts.join(" OR ")})`;
}

/** 行を見分ける列（ID の列が結果にあればそれだけ。なければ、結果の列のうちデータにもある列。形状の WKT はほかになければ）。 */
export function dimsOf(columns: string[], dataColumns: string[], key: string): string[] {
  if (key && columns.includes(key)) return [key];
  const have = new Set(dataColumns);
  const dims = columns.filter((c) => have.has(c));
  const plain = dims.filter((c) => !/^SHAPE$/i.test(c));
  return plain.length ? plain : dims;
}

/** 選んだ行の値（dims の順）。 */
export function tuplesOf(columns: string[], rows: SqlValue[][], picked: number[], dims: string[]): SqlValue[][] {
  const at = dims.map((d) => columns.indexOf(d));
  const seen = new Set<string>();
  const out: SqlValue[][] = [];
  for (const r of picked) {
    const row = rows[r];
    if (!row) continue;
    const t = at.map((i) => row[i] ?? null);
    const k = JSON.stringify(t, (_k, v) => (typeof v === "bigint" ? String(v) : v));
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(t);
  }
  return out;
}

/** 選んだ値 → データの条件（列が 1 つなら IN、2 つ以上なら組ごとの AND を OR で。bins: 列ごとのまとめ方）。 */
export function whereOf(dims: string[], tuples: SqlValue[][], bins: Record<string, Bin> = {}): string {
  if (!dims.length || !tuples.length) return "0";
  if (dims.length === 1) return columnCond(dims[0], tuples.map((t) => t[0]), bins[dims[0]]);
  return tuples.map((t) => `(${dims.map((d, i) => columnCond(d, [t[i]], bins[d])).join(" AND ")})`).join(" OR ");
}

const short = (v: SqlValue) => {
  const t = v === null || v === undefined ? "（空）" : String(v);
  return t.length > 24 ? `${t.slice(0, 24)}…` : t;
};

/** 選択の言葉（「種類 = 貨物船」「種類 = 貨物船 ほか 2」「ID 12 件」。range: グラフの範囲 →「撮像日時 2026-11-25〜2026-12-08（61 点）」）。 */
export function labelOf(dims: string[], tuples: SqlValue[][], key: string, range = false): string {
  if (!tuples.length) return "";
  if (range && tuples.length > 1 && dims.length) {
    const vs = tuples.map((t) => t[0]).filter((v) => v !== null && v !== undefined);
    const nums = vs.every((v) => typeof v === "number");
    const sorted = nums ? [...(vs as number[])].sort((a, b) => a - b) : vs.map(String).sort();
    if (sorted.length) return `${dims[0]} ${short(sorted[0] as SqlValue)}〜${short(sorted[sorted.length - 1] as SqlValue)}（${tuples.length.toLocaleString("ja-JP")} 点）`;
  }
  if (dims.length === 1 && dims[0] === key && tuples.length > 1) return `${key} ${tuples.length.toLocaleString("ja-JP")} 件`;
  const first = dims.map((d, i) => `${d} = ${short(tuples[0][i])}`).join("・");
  return tuples.length > 1 ? `${first} ほか ${(tuples.length - 1).toLocaleString("ja-JP")}` : first;
}

/** 行の値の組が、選んだ組のどれかと同じか（印を付ける行）。 */
export function matching(columns: string[], rows: SqlValue[][], dims: string[], tuples: SqlValue[][]): Set<number> {
  const out = new Set<number>();
  if (!dims.length || !tuples.length) return out;
  const at = dims.map((d) => columns.indexOf(d));
  if (at.some((i) => i < 0)) return out;
  const want = new Set(tuples.map((t) => keyOf(t)));
  rows.forEach((r, i) => { if (want.has(keyOf(at.map((k) => r[k] ?? null)))) out.add(i); });
  return out;
}

const keyOf = (t: SqlValue[]) => JSON.stringify(t, (_k, v) => (typeof v === "bigint" ? String(v) : typeof v === "number" ? Number(v.toPrecision(12)) : v));

/**
 * データ d に効く条件（except のパネルの選択は除く: 自分の選択では自分を絞り込まない）。
 * つなぐ列で結んだデータの選択も、そのデータを絞った結果の列の値として届く（たどったデータには戻らない）。
 * 輪になったつなぎでは、d から一番近い道だけを通る（tree: pathTree。ID の列の道を衛星名・位置の道より先に）。
 * base: データごとのいつもの条件（期間）。つないだ相手の選択を相手の期間の中で読むときに足す（d 自身の分は呼ぶ側で）。
 * columns: データの列（分類のデータとつないだときに使う。classLink）。
 */
export function condsFor(
  d: string, sels: Selection[], links: DataLink[], except: string | null, table: (name: string) => string, seen: Set<string> = new Set([d]),
  base: (name: string) => string[] = () => [], columns: (name: string) => string[] = () => [], tree: Map<string, string> = pathTree(d, links),
): string[] {
  const out = sels.filter((s) => s.data === d && s.panel !== except).map((s) => s.where);
  for (const l of links) {
    let other: string, mine: string, theirs: string;
    if (l.from === d) [other, mine, theirs] = [l.to, l.fromColumn, l.toColumn];
    else if (l.to === d) [other, mine, theirs] = [l.from, l.toColumn, l.fromColumn];
    else continue;
    // 一番近い道だけ（輪があっても、ほかの道からは届けない）
    if (seen.has(other) || tree.get(other) !== d) continue;
    const sub = condsFor(other, sels, links, except, table, new Set([...seen, other]), base, columns, tree);
    if (!sub.length) continue;
    // 相手の選択は、相手の期間の中の記録で（期間そのものはつないだ先へ届けない）
    const where = [...base(other), ...sub].map((c) => `(${c})`).join(" AND ");
    const byClass = l.spatial ? "" : classLink(mine, theirs, columns(d), columns(other), table(d), table(other), where);
    out.push(byClass || (l.spatial
      // 外の表の列は表の名前で書く（中の FROM は相手の表。相手の条件の列は相手の列として読まれる）
      ? `EXISTS (SELECT 1 FROM ${table(other)} WHERE ${where} AND ST_INTERSECTS(${table(d)}.${quoteName(mine)}, ${table(other)}.${quoteName(theirs)}) = 1)`
      : keyLink(mine, theirs, columns(d), columns(other), table(d), table(other), where)));
  }
  return out;
}

// ---- 並びの列・衛星名でつなぐ ------------------------------------------------------------------------------

export { isListColumn, isSatColumn, requestColumns, emptySql };

const linkKeySql = (x: string, mode: string) => `LINK_KEY(${x}, '${mode}')`;
const listKeysSql = (x: string, mode: string) => `LIST_KEYS(${x}, '${mode}')`;
const requestSats = (col: string, cols: string[]) => requestColumns(col, cols);

/** 相手の値の比べる形の集まり（1 列の SELECT。並びの列は区切って 1 行ずつ。extra: 相手の条件に足すもの）。 */
function theirKeys(col: string, list: boolean, mode: string, oTable: string, where: string, extra = ""): string {
  const c = `${oTable}.${quoteName(col)}`;
  return list
    ? `SELECT "__k".value FROM (SELECT ${listKeysSql(c, mode)} AS "__l" FROM ${oTable} WHERE ${where}${extra}) AS "__s", json_each("__s"."__l") AS "__k"`
    : `SELECT ${linkKeySql(c, mode)} FROM ${oTable} WHERE ${where}${extra}`;
}

/** 値の比べる形が、集まり keys のどれかか（並びの値はどれか 1 つ）。 */
const hitSql = (v: string, list: boolean, mode: string, keys: string) => (list
  ? `EXISTS (SELECT 1 FROM json_each(${listKeysSql(v, mode)}) AS "__e" WHERE "__e".value IN (${keys}))`
  : `${linkKeySql(v, mode)} IN (${keys})`);

/** 自分の列の値のうち test に当たるもの（関数は値ごとに 1 回だけ: 10 万行でも、違う値の数だけ）。 */
const mineIn = (mine: string, dTable: string, test: (v: string) => string) =>
  `${quoteName(mine)} IN (SELECT "__v" FROM (SELECT DISTINCT ${quoteName(mine)} AS "__v" FROM ${dTable}) WHERE ${test(`"__v"`)})`;

/**
 * 同じ値でつなぐ条件。並びの列は区切ってどれか 1 つが合えば、衛星名どうしは別名も同じ衛星として。どちらでもなければ IN。
 * 撮像依頼の衛星（SATELLITES）と衛星名をつないだときは MIKAGE の依頼と同じ見方: 衛星を指定した依頼はその衛星、衛星を
 * 指定せずシリーズを指定した依頼はそのシリーズの衛星。どちらも指定していない依頼（種別だけ）は当たらない。
 */
function keyLink(mine: string, theirs: string, mineCols: string[], theirCols: string[], dTable: string, oTable: string, where: string): string {
  const listMine = isListColumn(mine);
  const listTheirs = isListColumn(theirs);
  const sat = isSatColumn(mine) && isSatColumn(theirs);
  if (!listMine && !listTheirs && !sat) return `${quoteName(mine)} IN (SELECT ${quoteName(theirs)} FROM ${oTable} WHERE ${where})`;
  const mode = sat ? "sat" : "";
  const plain = mineIn(mine, dTable, (v) => hitSql(v, listMine, mode, theirKeys(theirs, listTheirs, mode, oTable, where)));
  if (!sat) return plain;
  // 自分が撮像依頼: 衛星を指定せず、シリーズが相手の衛星のシリーズのもの
  const myReq = requestSats(mine, mineCols);
  if (myReq?.series && !listTheirs) {
    const series = `SELECT NAME_KEY(SAT_SERIES(${oTable}.${quoteName(theirs)})) FROM ${oTable} WHERE ${where}`;
    return `(${plain} OR (${emptySql(quoteName(mine))} AND ${mineIn(myReq.series, dTable, (v) => hitSql(v, true, "name", series))}))`;
  }
  // 相手が撮像依頼: 選んだ依頼の衛星と、衛星を指定していない依頼のシリーズの衛星
  const theirReq = requestSats(theirs, theirCols);
  if (theirReq?.series && !listMine) {
    const series = theirKeys(theirReq.series, true, "name", oTable, where, ` AND ${emptySql(`${oTable}.${quoteName(theirs)}`)}`);
    return mineIn(mine, dTable, (v) => `(${hitSql(v, false, mode, theirKeys(theirs, true, mode, oTable, where))} OR NAME_KEY(SAT_SERIES(${v})) IN (${series}))`);
  }
  return plain;
}

// ---- 分類でつなぐ（MIKAGE の分類体系と観測記録） ----------------------------------------------------------

/** 分類の道筋の区切り（PATH・KIND。MIKAGE と同じ）。 */
const CLASS_SEP = " > ";

/** 列の名前（大文字・小文字を問わない。なければ ""）。 */
const columnNamed = (columns: string[], name: string) => columns.find((c) => c.toUpperCase() === name) ?? "";

/** 分類のデータの列（MIKAGE の分類体系 TBL_TAXONOMY: 分類の道筋 PATH「船舶 > 支援船」と分類 ID CLASS_ID。なければ null）。 */
export function classColumns(columns: string[]): { path: string; id: string } | null {
  const path = columnNamed(columns, "PATH");
  const id = columnNamed(columns, "CLASS_ID");
  return path && id ? { path, id } : null;
}

/**
 * 分類のデータの CLASS_ID か PATH でつないだときの条件（"" はふつうのつなぎ方）。
 * - 分類を選ぶ → 記録は、選んだ分類とその下の分類のもの（MIKAGE の分類のツリーと同じ。「船舶」で「船舶 > 貨物船」も）。
 * - 記録を選ぶ → 分類は、その記録の分類。
 * 記録の分類は MIKAGE の決まりで決める: 種別（KIND）が今の分類ならその分類、でなければ分類 ID（CLASS_ID）の分類
 * （道筋が古い記録）、どちらもなければ種別の道筋の頭（分類体系に登録していない下の段）。
 * つなぐ列が CLASS_ID でも KIND でも、記録のデータにもう片方の列があれば両方を使う（分類 ID を入れる前の記録は種別だけ）。
 */
function classLink(mine: string, theirs: string, mineCols: string[], theirCols: string[], dTable: string, oTable: string, where: string): string {
  const q = quoteName;
  const up = (s: string) => s.toUpperCase();
  const sep = literal(CLASS_SEP);
  // 記録の列 col の値が、分類のデータ table の列 classCol にあるか（空・なしは 0）
  const known = (col: string, table: string, classCol: string) => `COALESCE(${col} IN (SELECT ${classCol} FROM ${table} WHERE ${classCol} IS NOT NULL), 0)`;
  const theirClass = classColumns(theirCols);
  if (theirClass && (theirs === theirClass.id || theirs === theirClass.path)) {
    // 相手が分類: 選んだ分類とその下（ID が同じか、道筋が同じか「道筋 > 」で始まる分類）
    const P = q(theirClass.path), I = q(theirClass.id);
    const picked = (c: string) => `EXISTS (SELECT 1 FROM ${oTable} WHERE (${where}) AND (${c}.${I} = ${oTable}.${I} OR ${c}.${P} = ${oTable}.${P} OR (${oTable}.${P} <> '' AND instr(${c}.${P}, ${oTable}.${P} || ${sep}) = 1)))`;
    const classes = (col: string) => `SELECT "__分類".${col} FROM ${oTable} AS "__分類" WHERE "__分類".${col} IS NOT NULL AND ${picked(`"__分類"`)}`;
    const byId = theirs === theirClass.id ? mine : up(mine) === "KIND" ? columnNamed(mineCols, "CLASS_ID") : "";
    const byPath = theirs === theirClass.path ? mine : up(mine) === "CLASS_ID" ? columnNamed(mineCols, "KIND") : "";
    const id = byId ? `${dTable}.${q(byId)}` : "";
    const k = byPath ? `${dTable}.${q(byPath)}` : "";
    const kindIsClass = k ? known(k, oTable, P) : "0";
    const idIsClass = id ? known(id, oTable, I) : "0";
    const parts: string[] = [];
    // 種別が今の分類 → その分類で
    if (k) parts.push(`(${kindIsClass} AND ${k} IN (${classes(P)}))`);
    // 種別が今の分類でない（空・古い道筋）→ 分類 ID の分類で
    if (id) parts.push(k ? `(NOT ${kindIsClass} AND ${id} IN (${classes(I)}))` : `${id} IN (${classes(I)})`);
    // どちらでも分類が決まらない（分類体系にない下の段の種別）→ 道筋の頭で（数が少ないので、ここだけ記録ごとに見る）
    if (k) parts.push(`(NOT ${kindIsClass} AND NOT ${idIsClass} AND EXISTS (SELECT 1 FROM ${oTable} WHERE (${where}) AND ${oTable}.${P} <> '' AND instr(${k}, ${oTable}.${P} || ${sep}) = 1))`);
    return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0] ?? "";
  }
  const myClass = classColumns(mineCols);
  if (myClass && (mine === myClass.id || mine === myClass.path)) {
    // 自分が分類: 選んだ記録の分類（種別が今の分類ならそれ、でなければ分類 ID の分類）
    const byId = mine === myClass.id ? theirs : up(theirs) === "KIND" ? columnNamed(theirCols, "CLASS_ID") : "";
    const byPath = mine === myClass.path ? theirs : up(theirs) === "CLASS_ID" ? columnNamed(theirCols, "KIND") : "";
    const P = q(myClass.path);
    const parts: string[] = [];
    if (byPath) parts.push(`${P} IN (SELECT ${q(byPath)} FROM ${oTable} WHERE ${where})`);
    if (byId) {
      const notKind = byPath ? ` AND NOT ${known(`${oTable}.${q(byPath)}`, dTable, P)}` : "";
      parts.push(`${q(myClass.id)} IN (SELECT ${q(byId)} FROM ${oTable} WHERE (${where})${notKind})`);
    }
    return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0] ?? "";
  }
  return "";
}

/** システムの列（つなぐ列の見当にしない: どの表にもあり、値に意味がない）。 */
const SYSTEM_COLUMN = /^(OBJECTID|FID|OID|GLOBALID|SHAPE|SHAPE_(LENGTH|AREA)|(CREATED|UPDATED|DELETED|LAST_EDITED)_(DATE|USER|AT|BY))$/i;

/** 2 つのデータのつなぐ列の見当（どちらにもある列。分類 ID・…ID を先に、システムの列は使わない。なければ ["", ""]）。 */
export function guessLinkColumns(a: string[], b: string[]): [string, string] {
  const inB = new Map(b.map((c) => [c.toUpperCase(), c]));
  const shared = a.filter((c) => inB.has(c.toUpperCase()) && !SYSTEM_COLUMN.test(c));
  const pick = shared.find((c) => c.toUpperCase() === "CLASS_ID") ?? shared.find((c) => /ID$/i.test(c)) ?? shared[0];
  return pick ? [pick, inB.get(pick.toUpperCase())!] : ["", ""];
}

/** 絞った表の SQL（条件なしなら全部）。 */
export function viewSql(table: string, conds: string[]): string {
  return `SELECT * FROM ${table}${conds.length ? ` WHERE ${conds.map((c) => `(${c})`).join(" AND ")}` : ""}`;
}

/** データの名前として使える文字か（SQL の表の名前。:名前 と同じ決まり、__ で始まらない）。 */
export const isDataName = (n: string) => /^[\p{L}\p{M}_][\p{L}\p{M}\p{N}_]*$/u.test(n) && !n.startsWith("__");

/** ID の列の見当（OBJECTID・ID・…_ID で、値が重ならない列）。 */
export function guessKey(columns: string[], rows: SqlValue[][]): string {
  const unique = (i: number) => {
    const seen = new Set<unknown>();
    for (const r of rows) {
      const v = r[i];
      if (v === null || seen.has(v)) return false;
      seen.add(v);
    }
    return rows.length > 0;
  };
  const order = [/^OBJECTID$/i, /^ID$/i, /^FID$/i, /_ID$/i, /ID$/i];
  for (const re of order) {
    const i = columns.findIndex((c, k) => re.test(c) && unique(k));
    if (i >= 0) return columns[i];
  }
  return "";
}

// ---- MIKAGE の表どうしを決まった組で自動でつなぐ -------------------------------------------------------------

/** データの名前と列。 */
export interface DataCols {
  name: string;
  columns: string[];
}

/** 自動でつなぐ組（上ほど先。データ 2 つの組は 1 つだけ: 同じ値の列がいくつあっても一番上の列で）。 */
const AUTO_KEYS: { names: string[]; lists?: string[]; needTaxonomy?: boolean }[] = [
  { names: ["OBS_ID", "記録ID"] },
  { names: ["SHOT_ID"] },
  // 撮像の範囲の依頼 ID の並び（REQ_IDS）は、どれか 1 つが合えば
  { names: ["REQ_ID", "依頼ID"], lists: ["REQ_IDS"] },
  { names: ["IMAGE_ID", "画像ID", "IMG_ID"] },
  { names: ["EVENT_ID"] },
  { names: ["BUILDING_ID", "建物ID"] },
  { names: ["INFO_ID"] },
  // 分類 ID は分類体系（PATH と CLASS_ID）とだけ（検出結果の CLASS_ID は AI の番号で別のもの）
  { names: ["CLASS_ID"], needTaxonomy: true },
  { names: ["MEMBER_ID", "個体ID"] },
  { names: ["NAMED_AREA_ID"] },
];
/** 衛星カタログ（衛星の表）の衛星名の列と、ほかのデータの衛星名の列の見当（撮像依頼は衛星の並び、画像はセンサー）。 */
const SAT_CATALOG = ["SAT_NAME", "衛星"];
const SAT_OTHER = ["SATELLITES", "SATELLITE", "SAT_NAME", "SENSOR", "衛星", "衛星名", "SENSOR_NAME"];
/** 記録の ID の列（あれば衛星カタログではない: 衛星名のある記録の表）。 */
const RECORD_KEYS = ["OBS_ID", "IMAGE_ID", "REQ_ID", "SHOT_ID", "RUN_ID"];

const has = (cols: string[], name: string) => columnNamed(cols, name.toUpperCase());
const firstOf = (cols: string[], names: readonly string[]) => names.map((n) => has(cols, n)).find(Boolean) ?? "";
const isSatCatalog = (cols: string[]) => Boolean(firstOf(cols, SAT_CATALOG)) && !RECORD_KEYS.some((k) => has(cols, k));
/** 撮像依頼の ID で見分ける記録か・画像 ID で見分ける記録か（依頼の履歴は両方: 画像と依頼をつなぐ）。 */
const reqKeyOf = (cols: string[]) => firstOf(cols, ["REQ_ID", "依頼ID", "REQ_IDS"]);
const imageKeyOf = (cols: string[]) => firstOf(cols, AUTO_KEYS[3].names);

/** データ a と b を ID の列でつなぐ組（[a の列, b の列, 順位]。順位は小さいほど先。なければ null）。 */
function idPair(a: string[], b: string[]): [string, string, number] | null {
  // 同じ表を 2 つ（期間違いなど）はつながない
  if (a.length === b.length && a.every((c, i) => c.toUpperCase() === b[i]?.toUpperCase())) return null;
  for (const [rank, k] of AUTO_KEYS.entries()) {
    if (k.needTaxonomy && !classColumns(a) && !classColumns(b)) continue;
    const pick = (cols: string[]) => firstOf(cols, k.names) || firstOf(cols, k.lists ?? []);
    const x = pick(a), y = pick(b);
    // 並びどうし（REQ_IDS と REQ_IDS）は同じ表なので見ない
    if (x && y && !(isListColumn(x) && isListColumn(y))) return [x, y, rank];
  }
  // 地域: 観測記録の地名の OBJECTID と、地名のポリゴンの OBJECTID
  const areaOid = (p: string[], q: string[]) => has(p, "NAMED_AREA_OBJECTID") && has(q, "NAMED_AREA_ID") && has(q, "OBJECTID") && !has(q, "NAMED_AREA_OBJECTID");
  if (areaOid(a, b)) return [has(a, "NAMED_AREA_OBJECTID"), has(b, "OBJECTID"), AUTO_KEYS.length];
  if (areaOid(b, a)) return [has(a, "OBJECTID"), has(b, "NAMED_AREA_OBJECTID"), AUTO_KEYS.length];
  return null;
}

/** 衛星カタログと、衛星名の列のあるデータ（観測記録・画像・撮像依頼…）の組（[a の列, b の列]。なければ null）。 */
function satPair(a: string[], b: string[]): [string, string] | null {
  if (isSatCatalog(a) && !isSatCatalog(b) && firstOf(b, SAT_OTHER)) return [firstOf(a, SAT_CATALOG), firstOf(b, SAT_OTHER)];
  if (isSatCatalog(b) && !isSatCatalog(a) && firstOf(a, SAT_OTHER)) return [firstOf(a, SAT_OTHER), firstOf(b, SAT_CATALOG)];
  return null;
}

/** データ a と b をつなぐ列（[a の列, b の列, 順位]。ID の列が先、衛星名は後。なければ null）。 */
export function autoPair(a: string[], b: string[]): [string, string, number] | null {
  const id = idPair(a, b);
  if (id) return id;
  const sat = satPair(a, b);
  return sat ? [sat[0], sat[1], AUTO_KEYS.length + 1] : null;
}

/** 弱いつなぎ（衛星名どうし・位置）か。選択は強いつなぎ（ID の列）の道を先に通る（pathTree）。 */
export const weakLink = (l: DataLink) => Boolean(l.spatial) || (isSatColumn(l.fromColumn) && isSatColumn(l.toColumn));

/**
 * MIKAGE の表どうしを決まった組で自動でつなぐ（つなぐ列の案）。targets のデータを 1 つずつ:
 * - ID の列（観測記録・撮像依頼・画像・分類・地域…）: まだ ID でつながっていないまとまりそれぞれと、一番上の組で 1 本。
 * - 衛星名: 衛星カタログのデータと、衛星名の列のあるデータを直接（衛星で選んだら、その衛星の依頼・画像・記録に）。
 * 輪になっても、選択はデータからデータへ一番近い道だけを通る（condsFor の pathTree）。
 * bridge: 画像 ID の記録と撮像依頼が ID でつながらないまま（依頼の履歴の IMAGE_ID でたどるデータを足すとよい）。
 */
export function autoLinks(data: DataCols[], links: DataLink[], targets: string[] = data.map((d) => d.name)): { links: DataLink[]; bridge: boolean } {
  const up = new Map(data.map((d) => [d.name, d.name]));
  const find = (n: string): string => {
    let r = n;
    while (up.get(r) !== r && up.has(r)) r = up.get(r)!;
    return r;
  };
  const join = (a: string, b: string) => up.set(find(a), find(b));
  const direct = (a: string, b: string) => [...links, ...out].some((l) => (l.from === a && l.to === b) || (l.from === b && l.to === a));
  for (const l of links) if (up.has(l.from) && up.has(l.to) && !weakLink(l)) join(l.from, l.to);
  const out: DataLink[] = [];
  for (const t of targets) {
    const me = data.find((d) => d.name === t);
    if (!me) continue;
    // ID の列: まとまりごとに一番上の組
    const best = new Map<string, { link: DataLink; rank: number }>();
    for (const d of data) {
      if (find(d.name) === find(t)) continue;
      const p = idPair(me.columns, d.columns);
      if (!p) continue;
      const k = find(d.name);
      if (!best.has(k) || p[2] < best.get(k)!.rank) best.set(k, { link: { from: t, fromColumn: p[0], to: d.name, toColumn: p[1] }, rank: p[2] });
    }
    for (const { link } of best.values()) {
      if (find(link.from) === find(link.to)) continue;
      out.push(link);
      join(link.from, link.to);
    }
    // 衛星名: 衛星カタログと直接
    for (const d of data) {
      if (d.name === t || direct(t, d.name)) continue;
      const p = satPair(me.columns, d.columns);
      if (p) out.push({ from: t, fromColumn: p[0], to: d.name, toColumn: p[1] });
    }
  }
  // 画像 → 撮像依頼は依頼の履歴の画像 ID でたどる（画像の記録と依頼が ID でつながらないとき）
  const touched = new Set(targets);
  const reqs = data.filter((d) => reqKeyOf(d.columns) && !imageKeyOf(d.columns));
  const imgs = data.filter((d) => imageKeyOf(d.columns) && !reqKeyOf(d.columns));
  const bridge = reqs.some((r) => imgs.some((i) => find(r.name) !== find(i.name) && (touched.has(r.name) || touched.has(i.name))));
  return { links: out, bridge };
}

/**
 * データ root から、ほかのデータへの一番近い道（子 → 親）。ID の列のつなぎは 1、衛星名・位置のつなぎは 2 と数え、同じなら
 * つなぎの順。輪があっても、選択はこの道だけを通る（どの道でも絞ると、ほかの道にない記録が欠ける）。
 */
export const pathTree = (root: string, links: DataLink[]): Map<string, string> => walk(root, links).parent;

/** データ root からつなぐ列で一番近い、test に合うデータ（root 自身は見ない。なければ ""）。 */
export const nearestLinked = (root: string, links: DataLink[], test: (name: string) => boolean): string =>
  walk(root, links).near.find((n) => n !== root && test(n)) ?? "";

/** 近い順のデータ（near。root が先頭）と、子 → 親。 */
function walk(root: string, links: DataLink[]): { near: string[]; parent: Map<string, string> } {
  const dist = new Map<string, number>([[root, 0]]);
  const parent = new Map<string, string>();
  const done = new Set<string>();
  for (;;) {
    let u = "";
    for (const [n, d] of dist) if (!done.has(n) && (!u || d < dist.get(u)!)) u = n;
    if (!u) break;
    done.add(u);
    for (const l of links) {
      const v = l.from === u ? l.to : l.to === u ? l.from : "";
      if (!v || done.has(v)) continue;
      const d = dist.get(u)! + (weakLink(l) ? 2 : 1);
      if (!dist.has(v) || d < dist.get(v)!) {
        dist.set(v, d);
        parent.set(v, u);
      }
    }
  }
  return { near: [...done], parent };
}
