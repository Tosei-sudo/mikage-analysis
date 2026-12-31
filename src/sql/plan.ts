// 読み込みの計画（MIKAGE の mikage/core/analysis_plan.py と決まりは同じ）。
// SQL はブラウザの SQLite で実行し、サーバー（ArcSDE・Oracle）には、SQL が捨てる行と列を読まないように頼むだけ。
// サーバーは SQL が要るより多く返すことはあっても、少なく返すことはない（送れないものは送らない。断られたら読み込み条件だけで読む）。
//
// 1. 列: SQL が読む列（空の表で SQLite にコンパイルさせて聞く: readColumns）と OBJECTID だけ。WITH の SELECT * のように、書いてあっても
//    外で使わない列は、読まずに NULL で入れておく
// 2. 条件: WHERE と各 JOIN の ON を、外側の AND で分けたもの。1 つの表の列だけの部分を、SQLite が残す行をサーバーも必ず残すときに
//    その表の WHERE に送る（数の比較・IN・BETWEEN、IS [NOT] NULL、文字の = / IN / LIKE（NOT の中でない。英字は UPPER(F) LIKE）、
//    日付と 'YYYY-MM-DD…'（両側に 1 日ずつ広げる: PC の文字は現地時刻、サーバーは時点））。LEFT JOIN の右の表には、行がないとき
//    （すべて NULL）に真にならない部分と、その ON の部分だけ。値だけの部分は先に計算して外す（(:種類 = '' OR KIND = :種類) は、種類を
//    選んだときは KIND = '…'、選ばないときは条件なし）。日付の列の頭（substr(F, 1, 10)・date(F)、月まで・時までも）も日付として、
//    NOW()・date('now', …) は計算した日で送る。WITH・副問い合わせ・UNION の中と外の条件も、もとの表まで届ける（tree.ts）。
//    IN_AOI(SHAPE, 'AOI', km) は、AOI を囲む四角を query の geometry に（aoi.ts。このページだけ: MIKAGE の SQL に IN_AOI はない）。
//    ST_INTERSECTS(SHAPE, '形')・ST_NEAR(SHAPE, '形', km)・ST_DISTANCE_KM(SHAPE, '形') <= km も、形のまわりの四角を（cover.ts）
// 3. 結合キー: 結合する表は、前に読んだ表のキーの値だけ（KEY IN (…) を CHUNK 個ずつ、数で多ければ範囲）。F IN (SELECT G …)・
//    EXISTS (SELECT … WHERE G = F) も同じ。外の列を使わない副問い合わせは、使う表を読んだところで答えを先に求めて（Early）、
//    その値をキー・比べる値に。順は、ほかの値を待っても減らない表から、どれも減るなら今のキーで行の少ない表から（pick）
//    位置の結合キー（2 つの表の ST_INTERSECTS・ST_NEAR・ST_DISTANCE_KM(…) <= km。このページだけ）: 前に読んだ表の形の km 以内だけを、
//    形のまわりの四角で。LEFT JOIN の左・NOT・OR の中は絞らない。サーバーが位置の条件を断れば、その条件だけ外して読む
// 4. 同じ表を何度も使うなら、使い方ごと（Leg）の条件を OR で 1 度に読むか、使い方ごとに読んで OBJECTID で合わせるか、要求の少ないほう
// 5. 答えは数分覚えておく（cache.ts）
// ダッシュボードの「表示の上限」（core/limit.ts）を超える行は、読んですぐ除く（over。どの行も超える表は読まない）
// 機密区分の列は、読んだ値を区分の名前に読み替えるので（core/classification.ts の rowSays）、条件もキーも送らない
// 名前の横に ID のある列（依頼のチームなど。core/name-links.ts）は、ID の行のいまの名前で読むので、サーバーの行の名前とは違うことが
// ある: 条件にもキーにも、その名前の ID も入れて送る（orIds）
// 直すときは MIKAGE の core/analysis_condition.py・analysis_tree.py・analysis_plan.py も同じに（あちらに NOW() の関数はない）
import { aoiBoxes, aoiMark, aoiWords, checkAoi, kmOf, located, mergeBoxes, nearMark, placesIn } from "./aoi";
import * as cache from "./cache";
import { COVER_MAX, cover } from "./cover";
import { type Clock, NUMBER, type Node, columnsOf, each, mapOperands, nearKm, operands, simplify, treeSql } from "./condition";
import { AnalysisError, Column, Database, RESULT_LIMIT, type Result, asOf, checkSingle, plain, sqlMessage, sqlite, withAuthorizer, readingOnly } from "./engine";
import { CHUNK, Client, EsriFailure, LayerInfo, type ReadOptions, Table, esriColumns, ownCondition, readEsri, shapeColumn } from "./esri-read";
import { type Shape, shapeOf } from "./geo";
import { type Marking, rowLevelColumns, rowSays } from "../core/classification";
import { type Limit, sift, tableOver, under } from "../core/limit";
import type { Shown } from "../core/name-links";
import { SHAPE, asciiUpper, code, fold, is, quoteName, sqlQuote, tokName, tokens, wantsShape } from "./text";
import { type Kept, type Key, type Part, type Plan, WHY_PARSE, planOf } from "./tree";
import { workTable } from "../work/store";

export { type Kept, type Key, type Outputs, type Part, type Plan, WHY_NULL, WHY_ON, WHY_PARSE, conditioned, mentions, outputsOf, planOf } from "./tree";

/** 件数の分からない表に、IN で聞いてよい回数。 */
export const UNKNOWN_CHUNKS = 10;
/** レイヤーが言わないときの 1 ページの行数。 */
export const PAGE = 2000;

const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})/;
const ROWID = new Set(["rowid", "oid", "_rowid_"]);
const NUMERIC_TYPES = new Set(["esrifieldtypeoid", "esrifieldtypesmallinteger", "esrifieldtypeinteger", "esrifieldtypebiginteger",
  "esrifieldtypesingle", "esrifieldtypedouble"]);

export const WHY_TWICE = "SQL に同じ表が 2 回以上あり、条件のない（送信不可の）使い方を含む";
export const WHY_STRAY = "SQL の解析できない箇所でも、この表を使用";
export const WHY_ROWID = "rowid を参照（行を減らすと値が変わる）";
export const WHY_REFUSED = "サーバーが条件を拒否";
export const WHY_ALWAYS = "指定なし（すべての行で真）";
export const WHY_SMALL = "SQL に同じ表が 2 回以上あり、使い方ごとに分けて読み込んでも速くならない（行数が少ない）";
export const WHY_NOT = "NOT・<> の中の文字・日付の条件（Oracle で残る行が SQLite と異なる場合あり）";
export const WHY_LATE = "副問い合わせの結果が、表の読み込み前に確定しない";
/** 位置の結合キーで分けて読む（使い方ごと）のは、これより行の多い表。 */
const NEAR_ROWS = 500;
/** 日付の IN で送る値の数の上限（1 つずつ日の範囲にする）。 */
const DAYS = 40;
/** 形状の属性の型（SHAPE の列）。 */
const GEOMETRY = "esrifieldtypegeometry";
/** 経度・緯度の列の IN_AOI で送る四角の数の上限（1 つずつ BETWEEN にする）。 */
const LONLAT_BOXES = 20;

// ---- SQL が読む列 ------------------------------------------------------------------------------

/**
 * SQL が各表（fold した名前）から読む列（fold）。空の表で SQLite にコンパイルさせて聞く。そうできない SQL（EXPLAIN …、USING・
 * NATURAL JOIN: authorizer に比べる列が知らされない）は null。SQL の誤りは、何も読む前に AnalysisError。
 */
export function usedColumns(sql: string, schemas: Map<string, Column[]>, values: Record<string, unknown> = {}): Map<string, Set<string>> | null {
  void values;
  const text = (sql || "").trim().replace(/;+\s*$/, "").trim();
  const toks = tokens(text);
  if (!text || !toks || !toks.length || toks[0][1].toUpperCase() === "EXPLAIN") return null;
  if (toks.some((t) => is(t, "kw", "USING") || is(t, "kw", "NATURAL"))) return null;
  const s = sqlite();
  const db = new s.oo1.DB(":memory:", "c");
  try {
    for (const [name, columns] of schemas) {
      if (!columns.length) return null;
      try {
        db.exec(`CREATE TABLE ${quoteName(name)} (${columns.map((c) => `${quoteName(c.name)} ${c.type}`).join(", ")})`);
      } catch {
        return null;
      }
    }
    const found = new Map<string, Set<string>>([...schemas.keys()].map((n) => [fold(n), new Set<string>()]));
    const READ = s.capi.SQLITE_READ;
    const auth = (action: number, a1: string | 0, a2: string | 0) => {
      if (action === READ && typeof a1 === "string" && typeof a2 === "string" && a2) {
        const k = fold(a1);
        if (!found.has(k)) found.set(k, new Set());
        found.get(k)!.add(fold(a2));
      }
      return readingOnly(action, a1, a2);
    };
    const explain = "EXPLAIN " + text;
    withAuthorizer(db, auth, () => {
      checkSingle(db, explain);
      let st;
      try {
        st = db.prepare(explain);
      } catch (e) {
        throw new AnalysisError(sqlMessage(e));
      }
      st.finalize();
    });
    return found;
  } finally {
    db.close();
  }
}

/**
 * SQL が値を本当に読む列（表の名前 → 列。どちらも fold）。空の表で SQLite が作る手順（EXPLAIN）の、表から列を取り出す命令から。
 * WITH の SELECT * のように、書いてあっても外で使わない列は入らない。手順が分からなければ null。
 */
export function readColumns(sql: string, schemas: Map<string, Column[]>): Map<string, Set<string>> | null {
  const text = (sql || "").trim().replace(/;+\s*$/, "").trim();
  const toks = tokens(text);
  if (!toks?.length || toks[0][1].toUpperCase() === "EXPLAIN") return null;
  // 実行するときと同じ作り（関数・表の列と型）にして、同じ手順にする
  const db = new Database();
  try {
    for (const [name, columns] of schemas) db.add(name, columns, []);
    const root = new Map<number, string>();
    db.db.exec({ sql: "SELECT rootpage, name FROM sqlite_schema WHERE type = 'table'", rowMode: "array", callback: (r) => void root.set(Number(r[0]), String(r[1])) });
    const out = new Map([...schemas.keys()].map((n) => [fold(n), new Set<string>()]));
    const open = new Map<number, string>();
    const steps: [string, number, number, number][] = [];
    withAuthorizer(db.db, readingOnly, () => {
      db.db.exec({ sql: `EXPLAIN ${text}`, rowMode: "array", callback: (r) => void steps.push([String(r[1]), Number(r[2]), Number(r[3]), Number(r[4])]) });
    });
    for (const [op, cursor, page, base] of steps) {
      if (op !== "OpenRead") continue;
      const name = base === 0 ? root.get(page) : undefined;
      if (name === undefined || (open.has(cursor) && open.get(cursor) !== name)) return null;
      open.set(cursor, name);
    }
    for (const [op, cursor, index] of steps) {
      const name = open.get(cursor);
      if (name === undefined) continue;
      const columns = schemas.get(name)!;
      if (op.startsWith("Column")) {
        if (!columns[index]) return null;
        out.get(fold(name))!.add(fold(columns[index].name));
      } else if (op === "RowData" || op === "RowCell") return null; // 行をまるごと
    }
    return out;
  } catch {
    return null;
  } finally {
    db.close();
  }
}

