// ダッシュボードの連動（DOM なし。単体テストが読む）。
// データ = 記録 1 件が 1 行の問い。ページの中の SQLite に表として入れ、データから作ったパネルはその表に問う。
// 選択 = あるパネルで選んだ行 → データの条件（SQL の WHERE）。ほかのパネルは、その条件で絞った表（同じ名前の一時ビュー）に問い直す。
// つなぐ列: データ A の列と B の列を結ぶ。A の選択は B に「B の列 IN (SELECT A の列 FROM 絞った A)」として届く。
// 位置でつなぐ: 「絞った A のどれかと形が重なる B の記録」（ST_INTERSECTS。地域を選ぶと、その中の観測記録に絞る）。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { quoteName } from "../sql/text";
import type { SelValue, TimeBin } from "./model";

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
  /** 地図の表示範囲で絞り込む（地図を動かすと選び直す）。 */
  extent?: boolean;
  /** 条件のパネルで選んだ値（パネルの見た目を戻す）。 */
  pick?: SelValue;
  /** 「これを除く」（where は除く条件。tuples は除いた値）。 */
  not?: boolean;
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

/** 日付の文字に日を足す（YYYY-MM-DD）。 */
function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** まとめ方 bin の値 v（model.ts の binSql の形）の記録の条件（形が違えば null）。 */
export function binCond(col: string, v: string, bin: TimeBin): string | null {
  const name = quoteName(col);
  const day = `substr(${name}, 1, 10)`;
  let m: RegExpExecArray | null;
  switch (bin) {
    case "minute":
      return (m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(v)) ? `(${day} = ${literal(m[1])} AND substr(${name}, 12, 5) = ${literal(m[2])})` : null;
    case "hour":
      return (m = /^(\d{4}-\d{2}-\d{2}) (\d{2}):00$/.exec(v)) ? `(${day} = ${literal(m[1])} AND substr(${name}, 12, 2) = ${literal(m[2])})` : null;
    case "day":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${day} = ${literal(v)}` : null;
    case "week":
      return /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) ? `${day} BETWEEN ${literal(v)} AND ${literal(addDays(v, 6))}` : null;
    case "month":
      return /^\d{4}-\d{2}$/.test(v) ? `substr(${name}, 1, 7) = ${literal(v)}` : null;
    case "quarter": {
      if (!(m = /^(\d{4})-Q([1-4])$/.exec(v))) return null;
      const q = Number(m[2]);
      return `substr(${name}, 1, 7) BETWEEN ${literal(`${m[1]}-${String(q * 3 - 2).padStart(2, "0")}`)} AND ${literal(`${m[1]}-${String(q * 3).padStart(2, "0")}`)}`;
    }
    case "year":
      return /^\d{4}$/.test(v) ? `substr(${name}, 1, 4) = ${literal(v)}` : null;
    default:
      return null;
  }
}

/** 1 つの列の条件（値の並び。bin: データから作ったパネルのまとめ方）。 */
function columnCond(col: string, values: SqlValue[], bin: TimeBin = ""): string {
  const name = quoteName(col);
  const parts: string[] = [];
  const nulls = values.some((v) => v === null || v === undefined);
  const plain: SqlValue[] = [];
  const heads = new Map<number, string[]>();
  for (const v of values) {
    if (v === null || v === undefined) continue;
    const binned = bin && typeof v === "string" ? binCond(col, v, bin) : null;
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
export function whereOf(dims: string[], tuples: SqlValue[][], bins: Record<string, TimeBin> = {}): string {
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
 * base: データごとのいつもの条件（期間）。つないだ相手の選択を相手の期間の中で読むときに足す（d 自身の分は呼ぶ側で）。
 */
export function condsFor(
  d: string, sels: Selection[], links: DataLink[], except: string | null, table: (name: string) => string, seen: Set<string> = new Set([d]),
  base: (name: string) => string[] = () => [],
): string[] {
  const out = sels.filter((s) => s.data === d && s.panel !== except).map((s) => s.where);
  for (const l of links) {
    let other: string, mine: string, theirs: string;
    if (l.from === d) [other, mine, theirs] = [l.to, l.fromColumn, l.toColumn];
    else if (l.to === d) [other, mine, theirs] = [l.from, l.toColumn, l.fromColumn];
    else continue;
    if (seen.has(other)) continue;
    const sub = condsFor(other, sels, links, except, table, new Set([...seen, other]), base);
    if (!sub.length) continue;
    // 相手の選択は、相手の期間の中の記録で（期間そのものはつないだ先へ届けない）
    const where = [...base(other), ...sub].map((c) => `(${c})`).join(" AND ");
    out.push(l.spatial
      // 外の表の列は表の名前で書く（中の FROM は相手の表。相手の条件の列は相手の列として読まれる）
      ? `EXISTS (SELECT 1 FROM ${table(other)} WHERE ${where} AND ST_INTERSECTS(${table(d)}.${quoteName(mine)}, ${table(other)}.${quoteName(theirs)}) = 1)`
      : `${quoteName(mine)} IN (SELECT ${quoteName(theirs)} FROM ${table(other)} WHERE ${where})`);
  }
  return out;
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
