// カレンダーのパネル: 予定（始まり・終わりの列のある記録）をレイヤーで重ね、月・週・日で見る（tsudo 2026-12-19
// 「色々レイヤー？としてイベントを入れられるカレンダーコンポーネントがほしい」「月、週、日単位できりかえできるようなかんじ」）。
// パネルの問いが 1 つ目のレイヤー、重ねるレイヤー（地図と同じ MapLayer の cal）がその後。描くのは CalendarPanel.tsx（FullCalendar）。
// 日時は表の値の文字（時刻の表示の時刻。core/zone.ts）のまま「壁の時刻」として描く（カレンダーは UTC として扱う）。
// DOM なし（単体テストが読む）。
import { msOfText, offsetMs } from "../core/zone";
import { cellText } from "../sql/csv";
import { quoteName } from "../sql/text";
import type { DataDef } from "./model";
import type { Resolver } from "./templates";

/** 見え方（月・週・日）と FullCalendar の見え方の名前。 */
export type CalView = "month" | "week" | "day";
export const CAL_VIEWS: [CalView, string, string][] = [["month", "月", "dayGridMonth"], ["week", "週", "timeGridWeek"], ["day", "日", "timeGridDay"]];
export const viewName = (v: CalView): string => CAL_VIEWS.find(([k]) => k === v)?.[2] ?? "dayGridMonth";
export const viewOf = (name: string | undefined): CalView => CAL_VIEWS.find(([, , n]) => n === name)?.[0] ?? "month";

/** 予定の列の決め方（パネルの問い・重ねるレイヤーごと）。 */
export interface CalCols {
  /** 始まりの列（"" は見当）。 */
  start: string;
  /** 終わりの列（"" は見当、"-" はなし: 時点の予定）。 */
  end: string;
  /** 題（{列名} で値を差し込む。{ のない文字は列の名前。"" は見当の列）。 */
  title: string;
  /** レイヤーの色（"" は並びの色）。 */
  color: string;
  /** 色分けの列（"" はなし: レイヤーの色）。 */
  by: string;
}

/** カレンダーのパネルの決め方（パネルの問いのレイヤーの列と、見え方）。 */
export interface CalendarSpec extends CalCols {
  /** パネルの問いのレイヤーの名前（"" はパネルの題）。 */
  name: string;
  /** はじめの見え方。 */
  view: CalView;
  /** 週の始まり（0 日曜・1 月曜）。 */
  weekStart: 0 | 1;
  /** 見ている期間（月・週・日）を上の欄の期間に入れ、ほかのパネルを絞る。 */
  drive?: boolean;
  /** パネルの問いのレイヤーを、はじめは隠す（レイヤーの一覧のチェックで出す）。 */
  hidden?: boolean;
}

export const newCalCols = (): CalCols => ({ start: "", end: "", title: "", color: "", by: "" });
export const newCalendar = (): CalendarSpec => ({ ...newCalCols(), name: "", view: "month", weekStart: 0 });

/** レイヤーの並びの色（色を決めていないとき。MIKAGE の観測記録の印と同じ並び）。 */
export const CAL_COLORS = ["#2563eb", "#e11d48", "#16a34a", "#d97706", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#64748b"];
/** 色分けの値の色（値の出た順）。 */
const BY_COLORS = ["#2563eb", "#16a34a", "#d97706", "#e11d48", "#7c3aed", "#0891b2", "#db2777", "#65a30d", "#ca8a04", "#64748b"];
/** 選べる色（編集の窓）。 */
export const PICK_COLORS: [string, string][] = [
  ["", "並びの色"], ["#2563eb", "青"], ["#e11d48", "赤"], ["#16a34a", "緑"], ["#d97706", "橙"], ["#7c3aed", "紫"], ["#0891b2", "水色"], ["#db2777", "桃"], ["#65a30d", "黄緑"], ["#64748b", "灰"],
];

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown, max = 400) => (typeof v === "string" ? v.slice(0, max) : "");
const COLOR = /^#[0-9a-f]{3,8}$/i;

/** 読み込んだ値 → 列の決め方。 */
export function calColsOf(v: unknown): CalCols {
  const x = isObj(v) ? v : {};
  const color = str(x.color, 20);
  return { start: str(x.start, 200), end: str(x.end, 200), title: str(x.title), color: COLOR.test(color) ? color : "", by: str(x.by, 200) };
}

/** 読み込んだ値 → カレンダーの決め方。 */
export function calendarOf(v: unknown): CalendarSpec {
  const x = isObj(v) ? v : {};
  return {
    ...calColsOf(x), name: str(x.name, 200), view: CAL_VIEWS.some(([k]) => k === x.view) ? (x.view as CalView) : "month", weekStart: x.weekStart === 1 ? 1 : 0,
    ...(x.drive === true ? { drive: true } : {}), ...(x.hidden === true ? { hidden: true } : {}),
  };
}

