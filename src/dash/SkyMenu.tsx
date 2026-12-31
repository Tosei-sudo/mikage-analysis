// 「パネルを追加 ▸ MIKAGE ▸ 天気アイコン ▸ 表・地図」: 関心地域ごとの天気アイコン（SQL の CLOUD_COVER・CLOUD_ICON）を 1 押しで足す。
import { CloudSunIcon, MapIcon, TableIcon } from "lucide-react";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "@/components/ui/dropdown-menu";
import { status } from "../core/esri";
import { tables } from "../ui/sql/state";
import { useData } from "./mikage-views";
import { MAX_DATA, panelId } from "./model";
import * as st from "./state";
import { SKY_DAYS, interestData, skyMap, skyTable } from "./templates-plan";

const AREA = "TBL_NAMED_AREA";

/** 天気アイコンのパネルを足す（データ「関心地域」がなければ足す）。 */
export async function addSky(kind: "table" | "map"): Promise<void> {
  await st.learnColumns([AREA]);
  const r = st.resolver();
  if (!r.has(AREA)) return status("設定ファイルに地域（地名）の表なし", "bad");
  const { name, data } = useData(interestData(r));
  if (data.length > MAX_DATA) return status(`データは ${MAX_DATA} 個まで（「データ…」での削除が必要）`, "bad");
  if (data.length !== st.layout.peek().data.length) st.setDataDefs(data, st.layout.peek().links);
  const id = panelId(st.layout.peek().panels.map((p) => p.id));
  const p = kind === "table" ? skyTable(r, id, name, [0, 0, 7, 7]) : skyMap(r, id, name, [0, 0, 6, 8]);
  st.putPanel(p);
  status(`「${p.title}」を追加（アイコンは「設定…」の「天気アイコン」で変更）`);
}

export function SkyMenu() {
  const ok = tables.value.some((t) => t.kind === AREA);
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger id="addSky" className="mikagePart" disabled={!ok}
        title={ok ? "関心地域ごとの雲量の予報を、天気アイコンで表示（段とアイコンは「設定…」で変更）" : "設定ファイルに地域（地名）の表なし"}>
        <CloudSunIcon />天気アイコン
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuItem id="addSkyTable" title="縦に地名、横に日を表示" onSelect={() => void addSky("table")}><TableIcon />表（今日から {SKY_DAYS} 日）</DropdownMenuItem>
        <DropdownMenuItem id="addSkyMap" title="関心地域の位置に、今日の天気アイコンを表示" onSelect={() => void addSky("map")}><MapIcon />地図（今日）</DropdownMenuItem>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
