// 条件のパネル（一覧から選ぶ・数の範囲・日付の範囲）の値 → データの条件・共通の条件の値・上の欄の言葉。
// DOM なし（単体テストが読む）。日付は時刻の表示（日本時間・UTC。core/zone.ts）の日。
import type { SqlValue } from "@sqlite.org/sqlite-wasm";
import { quoteName } from "../sql/text";
import {
  type AreaBook, type AreaBy, type EventBook, type EventBy, type TeamBook, type TeamBy, LIST_HEAD, areaText, areaWhere, eventText, eventWhere, listAreas,
  listWhere, splitHead, teamText, teamWhere,
} from "./places";
import { dayText, msAt, partsOf } from "../core/zone";
import { type OrgBy, orgSelectWhere, orgText } from "./org-select";
import { literal } from "./link";
import { type SelValue, type SelectorSpec, isAoiSelector, isListMode } from "./model";
import { itemText } from "./aoi-book";
import { listText } from "../sql/aoi";
import {
  type OrgBook, type SatelliteMaster, type TaxonomyMaster, COLUMN_NAMES, ORG_HEAD, guessColumn, orgFind, orgScope, orgWhere, satelliteText, satelliteWhere, taxonomyText,
  taxonomyWhere,
} from "./trees";

/** MIKAGE の基礎情報（分類のツリー・衛星の条件が使う。読んでいなければ null）と、組織で絞るときに見るデータの列。 */
export interface Masters {
  taxonomy: TaxonomyMaster | null;
  satellites: SatelliteMaster | null;
  orgs?: OrgBook | null;
  areas?: AreaBook | null;
  teams?: TeamBook | null;
  events?: EventBook | null;
  /** データの列（組織の紐付けの対象物・記録の列の見当）と、日時の列（紐付けの期間を見る。"" は見ない）。 */
  columns?: string[];
  time?: string;
}
const NO_MASTERS: Masters = { taxonomy: null, satellites: null };

/** 分類のツリーの鍵 → 選んだ組織の ID（"" はなし）と、分類・個体の鍵。 */
export function splitOrg(keys: string[]): { org: string; keys: string[] } {
  const org = keys.find((k) => k.startsWith(ORG_HEAD));
  return { org: org ? org.slice(ORG_HEAD.length) : "", keys: keys.filter((k) => !k.startsWith(ORG_HEAD)) };
}

/** 組織で絞る条件（組織台帳を読む前は ""。台帳にない組織は "0"）。分類のツリーのパネル自身の件数もこれで絞る。 */
export function selectorWithin(s: SelectorSpec, v: SelValue | null | undefined, m: Masters = NO_MASTERS): string {
  if (isAoiSelector(s)) return "";
  if (s.mode === "area" && s.column && v) {
    // 管理番号リスト: リストの地域だけ（基礎情報を読む前は ""）
    const { head } = splitHead((v.list ?? []).filter((x): x is string => typeof x === "string"), LIST_HEAD);
    return head && m.areas ? listWhere(s.column, (s.by ?? "id") as AreaBy, head, m.areas) : "";
  }
  if (s.mode !== "taxonomy" || !s.column || !v) return "";
  const { org } = splitOrg((v.list ?? []).filter((x): x is string => typeof x === "string"));
  if (!org || !m.orgs) return "";
  const scope = orgScope(m.orgs, org, m.taxonomy);
  if (!scope) return "0";
  const columns = m.columns ?? [];
  return orgWhere(scope, {
    kind: s.column, member: s.member ?? "", thing: guessColumn(columns, COLUMN_NAMES.thing), record: guessColumn(columns, COLUMN_NAMES.record), time: m.time ?? "",
  }, dayText, m.taxonomy);
}

/** 日付の決まった範囲（今日から数える）。 */
export const DATE_PRESETS: [string, string][] = [
  ["today", "今日"], ["yesterday", "昨日"], ["7d", "直近 7 日"], ["30d", "直近 30 日"], ["90d", "直近 90 日"], ["thisMonth", "今月"], ["lastMonth", "先月"], ["thisYear", "今年"],
];
const PRESET_LABEL = Object.fromEntries(DATE_PRESETS) as Record<string, string>;