// ---- 条件の Esri の書き方 ----------------------------------------------------------------------

/** "number"・"text"・"date" か null（GUID・形状 …: サーバーで比べない）。 */
function kindOf(fieldType: string): "number" | "text" | "date" | null {
  const t = (fieldType || "").toLowerCase();
  if (NUMERIC_TYPES.has(t)) return "number";
  if (t === "esrifieldtypestring") return "text";
  if (t === "esrifieldtypedate") return "date";
  return null;
}

/** 機密区分・情報の種類の列の型の代わり（名前に読み替えて読む・対比表で作るので、サーバーの値とは比べられない: kindOf は null）。 */
const LEVEL = "mikageSecurityLevel";
/** 同じく、横の ID の名前が前もって分からない列（名前の並び・指される表が読めない）。 */
const NAMES = "mikageNames";

/** レイヤーの属性: 名前・型と、横に ID のある名前の列なら、ID の列と ID ごとのいまの名前。 */
export type Attribute = [name: string, type: string, shown?: Shown];

/** レイヤーの属性: 小文字の名前 → [名前, 型]。levels: 名前に読み替えて読む・作る機密区分の列（小文字）。shown: 横に ID のある名前の列（小文字）。 */
export function fieldsOf(infoFields: Record<string, any>[], levels: Iterable<string> = [], shown: ReadonlyMap<string, Shown | null> = new Map()): Map<string, Attribute> {
  const out = new Map<string, Attribute>(infoFields.filter((f) => f && typeof f.name === "string").map((f) => [f.name.toLowerCase(), [f.name, String(f.type ?? "")]]));
  for (const [name, by] of shown) {
    const f = out.get(name);
    if (f) out.set(name, by ? [f[0], f[1], by] : [f[0], NAMES]);
  }
  for (const name of levels) out.set(name, [out.get(name)?.[0] ?? name.toUpperCase(), LEVEL]);
  return out;
}

/** 名前の列の条件 text か、いまの名前が holds に合う行の ID か。 */
function orIds(text: string, shown: Shown | undefined, holds: (name: string) => boolean): string {
  const ids = shown ? [...shown.names].filter(([, name]) => holds(name)).map(([id]) => sqlQuote(id)) : [];
  if (!ids.length) return text;
  return `(${text} OR ${ids.length <= CHUNK.size ? `UPPER(${shown!.id}) IN (${ids.join(", ")})` : `${shown!.id} IS NOT NULL`})`;
}

/** 結合キーの `F IN (…)`（値は Esri の書き方）。 */
const among = (key: { name: string; shown?: Shown }, values: string[]): string => {
  const all = new Set(values);
  return orIds(`${key.name} IN (${values.join(", ")})`, key.shown, (n) => all.has(sqlQuote(n)));
};

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** 'YYYY-MM-DD…' の日を days ずらした日の 00:00 の `TIMESTAMP '…'`。 */
export function day(text: string, days: number): string | null {
  const m = DATE.exec(text || "");
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d || y < 1) return null;
  t.setUTCDate(t.getUTCDate() + days);
  if (t.getUTCFullYear() < 1 || t.getUTCFullYear() > 9999) return null;
  return `TIMESTAMP '${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())} 00:00:00'`;
}

/**
 * 日時の文字（YYYY-MM-DD…）と比べる文字 text（年・年と月・日付）の、始めの日と終わりの日、年か年と月だけで、比べる文字のほうが長いか
 * （長ければ、その期間の中の日時は、どれも text より大きい）。size: 日時の文字の、比べる頭の文字数。
 */
export function period(text: string, size = 19): [string, string, boolean] | null {
  const m = /^(\d{4})(?:-(\d{2})(?:-(\d{2})[\s\S]*)?)?$/.exec(text || "");
  if (!m) return null;
  const [, y, mo, d] = m;
  const month = size >= 7 ? mo : undefined;
  const last = month && !(size >= 10 && d) ? new Date(Date.UTC(Number(y), Number(month), 0)).getUTCDate() : 0;
  return [`${y}-${mo ?? "01"}-${d ?? "01"}`, month ? `${y}-${month}-${last ? pad(last) : d}` : `${y}-12-31`, !d && (mo ? 7 : 4) < size];
}

/** `F LIKE 'p'` を、SQLite が残す行を Oracle も残す形に（SQLite は a〜z の大文字・小文字を問わない）: 英字があれば UPPER(F) LIKE 'P'。 */
export function likeText(name: string, pattern: string, escape: string | null): [string | null, string] {
  if (pattern === "") return [null, "空文字（Oracle では NULL）"];
  if (escape !== null && ([...escape].length !== 1 || escape.toUpperCase() !== escape.toLowerCase())) return [null, "ESCAPE は記号 1 文字"];
  if ([...pattern].some((ch) => ch.codePointAt(0)! > 127 && ch.toUpperCase() !== ch.toLowerCase())) return [null, "大文字・小文字のある英字以外の文字（全角英字など）を含むパターン"];
  const end = escape !== null ? ` ESCAPE ${sqlQuote(escape)}` : "";
  if (/[A-Za-z]/.test(pattern)) return [`UPPER(${name}) LIKE ${sqlQuote(asciiUpper(pattern))}${end}`, ""];
  return [`${name} LIKE ${sqlQuote(pattern)}${end}`, ""];
}

/** `F LIKE pattern` に（少なくとも）合う文字か。 */
function likes(pattern: string, escape: string | null): (text: string) => boolean {
  const plainText = (ch: string) => ch.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");
  let out = "";
  const chars = [...pattern];
  for (let i = 0; i < chars.length; i++) out += chars[i] === escape ? plainText(chars[++i] ?? "") : chars[i] === "%" ? ".*" : chars[i] === "_" ? "." : plainText(chars[i]);
  const all = new RegExp(`^(?:${out})$`, "isu");
  return (text) => all.test(text);
}

/** 形（WKT）のどれかの km 以内の行を囲む四角の印（形がなければ、どの行も合わない）。 */
function nearClause(wkts: Iterable<unknown>, km: number, points: boolean): string {
  const shapes = [...new Set(wkts)].map((w) => (typeof w === "string" ? shapeOf(w) : null)).filter((x): x is Shape => x !== null);
  return nearMark(km < 0 ? [] : cover(shapes, km, points));
}

