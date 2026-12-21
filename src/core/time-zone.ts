// 日時の時間帯の直し（QGIS_SKYWATCH の mikage/core/time_zone.py の移植）: 設定ファイルの timeZone・timeZones で、データの
// 日時が本当はどの時間帯の時計で書かれているかを決めた表は、サービスの言う時間帯ではなく、その時間帯の時計として読む。
//
// 2026-12-22 tsudo「Webから画像カタログの検索とか、タイムゾーン変換があるやつ、今ミカゲ経由だけどこれ直接できない？」:
// この直しを MIKAGE（EsriClient.ask の to_service・from_service）しか持っていなかったため、timeZone のある表は MIKAGE 経由で
// 読んでいた。今はこのページが同じ直しをして直接読む（core/direct.ts）。送る条件の `TIMESTAMP '…'` をサービスの時計に、
// 答えの日付の列を本当の時刻に。サービスの時間帯は MIKAGE の答え（serviceTimeZone）か、レイヤーの情報
// （dateFieldsTimeReference）か、UTC。読むだけのページなので、直すのは query だけ。DOM なし。

/** タイムゾーン: 名前と、ある時刻（1970 年からのミリ秒）に UTC より何ミリ秒進んでいるか。 */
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
        if (!Number.isFinite(instant)) return 0;
        const t = Math.floor(instant / 1000) * 1000;
        try {
          const parts = Object.fromEntries(f.formatToParts(new Date(t)).map((p) => [p.type, p.value]));
          const clock = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
          return Number.isFinite(clock) ? clock - t : 0;
        } catch {
          return 0; // Date の範囲の外
        }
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

/** zone の時計の時刻（その時計の年月日時分秒を UTC として読んだミリ秒）が表す時刻。夏時間の切り替えをまたいでも合うように 2 度。 */
export function instantOf(clock: number, zone: TimeZone): number {
  const first = clock - zone.offset(clock);
  const second = clock - zone.offset(first);
  return first === second ? first : clock - zone.offset(second);
}

/** ある時刻の zone の時計（年月日時分秒を UTC として読んだミリ秒）。 */
export const clockOf = (instant: number, zone: TimeZone): number => instant + zone.offset(instant);

/** 表の日時の読み方: 値が本当に書かれている時間帯（data）と、サービスが値を読む時間帯（service）。 */
export interface TimeShift {
  data: TimeZone;
  service: TimeZone;
}

/** サービスの値（ミリ秒）が表す時刻。 */
export const readInstant = (raw: number, shift: TimeShift): number =>
  Number.isFinite(raw) ? instantOf(clockOf(raw, shift.service), shift.data) : raw;

/** 時刻をサービスが持つ値（ミリ秒）に。 */
export const writeInstant = (instant: number, shift: TimeShift): number =>
  Number.isFinite(instant) ? instantOf(clockOf(instant, shift.data), shift.service) : instant;

/** MIKAGE が答えた表の時間帯（mikage/token の zone）: データの時間帯と、設定ファイルの serviceTimeZone（なければ ""）。 */
export interface ZoneNames {
  data: string;
  service: string;
}

