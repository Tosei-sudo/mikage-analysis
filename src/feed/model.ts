import { clockText, timeText as zoneTimeText, valueText } from "../core/zone";
// 新着画像の画面の決まり（画面の部品なし。単体のテストで確かめる）。
// 検索・既読・保存は MIKAGE がする（QGIS_SKYWATCH の mikage/core/feed.py）。ページは見せる・選ぶ・頼むだけ。

/**
 * 期間: 直近 n 日・日時（始め・終わりとも "2026-12-01" か "2026-12-01 10:00"。日付だけなら終日、空なら端なし）・指定なし。
 * 時刻は MIKAGE の「時刻の表示」（日本時間・UTC）で読む（MIKAGE の core/catalog/query.py の local_time）。
 */
export type Period = { kind: "days"; days: number } | { kind: "dates"; from: string; to: string } | { kind: "none" };

/** MIKAGE の持つ範囲の種類（MIKAGE が検索のたびに形を読む）。 */
export type ChosenKind = "saved" | "region" | "interest" | "list" | "layer";
export const CHOSEN_KINDS: ChosenKind[] = ["saved", "region", "interest", "list", "layer"];

/**
 * 範囲: 右の地図（「この条件で表示」を押したときの範囲、経緯度）・描いた範囲・MIKAGE の持つ範囲
 * （保存した範囲・共有の関心地域・個人の関心地域・地点・管理番号リスト・QGIS のレイヤー）・指定なし。
 */
export type Area =
  | { kind: "map"; box?: [number, number, number, number] }
  | { kind: "drawn"; rings: number[][][] }
  | { kind: Exclude<ChosenKind, "layer">; id: string; name?: string }
  | { kind: "layer"; id: string; name?: string; selectedOnly?: boolean }
  | { kind: "none" };

/** 地図に出す形（経緯度。点の範囲は points、線は paths）。box: 大きすぎて外枠だけ。 */
export interface Shape {
  rings?: number[][][];
  paths?: number[][][];
  points?: number[][];
  box?: boolean;
}

export interface Conditions {
  catalog: string;
  area: Area;
  acquired: Period;
  registered: Period;
  sensors: string[];
  keyword: string;
  maxAngle?: number;
  azimuthFrom?: number;
  azimuthTo?: number;
}

/** ページの表示の選び方（MIKAGE が最後の条件と一緒に覚える）。 */
export interface Choices {
  unreadOnly: boolean;
  closePrevious: boolean;
  notify: boolean;
}

export interface Saved {
  name: string;
  conditions: Conditions;
  interval: number;
  updated: number;
}

export interface Last {
  conditions: Conditions;
  interval: number;
  name: string;
  choices: Choices;
}

export interface CatalogEntry {
  label: string;
  kind: string;
  /** 条件に使える役割と見出し（acquired・registered・sensor・angle・azimuth）。 */
  roles: Record<string, string>;
  keyword: string[];
  files: boolean;
  withoutFiles: boolean;
}

export interface Region {
  id: string;
  name: string;
  category: string;
}

/** 範囲の欄で選べるもの（MIKAGE が答える）。null はこの設定では使えない種類。 */
export interface AreaChoices {
  saved: { id: string; name: string; parts: number; saved: string }[] | null;
  region: Region[] | null;
  interest: { id: string; name: string; point: boolean; color: string }[] | null;
  list: { id: string; name: string; count: number; share: string }[] | null;
  layer: { id: string; name: string; geometry: "polygon" | "line" | "point"; selected: number }[] | null;
  /** まだ読んでいる種類（少しして聞き直す）。 */
  pending: ChosenKind[];
  failures: Partial<Record<ChosenKind, string>>;
  labels: Record<ChosenKind, string>;
}

export const NO_AREA_CHOICES: AreaChoices = {
  saved: null, region: null, interest: null, list: null, layer: null, pending: [], failures: {},
  labels: { saved: "保存した範囲", region: "共有の関心地域", interest: "個人の関心地域・地点", list: "管理番号リスト", layer: "レイヤー" },
};

export interface FeedState {
  problem: string;
  catalogs: CatalogEntry[];
  saved: Saved[];
  last: Last | null;
  areas: AreaChoices;
  intervals: number[];
  defaultInterval: number;
  observations: boolean;
  maxImages: number;
}

/** カードの頭（検索の答え）。 */
export interface Head {
  key: string;
  id: string;
  catalog: string;
  acquired: number | null;
  registered: number | null;
  sensor: string;
  rows: [string, string][];
  footprint: number[][][] | null;
  files: boolean;
  thumb: boolean;
  details: boolean;
  read: boolean;
  /** 観測記録の件数（保存先がなければ null）。 */
  records: number | null;
}

