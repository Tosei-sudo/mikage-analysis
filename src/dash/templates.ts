// テンプレート: よく使うダッシュボードを一式（データ・つなぐ列・パネル・期間）で作る。表と列の名前は設定ファイルから（属性名を変えていても合う）。
// DOM なし（単体テストが読む）。
import { SC } from "../core/schema.js";
import { quoteName } from "../sql/text";
import type { DataLink } from "./link";
import type { SkyStep } from "../icons/sky";
import type { LayerSpec } from "../map/spec";
import {
  type BuildSpec, type CellRule, type DataDef, type Map3dOpts, type MapLayer, type Panel, type PanelKind, DEFAULT_SIZE, builtPanel, defaultLink, newGauge, newList, newSelector, selectorSql,
} from "./model";
import { treeSelector } from "./trees";
import { overlaySpec } from "./overlays";
import { ME_KEY } from "./places";

/** 設定ファイルの表（SQL の画面の表の一覧の形のうち、ここで使うもの）。 */
export interface TableInfo {
  name: string;
  kind: string;
  roles: Record<string, string>;
  columns: { name: string }[];
}

export interface Made {
  title: string;
  description: string;
  data: DataDef[];
  links: DataLink[];
  panels: Panel[];
  period: string;
  /** 天気アイコンの段（なしは、はじめの段）。 */
  sky?: readonly SkyStep[];
  /** 自動更新（分）。 */
  refresh?: number;
}

export interface Template {
  id: string;
  title: string;
  description: string;
  /** 使う表（TBL_…）。 */
  needs: string[];
  /** あれば使う表（列を確かめてから作る）。 */
  uses?: string[];
  make: (r: Resolver) => Made;
}

/** 表の名前と、役割 → 属性名（設定ファイルで変えていればその名前）。 */
export class Resolver {
  constructor(private tables: TableInfo[]) {}
  private of(kind: string): TableInfo | undefined {
    return this.tables.find((t) => t.kind === kind);
  }
  has(kind: string): boolean {
    return Boolean(this.of(kind));
  }
  /** 同じ種類の表の名前すべて（画像カタログは複数ありうる）。 */
  tablesOf(kind: string): string[] {
    return this.tables.filter((t) => t.kind === kind).map((t) => t.name);
  }
  table(kind: string): string {
    return this.of(kind)?.name ?? kind;
  }
  col(kind: string, role: string): string {
    const t = this.of(kind);
    return t?.roles[role] || (SC.tables as Record<string, Record<string, string>>)[kind]?.[role] || role;
  }
  /** 列があるか（列をまだ聞いていない表は、あるとみなす）。 */
  hasCol(kind: string, role: string): boolean {
    const t = this.of(kind);
    if (!t) return false;
    if (!t.columns.length) return true;
    const c = this.col(kind, role).toUpperCase();
    return t.columns.some((x) => x.name.toUpperCase() === c);
  }
}

const q = quoteName;
export const count = (patch: Partial<BuildSpec> = {}): BuildSpec => ({ group: "", time: "", measure: "count", of: "", split: "", ...patch });

/** パネル（build があればデータから作る SQL・グラフを入れる）。 */
export function panel(id: string, kind: PanelKind, title: string, at: [number, number, number?, number?], patch: Partial<Panel> = {}): Panel {
  const [dw, dh] = DEFAULT_SIZE[kind];
  const p: Panel = {
    id, kind, title, x: at[0], y: at[1], w: at[2] ?? dw, h: at[3] ?? dh, lang: "sql", text: "", chart: null, map: [], number: null,
    body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null,
    ...(kind === "gauge" ? { gauge: newGauge() } : {}), ...(kind === "list" ? { list: newList() } : {}), ...patch,
  };
  return builtPanel(p);
}

// 円は凡例を出さない（各切れに名前と割合。狭いパネルで凡例と重ならない）
export const chart = (kind: "bar" | "line" | "pie") => ({ kind, x: "", ys: [], color: "", ...(kind === "pie" ? { legend: "hide" as const } : {}) });
export const notDeleted = (r: Resolver, kind: string) => (r.hasCol(kind, "deleted") ? ` WHERE ${q(r.col(kind, "deleted"))} IS NULL` : "");

const OBS = "TBL_OBSERVATION";
const IMG = "TBL_IMAGE_CATALOG";
const DONE = "TBL_IMAGE_DONE";
const AREA = "TBL_NAMED_AREA";
const MEMBER = "TBL_TAXONOMY_MEMBER";
const SAT = "TBL_SATELLITE";
const OUTAGE = "TBL_SATELLITE_OUTAGE";
const ALIAS = "TBL_SATELLITE_ALIAS";
// テンプレート（A22）で使う表
const HISTORY = "TBL_REQUEST_HISTORY";
const USE = "TBL_FEATURE_USE";
const TRAINING = "TBL_TRAINING_RESULT";
const ALERT = "TBL_ALERT_LOG";
/** 衛星の障害の当て方に使う表（作る前に列を確かめる: ない列は問いに入れない）。 */
export const SATELLITE_TABLES = [SAT, OUTAGE, ALIAS];

/**
 * 障害情報の行 o が衛星カタログの衛星 s に当たる条件（MIKAGE の撮像計画の障害情報と同じ: 衛星名の列が衛星名・NORAD 番号・別名
 * （衛星名の対応表。別名の列は「OX1, OPTX-01」のような並び）・衛星シリーズのどれか。衛星名が空の行はシステム名が同じ衛星すべて）。
 * ない列は使わない（列を聞いていない表は、あるとみなす: 作る前に learnColumns）。当たるものがなければ 0。
 */
export function outageHitSql(r: Resolver, s = "s", o = "o"): string {
  const sc = (role: string) => (r.hasCol(SAT, role) ? `${s}.${q(r.col(SAT, role))}` : null);
  const oc = (role: string) => (r.hasCol(OUTAGE, role) ? `${o}.${q(r.col(OUTAGE, role))}` : null);
  const name = `${s}.${q(r.col(SAT, "name"))}`;
  const sat = oc("satellite");
  const parts: string[] = [];
  if (sat) {
    const keys = [name, sc("id"), sc("series")].filter((x): x is string => Boolean(x)).map((x) => `NAME_KEY(${x})`);
    const alias = r.hasCol(ALIAS, "satellite") && r.hasCol(ALIAS, "alias")
      ? `\n      OR EXISTS (SELECT 1 FROM ${r.table(ALIAS)} a WHERE NAME_KEY(a.${q(r.col(ALIAS, "satellite"))}) = NAME_KEY(${name}) AND NAME_IN_LIST(${sat}, a.${q(r.col(ALIAS, "alias"))}) = 1)`
      : "";
    parts.push(`(COALESCE(${sat}, '') <> '' AND (NAME_KEY(${sat}) IN (${keys.join(", ")})${alias}))`);
  }
  const sys = oc("system");
  const own = sc("system");
  if (sys && own) parts.push(`(${sat ? `COALESCE(${sat}, '') = '' AND ` : ""}COALESCE(${sys}, '') <> '' AND NAME_KEY(${sys}) = NAME_KEY(${own}))`);
  return parts.length ? `(${parts.join("\n    OR ")})` : "0";
}

