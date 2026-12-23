// MIKAGE の観測記録の分析のパネル（活動の推移（平常との差）・いつもと違う動き・2 時期の変化・可動部・対象物の流れ）の
// 決め方（パネルの obs に残す）。読み込みの決まりだけ（ほかを読まない: obs.ts が読む）。DOM なし（単体テストが読む）。

const isObj = (v: unknown): v is Record<string, unknown> => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const pick = <T extends string>(v: unknown, list: [T, string][], d: T): T => (list.some(([k]) => k === v) ? (v as T) : d);
const num = (v: unknown, list: readonly number[], d: number): number => (typeof v === "number" && list.includes(v) ? v : d);

// ---- 活動の推移（平常との差） ---------------------------------------------------------------------------

/** 分け方（MIKAGE のダッシュボードの「活動の推移」の値・格子・地域）。 */
export type TrendBy = "activity" | "top" | "kind" | "member" | "place" | "grid";
export const TREND_BYS: [TrendBy, string][] = [
  ["activity", "活動"], ["top", "大分類"], ["kind", "分類"], ["member", "個体"], ["place", "地名"], ["grid", "格子（場所）"],
];
/** ますの幅（"" は自動: 記録の日時の幅で日・週・月）。 */
export type TrendUnit = "" | "day" | "week" | "month";
export const TREND_UNITS: [TrendUnit, string][] = [["", "自動"], ["day", "日"], ["week", "週"], ["month", "月"]];
export interface TrendSpec {
  by: TrendBy;
  unit: TrendUnit;
  /** 在の記録だけでなく、すべての記録（不在・消失・不可も）を数える。 */
  all: boolean;
}
export const newTrend = (): TrendSpec => ({ by: "activity", unit: "", all: false });
export function trendSpecOf(v: unknown): TrendSpec {
  const o = isObj(v) ? v : {};
  return { by: pick(o.by, TREND_BYS, "activity"), unit: pick(o.unit, TREND_UNITS, ""), all: o.all === true };
}

// ---- いつもと違う動き ---------------------------------------------------------------------------------

/** いつもを見る日数（0 は記録の最初から）。 */
export const UNUSUAL_DAYS = [30, 90, 180, 365, 0] as const;
/** いつもの何倍で「違う」とするか（敏感・ふつう・鈍い）。 */
export const UNUSUAL_FACTORS: [number, string][] = [[2, "敏感（2 倍）"], [3, "ふつう（3 倍）"], [5, "鈍い（5 倍）"]];
/** 場所: いつもの場所からこれより近ければ見ない（km）。 */
export const UNUSUAL_KM = [0.5, 1, 2, 5, 10, 50] as const;
/** 不在: 最後の確認からこれより短ければ見ない（日）。 */
export const UNUSUAL_GAP_DAYS = [1, 2, 3, 7, 14] as const;
export interface UnusualSpec {
  days: number;
  factor: number;
  km: number;
  gap: number;
}
export const newUnusual = (): UnusualSpec => ({ days: 90, factor: 3, km: 1, gap: 3 });
export function unusualSpecOf(v: unknown): UnusualSpec {
  const o = isObj(v) ? v : {};
  const d = newUnusual();
  return {
    days: num(o.days, UNUSUAL_DAYS, d.days), factor: num(o.factor, UNUSUAL_FACTORS.map(([k]) => k), d.factor),
    km: num(o.km, UNUSUAL_KM, d.km), gap: num(o.gap, UNUSUAL_GAP_DAYS, d.gap),
  };
}

// ---- 2 時期の変化 --------------------------------------------------------------------------------------

/** 後の期間の長さ（日。0 は上の欄の期間、なければ 7 日）。 */
export const CHANGE_SPANS: [number, string][] = [[0, "上の欄の期間"], [1, "1 日"], [3, "3 日"], [7, "7 日"], [14, "14 日"], [30, "30 日"], [90, "90 日"]];
/** 前の期間: 直前の同じ長さ・4 週前・1 年前。 */
export type ChangeBack = "prev" | "4w" | "year";
export const CHANGE_BACKS: [ChangeBack, string][] = [["prev", "直前の同じ長さ"], ["4w", "4 週前の同じ長さ"], ["year", "1 年前の同じ長さ"]];
/** 動いたとみなす距離（km）。 */
export const CHANGE_KM = [0.1, 0.3, 0.5, 1, 2, 5] as const;
export interface ChangeSpec {
  span: number;
  back: ChangeBack;
  km: number;
}
export const newChange = (): ChangeSpec => ({ span: 0, back: "prev", km: 0.5 });
export function changeSpecOf(v: unknown): ChangeSpec {
  const o = isObj(v) ? v : {};
  const d = newChange();
  return { span: num(o.span, CHANGE_SPANS.map(([k]) => k), d.span), back: pick(o.back, CHANGE_BACKS, d.back), km: num(o.km, CHANGE_KM, d.km) };
}

// ---- 可動部 --------------------------------------------------------------------------------------------

export type PartsView = "plan" | "now" | "trend" | "changes";
export const PARTS_VIEWS: [PartsView, string][] = [["plan", "平面図"], ["now", "いまの一覧"], ["trend", "状態の推移"], ["changes", "変わった記録"]];
export type PartsUnit = "day" | "week";
export const PARTS_UNITS: [PartsUnit, string][] = [["day", "日"], ["week", "週"]];
export interface PartsSpec {
  /** 分類（道 「船舶 > 揚陸艦」。"" は記録のいちばん多い、平面図のある分類）。 */
  kind: string;
  /** 状態の推移の可動部（ID。"" は 1 つ目）。 */
  part: string;
  unit: PartsUnit;
  view: PartsView;
}
export const newParts = (): PartsSpec => ({ kind: "", part: "", unit: "day", view: "now" });
export function partsSpecOf(v: unknown): PartsSpec {
  const o = isObj(v) ? v : {};
  const s = (x: unknown, max: number) => (typeof x === "string" ? x.slice(0, max) : "");
  return { kind: s(o.kind, 1000), part: s(o.part, 64), unit: pick(o.unit, PARTS_UNITS, "day"), view: pick(o.view, PARTS_VIEWS, "now") };
}

// ---- まとめて ------------------------------------------------------------------------------------------

export interface ObsMore {
  trend?: TrendSpec;
  unusual?: UnusualSpec;
  change?: ChangeSpec;
  parts?: PartsSpec;
}

/** 読み込んだ値 → 分析のパネルの決め方（書いてあるものだけ）。 */
export function obsMoreOf(o: Record<string, unknown>): ObsMore {
  return {
    ...(isObj(o.trend) ? { trend: trendSpecOf(o.trend) } : {}),
    ...(isObj(o.unusual) ? { unusual: unusualSpecOf(o.unusual) } : {}),
    ...(isObj(o.change) ? { change: changeSpecOf(o.change) } : {}),
    ...(isObj(o.parts) ? { parts: partsSpecOf(o.parts) } : {}),
  };
}
