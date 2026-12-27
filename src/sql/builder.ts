// 「かんたん集計」と、表どうしの結合の候補・例（MIKAGE の analysis.py の Builder・build_sql・suggest_join・examples と同じ決まり）。
import { TABLES, type TableSpec } from "../core/schema";
import { AnalysisError } from "./engine";
import type { Table } from "./esri-read";
import { listText } from "./aoi";
import { quoteName, sqlQuote } from "./text";
import { type TimeBin, binLabel, binOrder, binSql, isTimeBin } from "./bins";

/** RELATIONS で、役割でなく表の OBJECTID。 */
export const OBJECT_ID = "@objectId";

type End = [table: string, role: string];

/** MIKAGE が書く 2 種類の表をつなぐキー（データ分析の RELATIONS と同じもの）。 */
const PLUGIN_RELATIONS: [End, End][] = [
  [["TBL_AI_RESULT", "imageId"], ["TBL_IMAGE_CATALOG", "id"]],
  [["TBL_OBSERVATION", "imageId"], ["TBL_IMAGE_CATALOG", "id"]],
  [["TBL_ASSIGNMENT", "imageId"], ["TBL_IMAGE_CATALOG", "id"]],
  [["TBL_REQUEST_HISTORY", "imageId"], ["TBL_IMAGE_CATALOG", "id"]],
  [["TBL_AI_RESULT", "imageId"], ["TBL_OBSERVATION", "imageId"]],
  [["TBL_AI_RESULT", "imageId"], ["TBL_ASSIGNMENT", "imageId"]],
  [["TBL_OBSERVATION", "imageId"], ["TBL_ASSIGNMENT", "imageId"]],
  [["TBL_ALERT_LOG", "obsId"], ["TBL_OBSERVATION", "id"]],
  [["TBL_OBS_PART", "recordId"], ["TBL_OBSERVATION", "id"]],
  [["TBL_EVENT_LINK", "event"], ["TBL_EVENT", "id"]],
  [["TBL_EVENT_LINK", "item"], ["TBL_IMAGE_CATALOG", "id"]],
  [["TBL_EVENT_LINK", "item"], ["TBL_OBSERVATION", "id"]],
  [["TBL_EVENT_LINK", "item"], ["TBL_IMAGING_REQUEST", "id"]],
  [["TBL_EVENT_LINK", "item"], ["TBL_BUILDING", "id"]],
  [["TBL_BUILDING_CHANGE", "building"], ["TBL_BUILDING", "id"]],
  [["TBL_OBSERVATION", "buildingId"], ["TBL_BUILDING", "id"]],
  [["TBL_OBSERVATION", "classId"], ["TBL_TAXONOMY", "id"]],
  [["TBL_OBSERVATION_AREA", "classId"], ["TBL_TAXONOMY", "id"]],
  [["TBL_BUILDING", "category"], ["TBL_AREA_CATEGORY", "id"]],
  [["TBL_REQUEST_HISTORY", "requestId"], ["TBL_IMAGING_REQUEST", "id"]],
  [["TBL_REQUEST_HISTORY", "satellite"], ["TBL_SATELLITE", "name"]],
  [["TBL_OBSERVATION", "namedAreaObjectId"], ["TBL_NAMED_AREA", OBJECT_ID]],
];

/** ネットワーク図の表の読み方（refs・edges）から、つなぐキー（カンマ区切りの複数は = で結べないので除く）。 */
function graphRelations(): [End, End][] {
  const out: [End, End][] = [];
  const byKind = new Map<string, TableSpec>();
  for (const s of TABLES) if (s.kind && !byKind.has(s.kind)) byKind.set(s.kind, s);
  const target = (kind: string, by?: string): End | null => {
    const s = byKind.get(kind);
    if (!s) return null;
    if (by === "oid") return [s.t, OBJECT_ID];
    if (by === "path") return s.pathRole ? [s.t, s.pathRole] : null;
    return s.key ? [s.t, s.key] : null;
  };
  for (const s of TABLES) {
    for (const r of s.refs || []) {
      if (r.list) continue;
      const to = target(r.kind, r.by);
      if (to) out.push([[s.t, r.role], to]);
    }
    for (const e of s.edges || []) {
      for (const [kind, role] of [e.from, e.to].filter(Boolean) as [string, string][]) {
        const to = target(kind);
        if (to) out.push([[s.t, role], to]);
      }
    }
  }
  return out;
}

