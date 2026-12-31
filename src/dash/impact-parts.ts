// MIKAGE の部品が使う表（影響範囲の確認。dash/impact.ts）。部品の中のコード（このページと MIKAGE の窓口）が決まった列を読むので、
// 表の単位でだけ言う。部品を足したら 1 行足す（単体テストが、部品の名前と表の名前を確かめる）。DOM なし。
import { INPUT_PARTS, inputPart } from "./inputs";
import { MASTER_CARDS } from "./master-cards";
import { KIND_LABEL, type Panel, type PanelKind, type SelectorMode } from "./model";
import { VIEW_PARTS, viewPart } from "./views";

const SATELLITES = ["TBL_SATELLITE", "TBL_SENSOR_MODE", "TBL_SATELLITE_MODE_LINK", "TBL_SATELLITE_ALIAS"];
/** 登録までの見込み（使える地上局・受信・処理の工程）。 */
const STATIONS = ["TBL_GROUND_STATION", "TBL_GROUND_STATION_LINK", "TBL_PROCESS_STEP"];
const REQUESTS = ["TBL_IMAGING_REQUEST", "TBL_REQUEST_GROUP"];
const APPROVALS = [...REQUESTS, "TBL_REQUEST_APPROVAL"];
/** 撮像計画の計算（システムの上限・年間上限・障害・関心地域の形）。 */
const PLAN = [...REQUESTS, "TBL_REQUEST_HISTORY", "TBL_REQUEST_SHOT", "TBL_IMAGING_QUOTA", "TBL_QUOTA_SHARE", "TBL_NAMED_AREA", ...SATELLITES, "TBL_SATELLITE_OUTAGE"];
const CLASSES = ["TBL_TAXONOMY", "TBL_TAXONOMY_MEMBER"];

/** 「観測記録の作成」に混ぜる AI の結果（表示の上限を超える表なら、AI の結果だけ出さない: MIKAGE の obs_ai.py）。 */
export const FOUND = ["TBL_AI_RESULT", "TBL_DETECTION"];

/** 参考情報・イベントに紐付けるもの。 */
export const LINKED = ["TBL_IMAGE_CATALOG", "TBL_OBSERVATION", "TBL_IMAGING_REQUEST", "TBL_BUILDING"];

/** 入力の部品（dash/inputs.ts の INPUT_PARTS の id）→ 読む・書く表。 */
export const INPUT_TABLES: Record<string, string[]> = {
  review: ["TBL_IMAGE_REVIEW", "TBL_IMAGE_CATALOG", "TBL_NAMED_AREA", "TBL_OBSERVATION_AREA"],
  work: ["TBL_IMAGE_DONE", "TBL_ASSIGNMENT", "TBL_IMAGE_CATALOG"],
  check: ["TBL_OBS_REVIEW", "TBL_OBSERVATION"],
  handover: ["TBL_HANDOVER_MEMO", "TBL_OBSERVATION", "TBL_ALERT_LOG", "TBL_IMAGING_REQUEST", "TBL_ASSIGNMENT"],
  reference: ["TBL_REFERENCE_INFO", "TBL_REFERENCE_LINK", "TBL_NAMED_AREA", ...LINKED],
  events: ["TBL_EVENT", "TBL_EVENT_LINK", ...LINKED],
  approval: APPROVALS,
  interests: ["TBL_INTEREST_POINT", "TBL_INTEREST_AREA"],
  obs_new: ["TBL_IMAGE_CATALOG", "TBL_OBSERVATION", "TBL_OBSERVATION_AREA", "TBL_ASSIGNMENT", "TBL_OBS_REVIEW", "TBL_BUILDING", ...FOUND, ...CLASSES],
  obs_edit: ["TBL_OBSERVATION", ...CLASSES],
  alert: ["TBL_ALERT_LOG", "TBL_OBSERVATION", "TBL_ALERT_GEOFENCE", "TBL_NAMED_AREA", "TBL_COUNTRY", "TBL_IMAGE_CATALOG", ...SATELLITES],
  request: [...APPROVALS, "TBL_NAMED_AREA", ...SATELLITES],
  outage: ["TBL_SATELLITE_OUTAGE", ...SATELLITES],
  request_board: APPROVALS,
  request_detail: APPROVALS,
  org_areas: ["TBL_NAMED_AREA", "TBL_AREA_CATEGORY", "TBL_NAMED_AREA_LIST", "TBL_NAMED_AREA_LIST_ITEM", "TBL_IMAGING_REQUEST", "TBL_IMAGE_CATALOG"],
  plan_files: PLAN,
  quota: ["TBL_IMAGING_QUOTA", "TBL_QUOTA_SHARE", "TBL_QUOTA_SHARE_LOG", "TBL_REQUEST_HISTORY", "TBL_REQUEST_SHOT", ...REQUESTS],
};

