// 「記録の付け直し」の窓口（MIKAGE の data_manage/conditions・records・relabel_preview・relabel）の型と頼み。取り決めは QGIS_SKYWATCH の
// docs/features/data-management.md。進み具合・変更の中身・続きから・元に戻すは、統合と同じ（api.ts）。時刻はエポックのミリ秒。
import { type Change, type ChangeKind, type Count, call } from "./api";

/** 地名・関心地域（使っているものだけ）。id は、この答えの中だけの番号。 */
export interface Area { id: string; name: string; kind: string }
/** 記録に書いてある値と、その記録の数（空の値は name が ""）。 */
export interface Value { name: string; rows: number }
/** most: 一度に出せる記録の数、why: 数えられなかった理由。 */
export interface Conditions { areas: Area[]; satellites: Value[]; observers: Value[]; confidences: Value[]; most: number; why: string }

/** 条件（種類どうしは「かつ」、並びの中は「または」。使わないものは省く）。from 以上 to 未満。 */
export interface Where {
  classes?: string[]; below?: boolean; activities?: string[]; from?: number; to?: number; areas?: string[];
  length?: { min?: number; max?: number }; satellites?: string[]; observers?: string[]; confidences?: string[]; text?: string;
}

/** 絵にする記録（位置・画像がなければ切り出せない）。 */
export interface Shot {
  id: string; imageId: string; imageName: string; imageFile: string; pixelX: number | null; pixelY: number | null;
  lon: number | null; lat: number | null; time: number | null;
}
/** 対象物。kind: 分類の名前、member: 登録のある個体、rows: 条件に合う記録の数、last: 新しい記録の撮像日時、record: 絵にする記録。 */
export interface Item { id: string; name: string; kind: string; classId: string; member: boolean; length: number | null; rows: number; last: number | null; record: Shot | null }
/** over: 多すぎて出していない（total は記録の数）。 */
export interface Found { total: number; over: boolean; things: Item[] }

/** 付け直しの指定。target（今ある分類の ID）か make（新しい分類）のどちらか。rest: 同じ対象物の、条件の外の記録も。 */
export interface RelabelAsk { kind: ChangeKind; where: Where; things: string[]; target?: string; make?: { name: string; parent: string }; rest?: boolean }

export interface Rule { kind: string; activities: string; area: string; note: string }
export interface RelabelPreview {
  kind: ChangeKind; before: string[]; after: string;
  /** 付け直す対象物の数、もう付け直す先の分類なので変えない対象物の数、選んだあとにほかの人が変えて条件に合わなくなったので変えない対象物の数。 */
  things: number; same: number; gone: number;
  counts: Count[]; total: number; deleted: number;
  /** 条件の外の記録（rows は counts に入っている）。forced: 指定によらず全部付け直すので、条件の外の記録も入る対象物の数、left: 変えないで残す記録の数。 */
  rest: { rows: number; from: number | null; to: number | null; forced: number; left: number };
  /** moved: 付け直す先へ移す個体の登録、things: 選んでいないが、同じ個体なので一緒に付け直す対象物の数。 */
  individuals: { moved: number; names: string[]; things: number };
  /** 別の個体の記録がまざり、変えない対象物の名前。 */
  mixed: string[];
  /** 新しい分類。from: 活動などを写した元の分類の名前、plan: 平面図も写す。 */
  made: { name: string; from: string; activities: string[]; plan: boolean } | null;
  /** 今は当たっていて、付け直すと当たらなくなる通報の条件。why: 読めなかった理由。 */
  rules: { count: number; list: Rule[]; why: string };
  /** 見ていた中身の印（relabel にそのまま渡す）。 */
  expect: string;
}

export const conditions = (): Promise<Conditions> => call("conditions");
export const records = async (where: Where, kind: ChangeKind): Promise<Found> => (await call<{ found: Found }>("records", { kind, where })).found;
export const preview = async (ask: RelabelAsk): Promise<RelabelPreview> => (await call<{ preview: RelabelPreview }>("relabel_preview", ask)).preview;
/** 始めたら change。見ていた中身とちがえば、書かずに新しい中身（preview）。 */
export const relabel = (ask: RelabelAsk & { reason: string; expect: string }): Promise<{ change?: Change; preview?: RelabelPreview; changed?: boolean }> => call("relabel", ask);
