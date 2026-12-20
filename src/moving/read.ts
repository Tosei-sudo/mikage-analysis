// 移動体（AIS の船舶・ADS-B の航空機）の読み方: フィードが送るもの → 位置の報告 → 移動体ごとの航跡（A14）。
// ビューア（browser-image-enhancement の image-viewer src/moving.ts）と MIKAGE（core/moving.py）を移したもので、
// 読み方（列の名前の見当・種類の見当・時刻・航跡の補間と保持・movingFeeds の書き方）は同じ（単体テストが MIKAGE と比べる）。
// - メッセージ: JSON のオブジェクト・その配列・GeoJSON（Feature・FeatureCollection の点）・Esri の地物（attributes + geometry。
//   ArcGIS の Stream Service）・キーの下の一覧（features・data・vessels・aircraft・ac…）・OpenSky の states。入れ子は「.」でつなぐ
// - 役割（ID・時刻・緯度・経度・方位・針路・速度・名前・種別）は列の名前で見当（mmsi・icao24・lat・cog・sog…）か、設定ファイルの fields
// - 航跡: 移動体ごとの報告を時刻順に（数の上限あり）。ある時刻の位置は前後の報告から補間
// DOM なし（単体テストが読む）。
import { offsetMs } from "../core/zone";

/** 移動体の列の役割。 */
export type MovingRole = "id" | "time" | "lat" | "lon" | "heading" | "course" | "speed" | "name" | "kind";
export const MOVING_ROLE_LABEL: Record<MovingRole, string> = {
  id: "ID（MMSI・ICAO）", time: "時刻", lat: "緯度", lon: "経度", heading: "船首方位・機首方位", course: "針路（COG）", speed: "速度", name: "名前", kind: "種別",
};
export const MOVING_ROLES = Object.keys(MOVING_ROLE_LABEL) as MovingRole[];

/** 役割ごとの列（入れ子は「.」でつないだ名前: MetaData.MMSI）。 */
export type FieldMap = Partial<Record<MovingRole, string>>;

/** 描き方（船舶・航空機）。 */
export type MovingKind = "ship" | "aircraft";
export const MOVING_KINDS: Record<MovingKind, string> = { ship: "船舶", aircraft: "航空機" };

/** フィードのつなぎ方。 */
export type FeedType = "websocket" | "sse" | "poll" | "esri-stream";
export const FEED_TYPES: Record<FeedType, string> = {
  websocket: "WebSocket", sse: "Server-Sent Events", poll: "ポーリング（GeoJSON・JSON）", "esri-stream": "ArcGIS Stream Service",
};

/** 設定ファイルの movingFeeds の 1 つ。 */
export interface FeedConfig {
  label: string;
  type: FeedType;
  url: string;
  /** 定期取得の間隔（秒）。 */
  interval?: number;
  /** 役割ごとの列（名前での見当より優先）。 */
  fields?: FieldMap;
  kind?: MovingKind;
}

/** 属性の値。 */
export type Primitive = string | number | boolean | null;

/** 位置の報告 1 件。 */
export interface MovingRecord {
  id: string;
  /** 1970 年からのミリ秒。 */
  t: number;
  lon: number;
  lat: number;
  /** 北から時計回りの度（不明は null）。 */
  heading: number | null;
  course: number | null;
  speed: number | null;
  name: string | null;
  kind: string | null;
  /** そのほかの値（「.」でつないだ名前）。 */
  attrs: Record<string, Primitive>;
}

/** 1 つのメッセージから読む報告の上限。 */
export const MAX_RECORDS_PER_MESSAGE = 50_000;
const MAX_ATTRS = 40;
const MAX_TEXT = 200;
const MAX_KEY = 64;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** 一覧がよく入っているキー。 */
const LIST_KEYS = ["features", "data", "items", "records", "vessels", "ships", "aircraft", "ac", "results", "positions", "rows", "list"];
/** OpenSky Network の state vector（位置ごと）。 */
const OPENSKY = ["icao24", "callsign", "origin_country", "time_position", "last_contact", "longitude", "latitude", "baro_altitude", "on_ground", "velocity", "true_track", "vertical_rate", "sensors", "geo_altitude", "squawk", "spi", "position_source"];

function mercatorToLonLat(x: number, y: number): [number, number] {
  const R = 6378137;
  return [((x / R) * 180) / Math.PI, ((2 * Math.atan(Math.exp(y / R)) - Math.PI / 2) * 180) / Math.PI];
}

