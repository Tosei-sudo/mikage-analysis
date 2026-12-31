// MIKAGE の観測記録の見方（動静表・個体・分類のカード・地図の観測記録の印で共通）。DOM なし（単体テストが読む）。
//
// 在・消失・不在・不可は MIKAGE と同じ決め方（MIKAGE の core/obs/flows.py `away_ids`）: 不可（不可の理由のある記録）は在とも
// いないとも言わない。モノ（対象物）ごとに、不可でない記録を撮像日時の順に並べ、「いない」記録の直前が「いる」なら消失
// （いなくなった出来事）、そうでなければ不在（まだ来ていない・消失のあといないまま）。保存する値（PRESENT 0）は同じで、
// 見るたびに決め直す。

import { dayText, msAt, partsOf, timeText } from "../core/zone";
import { leastOf, mostOf } from "../many";
import { timeOf } from "../map/time";
import { pathOf, titleOf } from "../obs/title";
import { type ObsMore, obsMoreOf } from "./obs-more";

export type ObsState = "在" | "消失" | "不在" | "不可";

/** 観測記録の列（データの列の名前。"" はなし）。 */
export interface ObsCols {
  /** 個体 ID（分類の既知の個体。あればモノより先に行をまとめる）。 */
  member: string;
  /** モノ ID（対象物。消失・不在はモノごとに決める）。 */
  object: string;
  name: string;
  /** 種別（分類の道「船舶 > 貨物船」）。 */
  kind: string;
  /** 撮像日時。 */
  time: string;
  /** 在不在（1 いる・0 いない）。 */
  present: string;
  /** 不可の理由（空でなければ不可）。 */
  unseen: string;
  activity: string;
  /** 削除日時（値があれば数えない）。 */
  deleted: string;
  /** 地名の列（文字）。 */
  place: string;
  /** 地名の OBJECTID（地名の表の名前に読み替える）。 */
  areaOid: string;
  image: string;
  satellite: string;
  length: string;
  width: string;
  heading: string;
  /** 形状（WKT の点）。 */
  shape: string;
  /** 記録 ID（可動部・切り出しを記録に結ぶ）。 */
  record: string;
}
export type ObsRole = keyof ObsCols;

/** 列の名前の見当（MIKAGE の観測記録の属性名・別名、ビュー VW_OBS_RECORD・「ミカゲと話す」の列の名前）。 */
export const OBS_NAMES: Record<ObsRole, string[]> = {
  member: ["MEMBER_ID", "個体ID"],
  object: ["OBJECT_ID", "モノID", "対象物ID"],
  name: ["OBJECT_NAME", "モノの名前", "対象物の名前", "対象物", "名前"],
  kind: ["KIND", "種別", "分類"],
  time: ["IMAGE_TIME", "撮像日時"],
  present: ["PRESENT", "在不在"],
  unseen: ["UNSEEN_REASON", "不可の理由"],
  activity: ["ACTIVITY", "活動"],
  deleted: ["DELETED_AT", "削除日時"],
  place: ["PLACE_NAME", "地名", "NAMED_AREA_NAME", "AREA_NAME"],
  areaOid: ["NAMED_AREA_OBJECTID", "地名のOBJECTID"],
  image: ["IMAGE_NAME", "画像名", "IMAGE_ID", "画像ID"],
  satellite: ["SATELLITE", "衛星名", "衛星"],
  length: ["LENGTH_M", "長さ"],
  width: ["WIDTH_M", "幅"],
  heading: ["HEADING", "向き"],
  shape: ["SHAPE", "形状"],
  record: ["OBS_ID", "記録ID"],
};
export const OBS_ROLES = Object.keys(OBS_NAMES) as ObsRole[];

/** データの列から観測記録の列の見当を付ける（大文字・小文字は区別しない）。 */
export function obsColumns(columns: string[], given: Partial<ObsCols> = {}): ObsCols {
  const upper = new Map(columns.map((c) => [c.toUpperCase(), c]));
  const out = {} as ObsCols;
  for (const role of OBS_ROLES) {
    const g = given[role];
    if (g !== undefined && (g === "" || columns.includes(g))) {
      out[role] = g;
      continue;
    }
    out[role] = OBS_NAMES[role].map((n) => upper.get(n.toUpperCase())).find(Boolean) ?? "";
  }
  return out;
}