/** 表示の部品（dash/views.ts の VIEW_PARTS の id）→ 読む表。 */
export const VIEW_TABLES: Record<string, string[]> = {
  follow: ["TBL_IMAGE_CATALOG", "TBL_OBSERVATION"],
  connections: [],
  assignments: ["TBL_ASSIGNMENT", "TBL_OBSERVATION"],
  notices: ["TBL_ALERT_LOG", "TBL_BUILDING_CHANGE", "TBL_REQUEST_APPROVAL", "TBL_REQUEST_SHOT", "TBL_IMAGE_CATALOG", "TBL_DASHBOARD_COMMENT"],
  plan_access: ["TBL_NAMED_AREA", ...SATELLITES, "TBL_SATELLITE_OUTAGE", ...STATIONS],
  next_shot: ["TBL_NAMED_AREA", ...SATELLITES, "TBL_SATELLITE_OUTAGE", ...STATIONS],
  delivery_trial: ["TBL_NAMED_AREA", ...SATELLITES, "TBL_SATELLITE_OUTAGE", ...STATIONS],
  sat_pass: SATELLITES,
  sky: ["TBL_SIGHT_TARGET", "TBL_BUILDING", "TBL_BUILDING_OPENING", ...SATELLITES, "TBL_SATELLITE_OUTAGE"],
  limit_sim: PLAN,
  hard_requests: PLAN,
  cloud_map: [],
  image_view: ["TBL_IMAGE_CATALOG"],
  ai_results: ["TBL_AI_RESULT", "TBL_OBSERVATION"],
  moving: ["TBL_IMAGE_CATALOG"],
  building_3d: ["TBL_BUILDING", "TBL_BUILDING_3D", "TBL_BUILDING_CHANGE"],
  obs_flow: ["TBL_OBSERVATION", "TBL_IMAGE_CATALOG"],
  teach_export: ["TBL_OBSERVATION", "TBL_IMAGE_CATALOG", ...CLASSES],
  talk: [],
  spatial: [],
  network: [],
  clock: [],
  factors: [],
};

/** 基礎情報のカード（dash/master-cards.ts の MASTER_CARDS の id）→ 読む表。 */
export const CARD_TABLES: Record<string, string[]> = {
  event: ["TBL_EVENT", "TBL_EVENT_LINK", "TBL_OBSERVATION"],
  area: ["TBL_NAMED_AREA", "TBL_OBSERVATION", "TBL_IMAGING_REQUEST", "TBL_BUILDING_AREA_LINK", "TBL_REFERENCE_INFO", "TBL_IMAGE_REVIEW"],
  building: ["TBL_BUILDING", "TBL_OBSERVATION", "TBL_BUILDING_CHANGE", "TBL_BUILDING_OPENING", "TBL_BUILDING_AREA_LINK", "TBL_EVENT_LINK", "TBL_ORG_LINK"],
  org: ["TBL_ORGANIZATION", "TBL_ORG_LINK", "TBL_OBSERVATION"],
};

