// MIKAGE の重ねるレイヤー（地図のテンプレート）: MIKAGE の地図に重ねる表を、MIKAGE と同じ色で地図のレイヤーにする。
// 画像の評価（地名を可・一部・不可で塗る）・不可範囲・建物（状態の色）・ジオフェンス・参考情報（出典・確度）・イベントの範囲・
// 撮像依頼（状態の色）。表と列の名前は設定ファイルから。どれも表を読むだけの SQL（自分の問い）。DOM なし（単体テストが読む）。
import { quoteName } from "../sql/text";
import type { LayerSpec } from "../map/spec";
import type { MapLayer } from "./model";
import type { Resolver } from "./templates";

export interface OverlayPreset {
  id: string;
  label: string;
  table: string;
  hint: string;
  /** はじめから選んでおく。 */
  shown: boolean;
}

export const OVERLAYS: OverlayPreset[] = [
  { id: "review", label: "画像の評価", table: "TBL_IMAGE_REVIEW", hint: "地名ごとの最後の評価で色分け（可・一部・不可。MIKAGE の画像の評価と同じ色）", shown: true },
  { id: "unseen", label: "不可範囲", table: "TBL_OBSERVATION_AREA", hint: "観測記録の不可の範囲（雲・霞…。削除したものは除外）", shown: true },
  { id: "building", label: "建物", table: "TBL_BUILDING", hint: "建物台帳の形を状態の色で表示（使用中・建設中・解体済み・不明）", shown: true },
  { id: "geofence", label: "ジオフェンス", table: "TBL_ALERT_GEOFENCE", hint: "通報のジオフェンス（有効なもの）", shown: false },
  { id: "reference", label: "参考情報", table: "TBL_REFERENCE_INFO", hint: "参考情報の位置を確度の色で表示（出典・日時・要約は押すと表示）", shown: false },
  { id: "event", label: "イベントの範囲", table: "TBL_EVENT", hint: "イベントの範囲（対応中は赤、終了は灰）", shown: true },
  { id: "request", label: "撮像依頼", table: "TBL_IMAGING_REQUEST", hint: "撮像依頼の範囲を状態の色で表示（有効・申請中・差し戻し…。MIKAGE の撮像依頼の一覧と同じ色）", shown: false },
];

/** MIKAGE の色（core/image_reviews.py COLORS・ui/buildings_dock.py STATE_COLORS・ui/request_dock.py STATUS_COLORS・ui/obs_overlay.py UNSEEN_COLOR）。 */
export const REVIEW_COLORS: Record<string, string> = { 可: "#2e7d32", 一部: "#b26a00", 不可: "#c62828" };
export const BUILDING_COLORS: Record<string, string> = { 使用中: "#2563eb", 建設中: "#f59e0b", 解体済み: "#9ca3af", 不明: "#7c3aed" };
export const REQUEST_COLORS: Record<string, string> = { 有効: "#2563eb", 停止: "#6b7280", 完了: "#16a34a", 申請中: "#d97706", 差し戻し: "#dc2626", 却下: "#7f1d1d" };
export const EVENT_COLORS: Record<string, string> = { 対応中: "#e11d48", 終了: "#9ca3af" };
export const UNSEEN_COLOR = "#6b7280";
export const GEOFENCE_COLOR = "#db2777";
/** 参考情報の点（MIKAGE の参考情報の地図の点の色）。確度は A〜F・1〜6 などの順に濃い青 → 薄い。 */
export const REFERENCE_COLOR = "#1565c0";
const RELIABILITY_STEPS = ["#0d47a1", "#1565c0", "#1e88e5", "#64b5f6", "#90caf9", "#bbdefb"];

const q = quoteName;

/** 色分けの描き方（形状の WKT の列 SHAPE）。 */
export function overlaySpec(name: string, draw: "point" | "area", color: string, colors: Record<string, string>, opacity = draw === "area" ? 0.45 : 0.95): LayerSpec {
  return {
    name, draw, place: { kind: "wkt", col: "SHAPE" }, place2: null, time: "", group: "", color, colorMode: "category", size: "", weight: "",
    radius: 16, cell: 1, cellShape: "hex", agg: "count", cluster: false, opacity, visible: true,
    icons: Object.fromEntries(Object.entries(colors).map(([k, c]) => [k, { color: c }])),
  };
}

/** 1 つのレイヤー（自分の問いと描き方）。 */
export interface OverlayMade {
  title: string;
  text: string;
  spec: LayerSpec;
}

/** 確度の値（A・B…・1・2…・高・中・低）の色: 並べて先のものほど濃い。 */
export function reliabilityColors(values: string[]): Record<string, string> {
  const order = (v: string) => {
    const s = v.trim();
    const w = { 高: 0, 中: 1, 低: 2 }[s];
    if (w !== undefined) return w;
    if (/^[A-Fa-f]/.test(s)) return s.toUpperCase().charCodeAt(0) - 65;
    if (/^\d/.test(s)) return Number(s[0]) - 1;
    return 9;
  };
  const sorted = [...new Set(values.filter((v) => v.trim()))].sort((a, b) => order(a) - order(b) || a.localeCompare(b, "ja"));
  return Object.fromEntries(sorted.map((v, i) => [v, RELIABILITY_STEPS[Math.min(i, RELIABILITY_STEPS.length - 1)]]));
}
/** 確度のよくある書き方（色を先に決めておく。ほかの値はパネルの色の決まりで）。 */
const RELIABILITY_KNOWN = reliabilityColors(["A", "B", "C", "D", "E", "F", "高", "中", "低"]);

