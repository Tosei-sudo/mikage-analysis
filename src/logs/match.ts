// 時計の差を直して 1 つの時間に並べ、失敗した保存とサーバーの行を結び、原因ごとにまとめる。DOM なし。
//
// - 時刻の基準はこの PC の時計。サーバーの行は、MIKAGE が応答の Date から測った差（offset）で直す。ほかの PC の監査ログは、
//   その PC が記録したサーバーとの差（監査ログの session の clock）と、この PC の差を比べて直す。
// - 結ぶ決まり: 失敗の時間の範囲（かかった時間 + 余裕）に入る行のうち、サービスも人も食い違わず、サービス・表の名前・人・
//   データベースの番号のどれかが合うもの。サーバーの 1 行は、失敗 1 つにだけ付ける（合うものから、はじめは 1 つずつ）。
import { causeOf, type Cause, type CodeText } from "./causes";
import { type AuditRow, type Line, type Offset, type ServerRow, auditLine, isClock, isWebAction, sameUser, serverLine, serviceTitle } from "./model";

export interface AuditInput { rows: AuditRow[]; clocks: AuditRow[] }
/** host: サーバーの名前（ファイルから読んだ行は ""）。 */
export interface ServerInput { rows: ServerRow[]; host: string; offset: Offset | null }
export interface Inputs {
  audits: AuditInput[];
  servers: ServerInput[];
  /** この PC の名前と、この PC から見たサーバーの時計の差（名前 → 秒）。 */
  computer: string;
  ahead: Record<string, number>;
  codes: ReadonlyMap<string, CodeText>;
  /** 監査ログの URL → 表の名前（設定ファイルから。なければ ""）。 */
  tableOf?: (url: string) => string;
}

export interface Failure {
  line: Line;
  cause: Cause;
  /** 結んだサーバーの行（時刻順）と、決め手（サービス・人・時刻の差の言葉）。 */
  server: Line[];
  because: string[];
  table: string;
}

export interface Group {
  key: string;
  cause: Cause;
  table: string;
  failures: Failure[];
  /** 回数（同じエラーの繰り返しを含む）・断られた行の数。 */
  times: number;
  rows: number;
  people: string[];
  first: number;
  last: number;
  /** 結んだサーバーの行の数。 */
  server: number;
  /** MIKAGE の記録がなく、サーバーのログだけにある。 */
  serverOnly: boolean;
}

export interface Built {
  /** すべての行（時刻順）。 */
  lines: Line[];
  failures: Map<string, Failure>;
  groups: Group[];
  /** サーバーの行 → 結んだ失敗の行。 */
  owner: Map<string, string>;
  /** 保存の失敗に続いて出た同じ失敗の知らせ（画面・ログのメッセージ）→ その保存の行。 */
  echo: Map<string, string>;
}

// ---- 時刻をそろえる ------------------------------------------------------------------------------------

type Clocks = { bySession: Map<string, Record<string, number>>; byComputer: Map<string, { ms: number; offsets: Record<string, number> }[]> };

function clocksOf(audits: AuditInput[]): Clocks {
  const out: Clocks = { bySession: new Map(), byComputer: new Map() };
  for (const r of audits.flatMap((a) => [...a.clocks, ...a.rows.filter(isClock)]).sort((a, b) => a.ms - b.ms)) {
    const raw = (r.detail?.offsets ?? {}) as Record<string, unknown>;
    const offsets = Object.fromEntries(Object.entries(raw).filter((x): x is [string, number] => typeof x[1] === "number"));
    if (r.session) out.bySession.set(r.session, { ...out.bySession.get(r.session), ...offsets });
    const name = (r.computer ?? "").toLowerCase();
    out.byComputer.set(name, [...(out.byComputer.get(name) ?? []), { ms: r.ms, offsets }]);
  }
  return out;
}

/** ほかの PC の時計を、この PC に直す秒（足す）。どのサーバーでも比べられなければ null。 */
function shiftOf(r: AuditRow, clocks: Clocks, ahead: Record<string, number>): number | null {
  const near = clocks.byComputer.get((r.computer ?? "").toLowerCase());
  const theirs = clocks.bySession.get(r.session ?? "") ?? near?.reduce((a, b) => (Math.abs(b.ms - r.ms) < Math.abs(a.ms - r.ms) ? b : a)).offsets;
  if (!theirs) return null;
  const both = Object.keys(theirs).filter((h) => h in ahead);
  return both.length ? both.reduce((s, h) => s + theirs[h] - ahead[h], 0) / both.length : null;
}

// ---- 結ぶ ----------------------------------------------------------------------------------------------

/** かかった時間が分からない失敗（この版より前の記録）は、この時間まで前の行を見る。 */
const UNKNOWN_MS = 30_000;
/** 時計の差が分かるときと、分からないときの余裕。 */
const SLACK = 3_000;
const SLACK_UNSURE = 90_000;
/** 保存の失敗の知らせとみなす時間。 */
const ECHO_BEFORE = 2_000;
const ECHO_AFTER = 15_000;