/** ほかの MIKAGE のパネル（種類 → データのほかに読む表）。 */
export const KIND_TABLES: Record<string, string[]> = {
  presence: [...CLASSES, "TBL_NAMED_AREA"],
  card: [...CLASSES, "TBL_NAMED_AREA"],
  obsTrend: [...CLASSES, "TBL_NAMED_AREA"],
  obsUnusual: [...CLASSES, "TBL_NAMED_AREA"],
  obsChange: [...CLASSES, "TBL_NAMED_AREA"],
  obsParts: ["TBL_OBS_PART", ...CLASSES],
  satStatus: ["TBL_IMAGE_CATALOG"],
  imageCards: ["TBL_IMAGE_CATALOG", "TBL_IMAGE_REVIEW", "TBL_IMAGE_DONE", "TBL_OBSERVATION"],
};

/** 基礎情報で選ぶ条件（条件のパネルの選び方 → 読む表）。 */
export const TREE_TABLES: Partial<Record<SelectorMode, string[]>> = {
  taxonomy: CLASSES,
  satellite: ["TBL_SATELLITE", "TBL_SATELLITE_ALIAS", "TBL_SATELLITE_OUTAGE"],
  area: ["TBL_NAMED_AREA", "TBL_AREA_CATEGORY", "TBL_COUNTRY", "TBL_NAMED_AREA_LIST", "TBL_NAMED_AREA_LIST_ITEM", "TBL_INTEREST_AREA", "TBL_INTEREST_POINT"],
  team: ["TBL_REQUEST_GROUP", "TBL_USERS"],
  event: ["TBL_EVENT", "TBL_EVENT_LINK"],
  org: ["TBL_ORGANIZATION", "TBL_ORG_LINK", ...CLASSES],
};

/** パネルの種類の名前（「（MIKAGE）」なし）。 */
export const kindName = (k: PanelKind): string => KIND_LABEL[k].replace(/（MIKAGE）$/, "");
export const cardName = (id: string | undefined): string => `基礎情報のカード（${MASTER_CARDS.find((x) => x.id === id)?.label ?? ""}）`;
export const TREE_NAME = "基礎情報で選択する条件";

/** MIKAGE の部品の名前と、部品の中で使う表。 */
export function partTables(p: Panel): [string, string[]] {
  if (p.kind === "input") return [inputPart(p.input?.part)?.label ?? "", INPUT_TABLES[p.input?.part ?? ""] ?? []];
  if (p.kind === "view") return [viewPart(p.view?.part)?.label ?? "", VIEW_TABLES[p.view?.part ?? ""] ?? []];
  if (p.kind === "masterCard") return [cardName(p.masterCard?.kind), CARD_TABLES[p.masterCard?.kind ?? ""] ?? []];
  if (p.kind === "selector") return [TREE_NAME, TREE_TABLES[p.selector?.mode ?? "list"] ?? []];
  return [kindName(p.kind), KIND_TABLES[p.kind] ?? []];
}

/** この種類の表を中で使う MIKAGE の部品の名前。 */
export function partsUsing(kind: string): string[] {
  const has = (list: string[] | undefined) => Boolean(list?.includes(kind));
  return [
    ...[...INPUT_PARTS].filter((x) => has(INPUT_TABLES[x.id])).map((x) => x.label),
    ...[...VIEW_PARTS].filter((x) => has(VIEW_TABLES[x.id])).map((x) => x.label),
    ...MASTER_CARDS.filter((x) => has(CARD_TABLES[x.id])).map((x) => cardName(x.id)),
    ...(Object.keys(KIND_TABLES) as PanelKind[]).filter((k) => has(KIND_TABLES[k])).map(kindName),
    ...(Object.values(TREE_TABLES).some(has) ? [TREE_NAME] : []),
  ];
}

// ビュー（MIKAGE の tools/arcgis/dashboard_views_oracle.sql）のもとの表
export { sourcesOfView, viewNamed, viewsUsing } from "../schema/views";