// ---- 日時 ---------------------------------------------------------------------------------------------

const DAY_MS = 86_400_000;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** 日時の値 → 壁の時刻（時刻の表示の時刻の年月日・時分秒を UTC として数えたミリ秒）と、日付だけか。読めなければ null。 */
export function wallOf(v: unknown): { at: number; dateOnly: boolean } | null {
  if (typeof v === "string") {
    const t = v.trim();
    const ms = msOfText(t);
    return ms === null ? null : { at: ms + offsetMs(), dateOnly: DATE_ONLY.test(t) };
  }
  // 1970 年からのミリ秒（Esri の日時をそのまま返した値）
  if (typeof v === "number" && Number.isFinite(v) && Math.abs(v) > 1e11 && Math.abs(v) < 1e14) return { at: v + offsetMs(), dateOnly: false };
  return null;
}

/** 壁の時刻 → 「YYYY-MM-DD」。 */
export const wallDay = (at: number): string => new Date(at).toISOString().slice(0, 10);
/** 壁の時刻 → 「YYYY-MM-DDTHH:MM:SS」（カレンダーは UTC として読む）。 */
export const wallText = (at: number): string => new Date(at).toISOString().slice(0, 19);
const isMidnight = (at: number) => at % DAY_MS === 0;
/** 「YYYY-MM-DD」の n 日後。 */
export const addDays = (day: string, n: number): string => wallDay(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS);
/** 今（壁の時刻。カレンダーの「今日」と今の時刻の線）。 */
export const wallNow = (now: number = Date.now()): Date => new Date(now + offsetMs());

// ---- 列の見当 -----------------------------------------------------------------------------------------

/** 期間に使わない日時（記録を作った・変えた日時）。 */
const BOOKKEEPING = /^(CREATED|UPDATED|DELETED|EDITED|SYSTEM_REGISTERED|REGISTERED|LAST_EDITED|WRITTEN)_|_(CREATED|UPDATED|DELETED|EDITED)(_|$)|作成|更新/i;
const START_LIKE = /(^|_)(START|BEGIN|FROM|STARTS)(_|$)|START_?(AT|TIME|DATE)|開始|始まり|始め|発生|PASS_TIME|撮像時刻/i;
const END_LIKE = /(^|_)(END|UNTIL|TO|ENDS|FINISH)(_|$)|END_?(AT|TIME|DATE)|終了|終わり|復旧|EXPECTED|RECOVER/i;
const TITLE_LIKE = /(^|_)(NAME|TITLE|SUBJECT|SUMMARY|LABEL)(_|$)|NAMES$|名称|名前|題|件名|要旨|^名$/i;
const ID_LIKE = /(^|_)(ID|OID|OBJECTID|GLOBALID|NO)$|ＩＤ|番号$/i;

/** 値が日時の列（はじめの 20 件の値がすべて日時として読める列）。 */
export function dateColumns(columns: string[], rows: unknown[][]): string[] {
  return columns.filter((c, i) => {
    if (/^SHAPE$/i.test(c)) return false;
    let seen = 0;
    for (const r of rows) {
      const v = r[i];
      if (v === null || v === undefined || v === "") continue;
      if (!wallOf(v) || typeof v === "number") return false;
      if (++seen >= 20) break;
    }
    return seen > 0;
  });
}

/** 列の見当（始まり・終わり・題）。日時の列がなければ start は ""。 */
export function guessCols(columns: string[], rows: unknown[][]): { start: string; end: string; title: string } {
  const dates = dateColumns(columns, rows);
  const plain = dates.filter((c) => !BOOKKEEPING.test(c));
  const start = plain.find((c) => START_LIKE.test(c) && !END_LIKE.test(c)) ?? plain.find((c) => !END_LIKE.test(c)) ?? plain[0] ?? dates[0] ?? "";
  const end = plain.find((c) => c !== start && END_LIKE.test(c)) ?? "";
  const texts = columns.filter((c, i) => !dates.includes(c) && !/^SHAPE$/i.test(c) && rows.slice(0, 20).some((r) => typeof r[i] === "string" && r[i] !== ""));
  const title = texts.find((c) => TITLE_LIKE.test(c)) ?? texts.find((c) => !ID_LIKE.test(c)) ?? texts[0] ?? columns.find((c) => c !== start && !/^SHAPE$/i.test(c)) ?? "";
  return { start, end, title };
}