/** MIKAGE の表 → レイヤー（表がなければ null）。列は設定ファイルの名前（ない役割は使わない）。 */
export function overlayOf(id: string, r: Resolver): OverlayMade | null {
  const p = OVERLAYS.find((x) => x.id === id);
  if (!p || !r.has(p.table)) return null;
  const c = (role: string) => q(r.col(p.table, role));
  const has = (role: string) => r.col(p.table, role) !== role && r.hasCol(p.table, role);
  const t = r.table(p.table);
  const cols = (pairs: [string, string][]) => pairs.filter(([role]) => has(role)).map(([role, as]) => `${c(role)} AS ${q(as)}`);
  const notDeleted = has("deleted") ? `${c("deleted")} IS NULL` : "";
  const where = (...xs: string[]) => (xs.filter(Boolean).length ? ` WHERE ${xs.filter(Boolean).join(" AND ")}` : "");
  switch (id) {
    case "review": {
      // 地名（ID、なければ名前）ごとに最後の評価（撮像日時、同じなら評価した日時の新しいもの）
      const area = has("areaId") && has("areaName") ? `COALESCE(${c("areaId")}, ${c("areaName")})` : has("areaId") ? c("areaId") : c("areaName");
      const order = [has("imageTime") ? `${c("imageTime")} DESC` : "", has("reviewedAt") ? `${c("reviewedAt")} DESC` : ""].filter(Boolean).join(", ") || "1";
      const shown = cols([["rating", "評価"], ["areaName", "地名"], ["imageName", "画像"], ["imageTime", "撮像日時"], ["satellite", "衛星"], ["visible", "可視率"], ["reasons", "理由"], ["reviewedBy", "評価者"]]);
      const text = `SELECT ${shown.map((x) => `x.${x.split(" AS ")[1]}`).join(", ")}, x."SHAPE"
FROM (SELECT ${shown.join(", ")}, "SHAPE", ROW_NUMBER() OVER (PARTITION BY ${area} ORDER BY ${order}) AS "順"
  FROM ${t}${where(`${area} IS NOT NULL`)}) x
WHERE x."順" = 1`;
      return { title: p.label, text, spec: overlaySpec(p.label, "area", "評価", REVIEW_COLORS, 0.5) };
    }
    case "unseen": {
      const shown = cols([["unseen", "不可の理由"], ["imageName", "画像"], ["imageTime", "撮像日時"], ["satellite", "衛星"], ["note", "メモ"], ["recordedBy", "記録者"]]);
      const text = `SELECT ${[...shown, '\'不可\' AS "種類"', '"SHAPE"'].join(", ")}
FROM ${t}${where(notDeleted, has("unseen") ? `COALESCE(${c("unseen")}, '') <> ''` : "")}`;
      return { title: p.label, text, spec: overlaySpec(p.label, "area", "種類", { 不可: UNSEEN_COLOR }, 0.35) };
    }
    case "building": {
      const shown = cols([["name", "建物"], ["id", "建物 ID"], ["state", "状態"], ["stateDate", "状態の日付"], ["height", "高さ（m）"], ["levels", "階数"], ["source", "出典"], ["note", "メモ"]]);
      return { title: p.label, text: `SELECT ${[...shown, '"SHAPE"'].join(", ")} FROM ${t}`, spec: overlaySpec(p.label, "area", has("state") ? "状態" : "", BUILDING_COLORS, 0.55) };
    }
    case "geofence": {
      const shown = cols([["name", "ジオフェンス"], ["weight", "重み"]]);
      const active = has("active") ? `COALESCE(${c("active")}, 1) <> 0` : "";
      return { title: p.label, text: `SELECT ${[...shown, '\'ジオフェンス\' AS "種類"', '"SHAPE"'].join(", ")} FROM ${t}${where(active)}`, spec: overlaySpec(p.label, "area", "種類", { ジオフェンス: GEOFENCE_COLOR }, 0.3) };
    }
    case "reference": {
      const shown = cols([["title", "題"], ["reliability", "確度"], ["source", "出典"], ["time", "日時"], ["kind", "種類"], ["summary", "要約"], ["sourceRef", "出典の場所"]]);
      return {
        title: p.label, text: `SELECT ${[...shown, '"SHAPE"'].join(", ")} FROM ${t}`,
        spec: { ...overlaySpec(p.label, "point", has("reliability") ? "確度" : "", RELIABILITY_KNOWN), icon: { color: REFERENCE_COLOR } },
      };
    }
    case "event": {
      const shown = cols([["name", "イベント"], ["kind", "種類"], ["status", "状況"], ["start", "開始"], ["end", "終了"], ["note", "メモ"]]);
      return { title: p.label, text: `SELECT ${[...shown, '"SHAPE"'].join(", ")} FROM ${t}`, spec: overlaySpec(p.label, "area", has("status") ? "状況" : "", EVENT_COLORS, 0.3) };
    }
    case "request": {
      const shown = cols([["name", "依頼"], ["managementNo", "管理番号"], ["status", "状態"], ["group", "グループ"], ["category", "区分"], ["start", "開始"], ["end", "終了"], ["priority", "優先度"], ["requester", "依頼者"]]);
      return { title: p.label, text: `SELECT ${[...shown, '"SHAPE"'].join(", ")} FROM ${t}`, spec: overlaySpec(p.label, "area", has("status") ? "状態" : "", REQUEST_COLORS, 0.35) };
    }
  }
  return null;
}

/** レイヤー（自分の問い。連動しない: 重ねるだけ）。 */
export const overlayLayer = (lid: string, m: OverlayMade): MapLayer => ({ id: lid, title: m.title, data: "", lang: "sql", text: m.text, map: [m.spec], link: "none" });
