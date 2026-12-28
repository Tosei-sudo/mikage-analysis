// 入力の部品（2 段目: 参考情報・イベント・個人の関心地域）が共に使うもの: ほかのパネルで選んだ行を MIKAGE の項目に
// （何の行かは、データの表の種類と対象の列から）、地図のパネルで置く・描く形の欄、1 件ずつ直す入力欄（捨てる前に聞く）。
import { useEffect, useMemo, useRef, useState } from "react";
import { CrosshairIcon, EraserIcon, MapPinIcon, MoveIcon, PentagonIcon, PlusIcon, XIcon } from "lucide-react";
import { Note } from "@/components/app";
import { Button } from "@/components/ui/button";
import { modal } from "../../core/esri";
import { el } from "../../core/util";
import * as sql from "../../ui/sql/state";
import * as dr from "../drawn";
import { type InputPart, type TargetRow, targetColumn } from "../inputs";
import type { Panel } from "../model";
import * as st from "../state";
import { cardColumns } from "../image-cards";
import { catalogOfData } from "../mikage-views";
import { changesOf, keepTyped } from "./forms";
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

/** 別のものを選んだ・保存した: 描いた形を消し、地図で描くのもやめる（やめないと、描き終えた形が選び直したほうに付く）。 */
export function clearDrawn(owner: string): void {
  dr.stopDraw(owner);
  dr.setDrawn(owner, null);
}

/** 保存を頼むときの形を控える。答えが届いたら呼ぶ: 送った形なら消し、答えを待つ間に描いたもの・描き始めたものは残す。 */
export function sentShape(owner: string): () => void {
  const shape = dr.drawnShapes.peek()[owner];
  const ask = dr.drawAsk.peek();
  return () => {
    if (dr.drawnShapes.peek()[owner] !== shape) return;
    if (dr.drawAsk.peek() === ask) dr.stopDraw(owner);
    dr.setDrawn(owner, null);
  };
}

/** 直した内容を捨ててよいか聞く（捨てるなら true）。 */
export async function askDiscard(title: string): Promise<boolean> {
  const yes = await modal(`${title}の入力`, [el("p", { text: "直した内容（欄・描いた形）を捨てる" })], [{ label: "取消", value: null }, { label: "捨てる", value: true, cls: "primary" }]);
  return Boolean(yes);
}

/** 1 件ずつ直す入力欄。開いたときの値を覚え、直した内容があれば、別のものに替える前に聞く。values: 直したかを比べる値（既定は全部）。 */
export function useEditForm<T extends { id: string }>(owner: string, title: string, first: () => T, values: (f: T) => unknown = (f) => f): {
  f: T;
  /** 開いたときの値。 */
  opened: T;
  /** 欄を直す。 */
  set: (patch: Partial<T>) => void;
  /** 別のものを開く（描いた形は消す）。 */
  open: (next: T) => void;
  /** 保存を頼むときの値を控える。答えが届いたら保存した値で呼ぶ（待つ間に直した欄・形は残し、別のものを開いていれば何もしない）。 */
  send: () => (saved: T) => void;
  /** 開いているものがほかで変わった: 直していない欄を今の値に（直した欄は残す。別のものを開いていれば何もしない）。 */
  rebase: (next: T) => void;
  /** 替えてよいか（直した内容がなければ聞かずに true）。 */
  leave: () => Promise<boolean>;
} {
  // born: 開いたときの「新しく」の値。画面を開いたままにすると、既定の日時（今）が古くなる → 直し始めたときの今にする
  const [now, setNow] = useState(() => {
    const f = first();
    return { f, opened: f, born: f };
  });
  const fresh = (x: typeof now): typeof now => {
    if (x.f !== x.opened || x.f.id) return x;
    const born = first();
    const f = { ...x.f, ...changesOf(born, x.born) };
    return { f, opened: f, born };
  };
  const latest = useRef(now);
  latest.current = now;
  const edited = Boolean(dr.drawnOf(owner)) || JSON.stringify(values(now.f)) !== JSON.stringify(values(now.opened));
  return {
    f: now.f,
    opened: now.opened,
    set: (patch) => setNow((was) => {
      const x = fresh(was);
      return { ...x, f: { ...x.f, ...patch } };
    }),
    open: (next) => {
      clearDrawn(owner);
      setNow({ f: next, opened: next, born: first() });
    },
    send: () => {
      const clear = sentShape(owner);
      return (saved) => {
        if (latest.current.opened !== now.opened) return;
        clear();
        setNow((x) => ({ ...x, f: keepTyped(x.f, now.f, saved), opened: saved }));
      };
    },
    rebase: (next) => setNow((x) => (x.opened.id === next.id ? { ...x, f: keepTyped(x.f, x.opened, next), opened: next } : x)),
    leave: async () => !edited || askDiscard(title),
  };
}