/** 部分を Oracle 向けの Esri の WHERE に（属性名はレイヤーのとおり、:名前 は値）と ""。SQLite が残す行をサーバーが捨てうるときは null と理由。 */
export function esriText(part: Part, fields: Map<string, Attribute>, values: Record<string, unknown> = {}): [string | null, string] {
  const why: string[] = [];
  const no = (reason: string): null => {
    why.push(reason);
    return null;
  };
  const value = (o: Node): string | null => {
    if (o[0] === "str") return o[1];
    if (o[0] === "param") {
      const v = values[o[1]];
      return v === undefined || v === null ? null : String(v);
    }
    return null;
  };
  /** 日付と比べる値（計算した時刻も: 両側に 1 日ずつ広げるので、読むまでの間に進んでもよい）。 */
  const dateValue = (o: Node): string => (o[0] === "now" ? o[1] : value(o)) ?? "";
  const fieldName = (o: Node) => fields.get((o[0] === "head" ? o[1] : o)[2].toLowerCase())![0];
  const isColumn = (o: Node) => o[0] === "col" || o[0] === "head";
  const number = (o: Node): string | null => {
    if (o[0] === "col") return fieldName(o);
    if (o[0] === "num") return o[1];
    if (o[0] === "head" || o[0] === "now") return no("日付でない列の計算");
    if (o[0] === "late") return no(WHY_LATE);
    const text = value(o);
    if (text === null) return no(o[0] === "param" ? "未入力の値" : "数の書き方（1e3 など）");
    // 数の列は、数である文字をその数として比べる（SQLite の型の扱い）。
    return NUMBER.test(text) ? text : no("数の列と数でない値の比較");
  };
  const textValue = (o: Node): string | null => {
    if (o[0] === "col") return fieldName(o);
    if (o[0] === "head" || o[0] === "now") return no("日付でない列の計算");
    if (o[0] === "late") return no(WHY_LATE);
    const text = value(o);
    if (text === null) return no(o[0] === "param" ? "未入力の値" : "文字の列と数の比較");
    if (text === "") return no("空文字（Oracle では NULL）");
    return sqlQuote(text);
  };
  /** IN_AOI: 形状なら AOI を囲む四角の印（query の geometry になる）、経度・緯度の列なら四角ごとの BETWEEN。 */
  const inAoi = ([, a, b, list, far]: Node, positive: boolean): string | null => {
    if (!positive) return no("NOT の中の IN_AOI（AOI の外の行は、読み込み後に判定）");
    const [names, size] = [value(list), far === null ? "" : far[0] === "num" ? far[1] : value(far)];
    if (names === null || size === null) return no("AOI の名前か km が値でない（列・未入力・計算）");
    const columns = (b === null ? [a] : [a, b]).map((o) => (o[0] === "col" ? fields.get(o[2].toLowerCase()) : undefined));
    const kinds = columns.map((f) => (f ? f[1].toLowerCase() : ""));
    try {
      if (b === null) return kinds[0] === GEOMETRY ? aoiMark(aoiBoxes(names, kmOf(size))) : no("サーバーの形状の列でない位置（計算した形など）");
      if (!columns.every((f) => f && FIELD.test(f[0]) && kindOf(f[1]) === "number")) return no("経度・緯度が数の列でない");
      const [x, y] = columns.map((f) => f![0]);
      const boxes = mergeBoxes(aoiBoxes(names, kmOf(size), false), LONLAT_BOXES).map((box) => box.map((v) => v.toFixed(5)));
      const texts = boxes.map(([w, s, e, n]) => `(${x} BETWEEN ${w} AND ${e} AND ${y} BETWEEN ${s} AND ${n})`);
      return texts.length > 1 ? `(${texts.join(" OR ")})` : texts[0];
    } catch (e) {
      return no((e as Error).message);
    }
  };
  /** 列の形と、決まった形の条件（ST_NEAR(SHAPE, 'POINT …', 10) など）: 形のまわりの四角の印。 */
  const nearTo = (p: Node, positive: boolean): string | null => {
    const [, a, b] = p;
    if (!positive) return no("NOT の中の位置の条件（離れた行は、読み込み後に判定）");
    const [column, other] = a[0] === "col" ? [a, b] : [b, a];
    if (column[0] !== "col" || fields.get(column[2].toLowerCase())?.[1].toLowerCase() !== GEOMETRY) return no("サーバーの形状の列でない位置（計算した形など）");
    if (other[0] === "late") return no(WHY_LATE);
    const [wkt, far] = [value(other), nearKm(p, values)];
    if (wkt === null) return no("位置の条件の相手が、固定の形でない（列・未入力・計算）");
    if (far === null) return no("近さ（km）が数でない（未入力・計算）");
    return nearClause([wkt], far, false);
  };
  /** 文字の列の条件。 */
  const compared = (p: Node): string | null => {
    if (p[0] === "cmp" && p[1] === "=") return treeSql(p, textValue);
    if (p[0] === "in" && p[1][0] === "col" && p[2].every((o: Node) => o[0] !== "col")) return treeSql(p, textValue);
    if (p[0] === "like" && p[1][0] === "col") {
      const pattern = value(p[2]);
      const escape = p[3] ? value(p[3]) : null;
      if (pattern === null || (p[3] && escape === null)) return no("LIKE のパターンが値でない（未入力・列）");
      const [text, reason] = likeText(fieldName(p[1]), pattern, escape);
      return text ?? no(reason);
    }
    return no("文字の大小比較・<>（Oracle の並び順や NULL の扱いが SQLite と異なる場合あり）");
  };
  /** 横に ID のある名前の列の条件: その名前の行と、いまの名前がそうなっている ID の行。 */
  const byId = (p: Node, positive: boolean, shown: Shown): string | null => {
    if (!positive || (p[0] !== "null" && p[p.length - 1] === true)) return no(WHY_NOT);
    if (p[0] === "null") {
      if (p[1][0] !== "col") return no("列のない式");
      const name = fieldName(p[1]);
      return p[2] ? `(${name} IS NOT NULL OR ${shown.id} IS NOT NULL)` : orIds(`${name} IS NULL`, shown, (n) => !n);
    }
    const text = compared(p);
    if (text === null) return null;
    if (p[0] === "like") return orIds(text, shown, likes(value(p[2]) ?? "", p[3] ? value(p[3]) : null));
    const given = new Set((p[0] === "in" ? p[2] : [p[2], p[3]]).map(value));
    return orIds(text, shown, (n) => given.has(n));
  };
  const predicate = (p: Node, positive: boolean): string | null => {
    if (p[0] === "aoi") return inAoi(p, positive);
    if (p[0] === "near") return nearTo(p, positive);
    const columns = columnsOf(p);
    if (!columns.length) return no("列のない式");
    const kinds = new Set<string | null>();
    for (const c of columns) {
      const f = fields.get(c[2].toLowerCase());
      if (!f) return no(`表にない列: ${c[2]}`);
      if (!FIELD.test(f[0])) return no(`サーバーに送信できない列名: ${f[0]}`);
      if (f[1] === LEVEL) return no("機密区分の列（区分の名前に読み替えてから比較）");
      if (f[1] === NAMES) return no("ID から名前を取得する列（現在の名前に置き換えてから比較）");
      kinds.add(kindOf(f[1]));
    }
    if (kinds.has(null)) return no("数・文字・日付以外の列（GUID など）");
    if (kinds.size > 1) return no("型の違う列どうしの比較");
    const kind = [...kinds][0];
    const shown = columns.map((c) => fields.get(c[2].toLowerCase())![2]).find((x) => x);
    if (shown) return columns.length === 1 ? byId(p, positive, shown) : no("ID から名前を取得する列と、他の列の比較");
    if (p[0] === "null") return p[1][0] === "col" ? `${fieldName(p[1])} IS ${p[2] ? "NOT " : ""}NULL` : no("列のない式");
    if (kind === "number") {
      if (p[0] === "like") return no("数の列の LIKE");
      return treeSql(p, number);
    }
    if (!positive || p[p.length - 1] === true) return no(WHY_NOT);
    if (kind === "text") return compared(p);
    // 日付: PC の文字は現地時刻、サーバーは時点。両側に 1 日ずつ広げる。年・年と月だけの文字は、その期間の始めと終わりの日で
    const bounds = (o: Node, column: Node): [low: string, high: string, below: string] | null => {
      const days = period(dateValue(o), column[0] === "head" ? column[4] : 19);
      if (!days) return null;
      const [low, high] = [day(days[0], -1), day(days[1], 2)];
      return low !== null && high !== null ? [low, high, (days[2] && day(days[0], 1)) || high] : null;
    };
    const within = (name: string, b: [string, string, ...string[]]) => `(${name} >= ${b[0]} AND ${name} < ${b[1]})`;
    if (p[0] === "cmp") {
      const flip: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };
      const [column, op, other] = isColumn(p[2]) ? [p[2], p[1], p[3]] : [p[3], flip[p[1]] ?? p[1], p[2]];
      const name = fieldName(column);
      if (other[0] === "late") return no(WHY_LATE);
      const b = isColumn(other) || !isColumn(column) ? null : bounds(other, column);
      if (!b) return no("日付は 'YYYY-MM-DD…' の値との比較なら送信可能");
      if (op === ">" || op === ">=") return `${name} >= ${b[0]}`;
      if (op === "<" || op === "<=") return `${name} < ${b[2]}`;
      if (op === "=") return within(name, b);
      return no("日付の <>");
    }
    if (p[0] === "between" && isColumn(p[1])) {
      const [low, high] = [bounds(p[2], p[1]), bounds(p[3], p[1])];
      if (!low || !high) return no("日付は 'YYYY-MM-DD…' の値との比較なら送信可能");
      return within(fieldName(p[1]), [low[0], high[2]]);
    }
    if (p[0] === "in" && isColumn(p[1])) {
      if (p[2].some((o: Node) => o[0] === "late")) return no(WHY_LATE);
      const list = p[2].map((o: Node) => (isColumn(o) ? null : bounds(o, p[1])));
      if (list.length > DAYS || list.includes(null)) return no(`日付の IN（'YYYY-MM-DD…' の値 ${DAYS} 個まで送信可能）`);
      const texts = [...new Set(list.map((b: [string, string, string]) => within(fieldName(p[1]), b)))];
      return texts.length > 1 ? `(${texts.join(" OR ")})` : (texts[0] as string);
    }
    if (p[0] === "like" && isColumn(p[1]) && !p[3]) {
      // '2026-12%' は、その月の中
      const head = /^\d{4}(?:-\d{2}(?:-\d{2})?)?/.exec((value(p[2]) ?? "").split(/[%_]/)[0]);
      const b = head ? bounds(["str", head[0]], p[1]) : null;
      return b ? within(fieldName(p[1]), b) : no("日付の LIKE（'2026-12%' のように先頭が年・月・日のパターンなら送信可能）");
    }
    return no("日付の LIKE");
  };
  const walk = (t: Node, positive: boolean): string | null => {
    if (t[0] === "or" || t[0] === "and") {
      let items: (string | null)[] = t[1].map((x: Node) => walk(x, positive));
      // AND の一部を外すと行は増える（NOT の中の OR も）。
      if ((t[0] === "and") === positive) {
        items = items.filter((x) => x);
        if (!items.length) return null;
      } else if (items.includes(null)) return null;
      return items.length === 1 ? items[0] : `(${items.join(` ${t[0].toUpperCase()} `)})`;
    }
    if (t[0] === "not") {
      const inner = walk(t[1], !positive);
      return inner === null ? null : `(NOT ${inner})`;
    }
    return predicate(t, positive);
  };
  const tree = simplify(part.tree, values);
  if (tree === 1) return [null, WHY_ALWAYS];
  if (!Array.isArray(tree)) return ["1=0", ""]; // どの行も残らない
  const text = walk(tree, true);
  return text ? [text, ""] : [null, [...new Set(why)].join("、") || "送信不可"];
}

// ---- 結合キー ----------------------------------------------------------------------------------

const columnKind = (c: Column) => (c.type === "INTEGER" || c.type === "REAL" ? "number" : c.type === "TEXT" ? "text" : null);

/** SQLite が数と読みうる文字（1e3・+5 …）で、NUMBER の書き方でないもの。 */
function maybeNumber(text: string): boolean {
  const t = text.trim();
  return (t !== "" && !Number.isNaN(Number(t))) || /^[+-]?(inf|infinity|nan)$/i.test(t);
}

/**
 * 列 name の値を kind の Esri の書き方で（1 回ずつ。NULL と '' は除く: Oracle では何にも合わない）。サーバーが SQLite と同じに
 * 合わせるように書けない値（文字の列の小数 …）があれば null。
 */
export function keyValues(columns: Column[], rows: unknown[][], name: string, kind: "number" | "text"): string[] | null {
  const at = columns.findIndex((c) => fold(c.name) === fold(name));
  if (at < 0 || columnKind(columns[at]) !== kind) return null;
  return literals(rows.map((r) => (at < r.length ? r[at] : null)), kind);
}

/** 値の並びを kind の列と比べる Esri の書き方で（keyValues と同じ決まり）。 */
function literals(values: unknown[], kind: "number" | "text"): string[] | null {
  const out = new Set<string>();
  for (const x of values) {
    const v = plain(x);
    if (v === null) continue;
    if (kind === "number") {
      if (typeof v === "number") {
        if (Number.isInteger(v) && Math.abs(v) < 2 ** 53) out.add(String(v));
        else {
          const text = String(v);
          if (!NUMBER.test(text)) return null;
          out.add(text);
        }
      } else if (typeof v === "bigint") out.add(String(v));
      else if (typeof v === "string") {
        // 数でなければ SQLite は文字のまま持つ: 文字は数と等しくならない。
        if (NUMBER.test(v.trim())) out.add(v.trim());
        else if (maybeNumber(v)) return null;
      } else return null;
    } else {
      if (typeof v === "string") {
        if (v) out.add(sqlQuote(v));
      } else if ((typeof v === "number" && Number.isInteger(v)) || typeof v === "bigint") out.add(sqlQuote(String(v)));
      else return null;
    }
  }
  return [...out];
}

/** keys 個の値で読むほうが、表を読むより要求が少ないか（表が上限を超えるときも）。 */
export function worth(keys: number, count: number | null, page: number, limit: number): boolean {
  const chunks = Math.ceil(keys / CHUNK.size);
  if (count === null) return chunks <= UNKNOWN_CHUNKS;
  if (count > limit) return true;
  return chunks < Math.ceil(count / Math.max(1, page));
}

// ---- 読み込みの計画 ----------------------------------------------------------------------------

/** PC の中の表（ネットワーク図の RECORDS・LINKS など）。 */
export interface LocalReader {
  columns: Column[];
  /** 読み込み計画と読んだ表の一覧に出すこと（なければ「このページの中の表」）。 */
  label?: string;
  read(cancelled?: () => boolean): { columns: Column[]; rows: unknown[][] } | Promise<{ columns: Column[]; rows: unknown[][] }>;
  /** 行をまとめた機密区分（行ごとに見ない表: ネットワーク図の点と線など。なければ、設定ファイルの表として行ごとに）。 */
  level?: () => Marking | null;
}

