// 基礎情報のカード（ダッシュボードの部品 A18、2026-12-20）: イベント・地域（地名）・建物・組織の 1 件ごとのカード。
// 属性・紐付けた件数・最近の記録・小さな地図。カードのデータ（1 件 1 行）の問いが、基礎情報の表から MIKAGE の紐付けの表と
// 観測記録を数える（ページの SQLite の JSON 関数。データの問いは設定ファイルの表をいくつでも読める。パネルの問いはデータだけ）。
// カードの見せ方は列の名前で決まる（「名前」・「紐付けた件数」{種類: 件数}・「最近の記録」[{t, text, p}]・形状 SHAPE、
// ほかは属性）ので、問いを直しても出せる。DOM なし（単体テストが読む）。
import { quoteName, sqlQuote } from "../sql/text";
import type { DataDef } from "./model";
import type { Resolver } from "./templates";

export type MasterCardKind = "event" | "area" | "building" | "org";

export interface MasterCardSpec {
  kind: MasterCardKind;
  /** 1 件を指す列（データの鍵。押すとこの列で選ぶ）。 */
  key: string;
}

export const MASTER_CARDS: { id: MasterCardKind; label: string; table: string; hint: string }[] = [
  { id: "event", label: "イベント", table: "TBL_EVENT", hint: "種別・状態・期間、紐付けた画像・観測記録・撮像依頼・建物の数、最近の紐付け、範囲" },
  { id: "area", label: "地域（地名）", table: "TBL_NAMED_AREA", hint: "種類・管理番号・国、中の観測記録・撮像依頼・建物・参考情報・画像の評価の数、最近の観測記録、範囲" },
  { id: "building", label: "建物", table: "TBL_BUILDING", hint: "状態・高さ・階数、観測記録・変更記録・開口部・地名・イベント・組織の数、最近の観測記録、外形" },
  { id: "org", label: "組織", table: "TBL_ORGANIZATION", hint: "種類・国・上位の組織、紐付け（個体・分類・対象物・地名・建物…。下の組織の分も含む）と下の組織の数、保有する個体・対象物の最近の観測記録" },
];

/** カードの列の名前。 */
export const CARD_TITLE = "名前";
export const CARD_COUNTS = "紐付けた件数";
export const CARD_RECENT = "最近の記録";
/** 名前の下に出す列（種別・状態など）。 */
export const CARD_SUB = ["種別", "種類", "状態"];

/** 紐付けの表の ITEM_TYPE → 言葉（MIKAGE の紐付けの種類）。 */
export const ITEM_WORDS: Record<string, string> = {
  image: "画像", observation: "観測記録", request: "撮像依頼", building: "建物", member: "個体", class: "分類", thing: "対象物",
  namedArea: "地名", event: "イベント", referenceInfo: "参考情報", info: "参考情報",
};

const q = quoteName;

/** 紐付けの種類の言葉の CASE。 */
function typeWord(column: string): string {
  return `CASE ${column} ${Object.entries(ITEM_WORDS).map(([k, w]) => `WHEN ${sqlQuote(k)} THEN ${sqlQuote(w)}`).join(" ")} ELSE ${column} END`;
}

/** カードのデータの名前。 */
export const CARD_DATA: Record<MasterCardKind, string> = { event: "イベントのカード", area: "地名のカード", building: "建物のカード", org: "組織のカード" };

/** カードのデータ（基礎情報の表 1 件 1 行。期間で絞らない）。表がなければ null。 */
export function masterCardData(kind: MasterCardKind, r: Resolver): { data: DataDef; key: string } | null {
  const t = MASTER_CARDS.find((x) => x.id === kind)!.table;
  if (!r.has(t)) return null;
  const key = r.col(t, "id");
  return { data: { name: CARD_DATA[kind], lang: "sql", text: masterCardSql(kind, r), key, time: "-" }, key };
}

/** カードのパネルの問い（カードのデータをそのままの順で）。 */
export const masterCardPanelSql = (data: string) => `SELECT * FROM ${quoteName(data)}`;

/** 使っているもの（地域・組織）だけ。 */
function activeWhere(r: Resolver, t: string, alias: string): string {
  return r.hasCol(t, "active") ? `\nWHERE COALESCE(${alias}.${q(r.col(t, "active"))}, 1) <> 0` : "";
}

