// ログ分析の失敗 1 件（原因のまとめ）→ 新しいチケットの初めの値（DOM なし）。
import { badgeOf, detailText, whatOf } from "../logs/words";
import type { Failure, Group } from "../logs/match";
import type { Home, TicketSet } from "./api";
import { optionsOf } from "./model";

/** 同じ原因・同じ表を見分ける印（ログ分析から作ったチケットどうしで探す。64 文字まで）。 */
export const logKey = (f: Failure): string => `log:${f.cause.id}|${f.table}`.slice(0, 64);
/** チケットのエラーコード（MIKAGE の E305 か、データベースの ORA-01438）。 */
export const logCode = (f: Failure): string => badgeOf(f.cause) || (/^E\d{3}$/.test(f.line.code) ? f.line.code : "");

export function ticketOfFailure(f: Failure, g: Group | null, home: Pick<Home, "options"> | null, project: string): TicketSet {
  const where = f.table || (f.line.side === "server" ? f.line.service : "");
  const code = logCode(f);
  const kind = project ? optionsOf(home as Home | null, project, "KIND").find((o) => o.name === "不具合")?.id : undefined;
  return {
    title: `${f.cause.title}${where ? `（${where}）` : ""}`.slice(0, 200),
    body: `ログ分析の「原因ごとのまとめ」から作成\n\n${detailText(f, g)}`.slice(0, 15000),
    ...(kind ? { kind } : {}), ...(code ? { errorCode: code } : {}), errorKey: logKey(f),
    context: { error: `${code ? `${code} ` : ""}${f.cause.title}`, detail: (f.line.text || f.server[0]?.text || "").slice(0, 2000), screen: whatOf(f.line) },
  };
}