/** 観測記録の列として読めるか（在不在の列がある）。 */
export const isObsData = (columns: string[]) => Boolean(obsColumns(columns).present);

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
/** 在不在の値 → いるか（1・true・「在」「あり」はいる。空は数えない）。 */
export function presentOf(v: unknown): boolean | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  const t = String(v).trim();
  if (/^(1|true|yes|在|あり|いる|○)$/i.test(t)) return true;
  if (/^(0|false|no|消失|不在|なし|いない|×)$/i.test(t)) return false;
  return null;
}

/** 1 件の観測記録（データの行 i）。 */
export interface ObsRow {
  i: number;
  /** 行をまとめる鍵（個体 ID、なければモノ ID、なければ名前）。 */
  who: string;
  /** 消失・不在を決める鍵（モノ ID、なければ who）。 */
  thing: string;
  /** 名前（この記録になければ、同じ対象物に最後に書いた名前。どれにもなければ who）。 */
  name: string;
  /** 分類名(名前)（地図の名札。名前がなければ分類名、それもなければ ID）。 */
  title: string;
  kind: string;
  t: number | null;
  state: ObsState;
  activity: string;
}

/**
 * データの行 → 観測記録（削除した記録・在不在の分からない記録は除く）。names: 個体 ID → 個体名（分類の既知の個体）。
 */
export function obsRows(columns: string[], rows: unknown[][], cols: ObsCols, names: Map<string, string> = new Map()): ObsRow[] {
  const at = (c: string) => (c ? columns.indexOf(c) : -1);
  const [mi, oi, ni, ki, ti, pi, ui, ai, di] = [cols.member, cols.object, cols.name, cols.kind, cols.time, cols.present, cols.unseen, cols.activity, cols.deleted].map(at);
  const out: ObsRow[] = [];
  rows.forEach((r, i) => {
    if (di >= 0 && text(r[di])) return;
    const unseen = ui >= 0 ? text(r[ui]) : "";
    const present = pi >= 0 ? presentOf(r[pi]) : null;
    if (!unseen && present === null) return;
    const member = mi >= 0 ? text(r[mi]) : "";
    const object = oi >= 0 ? text(r[oi]) : "";
    const named = ni >= 0 ? text(r[ni]) : "";
    const who = member || object || named;
    if (!who) return;
    const name = (member && names.get(member)) || named;
    const kind = ki >= 0 ? text(r[ki]) : "";
    out.push({
      i, who, thing: object || who, name, title: titleOf(kind, name) || who, kind,
      t: ti >= 0 ? timeOf(r[ti]) : null, state: unseen ? "不可" : present ? "在" : "不在", activity: present && !unseen && ai >= 0 ? text(r[ai]) : "",
    });
  });
  // 名前のない記録は、同じ対象物に最後に書いた名前（MIKAGE の流れと同じ）。どの記録にもなければ ID
  const named = new Map<string, string>();
  for (const o of [...out].sort(byTime)) if (o.name) named.set(o.who, o.name);
  for (const o of out) o.name ||= named.get(o.who) ?? o.who;
  // 消失: いない記録のうち、直前（不可を除く）が「いる」もの
  const byThing = new Map<string, ObsRow[]>();
  for (const o of out) if (o.state !== "不可") byThing.set(o.thing, [...(byThing.get(o.thing) ?? []), o]);
  for (const list of byThing.values()) {
    list.sort(byTime);
    let seen = false;
    for (const o of list) {
      if (o.state === "不在" && seen) o.state = "消失";
      seen = o.state === "在";
    }
  }
  return out;
}

/** 撮像日時の順（日時のない記録は後ろ、同じなら行の順）。 */
export const byTime = (a: ObsRow, b: ObsRow) => (a.t ?? Infinity) - (b.t ?? Infinity) || a.i - b.i;

