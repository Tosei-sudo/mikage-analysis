// ログ分析の 1 行の形と、ログの読み取り（tsudo 2026-12-24「ログ確認するの大変だから、簡易ログ分析ツールを組み込めない？ついでに
// アークサーバーのログも時間的整合と引っ張る感じで」）。MIKAGE の監査ログ（core/audit.py の 1 行 = JSON か CSV）と、ArcGIS Server の
// ログ（管理 API の logMessages か、ログのファイルの <Msg …>）を、同じ形の行にそろえる。DOM なし。

/** 監査ログの行（MIKAGE の窓口 mikage/view/logs/audit か、選んだファイルから）。ms は書かれた時刻。 */
export interface AuditRow {
  ms: number;
  time?: string;
  user?: string;
  computer?: string;
  session?: string;
  seq?: number | string;
  kind?: string;
  action?: string;
  target?: string;
  result?: string;
  count?: number | string | null;
  detail?: Record<string, unknown>;
  error?: string;
}

/** サーバーのログの行（窓口 mikage/view/logs/server か、選んだファイルから）。elapsed はミリ秒。 */
export interface ServerRow {
  ms: number;
  level: string;
  message: string;
  source?: string;
  machine?: string;
  user?: string;
  code?: string;
  request?: string;
  method?: string;
  elapsed?: number;
}

/** サーバーの時計とこの PC の時計の差（サーバーが進んでいれば正。秒）。 */
export interface Offset { seconds: number; within: number; answers: number }

/** 断られた行（監査ログの detail.refused）: 送った数値（列 → 値）と、文字の列の文字数。 */
export interface Refused { id?: unknown; columns: Record<string, number>; chars: Record<string, number>; why: string }

export type Level = "error" | "warn" | "info";
export type Side = "mikage" | "server";

export interface Line {
  key: string;
  side: Side;
  /** 統合データ分析（ブラウザ）のエラー・操作と、その頼みで MIKAGE がしたこと（監査ログの detail.page）。 */
  web: boolean;
  /** そのとき出していた画面と、知らせを出したパネル（ページのエラーだけ）。 */
  screen: string;
  panels: string[];
  /** この PC の時計に直した時刻と、ログに書かれた時刻（ミリ秒）。 */
  at: number;
  raw: number;
  /** 時計の差が分かって直した（または直さなくてよい）。false は差が不明で、書かれたまま。 */
  sure: boolean;
  level: Level;
  /** 出どころ（PC の名前・サーバーのマシンの名前）。 */
  from: string;
  user: string;
  /** サーバーの名前と、サービス（folder/name を小文字で）・その中の番号（"" は不明）。 */
  host: string;
  service: string;
  layer: string;
  url: string;
  /** 何をしたか（監査ログの kind と action）。サーバーの行は ""・メソッド名。 */
  kind: string;
  action: string;
  result: string;
  text: string;
  /** MIKAGE のエラーコード（E305）か、サーバーのログの番号。 */
  code: string;
  /** 失敗した行の数（監査ログ）。 */
  rows: number;
  /** かかった時間（ミリ秒。分からなければ null）。 */
  ms: number | null;
  refused: Refused[];
  /** 記録を省いた断られた行の数。 */
  refusedCut: number;
  /** 同じエラーが続いた回数（60 秒以内の繰り返しは 1 行にまとまっている）。 */
  repeated: number;
  trace: string;
  session: string;
  request: string;
}

const str = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const record = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

// ---- サービス・人の名前 -------------------------------------------------------------------------------

