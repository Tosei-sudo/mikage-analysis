// 「削除データの復元」の窓口（MIKAGE の data_manage/deleted・deleted_rows・restore）の型と頼み。
// 取り決めは QGIS_SKYWATCH の docs/features/data-management.md「削除データの復元」。
import { call } from "./api";

/** 観測記録・不可範囲・誤検出。 */
export type Type = "record" | "unseen" | "wrong";
/** 復元するものの名指し（記録の ID と、不可範囲・誤検出の ID）。 */
export interface Ids { records: string[]; areas: string[] }
/** 「削除」を押した 1 回。names: 対象物の名前、kinds: 分類の名前か不可の理由（多い順）、images: 画像の名前。by が空なら不明。
 * 不可範囲の records は、一緒に消えた「不可」の記録。 */
export interface Line extends Ids { id: string; type: Type; at: number; by: string; team: string; names: string[]; things: number; kinds: string[]; images: string[] }
/** over: 多すぎて出していない（total は件数、most は上限）。forGood: 消すと完全に消える保存先の名前。 */
export interface Deleted { total: number; over: boolean; most: number; lines: Line[]; forGood: string[] }
/** 削除したもの。kind: 分類の名前か不可の理由、unseen: 不可の理由、why: 復元できない理由（"" は復元できる）。 */
export interface Row { id: string; type: Type; name: string; kind: string; activity: string; unseen: string; note: string; imageId: string; imageName: string; time: number | null; recorder: string; created: number | null; why: string }
/** left: 復元しなかったもの、problem: 途中で止まった理由。 */
export interface Restored { restored: string[]; left: { id: string; name: string; why: string }[]; problem: string }

/** from: この時刻より後に削除したもの（null は全部）。 */
export const deleted = (from: number | null): Promise<Deleted> => call(`deleted${from === null ? "" : `?from=${from}`}`);
export const rowsOf = async (ids: Ids): Promise<Row[]> => (await call<{ rows: Row[] }>("deleted_rows", ids)).rows;
export const restore = (ids: Ids): Promise<Restored> => call("restore", ids);
