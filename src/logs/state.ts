// ログ分析のタブの状態: 期間とログの選択、読み取り（新しい日から 1 日ずつ）、突き合わせ、選んだまとめと失敗。
// 読んだログは、このページのメモリの中だけ（ブラウザには残さない。CLAUDE.md）。
import { computed, signal } from "@preact/signals-react";
import { usedTables, type Used } from "../core/classification";
import { msAt, msOfText, partsOf, timeText } from "../core/zone";
import { tables } from "../ui/sql/state";
import * as api from "./api";
import { build, type AuditInput, type Built, type Failure, type Group, type ServerInput } from "./match";
import { hostIn, isClock, readLogFile, textOf, type AuditRow, type Line, type ServerRow } from "./model";
import * as uptime from "./uptime-state";
import { mergeUses, summarize, usesOfRows, type Summary, type Use } from "./versions";

const DAY = 86_400_000;

export type Period = "hour" | "today" | "yesterday" | "week" | "custom";
export const PERIODS: [Period, string][] = [["hour", "直近 1 時間"], ["today", "今日"], ["yesterday", "昨日から"], ["week", "直近 7 日"], ["custom", "期間を指定"]];
export const LEVELS: [string, string][] = [["SEVERE", "エラーのみ"], ["WARNING", "警告とエラー"], ["INFO", "情報を含む"]];

/** 出しているもの: 失敗の原因か、MIKAGE のバージョンか、稼働状況（アドレスが #logs/uptime ならはじめから）。 */
export type Screen = "causes" | "versions" | "uptime";
const UPTIME_HASH = "#logs/uptime";
export const screen = signal<Screen>(typeof location !== "undefined" && location.hash === UPTIME_HASH ? "uptime" : "causes");
/** この画面のアドレス。 */
export const ownHash = (): string => (screen.peek() === "uptime" ? UPTIME_HASH : "#logs");

export const start = signal<api.Start | null>(null);
export const startError = signal("");
export const period = signal<Period>("today");
/** 「期間を指定」の始めと終わり（YYYY-MM-DDTHH:MM。選んだ時刻の表示で）。 */
export const fromText = signal("");
export const toText = signal("");
export const useHere = signal(true);
export const useShared = signal(true);
/** 読まないサーバー（url）。 */
export const skipped = signal<ReadonlySet<string>>(new Set());
export const serverLevel = signal("WARNING");
export const withOk = signal(false);

export const loading = signal("");
export const error = signal("");
/** 読んだ期間と時刻。 */
export const read = signal<{ from: number; to: number; at: number } | null>(null);
const audits = signal<AuditInput[]>([]);
const servers = signal<ServerInput[]>([]);
export const problems = signal<string[]>([]);

export interface Chosen { file: File; kind: "audit" | "server"; audit: AuditRow[]; server: ServerRow[] }
/** 選んだログのファイル。utc: サーバーのログの時刻を UTC として読む。 */
export const files = signal<Chosen[]>([]);
export const filesUtc = signal(false);

export const group = signal("");
export const failure = signal("");

// ---- 突き合わせ ------------------------------------------------------------------------------------------

const inside = (ms: number, r: { from: number; to: number } | null, room = 0) => !r || (ms >= r.from - room && ms <= r.to + room);

/** この PC から見たサーバーの時計の差（名前 → 秒）。サーバーのログの答えにあるもの、なければこの PC の監査ログに記録したもの。 */
export const ahead = computed<Record<string, number>>(() => {
  const here = (start.value?.computer ?? "").toLowerCase();
  const out: Record<string, number> = {};
  const lines = audits.value.flatMap((a) => a.clocks).filter((r) => (r.computer ?? "").toLowerCase() === here).sort((a, b) => a.ms - b.ms);
  for (const r of lines) for (const [h, s] of Object.entries((r.detail?.offsets ?? {}) as Record<string, unknown>)) if (typeof s === "number") out[h] = s;
  for (const s of servers.value) if (s.host && s.offset) out[s.host] = s.offset.seconds;
  return out;
});

const clean = (url: string) => url.replace(/\/+$/, "").toLowerCase();
const tableNames = computed(() => new Map(tables.value.filter((t) => t.url).map((t) => [clean(t.url), t.name])));
const codes = computed(() => new Map((start.value?.codes ?? []).map((c) => [c.code, c])));

export const built = computed<Built>(() => {
  const names = tableNames.value;
  const r = read.value;
  const own = files.value;
  return build({
    audits: [...audits.value, ...own.filter((f) => f.kind === "audit").map((f) => ({ rows: f.audit.filter((x) => inside(x.ms, r)), clocks: f.audit.filter(isClock) }))],
    // サーバーの時計の差の分は、直してから期間の外になることがある
    servers: [...servers.value, ...own.filter((f) => f.kind === "server").map((f) => ({ rows: f.server.filter((x) => inside(x.ms, r, 600_000)), host: "", offset: null }))],
    computer: start.value?.computer ?? "", ahead: ahead.value, codes: codes.value, tableOf: (url) => names.get(clean(url)) ?? "",
  });
});
/** 選んだファイルの行のうち、期間の外で出していないもの。 */
export const outside = computed(() => files.value.reduce((n, f) => n + [...f.audit, ...f.server].filter((x) => !inside(x.ms, read.value, f.kind === "server" ? 600_000 : 0)).length, 0));

