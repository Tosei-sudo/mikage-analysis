// 表示の部品「通知の流れ」（A15）の決まり（DOM なし。単体テストが読む）。通報・建物の状態の変化・撮像依頼の承認・
// 撮像の予定・新着画像・ダッシュボードのコメントを、設定ファイルの表から決めた日数ぶん読み（query だけ）、新しい順に 1 本の流れにする。
// ダッシュボードの公開の申請・差し戻しは、MIKAGE の答えるダッシュボードの一覧から（確認用のことは、編集できる人にだけ来る）。
// 最後に見た時刻より新しいものに印（その時刻だけを表示の好みとしてブラウザに残す。中身は残さない）。
import { utcText } from "../core/util.js";
import { timeText } from "../core/zone";
import type { Draft } from "./review";

export type NoticeKind = "alert" | "building" | "approval" | "shot" | "image" | "comment" | "publish";

/** 流れに入れるもの: 種類・画面の言葉・設定ファイルの表の種類（"" は表ではなく、ダッシュボードの一覧から）。 */
export const NOTICE_SOURCES: [NoticeKind, string, string][] = [
  ["alert", "通報", "TBL_ALERT_LOG"],
  ["building", "建物の状態", "TBL_BUILDING_CHANGE"],
  ["approval", "依頼の承認", "TBL_REQUEST_APPROVAL"],
  ["shot", "撮像の予定", "TBL_REQUEST_SHOT"],
  ["image", "新着画像", "TBL_IMAGE_CATALOG"],
  ["comment", "コメント", "TBL_DASHBOARD_COMMENT"],
  ["publish", "公開の申請", ""],
];
export const NOTICE_LABEL = Object.fromEntries(NOTICE_SOURCES.map(([k, l]) => [k, l])) as Record<NoticeKind, string>;
export const noticeKindOf = (tableKind: string): NoticeKind | null => NOTICE_SOURCES.find(([, , t]) => t !== "" && t === tableKind)?.[0] ?? null;

/** 見え方（view.opts）: 出す種類（はじめはすべて）・読む日数・読み直す間隔（秒）。 */
export interface NoticeOpts {
  kinds: NoticeKind[];
  days: number;
  every: number;
}
export const NOTICE_DAYS = [1, 3, 7];
export const NOTICE_EVERY = [30, 60, 300];
/** 表ごとに読む件数の上限と、流れに出す上限。 */
export const PER_TABLE = 100;
export const MOST = 200;

export function noticeOpts(o: Record<string, unknown>): NoticeOpts {
  const all = NOTICE_SOURCES.map(([k]) => k);
  const kinds = Array.isArray(o.kinds) ? all.filter((k) => (o.kinds as unknown[]).includes(k)) : all;
  return {
    kinds,
    days: NOTICE_DAYS.includes(Number(o.days)) ? Number(o.days) : 3,
    every: NOTICE_EVERY.includes(Number(o.every)) ? Number(o.every) : 60,
  };
}

const pick = (columns: string[], wanted: (string | undefined)[]): string => {
  for (const w of wanted) {
    if (!w) continue;
    const hit = columns.find((c) => c.toUpperCase() === w.toUpperCase());
    if (hit) return hit;
  }
  return "";
};

/** 流れの時刻の列（役割、なければ既定の名前。列を知らなければ役割か既定の名前のまま）。 */
export function timeColumn(kind: NoticeKind, roles: Record<string, string>, columns: string[] = []): string {
  const wanted = {
    alert: [roles.reportedAt, "REPORTED_AT"],
    building: [roles.createdAt, "CREATED_DATE", "CREATED_AT"],
    approval: [roles.at, "ACTED_AT"],
    shot: [roles.runDate, "RUN_DATE"],
    image: [roles.registered, roles.systemRegistered, "REGISTERED_AT", roles.acquired, "ACQUIRED_AT"],
    comment: [roles.at, "COMMENTED_AT"],
    publish: [],
  }[kind];
  return columns.length ? pick(columns, wanted) : wanted.find(Boolean) ?? "";
}

/** 読む条件（決めた日数のうち。設定ファイルの where も）。 */
export function noticeWhere(column: string, from: number, where: string | null = null): string {
  const w = `${column} >= TIMESTAMP '${utcText(from)}'`;
  return where ? `(${w}) AND (${where})` : w;
}

/** 流れの 1 つ。 */
export interface Notice {
  kind: NoticeKind;
  /** 表の名前（同じ種類の表がいくつもあるとき）。 */
  source: string;
  at: number;
  title: string;
  sub: string;
  /** 見分ける値（表・行）。 */
  key: string;
  /** 重ねたときの中身（列名: 値）。 */
  detail: string;
  /** コメントの付いたダッシュボードの ID。 */
  dash?: string;
  /** 公開の申請・差し戻しの、確認用の ID。 */
  draft?: string;
}

const s = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());
const ms = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && /^\d{11,14}$/.test(v) ? Number(v) : null);
/** 属性の値（名前の大文字・小文字は区別しない）。 */
function get(a: Record<string, unknown>, ...names: (string | undefined)[]): unknown {
  for (const n of names) {
    if (!n) continue;
    if (n in a) return a[n];
    const low = n.toLowerCase();
    const k = Object.keys(a).find((x) => x.toLowerCase() === low);
    if (k) return a[k];
  }
  return undefined;
}
const firstLine = (t: string, most = 80): string => {
  const line = t.split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? "";
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};
const join = (...parts: string[]) => parts.filter(Boolean).join("・");

