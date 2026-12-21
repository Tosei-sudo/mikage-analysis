// GPU があるか（地図の記録が多いときに WebGL で描くかを決める）。
// GPU のない PC・仮想デスクトップでは、ブラウザが WebGL を CPU で代わりに描く（Windows は WARP、ほかは SwiftShader など）。
// それは Canvas より遅いので、GPU の名前を見て、本物のときだけ WebGL を使う。
import { signal } from "@preact/signals-react";
import { store } from "../core/util.js";

/** 地図の描き方の好み（このブラウザに残す）: auto は GPU があれば WebGL、canvas は使わない。 */
export type DrawWay = "auto" | "canvas";
export const STORE_DRAW = "mikage.analysis.mapDraw";
export const drawWay = signal<DrawWay>(store.get(STORE_DRAW) === "canvas" ? "canvas" : "auto");
export function chooseDrawWay(way: DrawWay): void {
  drawWay.value = way;
  store.set(STORE_DRAW, way === "canvas" ? way : null);
}

/** CPU で代わりに描くもの・仮想の画面の名前。 */
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render|\bwarp\b|vmware|virtualbox|parallels|citrix|hyper-v|remote ?fx/i;
export const isRealGpu = (name: string): boolean => Boolean(name.trim()) && !SOFTWARE.test(name);

/** 名前だけに縮める（ANGLE (Intel, Intel(R) UHD Graphics 620 (0x…) Direct3D11 …) → Intel(R) UHD Graphics 620）。 */
export const shortGpu = (name: string): string => name.replace(/^ANGLE \([^,]*, */, "").replace(/ *(\(0x|Direct3D|,).*$/, "").trim();

/** テスト: 本物の GPU がなくても WebGL で描く。 */
let forced = false;
let found: string | null = null;
/** 描画が途切れた（GPU の不調・ドライバーの更新）: このページでは Canvas だけにする。 */
let broken = false;

/** WebGL2 の描く相手の名前（使えなければ空）。 */
export function gpuName(): string {
  if (found !== null) return found;
  found = "";
  try {
    const gl = document.createElement("canvas").getContext("webgl2", { failIfMajorPerformanceCaveat: true });
    if (gl) {
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      found = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "");
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
  } catch { /* WebGL なし */ }
  return found;
}

/** 地図の記録を WebGL で描くか。 */
export const useGl = (): boolean => !broken && drawWay.peek() === "auto" && (forced || isRealGpu(gpuName()));
export function glBroken(): void {
  broken = true;
}
export function forceGl(on: boolean): void {
  forced = on;
  broken = false;
}

/** 「このツールについて」に出す、今の描き方。 */
export function drawNote(): string {
  if (useGl()) return `記録の多い地図は WebGL（${shortGpu(gpuName()) || "確認用"}）、ほかは Canvas`;
  if (broken) return "Canvas（WebGL の描画が途切れたため）";
  if (drawWay.peek() === "canvas") return "Canvas";
  return gpuName() ? `Canvas（GPU なし: ${shortGpu(gpuName())}）` : "Canvas（GPU なし）";
}