export interface Read {
  table: Table;
  columns: Column[];
  rows: unknown[][];
  /** サーバーでしたこと（なしは ""）。 */
  note: string;
  /** 表示の上限を超えるため除いた行の、区分の文（行の数だけ）。 */
  dropped?: string[];
}

/** 表の 1 回の読み込み。SQL に何度も出る表は、使い方ごとに分けて読むことがある（読んだ行は 1 つの表にまとめる）。 */
export interface Leg {
  uses: string[];
  /** 表の条件（TableRead.pushed）に足す条件。 */
  pushed: string[];
  /** 副問い合わせの答えを先に求めてから送る条件。 */
  late: Part[];
  keys: Key[];
  count: number | null;
}

/** 1 つの表の読み方（「読み込み計画」に出すもの）。 */
export interface TableRead {
  table: Table;
  reader: LocalReader | null;
  /** SQL での使い方（計画の番号。なければ空）。 */
  uses: string[];
  info: LayerInfo | null;
  /** レイヤーの情報を読めなかった理由。 */
  problem: string;
  fields: Map<string, Attribute>;
  /** すべての列（SQL が SHAPE を読めば SHAPE も）。 */
  columns: Column[];
  /** SQL が読む列（fold）。null は全部。 */
  wanted: Set<string> | null;
  /** SQL に出るが値は使わない列（読まずに NULL で入れる）。 */
  blank: Set<string>;
  pushed: string[];
  /** 送らない条件: 文字・理由（・もとの表の列の名前）。 */
  kept: (Kept | [string, string])[];
  /** すべての行を読む理由（送る条件・結合キーがあれば ""）。 */
  whole: string;
  count: number | null;
  /** 読み込みの分け方（どれか 1 つでも条件もキーもなければ、分けずに 1 回で読む）。 */
  legs: Leg[];
  refused: boolean;
  /** どの行も表示の上限を超えるので、読まない（0 行とする）。 */
  over: boolean;
}

export interface Reading {
  sql: string;
  values: Record<string, unknown>;
  plan: Plan | null;
  /** 読む順の見込み（PC の表が先）。 */
  tables: TableRead[];
  shape: boolean;
  /** SQL を空の表でコンパイルできたか（読む列が分かった）。 */
  compiled: boolean;
}

const isEsri = (r: TableRead) => r.reader === null;

/** 設定ファイルの where と読み込み条件（送れなければ null: readEsri が理由を言う）。 */
export function base(table: Table, condition: string): string[] | null {
  const out = table.where && table.where.trim() ? [`(${table.where})`] : [];
  if (condition && condition.trim()) {
    try {
      out.push(ownCondition(condition));
    } catch {
      return null;
    }
  }
  return out;
}

export async function countOf(client: Client, table: Table, clauses: string[], stamp: number | null, minutes: number, points = false): Promise<number | null> {
  const saved = client.ignoreWork ? null : workTable(table);
  if (saved) return saved.rows.length;
  const where = clauses.join(" AND ") || "1=1";
  const token = client.tokenOf(table.url);
  const known = cache.count(table.url, where, token, stamp, minutes);
  if (known !== null) return known;
  const since = cache.mark(table.url);
  let n: unknown;
  try {
    n = (await client.ask(`${table.url}/query`, { ...located(where, points), returnCountOnly: "true" })).count;
  } catch (e) {
    if (e instanceof EsriFailure || e instanceof Error) return null;
    throw e;
  }
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  cache.keepCount(table.url, where, token, stamp, Math.trunc(n), minutes, undefined, since);
  return Math.trunc(n);
}

export interface PrepareOptions {
  values?: Record<string, unknown>;
  /** 表ごとの読み込み条件（Esri の WHERE）。 */
  conditions?: Record<string, string>;
  shape?: boolean;
  /** 結合がなくても件数を聞く（「読み込み計画」・要求の数の見込み）。 */
  countAll?: boolean;
  cacheMinutes?: number;
  /** NOW()・date('now', …) を今の時刻（数ならその時刻）で計算してよいか（読んだ表を持っておき、あとで問い直すなら false）。 */
  clock?: Clock;
  /** 件数を聞く前に、送る条件（pushed）を足す（ダッシュボード: 期間・直近 90 日。sql/narrow.ts）。 */
  narrow?: (plan: Plan | null, reads: TableRead[]) => void;
  /** 表ごとに、SQL に出なくても読む列（1 件ごとの機密区分と情報の種類）。 */
  also?: (t: Table) => string[];
  /** 表示の上限（ダッシュボード）。どの行も超える表は読まない。 */
  over?: Limit | null;
}

const oneLeg = (uses: string[], keys: Key[] = [], late: Part[] = []): Leg => ({ uses, pushed: [], late, keys, count: null });

/** 絞り込みにつながるものがあるか（送る条件・先に答えを求める条件・結合キー）。 */
export const narrowed = (r: TableRead, sends: (clause: string) => boolean = () => true): boolean =>
  r.legs.every((x) => x.keys.length > 0 || x.late.length > 0 || [...r.pushed, ...x.pushed].some(sends));

/** 表の使い方ごとの条件を、送る条件（pushed）・先に答えを求める条件・結合キー・送らない条件（kept）に。usable: 答えを求められる副問い合わせの番号。 */
function push(plan: Plan, r: TableRead, rowid: boolean, values: Record<string, unknown>, usable: Set<number>): void {
  const conditions = (a: string) => plan.parts.get(a) ?? [];
  const columns = (p: Part) => columnsOf(p.tree).map((c) => fold(c[2]));
  const keep = (p: Part, why: string) => {
    if (!p.derived) r.kept.push([p.text, why, columns(p)]);
  };
  r.legs = [oneLeg(r.uses)];
  if (rowid || plan.stray.has(r.table.name)) {
    r.whole = rowid ? WHY_ROWID : WHY_STRAY;
    for (const a of r.uses) for (const p of conditions(a)) keep(p, r.whole);
    return;
  }
  const alive = r.uses.filter((a) => !plan.dead.has(a));
  if (!alive.length) {
    if (r.uses.length) r.pushed.push("1=0"); // どの行も使わない
    return;
  }
  const uses = alive.map((a) => {
    const [sent, late]: [Map<string, Part>, Part[]] = [new Map(), []];
    const list = conditions(a);
    for (const p of [...list.filter((x) => !x.derived), ...list.filter((x) => x.derived)]) {
      const asked = lates(p.tree);
      if (asked.some((i) => !usable.has(i))) keep(p, WHY_PARSE);
      else if (asked.length) {
        // 副問い合わせの答えと比べる条件は、仮の答えで、送れる形か見ておく
        const [, why] = ["1", "2026-01-01"].map((v) => esriText({ ...p, tree: settled(p.tree, () => [v]) }, r.fields, values)).find(([text]) => text) ?? [null, WHY_LATE];
        if (why) keep(p, why);
        else late.push(p);
      } else {
        const [text, why] = esriText(p, r.fields, values);
        if (!text) keep(p, why);
        else if (!sent.has(text)) sent.set(text, p);
      }
    }
    const keys = plan.keys.filter((k) => {
      const f = k.target === a && (k.source || k.ask !== undefined) ? r.fields.get(k.targetColumn.toLowerCase()) : undefined;
      if (k.near !== undefined) return f?.[1].toLowerCase() === GEOMETRY;
      return f && FIELD.test(f[0]) && ["number", "text"].includes(kindOf(f[1]) ?? "");
    });
    return { use: a, sent, late, keys };
  });
  const open = uses.filter((u) => !u.keys.length && !u.late.length);
  const linked = uses.filter((u) => u.keys.length || u.late.length);
  if (uses.length === 1) {
    r.pushed.push(...uses[0].sent.keys());
    r.legs = [oneLeg(r.uses, uses[0].keys, uses[0].late)];
  } else if (linked.length && open.every((u) => u.sent.size) && r.columns.some((c) => c.oid)) {
    // キーのある使い方は 1 つずつ、条件だけの使い方はまとめて
    r.legs = [...(open.length ? [{ ...oneLeg(open.map((u) => u.use)), pushed: either(open.map((u) => [...u.sent.keys()])) }] : []),
      ...linked.map((u) => ({ ...oneLeg([u.use], u.keys, u.late), pushed: [...u.sent.keys()] }))];
  } else {
    together(r, uses.map((u) => u.sent), keep);
    for (const u of uses) for (const p of u.late) keep(p, WHY_TWICE);
  }
  if (r.pushed.length || narrowed(r)) return;
  if (uses.some((u) => u.sent.size)) r.whole = WHY_TWICE;
  else r.whole = r.kept.length || plan.kept.get("")?.length ? "SQL の条件に、サーバーへ送信できるものなし（理由は下に表示）" : "SQL に、この表の行を絞り込む条件なし";
}

/** 使い方ごとの条件を、1 回の読み込みの条件に（送れなくなる条件は keep へ）。 */
function together(r: TableRead, sent: Map<string, Part>[], keep: (p: Part, why: string) => void): void {
  const texts = either(sent.map((m) => [...m.keys()]));
  r.pushed.push(...texts);
  const all = new Set(sent.flatMap((m) => [...m.keys()]));
  if (sent.length > 1 && texts.every((x) => all.has(x))) for (const m of sent) for (const [text, p] of m) if (!texts.includes(text)) keep(p, WHY_TWICE);
}

/** 使い方ごとの条件のどれかに合う行: どの使い方にもある条件と、残りを OR で（残りのない使い方があれば、どの使い方にもある条件だけ）。 */
function either(sent: string[][]): string[] {
  const common = sent[0].filter((x) => sent.every((list) => list.includes(x)));
  const rest = [...new Set(sent.map((list) => list.filter((x) => !common.includes(x)).map((x) => (list.length - common.length > 1 ? `(${x})` : x)).join(" AND ")))];
  return rest.every(Boolean) ? [...common, rest.map((x) => `(${x})`).join(" OR ")] : common;
}

/** 条件にある、先に答えを求める副問い合わせの番号。 */
function lates(tree: Node): number[] {
  const out: number[] = [];
  each(tree, (p) => {
    for (const o of operands(p)) if (o[0] === "late") out.push(o[1]);
    return p;
  });
  return out;
}