/** 表の日時の直し方: 時間帯と、日付の列。 */
export interface LayerTimes {
  shift: TimeShift;
  dates: Set<string>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/** レイヤーがサービスとして日付を読む時間帯: serviceTimeZone、なければレイヤーの dateFieldsTimeReference、なければ UTC。 */
export function serviceZoneOf(layerInfo: unknown, service: TimeZone | null): TimeZone {
  if (service) return service;
  const ref = isRecord(layerInfo) ? layerInfo.dateFieldsTimeReference : null;
  if (isRecord(ref)) return parseTimeZone(ref.timeZoneIANA) ?? parseTimeZone(ref.timeZone) ?? UTC;
  return UTC;
}

/** レイヤーの情報と、その表の時間帯の名前から、日時の直し方（名前が読めなければ null）。 */
export function layerTimes(layerInfo: unknown, names: ZoneNames): LayerTimes | null {
  const data = parseTimeZone(names.data);
  if (!data) return null;
  let service: TimeZone | null = null;
  if (names.service) {
    service = parseTimeZone(names.service);
    if (!service) return null;
  }
  const fields = isRecord(layerInfo) && Array.isArray(layerInfo.fields) ? layerInfo.fields : [];
  const dates = new Set<string>();
  for (const f of fields) if (isRecord(f) && f.type === "esriFieldTypeDate" && typeof f.name === "string") dates.add(f.name);
  return { shift: { data, service: serviceZoneOf(layerInfo, service) }, dates };
}

/** 日時を直す要求か: レイヤー（…/FeatureServer/0・…/MapServer/0・…/ImageServer）の query なら、そのレイヤーの URL。 */
export function zonedQuery(url: string): string | null {
  const m = /^(.*\/(?:FeatureServer|MapServer)\/\d+|.*\/ImageServer)\/query$/i.exec(url.replace(/[?#].*$/, "").replace(/\/+$/, ""));
  return m ? m[1] : null;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

/** 年月日時分秒（UTC として）のミリ秒。ありえない日時（13 月・2 月 30 日など）は null。 */
function clockMs(y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number): number | null {
  if (y < 1 || y > 9999 || mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 59) return null;
  const t = new Date(0);
  t.setUTCFullYear(y, mo - 1, d);
  t.setUTCHours(h, mi, s, ms);
  return t.getUTCMonth() === mo - 1 && t.getUTCDate() === d ? t.getTime() : null;
}

/** 時計の時刻（UTC として）を `yyyy-mm-dd hh:mm:ss(.sss)` に。 */
function clockText(clock: number): string {
  const d = new Date(clock);
  const ms = d.getUTCMilliseconds();
  return `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${ms ? `.${pad(ms, 3)}` : ""}`;
}

const TIMESTAMP = /\bTIMESTAMP\s+'(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?'/gi;

/** 条件の `TIMESTAMP 'yyyy-mm-dd hh:mm:ss'`（時刻、UTC で書いたもの）を、サービスが持つ値に。 */
export function whereToService(where: string, shift: TimeShift): string {
  return where.replace(TIMESTAMP, (all, y: string, mo: string, d: string, h: string, mi: string, s?: string, f?: string) => {
    const clock = clockMs(Number(y), Number(mo), Number(d), Number(h), Number(mi), Number(s ?? 0), f ? Math.round(Number(`0.${f}`) * 1000) : 0);
    return clock === null ? all : `TIMESTAMP '${clockText(writeInstant(clock, shift))}'`;
  });
}

/** query の問いを、日時をサービスが持つ値にして。 */
export function toService(params: Record<string, string>, times: LayerTimes): Record<string, string> {
  return params.where ? { ...params, where: whereToService(params.where, times.shift) } : params;
}

/** 答えの日付の属性（レイヤーと答えの fields が日付と言う列）を、本当の時刻に（answer をその場で直す。直したら true）。 */
export function fromService(answer: unknown, times: LayerTimes): boolean {
  if (!isRecord(answer) || !Array.isArray(answer.features)) return false;
  const dates = new Set(times.dates);
  for (const f of Array.isArray(answer.fields) ? answer.fields : []) {
    if (isRecord(f) && f.type === "esriFieldTypeDate" && typeof f.name === "string") dates.add(f.name);
  }
  if (!dates.size) return false;
  let changed = false;
  for (const feature of answer.features) {
    const a = isRecord(feature) ? feature.attributes : null;
    if (!isRecord(a)) continue;
    for (const name of dates) {
      const v = a[name];
      if (typeof v === "number" && Number.isFinite(v)) {
        a[name] = Math.round(readInstant(v, times.shift));
        changed = true;
      }
    }
  }
  return changed;
}
