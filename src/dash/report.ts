// ダッシュボードの「報告書として保存」（設計 A12）: MIKAGE の観測記録の報告書と同じ形（src/obs/report.ts）を、このページで作る。
// 読むのは MIKAGE の表（観測記録・不可範囲）の query だけ。ここは問い（SQL）と行 → 記録の読み方・確度の段階・分類の候補。
// 行の読み方は MIKAGE の core/obs/stores.py（EsriObservationStore._record_of・EsriAreaStore._read）と同じ決まり。
// DOM なし（単体テストが読む）。
import { timeOf } from "../map/time";
import { parseShape } from "../sql/geo";
import { quoteName } from "../sql/text";
import { join, levelOfValues, type Used } from "../core/classification";
import { kindOf, pathOf, type Obs, type ObsArea, type ReportOptions, type ReportSelection } from "../obs/report";
import type { Resolver } from "./templates";

export const OBS_TABLE = "TBL_OBSERVATION";
export const AREA_TABLE = "TBL_OBSERVATION_AREA";

const OBS_ROLES = ["id", "imageId", "imageName", "imageTime", "objectId", "objectName", "kind", "activity", "present", "note", "created",
  "deleted", "confidence", "recordedBy", "unseen", "quantity", "securityLevel", "securityCategory"] as const;
const AREA_ROLES = ["id", "imageId", "imageName", "imageTime", "note", "recordedBy", "created", "deleted", "unseen", "securityLevel", "securityCategory"] as const;

/** 表の列を役割の名前で選ぶ（ない列は NULL。消した行は読まない）。 */
function selectOf(r: Resolver, kind: string, roles: readonly string[], shape: boolean): string {
  const cols = roles.map((role) => `${r.hasCol(kind, role) ? quoteName(r.col(kind, role)) : "NULL"} AS ${quoteName(role)}`);
  if (shape) cols.push(`SHAPE AS ${quoteName("shape")}`);
  const where = r.hasCol(kind, "deleted") ? ` WHERE ${quoteName(r.col(kind, "deleted"))} IS NULL` : "";
  return `SELECT ${cols.join(", ")} FROM ${quoteName(r.table(kind))}${where}`;
}

/** 報告書の問い（観測記録と、あれば不可範囲。消失・不在は前の記録で決めるため、期間で絞らずに読む）。 */
export function reportSql(r: Resolver): { records: string; areas: string | null } {
  return {
    records: selectOf(r, OBS_TABLE, OBS_ROLES, true),
    areas: r.has(AREA_TABLE) && r.hasCol(AREA_TABLE, "unseen") ? selectOf(r, AREA_TABLE, AREA_ROLES, false) : null,
  };
}

/** 文字（JavaScript の String と同じ。null は ""）。 */
const text = (v: unknown): string => (v === null || v === undefined ? "" : String(v));

function numberOf(v: unknown): number | null {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  return Number.isFinite(n) && String(v).trim() !== "" ? n : null;
}

/** 在不在（MIKAGE の _present_of: 0・false・なし・いない・不在・消失 はいない、ほかはいる）。 */
export function presentOf(v: unknown): boolean {
  if (v === false || (typeof v === "number" && v === 0)) return false;
  return !/^(0|false|no|なし|いない|不在|消失)$/i.test(text(v).trim());
}

/** 数量（2 以上の整数、ほかは null。Python の round と同じ偶数への丸め）。 */
function quantityOf(v: unknown): number | null {
  const n = numberOf(v);
  if (n === null) return null;
  const f = Math.floor(n);
  const d = n - f;
  const whole = d > 0.5 ? f + 1 : d < 0.5 ? f : f % 2 === 0 ? f : f + 1;
  return whole >= 2 ? whole : null;
}

const msOf = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : timeOf(v));