// ---- 衛星の位置 ---------------------------------------------------------------------------------------

/** 衛星の種別の色（地図の軌跡・今の位置）。 */
export const SAT_KIND_COLORS: Record<string, string> = { 光学: "#2563eb", SAR: "#16a34a", IR: "#c026d3" };
/** TLE がこの日数より古ければ知らせる（位置がずれる）。 */
export const TLE_OLD_DAYS = 14;
/** 衛星の地図・一覧の色: 障害（発生中・見込み超過）は赤、TLE が古いものは橙。 */
const SAT_RULES = (row: boolean): CellRule[] => [
  { column: "障害", op: "=", value: "障害", color: row ? "" : "#dc2626", background: row ? "#fee2e2" : "", ...(row ? { row: true } : {}) },
  { column: "TLE の経過日数", op: ">=", value: String(TLE_OLD_DAYS), color: row ? "" : "#f59e0b", background: row ? "#fef3c7" : "", ...(row ? { row: true } : {}) },
];
const TLE = `"TLE1", "TLE2"`;

/**
 * データ「衛星」: 衛星カタログの TLE・シリーズ・種別（光学・SAR・IR）・障害（障害情報の表があるとき。読んだときの状態: 障害・障害予定）。
 * 種別は MIKAGE の既定の分け方（SAR・レーダ → SAR、赤外・サーマル・IR → IR、ほかは光学）。
 */
/** 衛星の種別（光学・SAR・IR）を出す SQL の式（k は衛星カタログの種別の列）。 */
export const satKindSql = (k: string) => `CASE WHEN UPPER(${k}) LIKE '%SAR%' OR UPPER(${k}) LIKE '%RADAR%' OR ${k} LIKE '%レーダ%' THEN 'SAR'
    WHEN ${k} LIKE '%赤外%' OR ${k} LIKE '%サーマル%' OR UPPER(${k}) IN ('IR', 'TIR', 'LWIR', 'MWIR') OR UPPER(${k}) LIKE '%THERMAL%' OR UPPER(${k}) LIKE '%INFRARED%' THEN 'IR'
    ELSE '光学' END`;

export function satelliteData(r: Resolver, name = "衛星"): DataDef {
  const c = (role: string) => `s.${q(r.col(SAT, role))}`;
  const kind = r.hasCol(SAT, "kind") ? satKindSql(c("kind")) : "'光学'";
  let outage = "NULL";
  if (r.has(OUTAGE)) {
    const o = (role: string) => (r.hasCol(OUTAGE, role) ? `o.${q(r.col(OUTAGE, role))}` : null);
    // 衛星名・NORAD 番号・別名・シリーズか、衛星名のない行はシステム名で（MIKAGE の障害情報と同じ）。復旧していないもの
    const recovered = o("recovered");
    const start = o("start");
    const hit = `FROM ${r.table(OUTAGE)} o WHERE ${outageHitSql(r)}${recovered ? `
      AND (${recovered} IS NULL OR ${recovered} > NOW())` : ""}`;
    outage = `CASE WHEN EXISTS (SELECT 1 ${hit}${start ? ` AND (${start} IS NULL OR ${start} <= NOW())` : ""}) THEN '障害'
    WHEN EXISTS (SELECT 1 ${hit}) THEN '障害予定' END`;
  }
  const text = `SELECT ${c("name")} AS "衛星", ${r.hasCol(SAT, "series") ? c("series") : "NULL"} AS "シリーズ",
  ${kind} AS "種別",
  ${outage} AS "障害",
  ${c("tle1")} AS "TLE1", ${c("tle2")} AS "TLE2"
FROM ${r.table(SAT)} s
WHERE ${c("tle1")} IS NOT NULL AND ${c("tle2")} IS NOT NULL`;
  return { name, lang: "sql", text, key: "衛星", time: "-", reload: 300 };
}

const satIcons = (glyph?: string) => Object.fromEntries(Object.entries(SAT_KIND_COLORS).map(([k, color]) => [k, { color, ...(glyph ? { glyph } : {}) }]));
const satLayer = (name: string, draw: "point" | "area", glyph?: string): LayerSpec => ({
  name, draw, place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color: "種別", colorMode: "category", size: "", weight: "",
  radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity: draw === "area" ? 0.7 : 1, visible: true, icons: satIcons(glyph),
});

/**
 * 地図「衛星の位置」: 衛星カタログの衛星の今の位置・今見える範囲（1 秒ごと）、今から 90 分に見える範囲（1 分ごと）と前後 15 分の軌跡（10 秒ごと）。種別で色分け、障害は赤・TLE が古いものは橙。
 * 衛星の条件・ほかの選択で絞る。
 */
export function satelliteMap(id: string, data: string, at: [number, number, number, number]): Panel {
  const d = q(data);
  const now: MapLayer = {
    id: "now", title: "今の位置", data, lang: "sql", link: "filter", tick: 1, map: [satLayer("今の位置", "point", "satellite")],
    text: `SELECT "衛星", "シリーズ", "種別", "障害",
  ROUND(SAT_LAT(${TLE}), 3) AS "緯度", ROUND(SAT_LON(${TLE}), 3) AS "経度", ROUND(SAT_ALT_KM(${TLE}), 1) AS "高度（km）",
  SAT_EPOCH("TLE1") AS "TLE の元期", CAST(DAYS_BETWEEN(SAT_EPOCH("TLE1"), NOW()) AS INTEGER) AS "TLE の経過日数",
  SAT_POINT(${TLE}) AS "SHAPE"
FROM ${d}`,
  };
  // 見える範囲（SAT_REACH。MIKAGE の衛星パスと同じ撮像可能な範囲）: 今から 90 分の合計（1 分ごと）と、今の瞬間（前後に傾けない衛星は
  // 真横の線、傾けられる衛星は面。日中だけ撮る衛星は夜はなし）
  const ahead: MapLayer = {
    id: "reach90", title: "今から 90 分に見える範囲", data, lang: "sql", link: "filter", tick: 60, map: [{ ...satLayer("今から 90 分に見える範囲", "area"), opacity: 0.3 }],
    text: `SELECT "衛星", "シリーズ", "種別", "障害", SAT_REACH("衛星", 0, 90) AS "SHAPE" FROM ${d}`,
  };
  const reach: MapLayer = {
    id: "reach", title: "今見える範囲", data, lang: "sql", link: "filter", tick: 1, map: [{ ...satLayer("今見える範囲", "area"), opacity: 0.6 }],
    text: `SELECT "衛星", "シリーズ", "種別", "障害", SAT_REACH("衛星") AS "SHAPE" FROM ${d}`,
  };
  return panel(id, "map", "衛星の位置", at, {
    data, link: "filter", tick: 10, map: [satLayer("前後 15 分の軌跡", "area")],
    text: `SELECT "衛星", "シリーズ", "種別", "障害", SAT_TRACK(${TLE}, 15, 15) AS "SHAPE" FROM ${d}`,
    layers: [ahead, reach, now], rules: SAT_RULES(false), mapOpts: { popup: true, legend: true, scale: true, follow: false },
    note: `衛星カタログの TLE から計算（SGP4。MIKAGE の撮像計画と同じ計算）。色は種別、障害は赤、TLE が ${TLE_OLD_DAYS} 日より古い衛星は橙（位置がずれる）`,
  });
}