export const RELATIONS: [End, End][] = (() => {
  const seen = new Set<string>();
  const out: [End, End][] = [];
  for (const pair of [...PLUGIN_RELATIONS, ...graphRelations()]) {
    const k = JSON.stringify([...pair].map((e) => e.join(".")).sort());
    if (seen.has(k) || (pair[0][0] === pair[1][0] && pair[0][1] === pair[1][1])) continue;
    seen.add(k);
    out.push(pair);
  }
  return out;
})();

/** 「かんたん集計」の集計: キー → [名前, {c} に列を入れる SQL]。 */
export const AGGREGATES: Record<string, [string, string]> = {
  count: ["件数", "COUNT(*)"],
  countDistinct: ["異なる値の数", "COUNT(DISTINCT {c})"],
  sum: ["合計", "SUM({c})"],
  avg: ["平均", "AVG({c})"],
  min: ["最小", "MIN({c})"],
  max: ["最大", "MAX({c})"],
};
export const JOIN_TYPES: Record<"inner" | "left", [string, string]> = {
  inner: ["両方にある行のみ（内部結合）", "JOIN"],
  left: ["左の行をすべて保持（左外部結合）", "LEFT JOIN"],
};

const ID_COLUMNS = new Set(["objectid", "fid", "gid", "oid", "globalid", "shape", "shape_length", "shape_area", "shape__length", "shape__area"]);

/** 表の、関係が指す列: 役割の属性か、OBJECTID（列を読む前は OBJECTID）。どちらもなければ null。 */
function keyOf(table: Table, role: string): string | null {
  const known = new Set(table.columns.map((c) => c.name.toLowerCase()));
  if (role === OBJECT_ID) {
    const oid = table.columns.find((c) => c.oid)?.name;
    return oid ?? (known.size ? null : "OBJECTID");
  }
  const name = table.roles[role];
  return name && (!known.size || known.has(name.toLowerCase())) ? name : null;
}

/** left と right をつなぐ列: 役割の関係、なければ同じ名前の属性（ID 以外）、なければ同じ役割。 */
export function suggestJoin(left: Table, right: Table): [string, string] | null {
  for (const [[ka, ra], [kb, rb]] of RELATIONS) {
    const ways: [End, End][] = [[[ka, ra], [kb, rb]], [[kb, rb], [ka, ra]]];
    for (const [[k1, r1], [k2, r2]] of ways) {
      if (left.kind === k1 && right.kind === k2) {
        const a = keyOf(left, r1);
        const b = keyOf(right, r2);
        if (a && b) return [a, b];
      }
    }
  }
  const lefts = new Map(left.columns.map((c) => [c.name.toLowerCase(), c.name]));
  for (const c of right.columns) if (lefts.has(c.name.toLowerCase()) && !ID_COLUMNS.has(c.name.toLowerCase())) return [lefts.get(c.name.toLowerCase())!, c.name];
  for (const [role, name] of Object.entries(left.roles)) if (role in right.roles && role !== "note" && role !== "id") return [name, right.roles[role]];
  return null;
}

// ---- 「かんたん集計」 ----------------------------------------------------------------------------

export interface Join {
  table: string;
  left: string;
  right: string;
  type: "inner" | "left";
  /** 左の列の表（別名）。"" は基の表。 */
  of: string;
}
export interface Figure {
  function: string;
  /** "別名.列"（件数は ""）。 */
  column: string;
  name: string;
}
export interface Builder {
  table: string;
  joins: Join[];
  where: string;
  /** まとめる "別名.列"。 */
  group: string[];
  /** 日時のまとめる列のまとめ方（"別名.列" → 月ごと・月（1〜12 月）など。なしはそのまま）。 */
  bins?: Record<string, TimeBin>;
  figures: Figure[];
  /** 1 つ目の集計の大きい順。 */
  descending: boolean;
  limit: number;
  /** AOI の中の記録だけに（位置を見る表の別名・AOI の並び・まわりの km）。 */
  aoi?: BuilderAoi;
}
export interface BuilderAoi { of: string; items: string[]; km: string }