export const shownGroup = computed<Group | null>(() => built.value.groups.find((g) => g.key === group.value) ?? null);
/** 選んだ失敗（サーバーの行・続いた知らせを選んだときは、その失敗）。 */
export const shownFailure = computed<Failure | null>(() => {
  const b = built.value;
  const key = failure.value;
  return b.failures.get(b.owner.get(key) ?? b.echo.get(key) ?? key) ?? null;
});

export function pickGroup(g: Group): void {
  group.value = g.key;
  failure.value = g.failures.at(-1)?.line.key ?? "";
}
export function pickLine(l: Line): void {
  failure.value = l.key;
  const f = shownFailure.peek();
  const g = f && built.peek().groups.find((x) => x.failures.includes(f));
  if (g) group.value = g.key;
}

// ---- 読み取り --------------------------------------------------------------------------------------------

/** 選んだ期間（ミリ秒）。直せない指定は null。 */
export function range(now = Date.now()): { from: number; to: number } | null {
  const p = partsOf(now);
  const midnight = msAt(p.year, p.month, p.day);
  switch (period.peek()) {
    case "hour": return { from: now - 3_600_000, to: now };
    case "today": return { from: midnight, to: now };
    case "yesterday": return { from: midnight - DAY, to: now };
    case "week": return { from: now - 7 * DAY, to: now };
    case "custom": {
      const [from, to] = [msOfText(fromText.peek()), msOfText(toText.peek())];
      return from !== null && to !== null && from < to ? { from, to } : null;
    }
  }
}

let turn = 0;
/** 期間は 92 日まで（1 日ずつ聞くので、それより長いと終わらない）。 */
const LONGEST = 92 * DAY;

export async function load(): Promise<void> {
  const s = start.peek();
  if (!s) return void await open();
  const mine = ++turn;
  const r = range();
  readFrom.causes = sourcesNow();
  error.value = !r ? "期間の開始日時と終了日時を入力（開始は終了より前）" : r.to - r.from > LONGEST ? "期間が上限を超過（92 日まで）" : "";
  if (!r || error.peek()) return;
  const live = () => mine === turn;
  read.value = { ...r, at: Date.now() };
  audits.value = [];
  servers.value = [];
  problems.value = [];
  const said = new Set<string>();
  const tell = (text: string) => { if (text && live() && !said.has(text)) { said.add(text); problems.value = [...said]; } };
  const list = api.pieces(r.from, r.to);
  const sources: { name: string; one: (from: number, to: number) => Promise<boolean> }[] = [];
  const audit = (where: "here" | "shared", name: string) => ({
    name, one: async (from: number, to: number) => {
      const a = await api.audit(where, from, to, withOk.peek());
      if (!live()) return false;
      audits.value = [...audits.peek(), { rows: a.rows, clocks: a.clocks }];
      a.problems.forEach(tell);
      if (a.cut) tell(`${name}: 行が多いため、新しいもののみ取得（期間を短くすると残りも取得可能）`);
      return true;
    },
  });
  if (useHere.peek() && s.here) sources.push(audit("here", "この PC の監査ログ"));
  if (useShared.peek() && s.shared) sources.push(audit("shared", "共有フォルダの監査ログ"));
  for (const site of s.sites.filter((x) => !skipped.peek().has(x.url))) {
    const host = hostIn(site.url);
    sources.push({
      name: site.name, one: async (from, to) => {
        const a = await api.server(site.url, from, to, serverLevel.peek());
        if (!live()) return false;
        servers.value = [...servers.peek(), { rows: a.rows, host, offset: a.offset }];
        if (a.cut) tell(`${site.name}: 行が多いため、新しいもののみ取得（期間を短くすると残りも取得可能）`);
        // 断られたら、ほかの日も同じ
        if (a.problem) tell(`${site.name} のログ: ${a.problem}`);
        return !a.problem;
      },
    });
  }
  let done = 0;
  const all = sources.length * list.length;
  const show = () => { if (live()) loading.value = `読み取り中… ${done} / ${all}`; };
  show();
  await Promise.all(sources.map(async (x) => {
    for (const [i, [from, to]] of list.entries()) {
      let more = false;
      try {
        more = live() && await x.one(from, to);
      } catch (e) {
        tell(`${x.name}: ${(e as Error).message}`);
      }
      done += more ? 1 : list.length - i;
      show();
      if (!more) return;
    }
  }));
  if (live()) loading.value = "";
}
export function stop(): void {
  turn++;
  loading.value = "";
}