/**
 * テンプレートの地図: 「衛星の位置」のうち、今の位置と今見える範囲だけ（軌道は隣の 3D マップで）。
 * 世界全体の表示では今見える範囲が数〜十数 px しかなく、衛星の絵の印（半径 11 px）に隠れるので、印は小さな点と衛星名に、範囲は濃く。
 */
export function satelliteNowMap(id: string, data: string, at: [number, number, number, number]): Panel {
  const all = satelliteMap(id, data, at);
  const [reach, now] = ["reach", "now"].map((x) => all.layers!.find((l) => l.id === x)!);
  return {
    ...all, text: reach.text, map: reach.map.map((x) => ({ ...x, opacity: 1 })), tick: reach.tick,
    layers: [{ ...now, map: [{ ...satLayer("今の位置", "point"), label: { text: "{衛星}" } }] }],
  };
}

/** 軌道の 3D マップの、軌道の先の長さ（分）と、はじめの見え方（日本の南の空から世界を見渡す）。高さは広さに比べて薄いので強調する。 */
const ORBIT_MINUTES = 60;
const ORBIT_VIEW: Map3dOpts = { flat: true, up: 3, view: { lon: 137, lat: 8, dist: 34_000_000, az: 0, el: 48 } };
/** 3D マップ「先 60 分の軌道」: 衛星の今の位置と、今から 60 分の軌道を高度のとおりに。種別の色・障害の色・絞り方は「衛星の位置」と同じ。 */
export function orbitMap(id: string, data: string, at: [number, number, number, number]): Panel {
  const d = q(data);
  const high = (drop: "none" | "posts") => ({ from: "column" as const, col: "高度（m）", base: "sea" as const, drop });
  const cols = `"衛星", "シリーズ", "種別", "障害", ROUND(SAT_ALT_KM(${TLE}) * 1000) AS "高度（m）", CAST(DAYS_BETWEEN(SAT_EPOCH("TLE1"), NOW()) AS INTEGER) AS "TLE の経過日数"`;
  const now: MapLayer = {
    id: "now", title: "今の位置", data, lang: "sql", link: "filter", tick: 1,
    map: [{ ...satLayer("今の位置", "point", "satellite"), height: high("posts"), label: { text: "{衛星}" } }],
    text: `SELECT ${cols}, SAT_POINT(${TLE}) AS "SHAPE" FROM ${d}`,
  };
  return panel(id, "map3d", `先 ${ORBIT_MINUTES} 分の軌道`, at, {
    data, link: "filter", tick: 60, map: [{ ...satLayer(`先 ${ORBIT_MINUTES} 分の軌道`, "area"), height: high("none") }],
    text: `SELECT ${cols}, SAT_TRACK(${TLE}, 0, ${ORBIT_MINUTES}) AS "SHAPE" FROM ${d}`,
    layers: [now], rules: SAT_RULES(false), mapOpts: { popup: true, legend: false, follow: false }, map3d: ORBIT_VIEW,
    note: `衛星カタログの TLE から計算。高さは衛星の今の高度（見やすいように ${ORBIT_VIEW.up} 倍）、縦線は真下の点まで`,
  });
}

/** 確認の古さの色（地図の点・一覧の行）: 90 日より前は赤、30 日より前は橙、ほかは青。 */
const AGE_RULES = (row: boolean): CellRule[] => row
  ? [
    { column: "経過日数", op: ">=", value: "90", color: "", background: "#fee2e2", row: true },
    { column: "経過日数", op: ">=", value: "30", color: "", background: "#fef3c7", row: true },
  ]
  : [
    { column: "経過日数", op: ">=", value: "90", color: "#dc2626", background: "" },
    { column: "経過日数", op: ">=", value: "30", color: "#f59e0b", background: "" },
    { column: "経過日数", op: "<", value: "30", color: "#2563eb", background: "" },
  ];

/** 確認の古さの円グラフの色（地図の点・一覧の行と同じ: 30 日より前は青、90 日まで橙、それより前は赤）。 */
const AGE_COLORS: Record<string, string> = { "7 日以内": "#2563eb", "30 日以内": "#60a5fa", "90 日以内": "#f59e0b", "90 日より前": "#dc2626" };

