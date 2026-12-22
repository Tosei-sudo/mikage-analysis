// ダッシュボードの地図（2D・3D）の点の記号: 値ごとの記号か層の記号。画像の記号は、読めるまで丸で描き、読めたら描き直す
// （使い回す見た目の鍵に、読めたかも入れる）。
import { type IconSpec, imageOf } from "../icons/icons";
import { symbolOf } from "../ui/map/ctl";
import type { LayerSpec } from "./spec";

export interface PointIcon {
  icon: IconSpec;
  /** 描く半径の下限（px）。 */
  min: number;
  /** 同じ見た目なら同じ文字（画像を読めたら変わる）。 */
  key: string;
}

const ids = new Map<string, number>();
const kept = new WeakMap<LayerSpec, Map<string | null, { icon: IconSpec; id: number } | null>>();

/** 層 spec の、色の列の値 v の点の記号（ふつうの丸は null）。 */
export function pointIcon(spec: LayerSpec, v: unknown): PointIcon | null {
  if (spec.draw !== "point" || !(spec.icon || spec.icons)) return null;
  let of = kept.get(spec);
  if (!of) kept.set(spec, (of = new Map()));
  const value = v === null || v === undefined || v === "" ? null : String(v);
  let got = of.get(value);
  if (got === undefined) {
    const icon = symbolOf(spec, value);
    if (icon) {
      const text = JSON.stringify(icon);
      let id = ids.get(text);
      if (id === undefined) ids.set(text, (id = ids.size));
      got = { icon, id };
    } else got = null;
    of.set(value, got);
  }
  if (!got) return null;
  const { icon, id } = got;
  return { icon, min: icon.size ?? (icon.glyph || icon.image ? 8 : 0), key: `${id}${icon.image && !imageOf(icon.image) ? "…" : ""}` };
}

/** 層で使う画像（読めたら描き直すために集める）。 */
export const imagesIn = (specs: readonly LayerSpec[]): string[] =>
  specs.flatMap((s) => (s.draw === "point" ? [s.icon, ...Object.values(s.icons ?? {})] : [])).flatMap((i) => (i?.image ? [i.image] : []));
