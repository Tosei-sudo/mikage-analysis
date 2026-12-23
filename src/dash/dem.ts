// 3D マップの標高: MIKAGE の設定ファイルの dem（クイック幾何補正と同じ標高サービス）を、背景地図と同じ道で読む。
import { S } from "../core/data.js";
import { baseWay } from "../map/base-way";
import { type DemConfig, type HeightSource, demOf, imageServer } from "../map3d/heights";

/** 設定ファイルの標高サービス。 */
export const demNow = (): DemConfig | null => demOf((S.cfg as { raw?: Record<string, unknown> } | null)?.raw);

/** 標高を使えない理由（使えるなら ""）。 */
export const demNote = (dem: DemConfig | null): string =>
  dem?.url ? "" : dem ? "標高のファイル（dem.file）は 3D マップでは非対応（標高サービスの URL だけ）" : "標高なし（設定ファイルの dem が未設定）: 起伏のない地面";

/** 標高サービスの読み先（MIKAGE から開いたときは、直接か MIKAGE 経由。背景地図の道の決まり）。 */
export async function heightSource(dem: DemConfig): Promise<HeightSource> {
  return imageServer(dem, await baseWay({ id: "dem", label: "標高", type: "xyz", url: dem.url, attributions: "", maxZoom: 0, style: "" }));
}