export const TEMPLATES: Template[] = [
  {
    id: "observations", title: "観測の件数", needs: [OBS],
    description: "観測記録の件数を、日ごと・種類ごと・活動ごと・地図・一覧で。期間（はじめは 30 日）と種類で絞る",
    make: (r) => {
      const d = "観測記録";
      const time = r.col(OBS, "imageTime");
      const kind = r.col(OBS, "kind");
      const activity = r.col(OBS, "activity");
      return {
        title: "観測の件数", description: "観測記録の件数（日ごと・種類ごと・活動ごと）", period: "30d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(OBS)}${notDeleted(r, OBS)}`, key: "OBJECTID", time }],
        links: [],
        panels: [
          panel("t1", "selector", "種類", [0, 0, 3, 2], { data: d, dock: "top", selector: { ...newSelector(), column: kind, style: "dropdown" }, text: selectorSql(d, { ...newSelector(), column: kind }) }),
          panel("t2", "number", "観測記録", [0, 0, 3, 2], { data: d, build: count(), number: { value: "", reference: "", unit: "件" } }),
          panel("t3", "number", "種類の数", [3, 0, 3, 2], { data: d, build: count({ measure: "distinct", of: kind }), number: { value: "", reference: "", unit: "種類" } }),
          panel("t4", "chart", "日ごとの件数", [6, 0, 6, 4], { data: d, build: count({ group: time, time: "day" }), chart: chart("line") }),
          panel("t5", "chart", "種類ごとの件数", [0, 2, 6, 5], { data: d, build: count({ group: kind }), chart: chart("bar") }),
          panel("t6", "chart", "活動ごとの件数", [6, 4, 6, 3], { data: d, build: count({ group: activity }), chart: chart("pie") }),
          panel("t7", "map", "観測記録の場所", [0, 7, 6, 6], { data: d, build: count(), mapOpts: { popup: true, legend: false, scale: true } }),
          panel("t8", "table", "観測記録の一覧", [6, 7, 6, 6], { data: d, build: count() }),
        ],
      };
    },
  },
  {
    id: "images", title: "新着画像", needs: [IMG],
    description: "画像カタログの枚数を、日ごと・センサーごと・範囲の地図・一覧で。期間（はじめは 7 日）",
    make: (r) => {
      const d = "画像";
      const time = r.col(IMG, "acquired");
      const sensor = r.col(IMG, "sensor");
      const id = r.col(IMG, "id");
      const angle = r.col(IMG, "angle");
      const cols = [id, time, sensor, ...(r.hasCol(IMG, "angle") ? [angle] : [])].map(q).join(", ");
      return {
        title: "新着画像", description: "画像カタログの枚数（日ごと・センサーごと）", period: "7d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(IMG)}`, key: id, time }],
        links: [],
        panels: [
          panel("t1", "number", "画像", [0, 0, 3, 2], { data: d, build: count(), number: { value: "", reference: "", unit: "枚" } }),
          panel("t2", "number", "センサーの数", [3, 0, 3, 2], { data: d, build: count({ measure: "distinct", of: sensor }), number: { value: "", reference: "", unit: "種類" } }),
          panel("t3", "chart", "日ごとの枚数", [6, 0, 6, 4], { data: d, build: count({ group: time, time: "day" }), chart: chart("bar") }),
          panel("t4", "chart", "センサーごとの枚数", [0, 2, 6, 5], { data: d, build: count({ group: sensor }), chart: chart("bar") }),
          panel("t5", "map", "画像の範囲", [6, 4, 6, 6], { data: d, build: count(), mapOpts: { popup: true, legend: false } }),
          panel("t6", "table", "新しい順", [0, 7, 6, 5], { data: d, text: `SELECT ${cols} FROM ${q(d)} ORDER BY ${q(time)} DESC` }),
        ],
      };
    },
  },
  {
    id: "done", title: "判読の進み具合", needs: [DONE, IMG],
    description: "画像のうち判読済みの割合・判読した人ごと・日ごとの判読（判読済みは画像とつなぐ）。期間（はじめは 30 日）",
    make: (r) => {
      const done = "判読済み";
      const img = "画像";
      const doneImage = r.col(DONE, "imageId");
      const imgId = r.col(IMG, "id");
      const user = r.col(DONE, "user");
      const at = r.col(DONE, "at");
      return {
        title: "判読の進み具合", description: "画像のうち判読済みのもの（判読した人・日ごと）", period: "30d",
        data: [
          { name: done, lang: "sql", text: `SELECT * FROM ${r.table(DONE)}`, key: "OBJECTID", time: at },
          { name: img, lang: "sql", text: `SELECT * FROM ${r.table(IMG)}`, key: imgId, time: r.col(IMG, "acquired") },
        ],
        links: [{ from: done, fromColumn: doneImage, to: img, toColumn: imgId }],
        panels: [
          panel("t1", "number", "判読した画像", [0, 0, 3, 2], { data: done, build: count({ measure: "distinct", of: doneImage }), number: { value: "", reference: "", unit: "枚" } }),
          panel("t2", "number", "画像", [3, 0, 3, 2], { data: img, build: count(), number: { value: "", reference: "", unit: "枚" } }),
          panel("t3", "gauge", "判読済みの割合", [6, 0, 3, 4], {
            data: img, text: `SELECT COUNT(*) * 100.0 / MAX(1, (SELECT COUNT(*) FROM ${q(img)})) AS "割合" FROM ${q(img)} WHERE ${q(imgId)} IN (SELECT ${q(doneImage)} FROM ${q(done)})`,
            gauge: { ...newGauge(), value: "割合", unit: "%", digits: 0 },
          }),
          panel("t4", "chart", "判読した人ごと", [9, 0, 3, 4], { data: done, build: count({ group: user }), chart: chart("bar") }),
          panel("t5", "chart", "日ごとの判読", [0, 2, 6, 4], { data: done, build: count({ group: at, time: "day" }), chart: chart("line") }),
          panel("t6", "chart", "センサーごとの画像", [6, 4, 6, 4], { data: img, build: count({ group: r.col(IMG, "sensor") }), chart: chart("bar") }),
          panel("t7", "table", "判読の一覧", [0, 6, 6, 5], { data: done, build: count() }),
        ],
      };
    },
  },
  {
    id: "areas", title: "地名ごとの記録", needs: [OBS, AREA],
    description: "地名ごとの観測記録の数と、地名を選んだときのその中の記録（地図・種類・一覧）。期間（はじめは 30 日）",
    make: (r) => {
      const obs = "観測記録";
      const area = "地名";
      const byOid = r.hasCol(OBS, "namedAreaObjectId");
      const inArea = r.col(OBS, "namedAreaObjectId");
      const name = r.col(AREA, "name");
      const kind = r.col(OBS, "kind");
      const areaCols = ["OBJECTID", r.col(AREA, "id"), name, r.col(AREA, "kind"), "SHAPE"].map(q).join(", ");
      // 記録の地名は、MIKAGE が入れる NAMED_AREA_OBJECTID で（なければ位置が重なるもの。数が多いと重い）
      const join = byOid ? `o.${q(inArea)} = a."OBJECTID"` : `ST_INTERSECTS(o."SHAPE", a."SHAPE") = 1`;
      return {
        title: "地名ごとの記録", description: "地名ごとの観測記録（地名を選ぶと、その中の記録）", period: "30d",
        data: [
          { name: obs, lang: "sql", text: `SELECT * FROM ${r.table(OBS)}${notDeleted(r, OBS)}`, key: "OBJECTID", time: r.col(OBS, "imageTime") },
          { name: area, lang: "sql", text: `SELECT ${areaCols} FROM ${r.table(AREA)}`, key: "OBJECTID", time: "-" },
        ],
        links: [byOid ? { from: obs, fromColumn: inArea, to: area, toColumn: "OBJECTID" } : { from: obs, fromColumn: "SHAPE", to: area, toColumn: "SHAPE", spatial: true }],
        panels: [
          panel("t1", "chart", "地名ごとの観測記録（上位 20）", [0, 0, 6, 6], {
            data: area, text: `SELECT a.${q(name)} AS ${q(name)}, COUNT(*) AS "件数" FROM ${q(area)} a JOIN ${q(obs)} o ON ${join} GROUP BY 1 ORDER BY 2 DESC LIMIT 20`,
            chart: { kind: "bar", x: name, ys: ["件数"], color: "" },
          }),
          panel("t2", "number", "観測記録", [6, 0, 3, 2], { data: obs, build: count(), number: { value: "", reference: "", unit: "件" } }),
          panel("t3", "list", "地名", [9, 0, 3, 6], { data: area, link: "none", text: `SELECT * FROM ${q(area)} ORDER BY ${q(name)}`, list: { line: `{${name}}`, sub: `{${r.col(AREA, "kind")}}`, search: true } }),
          panel("t4", "chart", "種類ごとの件数", [6, 2, 3, 4], { data: obs, build: count({ group: kind }), chart: chart("pie") }),
          panel("t5", "map", "記録の場所", [0, 6, 6, 6], { data: obs, build: count(), mapOpts: { popup: true, legend: false, follow: true } }),
          panel("t6", "table", "記録の一覧", [6, 6, 6, 6], { data: obs, build: count() }),
        ],
      };
    },
  },
  {
    id: "lastSeen", title: "個体の最後の確認", needs: [OBS],
    description: "個体（モノ）ごとに、最後に確認した日時・場所・その時の画像を、地図・一覧・詳細で。確認が古いものに色。上の欄で種別、期間は最後の確認の日時で絞る",
    make: (r) => {
      const d = "最後の確認";
      const c = (role: string) => `o.${q(r.col(OBS, role))}`;
      const member = r.has(MEMBER) && r.hasCol(OBS, "memberId");
      // 個体: 個体リスト（分類の個体）の個体はその ID、ほかはモノの ID。名前は個体名 → モノの名前 → ID
      const who = member ? `COALESCE(${c("memberId")}, ${c("objectId")})` : c("objectId");
      const name = member ? `COALESCE(m.${q(r.col(MEMBER, "name"))}, ${c("objectName")}, ${who})` : `COALESCE(${c("objectName")}, ${who})`;
      const join = member ? `\n  LEFT JOIN ${r.table(MEMBER)} m ON m.${q(r.col(MEMBER, "id"))} = ${c("memberId")}` : "";
      const deleted = r.hasCol(OBS, "deleted") ? `\n    AND ${c("deleted")} IS NULL` : "";
      const time = c("imageTime");
      const text = `SELECT * FROM (
  SELECT o."OBJECTID", ${who} AS "個体ID", ${name} AS "名前",
    ${c("kind")} AS "種別", ${c("activity")} AS "活動", ${time} AS "最後の確認",
    CAST(DAYS_BETWEEN(${time}, NOW()) AS INTEGER) AS "経過日数",
    CASE WHEN DAYS_BETWEEN(${time}, NOW()) < 7 THEN '7 日以内' WHEN DAYS_BETWEEN(${time}, NOW()) < 30 THEN '30 日以内'
      WHEN DAYS_BETWEEN(${time}, NOW()) < 90 THEN '90 日以内' ELSE '90 日より前' END AS "確認の古さ",
    ${c("imageId")} AS "画像ID", ${c("imageName")} AS "画像名", ${c("satellite")} AS "衛星", o."SHAPE",
    ROW_NUMBER() OVER (PARTITION BY ${who} ORDER BY ${time} DESC, o."OBJECTID" DESC) AS "順"
  FROM ${r.table(OBS)} o${join}
  WHERE ${c("present")} = 1 AND ${who} IS NOT NULL${deleted}
    -- 個体リストを絞るときは、ここに条件を足す（例: AND ${c("kind")} LIKE '船舶%'${member ? `、個体リストに載っている個体だけ: AND ${c("memberId")} IS NOT NULL` : ""}）
) WHERE "順" = 1`;
      const img = "その時の画像";
      const images = r.has(IMG);
      const imgId = r.col(IMG, "id");
      const kinds = { ...newSelector(), column: "種別", style: "dropdown" as const };
      const details = ["名前", "種別", "活動", "最後の確認", "経過日数", "画像名", "画像ID", "衛星", "個体ID"].map(q).join(", ");
      return {
        title: "個体の最後の確認", description: "個体ごとに最後に確認した日時・場所・その時の画像", period: "all",
        data: [
          { name: d, lang: "sql", text, key: "個体ID", time: "最後の確認" },
          ...(images ? [{
            name: img, lang: "sql" as const, key: imgId, time: "-",
            // 個体が確認された画像（範囲を地図に。個体を選ぶと、その時の画像に絞る）
            text: `SELECT * FROM ${r.table(IMG)} WHERE ${q(imgId)} IN (SELECT ${q(r.col(OBS, "imageId"))} FROM ${r.table(OBS)} WHERE ${q(r.col(OBS, "present"))} = 1)`,
          }] : []),
        ],
        links: images ? [{ from: d, fromColumn: "画像ID", to: img, toColumn: imgId }] : [],
        panels: [
          panel("t1", "selector", "種別", [0, 0, 3, 2], { data: d, dock: "top", selector: kinds, text: selectorSql(d, kinds) }),
          panel("t2", "number", "個体", [0, 0, 3, 2], { data: d, build: count(), number: { value: "", reference: "", unit: "件" } }),
          panel("t3", "number", "30 日以上確認なし", [3, 0, 3, 2], {
            data: d, text: `SELECT COUNT(*) AS "件数" FROM ${q(d)} WHERE "経過日数" >= 30`, number: { value: "件数", reference: "", unit: "件" },
          }),
          panel("t4", "chart", "確認の古さ", [6, 0, 6, 4], { data: d, build: count({ group: "確認の古さ" }), chart: { ...chart("pie"), colors: AGE_COLORS } }),
          panel("t5", "map", "最後に確認した場所", [0, 2, 6, 6], {
            data: d, text: `SELECT * FROM ${q(d)}`, mapOpts: { popup: true, legend: false, scale: true, follow: true }, rules: AGE_RULES(false),
          }),
          panel("t6", "table", "個体の一覧（確認が古い順）", [6, 4, 6, 6], {
            data: d, rules: AGE_RULES(true),
            // 個体ID も出す（押したときに、その個体だけを選ぶ）
            text: `SELECT "名前", "種別", "最後の確認", "経過日数", "活動", "画像名", "衛星", "個体ID" FROM ${q(d)} ORDER BY "最後の確認"`,
          }),
          panel("t7", "details", "選んだ個体の最後の確認", [0, 8, 6, images ? 7 : 5], { data: d, text: `SELECT ${details} FROM ${q(d)} ORDER BY "最後の確認" DESC` }),
          ...(images ? [panel("t8", "map", "その時の画像の範囲", [6, 10, 6, 5], {
            data: img, link: "filter", text: `SELECT * FROM ${q(img)}`, mapOpts: { popup: true, legend: false, follow: true },
          })] : []),
        ],
      };
    },
  },
  {
    // B4 画像の鮮度・判読の鮮度（2026-12-20）: しばらく見ていない地名が一目で分かる。期間は振り返る長さ（画像・判読の日時で絞る）
    id: "freshness", title: "画像・判読の鮮度", needs: [AREA, IMG], uses: [DONE],
    description: "地名ごとに、最後の画像・最後の判読からの日数で塗る（しばらく見ていない地名が一目で）。期間（はじめは 90 日）は振り返る長さ。上の欄で地名の種類",
    make: (r) => {
      const area = "地名";
      const img = "画像";
      const done = "判読済み";
      const hasDone = r.has(DONE);
      const a = (role: string) => q(r.col(AREA, role));
      const i = (role: string) => q(r.col(IMG, role));
      const d = (role: string) => q(r.col(DONE, role));
      const active = r.hasCol(AREA, "active") ? ` WHERE COALESCE(${a("active")}, 1) <> 0` : "";
      const areaCols = ['"OBJECTID"', a("id"), a("name"), a("kind"), '"SHAPE"'].join(", ");
      const age = (t: string) => `CASE WHEN ${t} IS NULL THEN '期間の中になし' WHEN DAYS_BETWEEN(${t}, NOW()) < 7 THEN '7 日以内' WHEN DAYS_BETWEEN(${t}, NOW()) < 30 THEN '30 日以内'
      WHEN DAYS_BETWEEN(${t}, NOW()) < 90 THEN '90 日以内' ELSE '90 日より前' END`;
      // 地名と重なる画像（期間の中）のうち最後の撮像日時、その画像の判読済みのうち最後の判読の日時
      const hits = `${q(area)} x JOIN ${q(img)} i ON ST_INTERSECTS(x."SHAPE", i."SHAPE") = 1`;
      const fresh = `SELECT a.*, li."最後の画像", CAST(DAYS_BETWEEN(li."最後の画像", NOW()) AS INTEGER) AS "画像からの日数",
    ${age('li."最後の画像"')} AS "画像の鮮度"${hasDone ? `,
    ld."最後の判読", CAST(DAYS_BETWEEN(ld."最後の判読", NOW()) AS INTEGER) AS "判読からの日数",
    ${age('ld."最後の判読"')} AS "判読の鮮度"` : ""}
  FROM ${q(area)} a
  LEFT JOIN (SELECT x."OBJECTID" AS k, MAX(i.${i("acquired")}) AS "最後の画像" FROM ${hits} GROUP BY x."OBJECTID") li ON li.k = a."OBJECTID"${hasDone ? `
  LEFT JOIN (SELECT x."OBJECTID" AS k, MAX(dd.${d("at")}) AS "最後の判読" FROM ${hits}
    JOIN ${q(done)} dd ON dd.${d("imageId")} = i.${i("id")} GROUP BY x."OBJECTID") ld ON ld.k = a."OBJECTID"` : ""}`;
      const colors = { ...AGE_COLORS, 期間の中になし: "#6b7280" };
      const mapOf = (id: string, title: string, at: [number, number, number, number], by: string) => panel(id, "map", title, at, {
        data: area, text: fresh, map: [overlaySpec(title, "area", by, colors, 0.55)], mapOpts: { popup: true, legend: true, scale: true, follow: false },
      });
      const stale = (col: string, t: string) => `SELECT COUNT(*) AS "件数" FROM (${fresh}) WHERE "${col}" >= 30 OR "${t}" IS NULL`;
      const by = hasDone ? "判読の鮮度" : "画像の鮮度";
      const listCols = [`${a("name")} AS "地名"`, `${a("kind")} AS "種類"`, '"最後の画像"', '"画像からの日数"', ...(hasDone ? ['"最後の判読"', '"判読からの日数"'] : []), q(by)].join(", ");
      const kinds = { ...newSelector(), column: r.col(AREA, "kind"), style: "dropdown" as const };
      return {
        title: "画像・判読の鮮度", description: "地名ごとの最後の画像・最後の判読からの日数（期間は振り返る長さ）", period: "90d",
        data: [
          { name: area, lang: "sql", text: `SELECT ${areaCols} FROM ${r.table(AREA)}${active}`, key: "OBJECTID", time: "-" },
          { name: img, lang: "sql", text: `SELECT "OBJECTID", ${[i("id"), i("acquired"), i("sensor")].join(", ")}, "SHAPE" FROM ${r.table(IMG)}`, key: r.col(IMG, "id"), time: r.col(IMG, "acquired") },
          ...(hasDone ? [{ name: done, lang: "sql" as const, text: `SELECT ${[d("imageId"), d("at"), d("user")].join(", ")} FROM ${r.table(DONE)}`, key: "", time: r.col(DONE, "at") }] : []),
        ],
        links: [],
        panels: [
          panel("t1", "selector", "地名の種類", [0, 0, 3, 2], { data: area, dock: "top", selector: kinds, text: selectorSql(area, kinds) }),
          panel("t2", "number", "画像が 30 日以上ない地名", [0, 0, hasDone ? 6 : 12, 2], { data: area, text: stale("画像からの日数", "最後の画像"), number: { value: "件数", reference: "", unit: "件" } }),
          ...(hasDone ? [panel("t3", "number", "判読が 30 日以上ない地名", [6, 0, 6, 2], { data: area, text: stale("判読からの日数", "最後の判読"), number: { value: "件数", reference: "", unit: "件" } })] : []),
          mapOf("t4", "画像の鮮度", [0, 2, hasDone ? 6 : 12, 7], "画像の鮮度"),
          ...(hasDone ? [mapOf("t5", "判読の鮮度", [6, 2, 6, 7], "判読の鮮度")] : []),
          panel("t6", "table", "しばらく見ていない地名（古い順）", [0, 9, 12, 5], {
            data: area,
            text: `SELECT ${listCols} FROM (${fresh}) ORDER BY ${hasDone ? 'COALESCE("判読からの日数", 99999) DESC, ' : ""}COALESCE("画像からの日数", 99999) DESC`,
            // 期間の中にない・90 日より前は赤、30〜89 日は黄（地図の色と同じ区切り）
            rules: ["期間の中になし", "90 日より前", "90 日以内"].map((value, k) => ({ column: by, op: "=" as const, value, color: "", background: k < 2 ? "#fee2e2" : "#fef3c7", row: true })),
          }),
        ],
      };
    },
  },
  {
    id: "satellites", title: "衛星の今の位置", needs: [SAT], uses: [OUTAGE, ALIAS],
    description: `衛星カタログの衛星の今の位置と今見える範囲を地図に、今の位置と先 ${ORBIT_MINUTES} 分の軌道を 3D マップに、緯度・経度・高度・TLE の元期を一覧に（1 秒ごと）。左の衛星で絞る。TLE が ${TLE_OLD_DAYS} 日より古いものに色`,
    make: (r) => {
      const d = "衛星";
      const sats = treeSelector("satellite", ["衛星", "シリーズ", "種別"]);
      return {
        title: "衛星の今の位置", description: "衛星カタログの衛星の今の位置・今見える範囲・先 60 分の軌道・TLE の元期", period: "",
        data: [satelliteData(r, d)],
        links: [],
        panels: [
          panel("t1", "selector", "衛星", [0, 0, 2, 9], { data: d, selector: sats, text: selectorSql(d, sats) }),
          satelliteNowMap("t2", d, [2, 0, 5, 9]),
          orbitMap("t4", d, [7, 0, 5, 9]),
          panel("t3", "table", "衛星の一覧", [0, 9, 12, 6], {
            data: d, link: "filter", tick: 1, rules: SAT_RULES(true),
            text: `SELECT "衛星", "シリーズ", "種別",
  ROUND(SAT_LAT(${TLE}), 3) AS "緯度", ROUND(SAT_LON(${TLE}), 3) AS "経度", ROUND(SAT_ALT_KM(${TLE}), 1) AS "高度（km）",
  SAT_EPOCH("TLE1") AS "TLE の元期", CAST(DAYS_BETWEEN(SAT_EPOCH("TLE1"), NOW()) AS INTEGER) AS "TLE の経過日数", "障害"
FROM ${q(d)} ORDER BY "種別", "衛星"`,
          }),
        ],
      };
    },
  },

  // ---- MIKAGE の表示のテンプレート（A22, 2026-12-20）: 自分の記録・撮像率・機能の使われ方・判読の練習の成績・通報記録の確認・撮像予定の採否 ----
  {
    id: "mine", title: "自分の記録", needs: [OBS],
    description: "見ている人の観測記録（上の条件「人」の「自分」。保存しても開いた人ごとに変わる）を、日ごと・種類ごと・地図・一覧で。期間（はじめは 30 日）",
    make: (r) => {
      const d = "観測記録";
      const time = r.col(OBS, "imageTime");
      const kind = r.col(OBS, "kind");
      const by = r.col(OBS, "recordedBy");
      const who = { ...treeSelector("team", [by]), column: by, by: "person", initial: { list: [ME_KEY] } };
      return {
        title: "自分の記録", description: "見ている人の観測記録（条件「人」の自分）", period: "30d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(OBS)}${notDeleted(r, OBS)}`, key: "OBJECTID", time }],
        links: [],
        panels: [
          panel("t1", "selector", "人", [0, 0, 3, 2], { data: d, dock: "top", selector: who, text: selectorSql(d, who) }),
          panel("t2", "number", "記録", [0, 0, 3, 2], { data: d, build: count(), number: { value: "", reference: "", unit: "件" } }),
          panel("t3", "number", "画像", [3, 0, 3, 2], { data: d, build: count({ measure: "distinct", of: r.col(OBS, "imageId") }), number: { value: "", reference: "", unit: "枚" } }),
          panel("t4", "chart", "日ごとの記録", [6, 0, 6, 4], { data: d, build: count({ group: time, time: "day" }), chart: chart("bar") }),
          panel("t5", "chart", "種類ごとの記録", [0, 2, 6, 5], { data: d, build: count({ group: kind }), chart: chart("bar") }),
          panel("t6", "map", "記録の場所", [6, 4, 6, 6], { data: d, build: count(), mapOpts: { popup: true, legend: false, scale: true } }),
          panel("t7", "table", "記録の一覧", [0, 7, 6, 5], { data: d, build: count() }),
        ],
      };
    },
  },
  {
    id: "captureRate", title: "撮像率", needs: [HISTORY],
    description: "撮像依頼の出力履歴のうち採用したものの撮像結果（定期照合の 撮像済み・未撮像）から、撮像率・日ごと・チームごと・衛星ごと・未撮像の一覧。期間（はじめは 30 日）",
    make: (r) => {
      const d = "採用した依頼";
      const day = r.col(HISTORY, "targetDate");
      const cap = q(r.col(HISTORY, "captured"));
      const team = r.col(HISTORY, "group");
      const sat = r.col(HISTORY, "satellite");
      const rate = (g: string) => `SELECT ${q(g)} AS "項目", ROUND(SUM(CASE WHEN ${cap} = '撮像済み' THEN 1 ELSE 0 END) * 100.0 / MAX(1, SUM(CASE WHEN ${cap} IN ('撮像済み', '未撮像') THEN 1 ELSE 0 END)), 1) AS "撮像率（%）" FROM ${q(d)} GROUP BY 1 ORDER BY 2`;
      return {
        title: "撮像率", description: "採用した依頼の撮像結果（定期照合）", period: "30d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(HISTORY)} WHERE ${q(r.col(HISTORY, "result"))} = '採用'`, key: "OBJECTID", time: day }],
        links: [],
        panels: [
          panel("t1", "gauge", "撮像率", [0, 0, 3, 4], {
            data: d, text: `SELECT ROUND(SUM(CASE WHEN ${cap} = '撮像済み' THEN 1 ELSE 0 END) * 100.0 / MAX(1, SUM(CASE WHEN ${cap} IN ('撮像済み', '未撮像') THEN 1 ELSE 0 END)), 1) AS "撮像率" FROM ${q(d)}`,
            gauge: { ...newGauge(), value: "撮像率", unit: "%", digits: 1 },
          }),
          panel("t2", "number", "未撮像", [3, 0, 3, 2], { data: d, text: `SELECT COUNT(*) AS "未撮像" FROM ${q(d)} WHERE ${cap} = '未撮像'`, number: { value: "未撮像", reference: "", unit: "件" } }),
          panel("t3", "number", "結果待ち", [3, 2, 3, 2], { data: d, text: `SELECT COUNT(*) AS "結果待ち" FROM ${q(d)} WHERE COALESCE(${cap}, '') = ''`, number: { value: "結果待ち", reference: "", unit: "件" } }),
          panel("t4", "chart", "日ごとの撮像結果", [6, 0, 6, 4], { data: d, build: count({ group: day, time: "day", split: r.col(HISTORY, "captured") }), chart: chart("line") }),
          panel("t5", "chart", "チームごとの撮像率", [0, 4, 6, 4], { data: d, text: rate(team), chart: chart("bar") }),
          panel("t6", "chart", "衛星ごとの撮像率", [6, 4, 6, 4], { data: d, text: rate(sat), chart: chart("bar") }),
          panel("t7", "table", "未撮像の一覧", [0, 8, 12, 5], {
            data: d, text: `SELECT ${[day, r.col(HISTORY, "name"), team, sat, r.col(HISTORY, "reason")].map(q).join(", ")} FROM ${q(d)} WHERE ${cap} = '未撮像' ORDER BY ${q(day)} DESC`,
          }),
        ],
      };
    },
  },
  {
    id: "featureUse", title: "機能の使われ方", needs: [USE],
    description: "MIKAGE の機能の使われ方（回数・時間・使った人の数）を、日ごと・機能ごと・ドックごと・担当ごとに。期間（はじめは 30 日）",
    make: (r) => {
      const d = "機能の使われ方";
      const day = r.col(USE, "date");
      const n = r.col(USE, "count");
      const feature = r.col(USE, "feature");
      return {
        title: "機能の使われ方", description: "MIKAGE の機能の回数・時間・使った人の数", period: "30d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(USE)}`, key: "OBJECTID", time: day }],
        links: [],
        panels: [
          panel("t1", "number", "使った回数", [0, 0, 3, 2], { data: d, build: count({ measure: "sum", of: n }), number: { value: "", reference: "", unit: "回" } }),
          panel("t2", "number", "使った人", [3, 0, 3, 2], { data: d, build: count({ measure: "distinct", of: r.col(USE, "user") }), number: { value: "", reference: "", unit: "人" } }),
          panel("t3", "chart", "日ごとの回数", [6, 0, 6, 4], { data: d, build: count({ group: day, time: "day", measure: "sum", of: n }), chart: chart("line") }),
          panel("t4", "chart", "機能ごとの回数", [0, 2, 6, 6], { data: d, build: count({ group: feature, measure: "sum", of: n }), chart: chart("bar") }),
          panel("t5", "chart", "ドックごとの回数", [6, 4, 6, 4], { data: d, build: count({ group: r.col(USE, "dock"), measure: "sum", of: n }), chart: chart("bar") }),
          panel("t6", "chart", "担当ごとの回数", [6, 8, 6, 4], { data: d, build: count({ group: r.col(USE, "roles"), measure: "sum", of: n }), chart: chart("pie") }),
          panel("t7", "chart", "機能ごとの時間（分）", [0, 8, 6, 4], { data: d, build: count({ group: feature, measure: "sum", of: r.col(USE, "minutes") }), chart: chart("bar") }),
        ],
      };
    },
  },
  {
    id: "training", title: "判読の練習の成績", needs: [TRAINING],
    description: "判読の練習の結果（点・合格・見落とし）を、人ごと・コースごと・日ごと・一覧で。期間（はじめは今年）",
    make: (r) => {
      const d = "練習の結果";
      const at = r.col(TRAINING, "FINISHED");
      const score = r.col(TRAINING, "SCORE");
      const who = r.col(TRAINING, "USER_NAME");
      const passed = q(r.col(TRAINING, "PASSED"));
      return {
        title: "判読の練習の成績", description: "判読の練習の点・合格・見落とし", period: "thisYear",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(TRAINING)}`, key: "OBJECTID", time: at }],
        links: [],
        panels: [
          panel("t1", "number", "平均点", [0, 0, 3, 2], { data: d, build: count({ measure: "avg", of: score }), number: { value: "", reference: "", unit: "点" } }),
          panel("t2", "gauge", "合格の割合", [3, 0, 3, 4], {
            data: d, text: `SELECT ROUND(SUM(CASE WHEN ${passed} IN (1, '1', 'はい', '合格') THEN 1 ELSE 0 END) * 100.0 / MAX(1, COUNT(*)), 1) AS "合格の割合" FROM ${q(d)}`,
            gauge: { ...newGauge(), value: "合格の割合", unit: "%", digits: 0 },
          }),
          panel("t3", "number", "解いた数", [0, 2, 3, 2], { data: d, build: count(), number: { value: "", reference: "", unit: "回" } }),
          panel("t4", "chart", "人ごとの平均点", [6, 0, 6, 4], { data: d, build: count({ group: who, measure: "avg", of: score }), chart: chart("bar") }),
          panel("t5", "chart", "コースごとの平均点", [0, 4, 6, 4], { data: d, build: count({ group: r.col(TRAINING, "COURSE_NAME"), measure: "avg", of: score }), chart: chart("bar") }),
          panel("t6", "chart", "日ごとの平均点", [6, 4, 6, 4], { data: d, build: count({ group: at, time: "day", measure: "avg", of: score }), chart: chart("line") }),
          panel("t7", "table", "結果の一覧", [0, 8, 12, 5], {
            data: d, text: `SELECT ${[at, who, r.col(TRAINING, "TITLE"), score, r.col(TRAINING, "PASSED"), r.col(TRAINING, "FOUND"), r.col(TRAINING, "MISSED"), r.col(TRAINING, "EXTRA")].map(q).join(", ")} FROM ${q(d)} ORDER BY ${q(at)} DESC`,
          }),
        ],
      };
    },
  },
  {
    id: "alertCheck", title: "通報記録の確認", needs: [ALERT],
    description: "通報記録（通報した観測記録・フォーマット・通報者・手動）を、日ごと・フォーマットごと・通報者ごと・一覧で。期間（はじめは 7 日）",
    make: (r) => {
      const d = "通報記録";
      const at = r.col(ALERT, "reportedAt");
      const manual = q(r.col(ALERT, "manual"));
      return {
        title: "通報記録の確認", description: "通報した記録・フォーマット・通報者", period: "7d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(ALERT)}`, key: "OBJECTID", time: at }],
        links: [],
        panels: [
          panel("t1", "number", "通報した記録", [0, 0, 3, 2], { data: d, build: count(), number: { value: "", reference: "", unit: "件" } }),
          panel("t2", "number", "通報の回数", [3, 0, 3, 2], { data: d, build: count({ measure: "distinct", of: r.col(ALERT, "batch") }), number: { value: "", reference: "", unit: "回" } }),
          panel("t3", "chart", "日ごとの通報", [6, 0, 6, 4], { data: d, build: count({ group: at, time: "day" }), chart: chart("bar") }),
          panel("t4", "chart", "フォーマットごと", [0, 2, 6, 4], { data: d, build: count({ group: r.col(ALERT, "report") }), chart: chart("bar") }),
          panel("t5", "chart", "通報者ごと", [6, 4, 3, 4], { data: d, build: count({ group: r.col(ALERT, "reportedBy") }), chart: chart("bar") }),
          panel("t6", "chart", "手動・自動", [9, 4, 3, 4], { data: d, text: `SELECT CASE WHEN ${manual} = 1 THEN '手動' ELSE '自動' END AS "通報の仕方", COUNT(*) AS "件数" FROM ${q(d)} GROUP BY 1`, chart: { ...chart("pie"), x: "通報の仕方", ys: ["件数"] } }),
          panel("t7", "table", "新しい順", [0, 8, 12, 5], {
            data: d, text: `SELECT ${[at, r.col(ALERT, "report"), r.col(ALERT, "reportedBy"), r.col(ALERT, "text"), r.col(ALERT, "obsId")].map(q).join(", ")} FROM ${q(d)} ORDER BY ${q(at)} DESC`,
          }),
        ],
      };
    },
  },
  {
    id: "adoption", title: "撮像予定の採否", needs: [HISTORY],
    description: "撮像依頼の出力履歴の採否（撮像する側の採用・不採用と理由）を、日ごと・チームごと・理由ごと・一覧で。期間（はじめは 30 日）",
    make: (r) => {
      const d = "出力した依頼";
      const day = r.col(HISTORY, "targetDate");
      const adoption = r.col(HISTORY, "adoption");
      return {
        title: "撮像予定の採否", description: "出力した依頼の採否と理由", period: "30d",
        data: [{ name: d, lang: "sql", text: `SELECT * FROM ${r.table(HISTORY)} WHERE COALESCE(${q(adoption)}, '') <> ''`, key: "OBJECTID", time: day }],
        links: [],
        panels: [
          panel("t1", "chart", "採否", [0, 0, 4, 5], { data: d, build: count({ group: adoption }), chart: chart("pie") }),
          panel("t2", "chart", "日ごとの採否", [4, 0, 8, 5], { data: d, build: count({ group: day, time: "day", split: adoption }), chart: chart("line") }),
          panel("t3", "chart", "チームごとの採否", [0, 5, 6, 4], {
            data: d, chart: { kind: "bar", x: "チーム", ys: ["採用", "不採用", "不明"], color: "" },
            text: `SELECT ${q(r.col(HISTORY, "group"))} AS "チーム", ${["採用", "不採用", "不明"].map((v) => `SUM(CASE WHEN ${q(adoption)} = '${v}' THEN 1 ELSE 0 END) AS "${v}"`).join(", ")} FROM ${q(d)} GROUP BY 1 ORDER BY 1`,
          }),
          panel("t4", "chart", "採否の理由", [6, 5, 6, 4], { data: d, build: count({ group: r.col(HISTORY, "adoptionReason") }), chart: chart("bar") }),
          panel("t5", "table", "採否の一覧", [0, 9, 12, 5], {
            data: d, text: `SELECT ${[day, r.col(HISTORY, "name"), r.col(HISTORY, "group"), r.col(HISTORY, "satellite"), adoption, r.col(HISTORY, "adoptionReason"), r.col(HISTORY, "captured")].map(q).join(", ")} FROM ${q(d)} ORDER BY ${q(day)} DESC`,
          }),
        ],
      };
    },
  },
];

/** 作れないわけ（"" は作れる）。 */
export function missing(t: Template, r: Resolver): string {
  const lack = t.needs.filter((k) => !r.has(k));
  return lack.length ? `設定ファイルに ${lack.join("・")} なし` : "";
}