/** はじめて出したとき（と、つなぎ直したとき）: 何が読めるかを聞いて、読む。 */
export async function open(): Promise<void> {
  startError.value = "";
  try {
    start.value = await api.start();
  } catch (e) {
    startError.value = (e as Error).message;
    return;
  }
  if (screen.peek() === "uptime" && !start.peek()?.uptime) {
    startError.value = "設定ファイルに稼働の確認の設定なし（uptime）";
    screen.value = "causes";
  }
  await reload();
}

// ---- MIKAGE のバージョン -----------------------------------------------------------------------------------

export const DAYS: [string, string][] = [["7", "直近 7 日"], ["30", "直近 30 日"], ["90", "直近 90 日"]];
export const days = signal("30");
const uses = signal<Use[]>([]);
/** 読んだ期間の始めと、読んだ時刻。 */
export const usesRead = signal<{ from: number; at: number } | null>(null);
export const usesBusy = signal(false);
export const usesProblems = signal<string[]>([]);
export const versions = computed<Summary>(() => {
  const since = usesRead.value?.from ?? 0;
  return summarize(mergeUses(uses.value, ...files.value.filter((f) => f.kind === "audit").map((f) => usesOfRows(f.audit, since))));
});

/** この画面を読んだときの、読むログの選択（変わっていたら、出したときに読み直す）。 */
const readFrom: Record<Exclude<Screen, "uptime">, string> = { causes: "", versions: "" };
const sourcesNow = () => `${useHere.peek()} ${useShared.peek()}`;

let usesTurn = 0;
export async function loadVersions(): Promise<void> {
  const s = start.peek();
  if (!s) return void await open();
  const mine = ++usesTurn;
  const now = Date.now();
  const from = now - Number(days.peek()) * DAY;
  readFrom.versions = sourcesNow();
  usesBusy.value = true;
  usesProblems.value = [];
  try {
    const got = await api.versions(from, useHere.peek() && s.here, useShared.peek() && Boolean(s.shared));
    if (mine !== usesTurn) return;
    uses.value = got.rows;
    usesProblems.value = got.problems;
  } catch (e) {
    if (mine !== usesTurn) return;
    uses.value = [];
    usesProblems.value = [(e as Error).message];
  }
  usesRead.value = { from, at: now };
  usesBusy.value = false;
}

/** 出している画面を読む。 */
export async function reload(): Promise<void> {
  if (screen.peek() === "uptime") return start.peek() ? void await uptime.load() : open();
  return screen.peek() === "versions" ? loadVersions() : load();
}
/** 画面を切り替える（まだ読んでいないか、読むログの選択が変わっていれば読む。稼働状況は出すたび）。 */
export function show(next: Screen): void {
  screen.value = next;
  if (location.hash.startsWith("#logs")) history.replaceState(null, "", ownHash());
  if (next === "uptime" || readFrom[next] !== sourcesNow()) void reload();
}
/** 「失敗の原因」を、決めた期間で（稼働状況の「この時間のログ」）。 */
export function showLogs(r: { from: number; to: number }): void {
  const text = (ms: number) => timeText(ms).replace(" ", "T").slice(0, 16);
  fromText.value = text(r.from);
  toText.value = text(r.to + 59_999);
  period.value = "custom";
  readFrom.causes = "";
  show("causes");
}

export async function addFiles(list: readonly File[]): Promise<string[]> {
  const bad: string[] = [];
  const out: Chosen[] = [];
  for (const file of list) {
    const got = readLogFile(textOf(await file.arrayBuffer()), filesUtc.peek());
    if (got.kind === "unknown") bad.push(file.name);
    else out.push({ file, kind: got.kind, audit: got.kind === "audit" ? got.rows : [], server: got.kind === "server" ? got.rows : [] });
  }
  files.value = [...files.peek().filter((f) => !out.some((x) => x.file.name === f.file.name)), ...out];
  return bad;
}
/** ファイルの時刻の読み方を変えて、読み直す。 */
export async function readFilesAs(utc: boolean): Promise<void> {
  filesUtc.value = utc;
  await addFiles(files.peek().map((f) => f.file));
}

// ---- 保存するとき ------------------------------------------------------------------------------------------

/** 行の表（失敗のまとめの表の名前、なければサービス）。 */
export const tableOfLine = (l: Line): string => built.peek().failures.get(l.key)?.table ?? (l.url ? tableNames.peek().get(clean(l.url)) ?? "" : "");
/** 保存・コピーする行に出る表（機密区分の印のため。表の分からない行は既定の区分）。 */
export const usedOf = (lines: Line[]): Used => usedTables(new Set(["LOGS", ...lines.map(tableOfLine).filter((t) => /^\w+$/.test(t))]));
