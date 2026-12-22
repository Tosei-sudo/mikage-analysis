// ヒートマップ（キャンバスで描く。WebGL のない端末でも描けるように）: 点を半径の円でぼかして重ね、濃さを青の段に置き換える。
import ImageLayer from "ol/layer/Image";
import ImageCanvasSource from "ol/source/ImageCanvas";
import { HEAT, rgb } from "./colors";
import { shownWorlds } from "./world";

/** 濃さ 0〜255 → 色（256 段）。 */
function gradient(): Uint8ClampedArray {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 1;
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, 256, 0);
  HEAT.forEach((col, i) => g.addColorStop(i / (HEAT.length - 1), col));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 1);
  return ctx.getImageData(0, 0, 256, 1).data;
}

let palette: Uint8ClampedArray | null = null;

export interface HeatInput {
  /** [x, y, 重み 0〜1]。 */
  points: () => [number, number, number][];
  radius: () => number;
  opacity: () => number;
}

export function heatLayer(input: HeatInput): ImageLayer<ImageCanvasSource> {
  const source = new ImageCanvasSource({
    ratio: 1,
    canvasFunction(extent, resolution, pixelRatio, size) {
      const [w, h] = size;
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
      const r = Math.max(2, input.radius() * pixelRatio);
      const stamp = document.createElement("canvas");
      stamp.width = stamp.height = Math.ceil(r * 2);
      const sc = stamp.getContext("2d")!;
      const g = sc.createRadialGradient(r, r, 0, r, r, r);
      g.addColorStop(0, "rgba(0,0,0,1)");
      g.addColorStop(1, "rgba(0,0,0,0)");
      sc.fillStyle = g;
      sc.fillRect(0, 0, r * 2, r * 2);
      const pad = (r / pixelRatio) * resolution;
      // 地図は東西にくり返すので、見えている世界ごとに
      const worlds = shownWorlds(extent, pad);
      for (const [x0, y, wt] of input.points()) {
        if (y < extent[1] - pad || y > extent[3] + pad) continue;
        ctx.globalAlpha = Math.max(0.02, Math.min(1, wt)) * 0.6;
        for (const dx of worlds) {
          const x = x0 + dx;
          if (x < extent[0] - pad || x > extent[2] + pad) continue;
          ctx.drawImage(stamp, ((x - extent[0]) / resolution) * pixelRatio - r, ((extent[3] - y) / resolution) * pixelRatio - r);
        }
      }
      if (w && h) {
        palette ??= gradient();
        const img = ctx.getImageData(0, 0, w, h);
        const d = img.data;
        const op = input.opacity();
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3];
          if (!a) continue;
          const k = a * 4;
          d[i] = palette[k];
          d[i + 1] = palette[k + 1];
          d[i + 2] = palette[k + 2];
          d[i + 3] = Math.min(255, a * 1.6) * op;
        }
        ctx.putImageData(img, 0, 0);
      }
      return canvas;
    },
  });
  return new ImageLayer({ source });
}

/** 凡例のヒートマップの帯（CSS の linear-gradient）。 */
export const heatCss = () => `linear-gradient(90deg, ${HEAT.map((c) => { const [r, g, b] = rgb(c); return c.startsWith("rgba") ? "rgba(132,185,243,0.15)" : `rgb(${r},${g},${b})`; }).join(", ")})`;