export const newBuilder = (b: Partial<Builder> = {}): Builder => ({ table: "", joins: [], where: "", group: [], figures: [], descending: true, limit: 0, ...b });
export const newJoin = (table: string, left: string, right: string, type: "inner" | "left" = "inner", of = ""): Join => ({ table, left, right, type, of });
export const newFigure = (fn = "count", column = "", name = ""): Figure => ({ function: fn, column, name });

export function builderOf(value: any): Builder {
  if (!value || typeof value !== "object" || Array.isArray(value)) return newBuilder();
  const str = (v: any) => (v === null || v === undefined ? "" : String(v));
  const joins = (Array.isArray(value.joins) ? value.joins : []).filter((j: any) => j && typeof j === "object")
    .map((j: any) => newJoin(str(j.table), str(j.left), str(j.right), j.type === "left" ? "left" : "inner", str(j.of)));
  const figures = (Array.isArray(value.figures) ? value.figures : []).filter((f: any) => f && typeof f === "object")
    .map((f: any) => newFigure(f.function in AGGREGATES ? f.function : "count", str(f.column), str(f.name)));
  const limit = Number.isInteger(value.limit) && value.limit > 0 ? value.limit : 0;
  const group: string[] = (Array.isArray(value.group) ? value.group : []).filter((g: any) => typeof g === "string");
  const bins = Object.fromEntries(Object.entries(value.bins && typeof value.bins === "object" ? value.bins : {})
    .filter(([k, v]) => group.includes(k) && isTimeBin(v) && v !== "")) as Record<string, TimeBin>;
  const a = value.aoi && typeof value.aoi === "object" ? value.aoi : null;
  const items: string[] = (Array.isArray(a?.items) ? a.items : []).filter((x: any) => typeof x === "string" && x.trim());
  return newBuilder({ table: str(value.table), joins, where: str(value.where), group, ...(Object.keys(bins).length ? { bins } : {}),
    ...(items.length ? { aoi: { of: str(a.of) || "t0", items, km: str(a.km) } } : {}), figures, descending: value.descending === undefined ? true : Boolean(value.descending), limit });
}

/** 基の表（t0）と各結合（t1, t2 …）の [別名, 表]。 */
export const aliases = (b: Builder): [string, string][] => [["t0", b.table], ...b.joins.map((j, i) => [`t${i + 1}`, j.table] as [string, string])];

const ALIAS = /^t\d{1,3}$/;
function alias(a: string): string {
  if (!ALIAS.test(a || "")) throw new AnalysisError(`表の別名が t0, t1 … 以外: ${a}`);
  return a;
}
function column(ref: string): string {
  const at = ref.indexOf(".");
  return at >= 0 ? `${alias(ref.slice(0, at))}.${quoteName(ref.slice(at + 1))}` : quoteName(ref);
}
const after = (ref: string) => (ref.includes(".") ? ref.slice(ref.indexOf(".") + 1) : "");

export function figureName(f: Figure): string {
  if (f.name) return f.name;
  const label = AGGREGATES[f.function][0];
  return f.function === "count" || !f.column ? label : `${after(f.column) || f.column}の${label}`;
}

/** IN_AOI の式（形状の列・AOI の並び・まわりの km）。 */
export function aoiSql(shape: string, items: string[], km = ""): string {
  const far = km.trim() ? Number(km) : 0;
  if (!Number.isFinite(far) || far < 0) throw new AnalysisError("AOI の「周り」は 0 以上の数（km）で入力");
  return `IN_AOI(${shape}, ${sqlQuote(listText(items))}${far ? `, ${far}` : ""})`;
}