/** Esri の形（x・y。度か Web メルカトル）か GeoJSON の座標 → 経度・緯度。 */
function pointOf(geometry: unknown): [number, number] | null {
  if (!isRecord(geometry)) return null;
  let x: unknown;
  let y: unknown;
  if (typeof geometry.x === "number" && typeof geometry.y === "number") [x, y] = [geometry.x, geometry.y];
  else if (Array.isArray(geometry.coordinates)) {
    let c: unknown = geometry.coordinates;
    while (Array.isArray(c) && Array.isArray(c[0])) c = c[0];
    if (Array.isArray(c)) [x, y] = c;
  }
  if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const wkid = isRecord(geometry.spatialReference) ? geometry.spatialReference.wkid : undefined;
  if (wkid === 102100 || wkid === 3857 || wkid === 102113 || Math.abs(x) > 180 || Math.abs(y) > 90) return mercatorToLonLat(x, y);
  return [x, y];
}

/** 入れ子を「.」でつないで平らに（3 段まで。配列は除く）。 */
export function flatten(value: Record<string, unknown>, into: Record<string, Primitive> = {}, prefix = "", depth = 0): Record<string, Primitive> {
  for (const [key, v] of Object.entries(value)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (v === null || typeof v === "number" || typeof v === "boolean") into[name] = typeof v === "number" && !Number.isFinite(v) ? null : v;
    else if (typeof v === "string") into[name] = v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) : v;
    else if (isRecord(v) && depth < 3) flatten(v, into, name, depth + 1);
  }
  return into;
}

/** メッセージの中のもの（平らに）。点の形（GeoJSON・Esri）は _lon・_lat に。 */
export function recordsOf(message: unknown, max = MAX_RECORDS_PER_MESSAGE): Record<string, Primitive>[] {
  const out: Record<string, Primitive>[] = [];
  const one = (item: unknown) => {
    if (out.length >= max || !isRecord(item)) return;
    const props = isRecord(item.properties) ? item.properties : isRecord(item.attributes) ? item.attributes : null;
    if (props && (item.type === "Feature" || "geometry" in item || "attributes" in item)) {
      const flat = flatten(props);
      const at = pointOf(item.geometry);
      if (at) [flat._lon, flat._lat] = at;
      if (item.id !== undefined && flat.id === undefined && (typeof item.id === "string" || typeof item.id === "number")) flat.id = item.id;
      out.push(flat);
    } else out.push(flatten(item));
  };
  const list = (items: unknown[]) => {
    for (const item of items) {
      if (out.length >= max) break;
      one(item);
    }
  };
  if (Array.isArray(message)) list(message);
  else if (isRecord(message)) {
    if (message.type === "FeatureCollection" && Array.isArray(message.features)) list(message.features);
    else if (Array.isArray(message.states) && message.states.every(Array.isArray)) {
      for (const s of message.states as unknown[][]) {
        if (out.length >= max) break;
        const o: Record<string, unknown> = {};
        OPENSKY.forEach((k, i) => (o[k] = typeof s[i] === "string" ? (s[i] as string).trim() : s[i]));
        out.push(flatten(o));
      }
    } else {
      const key = LIST_KEYS.find((k) => Array.isArray(message[k]) && (message[k] as unknown[]).some(isRecord));
      if (key) list(message[key] as unknown[]);
      else one(message);
    }
  }
  return out;
}

// ---- 列の役割 ----

/** 役割ごとのよくある名前（よいものから。小文字にして _・-・空白を除いて比べる）。 */
const NAMES: Record<MovingRole, string[]> = {
  id: ["mmsi", "icao24", "icao", "hex", "userid", "trackid", "vesselid", "imo", "id", "uid", "callsign", "flight"],
  time: ["timestamp", "timeutc", "time", "datetime", "basedatetime", "lastcontact", "timeposition", "postime", "ts", "date", "updated", "lastupdate", "receivedat"],
  lat: ["lat", "latitude", "_lat"],
  lon: ["lon", "lng", "long", "longitude", "_lon"],
  heading: ["trueheading", "heading", "hdg", "truehdg", "navheading", "magheading"],
  course: ["cog", "course", "truetrack", "track", "dir", "direction"],
  speed: ["sog", "speed", "velocity", "gs", "groundspeed", "spd"],
  name: ["shipname", "vesselname", "name", "callsign", "flight", "registration", "reg"],
  kind: ["kind", "vesseltype", "shiptype", "aircrafttype", "category", "type", "typecode"],
};

