// ログ分析の「MIKAGE のバージョン」（tsudo 2026-12-24「誰が今どのバージョンのミカゲを使ってるか知る方法ってあるの？」「ログ分析ツールから
// 見れるようにできる？」）: 人と PC ごとの最後の起動から、バージョンを読み、比べ、言葉にする。DOM なし。
import { valueText, timeText } from "../core/zone";
import type { AuditRow } from "./model";

/** 人と PC ごとの、いちばん後の起動（MIKAGE の窓口 mikage/view/logs/versions の 1 行）。 */
export interface Use {
  user: string;
  computer: string;
  /** QGIS なしで動く処理（定期照合など）の名前。人が使うものは ""。 */
  tool: string;
  /** 起動の行が見つからなければ ""・null。 */
  version: string;
  qgis: string;
  started: number | null;
  /** 最後の行（ミリ秒）。 */
  last: number;
}

/** バージョン: 番号と、後ろに付いた作成日時（0.4.0.20261224093000 の UTC の日時。zip だけで配ったものは番号だけ）。 */
export interface Version { text: string; number: number[]; made: number | null }

export function versionOf(text: string): Version | null {
  const m = /^(\d+(?:\.\d+)*?)(?:\.(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d))?$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(2, 8).map(Number);
  return { text: text.trim(), number: m[1].split(".").map(Number), made: m[2] ? Date.UTC(y, mo - 1, d, h, mi, s) : null };
}

const byNumber = (a: Version, b: Version): number => {
  for (let i = 0; i < Math.max(a.number.length, b.number.length); i++) {
    const n = (a.number[i] ?? 0) - (b.number[i] ?? 0);
    if (n) return n;
  }
  return 0;
};
/** 並べる順（新しいほど大きい。番号が同じなら、日時のないものは日時のあるものの前）。 */
const compare = (a: Version | null, b: Version | null): number =>
  (a && b ? byNumber(a, b) || (a.made ?? -1) - (b.made ?? -1) : Number(Boolean(a)) - Number(Boolean(b)));

export type State = "old" | "unsure" | "latest";
export interface Row extends Use { key: string; parsed: Version | null; state: State; stateText: string; why: string }
export interface Group { version: string; parsed: Version | null; state: State; computers: number; last: number }
export interface Summary { rows: Row[]; groups: Group[]; latest: Version | null; people: number; computers: number; latestComputers: number; oldComputers: number }

function agoText(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return minutes < 60 ? `${minutes} 分` : minutes < 1440 ? `${Math.round(minutes / 60)} 時間` : `${Math.round(minutes / 1440)} 日`;
}

function judge(v: Version | null, latest: Version | null): Pick<Row, "state" | "stateText" | "why"> {
  if (!v || !latest) return { state: "unsure", stateText: "不明", why: "起動の記録なし（残っているログより前から起動したまま）" };
  if (byNumber(v, latest) < 0) return { state: "old", stateText: "古い", why: `いちばん新しい番号は ${latest.number.join(".")}` };
  if (v.made === null) return { state: "unsure", stateText: "新旧不明", why: "作成日時のないバージョン。同じ番号どうしは見分けられない" };
  const behind = (latest.made ?? v.made) - v.made;
  return behind > 0 ? { state: "old", stateText: `古い（最新の ${agoText(behind)}前）`, why: `いちばん新しいバージョンは ${versionText(latest)}` } : { state: "latest", stateText: "最新", why: "読んだログの中でいちばん新しいバージョン" };
}

const ORDER: Record<State, number> = { old: 0, unsure: 1, latest: 2 };
const low = (s: string) => s.trim().toLowerCase();
const count = (list: Use[]) => new Set(list.map((u) => low(u.computer))).size;