/** 並んだ行の、時刻が t 以上の最初の番号。 */
function lowerBound(lines: Line[], t: number): number {
  let [a, b] = [0, lines.length];
  while (a < b) {
    const m = (a + b) >> 1;
    if (lines[m].at < t) a = m + 1; else b = m;
  }
  return a;
}

const isFailure = (l: Line) => l.side === "mikage" && l.level !== "info";
const isSave = (l: Line) => l.kind === "edit" && !isWebAction(l.action);
/** 保存・データベースのエラーの文（apply edits などの操作の名前も）。 */
const TROUBLE = /ORA-\d|DBMS|\bSDE\b|(apply|add|update|delete).?(edits|features)/i;

/** 失敗とサーバーの行の合い具合（合わなければ null）。 */
function fit(f: Line, s: Line, table: string): { score: number; because: string[] } | null {
  const because: string[] = [];
  let score = 0;
  if (f.host && s.host && f.host !== s.host) return null;
  if (f.service && s.service) {
    if (f.service !== s.service) return null;
    score += 4;
    because.push("同じサービス");
  }
  const person = sameUser(f.user, s.user);
  if (person === false) return null;
  if (person) { score += 2; because.push("同じ人"); }
  if (table && new RegExp(`(^|[^A-Z0-9_])${table.replace(/[^\w]/g, "\\$&")}([^A-Z0-9_]|$)`, "i").test(s.text)) { score += 3; because.push("文に表の名前あり"); }
  if (isSave(f) && TROUBLE.test(s.text)) { score += 1; because.push("保存・データベースのエラー"); }
  return score ? { score, because } : null;
}

