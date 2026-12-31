// 「データ管理」の窓口（MIKAGE の入力の窓口の data_manage/…、QGIS_SKYWATCH の mikage/core/dash_inputs/data_manage.py）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/data-management.md。書くのは MIKAGE だけで、読んだものはこのページのメモリの中だけ。
// 時刻はすべてエポックのミリ秒。
import { inputAsk } from "../dash/input-api";

/** 分類。rows: その分類だけの記録、below: 下の分類も合わせた記録（どちらも削除済みは入れない）、last: 最後の記録の撮像日時。 */
export interface ClassRow { id: string; path: string[]; aliases: string[]; members: number; rows: number; below: number; last: number | null }

/** 変更の種類（知らないものは、前と後だけを出す）。 */
export type ChangeKind = "CLASS_MERGE" | "CLASS_RENAME" | "ACTIVITY_MERGE" | "MEMBER_MERGE" | "CLASS_RELABEL" | "DATA_FIX" | "DATA_NUMBER" | (string & {});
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

/** 活動。大分類ごと（root が空の行は、設定ファイルの activities だけにある言葉）。classes: その言葉を活動に持つ分類。 */
export interface ActivityRow { root: string; word: string; classes: string[]; settings: boolean; rows: number; last: number | null }
/** 個体。kind: 分類の名前。 */
export interface IndividualRow { id: string; name: string; aliases: string[]; kind: string; classId: string; rows: number; last: number | null }

/** 表ごとの件数。writable が偽の表は書き換えない（why に理由）。 */
export interface Count { key: string; label: string; rows: number; writable: boolean; why: string }
/** 1 つにする数と、移す数。 */
export interface Moved { joined: number; moved: number }
export interface Option { id: string; kinds: string[]; text: string }
/** 両方にあってちがう項目。chosen は選んでいる option の id か "both"。 */
export interface Choice { key: string; kind: string; label: string; both: boolean; chosen: string; options: Option[] }
export const BOTH = "both";

/** 種類ごとの中身。分類は below・individuals、個体は things・twice、活動は root・classes・settings。 */
export interface Special {
  below?: Moved | null; individuals?: Moved | null;
  /** joined: 1 つの個体に合わせる対象物の数、mixed: 別の個体の記録がまざり、変えない対象物。 */
  things?: { joined: number; mixed: string[] };
  /** 同じ画像に両方の記録がある（別の個体のおそれ）。list は 20 枚まで。 */
  twice?: { images: number; list: { image: string; names: string[] }[] } | null;
  /** classes: 活動が変わる分類、settings: 設定ファイルにもある言葉。 */
  root?: string; classes?: string[]; settings?: string[];
  /** 記録の付け直し。things: 付け直した対象物の数、moved: 移した個体の登録の数、made: 新しい分類を作った。 */
  relabel?: { things: number; moved: number; made: boolean };
}
export interface Preview extends Special {
  sources: string[]; target: string; before: string[]; after: string;
  counts: Count[]; total: number; deleted: number; choices: Choice[];
  /** 大分類をまたぐとき、元の大分類に残る同じ対象物の記録。 */
  others: { rows: number; names: string[] } | null;
  /** 見ていた中身の印（merge にそのまま渡す）。 */
  expect: string;
}

/** 変更と、その中身。failed: 書き換えられなかった表、left: 元に戻さなかったもの（点検の直し・記録の付け直しは、直さなかったものも）、stay: 残した分類。 */
export interface Detail extends Change, Special {
  counts: Count[];
  failed: { key: string; label: string; why: string }[]; stay: string[];
  left: { table: string; id: string; what: string }[]; leftCount: number;
  /** データの点検で直したこと。lines: 直した行（200 行まで。count は全部の数）。 */
  fix?: { key: string; how: string; lines: string[]; count: number; to: { id: string; name: string; note: string } | null };
}

/** changes: 新しい順に 500 件まで。open: 途中の変更の ID。 */
export interface Home {
  user: string; classes: ClassRow[]; changes: Change[]; open: string | null;
  /** 件数を数えられなかった理由（空なら数えた）。 */
  why: string;
  /** 人の名前（分からない人はユーザー名のまま出す）。 */
  people?: { user: string; name: string }[];
}

/** 統合の指定。sources・target は、分類と個体は ID、活動は言葉。root: 活動の範囲の大分類（"" はすべて）。 */
export interface MergeAsk { kind: ChangeKind; sources: string[]; target: string; root?: string; choices?: Record<string, string>; keepNames?: boolean; together?: boolean }

export const call = <T>(path: string, body?: unknown): Promise<T> => inputAsk<T>(`data_manage/${path}`, body);
const byId = (path: string, id: string): string => `${path}?id=${encodeURIComponent(id)}`;

export const home = (): Promise<Home> => call("home");
export const activities = (): Promise<{ activities: ActivityRow[]; why: string }> => call("activities");
/** alike: 同じ大分類で、名前か別名が同じ書き方の組（個体の ID）。 */
export const individuals = (): Promise<{ individuals: IndividualRow[]; alike: string[][]; why: string }> => call("individuals");
export const change = async (id: string): Promise<Detail> => (await call<{ change: Detail }>(byId("change", id))).change;
export const progress = async (id: string): Promise<Change> => (await call<{ change: Change }>(byId("progress", id))).change;
export const preview = async (ask: MergeAsk): Promise<Preview> => (await call<{ preview: Preview }>("preview", ask)).preview;
/** 始めたら change。見ていた件数とちがえば、書かずに新しい件数（preview）。 */
export const merge = (ask: MergeAsk & { reason: string; expect: string }): Promise<{ change?: Change; preview?: Preview; changed?: boolean }> => call("merge", ask);
export const resume = async (id: string): Promise<Change> => (await call<{ change: Change }>("resume", { id })).change;
export const undo = async (id: string): Promise<Change> => (await call<{ change: Change }>("undo", { id })).change;