/** 使う列（決めた列か見当。決めた列が結果にないときも見当）。 */
export function colsFor(cols: CalCols, columns: string[], rows: unknown[][]): { start: string; end: string; title: string } {
  const g = guessCols(columns, rows);
  const has = (c: string) => Boolean(c) && columns.includes(c);
  // 題: {列名} の書式・列の名前・決めた文字（列にない名前）・見当の列
  const title = cols.title.includes("{") ? cols.title : has(cols.title) ? `{${cols.title}}` : cols.title ? cols.title : g.title ? `{${g.title}}` : "";
  return {
    start: has(cols.start) ? cols.start : g.start,
    // 終わり: "-" はなし、決めた列が結果になければなし（見当で別の列を使わない）、"" は見当
    end: cols.end === "-" ? "" : has(cols.end) ? cols.end : cols.end ? "" : g.end,
    title,
  };
}

/** 題の {列名} に値を差し込む。 */
export function fillTitle(template: string, columns: string[], row: unknown[]): string {
  return template.replace(/\{([^{}]+)\}/g, (all, name: string) => {
    const i = columns.indexOf(name.trim());
    return i < 0 ? all : cellText(row[i]);
  }).replace(/\s+/g, " ").trim();
}

// ---- 予定 ---------------------------------------------------------------------------------------------

/** カレンダーに描く 1 件（行 row の予定）。 */
export interface CalItem {
  row: number;
  title: string;
  /** 終日: 「YYYY-MM-DD」（end は次の日の 0 時 = 含まない）、時刻つき: 「YYYY-MM-DDTHH:MM:SS」。 */
  start: string;
  end?: string;
  allDay: boolean;
  color: string;
  /** 色分けの値（凡例）。 */
  group?: string;
  /** 見ている範囲で絞るための壁の時刻（始まり・終わり）。 */
  from: number;
  to: number;
}

/** 色分けの値 → 色（値の出た順）。 */
export function byColors(values: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of values) if (!out.has(v)) out.set(v, BY_COLORS[out.size % BY_COLORS.length]);
  return out;
}

/**
 * 結果の行 → 予定。始まりが読めない行は飛ばす（skipped）。
 * - 終わりなし・終わりが始まりより前: 時点の予定（日付だけなら終日の 1 日）。
 * - 1 日以上にまたがる・日付だけ: 終日の帯（時間の格子を塗りつぶさない）。終わりがちょうど 0 時なら、その日は含めない
 *   （始まりも 0 時の日付どうし「12/14〜12/18」は 18 日まで含める）。
 * - 1 日より短い: 時刻つきの予定。
 */
export function calItems(columns: string[], rows: unknown[][], cols: CalCols, color: string, fallback = "予定"): { items: CalItem[]; skipped: number; start: string; legend: [string, string][] } {
  const use = colsFor(cols, columns, rows);
  const si = columns.indexOf(use.start);
  const ei = use.end ? columns.indexOf(use.end) : -1;
  const bi = cols.by ? columns.indexOf(cols.by) : -1;
  const colors = bi >= 0 ? byColors(rows.map((r) => cellText(r[bi]) || "（なし）")) : null;
  const items: CalItem[] = [];
  let skipped = 0;
  if (si < 0) return { items, skipped: rows.length, start: "", legend: [] };
  rows.forEach((r, row) => {
    const s = wallOf(r[si]);
    if (!s) {
      skipped++;
      return;
    }
    let e = ei >= 0 ? wallOf(r[ei]) : null;
    if (e && e.at < s.at) e = null;
    const group = colors ? cellText(r[bi]) || "（なし）" : undefined;
    const title = (use.title ? fillTitle(use.title, columns, r) : "") || fallback;
    const base = { row, title, color: group !== undefined ? colors!.get(group)! : color, ...(group !== undefined ? { group } : {}) };
    if (!e || e.at === s.at) {
      if (s.dateOnly || (isMidnight(s.at) && e?.dateOnly)) items.push({ ...base, start: wallDay(s.at), end: addDays(wallDay(s.at), 1), allDay: true, from: s.at, to: s.at + DAY_MS });
      else items.push({ ...base, start: wallText(s.at), allDay: false, from: s.at, to: s.at });
      return;
    }
    if (s.dateOnly || e.dateOnly || e.at - s.at >= DAY_MS) {
      const first = wallDay(s.at);
      // 終わりがちょうど 0 時: 時刻つきの終わりはその日を含めない。日付どうし（始まりも 0 時）はその日まで
      const lastAt = isMidnight(e.at) && !(isMidnight(s.at) || s.dateOnly) ? e.at - 1 : e.at;
      const last = wallDay(lastAt);
      items.push({ ...base, start: first, end: addDays(last < first ? first : last, 1), allDay: true, from: s.at, to: e.at });
      return;
    }
    items.push({ ...base, start: wallText(s.at), end: wallText(e.at), allDay: false, from: s.at, to: e.at });
  });
  return { items, skipped, start: use.start, legend: colors ? [...colors] : [] };
}

