// チケットの画面の決まり（DOM・窓口なし）: 言葉・日付・絞り込み・並べ替え・かんばんの列と順・残り時間。
import { clockText, dayText, msAt, partsOf } from "../core/zone";
import type { Color, Home, Impact, Option, Priority, Project, Row, Setting, StateClass } from "./api";

// ---- 言葉 -------------------------------------------------------------------------------------------------

export const CLASS_WORD: Record<StateClass, string> = { TODO: "未着手", DOING: "進行中", DONE: "完了" };
export const CLASSES: StateClass[] = ["TODO", "DOING", "DONE"];
export const PRIORITIES: Priority[] = ["URGENT", "HIGH", "MIDDLE", "LOW"];
export const PRIORITY_WORD: Record<Priority, string> = { URGENT: "緊急", HIGH: "高", MIDDLE: "中", LOW: "低" };
export const IMPACTS: Exclude<Impact, "">[] = ["STOP", "HARD", "MINOR"];
export const IMPACT_WORD: Record<Exclude<Impact, "">, string> = { STOP: "仕事が止まる", HARD: "不便", MINOR: "気になる程度" };
export const APPROVAL_WORD: Record<Row["approval"], string> = { "": "", NEEDED: "承認が必要", WAITING: "承認待ち", APPROVED: "承認済み", RETURNED: "差し戻し" };
export const COLORS: [Color, string][] = [["gray", "灰"], ["blue", "青"], ["orange", "橙"], ["purple", "紫"], ["green", "緑"], ["red", "赤"], ["teal", "青緑"], ["pink", "桃"]];

// ---- 日付 -------------------------------------------------------------------------------------------------

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

/** その日の 0:00:00（開始に使う）。 */
export function dayStart(ms: number): number {
  const p = partsOf(ms);
  return msAt(p.year, p.month, p.day);
}
/** その日の 23:59:59（期限・終わりに使う）。 */
export const dayEnd = (ms: number): number => dayStart(ms) + DAY - 1000;
/** 日付の欄の文字（YYYY-MM-DD）→ ミリ秒。空・途中は null。 */
export function dayValue(text: string, end: boolean): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (!m) return null;
  const at = msAt(Number(m[1]), Number(m[2]), Number(m[3]));
  return end ? at + DAY - 1000 : at;
}
/** ミリ秒 → 日付の欄の文字（なければ空）。 */
export const dayField = (ms: number | null): string => (ms === null ? "" : dayText(ms));

/** 短い日付（今年なら「1/6」、ほかの年は「2025/1/6」）。 */
export function shortDay(ms: number, now: number): string {
  const p = partsOf(ms);
  return `${p.year === partsOf(now).year || Math.abs(ms - now) < 120 * DAY ? "" : `${p.year}/`}${p.month}/${p.day}`;
}
/** 過ぎた日（「12/20（8 日前）」）。 */
export const pastDay = (ms: number, now: number): string => `${shortDay(ms, now)}（${Math.round((dayStart(now) - dayStart(ms)) / DAY)} 日前）`;
/** 短い日時（今日なら時刻だけ）。 */
export const shortTime = (ms: number, now: number): string => (dayStart(ms) === dayStart(now) ? clockText(ms) : `${shortDay(ms, now)} ${clockText(ms)}`);

/** 長さ（「1 時間 20 分」「3 日」）。 */
export function spanWord(ms: number): string {
  const min = Math.max(0, Math.floor(Math.abs(ms) / 60_000));
  if (min < 60) return `${min} 分`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 && h < 10 ? `${h} 時間 ${min % 60} 分` : `${h} 時間`;
  return `${Math.floor(h / 24)} 日`;
}

/** 英数字で終わる名前の後ろに、空白を 1 つ（「root が」「A の」）。 */
export const spaced = (name: string): string => (/[\w)]$/.test(name) ? `${name} ` : name);

/** 今週の始め（月曜の 0:00）。 */
export function weekStart(now: number): number {
  const day = dayStart(now);
  const p = partsOf(day);
  const w = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
  return day - ((w + 6) % 7) * DAY;
}

// ---- 目標・期限の見せ方 -------------------------------------------------------------------------------------