/** 観測記録の 1 行の言葉と点（最近の記録の 1 件）。 */
function obsItem(r: Resolver, o: string): string {
  const OBS = "TBL_OBSERVATION";
  const c = (role: string) => `${o}.${q(r.col(OBS, role))}`;
  const text = `${c("kind")} || COALESCE('・' || NULLIF(${c("activity")}, ''), '') || COALESCE('（' || NULLIF(${c("objectName")}, '') || '）', '')`
    + ` || CASE WHEN ${c("present")} = 0 THEN '・不在' ELSE '' END`;
  return `json_object('t', ${c("imageTime")}, 'text', ${text}, 'p', ${o}."SHAPE")`;
}

/** 観測記録の最近の 5 件（where は o の条件）の JSON の配列。 */
function recentObs(r: Resolver, where: string): string {
  const OBS = "TBL_OBSERVATION";
  const del = r.hasCol(OBS, "deleted") ? ` AND o.${q(r.col(OBS, "deleted"))} IS NULL` : "";
  return `(SELECT json_group_array(json(x)) FROM (SELECT ${obsItem(r, "o")} AS x FROM ${r.table(OBS)} o WHERE (${where})${del}
    ORDER BY o.${q(r.col(OBS, "imageTime"))} DESC LIMIT 5))`;
}

/** 観測記録の数（消していないもの）。 */
function countObs(r: Resolver, where: string): string {
  const OBS = "TBL_OBSERVATION";
  const del = r.hasCol(OBS, "deleted") ? ` AND o.${q(r.col(OBS, "deleted"))} IS NULL` : "";
  return `(SELECT COUNT(*) FROM ${r.table(OBS)} o WHERE (${where})${del})`;
}

/** json_object の中身（表がないものは出さない）。 */
const pairs = (list: [string, string | null][]) => list.filter((x): x is [string, string] => Boolean(x[1])).map(([k, v]) => `${sqlQuote(k)}, ${v}`).join(", ");

/** 属性の列（役割 → 見出し。列がなければ出さない）。 */
function attrs(r: Resolver, t: string, alias: string, list: [string, string][]): string[] {
  return list.filter(([role]) => r.hasCol(t, role)).map(([role, label]) => `${alias}.${q(r.col(t, role))} AS ${q(label)}`);
}

/**
 * カードのデータの問い（設定ファイルの表を読む）。列: 鍵・名前・属性・紐付けた件数（JSON の {種類: 件数}）・最近の記録
 * （JSON の [{t, text, p}]）・SHAPE（形のある表）。
 */
