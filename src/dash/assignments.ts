// 表示の部品「分担の状況」（A10）の決まり（DOM なし。単体テストが読む）。分担の表（TBL_ASSIGNMENT、MIKAGE の
// core/obs/assignments.py: 画像ごとに担当した人の行、状態は 作業中・保留・完了）を、人ごと（担当の画像・状態・記録の数）と
// 画像ごと（だれが）にまとめる。保留が長いものが先。記録の数は観測記録のデータがあれば、担当にしたあとに作った記録
// （MIKAGE の progress_of と同じ数え方。消した記録は除く）。
import { msOfText } from "../core/zone";
import { quoteName } from "../sql/text";

export const WORKING = "作業中";
export const HOLD = "保留";
export const DONE = "完了";

/** 見え方（view.opts）: 保留が長いとみなす時間・完了を数える日数・はじめに出す見方。 */
export interface WorkOpts {
  hold: number;
  doneDays: number;
  by: "people" | "images";
}
export const HOLD_HOURS = [8, 24, 48, 72, 168];
export const DONE_DAYS = [1, 7, 30];

export function workOpts(o: Record<string, unknown>): WorkOpts {
  const hold = HOLD_HOURS.includes(Number(o.hold)) ? Number(o.hold) : 48;
  const doneDays = DONE_DAYS.includes(Number(o.doneDays)) ? Number(o.doneDays) : 7;
  return { hold, doneDays, by: o.by === "images" ? "images" : "people" };
}

/** 分担の表の列（答えの列の名前）。役割（設定ファイルの fields）・既定の名前の順に。 */
export interface WorkCols {
  image: string;
  name: string;
  who: string;
  status: string;
  taken: string;
  done: string;
  /** 最後に変えた日時（editTracking。保留にした時刻の目安）。 */
  updated: string;
}

const find = (columns: string[], wanted: (string | undefined)[]): string => {
  for (const w of wanted) {
    if (!w) continue;
    const hit = columns.find((c) => c.toUpperCase() === w.toUpperCase());
    if (hit) return hit;
  }
  return "";
};

export function workCols(columns: string[], roles: Record<string, string> = {}): WorkCols {
  return {
    image: find(columns, [roles.imageId, "IMAGE_ID"]),
    name: find(columns, [roles.imageName, "IMAGE_NAME"]),
    who: find(columns, [roles.assignee, "ASSIGNEE"]),
    status: find(columns, [roles.status, "STATUS"]),
    taken: find(columns, [roles.takenAt, "TAKEN_AT"]),
    done: find(columns, [roles.doneAt, "DONE_AT"]),
    updated: find(columns, [roles.updatedAt, "UPDATED_DATE", "EDITED_DATE", "LAST_EDITED_DATE"]),
  };
}

/** 分担の 1 行。 */
export interface WorkRow {
  image: string;
  label: string;
  who: string;
  status: string;
  taken: number | null;
  done: number | null;
  /** その状態になった時刻の目安（保留・作業中は最後に変えた日時か担当にした日時、完了は完了日時）。 */
  since: number | null;
}

const ms = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v > 1e11 ? v : null;
  if (typeof v === "string" && v.trim()) return msOfText(v.trim());
  return null;
};
const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v).trim());

export function workRows(columns: string[], rows: unknown[][], c: WorkCols): WorkRow[] {
  const at = (name: string) => columns.indexOf(name);
  const [i, n, w, s, t, d, u] = [c.image, c.name, c.who, c.status, c.taken, c.done, c.updated].map(at);
  if (i < 0 || w < 0) return [];
  return rows.map((r) => {
    const status = (s >= 0 ? str(r[s]) : "") || WORKING;
    const taken = t >= 0 ? ms(r[t]) : null;
    const done = d >= 0 ? ms(r[d]) : null;
    const updated = u >= 0 ? ms(r[u]) : null;
    const since = status === DONE ? done ?? updated : status === HOLD ? updated ?? taken : taken ?? updated;
    return { image: str(r[i]), label: (n >= 0 ? str(r[n]) : "") || str(r[i]), who: str(r[w]), status, taken, done, since };
  }).filter((x) => x.image);
}