export type Tone = "" | "bad" | "warn" | "good" | "muted";
export interface Target { text: string; tone: Tone; at: number | null; title: string }

const left = (at: number, now: number): string => (at - now < DAY ? `残り ${spanWord(at - now)}` : shortTime(at, now));

/** 期限か解決の目標の、早いほう。 */
export function targetAt(r: Row): number | null {
  const list = [r.due, r.resolveDue].filter((x): x is number => x !== null);
  return list.length ? Math.min(...list) : null;
}
export const isOver = (r: Row, now: number): boolean => r.stateClass !== "DONE" && ((r.due !== null && r.due < now) || (r.pausedAt === null && r.resolveDue !== null && r.resolveDue < now));

/** 一覧の「期限・目標」の欄。 */
export function targetOf(r: Row, now: number): Target {
  const at = targetAt(r);
  const isDue = at !== null && at === r.due;
  const what = isDue ? "期限" : "解決の目標";
  if (r.stateClass === "DONE") {
    if (r.closedAt === null) return { text: "完了", tone: "muted", at: null, title: "" };
    const late = at !== null && r.closedAt > at;
    return { text: `${shortDay(r.closedAt, now)} 完了${late ? "（超過）" : ""}`, tone: late ? "warn" : "muted", at: r.closedAt, title: at === null ? "" : `${what}: ${shortTime(at, now)}` };
  }
  if (r.due !== null && r.due < now) return { text: `${Math.round((dayStart(now) - dayStart(r.due)) / DAY)} 日超過`, tone: "bad", at: r.due, title: `期限: ${shortDay(r.due, now)}` };
  if (r.pausedAt !== null && r.due === null) return { text: "停止中", tone: "muted", at: null, title: "目標の時間を止めている状態" };
  if (r.respondedAt === null && r.responseDue !== null && r.pausedAt === null) {
    const d = r.responseDue;
    return d < now ? { text: `初動 ${spanWord(now - d)}超過`, tone: "bad", at: d, title: `初動の目標: ${shortTime(d, now)}` }
      : { text: `初動 ${left(d, now)}`, tone: d - now < 4 * HOUR ? "warn" : "", at: d, title: `初動の目標: ${shortTime(d, now)}` };
  }
  if (at === null) return { text: "なし", tone: "muted", at: null, title: "期限なし" };
  if (at < now && !isDue && r.pausedAt === null) return { text: `${spanWord(now - at)}超過`, tone: "bad", at, title: `${what}: ${shortTime(at, now)}` };
  if (isDue) {
    const today = dayStart(at) === dayStart(now);
    return { text: today ? "今日まで" : shortDay(at, now), tone: today ? "warn" : "", at, title: `期限: ${shortDay(at, now)}` };
  }
  return { text: left(at, now), tone: at - now < 4 * HOUR ? "bad" : at - now < DAY ? "warn" : "", at, title: `${what}: ${shortTime(at, now)}` };
}

// ---- 権限・進める先 ------------------------------------------------------------------------------------------

/** 同じ人か（窓口と同じで、ユーザー名の大文字・小文字を区別しない）。 */
export const sameUser = (a: string, b: string): boolean => Boolean(a) && (a === b || a.toUpperCase() === b.toUpperCase());

/** 状態・担当・期限などを変えられるか（窓口と同じ決まり。最後に決めるのは MIKAGE）。 */
export function canWork(r: Row, p: Project | undefined, user: string): boolean {
  return Boolean(p && !p.archived && (p.can.work || p.can.manage || sameUser(r.assignee, user)));
}

/** 今の状態から進める状態（「進める順番」の設定。行のない状態からはどこへでも）。今の状態は入れない。 */
export function movesOf(state: string, states: Option[], flow: Setting | undefined): string[] {
  const ids = states.filter((s) => s.active && s.id !== state).map((s) => s.id);
  const moves = flow?.active === false ? undefined : (flow?.body as { moves?: Record<string, string[]> } | undefined)?.moves?.[state];
  return moves ? ids.filter((id) => moves.includes(id)) : ids;
}

// ---- 絞り込み ----------------------------------------------------------------------------------------------

/** 絞り込みの項目 → 選んだ値（項目の中はどれか、項目どうしは全部）。@ で始まる値は決まった意味（下の表）。 */
export type Filter = Record<string, string[]>;

