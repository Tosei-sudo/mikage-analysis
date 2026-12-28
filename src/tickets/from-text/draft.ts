// 新規チケットの「文章から仮入力」（tsudo 2026-12-28）の決まり（DOM・窓口なし。単体テストが読む）: 文章から読んだ値を、空の欄だけに仮に入れる。
// 人が入れた欄・触った欄は変えない。読むのは MIKAGE（QGIS_SKYWATCH の docs/features/tickets.md「文章から仮入力」）: 言葉の手がかりが先に、
// 生成 AI の種類と題名があとから届く。
import type { TicketSet } from "../api";
import { dayValue } from "../model";

export type DraftField = "kind" | "title" | "body" | "part" | "priority" | "due" | "assignee" | "level" | "errorCode";
/** 読み取りに出す順。 */
const ORDER: DraftField[] = ["kind", "title", "body", "part", "priority", "due", "assignee", "level", "errorCode"];

/** 窓口 `draft` の答え（due は日付の文字「2026-12-29」）。 */
export interface DraftAnswer {
  set: Partial<Record<DraftField, string>>;
  read: { field: DraftField; words: string }[];
  dropped: string[];
  notes: string[];
}

/** 読み取り 1 つ: 値と、もとの言葉（生成 AI の答えなら ai）。kept: 欄が入力済みで入れなかった。 */
export interface Reading { field: DraftField; value: string; words: string; ai?: boolean; kept?: boolean }

/** 貼った文章と、その仮入力。 */
export interface Pasted {
  text: string;
  /** 仮入力のまま、人が触っていない欄（黄色）。 */
  put: DraftField[];
  read: Reading[];
  /** 内容から除いた文（あいさつ・名乗り）。 */
  dropped: string[];
  notes: string[];
}
export const NOTHING: Pasted = { text: "", put: [], read: [], dropped: [], notes: [] };

const EMPTY = (v: unknown): boolean => v === undefined || v === null || v === "";
const valueOf = (field: DraftField, value: string): TicketSet => ({ [field]: field === "due" ? dayValue(value, true) : value });

/** 仮入力のままの欄を空に戻す（人が触った欄は残す）。 */
export function undone(set: TicketSet, p: Pasted): TicketSet {
  return Object.fromEntries(Object.entries(set).filter(([k]) => !p.put.includes(k as DraftField)));
}

/** 人が欄を変えた: その欄はもう仮入力ではない。 */
export function touched(p: Pasted | undefined, part: object): Pasted | undefined {
  return p && p.put.some((f) => f in part) ? { ...p, put: p.put.filter((f) => !(f in part)) } : p;
}

/** プロジェクトを替えた: なくなった欄（種類・部品など。プロジェクトごと）の読み取りも外す。 */
export const moved = (p: Pasted | undefined, set: TicketSet): Pasted | undefined => p && { ...p, put: p.put.filter((f) => f in set), read: p.read.filter((r) => r.field in set) };

/** 窓口の答えを、前の仮入力と入れ替えて入れる。can: その人が入れられる欄か。 */
export function filled(set: TicketSet, p: Pasted, a: DraftAnswer, can: (f: DraftField) => boolean): { set: TicketSet; pasted: Pasted } {
  let next = undone(set, p);
  const put: DraftField[] = [], read: Reading[] = [];
  for (const { field, words } of [...a.read].sort((x, y) => ORDER.indexOf(x.field) - ORDER.indexOf(y.field))) {
    const value = a.set[field];
    if (!value || !can(field)) continue;
    const kept = !EMPTY(next[field]);
    read.push({ field, value, words, ...(kept ? { kept } : {}) });
    if (kept) continue;
    next = { ...next, ...valueOf(field, value) };
    put.push(field);
  }
  return { set: next, pasted: { text: p.text, put, read, dropped: put.includes("body") ? a.dropped : [], notes: a.notes } };
}

/** 生成 AI に聞くこと: 人が決めていない種類と、件名のない文章の題名。 */
export const asksOf = (set: TicketSet, p: Pasted): { kind: boolean; title: boolean } => ({
  kind: p.put.includes("kind") || EMPTY(set.kind),
  title: p.read.some((r) => r.field === "title" && !r.kept && r.words !== "件名"),
});

/** 生成 AI の種類（ID）と題名に差し替える。答えを待つ間に人が触った欄は変えない。 */
export function better(set: TicketSet, p: Pasted, got: { kind?: string; title?: string }): { set: TicketSet; pasted: Pasted } {
  let next = set, { put, read } = p;
  for (const field of ["kind", "title"] as const) {
    const value = got[field];
    if (!value || !(p.put.includes(field) || EMPTY(set[field]))) continue;
    next = { ...next, [field]: value };
    put = [...put.filter((f) => f !== field), field];
    read = [...read.filter((r) => r.field !== field), { field, value, words: "", ai: true }];
  }
  return { set: next, pasted: { ...p, put, read: [...read].sort((x, y) => ORDER.indexOf(x.field) - ORDER.indexOf(y.field)) } };
}
