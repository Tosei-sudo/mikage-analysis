// カタログの方位角の手当て（設定ファイルの imageCatalogs の azimuthRules。2026-12-28 tsudo「モノによって画像カタログに偽の方位角が
// 入ってる」）: MIKAGE の mikage/core/catalog/azimuth.py の corrected と同じ決まり。上から順に見て最初に当たった行だけを使い、
// use が false なら方位角なし、そうでなければ add（度）を足して 0〜360 に。検索の条件の側は、MIKAGE が plan の WHERE に入れてある。

/** 1 行（MIKAGE の plan が渡す形。field が空なのは match が "*" のときだけ）。 */
export interface AzimuthRule {
  field: string;
  /** 値（丸ごと。* は任意の文字、* だけならすべての画像）。 */
  match: string;
  use: boolean;
  add: number;
}

/** 比べ方: 全角・半角、大文字・小文字、前後の空白を区別しない（MIKAGE の util.folded）。 */
const folded = (v: string): string => v.normalize("NFKC").trim().toLowerCase();

function meets(rule: AzimuthRule, value: unknown): boolean {
  if (rule.match === "*") return true;
  if (value === null || value === undefined || value === "") return false;
  const match = folded(rule.match);
  // 数の列は丸ごと同じ数だけ（サーバーへの条件と同じ）
  if (typeof value === "number") return match !== "" && Number(match) === value;
  const parts = match.split("*").map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${parts.join(".*")}$`, "s").test(folded(String(value)));
}

/** 画像の方位角（attributes: その画像の属性）。使わない画像は null。 */
export function correctedAzimuth(rules: AzimuthRule[] | undefined, azimuth: number | null, attributes: Record<string, unknown>): number | null {
  if (azimuth === null) return null;
  const rule = rules?.find((r) => meets(r, attributes[r.field]));
  if (!rule) return azimuth;
  if (!rule.use) return null;
  if (rule.add % 360 === 0) return azimuth;
  return (Math.round((((azimuth + rule.add) % 360) + 360) % 360 * 1e6) / 1e6) % 360;
}
