// チケット管理の窓口（MIKAGE の入力の窓口の tickets/…、QGIS_SKYWATCH の mikage/core/dash_inputs/tickets.py）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/tickets.md。書くのは MIKAGE だけで、答えはブラウザに残さない。
// 時刻はすべてエポックのミリ秒。開始はその日の 0:00:00、期限・終わりはその日の 23:59:59（model.ts の dayStart・dayEnd）。
import { status } from "../core/esri.js";
import { newDashId } from "../dash/api";
import { inputAsk } from "../dash/input-api";

export type Color = "gray" | "blue" | "orange" | "purple" | "green" | "red" | "teal" | "pink";
export type StateClass = "TODO" | "DOING" | "DONE";
export type Priority = "URGENT" | "HIGH" | "MIDDLE" | "LOW";
export type Impact = "" | "STOP" | "HARD" | "MINOR";

export interface Person { user: string; name: string }
export interface Team { id: string; name: string; parent: string; mine: boolean }

export interface Project {
  id: string; name: string; description: string; color: string; template: string; owner: string; managers: string[];
  createAll: boolean; createTeams: string[]; workAll: boolean; workTeams: string[]; viewMode: "ALL" | "MEMBERS";
  /** 機密区分の上限（レベル。"" はなし）。 */
  maxLevel: string;
  archived: boolean; order: number; revision: number;
  can: { create: boolean; work: boolean; manage: boolean };
}

/** プロジェクトごとの選択肢（状態・種類・部品）。stateClass・limit・pauses は状態だけ。 */
export interface Option {
  id: string; project: string; type: "STATE" | "KIND" | "PART"; name: string; color: Color; order: number; active: boolean;
  stateClass?: StateClass; limit?: number | null; pauses?: boolean;
}

export interface Template { id: "DEV" | "WORK" | "AI" | "EMPTY"; name: string; about: string; options: Option[] }

export interface Plan {
  id: string; project: string; type: "SPRINT" | "RELEASE"; name: string; goal: string; start: number | null; end: number | null;
  status: "PLANNED" | "ACTIVE" | "DONE"; notes: string; order: number;
}

export interface Setting {
  id: string; project: string; type: string; name: string; owner: string; shared: boolean; active: boolean; body: object;
  ranAt: number | null; order: number; revision: number;
}

export interface Home {
  user: string; developer: boolean; now: number;
  people: Person[]; teams: Team[];
  projects: Project[]; options: Option[]; plans: Plan[]; settings: Setting[]; templates: Template[];
  feedbackProject: string; attachments: boolean; fileMax: number;
  /** チケットの機密区分・プロジェクトの上限を使えるか（前の版の MIKAGE にはない）。 */
  levels?: boolean; maxLevels?: boolean;
  /** 汎用通知（自動化の「知らせる」）と、その宛先の「開発者グループ」を使えるか（前の版の MIKAGE にはない）。 */
  notices?: boolean; noticeGroup?: boolean;
}

export interface Row {
  id: string; no: string; project: string; title: string; kind: string; state: string; stateClass: StateClass;
  priority: Priority; impact: Impact; assignee: string; reporter: string; reportedAt: number;
  part: string; labels: string[]; start: number | null; due: number | null; foundVersion: string; fixedVersion: string;
  parent: string; sprint: string; release: string; estimate: number | null; spent: number | null; rank: number;
  responseDue: number | null; respondedAt: number | null; resolveDue: number | null; closedAt: number | null; pausedAt: number | null;
  approval: "" | "NEEDED" | "WAITING" | "APPROVED" | "RETURNED"; errorCode: string; sameCount: number;
  custom: Record<string, unknown>; activityAt: number; revision: number;
  /** 機密区分（レベル//種類,種類。"" は表の区分のまま）。 */
  level: string;
  /** blocked: 先に終わらせるチケットが未完了。blockedBy: 先に終わらせるチケットの ID（完了も含む）。 */
  unread: boolean; watching: boolean; blocked: boolean; blockedBy: string[];
}

