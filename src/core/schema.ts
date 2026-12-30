import SCHEMA from "../schema/mikage-schema.json";
import type { Shape } from "../icons/icons";

/** 役割 → 既定の属性名（同じ役割の属性が 2 つあれば先のもの）。MIKAGE の tools/arcgis/mikage_schema.py と同じ決め方。 */
export function rolesOf(fields: readonly { name: string; role?: string }[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of fields) if (f.role && !(f.role in out)) out[f.role] = f.name;
  return out;
}

/** MIKAGE から取り込んだ表の定義（src/schema/mikage-schema.json。npm run sync-schema で更新）から、このページが使う形。 */
export const SC: { tables: Record<string, Record<string, string>>; signInMethods: string[][] } = {
  tables: Object.fromEntries(Object.entries(SCHEMA.tables).map(([t, d]) => [t, rolesOf(d.fields)])),
  signInMethods: SCHEMA.signInMethods,
};
export const STORE_LAST = "mikage.analysis.lastConfig";
export const STORE_LOGIN = "mikage.analysis.login";
export const STORE_OPTS = "mikage.analysis.options";

// ---------------------------------------------------------------- 点の種類と、表の読み方

/** 点の種類の説明。 */
export interface KindSpec { label: string; group: string; shape: Shape; hidden?: boolean; hub?: boolean }
/** その点からほかの点への線（決まりは TABLES の説明）。 */
export interface RefSpec {
  role: string; kind: string; label: string;
  list?: boolean; by?: "oid" | "path"; hint?: string; onlyIfEmpty?: string;
  fallback?: { role: string; by?: "oid" | "path" };
}
/** 1 行 = 線の表の、線（from・to は [種類, 役割]）。 */
export interface EdgeSpec {
  from: [string, string]; to?: [string, string]; label: string;
  typed?: { type: string; item: string; hint?: string; types: Record<string, string> };
  labelRole?: string; prefix?: string; skip?: Record<string, string[]>;
}
/** 点にせず、kind の点の詳細に出す表。 */
export interface DetailSpec { kind: string; role: string; title: string; show: string[]; order?: string }
/** 表ごとの読み方（決まりは TABLES の説明）。 */
export interface TableSpec {
  t: string; at: string[]; fieldsAt?: string;
  kind?: string; key?: string; oidKey?: boolean; pathRole?: string; label?: string[]; sub?: string[];
  master?: boolean; linkedOnly?: boolean; search?: string[]; searchAs?: string;
  time?: string; ends?: string; alive?: string;
  refs?: RefSpec[]; edges?: EdgeSpec[]; detailOf?: DetailSpec;
}

/** 色のまとまり（色は順番どおりの 8 色。種類は形で分ける）。 */
export const GROUPS = [
  { id: "obs", label: "観測記録・通報", slot: 1 },
  { id: "req", label: "撮像依頼", slot: 2 },
  { id: "img", label: "画像・衛星", slot: 3 },
  { id: "evt", label: "イベント・参考情報", slot: 4 },
  { id: "org", label: "組織", slot: 5 },
  { id: "area", label: "地域", slot: 6 },
  { id: "thing", label: "対象物・分類", slot: 7 },
  { id: "bld", label: "建物", slot: 8 },
];
/** 点の種類。hidden: 最初は隠す（何にでもつながって絡まる・数が多い）。hub: 2 段目からは広げない。 */
export const KINDS: Record<string, KindSpec> = {
  obs: { label: "観測記録", group: "obs", shape: "circle" },
  alert: { label: "通報", group: "obs", shape: "triangle" },
  obsArea: { label: "不可範囲・誤検出", group: "obs", shape: "square", hidden: true },
  review: { label: "記録の確認", group: "obs", shape: "diamond", hidden: true },
  request: { label: "撮像依頼", group: "req", shape: "circle" },
  group: { label: "依頼グループ", group: "req", shape: "square", hub: true },
  shot: { label: "撮像の範囲", group: "req", shape: "diamond" },
  image: { label: "画像", group: "img", shape: "square" },
  ai: { label: "AI 結果", group: "img", shape: "triangle", hidden: true },
  satellite: { label: "衛星", group: "img", shape: "diamond", hidden: true, hub: true },
  event: { label: "イベント", group: "evt", shape: "circle" },
  ref: { label: "参考情報", group: "evt", shape: "square" },
  org: { label: "組織", group: "org", shape: "circle" },
  area: { label: "共有の地域", group: "area", shape: "circle" },
  category: { label: "カテゴリー", group: "area", shape: "square", hub: true },
  areaList: { label: "管理番号リスト", group: "area", shape: "diamond", hub: true },
  country: { label: "国", group: "area", shape: "triangle", hidden: true, hub: true },
  thing: { label: "対象物", group: "thing", shape: "circle" },
  class: { label: "分類", group: "thing", shape: "square", hub: true },
  member: { label: "既知の個体", group: "thing", shape: "diamond" },
  building: { label: "建物", group: "bld", shape: "square" },
  opening: { label: "開口部", group: "bld", shape: "diamond" },
  sight: { label: "見通しの対象", group: "bld", shape: "triangle" },
};
export const KIND_ORDER = Object.keys(KINDS);