export interface Line {
  text: string;
  color: string | null;
}

export interface Details {
  key: string;
  files?: { names: string[]; more?: boolean; problem?: string };
  sections: { heading: string; lines: Line[] }[];
  pending: boolean;
}

export interface SearchResult {
  images: Head[];
  notes: string[];
  at: number;
  area: Shape | null;
  conditions: Conditions;
  catalog: string;
}

/** 画面のカード: 頭と、この画面を開いてから入ったか（「新着 hh:mm」）。 */
export interface Card extends Head {
  /** 2 回目からの更新で入った時刻（はじめからあったものは null）。 */
  arrived: number | null;
}

export const DEFAULT_CHOICES: Choices = { unreadOnly: false, closePrevious: true, notify: false };

/** はじめの条件（最初のカタログ・範囲なし・撮像日時は直近 7 日）。 */
export function defaultConditions(catalog = ""): Conditions {
  return { catalog, area: { kind: "none" }, acquired: { kind: "days", days: 7 }, registered: { kind: "none" }, sensors: [], keyword: "" };
}

/**
 * 検索の答えを今のカードに重ねる。残っている画像は今の順のまま（頭は新しくする）、条件から外れた画像は消し、
 * 新しく入った画像はいちばん下に（入った中では古い順）。first（条件を変えた・はじめて）は答えの順のまま、新着の印なし。
 */
export function mergeCards(cards: Card[], images: Head[], at: number, first: boolean): { cards: Card[]; arrived: Card[] } {
  if (first) return { cards: images.map((h) => ({ ...h, arrived: null })), arrived: [] };
  const byKey = new Map(images.map((h) => [h.key, h] as const));
  const kept: Card[] = [];
  for (const c of cards) {
    const h = byKey.get(c.key);
    if (h) kept.push({ ...h, arrived: c.arrived });
  }
  const had = new Set(cards.map((c) => c.key));
  const arrived = images.filter((h) => !had.has(h.key)).map((h) => ({ ...h, arrived: at }));
  return { cards: [...kept, ...arrived], arrived };
}

export type RecordFilter = "all" | "none" | "some";

export interface Filters {
  unreadOnly: boolean;
  records: RecordFilter;
  sensor: string;
  /** 写っている地物の名前（部分一致、大文字小文字・全角半角は区別しない）。 */
  feature: string;
}

export const NO_FILTERS: Filters = { unreadOnly: false, records: "all", sensor: "", feature: "" };

/** 比べるための文字（NFKC・小文字・カタカナをひらがなに）。 */
export function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/**
 * 絞り込みに合うか。kept: 未読のみの間にこの画面で既読にしたカード（切り替えるまで残す）。
 * 地物の名前は、写っている地物を読んだカードだけで決める（まだのものは undefined: 調べ中）。
 */
export function matches(card: Card, f: Filters, details: Details | undefined, kept: Set<string>): boolean | undefined {
  if (f.unreadOnly && card.read && !kept.has(card.key)) return false;
  if (f.records === "none" && (card.records ?? 0) > 0) return false;
  if (f.records === "some" && !(card.records && card.records > 0)) return false;
  if (f.sensor && card.sensor !== f.sensor) return false;
  const want = fold(f.feature.trim());
  if (want) {
    if (!card.details) return false;
    if (!details) return undefined;
    return details.sections.some((s) => s.lines.some((l) => fold(l.text).includes(want)));
  }
  return true;
}

/** 時刻（hh:mm）。時刻の表示（MIKAGE の個人設定: 日本時間・UTC、core/zone.ts）で、UTC のときは後ろに「 UTC」。 */
export function clock(ms: number): string {
  return clockText(ms);
}

/**
 * 日時（YYYY-MM-DD hh:mm）。`seconds` なら秒まで（YYYY-MM-DD hh:mm:ss）: 画像の撮像日時は MIKAGE の画像カタログと
 * 同じく秒まで出す（tsudo 2026-12-15）。時刻の表示（日本時間・UTC）で、UTC のときは後ろに「 UTC」。
 */
export function timeText(ms: number | null, seconds = false): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  return zoneTimeText(ms, seconds);
}

/** 更新の間隔の名前。 */
export function intervalText(minutes: number): string {
  return minutes > 0 ? `${minutes} 分ごと` : "停止";
}

