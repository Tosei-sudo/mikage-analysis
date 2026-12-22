// 表を全件読まないための範囲（ダッシュボードのデータ・パネル）。
// 1. 期間（上の欄）で絞っていて、データの日時の列が表の列そのもの（か日付の頭）なら、その期間の行だけ読む（結果は同じ。画像カタログのほかの表も）
// 2. 画像カタログは行が多く増え続けるので、期間も条件もなければ、撮像日時が直近 90 日の画像だけ読む（画面に「直近 90 日」と出す。「すべて読む」で全件）
// どちらもサーバーへ送る条件を足すだけ（plan.ts の prepareReads の narrow）。日の範囲を決めるのは dash/need.ts。DOM なし。
import { msAt } from "../core/zone";
import { type Table } from "./esri-read";
import { type Outputs, type Plan, type TableRead, WHY_ALWAYS, WHY_ROWID, conditioned, day, mentions, outputsOf } from "./plan";
import { fold } from "./text";

const CATALOG = "TBL_IMAGE_CATALOG";
/** 期間も条件もないときに読む日数。 */
export const RECENT_DAYS = 90;

/** 日の範囲（「YYYY-MM-DD」。両端を含む。"" は端なし）。 */
export type DayRange = [string, string];

/** 読みたい範囲。 */
export interface Want {
  /** 期間で絞る日時の列（結果の列の名前。"" は自動 = 撮像日時、"-" はなし）。 */
  time: string;
  /** 期間の中だけ読めばよいとき、その範囲（期間を使わないパネルがあるなどで、期間の外も要るなら null）。 */
  exact: DayRange[] | null;
  /** 1 にできないときに読む範囲（直近 90 日と、決まっている期間など）。 */
  recent: DayRange[];
  /** 直近 90 日の始まり。 */
  low: string;
  /** 「すべて読む」を押した。 */
  whole: boolean;
}

/** 読んだ範囲（undefined はすべて）。 */
export interface Span {
  /** 絞った表の列と、データの日時の列が指す表の列（"" は表の列そのものでない）。 */
  by: string;
  timeBy: string;
  ranges: DayRange[];
  /** 直近の範囲だけ読んだ（画面に出す言葉）。"" は期間の中をすべて読んだ。 */
  recent: string;
}

/** 重なる・続く範囲をまとめ、古い順に並べる。 */
export function merged(ranges: DayRange[]): DayRange[] {
  const out: DayRange[] = [];
  for (const [lo, hi] of [...ranges].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
    const last = out[out.length - 1];
    if (last && (!last[1] || lo <= nextDay(last[1]))) {
      if (last[1] && (!hi || hi > last[1])) last[1] = hi;
    } else out.push([lo, hi]);
  }
  return out;
}

function nextDay(d: string): string {
  const [y, m, n] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, n + 1)).toISOString().slice(0, 10);
}

/** 読んだ範囲 have に、範囲 need がすべて入っているか（have は merged のもの）。 */
export const contains = (have: DayRange[], need: DayRange[]): boolean =>
  need.every(([lo, hi]) => have.some(([a, b]) => a <= lo && (!b || (Boolean(hi) && hi <= b))));

/** 直近の範囲だけ読んだときの言葉（「直近 90 日」「2026-01-01 から」「直近 90 日と期間の中」）。 */
export function recentLabel(ranges: DayRange[], low: string): string {
  if (ranges.length > 1) return `直近 ${RECENT_DAYS} 日と期間の中`;
  const lo = ranges[0]?.[0] ?? "";
  return lo === low ? `直近 ${RECENT_DAYS} 日` : lo ? `${lo} から` : "";
}

/** want の範囲が、読んだもの span（want had で読んだ）に入っているか（入っていなければ読み直す）。 */
export function covered(span: Span | undefined, had: Want, want: Want): boolean {
  if (!span) return true;
  if (want.time !== had.time) return false;
  // 期間の中だけでよく、読んだ列がデータの日時の列なら、範囲が入っていればよい
  if (want.exact && span.timeBy && span.by === span.timeBy) return contains(span.ranges, want.exact);
  if (want.exact && span.timeBy) return false;
  return !want.whole && Boolean(span.recent) && contains(span.ranges, want.recent);
}

const joined = (parts: string[]) => (parts.length > 1 ? parts.map((p) => `(${p})`).join(" OR ") : (parts[0] ?? ""));

/** 期間の範囲の条件（両側に 1 日ずつ広げる: PC の文字は選んだ時刻、サーバーは時点。あとで期間の条件がちょうどに絞る）。 */
export const rangeWhere = (column: string, ranges: DayRange[]): string => joined(ranges.map(([lo, hi]) =>
  [lo ? `${column} >= ${day(lo, -1)}` : "", hi ? `${column} < ${day(hi, 2)}` : ""].filter(Boolean).join(" AND ")));

/** その日の始まり（選んだ時刻の 0 時）の時点。 */
function startOf(d: string, days = 0): string {
  const [y, m, n] = d.split("-").map(Number);
  return `TIMESTAMP '${new Date(msAt(y, m, n + days)).toISOString().slice(0, 19).replace("T", " ")}'`;
}

/** 直近の範囲の条件（選んだ時刻の日の始まり・終わりちょうど）。 */
export const recentWhere = (column: string, ranges: DayRange[]): string => joined(ranges.map(([lo, hi]) =>
  [lo ? `${column} >= ${startOf(lo)}` : "", hi ? `${column} < ${startOf(hi, 1)}` : ""].filter(Boolean).join(" AND ")));