/** 条件: 書いた WHERE と、AOI。 */
function whereOf(b: Builder): string {
  const own = b.where.trim();
  if (!b.aoi?.items.length) return own;
  const aoi = aoiSql(`${alias(b.aoi.of || "t0")}.SHAPE`, b.aoi.items, b.aoi.km);
  // 書いた条件が OR でも、AOI とは「どちらも」に（コメントで終わっても閉じるように改行）
  return own ? `${aoi}\n  AND ${/\bOR\b|--/i.test(own) ? `(${own}${own.includes("--") ? "\n" : ""})` : own}` : aoi;
}

/** 「かんたん集計」の SQL。 */
export function buildSql(b: Builder): string {
  if (!b.table) throw new AnalysisError("基にする表を選択");
  const lines: string[] = [];
  const group = b.group.filter(Boolean);
  const picked: string[] = [];
  const names: string[] = [];
  const binOfGroup = (g: string): TimeBin => b.bins?.[g] ?? "";
  for (const g of group) {
    let name = after(g) || g;
    // 2 つの表の同じ属性（t0.ID, t1.ID）: 2 つ目は表つきで。
    if (names.includes(name)) name = g.replace(".", "_");
    // まとめ方つき: 「ACQ_TIME（月（1〜12 月））」
    const bin = binOfGroup(g);
    if (bin) name = `${name}（${binLabel(bin)}）`;
    names.push(name);
    picked.push(`${bin ? binSql(column(g), bin) : column(g)} AS ${quoteName(name)}`);
  }
  for (const f of b.figures) {
    if (f.function !== "count" && !f.column) throw new AnalysisError(`「${AGGREGATES[f.function][0]}」の列を選択`);
    let name = figureName(f);
    while (names.includes(name)) name += "_";
    names.push(name);
    picked.push(AGGREGATES[f.function][1].replace("{c}", f.column ? column(f.column) : "") + ` AS ${quoteName(name)}`);
  }
  lines.push("SELECT " + (picked.length ? picked : ["t0.*"]).join(",\n       "));
  lines.push(`FROM ${quoteName(b.table)} AS t0`);
  b.joins.forEach((j, i) => {
    if (!(j.table && j.left && j.right)) throw new AnalysisError(`結合 ${i + 1} の表と列を選択`);
    const a = `t${i + 1}`;
    lines.push(`${JOIN_TYPES[j.type][1]} ${quoteName(j.table)} AS ${a} ON ${alias(j.of || "t0")}.${quoteName(j.left)} = ${a}.${quoteName(j.right)}`);
  });
  const where = whereOf(b);
  if (where) lines.push(`WHERE ${where}`);
  const binned = group.some((g) => binOfGroup(g));
  const keyOf = (g: string, i: number) => {
    const bin = binOfGroup(g);
    if (!bin) return column(g);
    const order = binOrder(column(g), bin);
    // 部分（1 月・月曜…）は元の値の順。集計しないときは行ごとの値で
    return order ? (b.figures.length ? order : order.replace(/^MIN\((.*)\)$/, "$1")) : String(i + 1);
  };
  if (group.length && b.figures.length) lines.push("GROUP BY " + group.map((g, i) => (binOfGroup(g) ? String(i + 1) : column(g))).join(", "));
  // まとめ方つきの列があれば、その順（月の順など）。なければ 1 つ目の集計の大きい順
  if (b.figures.length && !binned) lines.push(`ORDER BY ${quoteName(names[group.length])} ${b.descending ? "DESC" : "ASC"}`);
  else if (group.length) lines.push("ORDER BY " + group.map(keyOf).join(", "));
  if (b.limit) lines.push(`LIMIT ${Math.trunc(b.limit)}`);
  return lines.join("\n");
}

// ---- 例 ----------------------------------------------------------------------------------------

export interface Example {
  name: string;
  sql: string;
  builder: Builder | null;
}

/** 観測記録に最寄りの関心地域を付けるとき、紐付ける遠さ（km。SQL の先頭の「設定」で変える）。 */
const NEAR_KM = 10;