/** 副問い合わせの答えを入れた条件（答えのないもの・多すぎるものがあれば、そのまま残す）。NULL と比べた条件は真にならない（偽とする）。 */
function settled(tree: Node, answer: (id: number) => unknown[] | null): Node {
  const never: Node = ["cmp", "=", ["num", "0"], ["num", "1"]];
  const value = (v: unknown): Node | null => {
    const x = plain(v);
    if (x === null) return null;
    if (typeof x === "string") return ["str", x];
    const text = String(x);
    return [NUMBER.test(text) ? "num" : "numx", text];
  };
  return each(tree, (p) => {
    const all = operands(p);
    if (!all.some((o) => o[0] === "late")) return p;
    if (p[0] === "in" && p[2].length === 1 && p[2][0][0] === "late" && p[2][0][2] === "list") {
      const got = answer(p[2][0][1]);
      const items = got && [...new Map(got.map(value).filter((x) => x !== null).map((x) => [JSON.stringify(x), x])).values()];
      if (!items || items.length > CHUNK.size) return p;
      return items.length ? ["in", p[1], items, p[3]] : p[3] ? ["not", never] : never;
    }
    const values = new Map(all.filter((o) => o[0] === "late").map((o) => [o, answer(o[1])]));
    if ([...values.values()].includes(null)) return p;
    const nodes = new Map([...values].map(([o, got]) => [o, value(got![0] ?? null)]));
    if ([...nodes.values()].includes(null)) return p[0] === "cmp" || p[0] === "like" ? never : p;
    return mapOperands(p, (o) => nodes.get(o) ?? o);
  })!;
}

/** SQL が読む列（空の表で SQLite に聞く。レイヤーの情報を読めない表があれば null）。 */
interface Asked {
  schemas: Map<string, Column[]>;
  /** SQL に出る列。 */
  used: Map<string, Set<string>> | null;
  /** 値を使う列。 */
  seen: Map<string, Set<string>> | null;
}

/** 表 1 つの読み込み（まだ何も聞いていない）。 */
const blankRead = (table: Table, reader: LocalReader | null, over: Limit | null): TableRead => ({
  table, reader, uses: [], info: null, problem: "", fields: new Map(), columns: [], wanted: null, blank: new Set(), pushed: [], kept: [], whole: "", count: null, legs: [oneLeg([])], refused: false,
  over: Boolean(over && !reader && tableOver(over, table)),
});

/** 表の列（Esri の表はレイヤーの情報から）。 */
async function readLayer(client: Client, r: TableRead, shape: boolean): Promise<void> {
  if (!isEsri(r)) {
    r.columns = [...(r.reader!.columns.length ? r.reader!.columns : r.table.columns)];
    return;
  }
  try {
    // 聞き直す（直近 1 分のものは使う）: データが最後に変わった時刻で、覚えた答えを使えるか決まる。
    r.info = await client.layer(r.table.url, true);
  } catch (e) {
    r.problem = (e as Error).message; // 前と同じに読む（readEsri が理由を言う）
    return;
  }
  r.fields = fieldsOf(r.info.fields, rowSays(r.table)?.columns.keys(), await client.shown?.(r.table.url, r.info.fields.map((f) => f.name)));
  r.columns = esriColumns(r.table, r.info.fields);
  if (r.info.geometryType && shape && !r.columns.some((c) => c.name.toUpperCase() === SHAPE)) {
    r.columns.push(shapeColumn());
    r.fields.set(fold(SHAPE), [SHAPE, GEOMETRY]); // 形状の属性の名前はレイヤーごとに違う
  }
}

function askColumns(sql: string, reads: TableRead[], values: Record<string, unknown>): Asked {
  const schemas = new Map(reads.map((r) => [r.table.name, r.columns]));
  if (!reads.every((r) => r.columns.length && !r.problem)) return { schemas, used: null, seen: null };
  return { schemas, used: usedColumns(sql, schemas, values), seen: readColumns(sql, schemas) };
}

/** 結合キーの列の名前を、表のとおりに（SQL には大文字・小文字を問わずに書ける）。 */
function nameKeys(plan: Plan, reads: TableRead[]): void {
  const byName = new Map(reads.map((r) => [r.table.name, r]));
  const named = (use: string, column: string) => byName.get(plan.tables.get(use)!)?.columns.find((c) => fold(c.name) === fold(column))?.name ?? column;
  for (const k of plan.keys) [k.sourceColumn, k.targetColumn] = [named(k.source, k.sourceColumn), named(k.target, k.targetColumn)];
}

/** 先に答えを求める副問い合わせ: それだけで計算できる（外の列を使わない）ものの番号と、読む列（表ごと）。 */
function askable(plan: Plan | null, { seen, schemas }: Asked): { usable: Set<number>; early: Map<string, Set<string>> } {
  const usable = new Set<number>();
  const early = new Map<string, Set<string>>();
  plan?.asks.forEach((ask, i) => {
    const got = seen && readColumns(ask.sql, schemas);
    if (!got) return;
    usable.add(i);
    for (const [name, columns] of got) for (const c of columns) early.set(name, (early.get(name) ?? new Set()).add(c));
  });
  if (plan) for (const k of plan.keys) if (k.ask !== undefined && !usable.has(k.ask)) delete k.ask;
  return { usable, early };
}

/** 表 r から読む列（wanted）と、読まずに NULL で入れる列（blank）。rowid を読むかを返す。written: SQL に書いてある rowid の仲間。 */
function wantColumns(r: TableRead, plan: Plan | null, { used, seen }: Asked, early: Map<string, Set<string>>, written: string[]): boolean {
  const name = fold(r.table.name);
  const names = new Set(r.columns.map((c) => fold(c.name)));
  const mine = used?.get(name);
  r.wanted = used ? (mine ?? new Set()) : null;
  if (seen) {
    const wanted = new Set(seen.get(name) ?? []);
    // 結合キーの値は、この表の行から取る
    for (const k of plan?.keys ?? []) if (plan!.tables.get(k.source) === r.table.name) wanted.add(fold(k.sourceColumn));
    for (const c of early.get(name) ?? []) wanted.add(c);
    r.blank = new Set([...(mine ?? names)].filter((c) => names.has(c) && !wanted.has(c)));
    r.wanted = wanted;
  }
  // SQL に書いてあるときだけ（括弧の結合に別名を付けると、書かなくても SQLite は rowid を読むと言う）
  return written.some((w) => !names.has(w)) && (!used || [...(mine ?? [])].some((w) => ROWID.has(w) && !names.has(w)));
}

/** SQL に出なくても読む列（1 件ごとの機密区分。表示の上限があれば、除くのに要る）を足す。 */
function wantAlso(r: TableRead, opt: PrepareOptions): void {
  const names = new Set(r.columns.map((c) => fold(c.name)));
  const also = [...(opt.also?.(r.table) ?? []), ...(opt.over ? rowLevelColumns(r.table) : [])].map(fold).filter((c) => names.has(c));
  if (!also.length || !r.wanted) return;
  r.wanted = new Set([...r.wanted, ...also]);
  for (const c of also) r.blank.delete(c);
}

type Count = (clauses: string[]) => Promise<number | null>;

/** 使い方が 2 つ以上ある表の件数。使い方ごとに分けて読むなら true（1 回で読むなら、使い方を 1 つにまとめる）。 */
async function countLegs(r: TableRead, plan: Plan, count: Count): Promise<boolean> {
  // 分けても要求が減らないほど小さな表・サーバーが条件を受け付けない表は、1 回で
  const all = either(r.legs.map((x) => x.pushed));
  r.count = await count([...r.pushed, ...all]);
  // 位置の結合キーは、使い方ごとに分けて読むほうがよく絞れる（形の相手としても: 混ざると、囲む範囲が広がる）
  const around = plan.keys.some((k) => isNear(k) && r.uses.includes(k.source) && !r.uses.includes(k.target));
  const split = r.count !== null && (Math.ceil(r.count / pageOf(r)) > r.legs.length || (r.count > 1 && around) || (r.count > NEAR_ROWS && r.legs.some((x) => x.keys.some(isNear))));
  if (split) await Promise.all(r.legs.map(async (x) => { x.count = await count([...r.pushed, ...x.pushed]); }));
  if (r.legs.every((x) => x.count !== null)) return true;
  r.legs = [oneLeg(r.uses)];
  r.pushed.push(...all);
  if (!r.pushed.length) r.whole = WHY_SMALL;
  return false;
}

/** 送る条件での件数を聞いて、読み込みの分け方を決める。 */
async function countRead(r: TableRead, plan: Plan | null, count: Count): Promise<void> {
  if (r.legs.length > 1) {
    if (await countLegs(r, plan!, count)) return;
  } else r.count = await count(r.pushed);
  if (r.count === null && r.pushed.length) {
    r.count = await count([]);
    if (r.count !== null) {
      // サーバーが条件を受け付けない: 前と同じに読む。
      r.kept.push(...r.pushed.map((p) => [p, WHY_REFUSED] as [string, string]));
      r.pushed = [];
      r.refused = true;
    }
  }
  r.legs[0].count = r.count;
}

/** 読む順の見込み（PC の表が先。結合キーがあれば、Esri の表は読む順に。キーの値の数は、読むまで分からない）。 */
function inTurn(reads: TableRead[], plan: Plan | null, keyed: boolean): TableRead[] {
  const order = new Map<TableRead, number>();
  const left = keyed ? reads.filter(isEsri).flatMap((r) => r.legs.map((leg) => ({ r, leg }))) : [];
  while (left.length) {
    const [step] = left.splice(left.indexOf(nextOf(left, plan, (x) => x.leg.count)), 1);
    if (!order.has(step.r)) order.set(step.r, order.size);
  }
  return [...reads.filter((r) => !isEsri(r)), ...reads.filter(isEsri).sort((x, y) => (order.get(x) ?? 0) - (order.get(y) ?? 0))];
}

/**
 * 表（PC の表は reader、Esri の表は readEsri で読む）を SQL のために読む計画: レイヤーの情報、読む列、送る条件と順。
 * SQL の誤りはここで AnalysisError（何も読む前）。
 */
export async function prepareReads(client: Client, prepared: [Table, LocalReader | null][], sql: string, opt: PrepareOptions = {}): Promise<Reading> {
  const values = opt.values ?? {};
  const over = opt.over ?? null;
  try {
    under(over, () => checkAoi(sql, values));
  } catch (e) {
    throw new AnalysisError((e as Error).message);
  }
  const reads = prepared.map(([table, reader]) => blankRead(table, reader, over));
  await Promise.all(reads.map((r) => readLayer(client, r, Boolean(opt.shape))));
  const asked = askColumns(sql, reads, values);
  const known = new Map(reads.map((r) => [fold(r.table.name), [r.table.name, r.columns.length ? new Map(r.columns.map((c) => [fold(c.name), c.type])) : null] as [string, Map<string, string> | null]]));
  const plan = planOf(sql, values, known, opt.clock ?? true);
  if (plan) nameKeys(plan, reads);
  const { usable, early } = askable(plan, asked);
  const written = (tokens(sql) ?? []).filter(([k]) => k === "word" || k === "qid").map((t) => fold(tokName(...t))).filter((w) => ROWID.has(w));
  for (const r of reads) {
    if (plan) {
      r.uses = [...plan.tables].filter(([, t]) => t === r.table.name).map(([a]) => a);
      r.legs = [oneLeg(r.uses)];
      r.kept = r.uses.flatMap((a) => plan.kept.get(a) ?? []);
    }
    if (!isEsri(r) || !r.info) continue;
    const rowid = wantColumns(r, plan, asked, early, written);
    if (plan) push(plan, r, rowid, values, usable);
    wantAlso(r, opt);
  }
  opt.narrow?.(plan, reads);
  for (const r of reads) if (r.over) [r.legs, r.count] = [[], 0];
  const esri = reads.filter((r) => isEsri(r) && r.info && !r.over);
  const keyed = esri.some((r) => r.legs.some((x) => x.keys.length > 0 || x.late.length > 0));
  if (keyed || opt.countAll) {
    await Promise.all(esri.map(async (r) => {
      const b = base(r.table, opt.conditions?.[r.table.name] ?? "");
      if (!b) return;
      const stamp = cache.stampOf(r.info!.raw);
      await countRead(r, plan, (clauses) => countOf(client, r.table, [...b, ...clauses.map((p) => `(${p})`)], stamp, opt.cacheMinutes ?? 0, r.info!.points));
    }));
  }
  return { sql, values, plan, tables: inTurn(reads, plan, keyed), shape: Boolean(opt.shape), compiled: asked.used !== null };
}

