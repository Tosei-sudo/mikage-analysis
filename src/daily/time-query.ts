// 日時の条件の書き方（QGIS_SKYWATCH の mikage/core/time_query.py の text_sample・text_at・between_condition と、time_zone.py の
// タイムゾーンの読み方・設定ファイルの timeZones の決まり）。日次の計算の材料で、画像カタログに「その日に撮った画像」を聞く条件を
// MIKAGE とそっくり同じに書く（材料の答えは条件の文で照らし合わせる）。DOM なし。
import { Stopped, type Recorder } from "./recorder";

/** タイムゾーン: 名前と、ある時刻に UTC より何ミリ秒進んでいるか。 */
export interface TimeZone {
  name: string;
  offset: (instant: number) => number;
}

const fixed = (minutes: number): TimeZone => {
  const a = Math.abs(minutes);
  const name = minutes === 0 ? "UTC" : `UTC${minutes < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
  return { name, offset: () => minutes * 60_000 };
};

export const UTC = fixed(0);

/** ArcGIS が書く Windows のタイムゾーンの名前 → IANA。 */
const WINDOWS: Record<string, string> = {
  utc: "UTC", "coordinated universal time": "UTC", "gmt standard time": "Europe/London", "greenwich standard time": "Atlantic/Reykjavik",
  "tokyo standard time": "Asia/Tokyo", "korea standard time": "Asia/Seoul", "china standard time": "Asia/Shanghai",
  "taipei standard time": "Asia/Taipei", "singapore standard time": "Asia/Singapore", "se asia standard time": "Asia/Bangkok",
  "india standard time": "Asia/Kolkata", "arabian standard time": "Asia/Dubai", "w. europe standard time": "Europe/Berlin",
  "romance standard time": "Europe/Paris", "central europe standard time": "Europe/Budapest", "central european standard time": "Europe/Warsaw",
  "e. europe standard time": "Europe/Chisinau", "russian standard time": "Europe/Moscow", "aus eastern standard time": "Australia/Sydney",
  "new zealand standard time": "Pacific/Auckland", "hawaiian standard time": "Pacific/Honolulu", "alaskan standard time": "America/Anchorage",
  "pacific standard time": "America/Los_Angeles", "mountain standard time": "America/Denver", "central standard time": "America/Chicago",
  "eastern standard time": "America/New_York",
};

const iana = new Map<string, TimeZone | null>();

/** IANA の名前のタイムゾーン（ブラウザの Intl で。知らない名前は null）。 */
function ianaZone(name: string): TimeZone | null {
  if (iana.has(name)) return iana.get(name)!;
  let zone: TimeZone | null = null;
  try {
    const f = new Intl.DateTimeFormat("en-US", {
      timeZone: name, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    const key = f.resolvedOptions().timeZone;
    zone = {
      name: key,
      offset: (instant: number) => {
        const t = Math.floor(instant / 1000) * 1000;
        const parts = Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
        const clock = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
        return clock - t;
      },
    };
  } catch {
    zone = null;
  }
  iana.set(name, zone);
  return zone;
}

const OFFSET = /^(?:utc|gmt)?\s*([+-])(\d{1,2})(?::?(\d{2}))?$/i;
const IANA_NAME = /^[A-Za-z][\w+-]*(\/[\w+-]+)*$/;

/** 設定ファイル・サービスのタイムゾーン（Asia/Tokyo・UTC・+09:00・Tokyo Standard Time）。読めなければ null。 */
export function parseTimeZone(value: unknown): TimeZone | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (/^(utc|gmt|z)$/i.test(text)) return UTC;
  const m = OFFSET.exec(text);
  if (m) {
    const minutes = Number(m[2]) * 60 + Number(m[3] ?? 0);
    if (minutes > 14 * 60) return null;
    return fixed(m[1] === "-" ? -minutes : minutes);
  }
  const windows = WINDOWS[text.toLowerCase()];
  if (windows) return windows === "UTC" ? UTC : ianaZone(windows);
  return IANA_NAME.test(text) ? ianaZone(text) : null;
}

/** 設定ファイルの時間帯の決まり（time_zone.time_zones_of）: URL に当てる正規表現とタイムゾーン。 */
interface Rule {
  match: RegExp;
  zone: TimeZone;
}

const SOURCES = ["layers", "imageCatalogs", "observationStores", "detectionOutputs", "aiResultSources", "satelliteCatalogs", "sensorCatalogs",
  "movingFeeds", "stacCatalogs", "gpServices"];

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

function urlsIn(value: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 3) return out;
  if (typeof value === "string") {
    const v = value.trim();
    if (/^(https?|wss?):\/\/./i.test(v) || /^\.{0,2}\/[^/]/.test(v)) out.push(v);
  } else if (Array.isArray(value)) {
    for (const v of value) urlsIn(v, depth + 1, out);
  } else if (isRecord(value)) {
    for (const [k, v] of Object.entries(value)) if (k !== "token") urlsIn(v, depth + 1, out);
  }
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** 設定ファイルの時間帯の決まり（項目の timeZone を先に、そのあと timeZones）。 */
export function zoneRules(raw: Record<string, unknown>): Rule[] {
  const out: Rule[] = [];
  for (const key of SOURCES) {
    const entries = raw[key];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (!isRecord(entry) || !("timeZone" in entry)) continue;
      const zone = parseTimeZone(entry.timeZone);
      if (!zone) continue;
      for (const u of [...new Set(urlsIn(entry))]) {
        const clean = u.replace(/[?#].*$/, "").replace(/\/+$/, "");
        out.push({ match: new RegExp(`^${escape(clean)}(?:[/?#]|$)`, "i"), zone });
      }
    }
  }
  const listed = raw.timeZones;
  if (Array.isArray(listed)) {
    for (const entry of listed) {
      if (!isRecord(entry) || typeof entry.match !== "string" || !entry.match) continue;
      let match: RegExp;
      try {
        match = new RegExp(entry.match, "i");
      } catch {
        continue;
      }
      const zone = parseTimeZone(entry.timeZone);
      if (zone) out.push({ match, zone });
    }
  }
  return out;
}