export interface Context {
  version?: string; qgis?: string; os?: string; error?: string; detail?: string;
  image?: { id: string; name: string }; log?: string[]; screen?: string;
}
export interface Comment {
  id: string; author: string; body: string; at: number; editedAt: number | null; mentions: string[]; files: number[];
  mine: boolean; canDelete: boolean;
}
export interface Change {
  id: string; action: "CREATE" | "UPDATE" | "LINK" | "ATTACH" | "REQUEST" | "APPROVE" | "RETURN" | "SAME" | "AUTO";
  actor: string; at: number; note: string;
  /** from・to は画面の文。 */
  changes: { field: string; label: string; from: string; to: string }[];
}
export interface Link {
  id: string; type: "BLOCKS" | "DUPLICATE" | "RELATED" | "ITEM"; direction: "out" | "in"; ticket: Row | null;
  item: { kind: string; id: string; name: string } | null; user: string; at: number;
}
export interface Work { id: string; user: string; at: number; hours: number; note: string; mine: boolean }
export interface TicketFile { id: number; name: string; type: string; size: number }

/** チケット 1 件のすべて（GET ticket）。 */
export interface Whole {
  ticket: Row & { body: string; context: Context | null };
  comments: Comment[]; changes: Change[]; links: Link[]; children: Row[]; works: Work[]; files: TicketFile[];
  watchers: string[];
  /** 今の申請に承認した人。 */
  approvals: { user: string; at: number; note: string }[];
  /** 自分が「自分も同じ」を押した。 */
  same: boolean;
  /** edit: 題名・内容・影響・添付。 */
  can: { edit: boolean; work: boolean; manage: boolean; approve: boolean; request: boolean };
  /** 今の状態から進める状態の ID。 */
  moves: string[];
}

/** 直す項目（変えるものだけ。空にするのは null か ""）。 */
export type TicketSet = Partial<Pick<Row, "title" | "kind" | "state" | "priority" | "impact" | "assignee" | "part" | "labels" | "start" | "due"
  | "foundVersion" | "fixedVersion" | "parent" | "sprint" | "release" | "estimate" | "rank" | "project" | "custom" | "errorCode" | "level">>
  & { body?: string; context?: Context | null; errorKey?: string };

export interface Conflict { field: string; label: string; mine: string; theirs: string; by: string; at: number }
export type Saved = { conflict?: undefined; ticket: Row; wrote: string[] } | { conflict: Conflict[]; ticket: Row };

export interface Notice {
  id: string; ticket: string; no: string; title: string; project: string;
  kind: "ASSIGN" | "MENTION" | "COMMENT" | "STATE" | "APPROVAL" | "CREATE" | "CHANGE" | "DUE" | "RULE";
  by: string; at: number; text: string; unread: boolean;
}

export interface Hit { id: string; where: "title" | "body" | "comment"; text: string }

export interface Report {
  days: { at: number; created: number; closed: number; todo: number; doing: number; done: number }[];
  open: number; created: number; closed: number; overdue: number; reopened: number;
  leadHours: { median: number | null; p90: number | null };
  sla: { response: { met: number; missed: number }; resolve: { met: number; missed: number } };
  by: Record<string, { key: string; name: string; open: number; closed: number }[]>;
  hours: { user: string; hours: number }[];
  velocity: { plan: string; name: string; done: number; hours: number }[];
  errors: { code: string; tickets: number; same: number }[];
}

/** GET search の答え（rows: 当たったチケットの行。一覧にない、前に完了したものも）。 */
export interface Found { hits: Hit[]; rows: Row[] }

/** 新しい行の ID（newId）の頭。答えが届かず頼み直すときは、同じ ID で頼む（2 つにならないように）。 */
export const HEAD = { ticket: "TK-", project: "TP-", comment: "TC-", link: "TL-", work: "TT-", plan: "TN-", setting: "TS-", option: "TO-" } as const;
export const newId = (of: keyof typeof HEAD): string => newDashId(HEAD[of]);

/** 窓口への頼み（body なしは GET、ありは POST）。断られたら MIKAGE の理由の Error。書いた表（wrote）を読むデータ・パネルは読み直す。伝えること（note）はそのまま出す。 */
export async function call<T>(path: string, body?: unknown): Promise<T> {
  const v = await inputAsk<T & { note?: string }>(`tickets/${path}`, body);
  if (body !== undefined && typeof v?.note === "string" && v.note) status(v.note, "warn");
  return v;
}

/** GET の道（空の値は付けない）。 */
export function ask(path: string, params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
  const text = q.toString();
  return text ? `${path}?${text}` : path;
}