/**
 * 観測記録に最寄りの関心地域を 1 つずつ付ける SQL（直近 30 日）。要る列が設定ファイルになければ null。
 * すべての組の距離を測ると、画面が何十秒も固まる。北の端・南の端までの距離を行ごとに先に求め、数の比較で遠い組を外してから測る。
 * 入れ子の地域の中（どちらも 0 km）は、南北に短い（内側の）地域にする。
 */
function nearestArea(obs: Table, area: Table): string | null {
  const [o, a] = [obs.roles, area.roles];
  if (!(o.id && o.imageTime && a.id && a.name)) return null;
  const q = quoteName;
  const cols = [o.id, o.kind, o.imageTime].filter(Boolean).map(q);
  const ends = `ST_DISTANCE_KM("SHAPE", 'LINESTRING (-180 90, 180 90)') AS 北,\n         ST_DISTANCE_KM("SHAPE", 'LINESTRING (-180 -90, 180 -90)') AS 南`;
  const used = [a.use ? `${q(a.use)} IN ('関心地域', '両方')` : "", a.active ? `(${q(a.active)} IS NULL OR ${q(a.active)} <> 0)` : ""].filter(Boolean);
  const recent = [o.deleted ? `${q(o.deleted)} IS NULL` : "", `${q(o.imageTime)} >= DATE(NOW(), '-30 days')`].filter(Boolean);
  return `-- 観測記録に最寄りの関心地域を付ける
WITH 設定 AS (
  SELECT ${NEAR_KM} AS 近さkm   -- これより遠い地域は紐付けない
),
地域 AS MATERIALIZED (
  SELECT ${q(a.id)}, ${q(a.name)}, "SHAPE",
         ${ends}
  FROM ${q(area.name)}${used.length ? `\n  WHERE ${used.join("\n    AND ")}` : ""}
),
記録 AS MATERIALIZED (
  SELECT ${cols.join(", ")}, "SHAPE",
         ${ends}
  FROM ${q(obs.name)}
  WHERE ${recent.join("\n    AND ")}
),
組 AS MATERIALIZED (
  SELECT ${cols.map((c) => `o.${c}`).join(", ")}, o."SHAPE",
         a.${q(a.id)} AS 地域ID, a.${q(a.name)} AS 関心地域,
         ST_DISTANCE_KM(o."SHAPE", a."SHAPE") AS km,
         a.北 + a.南 AS 小ささ   -- 南北に短い地域ほど大きい値
  FROM 記録 AS o
  CROSS JOIN 設定 AS s
  LEFT JOIN 地域 AS a
    ON o.北 >= a.北 - s.近さkm   -- 緯度で先に外す（速い）
   AND o.南 >= a.南 - s.近さkm
   AND ST_NEAR(o."SHAPE", a."SHAPE", s.近さkm)
),
順 AS (
  SELECT *, ROW_NUMBER() OVER (
    PARTITION BY ${q(o.id)}
    ORDER BY km, 小ささ DESC, 地域ID) AS 順位
  FROM 組
)
SELECT ${cols.join(", ")},
       地域ID AS ${q(a.id)}, 関心地域, ROUND(km, 1) AS 距離km, "SHAPE"
FROM 順
WHERE 順位 = 1`;
}

