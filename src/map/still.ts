// 記録の層を軽く描く。
// - stillLayer: 1 枚の絵に描いておき、地図を動かしている間は絵をずらす・伸び縮みさせるだけ（止まったら描き直す）。
//   画面より広く描くので、動かしても端の記録が途中まで見える
// - topmost: 同じ見た目で同じ画素に重なる点は、いちばん上の 1 つだけ描く（同じ岸壁の記録が何百件も重なるため。見た目は同じ）
import type { FeatureLike } from "ol/Feature";
import type Feature from "ol/Feature";
import VectorImageLayer from "ol/layer/VectorImage";
import VectorSource from "ol/source/Vector";
import type { Style } from "ol/style";

/** 絵を画面の何倍の幅・高さで描くか（大きいほど動かしたとき端まで見えるが、描き直しは重い）。 */
const RATIO = 1.4;

export function stillLayer(features: Feature[], style: (f: FeatureLike, resolution: number) => Style | Style[] | undefined, declutter = false): VectorImageLayer<VectorSource> {
  return new VectorImageLayer({ source: new VectorSource({ features }), style, imageRatio: RATIO, renderBuffer: 40, declutter });
}

/** これより少ない点は間引きを調べない（すべて描いても軽い）。 */
const FEW = 500;

/**
 * 同じ見た目（look）で同じ画素に重なる点のうち、いちばん上（並びの後ろ）だけ残す。返り値は「並びの番号と縮尺 → 描く点か」。
 * look が空の点（薄い・名札のある・点でない）はいつも描く。縮尺が変わったときだけ計算し直す。
 */
export function topmost(xy: ArrayLike<number>[], look: (i: number) => string): (i: number, resolution: number) => boolean {
  if (xy.length <= FEW) return () => true;
  // 見た目の番号（0 はいつも描く点）と、点の範囲
  const ids = new Map<string, number>([["", 0]]);
  const looks = new Uint32Array(xy.length);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i < xy.length; i++) {
    const l = look(i);
    let id = ids.get(l);
    if (id === undefined) ids.set(l, (id = ids.size));
    looks[i] = id;
    if (!id) continue;
    x0 = Math.min(x0, xy[i][0]);
    y0 = Math.min(y0, xy[i][1]);
    x1 = Math.max(x1, xy[i][0]);
    y1 = Math.max(y1, xy[i][1]);
  }
  let at = 0;
  let shown: Uint8Array | null = null;
  return (i, resolution) => {
    if (at !== resolution) {
      at = resolution;
      // 画素と見た目を 1 つの整数に。収まらないほど寄った縮尺では、画面に入る点が少ないので間引かない
      const w = Math.floor((x1 - x0) / resolution) + 1;
      const h = Math.floor((y1 - y0) / resolution) + 1;
      shown = w * h * ids.size < Number.MAX_SAFE_INTEGER ? new Uint8Array(xy.length) : null;
      const seen = new Set<number>();
      for (let k = xy.length - 1; shown && k >= 0; k--) {
        if (looks[k]) {
          const key = (Math.floor((xy[k][0] - x0) / resolution) * h + Math.floor((xy[k][1] - y0) / resolution)) * ids.size + looks[k];
          if (seen.has(key)) continue;
          seen.add(key);
        }
        shown[k] = 1;
      }
    }
    return !shown || shown[i] === 1;
  };
}
