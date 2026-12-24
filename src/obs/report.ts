// 観測記録の報告書（MIKAGE の mikage/core/obs/report.py をそのまま TypeScript に。設計 A12「報告書として保存」）:
// 期間（と分類・確度）の記録を 1 ページに（概要・分類・活動・確度ごとの数・地図・対象物ごとの流れ・不可範囲・記録・画像）。
// 1 つの HTML（地図は data URL）。印刷すれば PDF。同じ入力で MIKAGE と同じ HTML になるかを tests/compare/report.test.ts で比べる。
// 流れ（対象物ごとの記録の並び・消失と不在）は MIKAGE の core/obs/flows.py（away_ids・flow_of・flows）から、要るところだけ。
// 日時はこのページの時刻の表し方（core/zone: 日本時間か UTC）。MIKAGE はその PC の時刻（比べるテストは TZ=Asia/Tokyo）。
// DOM なし（単体テストが読む）。
import { inkOn, shown, type Marking } from "../core/classification";
import { dayText, valueText } from "../core/zone";

/** 1 件の観測記録（MIKAGE の Observation のうち、報告書が読むもの。時刻はミリ秒）。 */
export interface Obs {
  id: string;
  imageId: string;
  imageName: string;
  imageTime: number | null;
  objectId: string;
  objectName: string;
  /** 種別（分類の道「船舶 > 支援船」）。 */
  kind: string;
  activity: string;
  /** false は消失・不在（不可のときも false）。 */
  present: boolean;
  note: string;
  lon: number;
  lat: number;
  createdAt: number;
  deletedAt: number | null;
  confidence: string;
  recordedBy: string;
  /** 不可の理由（"" は見た）。 */
  unseen: string;
  /** 数量（2 以上。null は 1 つ）。 */
  quantity: number | null;
  /** 1 件の機密区分の名前（"" か なしは表の区分）。 */
  level?: string;
}

/** 不可範囲（MIKAGE の ObsArea のうち、報告書が読むもの）。 */
export interface ObsArea {
  id: string;
  imageId: string;
  imageName: string;
  imageTime: number | null;
  note: string;
  createdAt: number;
  deletedAt: number | null;
  recordedBy: string;
  /** 不可の理由（"" は誤検出: 報告書には出さない）。 */
  unseen: string;
  level?: string;
}

/** 報告書に入れるもの。 */
export interface ReportOptions {
  title: string;
  /** 期間（ミリ秒、両端を含む）。null は開いている。 */
  start: number | null;
  end: number | null;
  /** この分類とその下だけ（"" はすべて）。 */
  kind: string;
  /** この確度以上だけ（段階の名前。"" はすべて、確度のない記録も）。 */
  confidence: string;
  map: boolean;
  flows: boolean;
  areas: boolean;
  records: boolean;
}

export const reportOptions = (patch: Partial<ReportOptions> = {}): ReportOptions => ({
  title: "観測報告", start: null, end: null, kind: "", confidence: "", map: true, flows: true, areas: true, records: false, ...patch,
});

/** 報告書のほかの欄。 */
export interface ReportContext {
  /** 記録の保存先。 */
  store: string;
  /** 作った人。 */
  author: string;
  made: number;
  /** 地図（data URL）。null はなし。 */
  map: string | null;
}

export const GONE = "消失";
export const AWAY = "不在";
const UNSEEN = "不可";
/** これより離れていれば動いた（m）。 */
const MOVE_METRES = 30;
const RADIUS = 6371008.8;

// ---- 分類の道（taxonomy.py の path_of・kind_of・within） -------------------------------------------------

const SPLIT = /\s*[>›＞]\s*/;
export const pathOf = (kind: string): string[] => (kind || "").split(SPLIT).map((s) => s.trim()).filter(Boolean);
export const kindOf = (path: string[]): string => path.join(" > ");
export function within(kind: string, path: string[]): boolean {
  const p = pathOf(kind);
  return path.length <= p.length && path.every((s, i) => p[i] === s);
}

// ---- 言葉（model.py） -------------------------------------------------------------------------------------

/** 偶数への丸め（Python の round）。 */
function roundHalfEven(x: number): number {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
}

/** 記録が残す数量（2 以上の整数、ほかは null）。 */
function keptQuantity(n: unknown): number | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const whole = roundHalfEven(n);
  return whole >= 2 ? whole : null;
}

/** 記録の数（数量、なければ 1。消失・不可は 0）。 */
export const quantityOf = (o: Obs): number => (!o.present || o.unseen ? 0 : keptQuantity(o.quantity) ?? 1);

