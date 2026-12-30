// 「データ管理」の窓口（MIKAGE の入力の窓口の data_manage/…、QGIS_SKYWATCH の mikage/core/dash_inputs/data_manage.py）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/data-management.md。書くのは MIKAGE だけで、読んだものはこのページのメモリの中だけ。
// 時刻はすべてエポックのミリ秒。
import { inputAsk } from "../dash/input-api";

/** 分類。rows: その分類だけの記録、below: 下の分類も合わせた記録（どちらも削除済みは入れない）、last: 最後の記録の撮像日時。 */
export interface ClassRow { id: string; path: string[]; aliases: string[]; members: number; rows: number; below: number; last: number | null }

/** 変更の種類。段階 2・3 で増える（知らないものは、前と後だけを出す）。 */
export type ChangeKind = "CLASS_MERGE" | "CLASS_RENAME" | "ACTIVITY_MERGE" | "MEMBER_MERGE" | (string & {});
export type ChangeState = "RUNNING" | "DONE" | "UNDOING" | "UNDONE";

/** 変更の記録の 1 つ。before・after は名前（分類は「船舶 > 貨物」）。 */
export interface Change {
  id: string; kind: ChangeKind; state: ChangeState; before: string[]; after: string; reason: string;
  /** 書き換えた件数と、書き換える件数。back: 元に戻している間に、戻し終わった件数（この PC で実行中のときだけ）。 */
  rows: number; total: number; back: number | null;
  by: string; at: number | null; doneAt: number | null; undoneBy: string; undoneAt: number | null;
  running: boolean;
  /** 止まった理由（この PC で実行していたとき）。 */
  problem: string;
  can: { resume: boolean; undo: boolean };
}

/** 表ごとの件数。writable が偽の表は書き換えない（why に理由）。 */
export interface Count { key: string; label: string; rows: number; writable: boolean; why: string }
/** 1 つにする数と、移す数。 */
export interface Moved { joined: number; moved: number }
export interface Option { id: string; kinds: string[]; text: string }
/** 両方にあってちがう項目。chosen は選んでいる option の id か "both"。 */
export interface Choice { key: string; kind: string; label: string; both: boolean; chosen: string; options: Option[] }
export const BOTH = "both";

export interface Preview {
  sources: string[]; target: string; before: string[]; after: string;
  counts: Count[]; total: number; deleted: number; below: Moved; individuals: Moved; choices: Choice[];
  /** 大分類をまたぐとき、元の大分類に残る同じ対象物の記録。 */
  others: { rows: number; names: string[] } | null;
  /** 見ていた中身の印（merge にそのまま渡す）。 */
  expect: string;
}

/** 変更と、その中身。failed: 書き換えられなかった表、left: 元に戻さなかったもの、stay: 残した分類。 */
export interface Detail extends Change {
  counts: Count[]; below: Moved | null; individuals: Moved | null;
  failed: { key: string; label: string; why: string }[]; stay: string[];
  left: { table: string; id: string; what: string }[]; leftCount: number;
}

/** changes: 新しい順に 500 件まで。open: 途中の変更の ID。 */
export interface Home {
  user: string; classes: ClassRow[]; changes: Change[]; open: string | null;
  /** 件数を数えられなかった理由（空なら数えた）。 */
  why: string;
  /** 人の名前（前の MIKAGE は言わない: ユーザー名のまま出す）。 */
  people?: { user: string; name: string }[];
}

/** 統合の指定。 */
export interface MergeAsk { sources: string[]; target: string; choices?: Record<string, string>; keepNames?: boolean; together?: boolean }

const call = <T>(path: string, body?: unknown): Promise<T> => inputAsk<T>(`data_manage/${path}`, body);
const byId = (path: string, id: string): string => `${path}?id=${encodeURIComponent(id)}`;

export const home = (): Promise<Home> => call("home");
export const change = async (id: string): Promise<Detail> => (await call<{ change: Detail }>(byId("change", id))).change;
export const progress = async (id: string): Promise<Change> => (await call<{ change: Change }>(byId("progress", id))).change;
export const preview = async (ask: MergeAsk): Promise<Preview> => (await call<{ preview: Preview }>("preview", ask)).preview;
/** 始めたら change。見ていた件数とちがえば、書かずに新しい件数（preview）。 */
export const merge = (ask: MergeAsk & { reason: string; expect: string }): Promise<{ change?: Change; preview?: Preview; changed?: boolean }> => call("merge", ask);
export const resume = async (id: string): Promise<Change> => (await call<{ change: Change }>("resume", { id })).change;
export const undo = async (id: string): Promise<Change> => (await call<{ change: Change }>("undo", { id })).change;