const REST = /\/rest\/services\/((?:[^/?#\s：（）]+\/)*?[^/?#\s：（）]+)\/(?:Feature|Map|GP|Image|VectorTile|Geometry)Server(?:\/(\d+))?/i;
/** サーバーのログの source: Folder/Name.MapServer・Name.MapServer・Name/FeatureServer。 */
const SOURCE = /^((?:[^/]+\/)*[^/]+?)[./](?:Feature|Map|GP|Image|VectorTile|Geometry)Server$/i;

/** URL の頭のサーバーの名前（なければ ""）。 */
export const hostIn = (text: string): string => /https?:\/\/([^/:?#\s]+)/i.exec(text)?.[1].toLowerCase() ?? "";

/** 文の中の ArcGIS のサービスの URL → サービス（小文字）と番号。 */
export function serviceIn(text: string): { service: string; layer: string } {
  const m = REST.exec(text);
  return m ? { service: decode(m[1]).toLowerCase(), layer: m[2] ?? "" } : { service: "", layer: "" };
}
function decode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
/** サーバーのログの出どころ → サービス（小文字。サーバー全体の行（Server・Rest・Admin）は ""）。 */
export function serviceOfSource(source: string): string {
  const m = SOURCE.exec(source.trim());
  return m ? m[1].toLowerCase() : serviceIn(source).service;
}

/** サービスの名前（書かれたとおりの大文字・小文字で、番号も。画面に出す）。 */
export function serviceTitle(l: { side: Side; kind: string; url: string; text: string; service: string; layer: string }): string {
  const name = (l.side === "server" ? SOURCE.exec(l.kind.trim())?.[1] : undefined) ?? decode(REST.exec(`${l.url} ${l.text}`)?.[1] ?? l.service);
  return name && l.layer ? `${name}/${l.layer}` : name;
}

/** 同じ人か（CORP\tsudo・tsudo@CORP・tsudo は同じ）。どちらかが空なら null（分からない）。 */
export function sameUser(a: string, b: string): boolean | null {
  const short = (s: string) => s.trim().toLowerCase().split("\\").at(-1)!.split("@")[0];
  const [x, y] = [short(a), short(b)];
  return x && y ? x === y : null;
}

// ---- 伏せる ------------------------------------------------------------------------------------------

/** トークン・パスワードを伏せる（MIKAGE の core/audit.py の mask と同じ。選んだファイルの行に）。 */
export function mask(text: string): string {
  return text
    .replace(/\b(token|access_token|refresh_token|password|passwd|pwd|secret|api[_-]?key|apikey)=([^&\s"',;]+)/gi, "$1=…")
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/@\s"'<>]+@/gi, "$1")
    .replace(/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, "$1 …");
}

// ---- 監査ログの行 --------------------------------------------------------------------------------------

/** 監査ログの列（CSV の順。MIKAGE の core/audit.py の COLUMNS）。 */
const COLUMNS = ["time", "user", "computer", "session", "seq", "kind", "action", "target", "result", "count", "ids", "detail", "error", "prev"];
export const isClock = (r: AuditRow): boolean => r.kind === "session" && r.action === "clock";
const CODE = /［(E\d{3})］/;
export const codeIn = (text: string): string => CODE.exec(text)?.[1] ?? "";

function refusedOf(value: unknown): Refused[] {
  if (!Array.isArray(value)) return [];
  const numbers = (v: unknown) => Object.fromEntries(Object.entries(record(v)).flatMap(([k, x]) => (num(x) === null ? [] : [[k, num(x)!]])));
  return value.map((v) => ({ id: record(v).id, columns: numbers(record(v).columns), chars: numbers(record(v).chars), why: str(record(v).why) }));
}

/** ページが知らせた操作（公開・計算）: ArcGIS への保存ではない。 */
export const isWebAction = (action: string): boolean => action.startsWith("web-");

export function auditLine(r: AuditRow, key: string): Line {
  const detail = record(r.detail);
  // ページがあとで知らせたもの: 行の時刻は MIKAGE が書いたとき、detail.at がそのことの起きたとき
  const told = Date.parse(str(detail.at));
  const at = Number.isFinite(told) ? told : r.ms;
  const text = str(r.error);
  const url = str(r.target);
  const result = str(r.result) || "ok";
  const place = serviceIn(`${url} ${text}`);
  const failed = result === "error" || result === "failed" || result === "partial";
  return {
    key, side: "mikage", at, raw: at, sure: true, web: Boolean(detail.page), screen: str(detail.screen), panels: Array.isArray(detail.panels) ? detail.panels.map(str) : [],
    level: r.kind === "error" ? (detail.level === "warning" ? "warn" : "error") : failed ? "error" : "info",
    from: str(r.computer), user: str(r.user), ...place, host: place.service ? hostIn(`${url} ${text}`) : "", url, kind: str(r.kind), action: str(r.action), result, text,
    code: str(detail.code) || codeIn(text), rows: failed ? num(detail.failed) ?? num(r.count) ?? (r.kind === "edit" && !isWebAction(str(r.action)) ? 1 : 0) : num(r.count) ?? 0,
    ms: num(detail.ms), refused: r.kind === "edit" ? refusedOf(detail.refused) : [], refusedCut: num(detail.refusedCut) ?? 0,
    repeated: num(detail.repeated) ?? 0, trace: str(detail.traceback), session: str(r.session), request: "",
  };
}

const LEVELS: Record<string, Level> = { SEVERE: "error", ERROR: "error", WARNING: "warn" };

export function serverLine(r: ServerRow, key: string): Line {
  const inText = serviceIn(r.message);
  return {
    key, side: "server", web: false, screen: "", panels: [], at: r.ms, raw: r.ms, sure: true, level: LEVELS[r.level.toUpperCase()] ?? "info", from: str(r.machine), user: str(r.user), host: "",
    service: serviceOfSource(str(r.source)) || inText.service, layer: inText.layer, url: "", kind: str(r.source), action: str(r.method), result: "", text: r.message,
    code: str(r.code), rows: 0, ms: r.elapsed ?? null, refused: [], refusedCut: 0, repeated: 0, trace: "", session: "", request: str(r.request),
  };
}

// ---- 選んだファイル ------------------------------------------------------------------------------------

/** 1 行の CSV（引用符の中の "" は "）。 */
export function csvCells(line: string): string[] {
  const out: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (line[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ",") { out.push(cell); cell = ""; } else cell += c;
  }
  out.push(cell);
  return out;
}

function auditRowOf(line: string): AuditRow | null {
  const t = line.replace(/^\uFEFF/, "").trim();
  if (!t) return null;
  let r: Record<string, unknown>;
  if (t.startsWith("{")) {
    try {
      r = record(JSON.parse(t));
    } catch {
      return null;
    }
  } else {
    const cells = csvCells(t);
    if (cells.length !== COLUMNS.length || cells[0] === "time") return null;
    r = Object.fromEntries(COLUMNS.map((c, i) => [c, cells[i]]));
    try {
      r.detail = r.detail ? JSON.parse(String(r.detail)) : {};
    } catch {
      r.detail = {};
    }
  }
  const ms = Date.parse(str(r.time));
  return Number.isFinite(ms) && r.kind ? { ...(r as unknown as AuditRow), ms } : null;
}

const ENTITY: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescape = (s: string): string => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(lt|gt|amp|quot|apos));/gi, (_m, d, x, n) =>
  (n ? ENTITY[n.toLowerCase()] : String.fromCodePoint(Math.min(0x10ffff, d ? Number(d) : parseInt(x, 16)))));

/** ログのファイルの時刻（2026-12-24T11:28:40,250。サーバーの時刻で、時間帯の印なし）→ ミリ秒。utc は UTC として読む。 */
export function serverTime(text: string, utc: boolean): number | null {
  const m = /^(\d{4})-(\d\d)-(\d\d)[T ](\d\d):(\d\d):(\d\d)(?:[.,](\d{1,3}))?/.exec(text.trim());
  if (!m) return null;
  if (/(Z|[+-]\d\d:?\d\d)$/.test(text.trim())) return Date.parse(text.trim().replace(",", "."));
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const ms = Number((m[7] ?? "0").padEnd(3, "0"));
  return utc ? Date.UTC(y, mo - 1, d, h, mi, s, ms) : new Date(y, mo - 1, d, h, mi, s, ms).getTime();
}

const attributes = (text: string): Record<string, string> =>
  Object.fromEntries([...text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1].toLowerCase(), unescape(m[2] ?? m[3] ?? "")]));

/** ArcGIS Server のログのファイル（<Msg time=… type=…>文</Msg>。書きかけの最後の行・知らない属性は飛ばす）。 */
export function serverRowsOf(text: string, utc = false): ServerRow[] {
  const out: ServerRow[] = [];
  for (const m of text.matchAll(/<Msg\s+([^>]*?)(?:\/>|>([\s\S]*?)<\/Msg>)/g)) {
    const a = attributes(m[1]);
    const ms = serverTime(a.time ?? "", utc);
    if (ms === null) continue;
    const seconds = num(a.elapsed);
    out.push({
      ms, level: (a.type ?? "").toUpperCase(), message: mask(unescape((m[2] ?? "").replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, "$1")).trim()),
      source: a.source, machine: a.machine, user: a.user, code: a.code, request: a.requestid, method: a.methodname,
      ...(seconds === null ? {} : { elapsed: Math.round(seconds * 1000) }),
    });
  }
  return out;
}

/** 管理 API の答えを保存したもの（{"logMessages": […]}）。 */
function messagesOf(text: string): ServerRow[] | null {
  if (!/"logMessages"/.test(text.slice(0, 5000))) return null;
  try {
    const list = record(JSON.parse(text.replace(/^\uFEFF/, ""))).logMessages;
    if (!Array.isArray(list)) return null;
    return list.map(record).flatMap((m) => {
      const ms = num(m.time);
      const seconds = num(m.elapsed);
      return ms === null ? [] : [{
        ms, level: str(m.type).toUpperCase(), message: mask(str(m.message)), source: str(m.source), machine: str(m.machine), user: str(m.user), code: str(m.code),
        request: str(m.requestID), method: str(m.methodName), ...(seconds === null ? {} : { elapsed: Math.round(seconds * 1000) }),
      }];
    });
  } catch {
    return null;
  }
}

/** ファイルの文字（UTF-8 でなければ Shift_JIS）。 */
export function textOf(data: ArrayBuffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  } catch {
    return new TextDecoder("shift_jis").decode(data);
  }
}

export type FileRows = { kind: "server"; rows: ServerRow[] } | { kind: "audit"; rows: AuditRow[] } | { kind: "unknown" };
/** 選んだログのファイルの中身（サーバーのログか、MIKAGE の監査ログか）。utc: サーバーのログの時刻を UTC として読む。 */
export function readLogFile(text: string, utc = false): FileRows {
  const messages = messagesOf(text);
  if (messages) return { kind: "server", rows: messages };
  if (/<Msg\s/.test(text)) return { kind: "server", rows: serverRowsOf(text, utc) };
  const rows = text.split("\n").flatMap((l) => auditRowOf(l) ?? []);
  return rows.length ? { kind: "audit", rows } : { kind: "unknown" };
}