/** 状態の言葉（在は活動、なければ「在」）。 */
export const stateWord = (o: Pick<ObsRow, "state" | "activity">) => (o.state === "在" ? o.activity || "在" : o.state);

/** パネルに残す観測記録の列と見せ方（列は見当と違うときだけ。"" はなし、書いていない役割は見当）。 */
export type ObsSpec = Partial<ObsCols> & ObsMore & {
  /** 動静表のますの幅。 */
  unit?: PresenceUnit;
  /** カードのまとめ方。 */
  by?: CardBy;
};

/** 読み込んだ値 → 観測記録の列と見せ方。 */
export function obsSpecOf(v: unknown): ObsSpec {
  const o = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const out: ObsSpec = {};
  for (const r of OBS_ROLES) if (typeof o[r] === "string") out[r] = (o[r] as string).slice(0, 200);
  if (PRESENCE_UNITS.some(([k]) => k === o.unit)) out.unit = o.unit as PresenceUnit;
  if (CARD_BYS.some(([k]) => k === o.by)) out.by = o.by as CardBy;
  return { ...out, ...obsMoreOf(o) };
}

// ---- 動静表 ---------------------------------------------------------------------------------------------

export type PresenceUnit = "day" | "week" | "month";
export const PRESENCE_UNITS: [PresenceUnit, string][] = [["day", "日"], ["week", "週"], ["month", "月"]];
/** ますの数の上限（これより多い期間は新しい方から）。 */
export const MAX_BUCKETS: Record<PresenceUnit, number> = { day: 92, week: 104, month: 60 };
/** 行（個体）の数の上限（最後の記録が新しい方から）。 */
export const MAX_PRESENCE_ROWS = 300;

export interface Bucket {
  start: number;
  /** 次のますの始まり。 */
  end: number;
  /** ますの見出し（日: 19、週: 12/15、月: 12）。 */
  label: string;
  /** 上の段の見出し（日・週: 2026-12、月: 2026。変わるところだけ）。 */
  head: string;
  /** 見出しの全体（2026-12-19・2026-12-15 の週・2026-12）。 */
  title: string;
  today: boolean;
  /** 土日（日のときだけ）。 */
  weekend: boolean;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** その時点を含むますの始まり（週は月曜から）。 */
export function bucketStart(ms: number, unit: PresenceUnit): number {
  const p = partsOf(ms);
  if (unit === "month") return msAt(p.year, p.month, 1);
  const day = msAt(p.year, p.month, p.day);
  if (unit === "day") return day;
  const dow = (new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay() + 6) % 7;
  return msAt(p.year, p.month, p.day - dow);
}

function nextStart(ms: number, unit: PresenceUnit): number {
  const p = partsOf(ms);
  return unit === "month" ? msAt(p.year, p.month + 1, 1) : msAt(p.year, p.month, p.day + (unit === "week" ? 7 : 1));
}

/** lo〜hi（ミリ秒）を覆うます（多すぎれば新しい方から max 個。cut に省いた数）。 */
export function buckets(lo: number, hi: number, unit: PresenceUnit, now: number = Date.now(), max = MAX_BUCKETS[unit]): { list: Bucket[]; cut: number } {
  const list: Bucket[] = [];
  const today = bucketStart(now, unit);
  let head = "";
  for (let s = bucketStart(lo, unit), n = 0; s <= hi && n < 5000; n++) {
    const e = nextStart(s, unit);
    const p = partsOf(s);
    const h = unit === "month" ? String(p.year) : `${p.year}-${p2(p.month)}`;
    const dow = new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay();
    list.push({
      start: s, end: e, label: unit === "day" ? String(p.day) : unit === "week" ? `${p.month}/${p.day}` : String(p.month),
      head: h === head ? "" : h, title: unit === "day" ? dayText(s) : unit === "week" ? `${dayText(s)} の週` : `${p.year}-${p2(p.month)}`,
      today: s === today, weekend: unit === "day" && (dow === 0 || dow === 6),
    });
    head = h;
    s = e;
  }
  const cut = Math.max(0, list.length - max);
  const kept = cut ? list.slice(cut) : list;
  if (cut && kept.length) {
    const p = partsOf(kept[0].start);
    kept[0] = { ...kept[0], head: unit === "month" ? String(p.year) : `${p.year}-${p2(p.month)}` };
  }
  return { list: kept, cut };
}

export interface PresenceCell {
  /** ますの状態: ますの中の最後の記録（不可は、不可しかないとき）。 */
  state: ObsState;
  activity: string;
  /** ますの記録（データの行）。 */
  rows: number[];
  /** 記録の一覧（ツールチップ）。 */
  lines: string[];
}
export interface PresenceRow {
  who: string;
  name: string;
  kind: string;
  cells: (PresenceCell | null)[];
  rows: number[];
  /** 期間の中の最後の記録の時刻。 */
  last: number;
}
export interface PresenceGroup {
  kind: string;
  rows: PresenceRow[];
}
export interface Presence {
  buckets: Bucket[];
  groups: PresenceGroup[];
  /** 在のますの活動（出てきた順。色は activityOrder の並び）。 */
  activities: string[];
  /** 省いたます・行の数。 */
  cutBuckets: number;
  cutRows: number;
}

export interface PresenceOpts {
  unit: PresenceUnit;
  /** 期間（"YYYY-MM-DD" の始めと終わり。"" は記録の最初・最後まで）。 */
  range?: [string, string];
  now?: number;
  /** 分類の並び（小さいほど上。なければ名前の順）。 */
  kindOrder?: (kind: string) => number;
  maxRows?: number;
}

const dayStart = (d: string): number | null => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  return m ? msAt(Number(m[1]), Number(m[2]), Number(m[3])) : null;
};