/** 決まった値（項目 → [値, 言葉]）。ほかの値は ID・ユーザー名・文字。 */
export const SPECIAL: Record<string, [string, string][]> = {
  state: [["@open", "未完了"], ["@TODO", "未着手"], ["@DOING", "進行中"], ["@DONE", "完了"]],
  assignee: [["@me", "自分"], ["@none", "担当なし"]],
  reporter: [["@me", "自分"]],
  part: [["@none", "部品なし"]],
  label: [["@none", "ラベルなし"]],
  sprint: [["@none", "スプリントなし"]],
  release: [["@none", "リリースなし"]],
  due: [["@over", "超過"], ["@today", "今日まで"], ["@week", "今週まで"], ["@none", "期限なし"]],
  closed: [["@today", "今日"], ["@week", "今週"], ["@month", "直近 30 日"]],
  updated: [["@today", "今日"], ["@week", "今週"], ["@stale", "14 日以上動きなし"]],
  flag: [["@unread", "未読あり"], ["@watching", "ウォッチ中"], ["@blocked", "先のチケット待ち"], ["@approval", "承認待ち"], ["@parent", "サブチケット以外"]],
};
export const FIELD_WORD: Record<string, string> = {
  state: "状態", kind: "種類", assignee: "担当", priority: "優先度", part: "部品", label: "ラベル", reporter: "報告者", impact: "影響",
  due: "期限", closed: "完了した日", updated: "更新", sprint: "スプリント", release: "リリース", flag: "印",
};
export const OPEN_ONLY: Filter = { state: ["@open"] };

/** 空の項目を除いて、比べられる形に（保存した検索・左の欄の「今の選択」）。 */
export function cleanFilter(f: unknown): Filter {
  const out: Filter = {};
  if (f && typeof f === "object") {
    for (const k of Object.keys(FIELD_WORD)) {
      const v = (f as Record<string, unknown>)[k];
      const list = Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x !== ""))].sort() : [];
      if (list.length) out[k] = list;
    }
  }
  return out;
}
export const sameFilter = (a: Filter, b: Filter): boolean => JSON.stringify(cleanFilter(a)) === JSON.stringify(cleanFilter(b));

export interface Eye { user: string; now: number }

function hasValue(r: Row, field: string, v: string, eye: Eye): boolean {
  switch (field) {
    case "state": return v === "@open" ? r.stateClass !== "DONE" : v[0] === "@" ? r.stateClass === v.slice(1) : r.state === v;
    case "kind": return r.kind === v;
    case "priority": return r.priority === v;
    case "impact": return r.impact === v;
    case "assignee": return v === "@none" ? !r.assignee : sameUser(r.assignee, v === "@me" ? eye.user : v);
    case "reporter": return sameUser(r.reporter, v === "@me" ? eye.user : v);
    case "part": return v === "@none" ? !r.part : r.part === v;
    case "label": return v === "@none" ? !r.labels.length : r.labels.includes(v);
    case "sprint": return v === "@none" ? !r.sprint : r.sprint === v;
    case "release": return v === "@none" ? !r.release : r.release === v;
    case "due": {
      const at = targetAt(r);
      if (v === "@none") return at === null;
      if (v === "@over") return isOver(r, eye.now);
      return at !== null && at <= (v === "@today" ? dayEnd(eye.now) : weekStart(eye.now) + 7 * DAY);
    }
    case "closed": return r.closedAt !== null && r.stateClass === "DONE" && r.closedAt >= (v === "@today" ? dayStart(eye.now) : v === "@week" ? weekStart(eye.now) : eye.now - 30 * DAY);
    case "updated": return v === "@stale" ? r.activityAt < eye.now - 14 * DAY : r.activityAt >= (v === "@today" ? dayStart(eye.now) : weekStart(eye.now));
    case "flag": return v === "@unread" ? r.unread : v === "@watching" ? r.watching : v === "@blocked" ? r.blocked && r.stateClass !== "DONE" : v === "@approval" ? r.approval === "WAITING" : v === "@parent" ? !r.parent : false;
    default: return true;
  }
}
export function passes(r: Row, f: Filter, eye: Eye): boolean {
  for (const [field, values] of Object.entries(f)) if (values.length && !values.some((v) => hasValue(r, field, v, eye))) return false;
  return true;
}

