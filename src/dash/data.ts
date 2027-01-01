// ダッシュボードのデータの置き場（ページの中の SQLite。開いている間だけ。ブラウザには残さない）。
// データ X は表 "__データ_<番号>" に入れ、問うたびに一時ビュー X（条件で絞った表）を作り直す。データから作ったパネルの SQL は X に問う。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { limit, under } from "../core/limit";
import { Database, type Column, type ColumnType } from "../sql/engine";
import { quoteName } from "../sql/text";
import { type AreaWkt, type At, type Box, type Spots, atColumns, atOf, inside, insideAoi, sameRows, spotsOf } from "./aoi";
import { viewSql } from "./link";
import { guessTimeColumn } from "./period";

export interface Table {
  columns: string[];
  rows: SqlValue[][];
  cut: boolean;
}

/** 列の型（数だけの列は数、ほかは文字）。 */
export function typesOf(columns: string[], rows: SqlValue[][]): ColumnType[] {
  return columns.map((_c, i) => {
    let seen = false, int = true;
    for (const r of rows) {
      const v = r[i];
      if (v === null || v === undefined) continue;
      if (typeof v === "bigint") { seen = true; continue; }
      if (typeof v !== "number") return "TEXT";
      seen = true;
      if (!Number.isInteger(v)) int = false;
    }
    return seen ? (int ? "INTEGER" : "REAL") : "TEXT";
  });
}

export type ColumnKind = "number" | "date" | "text";
const DATE = /^\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?(?:Z|[+-]\d{2}:?\d{2})?$/;

/** 列の種類（数だけ → 数、日時の文字が 9 割以上 → 日時、ほかは文字。値がなければ文字）。 */
export function kindsOf(columns: string[], rows: SqlValue[][]): ColumnKind[] {
  return columns.map((_c, i) => {
    let n = 0, num = 0, date = 0;
    for (const r of rows.length > 5000 ? rows.slice(0, 5000) : rows) {
      const v = r[i];
      if (v === null || v === undefined) continue;
      n++;
      if (typeof v === "number" || typeof v === "bigint") num++;
      else if (typeof v === "string" && DATE.test(v)) date++;
    }
    return !n ? "text" : num === n ? "number" : date >= n * 0.9 ? "date" : "text";
  });
}

/**
 * 同じ名前の列（SELECT *, SHAPE の SHAPE・結合した表の ID など。SQLite は大文字・小文字を問わない）を表に入れられる形に:
 * 前の同じ名前の列と値がすべて同じなら落とし、違えば「名前_2」…と名前を変える。
 */
export function uniqueColumns(t: Table): Table {
  const key = (c: string) => c.replace(/[A-Z]/g, (x) => x.toLowerCase());
  const first = new Map<string, number>();
  const taken = new Set(t.columns.map(key));
  const keep: number[] = [];
  const names: string[] = [];
  t.columns.forEach((c, i) => {
    const k = key(c);
    const j = first.get(k);
    if (j === undefined) {
      first.set(k, i);
      keep.push(i);
      names.push(c);
      return;
    }
    if (t.rows.every((r) => r[i] === r[j])) return;
    let n = 2;
    while (taken.has(key(`${c}_${n}`))) n++;
    taken.add(key(`${c}_${n}`));
    keep.push(i);
    names.push(`${c}_${n}`);
  });
  if (keep.length === t.columns.length && names.every((c, i) => c === t.columns[i])) return t;
  return { columns: names, rows: t.rows.map((r) => keep.map((i) => r[i])), cut: t.cut };
}

interface Kept {
  table: string;
  columns: string[];
  rows: number;
  time: string;
  kinds: Record<string, ColumnKind>;
  /** 位置の列（なければ null）。 */
  at: At | null;
  /** 記録の位置（範囲で絞るときに 1 回だけ読む。null は位置とみなせない）。 */
  spots?: Spots | null;
  /** 範囲（Zone の名前）ごとの、入る行の番号（位置がなければ、ない）。 */
  inside: Map<string, number[]>;
}

/** 絞る範囲: 地図の見えている範囲の四角か、AOI の並びとまわりの km。 */
export type Zone = { boxes: Box[] } | { list: string; km: number };
/** 地図の見えている範囲の名前（条件「地域」は、そのパネルの id）。 */
const MAP_ZONE = "";

export class DataStore {
  private db: Database | null = null;
  private tables = new Map<string, Kept>();
  /** 絞る範囲（at は表の名前の番号、why は使えない理由: 見つからない AOI の名前など）と、地域の形。 */
  private zones = new Map<string, { zone: Zone; at: number; why: string }>();
  private zoneSeq = 0;
  private areas: AreaWkt | null = null;
  /** 今の一時ビューの中身（同じなら作り直さない）。 */
  private views = new Map<string, string>();
  private seq = 0;
  /** 入れ直すたびに増える（パネルの答えを覚え直す目印）。 */
  version = 0;