/** 期間（[始め, 次の日の始め)）。range の空のところは記録の最初・最後。記録も期間もなければ null。 */
export function spanOf(list: ObsRow[], range: [string, string] | undefined, now: number): [number, number] | null {
  const times = list.map((o) => o.t).filter((t): t is number => t !== null);
  let lo = range?.[0] ? dayStart(range[0]) : null;
  let hi = range?.[1] ? dayStart(range[1]) : null;
  if (hi !== null) hi = msAt(partsOf(hi).year, partsOf(hi).month, partsOf(hi).day + 1) - 1;
  if (lo === null) lo = times.length ? leastOf(times, (t) => t) : null;
  if (hi === null) hi = times.length ? mostOf(times, (t) => t) : range?.[0] ? now : null;
  if (lo === null || hi === null || hi < lo) return null;
  return [lo, hi];
}

/** 動静表（行 = 個体、列 = 日・週・月）。期間の前の記録も、消失・不在を決めるのに使う（ますには出さない）。 */
export function presenceOf(list: ObsRow[], opts: PresenceOpts): Presence {
  const now = opts.now ?? Date.now();
  const span = spanOf(list, opts.range, now);
  const empty: Presence = { buckets: [], groups: [], activities: [], cutBuckets: 0, cutRows: 0 };
  if (!span) return empty;
  const { list: bs, cut: cutBuckets } = buckets(span[0], span[1], opts.unit, now);
  if (!bs.length) return { ...empty, cutBuckets };
  const lo = bs[0].start;
  const hi = bs[bs.length - 1].end;
  const indexOf = (t: number) => {
    // 二分探索（ますは時刻の順）
    let a = 0;
    let b = bs.length - 1;
    while (a <= b) {
      const m = (a + b) >> 1;
      if (t < bs[m].start) b = m - 1;
      else if (t >= bs[m].end) a = m + 1;
      else return m;
    }
    return -1;
  };
  const byWho = new Map<string, { rows: ObsRow[]; name: string; kind: string; last: number }>();
  for (const o of [...list].sort(byTime)) {
    if (o.t === null || o.t < lo || o.t >= hi || o.t > span[1]) continue;
    const had = byWho.get(o.who) ?? { rows: [], name: o.name, kind: o.kind, last: o.t };
    had.rows.push(o);
    had.last = o.t;
    // 名前・分類は最後の記録の（判読しなおしたあとの）もの
    had.name = o.name || had.name;
    had.kind = o.kind || had.kind;
    byWho.set(o.who, had);
  }
  const activities: string[] = [];
  let people = [...byWho.entries()];
  const maxRows = opts.maxRows ?? MAX_PRESENCE_ROWS;
  const cutRows = Math.max(0, people.length - maxRows);
  if (cutRows) people = people.sort((a, b) => b[1].last - a[1].last).slice(0, maxRows);
  const groups = new Map<string, PresenceRow[]>();
  for (const [who, x] of people) {
    const cells: (PresenceCell | null)[] = bs.map(() => null);
    const inCell: ObsRow[][] = bs.map(() => []);
    for (const o of x.rows) {
      const k = indexOf(o.t!);
      if (k >= 0) inCell[k].push(o);
    }
    inCell.forEach((rs, k) => {
      if (!rs.length) return;
      const said = rs.filter((o) => o.state !== "不可");
      const top = said.length ? said[said.length - 1] : rs[rs.length - 1];
      if (top.state === "在" && top.activity && !activities.includes(top.activity)) activities.push(top.activity);
      const lines = rs.slice(-8).map((o) => `${o.t !== null ? timeText(o.t) : "日時なし"}  ${stateWord(o)}`);
      if (rs.length > 8) lines.unshift(`ほか ${rs.length - 8} 件`);
      cells[k] = { state: top.state, activity: top.state === "在" ? top.activity : "", rows: rs.map((o) => o.i), lines };
    });
    const row: PresenceRow = { who, name: x.name, kind: x.kind, cells, rows: x.rows.map((o) => o.i), last: x.last };
    groups.set(x.kind, [...(groups.get(x.kind) ?? []), row]);
  }
  const order = opts.kindOrder ?? (() => 0);
  const kinds = [...groups.keys()].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1) || order(a) - order(b) || a.localeCompare(b, "ja"));
  return {
    buckets: bs,
    groups: kinds.map((kind) => ({ kind, rows: groups.get(kind)!.sort((a, b) => a.name.localeCompare(b.name, "ja", { numeric: true })) })),
    activities, cutBuckets, cutRows,
  };
}