/** 位置の結合キーか。 */
const isNear = (k: Key) => k.near !== undefined;
/** どの行も合わない条件。 */
const NOWHERE = "1=0";

const pageOf = (r: TableRead) => Math.max(1, Math.min(PAGE, r.info?.maxRecordCount || PAGE));

/** 読み込み 1 回。 */
interface Step { r: TableRead; leg: Leg }

/** あの使い方を読めば、もっと絞れるか（結合キー・先に答えを求める条件の値のもとに、まだ読んでいない使い方がある）。 */
function waits(leg: Leg, plan: Plan | null, unread: Set<string>): boolean {
  const open = (uses: string[]) => uses.some((u) => unread.has(u)) && !uses.some((u) => leg.uses.includes(u));
  return leg.keys.some((k) => open(k.source ? [k.source] : []) || (k.ask !== undefined && open(plan!.asks[k.ask].uses))) || leg.late.some((p) => open(lates(p.tree).flatMap((i) => plan!.asks[i].uses)));
}

/** この使い方の値で、あの読み込みが絞れるか（結合キー・先に答えを求める条件）。 */
function feeds(leg: Leg, to: Leg, plan: Plan | null): boolean {
  const mine = (uses: string[]) => uses.some((u) => leg.uses.includes(u));
  return to.keys.some((k) => mine([k.source]) || (k.ask !== undefined && mine(plan!.asks[k.ask].uses))) || to.late.some((p) => mine(lates(p.tree).flatMap((i) => plan!.asks[i].uses)));
}

/** 次に読むもの: 待っても減らないもの（どのみち同じだけ読む）を先に、なければ行の少ないもの。どちらも件数の順、分からないものは後。 */
function nextOf(left: Step[], plan: Plan | null, size: (s: Step) => number | null): Step {
  const unread = new Set(left.flatMap((s) => s.leg.uses));
  const ready = left.filter((s) => !waits(s.leg, plan, unread));
  const from = ready.length ? ready : left;
  return from.reduce((a, b) => ((size(b) ?? Infinity) < (size(a) ?? Infinity) ? b : a));
}

/** 読むのに要る要求の数の見込み（件数が分かる表だけ。結合キーで減ることはある）。 */
export function requestEstimate(reading: Reading, limit: number): number {
  let n = 0;
  for (const r of reading.tables) {
    if (!isEsri(r) || !r.info) continue;
    for (const { count } of r.legs) n += count === null ? 1 : Math.max(1, Math.ceil(Math.min(count, limit) / pageOf(r)));
  }
  return n;
}

export interface ReadTablesOptions {
  conditions?: Record<string, string>;
  limit: number;
  cancelled?: () => boolean;
  progress?: (percent: number, table: Table) => void;
  cacheMinutes?: number;
  /** 表示の上限（ダッシュボード）。超える行は、読んですぐ除く（副問い合わせの答え・結合キーの値にも使わない）。 */
  over?: Limit | null;
  /** 副問い合わせの中の「今」（ms。なしは実際の時刻）。 */
  now?: number | null;
}

/** 副問い合わせの答えを先に求めるのに待つ時間（ミリ秒）。過ぎれば、その答えでは絞らない。 */
const PATIENCE = 3000;

/** 読んだ表で、副問い合わせの答えを先に求める。 */
class Early {
  private db: Database | null = null;
  private tables = new Map<string, { columns: Column[]; rows: unknown[][] }>();
  private stale = new Set<string>();
  private answers = new Map<number, unknown[] | null>();
  constructor(private reading: Reading, private over: Limit | null, private now: number | null) {
    for (const r of reading.tables) this.set(r.table.name, { columns: r.columns, rows: [] });
  }

  set(name: string, got: { columns: Column[]; rows: unknown[][] }): void {
    this.tables.set(name, got);
    this.stale.add(name);
  }