const norm = (key: string) => key.slice(key.lastIndexOf(".") + 1).toLowerCase().replace(/[\s_-]+/g, "") || key;
const nameOf = (key: string) => (key === "_lat" || key === "_lon" ? key : norm(key));

/** 役割ごとの列（名前で見当。given（設定ファイルの fields）が先）。1 つの列は 1 つの役割だけ。 */
export function detectFields(keys: Iterable<string>, given: FieldMap = {}): FieldMap {
  const all = [...new Set(keys)];
  const used = new Set(Object.values(given).filter(Boolean));
  const found: FieldMap = {};
  for (const role of MOVING_ROLES) {
    if (given[role]) {
      found[role] = given[role];
      continue;
    }
    for (const candidate of NAMES[role]) {
      const key = all.find((k) => !used.has(k) && nameOf(k) === candidate);
      if (key) {
        found[role] = key;
        used.add(key);
        break;
      }
    }
  }
  return found;
}

/** 置けるか（ID・緯度・経度の列がある）。 */
export const canPlace = (map: FieldMap): boolean => Boolean(map.id && map.lat && map.lon);

/** 船舶か航空機か（列の名前から。AIS は MMSI、ADS-B は ICAO のアドレス・呼出符号）。 */
export function guessKind(keys: Iterable<string>): MovingKind {
  const names = new Set([...keys].map(nameOf));
  const ship = ["mmsi", "shipname", "vesselname", "sog", "cog", "imo", "shiptype", "vesseltype", "navstat", "navigationalstatus"].some((n) => names.has(n));
  const air = ["icao24", "icao", "hex", "squawk", "baroaltitude", "geoaltitude", "altitude", "altbaro", "flight", "onground"].some((n) => names.has(n));
  return air && !ship ? "aircraft" : "ship";
}

/** 数（数か数の文字。ほかは null）。 */
export function numberOf(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string" && v.trim() !== "" && /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(v.trim())) return Number(v);
  return null;
}

// ---- 時刻 ----

const MIN_YEAR = 1800;
const MAX_YEAR = 2200;
const n = (s: string | undefined) => (s === undefined ? 0 : Number(s));
const fraction = (s: string | undefined) => (s ? Math.round(Number(`0.${s}`) * 1000) : 0);
const validDay = (y: number, mo: number, d: number) => y >= MIN_YEAR && y <= MAX_YEAR && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && new Date(Date.UTC(y, mo - 1, d)).getUTCDate() === d;

/** 時刻の書いていない日時は、画面の時刻の表示（日本時間・UTC）の時計で読む。 */
function local(y: number, mo = 1, d = 1, h = 0, mi = 0, s = 0, ms = 0): number | null {
  if (!validDay(y, mo, d) || h > 24 || mi > 59 || s > 60) return null;
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) - offsetMs();
}

function zoned(y: number, mo: number, d: number, h: number, mi: number, s: number, ms: number, zone: string): number | null {
  if (!validDay(y, mo, d) || h > 24 || mi > 59 || s > 60) return null;
  const utc = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  if (zone === "Z" || zone === "z") return utc;
  const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(zone);
  if (!m) return null;
  const offset = (Number(m[2]) * 60 + Number(m[3] ?? 0)) * (m[1] === "-" ? -1 : 1);
  return utc - offset * 60_000;
}

/** 日時の文字（ISO 8601 など・詰めた形・日本語）→ ミリ秒（ビューアの parseTime の文字の読み方）。 */
export function parseTime(value: string): number | null {
  const text = value.trim();
  if (!text || /^\d{4}$/.test(text)) return null;
  let m = /^(\d{4})([-/.:])(\d{1,2})\2(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|z|[+-]\d{2}:?\d{2}|[+-]\d{2})?$/.exec(text);
  if (m) {
    const [, y, , mo, d, h, mi, s, f, zone] = m;
    return zone ? zoned(n(y), n(mo), n(d), n(h), n(mi), n(s), fraction(f), zone) : local(n(y), n(mo), n(d), n(h), n(mi), n(s), fraction(f));
  }
  if ((m = /^(\d{4})[-/](\d{1,2})$/.exec(text))) return local(n(m[1]), n(m[2]));
  m = /^(\d{4})(\d{2})(\d{2})(?:[T_ ]?(\d{2})(\d{2})(\d{2})?(?:\.(\d+))?)?(Z)?$/.exec(text);
  if (m) {
    const [, y, mo, d, h, mi, s, f, zone] = m;
    return zone ? zoned(n(y), n(mo), n(d), n(h), n(mi), n(s), fraction(f), zone) : local(n(y), n(mo), n(d), n(h), n(mi), n(s), fraction(f));
  }
  m = /^(\d{4})年(\d{1,2})月(?:(\d{1,2})日)?\s*(?:(\d{1,2})[時:](?:(\d{1,2})分?)?(?:(\d{1,2})秒?)?)?$/.exec(text);
  if (m) return local(n(m[1]), n(m[2]), m[3] ? n(m[3]) : 1, n(m[4]), n(m[5]), n(m[6]));
  return null;
}