/** 在の色（activityOrder の順に使う。MIKAGE の観測記録ドックの流れの色）。 */
export const ACTIVITY_COLORS = ["#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5", "#e11d48"];
/** 消失・不在・不可の見た目（MIKAGE の流れの帯: 消失は灰色に赤い縁、不在は灰色の縁、不可は灰色の斜線）。 */
export const STATE_LOOK: Record<Exclude<ObsState, "在">, { fill: string; edge: string; hatch?: string }> = {
  消失: { fill: "#d4d4d8", edge: "#dc2626" },
  不在: { fill: "#d4d4d8", edge: "#a1a1aa" },
  不可: { fill: "#f3f4f6", edge: "#6b7280", hatch: "#9ca3af" },
};
/**
 * 活動の色の並び（重複なし、名前の順）。件数や出てきた順で並べると、パネル・絞り込み・期間で同じ活動の色が変わるため。
 * later: まだ並びにない活動（ダッシュボードに置く前のパネル）。並びにある活動の色を変えないよう、後ろに足す。
 */
export function activityOrder(found: string[], later: string[] = []): string[] {
  const sorted = (xs: string[]) => [...new Set(xs)].filter(Boolean).sort((a, b) => a.localeCompare(b, "ja"));
  const first = sorted(found);
  return [...first, ...sorted(later.filter((x) => !first.includes(x)))];
}
/** 在の色（order はダッシュボードで共通の並び。活動がないときは 1 色目）。 */
export const presentColor = (activity: string, order: string[]) => ACTIVITY_COLORS[Math.max(0, order.indexOf(activity)) % ACTIVITY_COLORS.length];

// ---- 個体・分類のカード -------------------------------------------------------------------------------

export type CardBy = "member" | "kind";
export const CARD_BYS: [CardBy, string][] = [["member", "個体ごと"], ["kind", "分類ごと"]];
/** カードの数の上限（最後の確認が新しい方から）。 */
export const MAX_CARDS = 60;

