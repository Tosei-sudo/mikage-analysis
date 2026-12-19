// ひな形: よく使うダッシュボードを一式（データ・つなぐ列・パネル・期間）で作る。表と列の名前は設定ファイルから（属性名を変えていても合う）。
// DOM なし（単体テストが読む）。
import { SC } from "../core/schema.js";
import { quoteName } from "../sql/text";
import type { DataLink } from "./link";
import {
  type BuildSpec, type CellRule, type DataDef, type Panel, type PanelKind, DEFAULT_SIZE, builtPanel, defaultLink, newGauge, newList, newSelector, selectorSql,
} from "./model";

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
}

export interface Template {
  id: string;
  title: string;
  description: string;
  /** 使う表（TBL_…）。 */
  needs: string[];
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
const count = (patch: Partial<BuildSpec> = {}): BuildSpec => ({ group: "", time: "", measure: "count", of: "", split: "", ...patch });

/** パネル（build があればデータから作る SQL・グラフを入れる）。 */
function panel(id: string, kind: PanelKind, title: string, at: [number, number, number?, number?], patch: Partial<Panel> = {}): Panel {
  const [dw, dh] = DEFAULT_SIZE[kind];
  const p: Panel = {
    id, kind, title, x: at[0], y: at[1], w: at[2] ?? dw, h: at[3] ?? dh, lang: "sql", text: "", chart: null, map: [], number: null,
    body: "", script: "", pick: null, data: "", link: defaultLink(kind), build: null,
    ...(kind === "gauge" ? { gauge: newGauge() } : {}), ...(kind === "list" ? { list: newList() } : {}), ...patch,
  };
  return builtPanel(p);
}

// 円は凡例を出さない（各切れに名前と割合。狭いパネルで凡例と重ならない）
const chart = (kind: "bar" | "line" | "pie") => ({ kind, x: "", ys: [], color: "", ...(kind === "pie" ? { legend: "hide" as const } : {}) });
const notDeleted = (r: Resolver, kind: string) => (r.hasCol(kind, "deleted") ? ` WHERE ${q(r.col(kind, "deleted"))} IS NULL` : "");

const OBS = "TBL_OBSERVATION";
const IMG = "TBL_IMAGE_CATALOG";
const DONE = "TBL_IMAGE_DONE";
const AREA = "TBL_NAMED_AREA";
const MEMBER = "TBL_TAXONOMY_MEMBER";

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
];

/** 作れないわけ（"" は作れる）。 */
export function missing(t: Template, r: Resolver): string {
  const lack = t.needs.filter((k) => !r.has(k));
  return lack.length ? `設定ファイルに ${lack.join("・")} なし` : "";
}
