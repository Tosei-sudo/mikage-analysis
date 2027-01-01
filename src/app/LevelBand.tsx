// 機密区分の帯と印（MIKAGE の地図の上の帯・状態の欄の印と同じ見た目: 区分の色に、レベル・情報の種類・取扱い）。印のない区分・設定なしは何も出ない。
// 帯は、画面の一番上（全画面のダッシュボードでは、その中の一番上）に出る。
import { computed } from "@preact/signals-react";
import { graphUsed } from "@/core/data";
import { type Marking, highest, inkOn, levelOf, screenLevel, shown } from "@/core/classification";
import { boardLevel } from "@/dash/used";
import * as dash from "@/dash/state";
import { knowledgeLevel } from "@/knowledge/level-now";
import { ticketLevel } from "@/tickets/level-now";
import { graphTick } from "@/ui/graph/state";
import { usedOnMap } from "@/ui/map/state";
import { hintLevel } from "@/ui/sql/hints/place";
import * as sql from "@/ui/sql/state";
import { currentView } from "@/ui/views";
import { cn } from "@/lib/utils";

/**
 * 今の画面の区分: どの表も開ける画面は設定にある区分を重ねたもの（いちばん高いレベルに、情報の種類をすべて。出している結果・
 * レイヤー・点に、それより高い 1 件・ほかの情報の種類の 1 件があれば重なる）。開いているダッシュボードは、そのダッシュボードが使う表から。
 */
export const viewLevel = computed<Marking | null>(() => {
  switch (currentView.value) {
    case "graph":
      void graphTick.value; // S は signal ではない: 読んだら描き直す合図で
      return highest([screenLevel.value, levelOf(graphUsed())]);
    case "sql":
      // 地図を出しているときは、見えているレイヤー（残した前の結果も）の分も。入力の候補に値を出している間は、その行の分も
      return highest([screenLevel.value, hintLevel.value, levelOf(sql.result.value?.used), sql.resultTab.value === "map" ? levelOf(usedOnMap()) : null]);
    case "tickets":
      // 出ているチケットの分も
      return highest([screenLevel.value, ticketLevel.value]);
    case "knowledge":
      // 出ている記事の分も
      return highest([screenLevel.value, knowledgeLevel.value]);
    case "dashboard":
      return highest([dash.item.value ? boardLevel.value : screenLevel.value, hintLevel.value]);
    default:
      return screenLevel.value;
  }
});

export function LevelBand({ level, className }: { level: Marking | null; className?: string }) {
  if (!shown(level)) return null;
  return (
    <div role="note" aria-label="機密区分" data-level={level.name} className={cn("levelBand flex shrink-0 items-center justify-center gap-3.5 px-4 py-0.5 text-[13px] leading-5", className)}
      style={{ backgroundColor: level.color, color: inkOn(level) }}>
      <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
        <b>{level.level.name}</b>
        {level.categories.map((c) => <span key={c.name} className="levelKind rounded-[3px] border border-current px-1.5 text-xs leading-4">{c.name}</span>)}
      </span>
      {level.note ? <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{level.note}</span> : null}
    </div>
  );
}

/** 題・一覧の横の小さな印。 */
export function LevelMark({ level, className }: { level: Marking | null | undefined; className?: string }) {
  if (!shown(level)) return null;
  return (
    <span className={cn("levelMark inline-block shrink-0 rounded-[3px] px-1.5 text-[11px] leading-[18px] font-bold whitespace-nowrap", className)} title={`機密区分: ${level.name}${level.note ? `（${level.note}）` : ""}`}
      style={{ backgroundColor: level.color, color: inkOn(level) }}>{level.name}</span>
  );
}