export interface Seen {
  t: number | null;
  row: number;
  state: ObsState;
  activity: string;
}
export interface Card {
  key: string;
  by: CardBy;
  /** 個体名・分類の名前（道の最後）。 */
  title: string;
  /** 分類（個体のとき）・上の分類（分類のとき）。 */
  sub: string;
  /** 分類の道（諸元を引く）。 */
  kind: string;
  /** 個体 ID（分類の既知の個体のとき）。 */
  member: string;
  /** 記録の数（不可を除く）・個体の数（分類のとき）。 */
  records: number;
  members: number;
  rows: number[];
  /** 最後の記録・最後の確認（在）。 */
  last: Seen | null;
  lastSeen: Seen | null;
  /** 活動ごとの在の記録の数（多い順）。 */
  activities: [string, number][];
  /** 件数の推移（在の記録の数。ますは期間に合わせて日・週・月）。 */
  trend: { unit: PresenceUnit; buckets: Bucket[]; counts: number[] };
}

/** 推移のますの幅（期間の長さで）。 */
export const trendUnit = (span: number): PresenceUnit => (span <= 45 * 86400000 ? "day" : span <= 400 * 86400000 ? "week" : "month");

/** 個体・分類のカード（最後の確認が新しい順。記録は期間の中のもの）。 */
export function cardsOf(list: ObsRow[], by: CardBy, opts: { range?: [string, string]; now?: number; members?: Map<string, string> } = {}): { cards: Card[]; cut: number } {
  const now = opts.now ?? Date.now();
  const span = spanOf(list, opts.range, now);
  const inSpan = span ? list.filter((o) => o.t === null || (o.t >= span[0] && o.t <= span[1])) : list;
  const unit = span ? trendUnit(span[1] - span[0]) : "week";
  const bs = span ? buckets(span[0], span[1], unit, now, 60).list : [];
  const groups = new Map<string, ObsRow[]>();
  for (const o of inSpan) {
    const key = by === "member" ? o.who : o.kind || "（分類なし）";
    groups.set(key, [...(groups.get(key) ?? []), o]);
  }
  const memberIds = opts.members ?? new Map<string, string>();
  const cards: Card[] = [];
  for (const [key, rs] of groups) {
    rs.sort(byTime);
    const said = rs.filter((o) => o.state !== "不可");
    const seen = rs.filter((o) => o.state === "在");
    const lastOf = (o: ObsRow | undefined): Seen | null => (o ? { t: o.t, row: o.i, state: o.state, activity: o.activity } : null);
    const acts = new Map<string, number>();
    for (const o of seen) if (o.activity) acts.set(o.activity, (acts.get(o.activity) ?? 0) + 1);
    const counts = bs.map(() => 0);
    for (const o of seen) {
      if (o.t === null) continue;
      const k = bs.findIndex((b) => o.t! >= b.start && o.t! < b.end);
      if (k >= 0) counts[k]++;
    }
    const top = rs[rs.length - 1];
    const path = pathOf(by === "member" ? top.kind : key);
    cards.push({
      key, by,
      title: by === "member" ? top.name : path[path.length - 1] ?? key,
      sub: by === "member" ? top.kind : path.slice(0, -1).join(" > "),
      kind: by === "member" ? top.kind : key,
      member: by === "member" && memberIds.has(key) ? key : "",
      records: said.length, members: new Set(rs.map((o) => o.who)).size, rows: rs.map((o) => o.i),
      last: lastOf(said[said.length - 1] ?? top), lastSeen: lastOf(seen[seen.length - 1]),
      activities: [...acts.entries()].sort((a, b) => b[1] - a[1]),
      trend: { unit, buckets: bs, counts },
    });
  }
  // 最後の確認が新しい順（確認のないものは後ろに、最後の記録の新しい順）
  const seen = (c: Card) => c.lastSeen?.t ?? -Infinity;
  const last = (c: Card) => c.last?.t ?? -Infinity;
  cards.sort((a, b) => seen(b) - seen(a) || last(b) - last(a) || a.title.localeCompare(b.title, "ja"));
  const cut = Math.max(0, cards.length - MAX_CARDS);
  return { cards: cut ? cards.slice(0, MAX_CARDS) : cards, cut };
}

