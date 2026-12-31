// 「パネルを追加 ▸ MIKAGE ▸ タイムライン（ガントチャート）▸ …」: MIKAGE の表のタイムライン（dash/timeline.ts）を 1 押しで足す。
// 「パネルを追加 ▸ MIKAGE ▸ 撮像依頼の流れ（ファネル）」（dash/funnel.ts）も。
import { FilterIcon, GanttChartIcon } from "lucide-react";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { status } from "../core/esri";
import { tables } from "../ui/sql/state";
import { MAX_DATA, type DataDef } from "./model";
import { TL_PRESETS, timelineOf, timelinePanel, timelinesFor } from "./timeline";
import { FUNNEL_TABLES, funnelPanel, requestFunnelOf } from "./funnel";
import * as st from "./state";

/** データを使う（同じ問いのデータがあればその名前、なければ足す）。足せなければ null。 */
function useData(made: DataDef): string | null {
  const l = st.layout.peek();
  const had = l.data.find((d) => d.text === made.text);
  if (had) return had.name;
  if (l.data.length >= MAX_DATA) {
    status(`データは ${MAX_DATA} 個まで（「データ…」での削除が必要）`, "bad");
    return null;
  }
  let name = made.name;
  for (let n = 2; l.data.some((d) => d.name === name); n++) name = `${made.name}${n}`;
  st.setDataDefs([...l.data, { ...made, name }], l.links);
  return name;
}

/** 撮像依頼の流れ（ファネル）を足す。 */
export async function addRequestFunnel(): Promise<void> {
  await st.learnColumns(FUNNEL_TABLES);
  const m = requestFunnelOf(st.resolver());
  if (!m) {
    status("設定ファイルに撮像依頼の表なし", "bad");
    return;
  }
  const name = useData(m.data);
  if (!name) return;
  st.putPanel(funnelPanel(st.blankPanel("chart"), m, name, st.layout.peek().panels));
  status(`「撮像依頼の流れ」を追加${m.missing.length ? `（設定ファイルに表がなく 0 件の段: ${m.missing.join("・")}）` : ""}（パネルの編集で区分する列・段を変更）`, m.missing.length ? "bad" : undefined);
}

/** メニューの「撮像依頼の流れ（ファネル）」。 */
export function FunnelItem() {
  const ok = tables.value.some((t) => t.kind === "TBL_IMAGING_REQUEST");
  return (
    <DropdownMenuItem id="addRequestFunnel" className="mikagePart" disabled={!ok} onSelect={() => void addRequestFunnel()}
      title={ok ? "撮像依頼 → 撮像 → 画像 → 判読 → 通報 の件数と、途中で止まった件数（チームごと。期間・選択で絞り込み）" : "設定ファイルに撮像依頼の表なし"}>
      <FilterIcon />撮像依頼の流れ（ファネル）
    </DropdownMenuItem>
  );
}

/** タイムラインを足す（データは同じ問いのものがあれば使い、なければ足す）。 */
export async function addTimeline(id: string): Promise<void> {
  const x = TL_PRESETS.find((p) => p.id === id);
  if (!x) return;
  await st.learnColumns([x.table, ...(x.needs ?? []), ...(x.uses ?? [])]);
  const m = timelineOf(id, st.resolver());
  if (!m) {
    status(`設定ファイルに「${x.label}」の表なし`, "bad");
    return;
  }
  const name = useData(m.data);
  if (!name) return;
  st.putPanel(timelinePanel(st.blankPanel("chart"), m, name, st.layout.peek().panels));
  status(`「${m.title}」を追加（パネルの編集で行・開始・終了・色分け・進捗・前の作業の列を変更）`);
}

/** メニューの「タイムライン ▸」。 */
export function TimelineMenu() {
  const known = new Set(tables.value.map((t) => t.kind));
  const ready = new Set(timelinesFor((t) => known.has(t)));
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger id="addTimeline" className="mikagePart" title="行（地点・衛星・依頼・作業…）× 時間。期間は帯、時刻は点、色は列の値で表示。進捗と前後関係の線も表示可能">
        <GanttChartIcon />タイムライン（ガントチャート）
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        {TL_PRESETS.map((x) => (
          <DropdownMenuItem key={x.id} id={`addTimeline-${x.id}`} disabled={!ready.has(x)} title={ready.has(x) ? x.hint : "設定ファイルにこの表なし"}
            onSelect={() => void addTimeline(x.id)}>
            {x.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
