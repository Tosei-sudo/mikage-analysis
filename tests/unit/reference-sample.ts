// リファレンスの例を動かす見本の表（「はじめに ▸ 例で使う見本の表」に中身を載せる）。
import type { Area } from "../../src/dash/places";
import type { ColumnType } from "../../src/sql/engine";

const box = (w: number, s: number, e: number, n: number) => `POLYGON ((${w} ${s}, ${e} ${s}, ${e} ${n}, ${w} ${n}, ${w} ${s}))`;
type Rows = (string | number | null)[][];
type Def = [name: string, columns: [string, ColumnType][], rows: Rows];
const cols = (text: string): [string, ColumnType][] => text.split(" ").map((c) => (c.endsWith("#") ? [c.slice(0, -1), "INTEGER"] : c.endsWith("~") ? [c.slice(0, -1), "REAL"] : [c, "TEXT"]));

const OBS: Def = ["TBL_OBSERVATION", cols("OBS_ID IMAGE_ID KIND ACTIVITY QUANTITY# LENGTH_M~ SATELLITE OBSERVER IMAGE_TIME CREATED_AT DELETED_AT NOTE SECURITY_LEVEL SHAPE"), [
  ["R-01", "IMG-1", "船舶 > 貨物船", "停泊", 1, 180, "OPT-X1", "佐藤", "2026-11-03 10:20:00", "2026-11-03 14:20:00", null, "岸壁に停泊", null, "POINT (139.66 35.29)"],
  ["R-02", "IMG-1", "船舶 > 貨物船", "航行", 1, 165.5, "OPT-X1", "佐藤", "2026-11-03 10:20:00", "2026-11-03 15:05:00", null, null, null, "POINT (139.75 35.3)"],
  ["R-03", "IMG-2", "船舶 > タンカー", "停泊", 1, 240, "SAR-Y1", "鈴木", "2026-11-18 22:05:00", "2026-11-19 09:35:00", null, "沖に停泊", null, "POINT (139.85 35.42)"],
  ["R-04", "IMG-2", "車両 > トラック", "移動", 6, 9.5, "SAR-Y1", "鈴木", "2026-11-18 22:05:00", "2026-11-19 09:50:00", null, null, null, "POINT (139.91 35.38)"],
  ["R-05", "IMG-3", "船舶 > 貨物船", "停泊", 2, null, "OPT-X2", "田中", "2026-12-02 09:45:00", "2026-12-02 13:15:00", null, "2 隻が並ぶ", null, "POINT (139.67 35.28)"],
  ["R-06", "IMG-3", "船舶 > タンカー", "航行", 1, 228, "OPT-X2", "田中", "2026-12-02 09:45:00", "2026-12-02 13:30:00", null, null, null, "POINT (139.78 35.25)"],
  ["R-07", "IMG-4", "航空機 > 輸送機", "駐機", 3, 34, "OPT-X1", "佐藤", "2026-12-09 10:40:00", "2026-12-09 16:10:00", null, null, null, "POINT (139.45 35.45)"],
  ["R-08", "IMG-4", "車両 > トラック", "移動", 4, 9.5, "OPT-X1", "佐藤", "2026-12-09 10:40:00", "2026-12-09 16:25:00", null, null, null, "POINT (139.46 35.46)"],
  ["R-09", "IMG-5", "船舶 > 貨物船", "停泊", 1, 192, "SAR-Y1", "田中", "2026-12-20 21:50:00", "2026-12-21 10:20:00", null, "岸壁に停泊", null, "POINT (139.9 35.37)"],
  ["R-10", "IMG-5", "船舶 > 貨物船", "航行", 1, 171, "SAR-Y1", "田中", "2026-12-20 21:50:00", "2026-12-21 10:35:00", null, null, null, "POINT (139.8 35.35)"],
]];

const places: [string, string, string, string, string | null, number, string][] = [
  ["NA-1", "東京湾", "", "海域", null, 3, box(139.6, 35.2, 140, 35.65)],
  ["NA-2", "横須賀港", "横須賀, Yokosuka", "港", "NA-1", 1, box(139.64, 35.26, 139.69, 35.31)],
  ["NA-3", "長浦", "", "港", "NA-2", 2, box(139.63, 35.29, 139.65, 35.32)],
  ["NA-4", "木更津港", "", "港", "NA-1", 2, box(139.88, 35.35, 139.93, 35.4)],
  ["NA-5", "厚木", "", "飛行場", null, 3, box(139.43, 35.43, 139.47, 35.47)],
];
/** IN_AOI が引く関心地域。 */
export const AREAS: Area[] = places.map(([id, name, alias, kind, parent, , shape], i) => (
  { oid: i + 1, id, name, kana: "", aliases: alias.split(", ").filter(Boolean), kind, country: "JP", category: "", parent: parent ?? "", use: "", active: true, shape }));

// MIKAGE の mikage/tests/test_plan.py と同じ、ISS に似た軌道（元期 2026-10-07 12:00 UTC）
const L1 = "1 25544U 98067A   26280.50000000  .00016717  00000-0  10270-3 0  9994";
const L2 = "2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49815399432717";

export const TABLES: Def[] = [
  OBS,
  ["観測記録", OBS[1], OBS[2]],
  ["TBL_NAMED_AREA", cols("NAMED_AREA_ID NAME NAME_ALIAS KIND PARENT_ID PRIORITY# SHAPE"), places],
  ["TBL_IMAGE_REVIEW", cols("IMAGE_ID SATELLITE RATING VISIBLE_PCT~ REVIEWED_AT"), [
    ["IMG-1", "OPT-X1", "可", 95, "2026-11-03 13:00:00"],
    ["IMG-3", "OPT-X2", "一部", 60, "2026-12-02 12:40:00"],
    ["IMG-4", "OPT-X1", "可", 90, "2026-12-09 15:20:00"],
    ["IMG-6", "OPT-X2", "不可", 5, "2026-12-22 11:00:00"],
  ]],
  ["TBL_IMAGING_REQUEST", cols("REQ_ID REQ_NAME STATUS SATELLITES PRIORITY# START_AT END_AT"), [
    ["Q-1", "横須賀港の定期撮像", "有効", "OPT-X1, OPT-X2", 1, "2026-11-01 00:00:00", "2027-03-31 23:59:59"],
    ["Q-2", "木更津港の夜間撮像", "有効", "SAR-Y1", 2, "2026-12-01 00:00:00", "2026-12-31 23:59:59"],
    ["Q-3", "厚木の臨時撮像", "申請中", "OPT-X1, SAR-Y1", 3, "2026-12-27 00:00:00", "2026-12-28 23:59:59"],
  ]],
  ["TBL_SATELLITE", cols("SAT_NAME SERIES SENSOR_TYPE TLE_LINE1 TLE_LINE2"), [["OPT-X1", "OPT-X", "光学", L1, L2]]],
];