/** 決まった範囲の始まりと終わりの日（YYYY-MM-DD。どちらも含む）。知らない名前は null。 */
export function presetRange(key: string, now: number = Date.now()): [string, string] | null {
  const p = partsOf(now);
  const day = (y: number, m: number, d: number) => dayText(msAt(y, m, d, 12));
  const today = day(p.year, p.month, p.day);
  switch (key) {
    case "today": return [today, today];
    case "yesterday": { const y = day(p.year, p.month, p.day - 1); return [y, y]; }
    case "7d": return [day(p.year, p.month, p.day - 6), today];
    case "30d": return [day(p.year, p.month, p.day - 29), today];
    case "90d": return [day(p.year, p.month, p.day - 89), today];
    case "thisMonth": return [day(p.year, p.month, 1), day(p.year, p.month + 1, 0)];
    case "lastMonth": return [day(p.year, p.month - 1, 1), day(p.year, p.month, 0)];
    case "thisYear": return [day(p.year, 1, 1), day(p.year, 12, 31)];
    default: return null;
  }
}

/** 条件「地域」の「位置」で選んだ範囲（AOI の並びとまわりの km。選んでいなければ null）。 */
export function selectorZone(s: SelectorSpec, v: SelValue | null | undefined): { list: string; km: number } | null {
  const items = aoiItems(v);
  if (!isAoiSelector(s) || !items.length) return null;
  const km = Number(v?.lo || 0);
  return { list: listText(items), km: Number.isFinite(km) && km > 0 ? km : 0 };
}
export const aoiItems = (v: SelValue | null | undefined): string[] => (v?.list ?? []).filter((x): x is string => typeof x === "string" && x.trim() !== "");

/** 何も選んでいないか。 */
export function isEmpty(v: SelValue | null | undefined): boolean {
  return !v || (!v.list?.length && !v.lo && !v.hi && !v.preset);
}

const NUM = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** 範囲（下限・上限。日付の決まった範囲は今日から）。 */
export function rangeOf(s: SelectorSpec, v: SelValue, now: number = Date.now()): [string, string] {
  if (s.mode === "date" && v.preset) return presetRange(v.preset, now) ?? ["", ""];
  const ok = (x: string | undefined) => (x && (s.mode === "date" ? DAY.test(x) : NUM.test(x)) ? x : "");
  return [ok(v.lo), ok(v.hi)];
}

/** 分類の個体 ID → 分類の道（個体の表から。なければ null）。 */
const memberPathOf = (m: Masters) => (id: string) => m.taxonomy?.members.find((x) => x.id === id)?.path ?? null;

/** データの条件（SQL の WHERE。選んでいなければ ""）。分類のツリー・衛星は MIKAGE の基礎情報 m で。 */
export function selectorWhere(s: SelectorSpec, v: SelValue | null | undefined, now: number = Date.now(), m: Masters = NO_MASTERS): string {
  if (isAoiSelector(s) || !s.column || !v || isEmpty(v)) return "";
  const keys = (v.list ?? []).filter((x): x is string => typeof x === "string");
  if (s.mode === "taxonomy") {
    const within = selectorWithin(s, v, m);
    const picked = taxonomyWhere(s.column, s.member ?? "", splitOrg(keys).keys, memberPathOf(m));
    return within && picked ? `(${within}) AND (${picked})` : within || picked;
  }
  if (s.mode === "satellite") return satelliteWhere(s.column, keys, m.satellites, m.columns ?? []);
  if (s.mode === "area") {
    const { head, keys: rest } = splitHead(keys, LIST_HEAD);
    const within = selectorWithin(s, v, m);
    const scope = head && m.areas ? listAreas(m.areas, head) : null;
    const picked = rest.length ? areaWhere(s.column, (s.by ?? "id") as AreaBy, rest, m.areas ?? null, scope) : "";
    return within && picked ? `(${within}) AND (${picked})` : within || picked;
  }
  if (s.mode === "team") return teamWhere(s.column, (s.by ?? "team") as TeamBy, keys, m.teams ?? null);
  if (s.mode === "org") {
    const cols = m.columns ?? [];
    return orgSelectWhere(s.column, (s.by ?? "org") as OrgBy, keys, m.orgs ?? null, m.taxonomy, {
      member: s.member ?? "", thing: guessColumn(cols, COLUMN_NAMES.thing), record: guessColumn(cols, COLUMN_NAMES.record), time: m.time ?? "",
    });
  }
  if (s.mode === "event") {
    const by = (s.by ?? "link") as EventBy;
    return eventWhere({ link: by === "period" ? "" : s.column, time: s.time ?? "", shape: s.shape ?? "" }, by, s.item ?? "observation", keys, m.events ?? null, dayText);
  }
  const c = quoteName(s.column);
  if (s.mode === "list") {
    const list = v.list ?? [];
    const plain = [...new Set(list.filter((x) => x !== null).map((x) => literal(x as SqlValue)))];
    const parts = [...(plain.length === 1 ? [`${c} = ${plain[0]}`] : plain.length ? [`${c} IN (${plain.join(", ")})`] : []), ...(list.includes(null) ? [`${c} IS NULL`] : [])];
    return parts.length > 1 ? `(${parts.join(" OR ")})` : parts[0] ?? "";
  }
  const [lo, hi] = rangeOf(s, v, now);
  const col = s.mode === "date" ? `substr(${c}, 1, 10)` : c;
  const lit = (x: string) => (s.mode === "date" ? literal(x) : String(Number(x)));
  const parts = [...(lo ? [`${col} >= ${lit(lo)}`] : []), ...(hi ? [`${col} <= ${lit(hi)}`] : [])];
  return parts.join(" AND ");
}

