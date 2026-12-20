// 「パネルを追加 ▸ MIKAGE ▸ タイムライン ▸ …」: MIKAGE の表のタイムライン（dash/timeline.ts）を 1 押しで足す。
import { GanttChartIcon } from "lucide-react";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { status } from "../core/esri.js";
import { tables } from "../ui/sql/state";
import { MAX_DATA } from "./model";
import { TL_PRESETS, timelineOf, timelinePanel } from "./timeline";
import * as st from "./state";

/** タイムラインを足す（データは同じ問いのものがあれば使い、なければ足す）。 */
export async function addTimeline(id: string): Promise<void> {
  const x = TL_PRESETS.find((p) => p.id === id);
  if (!x) return;
  await st.learnColumns([x.table]);
  const m = timelineOf(id, st.resolver());
  if (!m) {
    status(`設定ファイルに「${x.label}」の表なし`, "bad");
    return;
  }
  const l = st.layout.peek();
  const had = l.data.find((d) => d.text === m.data.text);
  let name = had?.name ?? m.data.name;
  if (!had) {
    if (l.data.length >= MAX_DATA) {
      status(`データが ${MAX_DATA} 個まで（「データ…」で減らしてから）`, "bad");
      return;
    }
    for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${m.data.name}${n}`;
    st.setDataDefs([...l.data, { ...m.data, name }], l.links);
  }
  st.putPanel(timelinePanel(st.blankPanel("chart"), m, name, st.layout.peek().panels));
  status(`「${m.title}」を追加（パネルの編集で行・始まり・終わり・色分けの列を変更）`);
}

/** メニューの「タイムライン ▸」。 */
export function TimelineMenu() {
  const known = new Set(tables.value.map((t) => t.kind));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger id="addTimeline" className="mikagePart" title="行（地点・衛星・依頼…）× 時間。期間は帯、時刻は点、色は列の値">
        <GanttChartIcon />タイムライン
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {TL_PRESETS.map((x) => (
          <DropdownMenuItem key={x.id} id={`addTimeline-${x.id}`} disabled={!known.has(x.table)} title={known.has(x.table) ? x.hint : "設定ファイルにこの表なし"}
            onSelect={() => void addTimeline(x.id)}>
            {x.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
