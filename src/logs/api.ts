// MIKAGE の窓口（mikage/view/logs/…、MIKAGE の core/dash_views/logs.py）への頼み。読むだけで、答えはブラウザに残さない。
import { viewCall } from "../dash/views";
import type { CodeText } from "./causes";
import type { AuditRow, Offset, ServerRow } from "./model";
import type { Board } from "./uptime";
import type { Use } from "./versions";

export interface Site { url: string; name: string }
export interface Start {
  /** 監査ログを記録しているか・この PC のログがあるか・共有フォルダ（"" はなし）と送る間隔（分）。 */
  on: boolean;
  here: boolean;
  shared: string;
  sendMinutes: number;
  computer: string;
  session: string;
  /** 稼働の確認の設定があるか（設定ファイルの uptime）。 */
  uptime: boolean;
  sites: Site[];
  codes: CodeText[];
}
export interface AuditAnswer { rows: AuditRow[]; clocks: AuditRow[]; files: number; cut: boolean; problems: string[] }
export interface VersionsAnswer { rows: Use[]; files: number; problems: string[] }
export interface ServerAnswer { rows: ServerRow[]; cut: boolean; problem: string; offset: Offset | null }

export const start = () => viewCall<Start>("logs", "start");
/** 監査ログ（where: この PC・共有フォルダ）。from・to はミリ秒。all: 成功した操作も。 */
export const audit = (where: "here" | "shared", from: number, to: number, all: boolean) =>
  viewCall<AuditAnswer>("logs", "audit", undefined, { where, from: Math.floor(from), to: Math.ceil(to), ...(all ? { all: 1 } : {}) });
/** MIKAGE のバージョン: from（ミリ秒）から今までに使った人と PC ごとの、いちばん後の起動。 */
export const versions = (from: number, here: boolean, shared: boolean) =>
  viewCall<VersionsAnswer>("logs", "versions", undefined, { from: Math.floor(from), ...(here ? { here: 1 } : {}), ...(shared ? { shared: 1 } : {}) });
/** 稼働状況: 確かめる PC が最後に残した状態と出来事。 */
export const uptime = () => viewCall<Board>("logs", "uptime");
/** ArcGIS Server のログ。level: SEVERE・WARNING・INFO（それより重いものも）。 */
export const server = (site: string, from: number, to: number, level: string) =>
  viewCall<ServerAnswer>("logs", "server", undefined, { site, from: Math.floor(from), to: Math.ceil(to), level });

const DAY = 86_400_000;
/** 期間を 1 日ずつに（新しい日から）。 */
export function pieces(from: number, to: number): [number, number][] {
  const out: [number, number][] = [];
  for (let end = to; end > from; end -= DAY) out.push([Math.max(from, end - DAY), end]);
  return out;
}