/** 見ている範囲（壁の時刻 [from, to)）にかかる予定。 */
export const inRange = (items: CalItem[], from: number, to: number): CalItem[] => items.filter((x) => x.to >= from && x.from < to);

/** カレンダーの見ている期間 → 上の欄の期間の値（「YYYY-MM-DD~YYYY-MM-DD」。終わりの日を含む）。 */
export function periodOfView(currentStart: Date, currentEnd: Date): string {
  const lo = wallDay(currentStart.getTime());
  const hi = wallDay(currentEnd.getTime() - 1);
  return `${lo}~${hi < lo ? lo : hi}`;
}

/** 週の見出し（例: 2026年12月20日〜26日・2026年12月27日〜2027年1月2日）。FullCalendar v7 の週の既定は月だけのため。 */
export function weekTitle(currentStart: Date, currentEnd: Date): string {
  const [y1, m1, d1] = wallDay(currentStart.getTime()).split("-").map(Number);
  const [y2, m2, d2] = wallDay(currentEnd.getTime() - 1).split("-").map(Number);
  const head = `${y1}年${m1}月${d1}日`;
  if (y1 !== y2) return `${head}〜${y2}年${m2}月${d2}日`;
  return m1 !== m2 ? `${head}〜${m2}月${d2}日` : `${head}〜${d2}日`;
}

/** 行の中身（予定に重ねたときの窓。列: 値。SHAPE と空は出さない）。 */
export function rowLines(columns: string[], row: unknown[], max = 12): string[] {
  const out: string[] = [];
  columns.forEach((c, i) => {
    if (/^SHAPE$/i.test(c)) return;
    const v = cellText(row[i]);
    if (v === "") return;
    out.push(`${c}: ${v.length > 80 ? `${v.slice(0, 80)}…` : v}`);
  });
  return out.length > max ? [...out.slice(0, max), `ほか ${out.length - max} 列`] : out;
}

// ---- MIKAGE の表から足すレイヤー -----------------------------------------------------------------------

/** MIKAGE の表の予定（データの名前・表・列の決め方）。 */
export interface CalPreset {
  id: string;
  label: string;
  /** 使う表（TBL_…）。 */
  table: string;
  hint: string;
  /** はじめに出す（ほかは一覧でチェックを入れて出す）。 */
  shown: boolean;
}

export const CAL_PRESETS: CalPreset[] = [
  { id: "event", label: "イベント", table: "TBL_EVENT", hint: "開始〜終了。種類で色分け", shown: true },
  { id: "request", label: "撮像依頼", table: "TBL_IMAGING_REQUEST", hint: "依頼の期間（開始〜終了）。区分で色分け", shown: true },
  { id: "shot", label: "撮像予定", table: "TBL_REQUEST_SHOT", hint: "撮像時刻。衛星で色分け", shown: true },
  { id: "outage", label: "衛星の障害", table: "TBL_SATELLITE_OUTAGE", hint: "発生〜復旧（復旧前は復旧見込み、見込みもなければ現在まで）", shown: true },
  { id: "handover", label: "引き継ぎメモ", table: "TBL_HANDOVER_MEMO", hint: "メモの期間。作成者と申し送り", shown: false },
  { id: "reference", label: "参考情報", table: "TBL_REFERENCE_INFO", hint: "出来事の日時", shown: false },
  { id: "alert", label: "通報", table: "TBL_ALERT_LOG", hint: "通報日時", shown: false },
  { id: "images", label: "画像（日ごとの枚数）", table: "TBL_IMAGE_CATALOG", hint: "撮像日ごとの画像の枚数（押すとその日の画像を選択）", shown: false },
  { id: "obs", label: "観測記録（日ごとの件数）", table: "TBL_OBSERVATION", hint: "撮像日ごとの観測記録の件数（押すとその日の記録を選択）", shown: false },
];
export const PRESET_COLORS: Record<string, string> = {
  event: "#e11d48", request: "#2563eb", shot: "#16a34a", outage: "#d97706", handover: "#7c3aed", reference: "#0891b2", alert: "#db2777", images: "#64748b", obs: "#65a30d",
};

/** レイヤーにするもの: データ（なければ足す）と、データを元にした問い・列。 */
export interface PresetMade {
  data: DataDef;
  /** レイヤーの問い（"" はデータの記録をそのまま）。データの名前は {DATA} を置き換える。 */
  text: string;
  cols: CalCols;
  title: string;
}