/** 共通の条件に入れる値（:param・:param2。選んでいなければ空の文字）。 */
export function selectorValues(s: SelectorSpec, v: SelValue | null | undefined, now: number = Date.now()): Record<string, string> {
  if (!s.param) return {};
  if (isListMode(s.mode)) {
    const x = v?.list?.[0];
    return { [s.param]: x === null || x === undefined ? "" : String(x) };
  }
  const [lo, hi] = v && !isEmpty(v) ? rangeOf(s, v, now) : ["", ""];
  return { [s.param]: lo, ...(s.param2 ? { [s.param2]: hi } : {}) };
}

/** 共通の条件の値 → 選んだ値（パネルの見た目に戻す）。 */
export function selValueOfParams(s: SelectorSpec, values: Record<string, string>): SelValue | null {
  if (!s.param) return null;
  const a = values[s.param] ?? "";
  if (isListMode(s.mode)) return a ? { list: [a] } : null;
  const b = s.param2 ? values[s.param2] ?? "" : "";
  return a || b ? { ...(a ? { lo: a } : {}), ...(b ? { hi: b } : {}) } : null;
}

const short = (t: string) => (t.length > 24 ? `${t.slice(0, 24)}…` : t);

/** 「先頭 ほか n」。 */
const firstOf = (first: string, count: number) => `${first}${count > 1 ? ` ほか ${count - 1}` : ""}`;
/** 「見出し = 選んだもの・絞る範囲」（どちらもなければ ""）。 */
function headed(head: string, first: string, count: number, scope: string): string {
  if (!count) return scope ? `${short(head)} = ${scope}` : "";
  return `${short(head)} = ${firstOf(short(first), count)}${scope ? `・${scope}` : ""}`;
}
const textsOf = (v: SelValue) => (v.list ?? []).filter((x): x is string => typeof x === "string");

/** 基礎情報の木から選ぶ条件の、見出しと鍵の言葉。 */
const TREE_WORDS: { [K in SelectorSpec["mode"]]?: { head: string; text: (key: string, m: Masters) => string } } = {
  area: { head: "地域", text: (k, m) => areaText(k, m.areas ?? null) },
  team: { head: "チーム・人", text: (k, m) => teamText(k, m.teams ?? null) },
  org: { head: "組織", text: (k, m) => orgText(k, m.orgs ?? null) },
  event: { head: "イベント", text: (k, m) => eventText(k, m.events ?? null) },
  taxonomy: { head: "分類", text: (k, m) => taxonomyText(k, (id) => m.taxonomy?.members.find((x) => x.id === id)?.name ?? null) },
  satellite: { head: "衛星", text: (k, m) => satelliteText(k, m.satellites) },
};

/** 木の鍵 → 選んだものと、絞る範囲の言葉（地域は管理番号リスト、分類・衛星は組織）。 */
function treeKeys(s: SelectorSpec, v: SelValue, m: Masters): { keys: string[]; scope: string } {
  if (s.mode === "area") {
    const { head: id, keys } = splitHead(textsOf(v), LIST_HEAD);
    return { keys, scope: id ? `リスト ${short(m.areas?.lists.find((x) => x.id === id)?.name || id)}` : "" };
  }
  if (s.mode === "taxonomy" || s.mode === "satellite") {
    const { org, keys } = splitOrg(textsOf(v));
    return { keys, scope: org ? `組織 ${short((m.orgs && orgFind(m.orgs, org)?.name) || org)}` : "" };
  }
  return { keys: textsOf(v), scope: "" };
}

