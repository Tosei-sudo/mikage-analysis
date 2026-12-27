// 地点と日時を取る SQL の関数（CLOUD_COVER・SUN_ELEVATION）の引数: (形状[, 日時])・(経度, 緯度[, 日時])。DOM なし（単体テストが読む）。
import { msOfText } from "../core/zone";
import { shapeOf } from "../sql/geo";

/** 日付だけの日時。 */
export const DAY_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

const num = (v: unknown): number | null => (typeof v === "bigint" ? Number(v) : typeof v === "number" && Number.isFinite(v) ? v : null);

/** 形（WKT）の真ん中（範囲の中心）。読めなければ null。 */
function middle(wkt: string): [number, number] | null {
  const b = shapeOf(wkt)?.box;
  return b ? [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] : null;
}

/** 引数の地点（形なら範囲の中心）と、日時の引数（書いていなければ undefined）。地点が読めなければ null。 */
export function pointArgs(args: readonly unknown[]): { lon: number; lat: number; when: unknown } | null {
  const shape = typeof args[0] === "string";
  if (!shape && args.length < 2) return null;
  const place = shape ? middle(args[0] as string) : [num(args[0]), num(args[1])];
  if (!place || place[0] === null || place[1] === null || Math.abs(place[1]) > 90) return null;
  return { lon: place[0], lat: place[1], when: args[shape ? 1 : 2] };
}

/** 日時の引数 → ms（文字は日時、数は ms。読めなければ null）。 */
export function msOfArg(when: unknown): number | null {
  const text = typeof when === "string" ? when.trim() : "";
  return text ? msOfText(text) : num(when);
}