/** 経過日数の言葉（今日・n 日前）。 */
export function agoText(t: number, now: number = Date.now()): string {
  const days = Math.floor((bucketStart(now, "day") - bucketStart(t, "day")) / 86400000);
  return days <= 0 ? "今日" : `${days} 日前`;
}

/** 諸元（分類・個体の。全長が先、個体の値が分類の値より先）。 */
export interface Specs {
  specs: Record<string, string>;
  length: number | null;
}
export function specsList(own: Specs | null | undefined, classes: (Specs | null | undefined)[]): [string, string][] {
  const out = new Map<string, string>();
  const length = own?.length ?? classes.find((c) => c?.length)?.length ?? null;
  if (length) out.set("全長", `${Math.round(length * 10) / 10} m`);
  for (const s of [own, ...classes]) {
    for (const [k, v] of Object.entries(s?.specs ?? {})) {
      if (k === "全長" && length) continue;
      if (!out.has(k) && v) out.set(k, v);
    }
  }
  return [...out.entries()];
}

/** 諸元の JSON（MIKAGE の SPECS: {"排水量": "19500 t", …}）→ 項目と値（読めなければ空）。 */
export function specsOf(v: unknown): Record<string, string> {
  if (typeof v !== "string" || !v.trim()) return {};
  try {
    const o = JSON.parse(v) as unknown;
    if (!o || typeof o !== "object" || Array.isArray(o)) return {};
    const out: Record<string, string> = {};
    for (const [k, x] of Object.entries(o as Record<string, unknown>)) {
      const t = Array.isArray(x) ? x.map((y) => String(y)).join("、") : typeof x === "number" || typeof x === "string" ? String(x).trim() : "";
      if (k.trim() && t) out[k.trim()] = t;
    }
    return out;
  } catch {
    return {};
  }
}

// ---- 地図の観測記録の印 --------------------------------------------------------------------------------

/** 分類の色（大分類ごと。MIKAGE の観測記録の地図の印と同じ色の順）。 */
export const CLASS_COLORS = ["#e11d48", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ea580c", "#4f46e5"];
/** 大分類（道の最初）。 */
export const topClass = (kind: string) => pathOf(kind)[0] ?? "";

/** 中心から向き（度、北から時計回り）へ距離（m）進んだ点（球面）。 */
export function offset(lon: number, lat: number, meters: number, bearingDeg: number): [number, number] {
  const R = 6371008.8;
  const d = meters / R;
  const b = (bearingDeg * Math.PI) / 180;
  const f1 = (lat * Math.PI) / 180;
  const l1 = (lon * Math.PI) / 180;
  const f2 = Math.asin(Math.sin(f1) * Math.cos(d) + Math.cos(f1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(f1), Math.cos(d) - Math.sin(f1) * Math.sin(f2));
  return [(l2 * 180) / Math.PI, (f2 * 180) / Math.PI];
}

/** 前端と後端（長さと向きがあるとき。MIKAGE の flows.ends_of: 記録の位置が中心）。 */
export function endsOf(lon: number, lat: number, length: number | null, heading: number | null): [[number, number], [number, number]] | null {
  if (length === null || heading === null || !(length > 0)) return null;
  return [offset(lon, lat, length / 2, heading), offset(lon, lat, length / 2, heading + 180)];
}

/** 外形の四隅（幅もあるとき。後端の左・前端の左・前端の右・後端の右。MIKAGE の flows.outline_of）。 */
export function outlineOf(lon: number, lat: number, length: number | null, width: number | null, heading: number | null): [number, number][] | null {
  if (length === null || width === null || heading === null || !(length > 0) || !(width > 0)) return null;
  const out: [number, number][] = [];
  for (const [along, side] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const end = offset(lon, lat, length / 2, along > 0 ? heading : heading + 180);
    out.push(offset(end[0], end[1], width / 2, heading + 90 * side));
  }
  return out;
}