/** 比べる形（全角半角・大文字小文字・カタカナとひらがな・空白を見ない）。 */
export const foldText = (s: string): string => s.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
/** 語（空白で区切る。すべて含むもの）。 */
export const wordsOf = (q: string): string[] => foldText(q).split(/\s+/).filter(Boolean);
/** ページの中で当たるか（番号・題名・エラーコード・ラベル。内容とコメントは窓口の search）。「128」は番号にも当てる。 */
export function matches(r: Row, words: string[]): boolean {
  if (!words.length) return true;
  const text = foldText([r.no, r.title, r.errorCode, ...r.labels].join(" "));
  return words.every((w) => text.includes(w));
}
/** 番号を入れたとき（TKT-000128・tkt128・#128）の番号。 */
export function numberOf(q: string): string {
  const m = /^\s*(?:tkt[-‐ー ]?|#)0*(\d{1,9})\s*$/i.exec(q.normalize("NFKC"));
  return m ? `TKT-${m[1].padStart(6, "0")}` : "";
}

// ---- 並べ替え ----------------------------------------------------------------------------------------------

export type SortKey = "no" | "title" | "priority" | "state" | "assignee" | "due" | "updated" | "reported" | "rank" | "project";
export interface Sort { key: SortKey; desc: boolean }
export const SORT_WORD: Record<SortKey, string> = {
  no: "番号", title: "題名", priority: "優先度", state: "状態", assignee: "担当", due: "期限・目標", updated: "更新", reported: "報告", rank: "かんばんの順", project: "プロジェクト",
};
export const DEFAULT_SORT: Sort = { key: "priority", desc: false };

export interface Names { state: (id: string) => Option | undefined; person: (user: string) => string; project: (id: string) => string }

const words = new Intl.Collator("ja", { numeric: true });
const last = Number.MAX_SAFE_INTEGER;
export function sortRows(rows: Row[], sort: Sort, n: Names): Row[] {
  const pri = (r: Row) => PRIORITIES.indexOf(r.priority);
  const due = (r: Row) => targetAt(r) ?? last;
  const by: Record<SortKey, (a: Row, b: Row) => number> = {
    no: (a, b) => words.compare(a.no, b.no),
    title: (a, b) => words.compare(a.title, b.title),
    priority: (a, b) => pri(a) - pri(b) || due(a) - due(b),
    state: (a, b) => CLASSES.indexOf(a.stateClass) - CLASSES.indexOf(b.stateClass) || (n.state(a.state)?.order ?? last) - (n.state(b.state)?.order ?? last),
    assignee: (a, b) => (a.assignee ? 0 : 1) - (b.assignee ? 0 : 1) || words.compare(n.person(a.assignee), n.person(b.assignee)),
    due: (a, b) => due(a) - due(b),
    updated: (a, b) => b.activityAt - a.activityAt,
    reported: (a, b) => b.reportedAt - a.reportedAt,
    rank: (a, b) => a.rank - b.rank,
    project: (a, b) => words.compare(n.project(a.project), n.project(b.project)),
  };
  const f = by[sort.key];
  const sign = sort.desc ? -1 : 1;
  // 期限・担当のないものは、どちら向きでも後ろ
  const empty = (r: Row) => (sort.key === "due" && targetAt(r) === null) || (sort.key === "assignee" && !r.assignee);
  return [...rows].sort((a, b) => Number(empty(a)) - Number(empty(b)) || sign * f(a, b) || b.activityAt - a.activityAt || words.compare(a.no, b.no));
}

// ---- かんばん ----------------------------------------------------------------------------------------------

export interface Lane { key: string; name: string; color: Color; stateClass: StateClass; limit: number | null; states: string[] }

/** 列: 選んだプロジェクトの状態の並び。すべてのプロジェクトなら、区分ごと。 */
export function lanesOf(states: Option[], single: boolean): Lane[] {
  if (single) return states.filter((s) => s.active).sort((a, b) => a.order - b.order).map((s) => ({ key: s.id, name: s.name, color: s.color, stateClass: s.stateClass ?? "TODO", limit: s.limit ?? null, states: [s.id] }));
  const color: Record<StateClass, Color> = { TODO: "gray", DOING: "orange", DONE: "green" };
  return CLASSES.map((c) => ({ key: `@${c}`, name: CLASS_WORD[c], color: color[c], stateClass: c, limit: null, states: states.filter((s) => s.stateClass === c).map((s) => s.id) }));
}
/** 区分の列に置いたとき、そのチケットのプロジェクトで入る状態（いちばん前の、使っている状態）。 */
export const stateIn = (states: Option[], project: string, c: StateClass): string => states.filter((s) => s.project === project && s.active && s.stateClass === c).sort((a, b) => a.order - b.order)[0]?.id ?? "";

/** 列の中の順（rank の小さい順。同じなら優先度・新しい順）。完了の列は新しく終わった順。 */
export function laneOrder(rows: Row[], c: StateClass): Row[] {
  return [...rows].sort((a, b) => (c === "DONE" ? (b.closedAt ?? 0) - (a.closedAt ?? 0) : 0) || a.rank - b.rank || PRIORITIES.indexOf(a.priority) - PRIORITIES.indexOf(b.priority) || a.reportedAt - b.reportedAt);
}
/** before の前（"" なら最後）に入れるときの rank: 前後の平均、端なら 1 つ外。 */
export function rankAt(list: Row[], before: string, self: string): number {
  const rest = list.filter((r) => r.id !== self);
  const i = before ? rest.findIndex((r) => r.id === before) : -1;
  const at = i < 0 ? rest.length : i;
  const [a, b] = [rest[at - 1]?.rank, rest[at]?.rank];
  if (a === undefined && b === undefined) return 0;
  if (a === undefined) return b! - 1;
  return b === undefined ? a + 1 : (a + b) / 2;
}

export type Split = "" | "assignee" | "priority" | "kind" | "part" | "parent";
export const SPLIT_WORD: [Split, string][] = [["", "なし"], ["assignee", "担当"], ["priority", "優先度"], ["kind", "種類"], ["part", "部品"], ["parent", "親チケット"]];

// ---- ほか ---------------------------------------------------------------------------------------------------

/** 新しい答えを一覧に入れる（番号の古い答えは、あとから届いても捨てる）。 */
export function mergeRows(now: ReadonlyMap<string, Row>, rows: Iterable<Row>, gone: Iterable<string> = []): Map<string, Row> {
  const out = new Map(now);
  for (const r of rows) {
    const old = out.get(r.id);
    if (!old || r.revision >= old.revision) out.set(r.id, r);
  }
  for (const id of gone) out.delete(id);
  return out;
}

/** プロジェクトの選択肢（並びの順。使っていないものは all のときだけ）。 */
export const optionsOf = (home: Home | null, project: string, type: Option["type"], all = false): Option[] =>
  (home?.options ?? []).filter((o) => o.type === type && (!project || o.project === project) && (all || o.active)).sort((a, b) => a.order - b.order);

/** 本文の @人 を分ける（MIKAGE と同じ決まり: ユーザー名か名前の、当たるうちのいちばん長いもの。「@鈴木さん」も当たる）。names は [文字, ユーザー名]。 */
export function mentionParts(body: string, names: [string, string][]): { text: string; user: string }[] {
  const list = names.filter(([n]) => n).map(([n, user]) => [n.toLowerCase(), user] as const).sort((a, b) => b[0].length - a[0].length);
  const out: { text: string; user: string }[] = [];
  let at = 0;
  for (const m of body.matchAll(/[@＠]/g)) {
    if (m.index < at) continue;
    const rest = body.slice(m.index + 1, m.index + 101).toLowerCase();
    const hit = list.find(([n]) => rest.startsWith(n));
    if (!hit) continue;
    const end = m.index + 1 + hit[0].length;
    if (m.index > at) out.push({ text: body.slice(at, m.index), user: "" });
    out.push({ text: body.slice(m.index, end), user: hit[1] });
    at = end;
  }
  if (at < body.length) out.push({ text: body.slice(at), user: "" });
  return out;
}

/** ファイルの大きさ。 */
export const sizeWord = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