/** 表の 1 行 → 流れの 1 つ（時刻がなければ null）。 */
export function noticeOf(kind: NoticeKind, a: Record<string, unknown>, roles: Record<string, string>, time: string, source: string): Notice | null {
  const at = ms(get(a, time));
  if (at === null) return null;
  const r = (role: string, ...names: string[]) => s(get(a, roles[role], ...names));
  let title = "";
  let sub = "";
  if (kind === "alert") {
    title = join(r("report", "REPORT_NAME"), firstLine(r("text", "TEXT"))) || "通報";
    sub = join(r("reportedBy", "REPORTED_BY") ? `通報者 ${r("reportedBy", "REPORTED_BY")}` : "", Number(get(a, roles.manual, "MANUAL")) === 1 ? "手動" : "");
  } else if (kind === "building") {
    const field = r("field", "FIELD_NAME");
    title = `建物 ${r("building", "BUILDING_ID")}${field ? ` の${field}` : ""}: ${r("old", "OLD_VALUE") || "（空）"} → ${r("new", "NEW_VALUE") || "（空）"}`;
    sub = join(r("source", "CHANGE_SOURCE"), r("image", "IMAGE_ID") ? `画像 ${r("image", "IMAGE_ID")}` : "", s(get(a, roles.createdBy, "CREATED_USER")));
  } else if (kind === "approval") {
    title = `${r("name", "REQ_NAME") || r("requestId", "REQ_ID") || "撮像依頼"}: ${r("action", "ACTION") || "操作"}`;
    const group = r("group", "REQUEST_GROUP");
    sub = join(`${r("actor", "ACTOR")}${group ? `（${group}）` : ""}`, firstLine(r("note", "NOTE"), 60));
  } else if (kind === "shot") {
    const pass = ms(get(a, roles.passTime, "PASS_TIME"));
    title = `撮像予定 ${r("satellite", "SATELLITE")}${pass !== null ? ` ${timeText(pass)}` : r("day", "TARGET_DAY") ? ` ${r("day", "TARGET_DAY")}` : ""}`;
    sub = join(r("names", "REQ_NAMES") || r("requestId", "REQ_ID"), r("team", "REQUEST_GROUP"), r("mode", "SENSOR_MODE"));
  } else if (kind === "comment") {
    title = `${r("author", "AUTHOR_USER")}: ${firstLine(r("body", "BODY"))}`;
    sub = join(r("panelTitle", "PANEL_TITLE") || "画面全体", r("parent", "PARENT_ID") ? "返信" : "", get(a, roles.doneAt, "RESOLVED_AT") ? "対応済み" : "");
  } else {
    const acquired = ms(get(a, roles.acquired, "ACQUIRED_AT"));
    title = `新着画像 ${r("id", "IMAGE_ID")}`;
    sub = join(r("sensor", "SENSOR"), acquired !== null ? `撮像 ${timeText(acquired)}` : "");
  }
  const id = s(get(a, roles.id, "OBJECTID", "OBJECTID_1", "FID")) || `${at}`;
  const detail = Object.entries(a).filter(([, v]) => v !== null && v !== undefined && v !== "").slice(0, 12).map(([k, v]) => `${k}: ${s(v)}`).join("\n");
  // コメントの書いたときの表示（JSON）などは出さない
  if (kind === "comment") return { kind, source, at, title, sub, key: `${source}\n${id}`, detail: r("body", "BODY"), dash: r("dashboard", "DASHBOARD_ID") };
  return { kind, source, at, title, sub, key: `${source}\n${id}`, detail };
}

/** 表ごとの流れを 1 本に（新しい順。同じものは 1 つ。多ければ新しい most 件）。 */
export function mergeNotices(lists: Notice[][], most = MOST): Notice[] {
  const seen = new Set<string>();
  const out: Notice[] = [];
  for (const n of lists.flat().sort((a, b) => b.at - a.at || a.key.localeCompare(b.key))) {
    if (seen.has(n.key)) continue;
    seen.add(n.key);
    out.push(n);
    if (out.length >= most) break;
  }
  return out;
}

/** 一覧のダッシュボードの、公開の申請・差し戻し（from より新しいもの）。 */
export function publishNotices(items: { title: string; draft?: Draft }[], from: number): Notice[] {
  return items.flatMap(({ title, draft: d }): Notice[] => {
    if (!d?.asked) return [];
    const { state, by, at: askedAt, note, returnedBy, returnedAt } = d.asked;
    const at = state === "asked" ? askedAt : returnedAt;
    if (at === null || at < from) return [];
    return [{ kind: "publish", source: "公開の申請", at, title: state === "asked" ? `${by} が公開を申請` : `${returnedBy} が差し戻し`, sub: join(`「${title}」`, firstLine(note)), key: `${d.id}\n${at}`, detail: note, draft: d.id }];
  });
}

/** コメントは一覧にあるダッシュボード（自分の・共有のもの）のものだけ。どのダッシュボードかを添える。 */
export function inListed(list: Notice[], items: { id: string; title: string }[]): Notice[] {
  const titles = new Map(items.map((x) => [x.id, x.title]));
  return list.flatMap((n) => (n.dash === undefined ? [n] : titles.has(n.dash) ? [{ ...n, sub: join(`「${titles.get(n.dash)}」`, n.sub) }] : []));
}

/** 最後に見た時刻より新しいもの（見た時刻がなければ、印を付けない）。 */
export const isNew = (n: Notice, seen: number | null): boolean => seen !== null && n.at > seen;

/** 最後に見た時刻をブラウザに残す名前（ダッシュボードとパネルごと。表示の好み）。 */
export const seenKey = (dash: string, panel: string): string => `mikage-analysis:notices-seen:${dash || "new"}:${panel}`;

/** 日の見出し（今日・昨日・YYYY-MM-DD）。dayOf は時刻の表示の日付。 */
export function dayLabel(day: string, today: string, yesterday: string): string {
  return day === today ? "今日" : day === yesterday ? "昨日" : day;
}
