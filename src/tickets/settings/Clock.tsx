// 定期処理（MIKAGE の scheduled_tickets.py。タスク スケジューラが数分ごとに動かす外部ツール）が見ている設定の案内: 最後に確かめた時刻と、動いていないとき。
// 開いている MIKAGE やページは確かめない（利用者の数だけサーバーを読まないため）。
import { Notice } from "@/components/app";
import type { Setting } from "../api";
import { HOUR, shortTime } from "../model";
import { settingsOf } from "../more/base";
import * as st from "../state";
import { byClock, readRule } from "./model";

/** 定期処理は、動くものがなくても 1 時間ごとに時刻を残す（core/tickets/clockwork.py の ALIVE）。それより長く空いたら、止まっている。 */
const QUIET = 2 * HOUR;
const watched = (s: Setting): boolean => s.active && (s.type === "REPEAT" || (s.type === "RULE" && byClock(readRule(s.body))));

export const checked = (s: Setting): string => (s.ranAt ? `最後の確認: ${shortTime(s.ranAt, st.now.value)}` : "確認はまだ");

/** 定期処理が要る設定があるのに、動いた跡がないか、長く空いているとき。 */
export function ClockNotice({ project, type }: { project: string; type: "RULE" | "REPEAT" }) {
  if (!settingsOf(project, type).some(watched)) return null;
  const now = st.now.value;
  // どのプロジェクトの設定も同じ定期処理が見るので、いちばん新しい時刻で決める
  const last = Math.max(0, ...(st.home.value?.settings ?? []).filter(watched).map((s) => s.ranAt ?? 0));
  if (last && now - last < QUIET) return null;
  const what = type === "REPEAT" ? "繰り返し" : "時間と MIKAGE のデータで動く自動化";
  return (
    <Notice tone={last ? "warn" : "info"} quiet className="max-w-5xl">
      {last ? `定期処理が ${shortTime(last, now)} から動いていない。${what}は、定期処理が動くまで止まる。MIKAGE の管理者に連絡` : `${what}は、定期処理（MIKAGE の管理者がタスク スケジューラに登録する外部ツール）が動かす。まだ動いた記録なし`}
    </Notice>
  );
}
