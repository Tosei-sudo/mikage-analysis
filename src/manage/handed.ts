// SQL・地図の結果から「記録の付け直し」へ、記録を渡す。SQL の画面が使うので、データ管理の画面（はじめて開くときに読む）とは分けておく。
// 渡した記録 ID はこのページのメモリの中だけ（読み直すと消える）。
import { signal } from "@preact/signals-react";
import { views } from "../ui/views";

/** 記録 ID の列の名前（ダッシュボードの「観測記録」の列の見当と同じ）。 */
const COLUMNS = ["OBS_ID", "RECORD_ID", "OBSERVATION_ID", "記録ID"];
/** 一度に渡せる記録の数（MIKAGE の core/data_manage/conditions.py の MOST）。 */
export const MOST = 20_000;

/** 渡された記録（relabel.ts が受け取ると null に戻る）。 */
export const handed = signal<readonly string[] | null>(null);

/** 記録 ID の列（なければ -1）。 */
export function recordColumn(columns: readonly string[]): number {
  const names = columns.map((c) => c.toUpperCase());
  return COLUMNS.map((c) => names.indexOf(c)).find((n) => n >= 0) ?? -1;
}
/** 行の記録 ID（空と重なりは除く）。 */
export const idsIn = (rows: readonly (readonly unknown[])[], at: number): string[] => [...new Set(rows.map((r) => String(r[at] ?? "").trim()).filter(Boolean))];

/** 「記録の付け直し」を、この記録だけに絞って開く。 */
export function hand(ids: readonly string[]): void {
  handed.value = ids;
  history.replaceState(null, "", "#data-manage/relabel");
  views.show("manage");
}