const gap = (f: Line, s: Line): number => {
  const from = f.at - (f.ms ?? 0);
  return s.at < from ? from - s.at : s.at > f.at ? s.at - f.at : 0;
};
const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} 秒`;

function matched(failures: Line[], server: Line[], tables: Map<string, string>): { byFailure: Map<string, Line[]>; because: Map<string, string[]>; owner: Map<string, string> } {
  const pairs: { f: Line; s: Line; score: number; because: string[]; near: number }[] = [];
  for (const f of failures) {
    if (!f.service && !isSave(f)) continue; // サーバーと関係のない失敗（ファイル・設定など）
    const from = f.at - (f.ms ?? UNKNOWN_MS);
    for (let i = lowerBound(server, from - SLACK_UNSURE); i < server.length && server[i].at <= f.at + SLACK_UNSURE; i++) {
      const s = server[i];
      const room = f.sure && s.sure ? SLACK : SLACK_UNSURE;
      if (s.level === "info" || s.at < from - room || s.at > f.at + room) continue;
      const x = fit(f, s, tables.get(f.key) ?? "");
      // 保存のほうを優先（同じ失敗の画面の知らせより）
      if (x) pairs.push({ f, s, ...x, score: x.score + (isSave(f) ? 0.5 : 0), near: gap(f, s) });
    }
  }
  pairs.sort((a, b) => b.score - a.score || a.near - b.near || a.f.at - b.f.at);
  const byFailure = new Map<string, Line[]>();
  const because = new Map<string, string[]>();
  const owner = new Map<string, string>();
  // はじめに 1 つずつ（続けて断られた保存に、1 行ずつ渡るように）、残りはいちばん合う失敗に
  for (const first of [true, false]) {
    for (const p of pairs) {
      if (owner.has(p.s.key) || (first && byFailure.has(p.f.key))) continue;
      owner.set(p.s.key, p.f.key);
      byFailure.set(p.f.key, [...(byFailure.get(p.f.key) ?? []), p.s]);
      if (!because.has(p.f.key)) because.set(p.f.key, [...p.because, p.near >= 50 ? `時刻の差 ${seconds(p.near)}` : isSave(p.f) ? "保存中の時刻" : "同じ時刻"]);
    }
  }
  // 同じ要求（requestID）のほかの行も
  const byRequest = new Map<string, Line[]>();
  for (const s of server) if (s.request) byRequest.set(s.request, [...(byRequest.get(s.request) ?? []), s]);
  for (const [f, list] of byFailure) {
    for (const s of [...list]) for (const other of byRequest.get(s.request) ?? []) {
      if (owner.has(other.key)) continue;
      owner.set(other.key, f);
      list.push(other);
    }
    list.sort((a, b) => a.at - b.at);
  }
  return { byFailure, because, owner };
}

/** 保存の失敗のすぐあとに、同じ QGIS の画面・ログに出た同じ失敗の知らせ。 */
function echoes(failures: Line[]): Map<string, string> {
  const out = new Map<string, string>();
  // サーバーへの書き込みそのもの（まとめて取り込んだ結果の行などは、続いた知らせのほう）
  const sent = (l: Line) => isSave(l) && /^https?:/i.test(l.url);
  const saves = failures.filter(sent);
  for (const l of failures) {
    if (sent(l) || !l.session) continue;
    const f = saves.findLast((s) => s.session === l.session && l.at >= s.at - ECHO_BEFORE && l.at <= s.at + ECHO_AFTER
      && ((s.text.length > 3 && l.text.includes(s.text.slice(0, 60))) || (l.code !== "" && l.code === s.code) || /受け付けない|を拒否|保存に失敗|保存できな/.test(l.text)));
    if (f) out.set(l.key, f.key);
  }
  return out;
}

// ---- まとめ --------------------------------------------------------------------------------------------

export function build(input: Inputs): Built {
  const clocks = clocksOf(input.audits);
  const here = input.computer.toLowerCase();
  const mikage: Line[] = [];
  const seen = new Set<string>();
  let n = 0;
  for (const r of input.audits.flatMap((a) => a.rows)) {
    // この PC のログと、共有フォルダに送った同じ行
    const same = r.session ? `${r.session}/${r.seq ?? ""}/${r.ms}` : `#${n++}`;
    if (seen.has(same) || isClock(r)) continue;
    seen.add(same);
    const l = auditLine(r, `m:${same}`);
    if ((r.computer ?? "").toLowerCase() !== here) {
      const shift = shiftOf(r, clocks, input.ahead);
      if (shift === null) l.sure = false;
      else l.at = l.raw + Math.round(shift * 1000);
    }
    mikage.push(l);
  }
  const server: Line[] = [];
  for (const s of input.servers) {
    // ファイルの行はどのサーバーのものか書いていない: マシンの名前か、サーバーが 1 つだけならその差で
    for (const r of s.rows) {
      const hosts = Object.keys(input.ahead);
      const host = s.host || hosts.find((h) => h.split(".")[0] === (r.machine ?? "").toLowerCase().split(".")[0]) || (hosts.length === 1 ? hosts[0] : "");
      const ahead = s.offset?.seconds ?? input.ahead[host];
      const key = `s:${s.host}/${r.request ?? ""}/${r.ms}/${r.machine ?? ""}/${r.code ?? ""}/${r.message.slice(0, 80)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const l = { ...serverLine(r, key), host: s.host };
      if (ahead === undefined) l.sure = false;
      else l.at = l.raw - Math.round(ahead * 1000);
      server.push(l);
    }
  }
  const byTime = (a: Line, b: Line) => a.at - b.at || a.raw - b.raw;
  server.sort(byTime);
  mikage.sort(byTime);
  const failing = mikage.filter(isFailure);
  const tables = new Map(failing.map((l) => [l.key, (l.url && input.tableOf?.(l.url)) || ""]));
  const echo = echoes(failing);
  const own = failing.filter((l) => !echo.has(l.key));
  const { byFailure, because, owner } = matched(own, server, tables);

  const failures = new Map<string, Failure>();
  const groups = new Map<string, Group>();
  const add = (f: Failure, serverOnly: boolean) => {
    failures.set(f.line.key, f);
    const key = `${f.cause.id}|${f.table}|${serverOnly ? "s" : ""}`;
    const g = groups.get(key) ?? { key, cause: f.cause, table: f.table, failures: [], times: 0, rows: 0, people: [], first: f.line.at, last: f.line.at, server: 0, serverOnly };
    g.failures.push(f);
    g.times += Math.max(1, f.line.repeated);
    g.rows += isSave(f.line) ? f.line.rows : 0;
    if (f.line.user && !g.people.includes(f.line.user)) g.people.push(f.line.user);
    g.first = Math.min(g.first, f.line.at);
    g.last = Math.max(g.last, f.line.at);
    g.server += f.server.length;
    // 列を名指しした文があれば、それをまとめの原因に
    if (f.cause.column && !g.cause.column) g.cause = f.cause;
    groups.set(key, g);
  };
  for (const l of own) {
    const lines = byFailure.get(l.key) ?? [];
    add({ line: l, server: lines, because: because.get(l.key) ?? [], cause: causeOf(l, lines.map((s) => s.text), input.codes),
      table: tables.get(l.key) || serviceTitle(l) }, false);
  }
  // MIKAGE の記録と結べなかったサーバーのエラーのうち、原因の分かるもの（ほかの PC の監査ログが読めないときなど）
  for (const s of server) {
    if (s.level === "info" || owner.has(s.key)) continue;
    const cause = causeOf(s, [], new Map());
    if (cause.id.startsWith("text:")) continue;
    add({ line: s, server: [], because: [], cause, table: /\b(TBL_[A-Z0-9_]+)/i.exec(s.text)?.[1].toUpperCase() ?? serviceTitle(s) }, true);
  }
  return {
    lines: [...mikage, ...server].sort(byTime), failures, owner, echo,
    groups: [...groups.values()].sort((a, b) => Number(a.serverOnly) - Number(b.serverOnly) || b.times - a.times || b.last - a.last),
  };
}
