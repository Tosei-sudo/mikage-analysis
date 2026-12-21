// ダッシュボードのデータの置き場（ページの中の SQLite。開いている間だけ。ブラウザには残さない）。
// データ X は表 "__データ_<番号>" に入れ、問うたびに一時ビュー X（条件で絞った表）を作り直す。データから作ったパネルの SQL は X に問う。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { Database, type Column, type ColumnType } from "../sql/engine";
import { quoteName } from "../sql/text";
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

export class DataStore {
  private db: Database | null = null;
  private tables = new Map<string, { table: string; columns: string[]; rows: number; time: string; kinds: Record<string, ColumnKind> }>();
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
    this.tables.set(name, { table, columns: [...t.columns], rows: t.rows.length, time: t.columns.includes(time) ? time : guessTimeColumn(t.columns, t.rows), kinds: Object.fromEntries(t.columns.map((c, i) => [c, kinds[i]])) });
    this.version++;
  }

  drop(name: string): void {
    const t = this.tables.get(name);
    if (!t || !this.db) return;
    this.dropView(name);
    this.db.db.exec(`DROP TABLE IF EXISTS ${quoteName(t.table)}`);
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
    const r = db.run(sql, values);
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