  private open(): Database {
    this.db ??= new Database();
    return this.db;
  }

  has(name: string): boolean {
    return this.tables.has(name);
  }

  columns(name: string): string[] {
    return this.tables.get(name)?.columns ?? [];
  }

  rows(name: string): number {
    return this.tables.get(name)?.rows ?? 0;
  }

  /** 列の種類（列の名前 → 数・日時・文字）。 */
  kinds(name: string): Record<string, ColumnKind> {
    return this.tables.get(name)?.kinds ?? {};
  }

  /** 数の列の最小・最大（なければ null）。 */
  range(name: string, column: string): [number, number] | null {
    const t = this.tables.get(name);
    if (!t || !this.db || !t.columns.includes(column)) return null;
    const c = quoteName(column);
    const [lo, hi] = this.db.db.selectArray(`SELECT MIN(${c}), MAX(${c}) FROM ${quoteName(t.table)}`) ?? [];
    return typeof lo === "number" && typeof hi === "number" ? [lo, hi] : null;
  }

  /** 列の文字の値（絞らずに、多い順に most まで。入力の候補に）。 */
  values(name: string, column: string, most = 200): string[] {
    const t = this.tables.get(name);
    if (!t || !this.db || !t.columns.includes(column)) return [];
    const c = quoteName(column);
    return this.db.db.selectValues(`SELECT ${c} FROM ${quoteName(t.table)} WHERE typeof(${c}) = 'text' AND length(${c}) BETWEEN 1 AND 60 GROUP BY 1 ORDER BY COUNT(*) DESC LIMIT ${most}`) as string[];
  }

  /** 期間で絞る日時の列の見当（なければ ""）。 */
  timeColumn(name: string): string {
    return this.tables.get(name)?.time ?? "";
  }

  names(): string[] {
    return [...this.tables.keys()];
  }

  /** 元の表の名前（つなぐ列の副問い合わせが使う）。 */
  table(name: string): string {
    return quoteName(this.tables.get(name)?.table ?? `__データ_なし`);
  }

  /** データを入れる（同じ名前があれば入れ替え）。time: 期間で絞る日時の列が分かっていれば（なければ値から見当を付ける）。 */
  load(name: string, given: Table, time = ""): void {
    const t = uniqueColumns(given);
    const db = this.open();
    const old = this.tables.get(name);
    const table = old?.table ?? `__データ_${this.seq++}`;
    const types = typesOf(t.columns, t.rows);
    const columns: Column[] = t.columns.map((c, i) => ({ name: c, type: types[i] }));
    this.dropView(name);
    db.add(table, columns, t.rows);
    const kinds = kindsOf(t.columns, t.rows);
    const kept: Kept = {
      table, columns: [...t.columns], rows: t.rows.length, time: t.columns.includes(time) ? time : guessTimeColumn(t.columns, t.rows),
      kinds: Object.fromEntries(t.columns.map((c, i) => [c, kinds[i]])), at: atOf(t.columns, t.rows), inside: new Map(),
    };
    this.tables.set(name, kept);
    for (const key of this.zones.keys()) this.narrow(kept, key);
    this.version++;
  }

  // ---- 範囲で絞る（地図の見えている範囲・条件「地域」の AOI。aoi.ts） ----

  /** 範囲に入る行の番号を入れる表。 */
  private insideTable = (t: Kept, key: string) => quoteName(`${t.table.replace(/^__データ_/, "__範囲_")}_${this.zones.get(key)?.at ?? 0}`);

  /** データ 1 つの、範囲に入る行を調べ直す（変わったら true）。 */
  private narrow(t: Kept, key: string): boolean {
    let next: number[] | null = null;
    const z = this.zones.get(key);
    if (z && t.at && this.db) {
      if (t.spots === undefined) {
        const rows = this.db.db.selectArrays(`SELECT ${atColumns(t.at).map(quoteName).join(", ")} FROM ${quoteName(t.table)} ORDER BY _rowid_`);
        t.spots = spotsOf(t.at, rows, this.areas);
      }
      if (t.spots && !z.why) {
        try {
          next = "boxes" in z.zone ? inside(t.spots, z.zone.boxes) : insideAoi(t.spots, z.zone.list, z.zone.km);
        } catch (e) {
          z.why = (e as Error).message;
        }
      }
    }
    if (sameRows(t.inside.get(key) ?? null, next)) return false;
    if (next) t.inside.set(key, next);
    else t.inside.delete(key);
    if (next && this.db) {
      const table = this.insideTable(t, key);
      this.db.db.exec(`CREATE TABLE IF NOT EXISTS ${table} (r INTEGER PRIMARY KEY); DELETE FROM ${table}`);
      this.db.db.exec({ sql: `INSERT INTO ${table} SELECT value FROM json_each(?)`, bind: [JSON.stringify(next)] });
    }
    return true;
  }