/** 範囲の言葉（「10〜50」「10 以上」「50 以下」）。 */
function rangeText(lo: string, hi: string): string {
  if (lo && hi) return `${lo}〜${hi}`;
  return lo ? `${lo} 以上` : `${hi} 以下`;
}

/** 上の欄の言葉（「種類 = 貨物船」「長さ 10〜50」「撮像日時 直近 7 日」「分類 = 支援船」）。title は分類・衛星の見出し。 */
export function selectorLabel(s: SelectorSpec, v: SelValue | null | undefined, m: Masters = NO_MASTERS, title = ""): string {
  if (!v || isEmpty(v)) return "";
  const zone = selectorZone(s, v);
  if (zone) {
    const items = aoiItems(v);
    return headed(title.trim() || "地域", itemText(m.areas ?? null, [], items[0]).name, items.length, zone.km ? `周り ${zone.km} km` : "");
  }
  const tree = TREE_WORDS[s.mode];
  if (tree) {
    const { keys, scope } = treeKeys(s, v, m);
    return headed(title.trim() || tree.head, keys.length ? tree.text(keys[0], m) : "", keys.length, scope);
  }
  if (s.mode === "list") {
    const list = v.list ?? [];
    return `${s.column} = ${firstOf(list[0] === null ? "（空）" : short(String(list[0])), list.length)}`;
  }
  if (s.mode === "date" && v.preset) return `${s.column} ${PRESET_LABEL[v.preset] ?? v.preset}`;
  return `${s.column} ${rangeText(v.lo ?? "", v.hi ?? "")}`;
}

// ---- 共有のリンクの値（?種類=船舶,漁船・?撮像日=30d・?長さ=10~200） ---------------------------------------

/** アドレスに入れる名前（題、なければ列）。 */
export const selectorKey = (title: string, s: SelectorSpec) => (title.trim() || (isAoiSelector(s) ? "地域" : s.column)).slice(0, 80);

/** 値 → アドレスの文字（一覧は , でつなぐ。値の中の , と \ は \ を前に。空は「（空）」）。 */
export function selectorText(s: SelectorSpec, v: SelValue | null | undefined): string {
  if (isEmpty(v)) return "";
  // 「位置」の地域のまわりは、後ろに「周り 2 km」
  if (isListMode(s.mode)) return [...(v!.list ?? []).map((x) => (x === null ? EMPTY : String(x).replace(/[\\,]/g, "\\$&"))), ...(isAoiSelector(s) && v!.lo ? [`周り ${v!.lo} km`] : [])].join(",");
  if (v!.preset) return v!.preset;
  return `${v!.lo ?? ""}~${v!.hi ?? ""}`;
}

const EMPTY = "（空）";
const AROUND = /^\s*周り\s*(\d+(?:\.\d+)?)\s*km\s*$/;

/** アドレスの文字 → 値（読めなければ null）。 */
export function selectorFromText(s: SelectorSpec, text: string): SelValue | null {
  const t = text.trim();
  if (!t) return null;
  if (isListMode(s.mode)) {
    const list: string[] = [];
    let cur = "";
    for (let i = 0; i < t.length; i++) {
      if (t[i] === "\\" && i + 1 < t.length) cur += t[++i];
      else if (t[i] === ",") { list.push(cur); cur = ""; }
      else cur += t[i];
    }
    list.push(cur);
    const far = isAoiSelector(s) && list.length > 1 ? AROUND.exec(list[list.length - 1]) : null;
    if (far) list.pop();
    // 分類のツリー・衛星の「（空）」は鍵の文字のまま
    const out = list.map((x): string | null => (x === EMPTY && s.mode === "list" ? null : x.trim())).filter((x) => x !== "");
    return out.length ? { list: (s.multiple ? out : out.slice(0, 1)).slice(0, 500), ...(far ? { lo: far[1] } : {}) } : null;
  }
  if (s.mode === "date") {
    const key = DATE_PRESETS.find(([k, l]) => k === t || l.replace(/\s/g, "") === t.replace(/\s/g, ""))?.[0];
    if (key) return { preset: key };
  }
  const m = /^([^~]*)~([^~]*)$/.exec(t);
  if (!m) return null;
  const ok = (x: string) => (s.mode === "date" ? DAY.test(x) : NUM.test(x));
  const lo = m[1].trim();
  const hi = m[2].trim();
  if ((lo && !ok(lo)) || (hi && !ok(hi)) || (!lo && !hi)) return null;
  return { ...(lo ? { lo } : {}), ...(hi ? { hi } : {}) };
}