/**
 * フィードの時刻: 1970 年からのミリ秒か秒の数、または文字（ISO 8601 など）。時差の書いていない文字は UTC
 * （AIS・ADS-B の時刻）。aisstream.io の「… +0000 UTC」も読む。
 */
export function timeOf(v: unknown): number | null {
  const num = numberOf(v);
  if (num !== null) return num > 1e11 ? num : num > 1e8 ? num * 1000 : null;
  if (typeof v !== "string") return null;
  const text = v.trim().replace(/\s*UTC$/i, "");
  if (!text) return null;
  const trimmed = text.replace(/([.,]\d{3})\d+/, "$1");
  const withZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  return (withZone ? null : parseTime(`${trimmed}Z`)) ?? parseTime(trimmed);
}

/** 角度 0〜360 度（AIS の 511 など 360 を超えるものは不明）。 */
function angleOf(v: unknown): number | null {
  const a = numberOf(v);
  return a === null || a < 0 || a > 360 ? null : a % 360;
}

const numberText = (v: number) => (Number.isInteger(v) ? String(v) : String(v));

/** 1 件を位置の報告として（ID か正しい位置がなければ null）。時刻がなければ now。 */
export function readRecord(flat: Record<string, Primitive>, map: FieldMap, now: number): MovingRecord | null {
  const get = (role: MovingRole) => (map[role] ? flat[map[role]!] : undefined);
  const rawId = get("id");
  const id = typeof rawId === "number" ? numberText(rawId) : typeof rawId === "string" ? rawId.trim().slice(0, MAX_KEY) : "";
  if (!id) return null;
  const lat = numberOf(get("lat"));
  const lon = numberOf(get("lon"));
  if (lat === null || lon === null || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  const t = timeOf(get("time")) ?? now;
  const speed = numberOf(get("speed"));
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, MAX_TEXT) : typeof v === "number" ? numberText(v) : null);
  const mapped = new Set(Object.values(map));
  const attrs: Record<string, Primitive> = {};
  let count = 0;
  for (const [k, v] of Object.entries(flat)) {
    if (mapped.has(k) || k === "_lon" || k === "_lat" || k === "geometry") continue;
    if (count++ >= MAX_ATTRS) break;
    attrs[k.slice(0, MAX_KEY)] = v;
  }
  return {
    id, t, lon, lat, heading: angleOf(get("heading")), course: angleOf(get("course")),
    speed: speed !== null && speed >= 0 && speed < 10000 ? speed : null, name: text(get("name")), kind: text(get("kind")), attrs,
  };
}

// ---- 航跡 ----

/** 移動体の位置 1 つ。 */
export interface Fix {
  t: number;
  lon: number;
  lat: number;
  /** 描く向き（方位、なければ針路）。 */
  dir: number | null;
  speed: number | null;
}

/** 移動体と、その位置（古い順）。 */
export interface Track {
  id: string;
  name: string | null;
  kind: string | null;
  /** 最新の報告のそのほかの値と、方位・針路。 */
  attrs: Record<string, Primitive>;
  heading: number | null;
  course: number | null;
  fixes: Fix[];
}

export interface TrackLimits {
  maxObjects: number;
  maxFixesPerTrack: number;
  maxFixes: number;
}
export const DEFAULT_LIMITS: TrackLimits = { maxObjects: 20_000, maxFixesPerTrack: 5_000, maxFixes: 2_000_000 };