export function masterCardSql(kind: MasterCardKind, r: Resolver): string {
  const OBS = "TBL_OBSERVATION";
  const hasObs = r.has(OBS);
  if (kind === "event") {
    const E = "TBL_EVENT";
    const L = "TBL_EVENT_LINK";
    const e = (role: string) => `e.${q(r.col(E, role))}`;
    const l = (role: string) => `l.${q(r.col(L, role))}`;
    const links = r.has(L);
    const cols = [
      `${e("id")}`, `${e("name")} AS ${q(CARD_TITLE)}`,
      ...attrs(r, E, "e", [["kind", "種別"], ["status", "状態"], ["start", "開始"], ["end", "終了"], ["note", "メモ"]]),
      ...(links ? [
        `(SELECT json_group_object("種類", "件数") FROM (SELECT ${typeWord(l("type"))} AS "種類", COUNT(*) AS "件数" FROM ${r.table(L)} l
    WHERE ${l("event")} = ${e("id")} GROUP BY 1 ORDER BY 2 DESC)) AS ${q(CARD_COUNTS)}`,
        `(SELECT json_group_array(json(x)) FROM (SELECT json_object('t', ${l("time")}, 'text', ${typeWord(l("type"))} || ' ' || COALESCE(NULLIF(${l("label")}, ''), ${l("item")})) AS x
    FROM ${r.table(L)} l WHERE ${l("event")} = ${e("id")} ORDER BY ${l("time")} DESC LIMIT 5)) AS ${q(CARD_RECENT)}`,
      ] : []),
      `e."SHAPE"`,
    ];
    const status = r.hasCol(E, "status") ? `CASE WHEN ${e("status")} = '対応中' THEN 0 ELSE 1 END, ` : "";
    return `SELECT ${cols.join(",\n  ")}\nFROM ${r.table(E)} e\nORDER BY ${status}${e("start")} DESC`;
  }
  if (kind === "area") {
    const A = "TBL_NAMED_AREA";
    const a = (role: string) => `a.${q(r.col(A, role))}`;
    const REQ = "TBL_IMAGING_REQUEST";
    const BL = "TBL_BUILDING_AREA_LINK";
    const REF = "TBL_REFERENCE_INFO";
    const REV = "TBL_IMAGE_REVIEW";
    // 地名の中の観測記録 = 記録の地名（いちばん小さい地名。MIKAGE の属性ルールが入れる NAMED_AREA_OBJECTID）
    const inArea = `o.${q(r.col(OBS, "namedAreaObjectId"))} = a."OBJECTID"`;
    const counts = pairs([
      ["観測記録", hasObs ? countObs(r, inArea) : null],
      ["撮像依頼", r.has(REQ) ? `(SELECT COUNT(*) FROM ${r.table(REQ)} x WHERE x.${q(r.col(REQ, "namedAreaId"))} = ${a("id")})` : null],
      ["建物", r.has(BL) ? `(SELECT COUNT(*) FROM ${r.table(BL)} x WHERE x.${q(r.col(BL, "namedArea"))} = ${a("id")})` : null],
      ["参考情報", r.has(REF) ? `(SELECT COUNT(*) FROM ${r.table(REF)} x WHERE x.${q(r.col(REF, "areaId"))} = ${a("id")})` : null],
      ["画像の評価", r.has(REV) ? `(SELECT COUNT(*) FROM ${r.table(REV)} x WHERE x.${q(r.col(REV, "areaId"))} = ${a("id")})` : null],
    ]);
    const cols = [
      `${a("id")}`, `${a("name")} AS ${q(CARD_TITLE)}`,
      ...attrs(r, A, "a", [["kind", "種類"], ["country", "国"], ["use", "用途"], ["ownerGroup", "担当"], ["note", "メモ"]]),
      ...(counts ? [`json_object(${counts}) AS ${q(CARD_COUNTS)}`] : []),
      ...(hasObs ? [`${recentObs(r, inArea)} AS ${q(CARD_RECENT)}`] : []),
      `a."SHAPE"`,
    ];
    return `SELECT ${cols.join(",\n  ")}\nFROM ${r.table(A)} a${activeWhere(r, A, "a")}\nORDER BY ${a("name")}`;
  }
  if (kind === "building") {
    const B = "TBL_BUILDING";
    const b = (role: string) => `b.${q(r.col(B, role))}`;
    const CH = "TBL_BUILDING_CHANGE";
    const OP = "TBL_BUILDING_OPENING";
    const BL = "TBL_BUILDING_AREA_LINK";
    const EL = "TBL_EVENT_LINK";
    const OL = "TBL_ORG_LINK";
    const typed = (t: string, type: string) => (r.has(t)
      ? `(SELECT COUNT(*) FROM ${r.table(t)} x WHERE x.${q(r.col(t, "type"))} = ${sqlQuote(type)} AND x.${q(r.col(t, "item"))} = ${b("id")})` : null);
    const of = (t: string, role: string) => (r.has(t) ? `(SELECT COUNT(*) FROM ${r.table(t)} x WHERE x.${q(r.col(t, role))} = ${b("id")})` : null);
    const inBuilding = `o.${q(r.col(OBS, "buildingId"))} = ${b("id")}`;
    const counts = pairs([
      ["観測記録", hasObs ? countObs(r, inBuilding) : null], ["変更記録", of(CH, "building")], ["開口部", of(OP, "building")], ["地名", of(BL, "building")],
      ["イベント", typed(EL, "building")], ["組織", typed(OL, "building")],
    ]);
    const cols = [
      `${b("id")}`, `${b("name")} AS ${q(CARD_TITLE)}`,
      ...attrs(r, B, "b", [["state", "状態"], ["stateDate", "状態の日"], ["height", "高さ（m）"], ["levels", "階数"], ["roofShape", "屋根の形"], ["note", "メモ"]]),
      ...(counts ? [`json_object(${counts}) AS ${q(CARD_COUNTS)}`] : []),
      ...(hasObs ? [`${recentObs(r, inBuilding)} AS ${q(CARD_RECENT)}`] : []),
      `b."SHAPE"`,
    ];
    return `SELECT ${cols.join(",\n  ")}\nFROM ${r.table(B)} b\nORDER BY ${b("name")}`;
  }
  // 組織: 下の組織も（組織台帳の上位の組織をたどる。輪は UNION で止まる）
  const O = "TBL_ORGANIZATION";
  const L = "TBL_ORG_LINK";
  const o = (role: string) => `g.${q(r.col(O, role))}`;
  const l = (role: string) => `l.${q(r.col(L, role))}`;
  const links = r.has(L);
  const id = q(r.col(O, "id"));
  const parent = q(r.col(O, "parent"));
  const sortKey = (t: string) => `${r.hasCol(O, "order") ? `printf('%08d', COALESCE(${t}.${q(r.col(O, "order"))}, 99999999)) || ` : ""}COALESCE(${t}.${q(r.col(O, "name"))}, '')`;
  // 下の組織（輪は UNION で止まる）と、木の順（上の組織から表示順・名前でたどった道。輪は 32 段で止める）
  const below = `WITH RECURSIVE "下の組織"("上", "組織") AS (
  SELECT ${id}, ${id} FROM ${r.table(O)}
  UNION SELECT b."上", c.${id} FROM "下の組織" b JOIN ${r.table(O)} c ON c.${parent} = b."組織"
),
"木の順"("組織", "道", "段") AS (
  SELECT t.${id}, ${sortKey("t")}, 0 FROM ${r.table(O)} t WHERE t.${parent} IS NULL OR t.${parent} = '' OR t.${parent} NOT IN (SELECT ${id} FROM ${r.table(O)})
  UNION ALL SELECT c.${id}, w."道" || char(1) || ${sortKey("c")}, w."段" + 1 FROM "木の順" w JOIN ${r.table(O)} c ON c.${parent} = w."組織" WHERE w."段" < 32
)`;
  const mine = (role: string) => `${l(role)} IN (SELECT "組織" FROM "下の組織" WHERE "上" = ${o("id")})`;
  const held = (type: string) => `(SELECT ${l("item")} FROM ${r.table(L)} l WHERE ${l("type")} = ${sqlQuote(type)} AND ${mine("org")})`;
  const recentWhere = `o.${q(r.col(OBS, "memberId"))} IN ${held("member")} OR o.${q(r.col(OBS, "objectId"))} IN ${held("thing")}`;
  const cols = [
    `${o("id")}`, `${o("name")} AS ${q(CARD_TITLE)}`,
    ...attrs(r, O, "g", [["kind", "種類"], ["country", "国"], ["nameEn", "英語名"]]),
    `(SELECT p.${q(r.col(O, "name"))} FROM ${r.table(O)} p WHERE p.${q(r.col(O, "id"))} = ${o("parent")}) AS "上位の組織"`,
    ...attrs(r, O, "g", [["note", "メモ"]]),
    ...(links ? [
      `(SELECT json_group_object("種類", "件数") FROM (
    SELECT ${typeWord(l("type"))} AS "種類", COUNT(*) AS "件数" FROM ${r.table(L)} l WHERE ${mine("org")} GROUP BY 1
    UNION ALL SELECT '下の組織', n FROM (SELECT COUNT(*) - 1 AS n FROM "下の組織" WHERE "上" = ${o("id")}) WHERE n > 0)) AS ${q(CARD_COUNTS)}`,
      ...(hasObs ? [`${recentObs(r, recentWhere)} AS ${q(CARD_RECENT)}`] : []),
    ] : []),
  ];
  return `${below}\nSELECT ${cols.join(",\n  ")}\nFROM ${r.table(O)} g${activeWhere(r, O, "g")}\nORDER BY (SELECT MIN("道") FROM "木の順" w WHERE w."組織" = ${o("id")}), ${o("name")}`;
}