const isDate = (type: string | undefined) => (type ?? "").toLowerCase() === "esrifieldtypedate";

/** 画像カタログの撮像日時の列（日時の型でなければ ""）。 */
export function acquiredOf(table: Table, fields: { name?: unknown; type?: unknown }[]): string {
  const role = table.kind === CATALOG ? table.roles.acquired : "";
  if (!role) return "";
  const f = fields.find((x) => typeof x.name === "string" && x.name.toLowerCase() === role.toLowerCase());
  return f && isDate(String(f.type ?? "")) ? String(f.name) : "";
}

/** 空かどうかだけの条件（ほとんどの行が残るので、絞ったことにしない）。 */
const NULL_ONLY = /^\(*(NOT )?[^\s()]+ IS (NOT )?NULL\)*$/;

/** SQL の計画に足した範囲。 */
export interface Narrowed {
  /** 自動の日時の列（結果の列の名前。"" は値からの見当に任せる）。 */
  time: string;
  /** 足した範囲。計画を立てたあと（サーバーが条件を受け付けなければ、足した範囲も外れる）。 */
  span(): Span | undefined;
}

/** prepareReads の narrow に渡すもの: 範囲 want を、画像カタログ（期間の中だけでよければ、日時の列のある表）の送る条件に足す。 */
export function narrower(sql: string, want: Want): { narrow: (plan: Plan | null, reads: TableRead[]) => void; result: Narrowed } {
  let span: Span | undefined;
  let held: TableRead[] = [];
  const result: Narrowed = { time: "", span: () => (held.some((r) => !r.refused) ? span : undefined) };
  const narrow = (plan: Plan | null, reads: TableRead[]) => {
    const esri = reads.filter((r) => r.reader === null && r.info);
    const catalogs = esri.filter((r) => r.table.kind === CATALOG);
    if (!catalogs.length && !(want.exact && want.time && want.time !== "-")) return;
    const outputs: Outputs | null = reads.every((r) => r.columns.length) ? outputsOf(sql, reads.map((r) => ({ name: r.table.name, columns: r.columns }))) : null;
    if (catalogs.length === 1 && outputs) {
      const [only] = catalogs;
      const acquired = acquiredOf(only.table, only.info!.fields);
      const own = [...outputs.values()].filter((o) => o && acquired && o[1] === only.table.name && fold(o[2]) === fold(acquired));
      result.time = (own.find((o) => !o![3]) ?? own[0])?.[0] ?? "";
    }
    const name = want.time === "-" ? "" : want.time || result.time;
    const from = name ? outputs?.get(fold(name)) : null;
    const timed = from ? esri.find((r) => r.table.name === from[1] && r.whole !== WHY_ROWID) : undefined;
    const field = from && timed ? timed.fields.get(from[2].toLowerCase()) : undefined;
    const timeBy = field && isDate(field[1]) ? field[0] : "";
    const recent = want.whole ? [] : catalogs.flatMap((r): [TableRead, string][] => {
      const acquired = acquiredOf(r.table, r.info!.fields);
      return !acquired || r.keys.length || r.pushed.some((p) => !NULL_ONLY.test(p)) || dated(sql, plan, r, acquired) ? [] : [[r, acquired]];
    });
    // 期間の中だけ。ほかの表の日時で絞るのは、直近だけにする画像カタログがないとき（読んだ範囲は 1 つだけ覚える）
    if (want.exact && timed && timeBy && !recent.some(([r]) => r !== timed)) {
      timed.pushed.push(rangeWhere(timeBy, want.exact));
      held = [timed];
      span = { by: timeBy, timeBy, ranges: want.exact, recent: "" };
      return;
    }
    for (const [r, acquired] of recent) {
      r.pushed.push(recentWhere(acquired, want.recent));
      held.push(r);
      span = { by: acquired, timeBy: r === timed ? timeBy : "", ranges: want.recent, recent: recentLabel(want.recent, want.low) };
    }
  };
  return { narrow, result };
}

/** SPARQL（表をそのまま読む）: 画像カタログの表に足す条件と、足した範囲。撮像日時を FILTER で絞る問いは、書いたとおりに答えるので足さない。 */
export function sparqlNarrower(text: string, attributes: Set<string>, want: Want): { narrow: (t: Table, info: { fields: Record<string, unknown>[] }) => string; span: () => Span | undefined } {
  let span: Span | undefined;
  return {
    span: () => span,
    narrow: (t, info) => {
      const acquired = want.whole ? "" : acquiredOf(t, info.fields);
      if (!acquired || (/\bFILTER\b/i.test(text) && attributes.has(acquired.toUpperCase()))) return "";
      span = { by: acquired, timeBy: "", ranges: want.recent, recent: recentLabel(want.recent, want.low) };
      return recentWhere(acquired, want.recent);
    },
  };
}

/** SQL に、サーバーへ送れなかった撮像日時の条件があるか（あれば直近だけにしない: 書いた条件のとおりに答える）。 */
function dated(sql: string, plan: Plan | null, r: TableRead, acquired: string): boolean {
  if (!plan) return conditioned(sql, acquired);
  return [...r.kept, ...(plan.kept.get("") ?? [])].some(([text, why, columns]) => why !== WHY_ALWAYS && (mentions(text, acquired) || columns?.includes(fold(acquired))));
}