/** 問いの行 → 観測記録（ID・対象物 ID・位置のない行は読まない）。 */
export function obsOfRows(columns: string[], rows: unknown[][]): Obs[] {
  const at = Object.fromEntries(columns.map((c, i) => [c, i]));
  const get = (row: unknown[], name: string) => (name in at ? row[at[name]] : null);
  const out: Obs[] = [];
  for (const row of rows) {
    const id = text(get(row, "id"));
    const objectId = text(get(row, "objectId"));
    const shape = parseShape(text(get(row, "shape")));
    const p = shape?.points.length ? shape.points[0] : null;
    if (!id || !objectId || !p) continue;
    const unseen = text(get(row, "unseen")).trim();
    const created = msOf(get(row, "created")) ?? 0;
    const pv = get(row, "present");
    out.push({
      id, imageId: text(get(row, "imageId")), imageName: text(get(row, "imageName")), imageTime: msOf(get(row, "imageTime")), objectId,
      objectName: text(get(row, "objectName")), kind: text(get(row, "kind")), activity: text(get(row, "activity")),
      present: !unseen && (pv === null || presentOf(pv)), note: text(get(row, "note")), lon: p[0], lat: p[1], createdAt: created,
      deletedAt: msOf(get(row, "deleted")), confidence: text(get(row, "confidence")), recordedBy: text(get(row, "recordedBy")), unseen,
      quantity: unseen ? null : quantityOf(get(row, "quantity")), level: join(get(row, "securityLevel"), get(row, "securityCategory")),
    });
  }
  return out;
}

/** 問いの行 → 不可範囲（ID のない行は読まない）。 */
export function areasOfRows(columns: string[], rows: unknown[][]): ObsArea[] {
  const at = Object.fromEntries(columns.map((c, i) => [c, i]));
  const get = (row: unknown[], name: string) => (name in at ? row[at[name]] : null);
  const out: ObsArea[] = [];
  for (const row of rows) {
    const id = text(get(row, "id"));
    if (!id) continue;
    const created = msOf(get(row, "created")) ?? 0;
    out.push({
      id, imageId: text(get(row, "imageId")), imageName: text(get(row, "imageName")), imageTime: msOf(get(row, "imageTime")), note: text(get(row, "note")),
      createdAt: created, deletedAt: msOf(get(row, "deleted")), recordedBy: text(get(row, "recordedBy")), unseen: text(get(row, "unseen")).trim(),
      level: join(get(row, "securityLevel"), get(row, "securityCategory")),
    });
  }
  return out;
}

/** MIKAGE の既定の確度の段階（設定ファイルに observationVocabulary.confidences がないとき）。 */
export const DEFAULT_LEVELS = ["確定", "推定", "不明"];

/** 設定ファイルの確度の段階（確かなものから。文字か {label}。重複・空は除く。読めなければ既定）。 */
export function levelsOf(raw: unknown): string[] {
  const v = (raw as { observationVocabulary?: { confidences?: unknown } } | null)?.observationVocabulary?.confidences;
  if (!Array.isArray(v)) return DEFAULT_LEVELS;
  const out: string[] = [];
  for (const x of v) {
    const label = typeof x === "string" ? x.trim() : x && typeof x === "object" && typeof (x as { label?: unknown }).label === "string" ? (x as { label: string }).label.trim() : "";
    if (label && !out.includes(label)) out.push(label);
  }
  return out.length ? out : DEFAULT_LEVELS;
}

/** 報告書が使う表と機密区分（MIKAGE の report_level と同じ: 観測記録・不可範囲・画像カタログと、入れる記録の 1 件ごとの区分）。 */
export const reportUsed = (s: Pick<ReportSelection, "records" | "areas">, o: Pick<ReportOptions, "areas">): Used => new Map([
  [OBS_TABLE, levelOfValues(OBS_TABLE, new Set(s.records.map((x) => x.level ?? "")))],
  [AREA_TABLE, levelOfValues(AREA_TABLE, new Set(o.areas ? s.areas.map((x) => x.level ?? "") : []))],
  ["TBL_IMAGE_CATALOG", levelOfValues("TBL_IMAGE_CATALOG", [])],
]);

/** 分類の候補（記録の種別と、その上の段すべて。道の順）。 */
export function kindChoices(records: Obs[]): string[] {
  const out = new Set<string>();
  for (const o of records) {
    const path = pathOf(o.kind);
    for (let i = 1; i <= path.length; i++) out.add(kindOf(path.slice(0, i)));
  }
  return [...out].sort((a, b) => a.localeCompare(b, "ja"));
}