/** URL の時間帯（決まりのないものは null）。 */
export const zoneFor = (url: string, rules: readonly Rule[]): TimeZone | null => rules.find((r) => r.match.test(url))?.zone ?? null;

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})([T ])(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|z|[+-]\d{2}(?::?\d{2})?)?$/;

/** 日時の文字か（2026-12-20T10:00:00Z・2026-12-20 10:00 など）。 */
export const isDateTimeText = (v: unknown): v is string => typeof v === "string" && DATE_TIME.test(v.trim());

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

function clockText(clock: number, separator: string): string {
  const d = new Date(clock);
  const ms = d.getUTCMilliseconds();
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}${separator}${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${ms ? `.${pad(ms, 3)}` : ""}`;
}

const suffix = (offset: number): string => {
  if (offset === 0) return "Z";
  const minutes = Math.round(Math.abs(offset) / 60_000);
  return `${offset < 0 ? "-" : "+"}${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
};

/** 時刻を、like（その属性の値）と同じ書き方で（zone の時計で。区切り・後ろの印も同じ）。 */
export function writeText(instant: number, zone: TimeZone, like: string): string {
  const m = DATE_TIME.exec(like.trim());
  const text = clockText(instant + zone.offset(instant), m ? m[4] : "T");
  const end = m ? m[9] : undefined;
  if (!end) return text;
  if (end === "Z" || end === "z") return text + end;
  return text + suffix(zone.offset(instant));
}

const SUFFIX = /(Z|z|[+-]\d{2}:?\d{2})$/;

/** 文字の日時の属性と比べる時刻の文字（time_query.text_at）。 */
export function textAt(instant: number, like = "", zone: TimeZone | null = null): string {
  const m = SUFFIX.exec(like || "");
  const z = zone ?? (m ? parseTimeZone(m[1]) : null) ?? UTC;
  let shape = like ? like.replace(/(Z|z|[+-]\d{2}:?\d{2})$/, "") : "2000-01-01T00:00:00";
  shape = shape.replace(/\.\d+$/, "");
  let text = writeText(instant, z, shape);
  if (!/\d{2}:\d{2}:\d{2}$/.test(shape) && text.endsWith(":00")) text = text.slice(0, -3);
  return text;
}

/** `TIMESTAMP 'yyyy-mm-dd hh:mm:ss'`（UTC。MIKAGE の sql.timestamp）。 */
export function timestamp(ms: number): string {
  const d = new Date(ms);
  return `TIMESTAMP '${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}'`;
}

/** name が 2 つの時刻のあいだ（属性の種類ごとの書き方。time_query.between_condition）。 */
export function betweenCondition(name: string, fieldType: string | undefined, start: number, end: number, like = "", zone: TimeZone | null = null): string {
  if (fieldType && /Integer|Double|Single/.test(fieldType)) return `${name} >= ${Math.floor(start)} AND ${name} <= ${Math.ceil(end)}`;
  if (fieldType === "esriFieldTypeString") {
    const lo = textAt(Math.floor(start / 1000) * 1000, like, zone);
    const hi = textAt(Math.floor(end / 1000) * 1000 + 1000, like, zone);
    return `${name} >= '${lo}' AND ${name} < '${hi}'`;
  }
  return `${name} >= ${timestamp(start)} AND ${name} <= ${timestamp(end)}`;
}

/** 文字の日時の属性の値を 1 つ（条件をその書き方で書くため。文字でなければ ""。time_query.text_sample）。 */
export async function textSample(rec: Recorder, url: string, name: string, fieldType: string | undefined, where: string | null): Promise<string> {
  if (fieldType !== "esriFieldTypeString") return "";
  let value: Record<string, unknown>;
  try {
    value = await rec.askQuery(`${url}/query`, {
      where: `${name} IS NOT NULL${where ? ` AND (${where})` : ""}`, outFields: name, returnGeometry: "false", resultRecordCount: "1",
    });
  } catch (e) {
    if (e instanceof Stopped) throw e;
    return "";
  }
  for (const f of (Array.isArray(value.features) ? value.features : []) as { attributes?: Record<string, unknown> }[]) {
    const v = (f.attributes ?? {})[name];
    if (isDateTimeText(v)) return v.trim();
  }
  return "";
}
