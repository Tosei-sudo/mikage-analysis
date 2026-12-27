// 格子の画像（raster.ts）を描く: 2D の地図の層と、Canvas への 1 枚（3D マップの地面のタイル）。
import ImageLayer from "ol/layer/Image";
import ImageCanvasSource from "ol/source/ImageCanvas";
import { paintSun } from "../orbit/daylight";
import { type Raster, paintRaster } from "./raster";

/** 画面の何倍の幅・高さで描くか（動かしている間、端に絵が見える分）。 */
const RATIO = 1.4;

/** 範囲（Web メルカトル）を canvas の大きさいっぱいに塗る。 */
export function fillCanvas(canvas: HTMLCanvasElement, r: Raster, box: readonly number[]): HTMLCanvasElement {
  const { width, height } = canvas;
  if (width && height) canvas.getContext("2d")!.putImageData(new ImageData(r.sun ? paintSun(r.sun, box, width, height) : paintRaster(r, box, width, height), width, height), 0, 0);
  return canvas;
}

export function rasterLayer(r: Raster): ImageLayer<ImageCanvasSource> {
  return new ImageLayer({
    source: new ImageCanvasSource({
      ratio: RATIO,
      canvasFunction: (extent, _resolution, _pixelRatio, size) => {
        const canvas = document.createElement("canvas");
        [canvas.width, canvas.height] = [Math.round(size[0]), Math.round(size[1])];
        return fillCanvas(canvas, r, extent);
      },
    }),
  });
}