// ---- カードの中身（答えの行 → カード）-----------------------------------------------------------------------------

export interface RecentItem { t: string; text: string; p: string }

export interface MasterCard {
  /** 答えの行。 */
  row: number;
  key: string;
  title: string;
  sub: string[];
  attrs: [string, string][];
  counts: [string, number][];
  recent: RecentItem[];
  shape: string;
}

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());

function json<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string" || !v.trim()) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

/** 答え → カード（max 枚まで）。鍵の列 key がなければ、行の番号。 */
export function masterCardsOf(a: { columns: string[]; rows: unknown[][] }, key: string, max = 60): { cards: MasterCard[]; cut: number } {
  const at = (c: string) => a.columns.indexOf(c);
  const shapeAt = a.columns.findIndex((c) => c.toUpperCase() === "SHAPE");
  const special = new Set([key, CARD_TITLE, CARD_COUNTS, CARD_RECENT, ...CARD_SUB].map((c) => at(c)).filter((i) => i >= 0));
  if (shapeAt >= 0) special.add(shapeAt);
  const cards = a.rows.slice(0, max).map((row, i): MasterCard => {
    const v = (c: string) => (at(c) >= 0 ? row[at(c)] : null);
    const counts = json<Record<string, unknown>>(v(CARD_COUNTS), {});
    const recent = json<Record<string, unknown>[]>(v(CARD_RECENT), []);
    return {
      row: i,
      key: text(v(key)) || String(i),
      title: text(v(CARD_TITLE)) || text(v(key)) || `（${i + 1} 行目）`,
      sub: CARD_SUB.map((c) => text(v(c))).filter(Boolean),
      attrs: a.columns.flatMap((c, k): [string, string][] => (special.has(k) || !text(row[k]) ? [] : [[c, text(row[k])]])),
      counts: Object.entries(counts && typeof counts === "object" ? counts : {}).map(([k, n]): [string, number] => [k, Number(n) || 0]),
      recent: (Array.isArray(recent) ? recent : []).filter((x) => x && typeof x === "object").map((x) => ({ t: text(x.t), text: text(x.text), p: text(x.p) })),
      shape: shapeAt >= 0 ? text(row[shapeAt]) : "",
    };
  });
  return { cards, cut: Math.max(0, a.rows.length - max) };
}