  /** 絞る範囲の 1 つを変える（null は外す）。areas: 地域の形（読み終えたら渡し直す）。どれかのデータで入る記録が変わったら true。 */
  setZone(key: string, zone: Zone | null, areas: AreaWkt | null = this.areas): boolean {
    let changed = false;
    if (areas !== this.areas) {
      this.areas = areas;
      const spots = [...this.tables.values()].filter((t) => t.at?.kind === "area");
      for (const t of spots) delete t.spots;
      for (const t of spots) for (const k of this.zones.keys()) if (k !== key && this.narrow(t, k)) changed = true;
    }
    const old = this.zones.get(key);
    if (zone) this.zones.set(key, { zone, at: old?.at ?? this.zoneSeq++, why: "" });
    for (const t of this.tables.values()) {
      if (!zone && old && this.db && t.inside.has(key)) this.db.db.exec(`DROP TABLE IF EXISTS ${this.insideTable(t, key)}`);
    }
    if (!zone) this.zones.delete(key);
    // （表示の上限を超える表の AOI は、名前が見つからないのと同じ）
    under(limit.peek(), () => { for (const t of this.tables.values()) if (this.narrow(t, key)) changed = true; });
    return changed;
  }

  /** データを範囲で絞る条件（その範囲がない・データに位置がなければ ""。AOI が見つからなければ Error: 黙って全件にしない）。 */
  zoneCond(name: string, key: string): string {
    const why = this.zones.get(key)?.why;
    if (why) throw new Error(why);
    const t = this.tables.get(name);
    return t?.inside.has(key) ? `${quoteName(t.table)}._rowid_ IN (SELECT r FROM ${this.insideTable(t, key)})` : "";
  }

  /** 地図の見えている範囲（null は絞らない）。 */
  setAoi(aoi: Box[] | null, areas: AreaWkt | null = null): boolean {
    return this.setZone(MAP_ZONE, aoi && { boxes: aoi }, areas);
  }
  aoiCond(name: string): string {
    return this.zoneCond(name, MAP_ZONE);
  }

  /** 地域の ID・地名だけで位置が決まるデータがあるか（地域の形が要る）。 */
  needsAreas(): boolean {
    return [...this.tables.values()].some((t) => t.at?.kind === "area");
  }

  drop(name: string): void {
    const t = this.tables.get(name);
    if (!t || !this.db) return;
    this.dropView(name);
    this.db.db.exec([quoteName(t.table), ...[...t.inside.keys()].map((k) => this.insideTable(t, k))].map((x) => `DROP TABLE IF EXISTS ${x}`).join("; "));
    this.tables.delete(name);
    this.version++;
  }

  private dropView(name: string): void {
    if (!this.db || !this.views.has(name)) return;
    this.db.db.exec(`DROP VIEW IF EXISTS temp.${quoteName(name)}`);
    this.views.delete(name);
  }

  /** 一時ビュー（データの名前）を条件で絞った形に。 */
  private setView(name: string, conds: string[]): void {
    const t = this.tables.get(name)!;
    const body = viewSql(quoteName(t.table), conds);
    if (this.views.get(name) === body) return;
    const db = this.db!;
    db.db.exec(`DROP VIEW IF EXISTS temp.${quoteName(name)}`);
    db.db.exec(`CREATE TEMP VIEW ${quoteName(name)} AS ${body}`);
    this.views.set(name, body);
  }

  /** 問う（conds: データごとの条件。データの名前の表は、その条件で絞ったもの）。 */
  run(sql: string, values: Record<string, unknown>, conds: (name: string) => string[] = () => []): Table {
    const db = this.open();
    for (const name of this.tables.keys()) this.setView(name, conds(name));
    // 置き場の行は、読むときに表示の上限を超えるものを除いてある（SAT_REACH・IN_AOI の中で引くものにだけ要る）
    const r = under(limit.peek(), () => db.run(sql, values));
    return { columns: r.columns, rows: r.rows, cut: r.cut };
  }

  close(): void {
    this.db?.close();
    this.db = null;
    this.tables.clear();
    this.views.clear();
    this.version++;
  }
}