function periodText(p: Period, name: string): string {
  if (p.kind === "days") return `${name} 直近 ${p.days} 日`;
  if (p.kind === "dates") return `${name} ${p.from || "…"}〜${p.to || "…"}`;
  return "";
}

/** 範囲の短い説明（labels: MIKAGE の設定ファイルでの呼び方）。 */
export function areaText(a: Area, labels: Record<ChosenKind, string> = NO_AREA_CHOICES.labels): string {
  if (a.kind === "map") return "地図の範囲";
  if (a.kind === "drawn") return "描いた範囲";
  if (a.kind === "none") return "範囲なし";
  const text = `${labels[a.kind] ?? NO_AREA_CHOICES.labels[a.kind]}「${a.name || a.id}」`;
  return a.kind === "layer" && a.selectedOnly ? `${text}（選択した地物）` : text;
}

/** 条件の短い説明（保存した条件の一覧・状況の欄）。 */
export function conditionsText(c: Conditions, catalogs: CatalogEntry[], labels?: Record<ChosenKind, string>): string {
  const parts: string[] = [c.catalog || catalogs[0]?.label || "カタログ"];
  parts.push(areaText(c.area, labels));
  for (const t of [periodText(c.acquired, "撮像"), periodText(c.registered, "登録")]) if (t) parts.push(t);
  if (c.sensors.length) parts.push(c.sensors.join("、"));
  if (c.maxAngle !== undefined) parts.push(`角度 ${c.maxAngle}° まで`);
  if (c.azimuthFrom !== undefined && c.azimuthTo !== undefined) parts.push(`方位角 ${c.azimuthFrom}〜${c.azimuthTo}°`);
  if (c.keyword) parts.push(`「${c.keyword}」`);
  return parts.join("・");
}

/** 次に更新する時刻（止めていれば null）。 */
export function nextAt(last: number | null, minutes: number): number | null {
  return last !== null && minutes > 0 ? last + minutes * 60_000 : null;
}

/** タブの題（未読があれば数を前に）。 */
export function pageTitle(unread: number): string {
  return `${unread > 0 ? `（${unread}）` : ""}新着画像 - MIKAGE`;
}

/**
 * 期間の端の文字を、日付の欄（カレンダー、`YYYY-MM-DD`）と時刻の欄（`hh:mm`、空なら終日）の値に分ける。
 * 読めない文字は両方とも空。
 */
export function splitWhen(text: string): { day: string; time: string } {
  const m = /^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2})?))?$/.exec(text.trim());
  return m ? { day: m[1], time: m[2] ?? "" } : { day: "", time: "" };
}

/** 日付の欄と時刻の欄から期間の端の文字（日付がなければ空、時刻がなければ日付だけ）。 */
export function joinWhen(day: string, time: string): string {
  if (!day.trim()) return "";
  return time.trim() ? `${day.trim()} ${time.trim()}` : day.trim();
}

/** 今から n 日前（選んだ時刻の YYYY-MM-DD hh:mm）: 「直近 n 日」を「日時」に切り替えたときの始め。 */
export function daysAgo(days: number, now = Date.now()): string {
  return valueText(now - days * 86_400_000, true);
}

/** 日付の欄の値が MIKAGE に渡せる書き方か（空・YYYY-MM-DD・YYYY-MM-DD hh:mm）。 */
export function dateOk(text: string): boolean {
  return text.trim() === "" || /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(text.trim().replace("T", " "));
}

/** 足りない・おかしい条件（なければ空）。 */
export function conditionsProblem(c: Conditions): string {
  for (const [p, name] of [[c.acquired, "撮像日時"], [c.registered, "登録日時"]] as const) {
    if (p.kind === "days" && !(p.days > 0)) return `${name}の日数は 1 以上で入力`;
    if (p.kind === "dates" && (!dateOk(p.from) || !dateOk(p.to))) return `${name}は 2026-12-01 か 2026-12-01 10:00 の形式で入力`;
    if (p.kind === "dates" && !p.from.trim() && !p.to.trim()) return `${name}の始めか終わりの日付を入力`;
  }
  if (c.area.kind === "drawn" && !c.area.rings.length) return "範囲は右の地図の「範囲を描く」から";
  if (CHOSEN_KINDS.includes(c.area.kind as ChosenKind) && !(c.area as { id: string }).id) return "範囲を選択";
  if (c.maxAngle !== undefined && !(c.maxAngle >= 0 && c.maxAngle <= 90)) return "角度の上限は 0〜90 で入力";
  return "";
}
