// 入力の部品（2 段目: 参考情報・イベント・個人の関心地域）が共に使うもの: ほかのパネルで選んだ行を MIKAGE の項目に
// （何の行かは、データの表の種類と対象の列から）、地図のパネルで置く・描く形の欄。
import { useEffect, useMemo } from "react";
import { CrosshairIcon, MapPinIcon, PentagonIcon, PlusIcon, XIcon } from "lucide-react";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import * as sql from "../../ui/sql/state";
import * as dr from "../drawn";
import { type InputPart, type TargetRow, targetColumn } from "../inputs";
import type { Panel } from "../model";
import * as st from "../state";
import { cardColumns } from "../image-cards";
import { catalogOfData } from "../mikage-views";
import { type ItemType, type LinkItem, type TableInfo, hasThing, linkItems, tableOfData, typeOfColumn } from "./items";

/** 部品の対象の表の種類 → 項目の種類（列から決まらないとき）。 */
const GUESS: Record<string, ItemType> = { TBL_IMAGE_CATALOG: "image", TBL_OBSERVATION: "observation", TBL_IMAGING_REQUEST: "request", TBL_EVENT: "event", TBL_BUILDING: "building" };

/** 選んだ行 → 項目（type: 行の種類。thing: 行に対象物 ID があるか。items(of): MIKAGE に渡す項目）。 */
export function useLinkItems(p: Panel, part: InputPart, targets: TargetRow[]): {
  table: TableInfo | null; type: ItemType | null; thing: boolean; items: (of?: "row" | "thing") => LinkItem[];
} {
  const d = st.layout.value.data.find((x) => x.name === p.data);
  const tables = sql.tables.value;
  const table = useMemo(() => tableOfData(d?.text ?? "", tables), [d?.text, tables]);
  const columns = targets.length ? Object.keys(targets[0].row) : [];
  const roleColumn = part.target?.kind === "TBL_IMAGE_CATALOG" ? (catalogOfData(p.data) ? cardColumns(catalogOfData(p.data)!.table).id : "") : "";
  const column = part.target ? targetColumn(columns, p.input?.column ?? "", d?.key ?? "", roleColumn, part.target.guesses) : "";
  const type = typeOfColumn(table, column, part.target ? GUESS[part.target.kind] ?? null : null);
  const thing = type === "observation" && hasThing(targets, table);
  return { table, type, thing, items: (of = "row") => (type ? linkItems(targets, table, type, of) : []) };
}

/** 地図のパネルで置く・描く形の欄（今の形・描いた形・地図で置く／描く・足す・外す・地図で見る）。 */
export function ShapeField({ owner, kind, label, shown, word, disabled, onClear, empty = "なし" }: {
  owner: string; kind: dr.DrawKind; label: string; shown: dr.Shape | null; word: string; disabled?: boolean; onClear?: () => void; empty?: string;
}) {
  const drawn = dr.drawnOf(owner);
  const ask = dr.drawAsk.value;
  const asking = ask?.owner === owner;
  // 今の形を地図に薄く（描いた形があればそちら）
  useEffect(() => { dr.showShape(owner, shown); }, [owner, JSON.stringify(shown)]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => dr.forget(owner), [owner]);
  const now = drawn ?? shown;
  const Icon = kind === "point" ? MapPinIcon : PentagonIcon;
  return (
    <div className="shapeField flex min-w-0 flex-wrap items-center gap-1.5">
      <span className={drawn ? "shapeText font-medium text-orange-600 dark:text-orange-400" : "shapeText"}>
        {dr.hasShape(now) ? dr.shapeText(now, word) : empty}{drawn ? "（描いた形）" : ""}
      </span>
      {!disabled ? (
        <>
          <Button size="xs" variant={asking && !ask?.add ? "default" : "outline"} className="drawButton" onClick={() => dr.askDraw(owner, kind, label)}
            title={kind === "point" ? "ダッシュボードの地図のパネルをクリックして置く" : "ダッシュボードの地図のパネルで頂点をクリック、ダブルクリックで終わり"}>
            <Icon />{kind === "point" ? "地図で置く" : "地図で描く"}
          </Button>
          {kind === "polygon" && dr.hasShape(now) ? (
            <Button size="xs" variant={asking && ask?.add ? "default" : "ghost"} onClick={() => dr.askDraw(owner, kind, label, true)} title="もう 1 か所描いて足す"><PlusIcon />足す</Button>
          ) : null}
          {drawn ? <Button size="xs" variant="ghost" onClick={() => dr.setDrawn(owner, null)} title="描いた形を取り消す（今の形に戻す）">描き直し</Button> : null}
          {!drawn && dr.hasShape(shown) && onClear ? <Button size="xs" variant="ghost" onClick={onClear} title={`${word}を外す`}><XIcon />外す</Button> : null}
        </>
      ) : null}
      {dr.hasShape(now) ? <Button size="icon-xs" variant="ghost" aria-label="地図で見る" title="地図のパネルで見る" onClick={dr.focusOnMap}><CrosshairIcon /></Button> : null}
      {asking ? <Note className="w-full">ダッシュボードの地図のパネルで{kind === "point" ? "クリックして置く" : "描く"}（地図のパネルがなければ「パネルを追加」で地図を）</Note> : null}
    </div>
  );
}
