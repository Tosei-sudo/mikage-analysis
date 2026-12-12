// 新着画像の画面の決まり（画面の部品なし。単体のテストで確かめる）。
// 検索・既読・保存は MIKAGE がする（QGIS_SKYWATCH の mikage/core/feed.py）。ページは見せる・選ぶ・頼むだけ。

/** 期間: 直近 n 日・日付（"2026-12-01" か "2026-12-01 10:00"）・指定なし。 */
export type Period = { kind: "days"; days: number } | { kind: "dates"; from: string; to: string } | { kind: "none" };

/** 範囲: 右の地図（「この条件で表示」を押したときの範囲、経緯度）・描いた範囲・共有の関心地域・指定なし。 */
export type Area =
  | { kind: "map"; box?: [number, number, number, number] }
  | { kind: "drawn"; rings: number[][][] }
  | { kind: "region"; id: string; name?: string }
  | { kind: "none" };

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

export interface FeedState {
  problem: string;
  catalogs: CatalogEntry[];
  saved: Saved[];
  last: Last | null;
  regions: Region[];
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
  area: { rings: number[][][] } | null;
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

/** 時刻（この PC の時刻、hh:mm）。 */
export function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** 日時（この PC の時刻、YYYY-MM-DD hh:mm）。 */
export function timeText(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "";
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** 更新の間隔の名前。 */
export function intervalText(minutes: number): string {
  return minutes > 0 ? `${minutes} 分ごと` : "止める";
}

function periodText(p: Period, name: string): string {
  if (p.kind === "days") return `${name} 直近 ${p.days} 日`;
  if (p.kind === "dates") return `${name} ${p.from || "…"}〜${p.to || "…"}`;
  return "";
}

/** 条件の短い説明（保存した条件の一覧・状況の欄）。 */
export function conditionsText(c: Conditions, catalogs: CatalogEntry[]): string {
  const parts: string[] = [c.catalog || catalogs[0]?.label || "カタログ"];
  if (c.area.kind === "map") parts.push("地図の範囲");
  else if (c.area.kind === "drawn") parts.push("描いた範囲");
  else if (c.area.kind === "region") parts.push(`地域「${c.area.name || c.area.id}」`);
  else parts.push("範囲なし");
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

/** 日付の欄の値が MIKAGE に渡せる書き方か（空・YYYY-MM-DD・YYYY-MM-DD hh:mm）。 */
export function dateOk(text: string): boolean {
  return text.trim() === "" || /^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/.test(text.trim().replace("T", " "));
}

/** 足りない・おかしい条件（なければ空）。 */
export function conditionsProblem(c: Conditions): string {
  for (const [p, name] of [[c.acquired, "撮像日時"], [c.registered, "登録日時"]] as const) {
    if (p.kind === "days" && !(p.days > 0)) return `${name}の日数は 1 以上`;
    if (p.kind === "dates" && (!dateOk(p.from) || !dateOk(p.to))) return `${name}は 2026-12-01 か 2026-12-01 10:00 の書き方で`;
    if (p.kind === "dates" && !p.from.trim() && !p.to.trim()) return `${name}の日付が空`;
  }
  if (c.area.kind === "drawn" && !c.area.rings.length) return "範囲を地図に描く（右の地図の「範囲を描く」）";
  if (c.area.kind === "region" && !c.area.id) return "共有の関心地域を選ぶ";
  if (c.maxAngle !== undefined && !(c.maxAngle >= 0 && c.maxAngle <= 90)) return "角度の上限は 0〜90";
  return "";
}
