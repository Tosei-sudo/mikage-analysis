// 距離の言葉。MIKAGE の core/obs/geo.py の km_text と同じ（観測記録の流れ・報告書・AI の結果の出どころ）。

/** 「850 m」「1.2 km」「12 km」。 */
export function kmText(m: number): string {
  if (m >= 1000) return `${(m / 1000).toFixed(m >= 10000 ? 0 : 1)} km`;
  return `${Math.floor(m + 0.5)} m`;
}