/**
 * 表ごとの読み方。at: 設定ファイルの項目（[] は配列の要素ごと。値は URL か { url, fields, where }）。fieldsAt: url の横の
 * 属性名の対応の項目。kind: 1 行 = 1 点の表、key: 点の ID の役割（oidKey: 空なら OBJECTID）、label: 名前の役割（最初の空でない値）。
 * refs: その点からほかの点への線（list: カンマ区切りの複数、by: oid＝OBJECTID・path＝分類のパスで指す）。
 * edges: 1 行 = 線の表（typed: 項目の種類 ITEM_TYPE と項目 ID ITEM_ID で指す）。detailOf: 点にせず、その点の詳細に出す表。
 * time: 「全部」で期間を絞る役割。ends: 期間に重なる行（終了が期間の始まりより後か空）。alive: 空の行だけ（削除日時）。
 * master: 最初にまとめて読む基礎情報（名前の引き当てと、探す・たどるのに使う）。linkedOnly: 「全部」でも、たどった ID だけ読む。
 */
export const TABLES: TableSpec[] = [
  { t: "TBL_NAMED_AREA", at: ["namedAreas", "alertReports.namedAreas"], kind: "area", key: "id", oidKey: true, label: ["name", "id"], sub: ["kind", "id"],
    master: true, search: ["name", "kana", "alias", "id"],
    refs: [{ role: "parent", kind: "area", label: "上位" }, { role: "category", kind: "category", label: "カテゴリー" },
           { role: "country", kind: "country", label: "国" }] },
  { t: "TBL_AREA_CATEGORY", at: ["namedAreas.categories"], kind: "category", key: "id", label: ["name", "id"], master: true, search: ["name"],
    refs: [{ role: "parent", kind: "category", label: "上位" }] },
  { t: "TBL_NAMED_AREA_LIST", at: ["namedAreas.lists"], kind: "areaList", key: "id", label: ["name"], sub: ["share", "team"], master: true, search: ["name"] },
  { t: "TBL_NAMED_AREA_LIST_ITEM", at: ["namedAreas.listItems"], master: true,
    edges: [{ from: ["areaList", "list"], to: ["area", "areaId"], label: "リスト" }] },
  { t: "TBL_COUNTRY", at: ["alertReports.countries", "namedAreas.countries"], kind: "country", key: "code", label: ["name", "code"], master: true },
  { t: "TBL_ORGANIZATION", at: ["organizations"], kind: "org", key: "id", label: ["name", "id"], sub: ["kind", "nameEn"], master: true,
    search: ["name", "kana", "alias", "nameEn"],
    refs: [{ role: "parent", kind: "org", label: "上位" }, { role: "country", kind: "country", label: "国" }] },
  { t: "TBL_ORG_LINK", at: ["organizations.links"], master: true,
    edges: [{ from: ["org", "org"], typed: { type: "type", item: "item", hint: "label",
      types: { member: "member", class: "class", thing: "thing", observation: "obs", namedArea: "area", building: "building", event: "event", referenceInfo: "ref" } },
      labelRole: "kind", label: "組織" }] },
  { t: "TBL_TAXONOMY", at: ["observationStores[].taxonomyTable"], kind: "class", key: "id", pathRole: "path", label: ["path"], master: true, search: ["path"] },
  { t: "TBL_TAXONOMY_MEMBER", at: ["observationStores[].taxonomyTable.members"], kind: "member", key: "id", label: ["name"], sub: ["path"], master: true,
    search: ["name", "aliases"], refs: [{ role: "path", kind: "class", by: "path", label: "分類" }] },
  { t: "TBL_REQUEST_GROUP", at: ["requestStores[].groups"], fieldsAt: "groupFields", kind: "group", key: "name", label: ["name"], sub: ["note"], master: true,
    search: ["name"], refs: [{ role: "parent", kind: "group", label: "上位" }] },
  { t: "TBL_SATELLITE", at: ["satelliteCatalogs[]"], kind: "satellite", key: "name", label: ["name"], sub: ["series", "kind"], master: true },
  { t: "TBL_BUILDING", at: ["buildings"], kind: "building", key: "id", label: ["name", "id"], sub: ["state", "id"], search: ["name", "id"],
    refs: [{ role: "category", kind: "category", label: "用途" }] },
  { t: "TBL_BUILDING_AREA_LINK", at: ["buildings.areaLinks", "sight.areaLinks"],
    edges: [{ from: ["building", "building"], to: ["area", "namedArea"], labelRole: "kind", label: "地域", skip: { kind: ["外した"] } }] },
  { t: "TBL_BUILDING_OPENING", at: ["buildings.openings", "sight.openings"], kind: "opening", key: "id", label: ["name", "id"], sub: ["kind", "state"],
    refs: [{ role: "building", kind: "building", label: "建物" }] },
  { t: "TBL_SIGHT_TARGET", at: ["sight.targets"], kind: "sight", key: "id", label: ["name", "id"],
    refs: [{ role: "opening", kind: "opening", label: "開口部" }, { role: "namedArea", kind: "area", label: "地域" }] },
  { t: "TBL_BUILDING_CHANGE", at: ["buildings.changes"],
    edges: [{ from: ["building", "building"], to: ["image", "image"], label: "変更を確認した画像" }],
    detailOf: { kind: "building", role: "building", title: "建物の変更記録", show: ["field", "old", "new", "source", "image"], order: "id" } },
  { t: "TBL_BUILDING_3D", at: ["buildings.threeD", "sight.buildings3d"],
    detailOf: { kind: "building", role: "id", title: "建物の 3D", show: ["lod", "source", "sourceDate"] } },
  { t: "TBL_OBSERVATION", at: ["observationStores[].url"], fieldsAt: "fields", kind: "obs", key: "id", oidKey: true, label: ["objectName", "kind"],
    sub: ["imageTime", "kind"], time: "imageTime", alive: "deleted", search: ["objectName"], searchAs: "thing",
    refs: [{ role: "objectId", kind: "thing", label: "対象物", hint: "objectName" }, { role: "imageId", kind: "image", label: "画像" },
           { role: "classId", kind: "class", label: "分類", fallback: { role: "kind", by: "path" } }, { role: "memberId", kind: "member", label: "個体" },
           { role: "buildingId", kind: "building", label: "建物" }, { role: "namedAreaObjectId", kind: "area", by: "oid", label: "地域" },
           { role: "aiResultId", kind: "ai", label: "AI 結果" }, { role: "satellite", kind: "satellite", label: "衛星" }] },
  { t: "TBL_OBS_PART", at: ["observationStores[].parts"],
    detailOf: { kind: "obs", role: "recordId", title: "可動部", show: ["name", "state", "angle", "value"] } },
  { t: "TBL_OBSERVATION_AREA", at: ["observationStores[].areas"], kind: "obsArea", key: "id", oidKey: true, label: ["unseen", "note"], sub: ["imageTime"],
    time: "imageTime", alive: "deleted", refs: [{ role: "imageId", kind: "image", label: "画像" }] },
  { t: "TBL_OBS_REVIEW", at: ["observationStores[].reviews"], kind: "review", key: "id", oidKey: true, label: ["areaName", "imageName"], sub: ["state", "submittedAt"],
    time: "submittedAt",
    refs: [{ role: "imageId", kind: "image", label: "画像" }, { role: "areaId", kind: "area", label: "地域" },
           { role: "records", kind: "obs", list: true, label: "確認した記録" }] },
  { t: "TBL_ALERT_LOG", at: ["alertReports.table"], kind: "alert", key: "batch", oidKey: true, label: ["report"], sub: ["reportedAt", "reportedBy"],
    time: "reportedAt", refs: [{ role: "obsId", kind: "obs", label: "通報した記録", onlyIfEmpty: "itemType" }] },
  { t: "TBL_IMAGE_CATALOG", at: ["imageCatalogs[]"], kind: "image", key: "id", label: ["id"], sub: ["acquired", "sensor"], linkedOnly: true, search: ["id"],
    refs: [{ role: "sensor", kind: "satellite", label: "センサー" }] },
  { t: "TBL_AI_RESULT", at: ["aiResultSources[]"], kind: "ai", key: "id", oidKey: true, label: ["kind", "class"], sub: ["score", "model"], time: "detectedAt",
    refs: [{ role: "imageId", kind: "image", label: "画像" }] },
  { t: "TBL_IMAGE_REVIEW", at: ["imageReviews"], time: "imageTime",
    edges: [{ from: ["image", "imageId"], to: ["area", "areaId"], labelRole: "rating", label: "画像の評価", prefix: "評価 " }] },
  { t: "TBL_IMAGING_REQUEST", at: ["requestStores[].url"], fieldsAt: "fields", kind: "request", key: "id", label: ["name", "managementNo"], sub: ["managementNo", "status"],
    ends: "end", search: ["name", "managementNo", "identificationNo"],
    refs: [{ role: "namedAreaId", kind: "area", label: "地域" }, { role: "group", kind: "group", label: "依頼グループ" },
           { role: "satellites", kind: "satellite", list: true, label: "衛星" }] },
  { t: "TBL_REQUEST_HISTORY", at: ["requestStores[].history"], fieldsAt: "historyFields", time: "targetDate",
    edges: [{ from: ["request", "requestId"], to: ["shot", "shotId"], label: "出力" },
            { from: ["request", "requestId"], to: ["image", "imageId"], label: "撮像" },
            { from: ["request", "requestId"], to: ["request", "mergedInto"], label: "まとめ先" }] },
  { t: "TBL_REQUEST_SHOT", at: ["requestStores[].shots"], fieldsAt: "shotFields", kind: "shot", key: "shotId", oidKey: true, label: ["satellite", "day"],
    sub: ["day", "system"], time: "targetDate",
    refs: [{ role: "requestId", kind: "request", label: "依頼" }, { role: "requestIds", kind: "request", list: true, label: "依頼" },
           { role: "imageId", kind: "image", label: "画像" }, { role: "satellite", kind: "satellite", label: "衛星" }] },
  { t: "TBL_REQUEST_APPROVAL", at: ["requestStores[].approvals"], fieldsAt: "approvalFields",
    detailOf: { kind: "request", role: "requestId", title: "承認の記録", show: ["at", "action", "actor", "note"], order: "at" } },
  { t: "TBL_REQUEST_AREA_CHANGE", at: ["requestStores[].areaChanges"], fieldsAt: "areaChangeFields",
    detailOf: { kind: "request", role: "requestId", title: "範囲の変更記録", show: ["action", "areaId", "reason"] } },
  { t: "TBL_EVENT", at: ["events.layer"], kind: "event", key: "id", oidKey: true, label: ["name"], sub: ["kind", "status"], ends: "end", search: ["name"] },
  { t: "TBL_EVENT_LINK", at: ["events.links"],
    edges: [{ from: ["event", "event"], typed: { type: "type", item: "item", hint: "label",
      types: { image: "image", observation: "obs", request: "request", building: "building" } }, label: "イベント" }] },
  { t: "TBL_REFERENCE_INFO", at: ["referenceInfo.layer"], kind: "ref", key: "id", oidKey: true, label: ["title"], sub: ["source", "time"], time: "time",
    search: ["title", "source"], refs: [{ role: "areaId", kind: "area", label: "地域" }] },
  { t: "TBL_REFERENCE_LINK", at: ["referenceInfo.links"],
    edges: [{ from: ["ref", "info"], typed: { type: "type", item: "item", hint: "label",
      types: { event: "event", thing: "thing", observation: "obs", building: "building" } }, label: "参考情報" }] },
];
/** SQL だけで使う表（ネットワーク図には出さない）の、設定ファイルの項目。 */
export const SQL_ONLY: TableSpec[] = [
  { t: "TBL_SENSOR_MODE", at: ["sensorCatalogs[]"] },
  { t: "TBL_SATELLITE_MODE_LINK", at: ["satelliteModes"] },
  { t: "TBL_GROUND_STATION", at: ["groundStations"] },
  { t: "TBL_GROUND_STATION_LINK", at: ["groundStations.links"] },
  { t: "TBL_PROCESS_STEP", at: ["groundStations.steps"] },
  { t: "TBL_SATELLITE_ALIAS", at: ["satelliteAliases", "satelliteAliases[]"] },
  { t: "TBL_ALERT_RULE", at: ["alertReports.rules"] },
  { t: "TBL_ALERT_GEOFENCE", at: ["alertReports.geofences"] },
  { t: "TBL_ASSIGNMENT", at: ["assignments"] },
  { t: "TBL_IMAGE_DONE", at: ["imageDone"] },
  { t: "TBL_HANDOVER_MEMO", at: ["handover.table"] },
  { t: "TBL_DETECTION", at: ["detectionOutputs[]"] },
  { t: "TBL_PLACE_NAME", at: ["geocoders[]"] },
  { t: "TBL_IMAGING_QUOTA", at: ["requestStores[].quotas"], fieldsAt: "quotaFields" },
  { t: "TBL_QUOTA_SHARE", at: ["requestStores[].quotaShares"], fieldsAt: "quotaShareFields" },
  { t: "TBL_INTEREST_POINT", at: ["interests.points"] },
  { t: "TBL_INTEREST_AREA", at: ["interests.areas"] },
  { t: "TBL_SATELLITE_OUTAGE", at: ["satelliteOutages"] },
  { t: "TBL_GLOSSARY", at: ["glossary"] },
  { t: "TBL_IMAGE_CORRECTION", at: ["imageCorrections"] },
  { t: "TBL_FEATURE_USE", at: ["featureUse"] },
  { t: "TBL_IMAGE_DONE", at: ["imageDone"] },
  { t: "TBL_TRAINING_EXERCISE", at: ["training.exercises.exercises"] },
  { t: "TBL_TRAINING_ANSWER", at: ["training.exercises.answers"] },
  { t: "TBL_TRAINING_RESULT", at: ["training.exercises.results"] },
  { t: "TBL_DASHBOARD_COMMENT", at: ["dashboardComments"] },
  { t: "TBL_USERS", at: ["users"] },
  // チケット管理（書くのは MIKAGE の入力の窓口だけ）。だれが何をウォッチしているか（watches）と、画面の設定の JSON（settings）は出さない
  { t: "TBL_TICKET", at: ["tickets"] },
  { t: "TBL_TICKET_PROJECT", at: ["tickets.projects"] },
  { t: "TBL_TICKET_OPTION", at: ["tickets.options"] },
  { t: "TBL_TICKET_COMMENT", at: ["tickets.comments"] },
  { t: "TBL_TICKET_CHANGE", at: ["tickets.changes"] },
  { t: "TBL_TICKET_LINK", at: ["tickets.links"] },
  { t: "TBL_TICKET_WORK", at: ["tickets.works"] },
  { t: "TBL_TICKET_PLAN", at: ["tickets.plans"] },
  // ナレッジ（書くのは MIKAGE の入力の窓口だけ）。版の表（revisions）には人の下書きと差し戻しの理由があるので出さない
  { t: "TBL_KNOWLEDGE", at: ["knowledge"] },
  { t: "TBL_KNOWLEDGE_LINK", at: ["knowledge.links"] },
  { t: "TBL_KNOWLEDGE_FIGURE", at: ["knowledge.figures"] },
  // データの変更の記録（分類の統合・名前の変更）。前の値の表（items）は、元に戻すための中身（JSON）だけなので出さない
  { t: "TBL_DATA_CHANGE", at: ["dataChanges"] },
];
/** 設定ファイルから読むすべての表（MIKAGE の表の定義の順）。 */
export const ALL_SPECS: TableSpec[] = (() => {
  const by = new Map([...TABLES, ...SQL_ONLY].map((s) => [s.t, s]));
  return Object.keys(SCHEMA.tables).filter((t) => by.has(t)).map((t) => by.get(t)!);
})();
export const TABLE_OF = Object.fromEntries(TABLES.map((s) => [s.t, s]));
/** 表のある種類（ない種類＝対象物は、ID と名前だけで完結する）。 */
export const KIND_HAS_TABLE = new Set(TABLES.map((s) => s.kind).filter(Boolean));