  /** 副問い合わせの結果の値（使う表をすべて読んだあとに聞く。求められなければ null）。 */
  answer(id: number): unknown[] | null {
    const had = this.answers.get(id);
    if (had !== undefined) return had;
    const { plan, values } = this.reading;
    const ask = plan!.asks[id];
    let got: unknown[] | null = null;
    try {
      this.db ??= new Database();
      for (const name of new Set(ask.uses.map((u) => plan!.tables.get(u)!))) {
        if (this.stale.delete(name)) this.db.add(name, this.tables.get(name)!.columns, this.tables.get(name)!.rows);
      }
      const end = performance.now() + PATIENCE;
      const { rows, cut } = asOf(this.now, () => under(this.over, () => this.db!.run(ask.sql, values, () => performance.now() > end)));
      if (!cut) got = rows.map((r) => r[0]);
    } catch {
      got = null; // SQL の誤りは、最後に本物の SQL が言う
    }
    this.answers.set(id, got);
    return got;
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

/** 結合キー 1 つの値。nulls: NULL の行も要る。 */
interface Values { name: string; kind: "number" | "text"; values: string[]; nulls: boolean; shown?: Shown }

/** 1 回の読み込みでしたこと。 */
interface Log { conditions: boolean; key: number | null; span: [string, string] | null; places: number; columns: number; notes: string[] }

/** 同じ列のキーは、どれにもある値だけに。少ない順。 */
function merged(known: Values[]): Values[] {
  const same = (v: Values, x: string) => (v.kind === "number" ? String(Number(x)) : x);
  const out = new Map<string, Values>();
  for (const v of known) {
    const had = out.get(v.name);
    const mine = new Set(v.values.map((x) => same(v, x)));
    out.set(v.name, had ? { ...had, values: had.values.filter((x) => mine.has(same(v, x))) } : v);
  }
  return [...out.values()].sort((a, b) => a.values.length - b.values.length);
}

/** 次に読むもの。どれも、ほかを先に読めばもっと絞れるなら、いま分かるキーの値で何行になるかを聞いて、少ないものから。 */
async function pick(client: Client, reading: Reading, left: Step[], valuesOf: (s: Step) => Values[], placesOf: (s: Step) => string[], opt: ReadTablesOptions): Promise<Step> {
  const unread = new Set(left.flatMap((s) => s.leg.uses));
  const sizes = new Map(left.map((s) => [s, s.leg.count]));
  if (left.every((s) => waits(s.leg, reading.plan, unread))) {
    await Promise.all(left.map(async (s) => {
      const { r, leg } = s;
      if (leg.count === null || leg.count <= pageOf(r)) return;
      const [key] = merged(valuesOf(s).filter((v) => !v.nulls));
      const places = placesOf(s);
      const b = base(r.table, opt.conditions?.[r.table.name] ?? "");
      if ((!key && !places.length) || !b) return;
      if (places.includes(NOWHERE)) sizes.set(s, 0);
      else if (key && (key.values.length > CHUNK.size || !key.values.length)) sizes.set(s, Math.min(leg.count, key.values.length));
      else {
        const n = await countOf(client, r.table, [...b, ...[...r.pushed, ...leg.pushed, ...places].map((p) => `(${p})`), ...(key ? [among(key, key.values)] : [])], cache.stampOf(r.info!.raw), opt.cacheMinutes ?? 0, r.info!.points);
        if (n !== null) sizes.set(s, n);
      }
    }));
  }
  return nextOf(left, reading.plan, (s) => sizes.get(s) ?? null);
}

/**
 * 読み込み 1 回。places: 位置の結合キーの四角の印。had: この表の、もう読んだ行（同じ行を 2 度読まない）。
 * whole: 表の行を（読み込み条件のほかは）すべて読んだ。less: had の行を除いて読んだ。
 */
async function readLeg(client: Client, reading: Reading, { r, leg }: Step, known: Values[], places: string[], had: { columns: Column[]; rows: unknown[][] } | null, early: Early, left: Step[],
  opt: ReadTablesOptions): Promise<{ got: { columns: Column[]; rows: unknown[][] }; log: Log; whole: boolean; less: boolean }> {
  const { plan, values } = reading;
  const condition = opt.conditions?.[r.table.name] ?? "";
  const minutes = opt.cacheMinutes ?? 0;
  const notes: string[] = [];
  const unread = new Set(left.flatMap((s) => s.leg.uses));
  const sent = [...r.pushed, ...leg.pushed];
  for (const p of leg.late) {
    if (lates(p.tree).some((i) => plan!.asks[i].uses.some((u) => unread.has(u)))) continue;
    const [text] = esriText({ ...p, tree: settled(p.tree, (i) => early.answer(i)) }, r.fields, values);
    if (text && !sent.includes(text)) sent.push(text);
  }
  const conditions = sent.length > 0;
  const all = merged(known.filter((v) => !v.nulls));
  const main = all[0] ?? merged(known)[0] ?? null;
  let key: ReadOptions["key"] = null;
  let span: [string, string, string] | null = null;
  let less = false;
  if (places.includes(NOWHERE)) key = [() => NOWHERE, []];
  else if (main) {
    const n = main.values.length;
    if (main.kind === "number" && n > CHUNK.size && !main.nulls) span = await spanOf(client, r, leg, [...sent, ...places], main.name, main.values, condition, opt.limit, minutes);
    // 1 回で足りる表も、その値でほかの表が絞れるなら（同じ 1 回で、次のキーが減る）
    const passed = n <= CHUNK.size && !main.nulls && left.some((s) => s.leg !== leg && feeds(leg, s.leg, plan));
    if (!span && (passed || worth(n + (main.nulls ? CHUNK.size : 0), leg.count, pageOf(r), opt.limit))) {
      const not = had && !main.nulls && r.legs.some((x) => x.keys.some(isNear)) ? except(r, had, main) : null;
      key = [(values) => among(main, values) + (not?.(values) ?? ""), main.values];
      less = not !== null;
    }
  }
  // ほかの列のキーも、1 回で送れる数なら条件に足す
  if ((key && key[1].length) || span) for (const v of all.slice(1)) if (v.values.length <= CHUNK.size) sent.push(among(v, v.values));
  const read = (pushed: string[], by: ReadOptions["key"]) => readEsri(client, r.table, condition, {
    shape: reading.shape, limit: opt.limit, cancelled: opt.cancelled, pushed, near: places, key: by, notes, fields: r.wanted, cacheMinutes: minutes,
  });
  let got = await read([...sent, ...(span ? [span[0]] : [])], key);
  const over = () => notes.includes("fallback") || notes.includes("work");
  if (main?.nulls && key && !over()) {
    const more = await read([...sent, orIds(`${main.name} IS NULL`, main.shown, (n) => !n)], null);
    got = over() ? more : { columns: got.columns, rows: [...got.rows, ...more.rows] };
  }
  // キーで分けて聞いた行も、表の順（OBJECTID）に: 並びで決まる答えが、1 回で読んだときと同じになる
  const at = got.columns.findIndex((c) => c.oid);
  if (key && at >= 0) got.rows.sort((a, b) => Number(a[at]) - Number(b[at]));
  const log: Log = {
    conditions, key: key ? key[1].length + Number(Boolean(main?.nulls) && !key[1].length && !places.includes(NOWHERE)) : null, span: span ? [span[1], span[2]] : null,
    places: notes.includes("placeless") ? 0 : placesIn(places), columns: got.columns.length, notes,
  };
  return { got, log, whole: over() || (!sent.length && !key && !span && (!places.length || notes.includes("placeless"))), less };
}

/** もう読んだ行 had のうち、結合キー main の値 values に合うものを除く条件（values → ' AND OBJECTID NOT IN (…)'）。除けなければ null。 */
function except(r: TableRead, had: { columns: Column[]; rows: unknown[][] }, main: Values): ((values: string[]) => string) | null {
  const oid = r.info!.objectIdField;
  const [id, at] = [had.columns.findIndex((c) => c.oid), had.columns.findIndex((c) => fold(c.name) === fold(main.name))];
  if (id < 0 || at < 0 || !FIELD.test(oid)) return null;
  const by = new Map<string, number[]>();
  for (const row of had.rows) {
    const [text] = literals([row[at]], main.kind) ?? [];
    if (text === undefined || typeof row[id] !== "number") continue;
    by.set(text, [...(by.get(text) ?? []), row[id] as number]);
  }
  if (!by.size) return null;
  return (values) => {
    const ids = [...new Set(values.flatMap((v) => by.get(v) ?? []))].slice(0, 4 * CHUNK.size);
    let out = "";
    for (let i = 0; i < ids.length; i += CHUNK.size) out += ` AND ${oid} NOT IN (${ids.slice(i, i + CHUNK.size).join(", ")})`;
    return out;
  };
}

/** 計画どおりに各表を読む（読み始めた順）。 */
export async function readTables(client: Client, reading: Reading, opt: ReadTablesOptions): Promise<Read[]> {
  const out = new Map<TableRead, Read>();
  /** 使い方 → 読んだ列と行（分けて読んだ表は、その回の行だけ）。 */
  const rowsOf = new Map<string, { columns: Column[]; rows: unknown[][] }>();
  const logs = new Map<TableRead, Log[]>();
  const steps = reading.tables.length + 1;
  const { plan } = reading;
  const early = new Early(reading, opt.over ?? null, opt.now ?? null);
  const begin = (t: Table) => {
    if (opt.cancelled?.()) throw new AnalysisError("取消");
    opt.progress?.((100 * out.size) / steps, t);
  };
  /** 分けて読んだ表で、同じ行を 2 度数えない（OBJECTID → 区分の文）。 */
  const dropped = new Map<TableRead, Map<unknown, string>>();
  const sifted = (r: TableRead, got: { columns: Column[]; rows: unknown[][] }): { columns: Column[]; rows: unknown[][] } => {
    if (!opt.over) return got;
    const { rows, dropped: gone } = sift(opt.over, r.table, got.columns, got.rows);
    if (!gone.length) return got;
    const at = got.columns.findIndex((c) => c.oid);
    const left = new Set(rows);
    const mine = dropped.get(r) ?? new Map<unknown, string>();
    let i = 0;
    for (const row of got.rows) if (!left.has(row)) mine.set(at >= 0 ? row[at] : row, gone[i++]);
    dropped.set(r, mine);
    return { columns: got.columns, rows };
  };
  const keep = (r: TableRead, uses: string[], got: { columns: Column[]; rows: unknown[][] }, note: string) => {
    out.set(r, { table: r.table, columns: got.columns, rows: got.rows, note });
    for (const u of uses) rowsOf.set(u, got);
    early.set(r.table.name, got);
  };
  for (const r of reading.tables) {
    if (isEsri(r)) {
      if (r.over) keep(r, r.uses, { columns: r.columns, rows: [] }, "");
      continue;
    }
    begin(r.table);
    const { level, label } = r.reader!;
    const got = await r.reader!.read(opt.cancelled);
    const own = { columns: [...got.columns], rows: opt.over && level && !opt.over.allows(level()) ? [] : [...got.rows] };
    keep(r, r.uses, level ? own : sifted(r, own), label ?? "");
  }
  let left: Step[] = reading.tables.filter(isEsri).flatMap((r) => r.legs.map((leg) => ({ r, leg })));
  const unread = () => new Set(left.flatMap((s) => s.leg.uses));
  /** 位置の結合キーの相手の形のまわりの四角の印（まだ分からないものは除く）。一度決まれば変わらない。 */
  const marks = new Map<Key, string>();
  const placesOf = (s: Step): string[] => s.leg.keys.flatMap((k) => {
    if (k.near === undefined) return [];
    let mark = marks.get(k);
    if (mark === undefined) {
      const answer = k.ask !== undefined && !plan!.asks[k.ask].uses.some((u) => unread().has(u)) ? early.answer(k.ask) : null;
      const source = rowsOf.get(k.source);
      const at = source?.columns.findIndex((c) => fold(c.name) === fold(k.sourceColumn)) ?? -1;
      const wkts = answer ?? (source && at >= 0 ? source.rows.map((row) => row[at]) : plan!.dead.has(k.source) ? [] : null);
      if (!wkts) return [];
      marks.set(k, (mark = nearClause(wkts, k.near, s.r.info!.points)));
    }
    return [mark];
  });
  /** 結合キーの値（まだ分からない・サーバーで比べられないものは除く）。 */
  const valuesOf = (s: Step): Values[] => s.leg.keys.flatMap((k) => {
    if (isNear(k)) return [];
    const [name, type, shown] = s.r.fields.get(k.targetColumn.toLowerCase())!;
    const kind = kindOf(type) as "number" | "text";
    const ask = k.ask === undefined ? null : plan!.asks[k.ask];
    const answer = ask && (ask.kind === "none" || ask.kind === kind) && !ask.uses.some((u) => unread().has(u)) ? early.answer(k.ask!) : null;
    const source = rowsOf.get(k.source);
    const at = source?.columns.findIndex((c) => fold(c.name) === fold(k.sourceColumn)) ?? -1;
    if (k.nulls && (answer ? answer.includes(null) : source?.rows.some((row) => (row[at] ?? null) === null))) return [];
    const values = answer ? literals(answer, kind) : source ? keyValues(source.columns, source.rows, k.sourceColumn, kind) : plan!.dead.has(k.source) ? [] : null;
    return values ? [{ name, kind, values, nulls: Boolean(k.nulls), shown }] : [];
  });
  while (left.length) {
    const step = left.length > 1 && left.some((s) => s.leg.keys.length || s.leg.late.length) ? await pick(client, reading, left, valuesOf, placesOf, opt) : left[0];
    const { r, leg } = step;
    begin(r.table);
    const { got, log, whole, less } = await readLeg(client, reading, step, valuesOf(step), placesOf(step), out.get(r) ?? null, early, left, opt);
    left = left.filter((s) => s !== step && !(whole && s.r === r));
    logs.set(r, [...(logs.get(r) ?? []), log]);
    const now = filled(sifted(r, got), r);
    const had = out.get(r);
    keep(r, whole ? r.uses : leg.uses, now, "");
    if (had && !whole) {
      // 分けて読んだ行を、OBJECTID で 1 つの表に（表の順のまま: 1 回で読んだときと同じ）
      const at = now.columns.findIndex((c) => c.oid);
      const rows = new Map([...had.rows, ...now.rows].map((row) => [Number(row[at]), row]));
      if (rows.size > opt.limit) throw new AnalysisError(`${r.table.name}: 件数が上限（${fmt(opt.limit)} 件）を超えたため取得を中止。条件で絞り込むか、古い行を整理`, "E_TOO_MANY");
      const all = { columns: now.columns, rows: [...rows].sort((a, b) => a[0] - b[0]).map(([, row]) => row) };
      out.set(r, { ...had, ...all });
      if (less) for (const u of leg.uses) rowsOf.set(u, all); // 除いた行も、この使い方の行
      early.set(r.table.name, all);
    }
  }
  early.close();
  for (const [r, read] of out) {
    if (logs.has(r)) read.note = noteOf(r, logs.get(r)!);
    if (dropped.has(r)) read.dropped = [...dropped.get(r)!.values()];
  }
  return [...out.values()];
}

/** 値を使わない列を、NULL で足す（列の順は表のとおり）。 */
function filled(got: { columns: Column[]; rows: unknown[][] }, r: TableRead): { columns: Column[]; rows: unknown[][] } {
  const at = new Map(got.columns.map((c, i) => [fold(c.name), i]));
  const columns = r.columns.filter((c) => at.has(fold(c.name)) || r.blank.has(fold(c.name)));
  if (columns.length === got.columns.length) return got;
  const from = columns.map((c) => at.get(fold(c.name)) ?? -1);
  return { columns, rows: got.rows.map((row) => from.map((i) => (i < 0 ? null : row[i]))) };
}

/** 多くの数の結合キーの `F BETWEEN 最小 AND 最大`（その行のほうが、キーの IN より要求が少ないとき）。 */
async function spanOf(client: Client, r: TableRead, leg: Leg, sent: string[], name: string, keys: string[], condition: string, limit: number,
  minutes: number): Promise<[string, string, string] | null> {
  const page = pageOf(r);
  const numbers = [...keys].sort((a, b) => Number(a) - Number(b));
  const [low, high] = [numbers[0], numbers[numbers.length - 1]];
  const clause = `${name} BETWEEN ${low} AND ${high}`;
  const b = base(r.table, condition);
  if (!b) return null;
  const n = await countOf(client, r.table, [...b, ...sent.map((p) => `(${p})`), clause], cache.stampOf(r.info!.raw), minutes, r.info!.points);
  if (n === null || n > limit) return null;
  const pages = Math.max(1, Math.ceil(n / page));
  const whole = leg.count !== null && leg.count <= limit ? Math.ceil(leg.count / page) : Infinity;
  return pages < Math.ceil(keys.length / CHUNK.size) && pages < whole ? [clause, low, high] : null;
}

export const fmt = (n: number) => n.toLocaleString("en-US");
const short = (text: string) => (text.length > 80 ? `${text.slice(0, 80)}…` : text);
export const ago = (seconds: number) => (seconds < 60 ? "1 分以内" : `${Math.floor(seconds / 60)} 分前`);

function noteOf(r: TableRead, logs: Log[]): string {
  const notes = logs.flatMap((l) => l.notes);
  let text: string;
  if (notes.includes("fallback") || r.refused) text = "サーバーでの絞り込み不可。読み込み条件のみで読み込み";
  else if (logs.every((l) => l.key === 0)) return "結合する行がないため読み込みなし";
  else {
    const what = (l: Log) => [...(l.conditions ? ["条件"] : []), ...(l.key ? [`結合キー ${fmt(l.key)} 件`] : []), ...(l.span ? [`結合キーの範囲 ${l.span[0]}〜${l.span[1]}`] : []), ...(l.places ? [`位置の範囲 ${fmt(l.places)} か所`] : [])];
    const done = logs.length > 1 ? [`${logs.length} 回に分けて（${logs.map((l) => (l.key === 0 ? "なし" : what(l).join("と") || "すべて")).join("／")}）`] : what(logs[0]);
    const columns = Math.min(...logs.map((l) => l.columns));
    if (columns < r.table.columns.length) done.push(`列 ${columns}/${r.table.columns.length}`);
    text = done.length ? "サーバーで絞り込み: " + done.join("・") : "";
    if (notes.includes("placeless")) text = `${text ? `${text}、` : ""}サーバーが位置の条件を拒否したため、位置では絞り込まずに読み込み`;
  }
  const ages = notes.filter((n) => n.startsWith("cache:")).map((n) => Number(n.split(":")[1]));
  if (ages.length) {
    const cached = notes.includes("read") ? "一部キャッシュ" : `キャッシュ（${ago(Math.max(...ages))}）`;
    text = text ? `${text}、${cached}` : cached;
  }
  return text;
}

// ---- 「読み込み計画」 ---------------------------------------------------------------------------

/** 読み込みの計画を日本語で（「読み込み計画」）。 */
export function describe(reading: Reading, conditions: Record<string, string> = {}, cacheMinutes = 0, limit = 100_000): string {
  const plan = reading.plan;
  const lines = ["読み込み計画（実行前の見込み。結合キーの値は、前の表の読み込み後に確定）", ""];
  if (!plan) lines.push("・SQL を解析できないため、条件と結合キーはサーバーへ送信しない（main.表 など）。", "");
  else if (!reading.compiled) lines.push("・読み込む列を特定できないため、すべての列を読み込み。", "");
  const names = plan ? plan.names : new Map<string, string>();
  reading.tables.forEach((r, n) => {
    const i = n + 1;
    const t = r.table;
    const title = t.title && t.title !== t.name ? `${t.name}（${t.title}）` : t.name;
    const shown = [...new Set(r.uses.map((a) => names.get(a) ?? a))];
    const alias = shown.some((x) => fold(x) !== fold(t.name)) ? `  SQL では ${shown.join("・")}` : "";
    lines.push(`${i}. ${title}${alias}`);
    if (!isEsri(r)) lines.push(`   ${r.reader!.label ?? "このページの中の表"}（サーバーへの問い合わせなし）`);
    else if (!r.info) lines.push(`   レイヤーの情報の取得に失敗: ${r.problem}`);
    else {
      const b = base(t, conditions[t.name] ?? "") ?? [];
      const before = new Set(reading.tables.slice(0, n).map((x) => x.table.name));
      const linked = r.legs.some((x) => x.keys.length || x.late.length);
      const clauses = (x: Leg) => [...b, ...[...r.pushed, ...x.pushed].map((p) => `(${p})`)].join(" AND ");
      if (r.count !== null) lines.push(`   件数: ${fmt(r.count)} 行（サーバーの応答）${r.count > limit ? `。上限 ${fmt(limit)} 行を超過（条件での絞り込みが必要）` : ""}`);
      if (r.legs.length > 1) lines.push(`   使い方ごとに、${r.legs.length} 回に分けて読み込み（1 つの表に統合）`);
      for (const x of r.legs) {
        const pad = r.legs.length > 1 ? "     " : "   ";
        if (r.legs.length > 1) lines.push(`   (${r.legs.indexOf(x) + 1}) SQL では ${[...new Set(x.uses.map((a) => names.get(a) ?? a))].join("・")}${x.count !== null ? `: 条件に合うのは ${fmt(x.count)} 行` : ""}`);
        lines.push(`${pad}サーバーへ送る WHERE: ${aoiWords(clauses(x)) || (linked ? `なし（${x.keys.length ? "結合キーのみ" : "先に求める条件のみ"}）` : "なし（すべての行）")}`);
        const told = new Set<string>();
        const tell = (line: string) => {
          if (!told.has(line)) lines.push(pad + line);
          told.add(line);
        };
        for (const p of x.late) tell(`先に結果を求めて送る条件: ${p.text || "結合の相手の列と同じ条件"}（副問い合わせの表の読み込み後に、その値で絞り込み）`);
        for (const k of x.keys) {
          if (k.near !== undefined) {
            const source = plan!.tables.get(k.source);
            if (source === undefined || !(before.has(source) || source === r.table.name)) continue;
            tell(`位置の結合キー: 先に読み込む ${source === r.table.name ? "この表" : source} の ${k.sourceColumn} ${k.near ? `から ${k.near} km 以内` : "に重なる所"}のみを読み込み（形の周囲を ${COVER_MAX} か所までの四角で囲んで送り、読み込み後に形どうしを比較）`);
            continue;
          }
          const how = `の値で ${k.targetColumn} を絞り込み（IN で ${CHUNK.size} 件ずつ、数値で件数が多い場合は範囲。すべて読み込むほうが速い場合は使用しない${k.nulls ? "。NULL の行も読み込み" : ""}）`;
          const source = plan!.tables.get(k.source);
          const own = source === r.table.name;
          if (k.ask !== undefined && plan!.asks[k.ask].uses.every((u) => before.has(plan!.tables.get(u)!) || plan!.tables.get(u) === r.table.name)) tell(`結合キー: 先に求める ${short(plan!.asks[k.ask].text)} の結果${how}`);
          else if (source !== undefined && (before.has(source) || own)) tell(`結合キー: 先に読み込む ${own ? "この表" : source} の ${k.sourceColumn} ${how}`);
        }
      }
      if (r.whole && !r.pushed.length && !b.length) lines.push(`   すべての行を読み込む理由: ${r.whole}`);
      if (r.wanted) {
        const readCols = r.columns.filter((c) => r.wanted!.has(fold(c.name)) || c.oid).map((c) => c.name);
        lines.push(`   読み込む列: ${readCols.length} / ${r.columns.length}（${readCols.join(", ")}）`);
      } else lines.push(`   読み込む列: すべて（${r.columns.length}）`);
      const got = cache.age(t.url, cache.stampOf(r.info.raw), cacheMinutes);
      if (got !== null) lines.push(`   キャッシュ: ${ago(got)}に取得した結果あり（同じ問い合わせはサーバーに送信しない）`);
    }
    for (const line of new Set(r.kept.map(([text, why]) => `   送らない条件: ${aoiWords(text)} … ${why}`))) lines.push(line);
    lines.push("");
  });
  if (plan) for (const [text, why] of plan.kept.get("") ?? []) lines.push(`・PC のみで判定する条件: ${text} … ${why}`);
  return lines.join("\n").trimEnd() + "\n";
}

/** 読んだ表を入れたデータベースで SQL を実行する（Database を作って閉じる）。 */
/**
 * 読んだ表を入れたままのデータベース（同じ問いを、サーバーへ聞かずに計算し直す。ダッシュボードの「更新の間隔」で
 * NOW()・SAT_POINT など時刻で変わる値を出し直す）。使い終えたら close。
 */
export class KeptQuery {
  private db: Database | null = new Database();
  constructor(reads: Read[], readonly sql: string, private values: Record<string, unknown> = {}, private over: Limit | null = null) {
    try {
      for (const r of reads) this.db!.add(r.table.name, r.columns, r.rows);
    } catch (e) {
      this.close();
      throw e;
    }
  }

  run(cancelled?: () => boolean, limit = RESULT_LIMIT): Result {
    if (!this.db) throw new AnalysisError("再計算に使う表なし（再読み込みが必要）");
    return under(this.over, () => this.db!.run(this.sql, this.values, cancelled, limit));
  }

  close(): void {
    this.db?.close();
    this.db = null;
  }
}

export function runOn(reads: Read[], sql: string, values: Record<string, unknown> = {}, cancelled?: () => boolean, limit = RESULT_LIMIT) {
  const db = new Database();
  try {
    for (const r of reads) db.add(r.table.name, r.columns, r.rows);
    return db.run(sql, values, cancelled, limit);
  } finally {
    db.close();
  }
}

/** 形状の代わりに表へ入れる印の頭（表の文字には出ない制御文字）。 */
const MARK = "\u0001";
/** WITH 名前(列, …) AS（列の名前を付け替えるので、SHAPE と書かずに形状を使える）。 */
const RENAMES = /\w\s*\([^()]*\)\s*AS\s*(?:(?:NOT\s+)?MATERIALIZED\s*)?\(/iu;

/**
 * runOn と同じ答えを、形状（SHAPE）を短い印に置き換えて計算し、結果で元の文字に戻す。SHAPE と書かない SQL（SELECT * だけが形状を
 * 運ぶもの）用: 大きな面を多くの行につないでも、行ごとに形状の文字を作らないので、時間もメモリも形状なしとほぼ同じ。
 */
export function runLight(reads: Read[], sql: string, values: Record<string, unknown> = {}, cancelled?: () => boolean): Result {
  if (wantsShape(sql) || RENAMES.test(code(sql))) return runOn(reads, sql, values, cancelled);
  const shapes: string[] = [];
  const marks = new Map<string, string>();
  const markOf = (v: string) => {
    let m = marks.get(v);
    if (m === undefined) {
      m = `${MARK}${shapes.push(v) - 1}`;
      marks.set(v, m);
    }
    return m;
  };
  function* marked(rows: Read["rows"], at: number) {
    for (const r of rows) {
      const copy = r.slice();
      if (typeof r[at] === "string") copy[at] = markOf(r[at]);
      yield copy;
    }
  }
  const db = new Database();
  try {
    for (const r of reads) {
      const at = r.columns.findIndex((c) => c.name.toUpperCase() === SHAPE);
      db.add(r.table.name, r.columns, at < 0 ? r.rows : marked(r.rows, at));
    }
    const out = db.run(sql, values, cancelled);
    for (const r of out.rows) for (let i = 0; i < r.length; i++) {
      const v = r[i];
      if (typeof v === "string" && v.charCodeAt(0) === 1) r[i] = shapes[Number(v.slice(1))] ?? v;
    }
    return out;
  } finally {
    db.close();
  }
}