// ---- 小さな地図（カードの中の形の絵）-----------------------------------------------------------------------------

/** WKT の形 → 輪（座標の並び）と点。読めないものは空。 */
export function wktParts(wkt: string): { rings: [number, number][][]; points: [number, number][] } {
  const t = wkt.trim();
  const out = { rings: [] as [number, number][][], points: [] as [number, number][] };
  if (!t) return out;
  const pairsOf = (s: string) => s.split(",").map((p) => p.trim().split(/\s+/).slice(0, 2).map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite)) as [number, number][];
  if (/^\s*(MULTI)?POINT/i.test(t)) {
    for (const m of t.matchAll(/(-?[\d.]+(?:e[-+]?\d+)?)\s+(-?[\d.]+(?:e[-+]?\d+)?)/gi)) out.points.push([Number(m[1]), Number(m[2])]);
    return out;
  }
  for (const m of t.matchAll(/\(([^()]+)\)/g)) {
    const ring = pairsOf(m[1]);
    if (ring.length >= 2) out.rings.push(ring);
  }
  return out;
}

/** 形と点を w×h の絵の座標に（緯度の縮みを直す）。なければ null。 */
export function sketch(shape: string, points: string[], w: number, h: number, pad = 4): { paths: string[]; dots: [number, number][] } | null {
  const s = wktParts(shape);
  const dots = points.flatMap((p) => wktParts(p).points);
  const all = [...s.rings.flat(), ...s.points, ...dots];
  if (!all.length) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of all) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const k = Math.cos((((y0 + y1) / 2) * Math.PI) / 180) || 1;
  const spanX = Math.max((x1 - x0) * k, 1e-6);
  const spanY = Math.max(y1 - y0, 1e-6);
  const scale = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY);
  const ox = (w - spanX * scale) / 2;
  const oy = (h - spanY * scale) / 2;
  const px = ([x, y]: [number, number]): [number, number] => [ox + (x - x0) * k * scale, h - (oy + (y - y0) * scale)];
  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    paths: s.rings.map((ring) => `M${ring.map((p) => px(p).map(r1).join(" ")).join("L")}Z`),
    dots: [...s.points, ...dots].map((p) => px(p).map(r1) as [number, number]),
  };
}
