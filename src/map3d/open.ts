import type { Map3d } from "./view";

/** 開いている 3D マップ（パネルの id → 場面。テストが window.__analysis から読む）。 */
export const open3d = new Map<string, Map3d>();