/** 設定ファイルの表に合わせた、できあいの分析（「例」に出す。保存するまで残さない）。 */
export function examples(tables: Table[]): Example[] {
  const out: Example[] = [];
  const byKind = new Map<string, Table[]>();
  for (const t of tables) {
    if (!byKind.has(t.kind)) byKind.set(t.kind, []);
    byKind.get(t.kind)!.push(t);
  }
  const first = (k: string) => (byKind.get(k) ?? [])[0];
  const add = (name: string, b: Builder) => out.push({ name, sql: buildSql(b), builder: b });
  const catalog = first("TBL_IMAGE_CATALOG");
  for (const t of byKind.get("TBL_AI_RESULT") ?? []) {
    const [image, cls, model] = [t.roles.imageId, t.roles.class, t.roles.model];
    if (!image) continue;
    const group = [`t0.${image}`, ...(cls ? [`t0.${cls}`] : [])];
    const joins: Join[] = [];
    if (catalog?.roles.id) {
      joins.push(newJoin(catalog.name, image, catalog.roles.id));
      if (catalog.roles.acquired) group.splice(1, 0, `t1.${catalog.roles.acquired}`);
    }
    add(`${t.title}: ${model ? "モデルを指定して" : ""}画像・クラスごとの件数`,
      newBuilder({ table: t.name, joins, where: model ? `t0.${quoteName(model)} = :model` : "", group, figures: [newFigure("count")] }));
    if (model) {
      add(`${t.title}: モデル・クラスごとの件数と画像の数`, newBuilder({ table: t.name, group: [`t0.${model}`, ...(cls ? [`t0.${cls}`] : [])],
        figures: [newFigure("count"), newFigure("countDistinct", `t0.${image}`, "画像の数")] }));
    }
  }
  // 登録の遅い画像: 日時の差と「今日から数えて直近 30 日」（条件はサーバーへも送られる）
  const timed = (byKind.get("TBL_IMAGE_CATALOG") ?? []).find((t) => t.roles.acquired && t.roles.registered);
  if (timed) {
    const { id, sensor, acquired, registered } = timed.roles;
    const [from, to] = [quoteName(acquired), quoteName(registered)];
    out.push({ name: `${timed.title}: 撮像から登録までの時間（直近 30 日・長い順）`, builder: null,
      sql: `SELECT ${[...[id, sensor].filter(Boolean).map(quoteName), from, to].join(", ")},\n       ROUND(HOURS_BETWEEN(${from}, ${to}), 1) AS "登録までの時間"\n`
        + `FROM ${quoteName(timed.name)}\nWHERE ${from} >= date(NOW(), '-30 days')\nORDER BY "登録までの時間" DESC` });
  }
  const obs = first("TBL_OBSERVATION");
  if (obs?.roles.kind) {
    add(`${obs.title}: 種別ごとの件数`, newBuilder({ table: obs.name, group: [`t0.${obs.roles.kind}`],
      figures: [newFigure("count"), ...(obs.roles.imageId ? [newFigure("countDistinct", `t0.${obs.roles.imageId}`, "画像の数")] : [])] }));
  }
  if (obs?.roles.imageTime && obs.roles.kind) {
    out.push({ name: `${obs.title}: 日ごと・種別ごとの件数`, builder: null,
      sql: `SELECT date(${quoteName(obs.roles.imageTime)}) AS "日", ${quoteName(obs.roles.kind)} AS "種別", COUNT(*) AS "件数"\nFROM ${quoteName(obs.name)}\n`
        + `WHERE ${quoteName(obs.roles.imageTime)} >= :from\nGROUP BY 1, 2\nORDER BY 1, 2` });
  }
  const area = first("TBL_NAMED_AREA");
  if (obs && area) {
    const sql = nearestArea(obs, area);
    if (sql) out.push({ name: `${obs.title}: 最寄りの関心地域（直近 30 日・${NEAR_KM} km 以内）`, builder: null, sql });
  }
  const e = first("TBL_EVENT");
  const x = first("TBL_EVENT_LINK");
  if (e && x && e.roles.id && x.roles.event && e.roles.name && x.roles.type) {
    add("イベント: 種類ごとの項目の数", newBuilder({ table: e.name, joins: [newJoin(x.name, e.roles.id, x.roles.event, "left")],
      group: [`t0.${e.roles.name}`, `t1.${x.roles.type}`], figures: [newFigure("countDistinct", `t1.${x.roles.item || x.roles.event}`, "項目の数")] }));
  }
  const req = first("TBL_IMAGING_REQUEST");
  if (req?.roles.status) {
    add(`${req.title}: 状態ごとの件数`, newBuilder({ table: req.name, group: [`t0.${req.roles.status}`], figures: [newFigure("count")] }));
  }
  return out;
}