/** 記録の数（画像・担当者ごと）: all は担当にしたあとの画像の記録すべて、mine はそのうち本人の。 */
export interface RecordCount {
  all: number;
  mine: number;
}
export const countKey = (image: string, who: string): string => `${image}\n${who.trim().toLowerCase()}`;

/** 観測記録のデータの列（記録の数を数えるのに使う）。 */
export interface ObsCols {
  image: string;
  by: string;
  created: string;
  deleted: string;
}

export function obsCols(columns: string[], roles: Record<string, string> = {}): ObsCols {
  return {
    image: find(columns, [roles.imageId, "IMAGE_ID"]),
    by: find(columns, [roles.recordedBy, "OBSERVER", roles.createdBy, "CREATED_USER"]),
    created: find(columns, [roles.created, "CREATED_AT", roles.createdAt, "CREATED_DATE"]),
    deleted: find(columns, [roles.deleted, "DELETED_AT"]),
  };
}

/**
 * 記録の数の問い（分担のデータ `work` と観測記録のデータ `obs` を、画像で突き合わせる。担当にした時刻より前の記録・
 * 消した記録は数えない）。列が足りなければ ""。答えの列は image・who・n_all・n_mine。
 */
export function countSql(work: string, wc: WorkCols, obs: string, oc: ObsCols): string {
  if (!wc.image || !wc.who || !oc.image) return "";
  const a = (x: string) => `a.${quoteName(x)}`;
  const o = (x: string) => `o.${quoteName(x)}`;
  const on = [`${o(oc.image)} = ${a(wc.image)}`];
  if (wc.taken && oc.created) on.push(`(${a(wc.taken)} IS NULL OR ${o(oc.created)} >= ${a(wc.taken)})`);
  if (oc.deleted) on.push(`${o(oc.deleted)} IS NULL`);
  const mine = oc.by ? `SUM(CASE WHEN lower(trim(${o(oc.by)})) = lower(trim(${a(wc.who)})) THEN 1 ELSE 0 END)` : "0";
  return `SELECT ${a(wc.image)} AS image, ${a(wc.who)} AS who, COUNT(${o(oc.image)}) AS n_all, ${mine} AS n_mine `
    + `FROM ${quoteName(work)} a JOIN ${quoteName(obs)} o ON ${on.join(" AND ")} GROUP BY ${a(wc.image)}, ${a(wc.who)}`;
}

export function countsOf(columns: string[], rows: unknown[][]): Map<string, RecordCount> {
  const [i, w, n, m] = ["image", "who", "n_all", "n_mine"].map((x) => columns.indexOf(x));
  const out = new Map<string, RecordCount>();
  for (const r of rows) out.set(countKey(str(r[i]), str(r[w])), { all: Number(r[n]) || 0, mine: Number(r[m]) || 0 });
  return out;
}

/** 長く止まっている（保留が決めた時間より長い）。 */
export const longHold = (x: WorkRow, now: number, o: WorkOpts): boolean => x.status === HOLD && x.since !== null && now - x.since >= o.hold * 3_600_000;
/** 決めた日数の中で完了にした。 */
const recentDone = (x: WorkRow, now: number, o: WorkOpts): boolean => x.status === DONE && (x.since === null || now - x.since <= o.doneDays * 86_400_000);
const waited = (x: WorkRow, now: number) => (x.since === null ? 0 : now - x.since);

/** 作業中・保留を先に、その中は保留が長いもの・作業中が長いものが先。 */
export function byUrgency(now: number): (a: WorkRow, b: WorkRow) => number {
  const rank = (x: WorkRow) => (x.status === HOLD ? 0 : x.status === DONE ? 2 : 1);
  return (a, b) => rank(a) - rank(b) || waited(b, now) - waited(a, now) || a.label.localeCompare(b.label, "ja");
}

