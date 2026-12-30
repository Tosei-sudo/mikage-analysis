// 「データの点検」の窓口（MIKAGE の data_manage/check・check_rows・choices・fix）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/data-management.md「データの点検」。点検の結果は MIKAGE が持ち、ここでは見る分だけ読む。
import { inputAsk } from "../dash/input-api";
import type { Change } from "./api";

/** 直し方。pick: 直す前に選ぶもの（class: 分類の木から、item: choices から、line: その行の choices から、""は選ばない）。 */
export interface Fix { how: "align" | "point" | "clear" | "remove" | "number" | (string & {}); label: string; pick: "class" | "item" | "line" | ""; undo: boolean }
/** 点検の 1 項目。lines: 同じことを言う行をまとめた数、rows: 表の行の数、why: 読めなかった理由、locked: ここで直せない理由。 */
export interface Item { key: string; table: string; label: string; note: string; lines: number; rows: number; why: string; locked: string; fixes: Fix[] }
export interface Group { id: string; label: string; note: string; checks: Item[] }
export interface Checked {
  running: boolean; done: number; total: number; step: string; at: number; endedAt: number | null;
  /** 途中で止まった理由。 */
  problem: string;
  groups: Group[];
}
export interface Choice { id: string; name: string; note: string }
/** 点検の行。count: 表の行の数、ids: 同じ名前の登録の ID。 */
export interface Line { id: string; what: string; note: string; count: number; ids?: string[]; choices?: Choice[] }

const call = <T>(path: string, body?: unknown): Promise<T> => inputAsk<T>(`data_manage/${path}`, body);

export const checked = async (): Promise<Checked | null> => (await call<{ check: Checked | null }>("check")).check;
export const start = async (): Promise<Checked | null> => (await call<{ check: Checked | null }>("check", {})).check;
export const lines = (key: string, from: number): Promise<{ total: number; rows: Line[] }> => call(`check_rows?key=${encodeURIComponent(key)}&from=${from}`);
export const choices = (key: string, text: string): Promise<{ total: number; choices: Choice[] }> => call(`choices?key=${encodeURIComponent(key)}&text=${encodeURIComponent(text)}`);
/** rows: 点検の行の id（省略は全部）。to: 付け替える先の ID。 */
export const fix = async (ask: { key: string; how: string; rows?: string[]; to?: string; reason: string }): Promise<Change> => (await call<{ change: Change }>("fix", ask)).change;