/** 地図のパネルで置く・描く形の欄（今の形・描いた形・地図で置く／描く・足す・頂点を直す・部分を消す・外す・地図で見る）。 */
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
  const how = asking ? ask.how : null;
  const parts = kind === "polygon" && dr.hasShape(now) ? dr.partsOf(now?.rings ?? []).length : 0;
  return (
    <div className="shapeField flex min-w-0 flex-wrap items-center gap-1.5">
      <span className={drawn ? "shapeText font-medium text-orange-600 dark:text-orange-400" : "shapeText"}>
        {dr.hasShape(now) ? dr.shapeText(now, word) : empty}{drawn ? "（描いた形）" : ""}
      </span>
      {!disabled ? (
        <>
          <Button size="xs" variant={how === "new" ? "default" : "outline"} className="drawButton" onClick={() => dr.askDraw(owner, kind, label)}
            title={kind === "point" ? "ダッシュボードの地図のパネルをクリックして置く" : "ダッシュボードの地図のパネルで頂点をクリック、ダブルクリックで終わり"}>
            <Icon />{kind === "point" ? "地図で置く" : "地図で描く"}
          </Button>
          {parts ? (
            <>
              <Button size="xs" variant={how === "add" ? "default" : "ghost"} className="addPartButton" onClick={() => dr.askDraw(owner, kind, label, true)} title="もう 1 か所描いて足す（重なる部分は 1 つにまとめる）"><PlusIcon />足す</Button>
              <Button size="xs" variant={how === "vertices" ? "default" : "ghost"} className="editVerticesButton" onClick={() => dr.askEdit(owner, "vertices", label)}
                title="地図で頂点をドラッグで動かす・辺をドラッグで頂点を足す・ダブルクリックで頂点を消す"><MoveIcon />頂点を直す</Button>
              {parts > 1 ? (
                <Button size="xs" variant={how === "remove" ? "default" : "ghost"} className="removePartButton" onClick={() => dr.askEdit(owner, "remove", label)}
                  title="地図で押した部分を外す（最後の 1 つは外さない）"><EraserIcon />部分を消す</Button>
              ) : null}
            </>
          ) : null}
          {drawn ? <Button size="xs" variant="ghost" onClick={() => dr.setDrawn(owner, null)} title="描いた形を取り消す（今の形に戻す）">描き直し</Button> : null}
          {!drawn && dr.hasShape(shown) && onClear ? <Button size="xs" variant="ghost" onClick={onClear} title={`${word}を外す`}><XIcon />外す</Button> : null}
        </>
      ) : null}
      {dr.hasShape(now) ? <Button size="icon-xs" variant="ghost" aria-label="地図で見る" title="地図のパネルで見る" onClick={dr.focusOnMap}><CrosshairIcon /></Button> : null}
      {asking ? <Note className="w-full">ダッシュボードの地図のパネルで{dr.askText(ask)}（地図のパネルがなければ「パネルを追加」で地図を）</Note> : null}
    </div>
  );
}