/** 一覧と、バージョンごとの台数。古いもの → 新旧の分からないもの → 最新の順（同じなら古いバージョン、後に使った人から）。 */
export function summarize(uses: Use[]): Summary {
  const parsed = new Map(uses.map((u) => [u.version, versionOf(u.version)]));
  const latest = [...parsed.values()].reduce<Version | null>((a, b) => (compare(a, b) >= 0 ? a : b), null);
  const rows = uses.map((u): Row => {
    const v = parsed.get(u.version) ?? null;
    return { ...u, key: [low(u.user), low(u.computer), u.tool].join("\n"), parsed: v, ...judge(v, latest) };
  }).sort((a, b) => ORDER[a.state] - ORDER[b.state] || compare(a.parsed, b.parsed) || b.last - a.last || a.key.localeCompare(b.key));
  const lists = new Map<string, Row[]>();
  for (const r of rows) lists.set(r.version, [...(lists.get(r.version) ?? []), r]);
  const groups = [...lists].map(([version, list]): Group =>
    ({ version, parsed: list[0].parsed, state: list[0].state, computers: count(list), last: Math.max(...list.map((r) => r.last)) }))
    .sort((a, b) => compare(b.parsed, a.parsed) || b.last - a.last);
  return {
    rows, groups, latest, people: new Set(rows.filter((r) => !r.tool).map((r) => low(r.user))).size, computers: count(rows),
    latestComputers: count(rows.filter((r) => r.version === latest?.text)), oldComputers: count(rows.filter((r) => r.state === "old")),
  };
}

/** 選んだファイルの監査ログの行から（since より後に使った人と PC）。起動の行がなければバージョンは ""。 */
export function usesOfRows(rows: AuditRow[], since: number): Use[] {
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const starts = new Map<string, AuditRow>();
  for (const r of rows) if (r.kind === "session" && r.action === "start") starts.set(str(r.session), r);
  const out = new Map<string, Use>();
  for (const r of rows) {
    const start = starts.get(str(r.session));
    const tool = str(start?.detail?.tool);
    const one: Use = { user: str(r.user), computer: str(r.computer), tool, version: str(start?.detail?.plugin), qgis: str(start?.detail?.qgis), started: start?.ms ?? null, last: r.ms };
    keep(out, one);
  }
  return [...out.values()].filter((u) => u.last >= since);
}

function keep(out: Map<string, Use>, one: Use): void {
  const key = [low(one.user), low(one.computer), one.tool].join("\n");
  const had = out.get(key);
  if (!had) return void out.set(key, one);
  const newer = (one.started ?? 0) > (had.started ?? 0) ? one : had;
  out.set(key, { ...newer, last: Math.max(one.last, had.last) });
}

/** MIKAGE が読んだものと、選んだファイルのものを、人と PC ごとに 1 行に（後の起動を取る）。 */
export function mergeUses(...lists: Use[][]): Use[] {
  const out = new Map<string, Use>();
  for (const u of lists.flat()) keep(out, u);
  return [...out.values()];
}

// ---- 言葉 ------------------------------------------------------------------------------------------------

/** バージョンの見せ方: 0.4.0（2026-12-24 18:30）・0.4.0（日時なし）・不明。 */
export const versionText = (v: Version | null, raw = ""): string =>
  (v ? `${v.number.join(".")}（${v.made === null ? "日時なし" : timeText(v.made)}）` : raw || "不明");
/** QGIS のバージョン（3.34.4-Prizren → 3.34.4）。 */
export const qgisText = (text: string): string => text.split("-")[0];

const TOOLS: Record<string, string> = { scheduled_follow: "定期照合", import_observations: "観測記録の取り込み" };
export const toolText = (tool: string): string => TOOLS[tool] ?? tool;

/** 絞り込み: 文字（空白で区切った全部）・古いものだけ・選んだバージョン（null はすべて）。 */
export function pick(rows: Row[], text: string, onlyOld: boolean, version: string | null): Row[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => (!onlyOld || r.state === "old") && (version === null || r.version === version)
    && words.every((w) => [r.user, r.computer, r.version, versionText(r.parsed, r.version), r.stateText, r.qgis, toolText(r.tool)].join("\n").toLowerCase().includes(w)));
}

export const VERSION_COLUMNS = ["USER_NAME", "COMPUTER", "TOOL", "VERSION", "MADE_AT", "STATE", "QGIS", "STARTED_AT", "LAST_AT"];
export const versionRow = (r: Row): unknown[] => {
  const at = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : valueText(ms));
  return [r.user, r.computer, toolText(r.tool), r.version, at(r.parsed?.made), r.stateText, r.qgis, at(r.started), at(r.last)];
};
