// 空間・時空間の分析の条件（画面の決め方。分析ノートにも残す）。

export type AnKind = "k" | "coloc" | "items" | "knox" | "mantel" | "hotspot" | "emerging";
export const AN_ORDER: AnKind[] = ["k", "coloc", "items", "knox", "mantel", "hotspot", "emerging"];
export const AN_LABEL: Record<AnKind, string> = {
  k: "クロス K 関数", coloc: "共起パターン（場所）", items: "共起パターン（まとまり）", knox: "ノックス検定", mantel: "マンテル検定",
  hotspot: "時空間ホットスポット", emerging: "エマージングホットスポット",
};
export const AN_HINT: Record<AnKind, string> = {
  k: "種類 A のまわりに種類 B が偶然より多いか少ないかを、距離ごとに見る。B を選ばなければ A どうしの K 関数。",
  coloc: "近く（距離 d 以下、時間差も選べる）に一緒に現れやすい種類の組（2〜4 種類）。",
  items: "同じまとまり（画像・地域・日など）に一緒に出る種類の組と、「A があれば B も」の規則。",
  knox: "近い場所・近い時期に起きた組が、偶然より多いか（場所と時間の近さの表）。",
  mantel: "場所の離れ方と時間の離れ方が一緒に動くか（相関）。",
  hotspot: "格子 × 時間の箱ごとに、まわりより多い所（ホット）・少ない所（コールド）。地図の時間の帯で時間を動かせる。",
  emerging: "場所ごとに、ホットスポットの移り変わり（新しい・強まる・弱まる…）。格子を押すと時系列。",
};

/** 分析の条件（分析ノートにも残す。層は名前で持つ）。 */
export interface AnParams {
  kind: AnKind;
  /** 層の名前。 */
  layer: string;
  /** 調べる範囲（"" は点を囲む凸包、ほかは面の層の名前）。 */
  area: string;
  /** 時間の帯で選んだ期間だけ。 */
  onlyWindow: boolean;
  nsim: number;
  seed: number;
  /** 種類の列（K・共起）。 */
  typeCol: string;
  /** K の A の値（"" はすべての行）。 */
  a: string;
  /** K の B: "" は 1 種類、"v:値" は同じ層の値、"l:層の名前" はほかの層のすべての行。 */
  b: string;
  /** K の最大の距離（m。0 は自動）。 */
  rmax: number;
  /** ノックス: 場所の近さ（m、カンマ区切り）・時間の近さ（日）。 */
  dsList: string;
  dtList: string;
  maxN: number;
  /** ホットスポット: 格子の大きさ（km）・形・時間の幅・近さ（km、0 は隣の格子）・前の時間の数・重みの列。 */
  cellKm: number;
  shape: "hex" | "square";
  step: number;
  stepUnit: "hour" | "day";
  nearKm: number;
  back: number;
  weight: string;
  /** 共起（場所）: 距離 m・時間差 日（0 は見ない）・参加指数の下限・組の大きさの上限。 */
  dist: number;
  dtDays: number;
  minPI: number;
  maxSize: number;
  /** 共起（まとまり）: まとまりの列・支持度・確信度の下限。 */
  groupCol: string;
  minSupport: number;
  minConfidence: number;
}

export const DEFAULT_PARAMS: AnParams = {
  kind: "k", layer: "", area: "", onlyWindow: false, nsim: 99, seed: 1,
  typeCol: "", a: "", b: "", rmax: 0,
  dsList: "500, 1000, 2000, 5000", dtList: "1, 3, 7", maxN: 3000,
  cellKm: 2, shape: "hex", step: 1, stepUnit: "day", nearKm: 0, back: 1, weight: "",
  dist: 500, dtDays: 0, minPI: 0.3, maxSize: 3,
  groupCol: "", minSupport: 0.05, minConfidence: 0.5,
};

/** ノートの条件 → 画面の条件（型の合わないところは既定のまま）。 */
export function fromNote(v: Record<string, unknown>): AnParams | null {
  if (!AN_ORDER.includes(v.kind as AnKind)) return null;
  const out: AnParams = { ...DEFAULT_PARAMS };
  const o = out as unknown as Record<string, unknown>;
  for (const [k, d] of Object.entries(DEFAULT_PARAMS)) {
    const x = v[k];
    if (typeof x === typeof d && (typeof x !== "number" || Number.isFinite(x))) o[k] = x;
  }
  if (out.shape !== "hex" && out.shape !== "square") out.shape = "hex";
  if (out.stepUnit !== "hour" && out.stepUnit !== "day") out.stepUnit = "day";
  return out;
}