/** t 以前の最後の位置の番号（すべて後なら -1）。 */
export function fixIndex(fixes: readonly Fix[], t: number): number {
  let lo = 0;
  let hi = fixes.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (fixes[mid].t <= t) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** 1 つのフィード（か履歴ファイル）の航跡。 */
export class TrackStore {
  readonly tracks = new Map<string, Track>();
  fixCount = 0;
  /** 上限で除いた報告の数。 */
  dropped = 0;

  constructor(readonly limits: TrackLimits = DEFAULT_LIMITS) {}

  /** 報告を足す（上限で除いたら false）。 */
  add(r: MovingRecord): boolean {
    let track = this.tracks.get(r.id);
    if (!track) {
      if (this.tracks.size >= this.limits.maxObjects) return (this.dropped++, false);
      track = { id: r.id, name: null, kind: null, attrs: {}, heading: null, course: null, fixes: [] };
      this.tracks.set(r.id, track);
    }
    const fix: Fix = { t: r.t, lon: r.lon, lat: r.lat, dir: r.heading ?? r.course, speed: r.speed };
    const fixes = track.fixes;
    const i = fixIndex(fixes, r.t);
    if (i >= 0 && fixes[i].t === r.t) fixes[i] = fix;
    else {
      if (this.fixCount >= this.limits.maxFixes) return (this.dropped++, false);
      fixes.splice(i + 1, 0, fix);
      this.fixCount++;
      if (fixes.length > this.limits.maxFixesPerTrack) {
        fixes.shift();
        this.fixCount--;
      }
    }
    // 名前は最新の報告から（遅れて来た古い報告では変えない）
    if (fixes[fixes.length - 1] === fix) {
      if (r.name) track.name = r.name;
      if (r.kind) track.kind = r.kind;
      track.attrs = r.attrs;
      track.heading = r.heading;
      track.course = r.course;
    } else {
      track.name ??= r.name;
      track.kind ??= r.kind;
    }
    return true;
  }

  /** t より前の位置と、位置のなくなった移動体を忘れる。 */
  prune(t: number): void {
    for (const [id, track] of this.tracks) {
      const i = fixIndex(track.fixes, t - 1);
      if (i < 0) continue;
      track.fixes.splice(0, i + 1);
      this.fixCount -= i + 1;
      if (!track.fixes.length) this.tracks.delete(id);
    }
  }

  /** 持っている最初と最後の時刻（空なら null）。 */
  range(): [number, number] | null {
    let min = Infinity;
    let max = -Infinity;
    for (const track of this.tracks.values()) {
      if (!track.fixes.length) continue;
      min = Math.min(min, track.fixes[0].t);
      max = Math.max(max, track.fixes[track.fixes.length - 1].t);
    }
    return min <= max ? [min, max] : null;
  }

  clear(): void {
    this.tracks.clear();
    this.fixCount = 0;
  }
}

/** ある時刻の位置。 */
export interface Position {
  lon: number;
  lat: number;
  dir: number | null;
  speed: number | null;
  /** 止めている位置の報告からの時間（2 つの報告の間は 0: 補間）。 */
  age: number;
  interpolated: boolean;
}

function nearLon(a: number, b: number): number {
  let d = b - a;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return a + d;
}
const wrapLon = (lon: number) => ((((lon + 180) % 360) + 360) % 360) - 180;

function lerpAngle(a: number | null, b: number | null, f: number): number | null {
  if (a === null) return b;
  if (b === null) return a;
  let d = b - a;
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  return (((a + d * f) % 360) + 360) % 360;
}

export interface PositionOptions {
  /** 最後の報告（と長い間の前の報告）に止めておく時間（ミリ秒）。 */
  hold: number;
  /** これより離れた報告はつながない（ミリ秒）。 */
  maxGap?: number;
  /** 最初の報告より前に、その位置に出しておく時間（ミリ秒。0 は出さない）。 */
  lead?: number;
}

/** track の t の位置（報告の間は補間。わからなければ null）。 */
export function positionAt(track: Track, t: number, { hold, maxGap = 6 * 3_600_000, lead = 0 }: PositionOptions): Position | null {
  const fixes = track.fixes;
  if (!fixes.length) return null;
  const i = fixIndex(fixes, t);
  if (i < 0) {
    const first = fixes[0];
    return first.t - t <= lead ? { lon: first.lon, lat: first.lat, dir: first.dir, speed: first.speed, age: 0, interpolated: false } : null;
  }
  const a = fixes[i];
  const b = fixes[i + 1];
  if (a.t === t || !b || b.t - a.t > maxGap) {
    const age = t - a.t;
    if (age > hold) return b && b.t - t <= lead ? { lon: b.lon, lat: b.lat, dir: b.dir, speed: b.speed, age: 0, interpolated: false } : null;
    return { lon: a.lon, lat: a.lat, dir: a.dir, speed: a.speed, age, interpolated: false };
  }
  const f = (t - a.t) / (b.t - a.t);
  const lon = wrapLon(a.lon + (nearLon(a.lon, b.lon) - a.lon) * f);
  const speed = a.speed === null ? b.speed : b.speed === null ? a.speed : a.speed + (b.speed - a.speed) * f;
  return { lon, lat: a.lat + (b.lat - a.lat) * f, dir: lerpAngle(a.dir, b.dir, f), speed, age: 0, interpolated: true };
}

/** from〜to の航跡（経度・緯度。終わりは end。新しいものから max 点まで。日付変更線をまたいでも続ける）。 */
export function trailOf(track: Track, from: number, to: number, end: [number, number] | null, max = 500): [number, number][] {
  const fixes = track.fixes;
  const last = fixIndex(fixes, to);
  let first = fixIndex(fixes, from - 1) + 1;
  first = Math.max(first, last - max + 1);
  const points: [number, number][] = [];
  for (let i = first; i <= last; i++) {
    const f = fixes[i];
    const lon = points.length ? nearLon(points[points.length - 1][0], f.lon) : f.lon;
    points.push([lon, f.lat]);
  }
  if (end) {
    const lon = points.length ? nearLon(points[points.length - 1][0], end[0]) : end[0];
    const tail = points[points.length - 1];
    if (!tail || tail[0] !== lon || tail[1] !== end[1]) points.push([lon, end[1]]);
  }
  return points;
}

// ---- フィード（設定ファイルの movingFeeds） ----

const PROTOCOLS: Record<FeedType, string[]> = { websocket: ["ws:", "wss:"], sse: ["http:", "https:"], poll: ["http:", "https:"], "esri-stream": ["http:", "https:"] };

/** URL の見た目のフィードの種類（ws(s) は WebSocket、…/StreamServer は Stream Service、イベントの流れは SSE、ほかは定期取得）。 */
export function feedTypeOf(url: string): FeedType {
  if (/^wss?:/i.test(url)) return "websocket";
  const path = url.split(/[?#]/, 1)[0];
  if (/\/StreamServer\/?$/i.test(path)) return "esri-stream";
  if (/(^|[/._-])(sse|events?|event-stream)([/._-]|$)/i.test(path)) return "sse";
  return "poll";
}

/** フィードの URL（直すところがあれば投げる。WebSocket は ws・wss、ほかは http・https）。 */
export function feedUrl(text: string, type: FeedType, base?: string): string {
  let url: URL;
  try {
    url = new URL(text.trim(), base);
  } catch {
    throw new Error("URL として読み込み不可");
  }
  if (!PROTOCOLS[type].includes(url.protocol)) throw new Error(`${FEED_TYPES[type]} の URL は ${PROTOCOLS[type].map((p) => p.replace(":", "")).join("・")} で指定`);
  if (url.username || url.password) throw new Error("URL にユーザー名・パスワードは書き込み不可");
  return url.href;
}

/** 問いとフラグメント（トークン）を除いた URL。 */
export const displayUrl = (url: string): string => url.split(/[?#]/, 1)[0];

/** movingFeeds の 1 つ（使えなければ null。理由は problems に）。 */
export function movingFeedOf(value: unknown, problems: string[], index: number): FeedConfig | null {
  const at = `movingFeeds[${index}]`;
  if (!isRecord(value)) return (problems.push(`${at} はオブジェクトで指定`), null);
  const { label, type, url, interval, fields, kind } = value;
  if (typeof type !== "string" || !(type in FEED_TYPES)) return (problems.push(`${at} の type は ${Object.keys(FEED_TYPES).join("・")} のいずれかで指定`), null);
  const feedType = type as FeedType;
  const relative = typeof url === "string" && /^\.{0,2}\//.test(url) && feedType !== "websocket";
  if (typeof url !== "string" || (!relative && !PROTOCOLS[feedType].some((p) => url.toLowerCase().startsWith(`${p}//`)))) {
    return (problems.push(`${at} の url は ${PROTOCOLS[feedType].map((p) => `${p}//`).join("・")} で始まる URL で指定`), null);
  }
  const feed: FeedConfig = { label: typeof label === "string" && label.trim() ? label.trim() : `フィード ${index + 1}`, type: feedType, url };
  if (interval !== undefined) {
    if (typeof interval === "number" && interval >= 1) feed.interval = interval;
    else problems.push(`${at} の interval は 1 以上の秒数で指定`);
  }
  if (fields !== undefined) {
    if (!isRecord(fields)) problems.push(`${at} の fields は役割ごとの属性名のオブジェクトで指定`);
    else {
      const map: FieldMap = {};
      for (const [role, name] of Object.entries(fields)) {
        if (!(role in MOVING_ROLE_LABEL)) problems.push(`${at} の fields.${role} は使用不可の役割（${MOVING_ROLES.join("・")}）`);
        else if (typeof name === "string" && name.trim()) map[role as MovingRole] = name.trim();
        else problems.push(`${at} の fields.${role} は属性名で指定`);
      }
      if (Object.keys(map).length) feed.fields = map;
    }
  }
  if (kind !== undefined) {
    if (kind === "ship" || kind === "aircraft") feed.kind = kind;
    else problems.push(`${at} の kind は ship か aircraft で指定`);
  }
  return feed;
}

/** 設定ファイルの movingFeeds（使えるものだけ。理由は problems に）。 */
export function movingFeedsOf(value: unknown, problems: string[] = []): FeedConfig[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return (problems.push("movingFeeds は配列で指定"), []);
  return value.map((v, i) => movingFeedOf(v, problems, i)).filter((f): f is FeedConfig => f !== null);
}

// ---- 履歴ファイル ----

/** 履歴ファイルから読む行の上限。 */
export const MAX_HISTORY_ROWS = 2_000_000;

/** CSV の文字（UTF-8（BOM あり・なし）、そうでなければ Shift_JIS（日本語の Excel））。 */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("shift_jis").decode(bytes);
  }
}

/** 区切り（1 行目に多いタブ・カンマ・セミコロン。引用符の外）。 */
export function delimiterOf(text: string): string {
  const first = text.split(/\r?\n/, 1)[0].replace(/"[^"]*"/g, "");
  const counts = ["\t", ",", ";"].map((d) => [d, first.split(d).length - 1] as const);
  const [best] = counts.sort((a, b) => b[1] - a[1]);
  return best[1] > 0 ? best[0] : ",";
}

/** CSV の行（RFC 4180。空の行は飛ばす）。 */
export function parseCsv(text: string, delimiter = delimiterOf(text)): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  const end = () => {
    row.push(value);
    value = "";
  };
  for (let i = text.charCodeAt(0) === 0xfeff ? 1 : 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        value += '"';
        i++;
      } else if (c === '"') quoted = false;
      else value += c;
    } else if (c === '"' && value === "") quoted = true;
    else if (c === delimiter) end();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      end();
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else value += c;
  }
  end();
  if (row.length > 1 || row[0] !== "") rows.push(row);
  return rows;
}

/** 履歴ファイルの報告: CSV・TSV（見出しの行と、時刻・位置の列。MarineCadastre の AIS・OpenSky など）か、フィードと同じ GeoJSON・JSON。 */
export function historyRows(bytes: Uint8Array, name: string): Record<string, Primitive>[] {
  if (/\.(csv|tsv|txt)$/i.test(name)) {
    const rows = parseCsv(decodeCsv(bytes));
    const header = (rows.shift() ?? []).map((h, i) => h.trim().slice(0, MAX_KEY) || `列${i + 1}`);
    const out: Record<string, Primitive>[] = [];
    for (const row of rows) {
      if (out.length >= MAX_HISTORY_ROWS) break;
      if (row.length === 1 && !row[0].trim()) continue;
      const o: Record<string, Primitive> = {};
      header.forEach((h, i) => {
        const v = row[i]?.trim() ?? "";
        o[h] = v === "" ? null : v.slice(0, MAX_TEXT);
      });
      out.push(o);
    }
    return out;
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error("CSV か GeoJSON・JSON として読み込み不可");
  }
  return recordsOf(json, MAX_HISTORY_ROWS);
}

/** 時刻の文字（UTC）: 2026-10-17 09:30:00 UTC。 */
export const utcText = (t: number): string => new Date(t).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
