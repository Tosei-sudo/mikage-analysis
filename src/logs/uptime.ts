// ログ分析の「稼働状況」（tsudo 2026-12-30）: 確かめる PC（MIKAGE の scheduled_watch.py）が共有フォルダに残した状態と出来事の形と言葉。DOM なし。
import { timeText } from "../core/zone";

/** 停止・注意・正常・判定なし（上限の設定がない）。出来事には、知らせを止めた作業も。 */
export type Level = "stop" | "note" | "ok" | "none";
export type IncidentLevel = Level | "work";
export const LEVEL_WORD: Record<IncidentLevel, string> = { stop: "停止", note: "注意", ok: "正常", none: "判定なし", work: "作業" };

/** 確かめるもの 1 つの今の状態。band は直前 24 時間の [始め, 終わり, 状態]（間が空いた所は、確かめていない時間）。 */
export interface Item {
  id: string;
  group: string;
  name: string;
  place: string;
  level: Level;
  since: number;
  value: string;
  /** まだ決めていないとき（「1 回目の失敗。2 回続くと停止」）。 */
  waiting: string;
  title: string;
  why: string;
  affects: string;
  hints: string;
  log: string;
  band: [number, number, Level][];
}
/** 停止・注意の始まりから終わりまで（to が null は続いている）。work は「知らせを止める」の間。 */
export interface Incident {
  id: string;
  level: IncidentLevel;
  from: number;
  to: number | null;
  until: number | null;
  title: string;
  why: string;
  affects: string;
  hints: string;
  targets: { id: string; name: string }[];
  mail: { stop: number | null; back: number | null };
  /** 停止のチケットの番号（"" はまだない・作らない）。 */
  ticket: string;
  /** だれにも知らせないもの（知らせを止めている間に終わった・作業）。 */
  quiet: boolean;
  /** 対象がなくなって終わったもの（設定ファイルから外した）。 */
  gone: boolean | null;
  by: string | null;
}
export interface Mute { id: string; from: number; until: number; by: string; title: string }
/** mikage/view/logs/uptime の答え（MIKAGE の core/uptime/board.py）。at は最後の確認（null はまだない）。 */
export interface Board {
  now: number;
  folder: string;
  summaryAt: string;
  at: number | null;
  pc: string;
  minutes: number | null;
  /** 最後の確認が古い（確かめる PC かタスクが止まっている）。 */
  old: boolean;
  mail: boolean;
  mute: Mute | null;
  groups: { key: string; label: string; items: Item[] }[];
  incidents: Incident[];
}

const MINUTE = 60_000;
const DAY = 86_400_000;

/** 「1 時間 30 分」「3 日 2 時間」。 */
export function lasted(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / MINUTE));
  const [days, hours, rest] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), minutes % 60];
  if (days) return `${days} 日${hours ? ` ${hours} 時間` : ""}`;
  return hours ? `${hours} 時間${rest ? ` ${rest} 分` : ""}` : `${rest} 分`;
}
/** 今日なら 08:55、ほかの日は 12-29 21:10。 */
export function when(ms: number, now: number): string {
  const [text, today] = [timeText(ms), timeText(now)];
  return text.slice(0, 10) === today.slice(0, 10) ? text.slice(11) : text.slice(5);
}

export const itemsOf = (b: Board): Item[] => b.groups.flatMap((g) => g.items);
export function counts(b: Board): Record<Level, number> {
  const out: Record<Level, number> = { stop: 0, note: 0, ok: 0, none: 0 };
  for (const i of itemsOf(b)) out[i.level]++;
  return out;
}

/** 帯の 1 つ（左からの位置と幅は %）。 */
export interface Part { left: number; width: number; level: Level; text: string }
/** 直前 24 時間の帯。 */
export function parts(item: Item, now: number): Part[] {
  const start = now - DAY;
  return item.band.map(([from, to, level]) => ({
    left: ((from - start) / DAY) * 100, width: ((to - from) / DAY) * 100, level, text: `${when(from, now)} 〜 ${to >= now - MINUTE ? "今" : when(to, now)} ${LEVEL_WORD[level]}`,
  }));
}
/** 帯を読み上げる言葉（停止・注意の時間だけ）。 */
export function bandText(item: Item, now: number): string {
  const bad = parts(item, now).filter((p) => p.level === "stop" || p.level === "note").map((p) => p.text);
  return bad.length ? `直前 24 時間: ${bad.join("、")}` : "直前 24 時間に停止・注意なし";
}

/** 続いた時間（一覧）。 */
export function spanWord(i: Incident, now: number): string {
  if (i.to === null) return i.level === "work" && i.until !== null ? `${when(i.until, now)} まで` : `続いている（${lasted(now - i.from)}）`;
  const long = lasted(i.to - i.from);
  if (i.gone) return `${long}（確認の対象から外れた）`;
  return i.level === "stop" ? `${long}で復旧` : long;
}
/** 右の欄の「08:55 から 1 時間 30 分」。 */
export const sinceWord = (from: number, to: number | null, now: number): string =>
  (to === null ? `${when(from, now)} から ${lasted(now - from)}` : `${when(from, now)} 〜 ${when(to, now)}（${lasted(to - from)}）`);

/** だれに、いつ知らせたか（停止は、チケットも）。 */
export function toldLines(i: Incident, b: Board): string[] {
  if (i.level === "work") return ["この間の停止と復旧はメールなし（確認と記録は続行）"];
  if (i.level === "note") return [b.mail ? `平日 ${b.summaryAt} の朝のまとめに掲載` : NO_MAIL];
  return [...mailLines(i, b), ...(i.ticket ? [`チケット ${i.ticket}`] : [])];
}
function mailLines(i: Incident, b: Board): string[] {
  const out = [i.mail.stop && `${when(i.mail.stop, b.now)} 停止をメール`, i.mail.back && `${when(i.mail.back, b.now)} 復旧をメール`].filter((x): x is string => Boolean(x));
  if (out.length) return out;
  if (!b.mail) return [NO_MAIL];
  return [i.quiet || b.mute ? "知らせを止めていたため、メールなし" : "メールは未送信（次の確認で送信）"];
}
/** 「チケット」の画面のアドレス。 */
export const ticketHash = (no: string): string => `#tickets/${encodeURIComponent(no)}`;
const NO_MAIL = "メールの設定（notices.mail）がないため、記録だけ";
/** 一覧の「知らせ」。 */
export function toldWord(i: Incident, b: Board): string {
  if (i.level === "work") return "なし";
  if (i.level === "note") return b.mail ? "朝のまとめ" : "なし";
  return i.mail.stop ? `${when(i.mail.stop, b.now)} メール` : i.mail.back ? `${when(i.mail.back, b.now)} メール` : "なし";
}

/** この対象の、続いている出来事。 */
export const ongoingOf = (b: Board, item: Item): Incident | null =>
  b.incidents.find((i) => i.to === null && i.level === item.level && i.targets.some((t) => t.id === item.id)) ?? null;
/** はじめに選ぶもの: 停止、なければ注意。 */
export function firstBad(b: Board): Item | null {
  const all = itemsOf(b);
  return all.find((i) => i.level === "stop") ?? all.find((i) => i.level === "note") ?? null;
}

/** 「この時間のログ」の期間: 始まりの 10 分前から、終わり（続いていれば今）の 10 分後まで。長いものは始まりから 1 日。 */
export function logPeriod(from: number, to: number | null, now: number): { from: number; to: number } {
  const end = Math.min(to ?? now, from + DAY);
  return { from: from - 10 * MINUTE, to: Math.min(end + 10 * MINUTE, Math.max(now, from)) };
}
