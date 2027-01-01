// 「外形の入力」の窓口（MIKAGE の mikage/input/outline/…。QGIS_SKYWATCH の mikage/core/dash_inputs/outline.py）の型と頼み。時刻はエポックのミリ秒。
import { inputAsk } from "../dash/input-api";

/** 条件（空は「すべて」）。points: 何点の記録か、kinds: 分類の名前（その下も）、area: 地域の ID。 */
export interface Where { points: number[]; kinds: string[]; from: number | null; to: number | null; satellites: string[]; observers: string[]; area: string }

/** 切り出しの中心になる場所。px・py: 画像の中の位置。 */
export interface Cut { lon: number; lat: number; file: string; px: number | null; py: number | null }
interface Shaped extends Cut { id: string; imageId: string; imageName: string; imageTime: number | null; length: number | null; width: number | null; heading: number | null }
/** before: 同じ対象物の、撮像日時がいちばん近い 3 点の記録（前回の外形）。points: 何点の記録か。 */
export interface Rec extends Shaped { objectId: string; name: string; kind: string; activity: string; note: string; satellite: string; updatedAt: number; points: number; before?: Shaped }
export type Before = NonNullable<Rec["before"]>;

export interface Value { name: string; rows: number }
export interface Choices { kinds: Value[]; satellites: Value[]; observers: Value[]; areas: { id: string; name: string; kind: string }[] }
/** total: 条件に合う幅のない記録の数（後回しを除く）、off: 後回しの数、today: 今日この PC で入力した数。 */
export interface Listed { records: Rec[]; total: number; off: number; today: number }
/** ok が false: 一覧の取得後に変わった・消えたので、書いていない（why）。 */
export interface Saved { ok: boolean; why?: string; said?: string; record?: Rec; today?: number }

/** 点は切り出しの中心からの距離（東・北、m）。at: その切り出しの中心。 */
export type Shape = { points: [number, number][]; at: Cut } | { before: string };

export const state = (): Promise<{ store: string; where: Where | null; today: number }> => inputAsk("outline/state");
export const choices = (): Promise<Choices> => inputAsk("outline/choices", {});
export const list = (where: Where, without: string[]): Promise<Listed> => inputAsk("outline/list", { where, without });
export const save = (r: Rec, shape: Shape): Promise<Saved> => inputAsk("outline/save", { id: r.id, updatedAt: r.updatedAt, ...shape });
export const back = (r: Rec): Promise<Saved> => inputAsk("outline/back", { id: r.id, updatedAt: r.updatedAt });
export const putOff = (ids: string[], on = true): Promise<unknown> => inputAsk("outline/off", { ids, on });
export const allBack = (): Promise<unknown> => inputAsk("outline/off", { back: true });