const q = quoteName;

/** MIKAGE の表 → レイヤー（列の名前は設定ファイルから）。表がなければ null。 */
export function presetOf(id: string, r: Resolver): PresetMade | null {
  const p = CAL_PRESETS.find((x) => x.id === id);
  if (!p || !r.has(p.table)) return null;
  const c = (role: string) => r.col(p.table, role);
  // 表にない役割（設定ファイルにも既定の表にもない）は使わない。列をまだ聞いていない表は役割があればあるとみなす
  const has = (role: string) => c(role) !== role && r.hasCol(p.table, role);
  const t = r.table(p.table);
  const color = PRESET_COLORS[id] ?? "";
  const notDeleted = has("deleted") ? ` WHERE ${q(c("deleted"))} IS NULL` : "";
  const all = (key: string, time: string): DataDef => ({ name: p.label.replace(/（.*$/, ""), lang: "sql", text: `SELECT * FROM ${t}${notDeleted}`, key, time });
  const cols = (patch: Partial<CalCols>): CalCols => ({ ...newCalCols(), color, ...patch });
  switch (id) {
    case "event":
      return { data: all(c("id"), c("start")), text: "", cols: cols({ start: c("start"), end: c("end"), title: `{${c("name")}}`, by: has("kind") ? c("kind") : "" }), title: p.label };
    case "request":
      return { data: all(c("id"), c("start")), text: "", cols: cols({ start: c("start"), end: c("end"), title: `{${c("name")}}`, by: has("category") ? c("category") : "" }), title: p.label };
    case "shot": {
      const names = has("names") ? ` {${c("names")}}` : "";
      return { data: all(c("shotId"), c("passTime")), text: "", cols: cols({ start: c("passTime"), end: "-", title: `{${c("satellite")}}${names}`, by: has("satellite") ? c("satellite") : "" }), title: p.label };
    }
    case "outage": {
      // 終わり: 復旧日時、なければ復旧見込み、どちらもなければ今
      const ends = ["recovered", "expected"].filter(has).map((x) => q(c(x)));
      const reason = has("reason") ? ` {${c("reason")}}` : "";
      const who = has("satellite") ? `{${c("satellite")}}` : has("system") ? `{${c("system")}}` : "障害";
      return {
        data: all(c("id"), c("start")),
        text: `SELECT *, COALESCE(${[...ends, "NOW()"].join(", ")}) AS "障害の終わり" FROM {DATA}`,
        cols: cols({ start: c("start"), end: "障害の終わり", title: `${who}${reason}` }), title: p.label,
      };
    }
    case "handover":
      return {
        data: all("", c("start")), text: "",
        cols: cols({ start: c("start"), end: c("end"), title: [has("writtenBy") ? `{${c("writtenBy")}}` : "", has("memo") ? `{${c("memo")}}` : "引き継ぎ"].filter(Boolean).join(" ") }), title: p.label,
      };
    case "reference":
      return { data: all(c("id"), c("time")), text: "", cols: cols({ start: c("time"), end: "-", title: `{${c("title")}}` }), title: p.label };
    case "alert":
      return { data: all("", c("reportedAt")), text: "", cols: cols({ start: c("reportedAt"), end: "-", title: `通報 {${c("report")}}` }), title: p.label };
    case "images": {
      const time = c("acquired");
      return {
        data: { name: "画像", lang: "sql", text: `SELECT * FROM ${t}`, key: c("id"), time },
        text: `SELECT substr(${q(time)}, 1, 10) AS ${q(time)}, COUNT(*) AS "枚数" FROM {DATA} WHERE ${q(time)} IS NOT NULL GROUP BY 1`,
        cols: cols({ start: time, end: "-", title: "画像 {枚数} 枚" }), title: p.label,
      };
    }
    case "obs": {
      const time = c("imageTime");
      return {
        data: { name: "観測記録", lang: "sql", text: `SELECT * FROM ${t}${notDeleted}`, key: "OBJECTID", time },
        text: `SELECT substr(${q(time)}, 1, 10) AS ${q(time)}, COUNT(*) AS "件数" FROM {DATA} WHERE ${q(time)} IS NOT NULL GROUP BY 1`,
        cols: cols({ start: time, end: "-", title: "観測記録 {件数} 件" }), title: p.label,
      };
    }
  }
  return null;
}

/** レイヤーの問い（{DATA} をデータの名前に）。 */
export const presetText = (made: PresetMade, data: string): string => made.text.replaceAll("{DATA}", q(data));