/** 不可の言葉（「不可（雲）」、理由がなければ「不可」）。 */
export function unseenLabel(reason: string): string {
  const r = (reason || "").trim();
  return r && r !== UNSEEN ? `不可（${r}）` : UNSEEN;
}

export const absentWord = (away: boolean): string => (away ? AWAY : GONE);

/** 記録の言うこと（活動・消失（away なら不在）・不可（雲））。 */
export function stateText(o: Obs, away = false): string {
  if (o.unseen) return unseenLabel(o.unseen);
  return o.present ? o.activity : absentWord(away);
}

// ---- 距離・数の書き方（geo.py） ----------------------------------------------------------------------------

const RAD = Math.PI / 180;

/** 2 点の大円距離（m、haversine。MIKAGE と同じ順で計算）。 */
export function getDistance(a: [number, number], b: [number, number]): number {
  const lat1 = a[1] * RAD;
  const lat2 = b[1] * RAD;
  const dLat = (lat2 - lat1) / 2;
  const dLon = ((b[0] - a[0]) * RAD) / 2;
  const h = Math.sin(dLat) ** 2 + Math.sin(dLon) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * RADIUS * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

export const jsRound = (x: number) => Math.floor(x + 0.5);

/** 「850 m」「1.2 km」「12 km」。 */
export function kmText(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km`;
  return `${jsRound(m)} m`;
}

/** 日時「YYYY-MM-DD HH:MM」（なしは ""）。 */
export const localTime = (t: number | null | undefined): string => (t === null || t === undefined || !Number.isFinite(t) ? "" : valueText(t, true));

// ---- 流れ（flows.py） ------------------------------------------------------------------------------------

/** 流れの中の時刻（画像の撮像日時、なければ作った時刻）。 */
export const timeKey = (o: Obs): number => (o.imageTime !== null ? o.imageTime : o.createdAt);
const byTime = (a: Obs, b: Obs) => timeKey(a) - timeKey(b) || a.createdAt - b.createdAt;

/** 数える記録（消していない）。 */
export const living = (records: Obs[]): Obs[] => records.filter((o) => o.deletedAt === null);

/** 不在の記録の ID（いない記録のうち、見えたあとの最初の 1 件（消失）でないもの。不可は数えない）。 */
export function awayIds(records: Obs[]): Set<string> {
  const things = new Map<string, Obs[]>();
  for (const o of living(records)) {
    if (o.unseen) continue;
    const list = things.get(o.objectId);
    if (list) list.push(o);
    else things.set(o.objectId, [o]);
  }
  const out = new Set<string>();
  for (const rows of things.values()) {
    rows.sort(byTime);
    let seen = false;
    for (const o of rows) {
      if (!o.present && !seen) out.add(o.id);
      seen = o.present;
    }
  }
  return out;
}

/** 流れのひと続き（同じ活動・いない・不可が続く画像）。 */
export interface FlowStep {
  activity: string;
  present: boolean;
  start: number;
  end: number;
  count: number;
  /** 前のひと続きから動いた距離（m。ひと続きの最初の記録で）。 */
  moved: number | null;
  observations: Obs[];
  unseen: string;
  quantity: number;
  /** 不在（消失でない）。present が false で不可でないときだけ。 */
  away: boolean;
}

/** 対象物の流れ。 */
export interface ObjectFlow {
  objectId: string;
  name: string;
  kind: string;
  observations: Obs[];
  first: number;
  last: number;
  /** 見えた画像の数。 */
  seen: number;
  activity: string;
  present: boolean;
  /** 見えた位置をつないだ長さ（m）。 */
  distance: number;
  steps: FlowStep[];
  unseen: string;
  quantity: number;
  away: boolean;
}

const distanceOf = (a: Obs, b: Obs) => getDistance([a.lon, a.lat], [b.lon, b.lat]);

/** 1 つの対象物の流れ（消していない記録。away: もっと多くの記録から決めた不在の ID、null はこの記録から）。 */
export function flowOf(records: Obs[], away: Set<string> | null = null): ObjectFlow {
  const rows = [...records].sort(byTime);
  const last = rows[rows.length - 1];
  const early = away ?? awayIds(rows);
  const steps: FlowStep[] = [];
  let path = 0;
  let previous: Obs | null = null;
  for (const o of rows) {
    const moved = previous !== null && o.present && previous.present ? distanceOf(previous, o) : null;
    if (moved !== null) path += moved;
    const step = steps.length ? steps[steps.length - 1] : null;
    const same = step !== null && step.present === o.present && step.unseen === o.unseen && (!o.present || step.activity === o.activity)
      && step.away === early.has(o.id) && step.quantity === quantityOf(o) && !(moved !== null && moved > MOVE_METRES);
    if (same && step) {
      step.end = timeKey(o);
      step.count += 1;
      step.observations.push(o);
    } else {
      steps.push({
        activity: o.present ? o.activity : "", present: o.present, start: timeKey(o), end: timeKey(o), count: 1, moved: steps.length ? moved : null,
        observations: [o], unseen: o.unseen, quantity: quantityOf(o), away: early.has(o.id),
      });
    }
    if (o.present) previous = o;
  }
  const reversed = [...rows].reverse();
  const named = reversed.find((o) => o.objectName) ?? last;
  const written = reversed.find((o) => o.kind) ?? named;
  let kind = written.kind;
  for (const o of rows) if (within(o.kind, pathOf(kind)) && pathOf(o.kind).length > pathOf(kind).length) kind = o.kind;
  const known = reversed.find((o) => !o.unseen) ?? null;
  return {
    objectId: last.objectId, name: named.objectName || last.objectId, kind: kindOf(pathOf(kind)), observations: rows,
    first: timeKey(rows[0]), last: timeKey(last), seen: rows.filter((o) => o.present).length,
    activity: known ? known.activity : "", present: known ? known.present : true, distance: path, steps, unseen: last.unseen,
    quantity: known ? quantityOf(known) : 1, away: known !== null && early.has(known.id),
  };
}

/** 対象物ごとの流れ（消していない記録から。最後に見たものが先）。 */
export function flows(records: Obs[], away: Set<string> | null = null): ObjectFlow[] {
  const groups = new Map<string, Obs[]>();
  for (const o of living(records)) {
    const list = groups.get(o.objectId);
    if (list) list.push(o);
    else groups.set(o.objectId, [o]);
  }
  const out = [...groups.values()].map((g) => flowOf(g, away));
  return out.sort((a, b) => b.last - a.last || cmp(a.name, b.name));
}

// ---- 選ぶ（report.py の select_for_report） -------------------------------------------------------------

export interface ReportImage {
  id: string;
  name: string;
  time: number | null;
}

export interface ReportSelection {
  records: Obs[];
  flows: ObjectFlow[];
  areas: ObsArea[];
  /** 記録・不可範囲の画像（撮像日時の順）。 */
  images: ReportImage[];
}

/** 文字の順（Python の文字列の比較と同じ: 符号位置の順）。 */
function cmp(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const d = (x[i].codePointAt(0) ?? 0) - (y[i].codePointAt(0) ?? 0);
    if (d) return d;
  }
  return x.length - y.length;
}

const inPeriod = (t: number | null, o: ReportOptions) =>
  (o.start === null || (t !== null && t >= o.start)) && (o.end === null || (t !== null && t <= o.end));

/**
 * 期間・分類・確度の記録（消していないもの）・対象物・不可範囲。消失・不在は渡したすべての記録で決める（期間の前に見えて
 * いれば、期間の中の最初のいない記録は消失）。levels: 確度の段階の名前（確かなものから）。
 */
export function selectForReport(everything: Obs[], areas: ObsArea[], options: ReportOptions, levels: string[]): ReportSelection {
  const kind = pathOf(options.kind);
  const rank = (label: string) => levels.indexOf(label);
  const limit = options.confidence ? rank(options.confidence) : -1;
  const records = living(everything).filter((o) => inPeriod(timeKey(o), options) && (!kind.length || within(o.kind, kind))
    && (limit < 0 || (rank(o.confidence) >= 0 && rank(o.confidence) <= limit)));
  const shown = areas.filter((a) => a.unseen && a.deletedAt === null && inPeriod(a.imageTime !== null ? a.imageTime : a.createdAt, options));
  const images = new Map<string, ReportImage>();
  for (const x of [...records, ...shown]) {
    if (!images.has(x.imageId)) images.set(x.imageId, { id: x.imageId, name: x.imageName || x.imageId, time: x.imageTime });
  }
  const key = (i: ReportImage) => (i.time !== null ? i.time : Infinity);
  return {
    records, flows: flows(records, awayIds(everything)), areas: shown,
    images: [...images.values()].sort((a, b) => (key(a) === key(b) ? cmp(a.name, b.name) : key(a) < key(b) ? -1 : 1)),
  };
}

// ---- HTML（report.py の report_html） ---------------------------------------------------------------------

/** HTML の文字（& < > " を。' はそのまま）。 */
export const escape = (v: unknown): string =>
  (v === null || v === undefined ? "" : String(v)).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function table(head: string[], rows: unknown[][]): string {
  return `<table><thead><tr>${head.map((h) => `<th>${escape(h)}</th>`).join("")}</tr></thead><tbody>`
    + rows.map((r) => `<tr>${r.map((c) => `<td>${escape(c)}</td>`).join("")}</tr>`).join("") + "</tbody></table>";
}

/** 値ごとの数（多い順、同じなら値の順）。 */
function counts(values: string[]): [string, number][] {
  const out = new Map<string, number>();
  for (const v of values) out.set(v, (out.get(v) ?? 0) + 1);
  return [...out.entries()].sort((a, b) => b[1] - a[1] || cmp(a[0], b[0]));
}

/** 報告書の見た目（MIKAGE と同じ）。 */
export const REPORT_STYLE = `body{font:13px/1.55 system-ui,-apple-system,"Segoe UI","Hiragino Sans","Noto Sans JP",sans-serif;color:#111;margin:24px auto;max-width:960px;padding:0 16px}
h1{font-size:22px;margin:0 0 8px}h2{font-size:16px;border-bottom:2px solid #111;padding-bottom:2px;margin:22px 0 8px}h3{font-size:14px;margin:12px 0 2px}h3 small{font-weight:400;color:#555}
dl.meta{display:grid;grid-template-columns:max-content 1fr;gap:2px 12px;margin:0}dl.meta dt{color:#555}dl.meta dd{margin:0}
table{border-collapse:collapse;width:100%;margin:4px 0 8px}th,td{border:1px solid #bbb;padding:2px 6px;text-align:left;vertical-align:top}th{background:#f1f1f1}
.cols{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}.summary{font-size:14px}.note{color:#555;margin:0}
.map img{width:100%;border:1px solid #bbb}.thing{break-inside:avoid}
@media print{body{margin:0;max-width:none}h2{break-after:avoid}tr{break-inside:avoid}}`;

/** 報告書（1 つの HTML。見た目は中に、地図は data URL）。 */
export function reportHtml(selection: ReportSelection, options: ReportOptions, context: ReportContext): string {
  const { records, areas, images, flows: things } = selection;
  const times = records.map(timeKey);
  let period: string;
  if (options.start !== null || options.end !== null) {
    period = `${options.start !== null ? localTime(options.start) : ""} 〜 ${options.end !== null ? localTime(options.end) : ""}`;
  } else if (times.length) {
    period = `${localTime(times.reduce((a, b) => Math.min(a, b)))} 〜 ${localTime(times.reduce((a, b) => Math.max(a, b)))}（記録の期間）`;
  } else {
    period = "—";
  }
  const meta: [string, string][] = [
    ["期間", period],
    ["分類", options.kind ? `${kindOf(pathOf(options.kind))} 以下` : "すべて"],
    ["確度", options.confidence ? `${options.confidence} 以上` : "すべて"],
    ["保存先", context.store],
    ["作成", `${localTime(context.made)}${context.author ? `・${context.author}` : ""}`],
  ];
  const parts: string[] = [`<h1>${escape(options.title || "観測報告")}</h1>`,
    `<dl class="meta">${meta.map(([k, v]) => `<dt>${escape(k)}</dt><dd>${escape(v)}</dd>`).join("")}</dl>`];
  const present = things.filter((f) => f.present);
  const awayCount = things.filter((f) => !f.present && f.away).length;
  const gone = things.length - present.length - awayCount;
  parts.push(`<section><h2>概要</h2><p class="summary">対象物 ${things.length} 件（最新で所在 ${present.length}・消失 ${gone}${awayCount ? `・不在 ${awayCount}` : ""}）・`
    + `記録 ${records.length} 件・画像 ${images.length} 枚${options.areas && areas.length ? `・不可範囲 ${areas.length} 件` : ""}</p>`);
  const byClass = counts(things.map((f) => (pathOf(f.kind)[0] ?? "種別なし")));
  const byActivity = counts(present.map((f) => f.activity || "活動の記録なし"));
  const byConfidence = counts(records.map((o) => o.confidence || "確度なし"));
  parts.push(`<div class="cols">${table(["大分類", "対象物"], byClass)}${table(["最新の活動", "対象物"], byActivity)}${table(["確度", "記録"], byConfidence)}</div></section>`);
  if (options.map && context.map) parts.push(`<section class="map"><h2>位置</h2><img src="${escape(context.map)}" alt="記録の位置" /></section>`);
  if (options.flows && things.length) {
    parts.push("<section><h2>対象物ごとの流れ</h2>");
    for (const f of things) {
      const last = f.observations[f.observations.length - 1];
      const latest = (f.present ? f.activity || "活動の記録なし" : absentWord(f.away)) + (f.unseen ? `（最新の画像では${unseenLabel(f.unseen)}）` : "");
      const line = `${localTime(f.first)} 〜 ${localTime(f.last)}・${f.seen} 画像で確認・移動 ${kmText(f.distance)}・最新: ${latest}${last.confidence ? `（${last.confidence}）` : ""}`;
      const steps = f.steps.map((s) => [
        s.start === s.end ? localTime(s.start) : `${localTime(s.start)} 〜 ${localTime(s.end)}`,
        s.unseen ? unseenLabel(s.unseen) : s.present ? s.activity || "—" : absentWord(s.away), s.count, s.moved !== null && s.moved > 0 ? kmText(s.moved) : "",
      ]);
      parts.push(`<article class="thing"><h3>${escape(f.name)} <small>${escape(f.kind || "種別なし")}・${escape(f.objectId)}</small></h3>`
        + `<p>${escape(line)}</p>${table(["期間", "活動", "画像", "移動"], steps)}</article>`);
    }
    parts.push("</section>");
  }
  if (options.areas && areas.length) {
    const at = (a: ObsArea) => (a.imageTime !== null ? a.imageTime : a.createdAt);
    const rows = [...areas].sort((a, b) => at(a) - at(b)).map((a) => [localTime(a.imageTime), a.imageName || a.imageId, a.unseen, a.note, a.recordedBy || ""]);
    parts.push(`<section><h2>不可範囲</h2><p class="note">雲などで見えなかった範囲（中の対象物は不可）</p>${table(["撮像日時", "画像", "理由", "備考", "記録者"], rows)}</section>`);
  }
  if (options.records && records.length) {
    const away = new Set(things.flatMap((f) => f.steps.filter((s) => s.away).flatMap((s) => s.observations.map((o) => o.id))));
    const rows = [...records].sort((a, b) => timeKey(a) - timeKey(b) || cmp(a.objectName, b.objectName)).map((o) => [
      localTime(o.imageTime), o.objectName, o.kind, stateText(o, away.has(o.id)), o.confidence || "", o.lon.toFixed(5), o.lat.toFixed(5), o.note, o.recordedBy || "",
    ]);
    parts.push(`<section><h2>記録一覧</h2>${table(["撮像日時", "対象物", "種別", "活動", "確度", "経度", "緯度", "備考", "記録者"], rows)}</section>`);
  }
  parts.push(`<section><h2>画像</h2>${table(["撮像日時", "画像", "画像 ID"], images.map((i) => [localTime(i.time) || "日時不明", i.name, i.id]))}</section>`);
  const title = escape(options.title || "観測報告");
  return `<!doctype html>\n<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>\n`
    + `<style>\n${REPORT_STYLE}\n</style></head><body>\n${parts.join("\n")}\n</body></html>\n`;
}

/** 機密区分の見た目（MIKAGE の LEVEL_STYLE と同じ）。 */
const LEVEL_STYLE = `table.paged{width:100%;margin:0;border:0}table.paged>thead>tr>td,table.paged>tbody>tr>td{border:0;padding:0}
.level{text-align:center;padding:0 0 10px;font-size:13px}.level b{display:inline-block;padding:1px 10px;border-radius:3px;-webkit-print-color-adjust:exact;print-color-adjust:exact}`;

/** 報告書のページの頭に機密区分（印刷では各ページの上。MIKAGE の marked_page と同じ）。印のない区分・なしはそのまま。 */
export function markedPage(page: string, level: Marking | null): string {
  if (!shown(level)) return page;
  const mark = `<table class="paged"><thead><tr><td><div class="level"><b style="background:${level.color};color:${inkOn(level)}">${escape(level.name)}</b>`
    + `${level.note ? ` ${escape(level.note)}` : ""}</div></td></tr></thead><tbody><tr><td>\n`;
  const start = "</style></head><body>\n";
  const at = page.indexOf(start);
  const end = page.lastIndexOf("\n</body>");
  return `${page.slice(0, at)}${LEVEL_STYLE}\n${start}${mark}${page.slice(at + start.length, end)}\n</td></tr></tbody></table>${page.slice(end)}`;
}

/** 報告書のファイル名「観測報告_20261025.html」。 */
export function reportFileName(title: string, made: number): string {
  return `${(title || "観測報告").replace(/[\\/:*?"<>|\s]+/g, "_")}_${dayText(made).replace(/-/g, "")}.html`;
}