/** 上の数。 */
export interface WorkCounts {
  working: number;
  held: number;
  longHeld: number;
  done: number;
  people: number;
}

export function workCounts(rows: WorkRow[], now: number, o: WorkOpts): WorkCounts {
  const active = rows.filter((x) => x.status !== DONE);
  return {
    working: active.filter((x) => x.status !== HOLD).length,
    held: active.filter((x) => x.status === HOLD).length,
    longHeld: active.filter((x) => longHold(x, now, o)).length,
    done: rows.filter((x) => recentDone(x, now, o)).length,
    people: new Set(active.map((x) => x.who.toLowerCase())).size,
  };
}

/** 人ごと。 */
export interface WorkPerson {
  who: string;
  /** 表に書いてある名前（大文字・小文字の違いも。選ぶときの値。名前のない分担なら空）。 */
  names: string[];
  working: number;
  held: number;
  longHeld: number;
  done: number;
  /** 本人の記録（作業中・保留・決めた日数の中の完了の画像で、担当にしたあと）。数えられないときは null。 */
  records: number | null;
  /** 作業中・保留の画像（急ぐ順）。 */
  items: WorkRow[];
  /** 一番長い保留（ミリ秒。なければ 0）。 */
  oldestHold: number;
}

export function workPeople(rows: WorkRow[], now: number, o: WorkOpts, counts: Map<string, RecordCount> | null): WorkPerson[] {
  const by = new Map<string, WorkRow[]>();
  for (const x of rows) {
    const k = x.who.toLowerCase() || "";
    by.set(k, [...(by.get(k) ?? []), x]);
  }
  const out: WorkPerson[] = [];
  for (const list of by.values()) {
    const active = list.filter((x) => x.status !== DONE).sort(byUrgency(now));
    const done = list.filter((x) => recentDone(x, now, o));
    if (!active.length && !done.length) continue;
    const holds = active.filter((x) => x.status === HOLD);
    out.push({
      who: list[0].who || "（名前なし）",
      names: [...new Set(list.map((x) => x.who).filter(Boolean))],
      working: active.length - holds.length,
      held: holds.length,
      longHeld: holds.filter((x) => longHold(x, now, o)).length,
      done: done.length,
      records: counts ? [...active, ...done].reduce((n, x) => n + (counts.get(countKey(x.image, x.who))?.mine ?? 0), 0) : null,
      items: active,
      oldestHold: Math.max(0, ...holds.map((x) => waited(x, now))),
    });
  }
  // 長い保留のある人・保留が長い人・作業中が多い人が先
  return out.sort((a, b) => b.longHeld - a.longHeld || b.oldestHold - a.oldestHold || b.working - a.working || a.who.localeCompare(b.who, "ja"));
}

/** 画像ごと（作業中・保留の人がいる画像）。 */
export interface WorkImage {
  image: string;
  label: string;
  holders: WorkRow[];
  /** 担当にしたあとの記録（一番早く担当にした人から数えた数）。数えられないときは null。 */
  records: number | null;
}

export function workImages(rows: WorkRow[], now: number, counts: Map<string, RecordCount> | null): WorkImage[] {
  const by = new Map<string, WorkRow[]>();
  for (const x of rows) if (x.status !== DONE) by.set(x.image, [...(by.get(x.image) ?? []), x]);
  const sort = byUrgency(now);
  return [...by.entries()]
    .map(([image, list]) => {
      const holders = list.sort(sort);
      return { image, label: holders[0].label, holders, records: counts ? Math.max(0, ...holders.map((x) => counts.get(countKey(x.image, x.who))?.all ?? 0)) : null };
    })
    .sort((a, b) => sort(a.holders[0], b.holders[0]));
}

/** 「3 日」「5 時間」「20 分」。 */
export function ageText(ms: number): string {
  const m = Math.max(0, Math.floor(ms / 60_000));
  if (m < 60) return `${m} 分`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h} 時間`;
  return `${Math.floor(h / 24)} 日`;
}
